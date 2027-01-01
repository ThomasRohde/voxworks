// Deterministic paired stress inputs. These are transformations of the
// selected human recordings. They are NOT additional independent recordings.
import { rate } from '../../shared/audio.ts'
const clip=(x:number)=>Math.max(-1,Math.min(1,x))
export function random(seed=0xfde5){
  let x=seed>>>0
  return ()=>{
    x^=x<<13;x^=x>>>17;x^=x<<5
    return (x>>>0)/2147483648-1
  }
}
function pace(pcm:Float32Array,speed:number){
  return Float32Array.from({length:Math.round(pcm.length/speed)},(_,i)=>{
    const phase=i*speed,j=Math.floor(phase),a=pcm[j]??0,b=pcm[j+1]??a
    return a+(b-a)*(phase-j)
  })
}
function noisy(pcm:Float32Array,db:number){
  const n=random(122631)
  const rms=Math.sqrt(pcm.reduce((s,x)=>s+x*x,0)/pcm.length)
  const scale=rms*10**(-db/20)*Math.sqrt(3)
  return pcm.map(x=>clip(x+scale*n()))
}
// 8 kHz, simple 4 kHz roll-off, logarithmic companding and 8-bit
// quantization. A telephone-band proxy, not a conformant codec.
function telephone(pcm:Float32Array){
  const half=Float32Array.from({length:Math.ceil(pcm.length/2)},(_,i)=>{
    const j=i*2
    const x=clip(((pcm[j-1]??0)+2*(pcm[j]??0)+(pcm[j+1]??0))*.25)
    const byte=Math.round(Math.log1p(255*Math.abs(x))/Math.log(256)*127)
    return Math.sign(x)*(Math.exp(byte*Math.log(256)/127)-1)/255
  })
  return pcm.map((_,i)=>i%2?(half[i>>1]+(half[(i>>1)+1]??0))*.5:half[i>>1])
}
export function stereoWave(a:Float32Array,b:Float32Array){
  if(a.length!==b.length)throw Error('Channel lengths differ')
  const data=Buffer.alloc(44+4*a.length)
  data.write('RIFF',0);data.writeUInt32LE(data.length-8,4)
  data.write('WAVEfmt ',8);data.writeUInt32LE(16,16)
  data.writeUInt16LE(1,20);data.writeUInt16LE(2,22)
  data.writeUInt32LE(rate,24);data.writeUInt32LE(rate*4,28)
  data.writeUInt16LE(4,32);data.writeUInt16LE(16,34)
  data.write('data',36);data.writeUInt32LE(4*a.length,40)
  for(let i=0;i<a.length;i++){
    data.writeInt16LE(Math.round(32767*clip(a[i])),44+i*4)
    data.writeInt16LE(Math.round(32767*clip(b[i])),46+i*4)
  }
  return data
}

export const transformations=['original','post-silence','very-quiet','level-drop','snr15','snr5','clip','echo','slow','fast','telephone','dual-mono','lost-side','phase','bad-left'] as const
export type Treatment=typeof transformations[number]
export function treatment(pcm:Float32Array,kind:Treatment){
  const peak=Math.max(1/32768,pcm.reduce((s,x)=>Math.max(s,Math.abs(x)),0))
  const quiet=.001/peak
  switch(kind) {
    case 'original':return pcm.slice()
    case 'post-silence': {
      const out=new Float32Array(pcm.length+12*rate)
      out.set(pcm,12*rate)
      return out
    }
    case 'very-quiet':return pcm.map(x=>x*quiet)
    case 'level-drop':return pcm.map((x,i)=>i<pcm.length*.35?x:x*quiet)
    case 'snr15':return noisy(pcm,15)
    case 'snr5':return noisy(pcm,5)
    case 'clip':return pcm.map(x=>clip(x*4/peak))
    case 'echo':return pcm.map((x,i)=>clip(x+.42*(pcm[i-2400]??0)))
    case 'telephone':return telephone(pcm)
    case 'slow':return pace(pcm,.85)
    case 'fast':return pace(pcm,1.2)
    case 'phase':return stereoWave(pcm,pcm.map(x=>-x))
    case 'dual-mono':return stereoWave(pcm,pcm)
    case 'lost-side':return stereoWave(new Float32Array(pcm.length),pcm)
    case 'bad-left':return stereoWave(pcm.map(x=>clip(x*1.5/peak)),pcm.map(x=>x*.7/peak))
  }
}

export const controls=['silence','chords','noise','transients'] as const
export function control(kind:typeof controls[number],seconds=12) {
  const pcm=new Float32Array(seconds*rate)
  const noise=random(1234)
  for(let i=0;i<pcm.length;i++){
    const t=i/rate
    if(kind==='noise')pcm[i]=.02*noise()
    if(kind==='transients')pcm[i]=i%8000===0?.8:0
    if(kind==='chords'){
      const f=[220,261.63,293.66,196][Math.floor(t)%4]
      const a=2*Math.PI*f*t
      pcm[i]=.065*Math.sin(Math.PI*(t%1))*(Math.sin(a)+Math.sin(a*1.25)+Math.sin(a*1.5))
    }
  }
  return pcm
}
