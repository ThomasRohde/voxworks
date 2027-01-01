// Reconcile the fast ABI experiment and the additional acoustic
// development sample. Do not select or refit anything on test speech.
import { readFile,writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import assert from 'node:assert/strict'
import { family,sha } from './paired.ts'
import { identifyLocale } from '../../shared/languages.ts'
import { openingLanguage } from '../../shared/quality/selection.ts'
import type { Shortlist } from '../../shared/quality/posterior.ts'

const path='artifacts/paired/pilots'
const load=async(f:string)=>readFile(join(path,f+'.json'))
const master=await readFile('.scratch/paired/manifest.json')
const supplementary=await readFile('.scratch/paired/north/manifest.json')
const original=await load('development-ranking')
const extra=await load('development-north-checked')
const raw=JSON.parse(original.toString())
const north=JSON.parse(extra.toString())
for(const source of [raw,north]){
  assert.equal(source.stage,'development')
  assert.equal(source.manifest,sha(master))
}
for(const f of ['engine','lid','vad'])assert.equal(north[f],raw[f])
assert.equal(sha(supplementary),north.extra)
assert.equal(sha(await readFile('tests/accuracy/ranking.ts')),raw.script)
assert.equal(sha(await readFile('tests/accuracy/northern.ts')),north.script)
assert.equal(sha(await readFile('shared/quality/posterior.ts')),north.binding)
const frozen=JSON.parse(master.toString())
const increment=JSON.parse(supplementary.toString())
const held=new Set<string>()
const seen=new Set<string>()
const prompts=new Set<string>()
const primary=new Map<string,{locale:string;id:string}>()
for(const g of frozen.groups)for(const r of g.records){
  assert.match(r.id,/^[0-9]+$/)
  if(g.group==='development') primary.set(r.pcm,{locale:g.locale,id:r.id})
  else held.add(r.id)
}
const extraSelected:{locale:string;prompt:string}[]=increment.groups.flatMap(
 (g:{locale:string;records:{prompt:string}[]})=>g.records.map(r=>({locale:g.locale,prompt:r.prompt})))
assert.equal(raw.rows.length,primary.size)
assert.equal(north.rows.length,extraSelected.length)
const checks:{part:string;locale:string;before:boolean;after:boolean;changed:boolean}[]=[]
function add(part:string,locale:string,id:string,prompt:string,s?:Shortlist){
  assert(!held.has(prompt))
  assert(!seen.has(id))
  assert(!seen.has(locale+'|'+prompt))
  seen.add(id)
  seen.add(locale+'|'+prompt)
  prompts.add(prompt)
  const expected=family(locale)
  let after=s?.first
  if(s){
    const language=identifyLocale(s.first,'en-US')
    const second=identifyLocale(s.second,'en-US')
    assert(language&&second)
    const result=openingLanguage({language,probability:s.probability,
      second:{language:second,probability:s.alternative,voiced:s.voiced}})
    after=family(result.language)
  }
  checks.push({part,locale,before:s?.first===expected,after:after===expected,changed:after!==s?.first})
}
for(const item of raw.rows){
  const r=primary.get(item.id)
  assert(r&&r.locale===item.locale)
  const p=item.trace[item.decision]?.fast
  add('development',item.locale,item.id,r.id,p&&{
    first:p.first,probability:p.probability,voiced:p.voiced,
    second:p.ranked[1][0],alternative:p.ranked[1][1]})
}
for(const [i,item] of north.rows.entries()){
  assert.equal(item.locale,extraSelected[i].locale)
  assert.equal(item.prompt,extraSelected[i].prompt)
  add('extra',item.locale,item.id,item.prompt,item.trace[item.decision]?.rank)
}
function group(locale:string,part:string){
  const set=checks.filter(c=>(part==='both'||c.part===part)&&(locale==='all'||c.locale===locale))
  return {locale,part,n:set.length,errors:set.filter(c=>!c.before).length,
    remaining:set.filter(c=>!c.after).length,fixed:set.filter(c=>!c.before&&c.after).length,
    harm:set.filter(c=>c.before&&!c.after).length,changes:set.filter(c=>c.changed).length}
}
const groups=['both','development','extra'].flatMap(part=>
  ['all',...new Set(checks.map(c=>c.locale))].map(l=>group(l,part)).filter(g=>g.n))
const record={phase:'development',rule:sha(await readFile('shared/quality/selection.ts')),
  abi:north.binding,manifest:sha(master),extra:sha(supplementary),inputs:[sha(original),sha(extra)],
  prompts:prompts.size,groups,calls:north.calls,
  note:'Initial language only. The development cases informed the rule. The VAD and prediction are shared with the initial guess, no extra speech was used. WER and timing are separate experiments.'}
await writeFile(join(path,'development-selection.json'),JSON.stringify(record,null,2)+'\n',{flag:'wx'})
console.table(groups)
