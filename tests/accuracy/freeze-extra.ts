// Optional, separated validation corpora. Read local inputs only.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile,writeFile,mkdir,lstat } from 'node:fs/promises'
import { join } from 'node:path'
import { waveSource } from '../../shared/audio.ts'
import type { Locale } from '../../shared/languages.ts'
import { collection,dataset,lockName,samples } from './corpora.ts'
import { sha,tokens } from './paired.ts'
import protocol from './protocol.json' with {type:'json'}
const set=dataset(process.argv[2])
assert(set!=='fleurs','Use the independent FLEURS freeze')
const spec=collection[set]
const root=join('.scratch','paired')
const lock=join(root,lockName(set))
const pin={
  northfresh:{...protocol.source},
  british:{id:spec.id,license:'CC-BY-SA-4.0',revision:'c4edc0328629278b1ba4288eec8615ba2bdff43137c88823629a56171a404da3',url:'https://www.openslr.org/83/'},
  npsc:{id:spec.id,license:'CC0-1.0',revision:'',url:'https://huggingface.co/datasets/NbAiLab/NPSC'},
  parliament:{id:spec.id,license:'Folketing open data and TV',revision:'e1b7096db63c7d996a8220b13780a547a88a9af0',url:'https://ftspeech.github.io/LICENSE.html'},
  earnings:{id:spec.id,license:'CC-BY-SA-4.0',revision:'c05ab6fd8b4b627d123c922a22a39e993dd37635',url:'https://github.com/revdotcom/speech-datasets/tree/main/earnings22'},
}[set]
const groups=[]
const smoke=JSON.parse(await readFile('tests/speech/references.json','utf8')) as {
  source:string;lang:string;expected:string
}[]
const seen=new Set<string>()
const texts=new Set<string>()
const speakers=new Map<string,string>()
const intervals=new Map<string,{start:number;end:number}[]>()
const used=new Set<string>()
if(set==='northfresh'){
  const plan=JSON.parse(await readFile('tests/accuracy/northern-confirm.json','utf8'))
  for(const [name,digest] of Object.entries(plan.inputs)){
    assert(/^(?:tests\/accuracy|shared\/quality|\.scratch\/paired)\/[a-z0-9/-]+\.(?:json|py|ts)$/u.test(name))
    assert.equal(sha(await readFile(name)),digest)
  }
  for(const g of JSON.parse(await readFile(join(root,'manifest.json'),'utf8')).groups){
    for(const r of g.records){used.add(r.id);used.add(r.input);used.add(r.referenceHash);seen.add(r.pcm)}
  }
  for(const g of JSON.parse(await readFile(join(root,'north/manifest.json'),'utf8')).groups){
    for(const r of g.records){used.add(r.prompt);used.add(r.input);used.add(r.referenceHash)}
  }
}
if(set==='npsc'){
  for(const item of smoke){
    if(!['nb-NO','nn-NO'].includes(item.lang))continue
    const id=/^(\d{8})-\d+_(\d+)_(\d+)\.mp3$/u.exec(item.source)
    if(!id)continue
    const list=intervals.get(id[1])??[]
    list.push({start:Number(id[2])-1000,end:Number(id[3])+1000})
    intervals.set(id[1],list)
    for(const l of spec.locales)texts.add(l+'|'+tokens(item.expected,l).join(' '))
  }
  assert(intervals.size,'No Norwegian smoke item found')
}
for(const locale of spec.locales as Locale[])for(const group of spec.stages){
  const {base,hash,rows,content}=await samples(set,group,locale)
  if(set==='npsc'){
    assert.equal(content.source.reference,'sentence_text')
    assert.equal(content.source.license,pin.license)
    assert.equal(content.source.url,pin.url)
    assert.match(content.source.revision,/^[a-f0-9]{40}$/)
    if(pin.revision)assert.equal(content.source.revision,pin.revision)
    pin.revision=content.source.revision
  }
  if(set==='british'){
    for(const name of ['id','license','url','revision'] as const)assert.equal(content.source[name],pin[name])
    assert.equal(sha(await readFile(join(root,'british','line_index_all.csv'))),pin.revision)
    assert.equal(sha(await readFile(join(root,'british','LICENSE'))),'bae5ccc863235f984a52c07d011e48a86c0c12f923be2dedd8624c7abdc22c6c')
    assert.equal(rows.length,180)
    assert.equal(new Set(rows.map(r=>r.reference)).size,rows.length)
    for(const region of ['midlands','northern','scottish','southern','welsh']){
      assert.equal(rows.filter(r=>r.region===region).length,36)
    }
  }
  if(set==='northfresh'){
    assert.equal(content.locale,locale)
    assert.equal(content.group,'confirm')
    assert.equal(content.split,'train')
    assert.deepEqual(content.source,pin)
    assert.equal(content.prior,sha(await readFile(join(root,'manifest.json'))))
    assert.equal(content.dev,sha(await readFile(join(root,'north/manifest.json'))))
    assert.equal(rows.length,160)
    const tsv=await readFile(join(root,'fleurs',locale,'train.tsv'))
    assert.equal(content.metadata,sha(tsv))
    const ref=new Map(tsv.toString().split(/\r?\n/u).map(s=>s.split('\t')).map(r=>[r[1],r]))
    for(const item of rows){
      const original=ref.get(item.source)
      assert(original&&original[0]===item.id&&original[2]===item.expected)
      for(const value of [item.id,item.sha256,sha(item.expected)]){
        assert(!used.has(value),'Overlapping confirmation material')
        used.add(value)
      }
    }
  }
  if(set==='parliament'){
    assert.equal(hash,group==='test'?'fe8c1714fc1b6ebc934963c8407ebf9f9df036f75d5611162df9091bc41ed6bd':
      '0b8dad028486813f0d9afacbe22e6fd3d2a3671661fd29ae7ffc938979ea4f9d','Different historical selection')
  }
  const records=[]
  let seconds=0,words=0
  for(const sample of rows){
    let who:string|undefined
    if(set==='npsc'){
      assert.equal(sample.sentence_language_code.toLowerCase(),locale.toLowerCase())
      assert(Number.isSafeInteger(sample.speaker))
      who=String(sample.speaker)
      const list=intervals.get(sample.day)??[]
      assert(list.every(v=>sample.endMs<=v.start||sample.startMs>=v.end))
      list.push({start:sample.startMs,end:sample.endMs})
      intervals.set(sample.day,list)
    }
    if(set==='british'){
      // Group by repeated anonymous FileID prefix. Do not equate this
      // inferred grouping with verified speaker identities or geography.
      assert.match(sample.group,/^[a-f0-9]{16}$/u)
      assert.match(sample.member,/^[a-f0-9]{64}$/u)
      who=sample.group
    }
    if(set==='parliament'){
      assert.match(sample.id,/^S\d+_/)
      who=sample.id.split('_')[0]
    }
    if(who&&!speakers.has(who))speakers.set(who,'s'+(speakers.size+1))
    assert.match(sample.source,/^\d+\.wav$/)
    const path=join(base,sample.source)
    assert((await lstat(path)).isFile())
    const file=await readFile(path)
    assert.equal(sha(file),sample.sha256)
    const input=await waveSource(new Blob([file]))
    assert(input)
    const h=createHash('sha256')
    let frames=0
    for await(const part of input.chunks()){h.update(part);frames+=part.length}
    const pcm=h.digest('hex')
    assert(!seen.has(pcm)&&frames>0)
    seen.add(pcm)
    const units=tokens(sample.expected,locale)
    const text=locale+'|'+units.join(' ')
    assert(units.length>0)
    assert(!texts.has(text),'Duplicate reference')
    texts.add(text)
    seconds+=frames/16000
    words+=units.length
    records.push({id:set==='northfresh'?sample.id:String(records.length),input:sample.sha256,pcm,frames,referenceHash:sha(sample.expected),
      words:units.length,speaker:who?speakers.get(who):undefined})
  }
  groups.push({locale,group,source:spec.id,hash,hours:seconds/3600,words,n:records.length,
    sufficient:records.length>=100&&words>=2000,records})
}
const record={version:1,protocol:sha(await readFile('tests/accuracy/protocol.json')),citation:pin,groups}
const bytes=JSON.stringify(record,null,2)+'\n'
await mkdir(root,{recursive:true})
if(process.argv.includes('--check'))assert.equal(await readFile(lock,'utf8'),bytes)
else await writeFile(lock,bytes,{flag:'wx'})
console.log('Content lock',sha(bytes))
console.table(groups.map(({locale,group,hours,words,n,sufficient})=>({locale,group,hours,words,n,sufficient})))
