// Concatenated minimum-permutation word error rate, per recording.
// Each speaker has an ordered transcript. Minimize sum of edit distances
// under one-to-one assignment, with unmatched streams paired with silence.
import { maximum } from '../diarization/score.ts'
import { tokens,edits,errors,percent } from './paired.ts'
export type Stream={id:string|null;text:string}
export function attributed(reference:Stream[],hypothesis:Stream[],locale:string){
  const read=(spans:Stream[])=>{
    const words=new Map<string|null,string[]>()
    for(const s of spans){
      const parts=tokens(s.text,locale)
      if(!parts.length)continue
      const group=words.get(s.id)??[]
      group.push(...parts)
      words.set(s.id,group)
    }
    return words
  }
  const ref=read(reference),hyp=read(hypothesis)
  if(ref.has(null))throw Error('Missing reference speaker')
  const known=[...ref.values()]
  let n=0,m=0
  for(const v of known)n+=v.length
  for(const v of hyp.values())m+=v.length
  const matrix=[...hyp.entries()].map(([id,a])=>({
    id,savings:known.map(b=>a.length+b.length-errors(edits(b,a)))
  }))
  // One unresolved stream for ordinary cpWER. The stricter diagnostic
  // gives no matching credit for unknown or multiple speaker labels.
  const unassigned=hyp.get(null)?.length??0
  const cp=n+m-maximum(matrix.map(v=>v.savings),ref.size)
  const strict=n+m-maximum(matrix.filter(v=>v.id!==null).map(v=>v.savings),ref.size)
  return {referenceSpeakers:ref.size,hypothesisSpeakers:hyp.size-Number(hyp.has(null)),
    n,m,unassigned,errors:cp,cpWER:percent(cp,n),strictErrors:strict,unassignedAsExtra:percent(strict,n)}
}
