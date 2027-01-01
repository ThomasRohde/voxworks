// Content-free error accounting in the offline maintainer evaluator.
// Attribution to dates, names and units is a surface proxy. It does not
// turn a disagreement into a financial fact or a true word probability.
import assert from 'node:assert/strict'
import { flagsFor, type Flag } from '../../shared/quality/evidence.ts'
import { focuses, fits, passageSeconds, type Filter } from '../../shared/quality/focus.ts'
import { locate, type Issue } from '../../shared/quality/lens.ts'
import type { Locale } from '../../shared/languages.ts'
import { tokens, edits, errors } from './paired.ts'

export type Op='same'|'sub'|'del'|'ins'
export interface Step {ref:number;hyp:number;op:Op}
// Same tie order as paired.ts. Retain one byte per cell on short inputs.
// For long-form WER use the two-row scorer, never silently truncate a meeting.
export function path(ref:string[],hyp:string[]) {
  const width=hyp.length+1
  if(width*(ref.length+1)>4_000_000)return
  const trail=new Uint8Array((ref.length+1)*width)
  let a=Uint32Array.from({length:width},(_,i)=>i), b=new Uint32Array(width)
  for(let j=1;j<width;j++)trail[j]=3
  for(let i=1;i<=ref.length;i++){
    trail[i*width]=2
    b[0]=i
    for(let j=1;j<width;j++){
      const mismatch=Number(ref[i-1]!==hyp[j-1])
      const diag=a[j-1]+mismatch,del=a[j]+1,ins=b[j-1]+1
      const code=diag<=del&&diag<=ins?mismatch:del<=ins?2:3
      trail[i*width+j]=code
      b[j]=code===2?del:code===3?ins:diag
    }
    const temp=a;a=b;b=temp
  }
  let i=ref.length,j=hyp.length
  const steps:Step[]=[]
  while(i||j){
    const c=trail[i*width+j]
    if(c!==3)i--
    if(c!==2)j--
    steps.push({ref:i,hyp:j,op:(['same','sub','del','ins'] as const)[c]})
  }
  steps.reverse()
  assert.equal(steps.filter(s=>s.op!=='same').length,errors(edits(ref,hyp)))
  return steps
}

export const critical=['number','date','unit','currency','identity','negation','commitment'] as const
export type Critical=typeof critical[number]
function tags(raw:string,lang:Locale) {
  const result:Set<Flag>[]=[]
  for(const word of raw.normalize('NFC').trim().split(/\s+/u)){
    const parts=tokens(word,lang)
    for(const part of parts){
      const f=new Set(flagsFor(part,lang))
      const previous=result.at(-1)
      if(previous?.has('number')&&flagsFor('1 '+part,lang).includes('unit'))f.add('unit')
      // Conservative title-case proxy excludes ordinary opening words.
      // Score abbreviations and camel case even at the beginning.
      if(result.length&&/^\p{Lu}\p{Ll}/u.test(word)&&part===parts[0])f.add('identity')
      if(/^\p{Lu}{2,}/u.test(word)||/\p{Ll}\p{Lu}/u.test(word))f.add('identity')
      if(/\p{N}[./-]\p{N}{1,2}[./-]\p{N}/u.test(word))f.add('date')
      if(/^May\b/u.test(word)&&/\p{N}/u.test(raw))f.add('date')
      result.push(f)
    }
  }
  return result
}
function band(text:string,issue:Issue,lang:Locale){
  const pos=locate(text,issue)
  if(!pos)return
  return {a:tokens(text.slice(0,pos.start),lang).length,b:tokens(text.slice(0,pos.end),lang).length}
}
export function inspect(ref:string,hyp:string,lang:Locale,issues:Issue[]) {
  const a=tokens(ref,lang),b=tokens(hyp,lang),alignment=path(a,b)
  if(!alignment)return {tooLong:true} as const
  const left=tags(ref,lang),right=tags(hyp,lang)
  // Locale-aware lowercasing of a complete word must preserve token count.
  assert.equal(left.length,a.length)
  assert.equal(right.length,b.length)
  const byKind=critical.map(kind=>({kind,total:0,correct:0,sub:0,del:0,ins:0}))
  const missed:number[]=[],changed:number[]=[]
  for(const step of alignment){
    const {op,ref:i,hyp:j}=step
    if(op==='del')missed.push(j)
    else if(op!=='same')changed.push(j)
    for(const row of byKind){
      if(op==='ins'){
        if(right[j].has(row.kind))row.ins++
      }else if(left[i].has(row.kind)){
        row.total++
        if(op==='same')row.correct++
        else row[op]++
      }
    }
  }
  const spans=issues.map(q=>band(hyp,q,lang))
  function coverage(filter: Filter){
    const selected: Issue[]=[]
    const covered=new Set<number>(),errorsCaught=new Set<string>()
    let judged=0,withErrors=0
    const categories=new Map<Flag,{flag:Flag;total:number;judged:number;withErrors:number}>()
    for(let j=0;j<issues.length;j++){
      if(!fits(issues[j],filter))continue
      selected.push(issues[j])
      const span=spans[j]
      let hit=false
      if(span){
        judged++
        for(let i=span.a;i<span.b;i++)covered.add(i)
        for(let i=0;i<changed.length;i++){
          if(changed[i]>=span.a&&changed[i]<span.b){errorsCaught.add('w'+i);hit=true}
        }
        for(let i=0;i<missed.length;i++){
          // A deletion has no hypothesis token. Assign its boundary to the
          // following word, to the final passage or to an explicit empty gap.
          const position=missed[i]
          if(position>=span.a&&(position<span.b||(position===span.b&&(span.a===span.b||span.b===b.length)))){
            errorsCaught.add('d'+i);hit=true
          }
        }
        if(hit)withErrors++
      }
      for(const flag of issues[j].flags){
        const v=categories.get(flag)??{flag,total:0,judged:0,withErrors:0}
        v.total++;v.judged+=Number(!!span);v.withErrors+=Number(hit)
        categories.set(flag,v)
      }
    }
    return {passages:selected.length,judged,withErrors,unlocated:selected.length-judged,
      words:covered.size,emitted:b.length,errors:missed.length+changed.length,
      errorsCaught:errorsCaught.size,seconds:passageSeconds(selected),categories:[...categories.values()]}
  }
  return {
    tooLong:false,byKind,review:coverage('all'),
    focus:focuses.map(name=>{
      const {passages,judged,withErrors,words,errorsCaught,seconds}=coverage(name)
      return {name,passages,judged,withErrors,words,errorsCaught,seconds}
    })
  } as const
}

export function distribution(data:number[]){
  const values=data.filter(v=>Number.isFinite(v)&&v>=0).sort((a,b)=>a-b)
  const p=(n:number)=>values.length?values[Math.ceil(n*values.length)-1]:null
  return {n:values.length,p50:p(.5),p95:p(.95),max:values.at(-1)??null}
}
