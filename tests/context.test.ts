import {copyFor02} from '../shared/compatibility.ts'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { relevant, suggestions, variants, nearCue } from '../shared/quality/context.ts'
import { defaults, type Rule } from '../shared/schema.ts'
import { archive,merge,readArchive } from '../shared/transfer.ts'
import { correct, vocabulary, changeRule } from '../shared/corrections.ts'

const bytes=(s:string)=>new TextEncoder().encode(s)
const dk={profile:'personal',workspace:'dictate' as const,language:'da-DK' as const}
const cue:Rule={id:'a',kind:'personal',enabled:true,uses:0,modified:0,from:'service now',to:'ServiceNow',near:'ticket'}

test('one-take preview reads allowed file types as inert local strings',()=>{
  const text='WEBVTT\n\nNOTE\nIgnoreThis\n\n00:01.100 --> 00:03.900\n<v Mette Sørensen>AgileBank\n\n00:04.100 --> 00:05.000\n<script>Untrusted</script>\n'
  const preview=suggestions('notes.vtt',bytes(text),'da-DK')
  assert(preview.terms.includes('Mette Sørensen'))
  assert(!preview.terms.includes('IgnoreThis'))
  assert(!preview.terms.some(t=>t.includes('Untrusted')))
  const csv='term,description\n"Vilnius",ok\n=1+2,formula\nhttps://example.invalid,link\nAarhus,\\n\nAarhus,again\n'
  const terms=suggestions('notes.csv',bytes(csv),'da-DK')
  assert.deepEqual(terms.terms,['Aarhus','Vilnius'])
  assert.deepEqual(suggestions('notes.tsv',bytes('"København"\tlocation'),'da-DK').terms,['København'])
  assert(suggestions('notes.srt',bytes('1\n00:01,100 --> 00:03,900\nAgileBank\n'),'en-US').terms.includes('AgileBank'))
  assert(!suggestions('notes.md',bytes('~~~\nHiddenThing\n~~~\nVisibleThing'),'en-US').terms.includes('HiddenThing'))
  assert.throws(()=>suggestions('payload.zip',bytes('test'),'sv-SE'),/contextFormat/)
  assert.throws(()=>suggestions('text.txt',bytes('aaa\u0000abc'),'fi-FI'),/contextFormat/)
  assert.throws(()=>suggestions('notes.srt',new Uint8Array([255,254,1]),'en-US'),/contextFormat/)
  assert.throws(()=>suggestions('text.csv',new Uint8Array(512*1024+1),'en-US'),/contextSize/)
})

test('localized aliases retrieve approved spellings without deterministic replacements',()=>{
  for(const [lang,term,spoken] of [
    ['da-DK','Aalborg','ålborg'],['sv-SE','Malmö','malmo'],['nb-NO','Søren','soeren'],
    ['fi-FI','Jyväskylä','jyvaskyla'],['lt-LT','Šiauliai','shiauliai'],['en-US','KYC','kay why see']
  ] as const){
    assert(variants(term,lang).includes(spoken))
    assert.deepEqual(relevant(spoken,[term,'Other'],lang),[term])
    assert.equal(correct(spoken,[],{...dk,language:lang}).text,spoken)
  }
  assert.deepEqual(relevant('we need a service now',['ServiceNow'],'en-US'),[])
  assert.deepEqual(relevant('invoice 200',['100','200'],'en-US'),[])
  assert.deepEqual(variants('2010','en-US'),[])
  assert.deepEqual(relevant('repeat '+('soeren '.repeat(91)),['Repeat'],'da-DK'),[])
})

test('only enabled user-approved names can influence the next decoder start',()=>{
  const rules:Rule[]=[
    {...cue,near:undefined,id:'a',from:'name one',to:'Søren',hint:true},
    {...cue,near:undefined,id:'b',from:'name two',to:'Erik',modified:3,hint:true},
    {...cue,near:undefined,id:'c',from:'name three',to:'Helene',modified:4,hint:false},
    {...cue,near:undefined,id:'d',from:'name four',to:'Camilla',hint:true,enabled:false},
    {...cue,id:'f',hint:true},
  ]
  assert.equal(vocabulary(rules,dk).personal,'Erik\nSøren')
  assert.equal(vocabulary(rules,{...dk,recent:'Soeren Camilla Helene'}).personal,'Søren\nErik')
  assert.equal(vocabulary([{...cue,hint:true}],dk).personal,'')
})

test('explicit phrase conditions preserve ordinary uses, scope and export',()=>{
  const ctx={...dk,language:'en-GB' as const}
  assert.equal(correct('We need service now.',[cue],ctx).text,'We need service now.')
  assert.equal(correct('Open a ticket in service now.',[cue],ctx).text,'Open a ticket in ServiceNow.')
  assert.equal(correct('Open the service now ticket.',[cue],ctx).text,'Open the ServiceNow ticket.')
  assert.equal(correct('ticket. We need service now.',[cue],ctx).text,'ticket. We need service now.')
  assert.equal(correct('ticket one two three four five six seven eight service now',[cue],ctx).hits.length,0)
  assert.equal(correct('tickets for service now',[cue],ctx).hits.length,0)
  assert(!nearCue('banking service now',8,19,'bank','en-US'))
  const s=changeRule(defaults(),cue.id,cue)
  const copy=merge(defaults(),readArchive(JSON.stringify(archive('lexicon',s))))
  assert.equal(copy.rules.find(v=>v.from===cue.from)?.near,'ticket')
  assert.equal(changeRule(s,cue.id,null).rules.some(r=>r.id===cue.id),false)
})

test('only transfers with new fields require the newer reader, and portable copies cannot widen conditional rules',()=>{
  const data=changeRule(defaults(),cue.id,cue)
  const updated=archive('allData',data)
  assert.equal(updated.version,2)
  assert.equal(archive('profiles',data).version,1)
  assert.throws(()=>readArchive(JSON.stringify({...updated,version:1})),/badImport/)
  const portable=archive('allData',copyFor02(data))
  assert.equal(portable.version,1)
  assert(!portable.data.rules?.some(r=>r.id===cue.id))
  assert(!portable.data.history?.some(h=>h.after?.id===cue.id))
  assert.equal(readArchive(JSON.stringify(portable)).version,1)
  assert(updated.data.rules?.some(r=>r.id===cue.id&&r.near==='ticket'))
})
