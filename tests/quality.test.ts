import test from 'node:test'
import assert from 'node:assert/strict'
import { rate } from '../shared/audio.ts'
import { Window, Opening, transform, inspectSignal, uncovered, RetryBudget } from '../shared/quality/window.ts'
import { evidence, flagsFor, reviewOnly, spliceWords } from '../shared/quality/evidence.ts'
import { locate, review, settle,lens,languageRuns,clipLanguages } from '../shared/quality/lens.ts'
import { sectionSchema,type Section,type Doc, type SpeakerSheet } from '../shared/schema.ts'
import { storageVersion } from '../shared/compatibility.ts'

test('only the last window is addressable, even across a pause, wrap or overlong packet',()=>{
  const ring=new Window(4/rate)
  ring.append(Float32Array.of(1,2,3))
  ring.append(Float32Array.of(4,5))
  assert.equal(ring.copy(0,5),undefined)
  assert.deepEqual(ring.copy(1,5),Float32Array.of(2,3,4,5))
  ring.append(Float32Array.of(6,7,8,9,10,11,12))
  assert.deepEqual(ring.copy(8,12),Float32Array.of(9,10,11,12))
  ring.clear()
  assert.equal(ring.copy(11,12),undefined)
  ring.append(Float32Array.of(13))
  assert.deepEqual(ring.copy(12,13),Float32Array.of(13))
  const live=new Window(0)
  live.append(Float32Array.of(1))
  assert.equal(live.copy(0,1),undefined)
  assert.throws(()=>new Window(31))
})
const en={language:'en-GB' as const,probability:.94}
const da={language:'da-DK' as const,probability:.34}
const sv={language:'sv-SE' as const,probability:.9}
test('not enough evidence for a switch on a loanword or after a manual lock',()=>{
  const open=new Opening(da,false)
  assert(!open.observe(en,4))
  assert(!open.observe(en,6))
  assert(!open.observe(en,6.1))
  assert.equal(open.observe(en,8)?.language,'en-GB')
  assert(!open.observe(sv,9.5))
  for(const first of [new Opening(en,false),new Opening(da,true),new Opening(undefined,false)])assert(!first.eligible())
  const locked=new Opening(da,false)
  assert(!locked.observe(en,6))
  locked.lock()
  assert(!locked.observe(en,8))
  const mixed=new Opening(da,false)
  assert(!mixed.observe(en,6))
  assert(!mixed.observe(sv,8))
  assert(!mixed.observe(en,10))
  const local=new Opening(da,false)
  assert(!local.observe(en,6))
  assert(!local.observe(da,8))
  assert(!local.observe(en,9.2))
})

test('discard isolated impulses and silence from automatic gap retries',()=>{
  const silence=new Float32Array(rate*5)
  assert(!inspectSignal(silence).inspect)
  silence[0]=1
  assert(!inspectSignal(silence).inspect)
  const words=[{text:'here',start:2,end:2.4},{text:'too',start:5,end:5.5}]
  assert.deepEqual(uncovered(words,0,6),[{start:0,end:2},{start:2.4,end:5}])
  const trial=transform(silence,{pad:.5,speed:.96,gain:2})
  assert.equal(trial.samples.length,rate+Math.round(silence.length/.96))
  const aligned=trial.align([{text:'hi',start:.5+1/.96,end:.5+2/.96}],10)
  assert.equal(aligned[0].start,11)
  assert.equal(aligned[0].end,12)
  assert.equal(silence[0],1)
})
test('real repetition survives a shifted boundary without duplicating context',()=>{
  const words=[{text:'no',start:0,end:.3},{text:'no',start:.32,end:.58},{text:'six',start:.62,end:.96}]
  const retry=[{text:'no',start:.04,end:.34},{text:'no',start:.33,end:.54},{text:'ten',start:.61,end:.93}]
  const splice=spliceWords(words,retry,{start:.31,end:1})
  assert.deepEqual(splice?.result.map(w=>w.text),['no','no','ten'])
  assert.equal(splice?.result[0],words[0])
})
test('limit retries by running calls, queue, time window and cancellation',()=>{
  const b=new RetryBudget('balanced')
  const c=new AbortController()
  assert(!b.begin(5,1.3,c.signal))
  const attempt=b.begin(5,0,c.signal)!
  assert(attempt)
  assert(!b.begin(7,0,c.signal))
  attempt.finish()
  assert(!b.begin(10,0,c.signal))
  assert.equal(b.remaining(10).passes,0)
  assert.equal(b.remaining(40).passes,1)
  c.abort()
  assert(!b.begin(42,0,c.signal))
  assert(!new RetryBudget('live').begin(0,0,new AbortController().signal))
})
test('critical differences require review and never become probability labels',()=>{
  for(const [language,word] of [['da-DK','ikke'],['sv-SE','inte'],['nb-NO','ikke'],['nn-NO','ikkje'],['fi-FI','eivät'],['lt-LT','ne'],['en-GB','cannot']] as const)
    assert(flagsFor(word,language).includes('negation'))
  assert(!flagsFor('en og en','da-DK').includes('negation'))
  const from={language:en.language,start:0,end:1,words:[{text:'pay',start:0,end:.26},{text:'100',start:.3,end:.6}]}
  const other={...from,words:[from.words[0],{text:'200',start:.3,end:.6}]}
  const item=evidence(from,'audio',other)!
  assert(reviewOnly(item))
  assert(item.flags.includes('currency')||item.flags.includes('number'))
  assert(!('confidence' in item))
  assert(!evidence(from,'disagreement',from))
})
test('review does not overwrite intervening edits or duplicate ambiguous passages',()=>{
  const from={language:en.language,start:0,end:1,words:[{text:'test',start:0,end:.26}]}
  const item=evidence(from,'audio')!
  const section:Section={id:'s',text:'my test now',original:'my test now',corrected:'my test now',words:from.words,prompt:'',hits:[],duration:1}
  assert(!locate('test test',item))
  assert(!locate('testing',item))
  const corrected=review(section,item,{type:'edit',text:'notes'})!
  assert.equal(corrected.text,'my notes now')
  assert.equal(corrected.original,section.original)
  assert.deepEqual(corrected.words,section.words)
  const edit=corrected.evidence![0]
  assert(!review({...corrected,text:'my own notes now'},edit,{type:'undo'}))
  assert(!review(corrected,item,{type:'edit',text:'overwritten'}))
  assert.equal(review({...corrected,text:'my notes now, thanks.'},edit,{type:'undo'})?.text,'my test now, thanks.')
})

test('review flags respect locale, units, dates and explicit negation',()=>{
  for(const [lang,text] of [['en-GB','we hope to start'],['da-DK','så må du gerne'],['lt-LT','Sveiki'],['sv-SE','en ny idé']] as const)
    assert(!flagsFor(text,lang).includes('number'))
  for(const [lang,text] of [['da-DK','treogtyve'],['nb-NO','syttitre'],['sv-SE','trettiosex'],['en-US','eighteen'],['fi-FI','viisitoista'],['lt-LT','septyni']] as const)
    assert(flagsFor(text,lang).includes('number'))
  assert(flagsFor('10 kg','en-US').includes('unit'))
  assert(flagsFor('den 3. marts','da-DK').includes('date'))
  assert(!flagsFor('we may leave','en-GB').includes('date'))
  assert(flagsFor('EUR 1.000,00','da-DK').includes('currency'))
})

function spoken(list:string[],language:Doc['language']='en-US'):Section {
  const text=list.join(' ')
  return {id:'sample',text,corrected:text,original:text,language,
    prompt:'',words:list.map((w,i)=>({text:w,start:i,end:i+.4})),hits:[],duration:list.length}
}
function record(part:Section,sheet?:SpeakerSheet):Doc{
  return {id:'one',kind:'dictate',profile:'a',language:'en-US',index:0,created:0,updated:1,
    title:'Review',duration:part.duration,sections:[part],speakers:sheet?[sheet]:undefined}
}
test('language cues follow the actual decoder and remain independent of speaker identity',()=>{
  const base=spoken(['han','kan','ikke.'],'da-DK')
  assert.equal(languageRuns(base,'da-DK',3),undefined)
  const runs=languageRuns(base,'en-GB',3)
  assert.deepEqual(runs,clipLanguages([{language:'da-DK',at:0},{language:'en-GB',at:3}]))
  const raw=spoken(['han','kan','ikke.','we','hope','to','talk.'],'en-GB')
  const complete=sectionSchema.parse({...raw,languageRuns:runs,text:'han kan ikke.\nwe hope to talk.'})
  const doc=record(complete)
  const flags=lens(doc)
  assert.equal(flags.length,2)
  assert.equal(flags[0].language,'da-DK')
  assert(flags[0].flags.includes('negation'))
  assert.deepEqual(flags[1].flags,['language'])
  assert.equal(flags[1].start,3)
  assert.equal(flags[1].language,'en-GB')
  assert.equal(storageVersion({documents:[doc]}),2)
  assert(!sectionSchema.safeParse({...complete,languageRuns:runs?.slice().reverse()}).success)
  assert.equal(lens(record({...complete,languageRuns:[{language:'en-US',start:0},{language:'en-GB',start:3}]}))
    .filter(r=>r.flags.includes('language')).length,0)
})
test('locate repeated reviews only when surrounding text still disambiguates them',()=>{
  const section=spoken(['Ready.','No.','Another','idea.','No.','Thanks.'])
  const q=lens(record(section)).filter(r=>r.from==='No.')
  assert.equal(q.length,2)
  assert.equal(locate(section.text,q[1])?.start,section.text.lastIndexOf('No.'))
  assert.equal(locate(section.text,q[0])?.start,section.text.indexOf('No.'))
  assert.equal(review(section,q[1],{type:'edit',text:'Never.'})?.text,'Ready. No. Another idea. Never. Thanks.')
  const changed={...section,text:section.text.replace('idea','suggestion')}
  assert(!review(changed,q[1],{type:'edit',text:'Never.'}))
  const repeated=spoken(Array.from({length:50},()=> 'No.'))
  assert.equal(locate(repeated.text,lens(record(repeated))[25]),undefined)
})
test('a recommended localized edit cannot cross a speaker boundary or a long overlapping turn',()=>{
  const section=spoken(['here','we','are'])
  const source={start:0,end:3,language:en.language,words:section.words}
  const item=evidence(source,'language',{...source,language:da.language,words:spoken(['her','er','vi']).words})!
  const suggestions=[{item,recommend:true,attempts:1,elapsed:20}]
  const sheet:SpeakerSheet={scope:section.id,order:['a','b'],names:{},missed:0,turns:[
    {start:0,end:1,source:'mic',speaker:'a'},{start:1,end:3,source:'mic',speaker:'b'}]}
  assert.equal(settle(section,suggestions,true).text,'her er vi')
  const during=settle(section,suggestions,true,sheet)
  assert.equal(during.text,section.text)
  assert(during.evidence![0].flags.includes('speaker'))
  const passage=spoken(['we','are','here'])
  passage.words=passage.words.map(w=>({...w,start:w.start+8,end:w.end+8}))
  const overlap:SpeakerSheet={...sheet,turns:[
    {start:0,end:14,speaker:'a',source:'shared',overlap:true},
    ...Array.from({length:6},(_,i)=>({start:i+1,end:i+1.6,speaker:'b',source:'mic' as const}))]}
  assert(lens(record(passage,overlap))[0].flags.includes('speaker'))
})
