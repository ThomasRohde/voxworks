// Optional, explicitly chosen context only. A phonetic match can move a
// spelling up the preview or decoder list. It can never rewrite a word.
import type { Locale } from '../languages.ts'
import { agendaSuggestions } from '../agenda.ts'
import { meetingTerms } from '../vocabulary.ts'
import { code } from './window.ts'
const words=(s:string)=>s.normalize('NFC').match(/[\p{L}\p{M}\p{N}]+/gu)??[]
const fold=(s:string,locale:Locale)=>words(s).join(' ').toLocaleLowerCase(locale)
const letters:Record<string,string[]> = {
  en:'ay bee see dee ee ef gee aitch eye jay kay el em en oh pee cue are ess tee you vee double-you ex why zee'.split(' '),
  da:'a be se de e æf ge hå i jåd kå æl æm æn o pe ku ær æs te u ve dobbelt-ve æks y sæt'.split(' '),
  sv:'a be se de e eff ge hå i ji kå ell emm enn o pe ku ärr ess te u ve dubbel-ve eks y säta'.split(' '),
  no:'a be se de e eff ge hå i jå kå ell emm enn o pe ku ærr ess te u ve dobbelt-ve eks y sett'.split(' '),
  fi:'aa bee see dee ee äf gee hoo ii jii koo äl äm än oo pee kuu är äs tee uu vee kaksois-vee äks yy tset'.split(' '),
  lt:'a bė cė dė e ef gė ha i jot ka el em en o pė kū er es tė u vė dviguba-vė iks ypsilon zė'.split(' ')
}
export function variants(value:string,locale:Locale){
  const key=fold(value,locale)
  if(!key||key.length>80||/\p{N}/u.test(key))return []
  const list=new Set<string>()
  const family=code(locale)
  const add=(s:string)=>{
    const x=fold(s,locale)
    if(x&&x!==key)list.add(x)
  }
  if(/^[A-Z]{3,6}$/u.test(value)){
    add([...value].join(' '))
    const table=letters[family]
    if(table)add([...value].map(c=>table[c.charCodeAt(0)-65]).join(' '))
  }
  if(key.length>=4&&/[\p{Lu}]/u.test(value)) {
    if(family==='da'||family==='no') {
      add(key.replaceAll('ø','oe').replaceAll('å','aa').replaceAll('æ','ae'))
      add(key.replaceAll('aa','å').replaceAll('oe','ø').replaceAll('ae','æ'))
    }
    if(family==='fi'||family==='sv')
      add(key.replaceAll('ö','oe').replaceAll('å','aa').replaceAll('ä','ae'))
    if(family==='lt')add(key.replaceAll('ž','zh').replaceAll('č','ch').replaceAll('š','sh'))
    if(family==='lt'||family==='sv'||family==='fi')add(key.normalize('NFD').replace(/\p{M}/gu,''))
    if(family==='en'&&/^ph/u.test(key))add('f'+key.slice(2))
  }
  return [...list]
}

export function relevant(recent:string,candidates:readonly string[],locale:Locale,count=8) {
  const values=words(recent.slice(-2600)).slice(-90)
  if(!values.length)return []
  const text=' '+fold(values.join(' '),locale)+' '
  const found:{term:string;score:number;position:number}[]=[]
  const seen=new Set<string>()
  const position=(phrase:string)=>text.lastIndexOf(' '+phrase+' ')
  for(const term of candidates.slice(0,512)){
    const k=fold(term,locale)
    if(!k||!/\p{L}/u.test(k)||seen.has(k)||k.length<3||k.length>80)continue
    seen.add(k)
    const exact=position(k)
    if(exact>=0){found.push({term,score:2,position:exact});continue}
    const phonetic=Math.max(-1,...variants(term,locale).map(position))
    if(phonetic>=0)found.push({term,score:1,position:phonetic})
  }
  return found.sort((a,b)=>b.score-a.score||b.position-a.position).slice(0,Math.min(count,12)).map(x=>x.term)
}

// Optional exact phrase constraint for a deliberate local correction.
// Search either side, within eight tokens of the same sentence. Never
// let an earlier section or a match inside the replacement satisfy it.
export function nearCue(text:string,start:number,end:number,cue:string,lang:Locale){
  const target=fold(cue,lang)
  if(!target||target.split(' ').length>4)return false
  const side=(s:string)=>(' '+fold(s,lang)+' ').includes(' '+target+' ')
  const left=text.slice(Math.max(0,start-512),start).split(/[.!?…\r\n]/u).at(-1)??''
  const right=text.slice(end,end+512).split(/[.!?…\r\n]/u)[0]
  return side(words(left).slice(-8).join(' '))||side(words(right).slice(0,8).join(' '))
}

export const fileLimit=512*1024
export const formats='.txt,.md,.csv,.tsv,.vtt,.srt'
const reject=/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u202a-\u202e\u2066-\u2069]/u
const confidential=/\b(?:password|passphrase|passcode|meeting id|pin|adgangskode|kodeord|møde-id|join now|token|secret|dial-in)\b/iu
const unsafe=/(?:@|(?:^|\s)[+=@]|:\/\/|www\.|\d{6,}|[<>{}])/iu
function firstColumn(input:string,delimiter:string){
  const line=input.trim()
  if(!line.startsWith('"'))return line.split(delimiter,1)[0].trim()
  let out=''
  for(let i=1;i<line.length;i++){
    if(line[i]!=='"'){out+=line[i];continue}
    if(line[i+1]==='"'){out+='"';i++;continue}
    const tail=line.slice(i+1).replace(/^ +/u,'')
    return !tail||tail.startsWith(delimiter)?out.trim():''
  }
  return ''
}

export interface Preview {terms:string[];skipped:number;limited:boolean}
export function suggestions(filename:string,bytes:Uint8Array,locale:Locale,known:readonly string[]=[]):Preview{
  const suffix=filename.toLowerCase().match(/\.[a-z]+$/u)?.[0]
  if(!suffix||!formats.split(',').includes(suffix))throw Error('contextFormat')
  if(bytes.length>fileLimit)throw Error('contextSize')
  let text:string
  try{text=new TextDecoder('utf-8',{fatal:true}).decode(bytes).normalize('NFC')}
  catch{throw Error('contextFormat')}
  if(reject.test(text))throw Error('contextFormat')
  const rows=text.split(/\r\n?|\n/u)
  const table=suffix==='.tsv'||suffix==='.csv'
  const captions=suffix==='.vtt'||suffix==='.srt'
  const delimiter=suffix==='.tsv'?'\t':(rows[0].includes(';')&&!rows[0].includes(',')?';':',')
  const sorted=new Map<string,{term:string;n:number}>()
  let skipped=0,hidden=false,block=false
  const excerpt:string[]=[]
  let total=0
  for(const raw of rows.slice(0,4000)){
    let str=raw.trim()
    if(suffix==='.md'&&/^(?:~~~|\x60\x60\x60)/u.test(str)){block=!block;continue}
    if(block)continue
    if(!str){hidden=false;continue}
    if(str.length>2048||confidential.test(str)){skipped++;continue}
    if(captions){
      if(/^(?:STYLE|REGION|NOTE)(?:\s|$)/u.test(str))hidden=true
      if(hidden||str.includes('-->')||/^(?:WEBVTT|\d+$)/u.test(str))continue
      str=str.replace(/<v(?:\.[^ >]+)? ([^<>]{1,80})>/gu,'$1, ').replace(/<\/?(?:c(?:\.[\w-]+)?|i|b|u|v)>/gu,'')
    }
    if(table){
      str=firstColumn(str,delimiter)
      if(!str||str.length>80||/^(?:term|phrase|word|name|ord|navn|glossary)$/iu.test(str))continue
      if(!/^[\p{L}\p{M}][\p{L}\p{M}\p{N} .&/'’+_-]*$/u.test(str)){skipped++;continue}
    }
    if(unsafe.test(str)){skipped++;continue}
    if(total<12000){excerpt.push(str);total+=str.length+1}
    const terms=table?meetingTerms(str):agendaSuggestions(str)
    for(const term of terms){
      const k=fold(term,locale)
      if(!k||k.length<2)continue
      const old=sorted.get(k)
      if(old)old.n++
      else if(sorted.size<256)sorted.set(k,{term,n:1})
    }
  }
  const picked=relevant(excerpt.join('\n'),known,locale)
  const terms=meetingTerms([...picked,...[...sorted.values()].sort((a,b)=>b.n-a.n).map(v=>v.term)].join('\n'))
  return {terms:terms.slice(0,48),skipped,limited:terms.length>48||rows.length>4000}
}
