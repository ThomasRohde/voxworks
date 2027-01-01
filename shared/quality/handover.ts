// A bilingual handover needs two disjoint speech windows agreeing on
// the same alternative. No inference from speaker ID or vocabulary.
import type { Detected } from '../asr.ts'
import type { Locale } from '../languages.ts'
import { rate } from '../audio.ts'
import { sameLanguage,inspectSignal,type Window } from './window.ts'

export interface Handover {start:number;end:number;language:Locale}
const samples=2.8*rate
export class SwitchWatch {
  private due=samples
  private previous?:{to:number;reading:Detected}
  constructor(private readonly active:Locale) {}
  next(window:Window){
    const to=window.samples
    if(to<this.due)return
    this.due=to+samples
    const input=window.copy(to-samples,to)
    if(input){
      // A few hundred ms of a name or background noise cannot supply
      // either vote. The language model has its own VAD as well.
      const level=inspectSignal(input)
      if(level.inspect&&level.active>=35)return {input,to}
      input.fill(0)
    }
    this.previous=undefined
  }
  accept(to:number,reading:Detected|null):Handover|undefined{
    const before=this.previous
    this.previous=undefined
    if(!reading||!Number.isFinite(reading.probability)||
      reading.probability<.5||sameLanguage(this.active,reading.language)||
      !['da-DK','en-GB'].includes(reading.language))return
    if(before&&before.to+samples<=to&&to-before.to<=samples+.24*rate&&
       sameLanguage(before.reading.language,reading.language)&&
       Math.max(reading.probability,before.reading.probability)>=.82){
       return {start:(before.to-samples)/rate,end:to/rate,language:reading.language}
    }
    this.previous={to,reading}
  }
}
