// Secondary sensitivity analysis for translated prompts. A draw samples the
// whole identifier block, including every locale represented by that ID.
// The primary paired estimate remains language-stratified by recording.
import assert from 'node:assert/strict'

export type Entry = {locale:string;id:string;words:number;before:number;after:number}
export function clusterPrompts(rows:Entry[],rounds:number,seed:number){
  assert(Number.isInteger(rounds)&&rounds>0)
  assert(Number.isInteger(seed)&&seed>0)
  const languages=[...new Set(rows.map(r=>r.locale))].sort()
  assert(languages.length>1)
  const members=new Map<string,Entry[]>()
  for(const entry of rows){
    assert(entry.id&&entry.locale&&entry.words>0)
    for(const n of [entry.words,entry.before,entry.after])assert(Number.isSafeInteger(n)&&n>=0)
    const group=members.get(entry.id)??[]
    assert(!group.some(v=>v.locale===entry.locale),'Repeated prompt within a locale')
    group.push(entry)
    members.set(entry.id,group)
  }
  const ids=[...members.keys()].sort()
  const groups=ids.map(id=>members.get(id)!.map(r=>[languages.indexOf(r.locale)*3,r.words,r.before,r.after]))
  const sums=new Float64Array(languages.length*3)
  const accumulate=(block:number[][])=>{
    for(const [offset,n,a,b] of block){
      sums[offset]+=n
      sums[offset+1]+=a
      sums[offset+2]+=b
    }
  }
  const calculate=()=>{
    let n=0,a=0,b=0,x=0,y=0
    for(let i=0;i<sums.length;i+=3){
      if(!sums[i])return
      n+=sums[i];a+=sums[i+1];b+=sums[i+2]
      x+=sums[i+1]/sums[i]
      y+=sums[i+2]/sums[i]
    }
    return {
      points:100*(y-x)/languages.length,
      relativeReduction:x?100*(x-y)/x:null,
      pooled:100*(b-a)/n,
      relativePooled:a?100*(a-b)/a:null
    }
  }
  groups.forEach(accumulate)
  const point=calculate()
  assert(point)
  let state=seed>>>0
  function draw(){
    state^=state<<13
    state^=state>>>17
    state^=state<<5
    return Math.floor((state>>>0)/4294967296*groups.length)
  }
  const samples: Array<NonNullable<ReturnType<typeof calculate>>>=[]
  for(let t=0;t<rounds;t++){
    sums.fill(0)
    for(let j=0;j<groups.length;j++)accumulate(groups[draw()])
    const s=calculate()
    if(s)samples.push(s)
  }
  function bounds(key:keyof NonNullable<ReturnType<typeof calculate>>){
    const values=samples.flatMap(s=>s[key]===null?[]:[s[key]]).sort((a,b)=>a-b)
    const m=values.length-1
    return {valid:values.length,ci95:m>0&&ids.length>=2?[values[Math.floor(.025*m)],values[Math.ceil(.975*m)]]:null}
  }
  return {unit:'shared prompt ID',rounds,seed,languages,recordings:rows.length,clusters:ids.length,
    multiple:groups.filter(g=>g.length>1).length,excludedMissingLocale:rounds-samples.length,
    point,points:bounds('points'),relativeReduction:bounds('relativeReduction'),
    pooled:bounds('pooled'),relativePooled:bounds('relativePooled')}
}
