import test from 'node:test'
import assert from 'node:assert/strict'
import {join} from 'node:path'
import {readFile} from 'node:fs/promises'
import {scratch} from './harness.ts'
import {initialize,readHome,saveHome} from '../cli/home.ts'
import {archive,readArchive,merge} from '../shared/transfer.ts'
import {copyFor02,storageVersion} from '../shared/compatibility.ts'
import {defaults,activeProfile,newId,createDocument,stateSchema,type Rule} from '../shared/schema.ts'

function fixture() {
  const s=defaults()
  const profile=activeProfile(s)
  profile.microphone='do-not-export-device'
  const doc=createDocument('transcribe',profile)
  const p=doc.sections[0]
  p.original=p.corrected='Dinosaurs'
  p.text='DinoLab'
  p.duration=1
  p.words=[{text:p.original,start:0,end:1}]
  p.audioId=newId()
  p.evidence=[{id:newId(),language:'en-GB',start:0,end:1,from:p.original,
    words:p.words,flags:['identity'],state:'corrected',applied:p.text}]
  doc.speakers=[{scope:doc.id,names:{s:'Rosa'},order:['s'],missed:0,
    turns:[{speaker:'s',start:0,end:1,source:'manual',manual:true}]}]
  s.documents=[doc]
  s.settings.quality='precision'
  const cue:Rule={id:newId(),enabled:true,kind:'correction',from:'service now',
    to:'ServiceNow',near:'ticket',uses:4,modified:0}
  const former={...cue}
  delete former.near
  const safe:Rule={id:newId(),enabled:true,kind:'personal',from:'dino lab',to:'DinoLab',uses:1,modified:1}
  s.rules=[safe,cue]
  s.history=[{at:0,before:null,after:former},{at:1,before:former,after:cue},{at:2,before:null,after:safe}]
  return stateSchema.parse(s)
}

test('older clients get an explicit future version instead of repairing valid new fields',async t=>{
  const dir=await scratch()
  t.after(()=>dir.cleanup())
  const home=join(dir.dir,'user')
  await initialize(home)
  const before=await readHome(home)
  assert.equal(storageVersion(before.state),1)
  const s=fixture()
  await saveHome(home,before.revision,s)
  const version=async (name:string)=>JSON.parse(await readFile(join(home,name+'.json'),'utf8')).version
  for(const name of ['config','documents/library','lexicon/history','lexicon/corrections'])
    assert.equal(await version(name),2)
  for(const name of ['lexicon/personal','profiles/index','templates/index'])assert.equal(await version(name),1)
  const session=await readHome(home)
  assert.deepEqual(session.warnings,[])
  // JSON omits optional keys such as a document's unused template.
  // Compare every persisted value, including all speaker and review data.
  assert.deepEqual(session.state,JSON.parse(JSON.stringify(s)))
  const past={...s,rules:s.rules.slice(0,1)}
  assert.equal(storageVersion({history:past.history}),2)
  assert.equal(storageVersion({documents:past.documents}),2)
  assert.equal(storageVersion({settings:past.settings}),2)
  assert.equal(storageVersion({rules:past.rules}),1)
})

test('interchange preserves evidence and conditions while a separate 0.2 copy cannot broaden them',()=>{
  const state=fixture(),before=structuredClone(state)
  const portable=(s:typeof state)=>readArchive(JSON.stringify(archive('allData',s)))
  const next=merge(defaults(),portable(state))
  assert.equal(next.rules.find(r=>r.to==='ServiceNow')?.near,'ticket')
  assert.deepEqual(next.documents[0].sections[0].evidence,state.documents[0].sections[0].evidence)
  const previous=portable(copyFor02(state))
  const s=stateSchema.parse(previous.data)
  assert.equal(storageVersion(s),1)
  assert.equal(s.rules.length,1)
  assert.equal(s.history.length,1)
  assert.deepEqual(s.rules[0],state.rules[0])
  assert.deepEqual(s.documents[0].speakers,state.documents[0].speakers)
  assert.equal(s.documents[0].sections[0].text,'DinoLab')
  assert.equal(s.documents[0].sections[0].original,'Dinosaurs')
  assert.equal(s.documents[0].sections[0].words[0].end,1)
  assert.doesNotMatch(JSON.stringify(previous),/ticket|service now|do-not-export-device|audioId|evidence|quality/)
  assert.deepEqual(state,before)
  const removed={...state,rules:state.rules.slice(0,1)}
  assert.equal(copyFor02(removed).history.length,1)
})
