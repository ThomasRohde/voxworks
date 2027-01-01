// Wall time is diagnostic only. Both speaker and word timestamps remain
// derived from 16 kHz samples. An event-loop stall can delay a whole burst of
// messages, so require a discrepancy on BOTH clocks for four seconds.
export class CaptureTiming {
  private segment?:{wall:number;audio:number}
  private check?:{wall:number;audio:number;sign:number;smallest:number}
  private paused=false
  private peak=0

  pause(paused:boolean){
    this.paused=paused
    this.segment=this.check=undefined
  }
  observe(wallMs:number, samples:number){
    if(this.paused||!Number.isFinite(wallMs)||!Number.isSafeInteger(samples)||samples<0)return this.peak
    const audio=samples/16
    if(!this.segment)this.segment={wall:wallMs,audio}
    const elapsed=wallMs-this.segment.wall
    const drift=elapsed-(audio-this.segment.audio)
    const gap=Math.abs(drift)
    if(gap<Math.max(500,.001*elapsed)){
      this.check=undefined
      return this.peak
    }
    const sign=Math.sign(drift)
    if(this.check?.sign!==sign)this.check={wall:wallMs,audio,sign,smallest:gap}
    const c=this.check
    c.smallest=Math.min(c.smallest,gap)
    if(wallMs-c.wall>=4000&&audio-c.audio>=4000){
      this.peak=Math.max(this.peak,Math.floor(c.smallest))
      this.check=undefined
    }
    return this.peak
  }
  get sustainedMs(){return this.peak}
}
