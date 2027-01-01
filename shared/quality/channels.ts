// Work on copies only. Never assign a channel number to a person.
// Preserve the ordinary downmix unless it cancels energy, one channel
// has disappeared, or the same signal is measurably damaged on one side.
export type ChannelMode='dual-mono'|'left'|'right'|'phase'|'stereo'|'different'
export interface ChannelCheck {
  mode:ChannelMode
  correlation:number
  left:number
  right:number
  samples:number
  leftClips:number
  rightClips:number
}
function analyze(a:Float32Array,b:Float32Array) {
  if(a.length!==b.length)throw Error('Channel lengths differ')
  let aa=0,ab=0,bb=0,l=0,r=0,onlyA=0,onlyB=0
  for(let i=0;i<a.length;i+=320){
    let u=0,v=0
    const end=Math.min(a.length,i+320)
    for(let j=i;j<end;j++){
      const x=Number.isFinite(a[j])?a[j]:0
      const y=Number.isFinite(b[j])?b[j]:0
      u+=x*x
      v+=y*y
      ab+=x*y
      l+=Number(Math.abs(x)>=.999)
      r+=Number(Math.abs(y)>=.999)
    }
    aa+=u;bb+=v
    if(u>v*100&&u>.0001)onlyA++
    if(v>u*100&&v>.0001)onlyB++
  }
  return {aa,bb,ab,l,r,onlyA,onlyB}
}
export function channels(a:Float32Array,b:Float32Array):ChannelCheck {
  const {aa,bb,ab,l,r,onlyA,onlyB}=analyze(a,b)
  const n=a.length
  const correlation=aa&&bb?Math.min(1,Math.max(-1,ab/Math.sqrt(aa*bb))):0
  const silent=Math.max(1,n)*1e-12
  const clips=Math.max(2,n*.004)
  let mode:ChannelMode='stereo',left=.5,right=.5
  if(aa<=silent&&bb<=silent)mode='dual-mono'
  else if(bb<=silent)mode='left'
  else if(aa<=silent)mode='right'
  else if(correlation<-.95)mode='phase'
  else if(correlation>.94){
    if(l>=clips&&l>6*r&&bb>aa*.01)mode='right'
    else if(r>=clips&&r>6*l&&aa>bb*.01)mode='left'
    else if(correlation>.999&&Math.abs(aa-bb)<.01*aa)mode='dual-mono'
    else if(aa>bb*100)mode='left'
    else if(bb>aa*100)mode='right'
  }
  else if(onlyA>=3&&onlyB>=3)mode='different'
  if(mode==='right'){left=0;right=1}
  if(mode==='left'){left=1;right=0}
  if(mode==='phase'){
    // Keep a consistent polarity through changes of relative level.
    right=bb>aa*100||l>=clips&&l>6*r?-1:0
    left=right===0?1:0
  }
  return {mode,correlation,left,right,samples:n,leftClips:l,rightClips:r}
}
export function downmix(a:Float32Array,b:Float32Array,report?:(x:ChannelCheck)=>void){
  const check=channels(a,b)
  report?.(check)
  const pcm=new Float32Array(a.length)
  for(let i=0;i<a.length;i++){
    const x=Number.isFinite(a[i])?a[i]:0,y=Number.isFinite(b[i])?b[i]:0
    pcm[i]=Math.max(-1,Math.min(1,check.left*x+check.right*y))
  }
  return pcm
}
