// Explicit, non-interchangeable corpora. Each runs in a separate directory.
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { readFile } from 'node:fs/promises'
import protocol from './protocol.json' with {type:'json'}
import type { Locale } from '../../shared/languages.ts'
import { sha } from './paired.ts'
export const collection={
  fleurs:{id:protocol.source.id,locales:Object.keys(protocol.languages),stages:Object.keys(protocol.splits)},
  northfresh:{id:protocol.source.id,locales:['sv-SE','nb-NO'],stages:['confirm']},
  british:{id:'OpenSLR/83',locales:['en-GB'],stages:['evaluation']},
  npsc:{id:'NbAiLab/NPSC',locales:['nb-NO','nn-NO'],stages:['evaluation']},
  parliament:{id:'alexandrainst/ftspeech',locales:['da-DK'],stages:['test','confirm']},
  earnings:{id:'revdotcom/earnings22',locales:['en-US'],stages:['test','confirm']},
}
export type Dataset=keyof typeof collection
export function dataset(name:string):Dataset{
  assert(Object.hasOwn(collection,name),'Unknown corpus')
  return name as Dataset
}
export const lockName=(set:Dataset)=>set==='fleurs'?'manifest.json':set+'.json'
export const runFolder=(set:Dataset,stage:string)=>set==='fleurs'?stage:set+'-'+stage
export async function samples(set:Dataset,stage:string,locale:Locale){
  assert(collection[set].locales.includes(locale)&&collection[set].stages.includes(stage))
  const base=set==='fleurs'?join('.scratch','paired','fleurs',locale,stage)
    :set==='npsc'||set==='british'||set==='northfresh'?join('.scratch','paired',set,locale)
    :join('.scratch','accuracy',locale,(set==='earnings'?'calls-':'ft-')+stage)
  const raw=await readFile(join(base,'manifest.json'))
  const content=JSON.parse(raw.toString())
  const rows=Array.isArray(content)?content:content.rows
  assert(Array.isArray(rows))
  return {base,hash:sha(raw),rows,content}
}
