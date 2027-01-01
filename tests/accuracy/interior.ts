import {rate} from '../../shared/audio.ts'

// A brief, low-energy valley near the middle of the recording. Do not cut
// any of the original speech or use an ASR hypothesis to place the insert.
export function interior(pcm:Float32Array) {
  const size=rate*.01
  const energy=[]
  let peak=0
  for(let i=0;i+size<=pcm.length;i+=size){
    let s=0
    for(let k=i;k<i+size;k++)s+=pcm[k]*pcm[k]
    s=Math.sqrt(s/size)
    peak=Math.max(peak,s)
    energy.push(s)
  }
  if(peak<.004)return
  let at:number|undefined,longest=0,count=0
  for(let i=Math.ceil(energy.length*.26);i<energy.length*.74;i++){
    count=energy[i]<peak*.045?count+1:0
    if(count<8||count<=longest)continue
    const middle=i+1-Math.ceil(count/2)
    if(energy.slice(Math.max(0,i-count-100),i-count+1).some(v=>v>peak*.1)&&
       energy.slice(i+1,i+101).some(v=>v>peak*.1)){
      longest=count
      at=middle*size
    }
  }
  return at
}
