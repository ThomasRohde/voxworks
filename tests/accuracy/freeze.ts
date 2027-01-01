// Produce a content-free evaluation manifest from an explicitly provisioned
// local corpus. This step cannot access a remote archive.
import assert from 'node:assert/strict'
import { readFile, readdir, lstat, writeFile, mkdir } from 'node:fs/promises'
import { join,resolve } from 'node:path'
import { createHash } from 'node:crypto'
import { tokens, sha } from './paired.ts'
import { waveSource } from '../../shared/audio.ts'
import type { Locale } from '../../shared/languages.ts'
import protocol from './protocol.json' with {type:'json'}
const location=resolve('.scratch/paired')
const lock=join(location,'manifest.json')
const protocolHash=sha(await readFile('tests/accuracy/protocol.json'))
const order=['development','validation','evaluation','reserve'] as const
const locales=Object.keys(protocol.languages) as Locale[]
const prior=process.argv[2]
assert(prior,'Supply the directory with previous .scratch/accuracy manifests')
const priorDir=resolve(prior)
const priorIDs=new Set<string>()
const priorSources=new Set<string>(),priorInputs=new Set<string>(),priorPrompts=new Set<string>()
for(const key of locales)priorIDs.add(key+'|1517')
priorSources.add('10598537490073721096.wav')
priorSources.add('10885549230041454053.wav')
const smoke=JSON.parse(await readFile('tests/speech/references.json','utf8'))
for(const key of [...locales,'da-DK-train']){
  const rows=JSON.parse(await readFile(join(priorDir,'../speakers/readers',key,'samples.json'),'utf8'))
  assert(rows.length>0)
  for(const sample of rows){
    const locale=key.slice(0,5)
    priorIDs.add(locale+'|'+sample.sentence)
    priorSources.add(sample.filename)
    priorInputs.add(sample.sha256)
    priorPrompts.add(locale+'|'+tokens(sample.reference,locale).join(' '))
  }
}
for(const sample of smoke) {
  priorSources.add(sample.source)
  const family=sample.lang==='en-GB'?'en-US':sample.lang==='nn-NO'?'nb-NO':sample.lang
  priorPrompts.add(family+'|'+tokens(sample.expected,family).join(' '))
  if(sample.sha256)priorInputs.add(sample.sha256)
}
for(const locale of ['da-DK','en-US']){
  for(const kind of ['dev','test','confirm']){
    const raw=await readFile(join(priorDir,locale,kind,'manifest.json'),'utf8').catch((e:NodeJS.ErrnoException)=>{
      if(e.code!=='ENOENT'||kind!=='confirm')throw e
      return undefined
    })
    let old
    if(raw)old=JSON.parse(raw)
    else{
      const history=JSON.parse(await readFile(join(priorDir,'../../artifacts/accuracy',locale+'-confirm-live.json'),'utf8'))
      assert.equal(history.results.length,96)
      const tsv=await readFile(join(location,'fleurs',locale,'test.tsv'),'utf8')
      const table=new Map(tsv.split(/\r?\n/u).map(row=>row.split('\t')).map(r=>[r[1],r]))
      old=history.results.map((r:{source:string;id:string;sha256:string})=>{
        const item=table.get(r.source)
        assert(item&&item[0]===String(r.id))
        return {...r,expected:item[2]}
      })
    }
    for(const sample of old){
      priorIDs.add(locale+'|'+sample.id)
      priorSources.add(sample.source)
      priorInputs.add(sample.sha256)
      priorPrompts.add(locale+'|'+tokens(sample.expected,locale).join(' '))
    }
  }
}

const names = new Set<string>(), inputs=new Set<string>(),prompts=new Set<string>(),pcmDigests=new Set<string>()
const partition=new Map<string,string>()
const data=[]
for(const locale of locales){
  const kinds=await readdir(join(location,'fleurs',locale))
  for(const group of order){
    if(group==='reserve'&&!kinds.includes(group))continue
    const base=join(location,'fleurs',locale,group)
    const raw=await readFile(join(base,'manifest.json'))
    const m=JSON.parse(raw.toString())
    assert.equal(m.locale,locale)
    assert.equal(m.group,group)
    assert.equal(m.protocol,protocolHash)
    const plan=protocol.splits[group]
    assert.equal(m.split,plan.split)
    const metadata=await readFile(join(location,'fleurs',locale,m.split+'.tsv'))
    assert.equal(m.metadata,sha(metadata))
    const references=new Map<string,string[]>()
    for(const line of metadata.toString().split(/\r?\n/u)){
      const row=line.split('\t')
      if(row.length>=3&&/^\d+\.wav$/u.test(row[1]))references.set(row[1],row)
    }
    assert.deepEqual(m.source,protocol.source)
    const records=[]
    let seconds=0,words=0
    for(const sample of m.rows){
      const {id,source,sha256,expected}=sample
      assert.match(source,/^[0-9]+\.wav$/)
      assert.match(String(id),/^[0-9]+$/)
      const official=references.get(source)
      assert(official&&official[0]===String(id)&&expected===official[2],'Reference differs from upstream transcription')
      if(m.split==='dev'){
        const key=String(id)
        assert(!partition.has(key)||partition.get(key)===group,'Translated prompt shared between development and validation')
        partition.set(key,group)
      }
      const normal=tokens(expected,locale)
      assert(normal.length)
      const token=locale+'|'+normal.join(' ')
      assert(!priorIDs.has(locale+'|'+id)&&!priorSources.has(source)&&!priorInputs.has(sha256)&&!priorPrompts.has(token),'Previously evaluated audio or text')
      assert(!names.has(locale+'|'+id)&&!inputs.has(sha256)&&!prompts.has(token),'Duplicate audio, prompt or text')
      names.add(locale+'|'+id)
      inputs.add(sha256)
      prompts.add(token)
      const path=join(base,source)
      assert((await lstat(path)).isFile())
      const audio=await readFile(path)
      assert.equal(sha(audio),sha256)
      const wave=await waveSource(new Blob([audio]))
      assert(wave&&wave.duration>0)
      const h=createHash('sha256')
      let frames=0
      for await(const x of wave.chunks()){
        h.update(x)
        frames+=x.length
      }
      const pcm=h.digest('hex')
      assert(!pcmDigests.has(pcm),'Duplicate normalized PCM')
      pcmDigests.add(pcm)
      words+=normal.length
      seconds+=frames/16000
      records.push({id:String(id),input:sha256,pcm,frames,referenceHash:sha(expected),words:normal.length})
    }
    const minWords='minWords' in plan?plan.minWords:0
    const sufficient=records.length>=plan.min&&words>=minWords
    assert(records.length>0)
    data.push({locale,group,source:m.source.id,split:m.split,metadata:m.metadata,hash:sha(raw),hours:seconds/3600,words,n:records.length,sufficient,records})
  }
}
const frozen={version:1,protocol:protocolHash,citation:protocol.source,groups:data}
const content=JSON.stringify(frozen,null,2)+'\n'
await mkdir(location,{recursive:true})
if(process.argv.includes('--check'))assert.equal(await readFile(lock,'utf8'),content)
else await writeFile(lock,content,{flag:'wx'})
console.log('Content lock',sha(content))
console.table(data.map(({locale,group,hours,words,n,sufficient})=>({locale,group,hours,words,n,sufficient})))
