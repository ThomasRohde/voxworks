// Production segmentation has at most three active slots. Exhaustively
// assign each compatible pair or leave the slot unmatched, with a bound
// of (16+1)^3 paths independent of the duration of a call. Incoming order
// breaks ties. Candidate scores contain continuity and acoustic evidence.
export function joint<T extends {obs:{slot:number};centre:{id:string};score:number}>(pairs:T[]) {
  const options=new Map<number,T[]>()
  for(const d of pairs){
    if(!options.has(d.obs.slot))options.set(d.obs.slot,[])
    const list=options.get(d.obs.slot)!
    if(options.size>3||list.length>=16)throw RangeError('Unexpected speaker grid')
    if(!Number.isFinite(d.score))throw RangeError('Invalid speaker score')
    list.push(d)
  }
  const slots=[...options.values()]
  const current:T[]=[]
  let score=-Infinity
  let best:T[]=[]
  function visit(i:number,sum:number){
    if(i===slots.length){
      if(sum>score){best=current.slice();score=sum}
      return
    }
    for(const d of slots[i]){
      if(current.some(v=>v.centre.id===d.centre.id))continue
      current.push(d)
      visit(i+1,sum+d.score)
      current.pop()
    }
    visit(i+1,sum)
  }
  visit(0,0)
  return best
}
