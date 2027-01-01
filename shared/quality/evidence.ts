import type { Locale } from '../languages.ts'
import { joinWords, type Word } from '../asr.ts'
import { code, sameLanguage, type Range, type RetryReason } from './window.ts'

// These are review triggers. They are never presented as calibrated
// probabilities and no text is generated from this list.
export const flags = ['omission','language','disagreement','audio','number','date','currency','unit','negation','identity','commitment','speaker'] as const
export type Flag = typeof flags[number]
const sensitive = new Set<Flag>(['number','date','currency','unit','negation','identity','commitment'])
const match = (set:string) => new Set(set.split(' '))
const negatives:Record<string,Set<string>> = {
  en:match("no nor never isn't aren't wasn't weren't can't couldn't cannot not won't wouldn't shouldn't don't doesn't didn't haven't hasn't hadn't without none nothing"),
  da:match('nej ikke ingen intet aldrig uden ikke aldrig intet ingenting'),
  sv:match('nej ej inte ingen inget inga aldrig utan ingenting'),
  no:match('nei ikkje ikke ingen aldri uten utan ingenting'),
  fi:match('ei en et emme ette eivät koskaan älä älkää ilman'),
  lt:match('ne nebus nėra niekada nieko be negali niekas')
}
const amounts=match('kr krone kroner kronor øre öre euro euros cent cents dollar dollars pounds pence dkk nok sek eur usd gbp procent per mille prosent procenttia procentų procentai eurų')
const actions=match('agreed agree promise promised transfer pay approve cancel commit send sign instruct submit approved rejected refused accept accepted reject besluttet aftalt lover godkend godkendt accepteret afvist betal overfør send underskriv betala överför godkänn bekräfta avtalat beslutat vedtatt godkjent betal godkjenn overfør maksa hyväksy hyväksytty siirrä sovittu vahvista perua peruuttaa päätetty patvirtinti pervesti sumokėti sutarta nuspręsta')
// Keep number words and calendar terms local. "to" in an English
// sentence and "du" in a Danish one are common counterexamples.
const numbers:Record<string,Set<string>>={
  en:match('zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen twenty thirty forty fifty sixty seventy eighty ninety hundred thousand million billion trillion half quarter'),
  da:match('nul én ét to tre fire fem seks syv otte ni ti elleve tolv tretten fjorten femten seksten sytten atten nitten tyve tredive fyrre halvtreds tres halvfjerds firs halvfems hundrede tusind millioner million milliard milliarder halvanden'),
  sv:match('noll ett två tre fyra fem sex sju åtta nio tio elva tolv tretton fjorton femton sexton sjutton arton nitton tjugo trettio fyrtio femtio sextio sjuttio åttio nittio hundra tusen miljon miljoner miljard miljarder'),
  no:match('null én ett to tre fire fem seks sju syv åtte ni ti elleve tolv tretten fjorten femten seksten sytten atten nitten tjue tretti førti femti seksti sytti åtti nitti hundre hundrede tusen million millioner millionar milliard milliarder'),
  fi:match('nolla yksi kaksi kolme neljä viisi kuusi seitsemän kahdeksan yhdeksän kymmenen sata sataa tuhat tuhatta miljoona miljoonaa miljardi miljardia'),
  lt:match('nulis vienas viena du dvi trys keturi keturios penki penkios šeši šešios septyni septynios aštuoni aštuonios devyni devynios dešimt šimtas šimtai tūkstantis tūkstančiai milijonas milijonai milijonų milijardas')
}
const dates:Record<string,Set<string>>={
  en:match('monday tuesday wednesday thursday friday saturday sunday january february march april may june july august september october november december'),
  da:match('mandag tirsdag onsdag torsdag fredag lørdag søndag januar februar marts april maj juni juli august september oktober november december'),
  sv:match('måndag tisdag onsdag torsdag fredag lördag söndag januari februari mars april maj juni juli augusti september oktober november december'),
  no:match('mandag måndag tirsdag tysdag onsdag torsdag fredag lørdag laurdag søndag sundag januar februar mars april mai juni juli august september oktober november desember'),
  fi:match('maanantai tiistai keskiviikko torstai perjantai lauantai sunnuntai tammikuu helmikuu maaliskuu huhtikuu toukokuu kesäkuu heinäkuu elokuu syyskuu lokakuu marraskuu joulukuu'),
  lt:match('pirmadienis antradienis trečiadienis ketvirtadienis penktadienis šeštadienis sekmadienis sausis vasaris kovas balandis gegužė birželis liepa rugpjūtis rugsėjis spalis lapkritis gruodis sausio vasario kovo balandžio gegužės birželio liepos rugpjūčio rugsėjo spalio lapkričio gruodžio')
}
const units=match('km kg kmh mph kwh mw kw ml mg gb mb tb ms mhz ghz gbit mbps kilogram kilogramme kilograms kilogrammes kilometre kilometres kilometer kilometers miles minutter timer minutter dager dage dagar timmar tuntia valandos minučių days minutes hours seconds years sekunder millisekunder')
const compoundNumbers:Record<string,RegExp>={
  da:/^(?:en|to|tre|fire|fem|seks|syv|otte|ni)og(?:tyve|tredive|fyrre|halvtreds|tres|halvfjerds|firs|halvfems)$/u,
  no:/^(?:tjue|tretti|førti|femti|seksti|sytti|åtti|nitti)(?:en|to|tre|fire|fem|seks|sju|syv|åtte|ni)$/u,
  sv:/^(?:tjugo|trettio|fyrtio|femtio|sextio|sjuttio|åttio|nittio)(?:en|ett|två|tre|fyra|fem|sex|sju|åtta|nio)$/u,
  fi:/(?:toista|kymmentä|sataa|tuhatta)$/u,lt:/(?:olika|iasdešimt)$/u
}
export function flagsFor(text:string,language:Locale):Flag[]{
  const out = new Set<Flag>()
  const family=code(language)
  const pieces = text.normalize('NFC').replaceAll('’',"'").match(/[\p{L}\p{M}]+(?:'[\p{L}\p{M}]+)*|[\p{N}]+|[%€£$¥]/gu)??[]
  for(const [i,t] of pieces.entries()){
    const k=t.toLocaleLowerCase(language)
    if(/\p{N}/u.test(k)||numbers[family]?.has(k)||compoundNumbers[family]?.test(k))out.add('number')
    if(units.has(k)&&out.has('number'))out.add('unit')
    if(amounts.has(k)||/[%€£$¥]/u.test(k))out.add('currency')
    if(negatives[code(language)]?.has(k)||k.endsWith("n't")||(code(language)==='lt'&&/^(?:nenori|negal|nėr|nebu)/u.test(k)))out.add('negation')
    if(actions.has(k)||family==='en'&&['shall','must',"i'll","we'll","you'll"].includes(k))out.add('commitment')
    if(dates[family]?.has(k)&&(k!=='may'||(t==='May'&&i>0||/\p{N}/u.test(text))))out.add('date')
    if(/^\p{Lu}[\p{Lu}\p{N}]{1,}$/u.test(t)||/\p{Ll}\p{Lu}/u.test(t)||(i>0&&/^\p{Lu}\p{Ll}/u.test(t)))out.add('identity')
  }
  if(/\p{N}[./-]\p{N}{1,2}[./-]\p{N}/u.test(text))out.add('date')
  return Array.from(out)
}
export type Hypothesis = Range & {language:Locale;words:Word[]}
export type Evidence = Range & {
  id:string
  language:Locale
  from:string
  words:Word[]
  alternative?:{language:Locale;words:Word[]}
  flags:Flag[]
  state:'open'|'changed'|'confirmed'|'corrected'|'dismissed'
  applied?:string
  reason?:RetryReason
  previous?:string
  lead?:string
  trail?:string
}

const lexical=(s:string)=>s.toLocaleLowerCase().normalize('NFC').match(/[\p{L}\p{M}\p{N}]+/gu)?.join(' ')??''
export function wordCentre(w:Word){return (w.start+w.end)/2}
export function inside(w:Word,span:Range){const t=wordCentre(w);return t>=span.start&&t<span.end}
export function validWords(words:Word[],span:Range) {
  return words.length>0&&words.length<=128&&words.every((w,i)=>
    Number.isFinite(w.start)&&Number.isFinite(w.end)&&w.start>=0&&w.end>w.start&&
    inside(w,span)&&(!i||w.start>=words[i-1].start)&&!!w.text.trim()&&w.text.length<=200)
}
export function distinct(a:Word[],b:Word[]){
  return lexical(joinWords(a))!==lexical(joinWords(b))
}

// Use midpoint ownership and compare both the text and timestamps.
// Repeated words such as “no, no” remain distinct if said at different times.
function duplicate(a:Word|undefined,b:Word|undefined){
  if(!a||!b || lexical(a.text)!==lexical(b.text))return false
  const shared=Math.min(a.end,b.end)-Math.max(a.start,b.start)
  return shared>=.5*Math.min(a.end-a.start,b.end-b.start) || Math.abs(wordCentre(a)-wordCentre(b))<.035
}
export function spliceWords(original: Word[], raw:Word[],span:Range) {
  const prior=original.filter(w=>wordCentre(w)<span.start)
  const next=original.filter(w=>wordCentre(w)>=span.end)
  const words=raw.filter(w=>inside(w,span))
  while(words.length&&duplicate(prior.at(-1),words[0]))words.shift()
  while(words.length&&duplicate(words.at(-1),next[0]))words.pop()
  if(!validWords(words,span))return
  const result=[...prior,...words,...next]
  if(result.some((w,i)=>i>0&&w.start<result[i-1].start))return
  return {words,result}
}

export function evidence(original:Hypothesis,reason:RetryReason,other?:Hypothesis):Evidence|undefined {
  const from=joinWords(original.words).trim()
  const valid=other&&validWords(other.words,original)&&distinct(original.words,other.words)
  if(!valid&&reason==='disagreement')return
  const flags=new Set<Flag>([reason,...flagsFor(from,original.language)])
  if(valid) {
    for(const f of flagsFor(joinWords(other.words),other.language))flags.add(f)
    if(!sameLanguage(original.language,other.language))flags.add('language')
    flags.add('disagreement')
  }
  return {
    id:crypto.randomUUID(),start:original.start,end:original.end,language:original.language,
    from,words:original.words,flags:[...flags],reason,state:'open',
    ...(valid?{alternative:{language:other.language,words:other.words}}:{})
  }
}
export function reviewOnly(item:Evidence) {
  return !item.alternative || !item.from || item.flags.some(f=>sensitive.has(f)||f==='speaker')
}
