// A controlled change of language inside a short Danish excerpt. Only the
// inserted English word has trusted boundaries. Never claim a natural
// conversation or score the manufactured item as an independent utterance.
import assert from 'node:assert/strict'
import {readFile,mkdir,writeFile} from 'node:fs/promises'
import {resolve,join} from 'node:path'
import {parseArgs} from 'node:util'
import {pilot} from './pilot.ts'
import {adapter} from './node-engine.ts'
import {sha,tokens,edits,errors,family} from './paired.ts'
import {asDocument} from './measure.ts'
import {reviewedWords} from '../../shared/quality/lens.ts'
import {rate,combine} from '../../shared/audio.ts'
import {joinWords} from '../../shared/asr.ts'
import {speakerRoot} from '../diarization/fixtures.ts'
import {interior} from './interior.ts'

const {values}=parseArgs({options:{
  baseline:{type:'string'},tag:{type:'string'},stage:{type:'string',default:'validation'},
  count:{type:'string',default:'6'}
}})
const tag=values.tag,n=Number(values.count)
assert(tag&&/^[a-z0-9][a-z0-9-]{0,47}$/.test(tag)&&values.baseline)
assert(Number.isSafeInteger(n)&&n>0&&n<=12)
const scope=await pilot(values.stage)
const part=scope.stage==='development'?'dev':'test'
const raw=await readFile('.scratch/paired/ami/manifest.json')
type Insert={pcm:Float32Array;word:string;key:string;duration:number;recording:string}
type Token={word:string;start:number;end:number}
const insertions:Insert[]=[]
for(const item of JSON.parse(raw.toString()).rows){
  if(item.split!==part)continue
  assert.match(item.id,/^ami-[A-Z]{2}\d{4}[a-z]-Mix-Headset$/)
  const bytes=await readFile(join(speakerRoot,part,item.id+'.pcm'))
  assert.equal(sha(bytes),item.sha256)
  const words:Token[]=item.words
  let last=0
  for(const [i,t] of words.entries()){
    if(t.start-last<.5||t.end-t.start<.16||t.end-t.start>1||t.end+.15>=item.seconds)continue
    if(!/^[a-z]{2,16}$/i.test(t.word))continue
    const word=t.word.toLowerCase()
    if(['uh','um','ah','mm','er','hm','hmm','huh'].includes(word))continue
    if(words.some((x,j)=>i!==j&&x.end>t.start-.13&&x.start<t.end+.13))continue
    const first=Math.round((t.start-.12)*rate),end=Math.round((t.end+.12)*rate)
    const pcm=Float32Array.from({length:end-first},(_,j)=>bytes.readInt16LE(2*(first+j))/32768)
    insertions.push({pcm,word,key:sha(bytes.subarray(first*2,end*2)),
      recording:item.sha256,duration:t.end-t.start})
    last=t.end
  }
}
assert(insertions.length,'Missing eligible manually timed speech')
const hash=(p:Float32Array)=>sha(Buffer.from(p.buffer,p.byteOffset,p.byteLength))
const items=[]
const used=new Set<string>()
let skipped=0
for await(const base of scope.clips('da-DK')){
  if(items.length>=n)break
  const at=interior(base.pcm)
  if(!at){skipped++;continue}
  const reference=tokens(base.expected,'da-DK')
  const insert=insertions.find(r=>!used.has(r.key)&&!reference.includes(r.word))
  if(!insert){skipped++;continue}
  used.add(insert.key)
  const mixed=combine([base.pcm.subarray(0,at),insert.pcm,base.pcm.subarray(at)])
  items.push({id:base.id,insert,at:at/rate,until:(at+insert.pcm.length)/rate,
    original:base.pcm.slice(),mixed,reference})
}
assert(items.length,'No eligible mixed-language recordings')
const arms=[]
for(const [i,path] of [values.baseline,'.'].entries()){
  const root=resolve(path)
  const runner=await adapter(root)
  const version=runner.version
  assert.equal(version,i?'0.3.0':'0.2.0')
  const packages=JSON.parse(await readFile(join(root,'artifacts','release-'+version,'packages.json'),'utf8'))
  const pin=packages.find((r:{name:string})=>r.name==='voxworks').integrity
  const measurements=[]
  try{
    async function run(pcm:Float32Array,isolated=false){
      runner.reset()
      const mode=isolated?'manual':'auto'
      const output=await runner.run(pcm,{mode,quality:i?'balanced':'live',bilingual:!isolated,
        preference:'en-GB',lock:'en-GB',skipQueue:true})
      const {final}=asDocument(output.words,output.duration,output.decisions.at(-1)?.language??'en-GB',
        mode,output.findings,output.decisions)
      return {words:reviewedWords(final),metrics:output.metrics,decisions:output.decisions}
    }
    for(const trial of items){
      const {at,until,reference,insert}=trial
      const clean=await run(trial.original)
      const alone=await run(insert.pcm,true)
      const mixed=await run(trial.mixed)
      const window=mixed.words.filter(w=>w.end>at-.2&&w.start<until+.2)
      const ambient=tokens(joinWords(clean.words),'da-DK')
      const emitted=tokens(joinWords(mixed.words),'da-DK')
      const hits=tokens(joinWords(window),'en-GB').filter(w=>w===insert.word).length
      // An unknown intraphrase insertion point forbids assigning a full
      // mixed reference by interpolation. Compare surrounding Danish only,
      // deleting one exact localized hit if it is globally unambiguous.
      const occurrences=emitted.filter(t=>t===insert.word).length
      const rest=hits===1&&occurrences===1?emitted.filter(w=>w!==insert.word):emitted
      const deltas=mixed.decisions.filter(a=>family(a.language)==='en')
      measurements.push({carrier:trial.id,added:insert.key,conversation:insert.recording,input:hash(trial.mixed),
        duration:insert.duration,at,until,isolatedMatch:tokens(joinWords(alone.words),'en-GB').includes(insert.word),
        presentBefore:ambient.includes(insert.word),hits,occurrences,englishSelections:deltas.length,
        selectedAfter:deltas.some(d=>d.at>until),
        referenceWords:reference.length,controlErrors:errors(edits(reference,ambient)),
        residualErrors:errors(edits(reference,rest)),metrics:mixed.metrics})
    }
  }finally{runner.close()}
  arms.push({version,pin,measurements})
}
for(const t of items){t.original.fill(0);t.mixed.fill(0)}
for(const t of insertions)t.pcm.fill(0)
assert.deepEqual(arms[0].measurements.map(t=>t.input),arms[1].measurements.map(t=>t.input))
const totals=arms.map(({version,measurements:m})=>({
  version,clips:m.length,isolated:m.filter(r=>r.isolatedMatch).length,
  hits:m.filter(r=>r.hits===1&&!r.presentBefore).length,
  repeated:m.filter(r=>r.occurrences>1).length,
  spill:m.filter(r=>r.selectedAfter).length,
  extraEdits:m.reduce((v,r)=>v+r.residualErrors-r.controlErrors,0)
}))
const data={tag,n,skipped,stage:scope.stage,fleurs:scope.pin,ami:sha(raw),totals,arms,
  note:'Synthetic insertions at internal acoustic dips. Danish read speech with English AMI words of 0.16 to 1 second. Report presence within 200 ms of the inserted interval, isolated English control, false matches in the original, duplicates and residual edit counts. No whole-sentence bilingual WER. Added edits include any unresolved English insertion.'}
await mkdir('artifacts/paired/reports',{recursive:true})
await writeFile('artifacts/paired/reports/'+tag+'-insertions.json',JSON.stringify(data,null,2)+'\n',{flag:'wx'})
console.table(totals)
