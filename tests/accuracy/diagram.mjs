// Render this editable chart only from a completed primary comparison.
// A partial run, an alternate scoring mode or a hand-edited list fails.
import {readFile,writeFile,mkdir} from 'node:fs/promises'
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
const payload=await readFile(process.argv[2])
const study=JSON.parse(payload.toString())
assert(study.decision.primary&&study.split==='evaluation'&&study.corpus==='fleurs')
const {locales,total}=study.comparisons.find(v=>v.mode==='auto'&&v.label==='balanced')
const names={'da-DK':'Danish','sv-SE':'Swedish','nb-NO':'Norwegian','lt-LT':'Lithuanian','fi-FI':'Finnish','en-US':'English'}
assert.deepEqual(locales.map(r=>r.locale).sort(),Object.keys(names).sort())
assert.equal(total.final.n,locales.reduce((s,l)=>s+l.final.n,0))
for(const row of locales){
  assert(row.final.n>0)
  assert(row.final.arm.every(r=>!r.failed))
}
const text=[
  'bar "Automatic live transcription"',
  'about "Word error on '+total.final.n+' FLEURS recordings. Each release heard the same clips. Lower is better."',
  'unit "Word error rate (%)"',
  'columns "0.2.0" "0.3.0 Balanced"',
  '',
  ...locales.map(({locale,final:f})=>'bar "'+names[locale]+'" '+f.normalized.words.before.macro.toFixed(2)+' '+f.normalized.words.after.macro.toFixed(2)),''
]
await mkdir('docs/study',{recursive:true})
await writeFile('docs/study/recognition.dd',text.join('\n'))
const code=createHash('sha256').update(payload).digest('hex')
console.log('Source SHA-256',code)
const bar=(lang,before,after)=>{
  assert(names[lang]&&Number.isFinite(before)&&Number.isFinite(after))
  return 'bar "'+names[lang]+'" '+before.toFixed(2)+' '+after.toFixed(2)
}
const manual=study.comparisons.find(v=>v.mode==='manual'&&v.label==='balanced')
if(manual){
  assert.deepEqual(manual.locales.map(r=>r.locale),locales.map(r=>r.locale))
  const rows=locales.map(({locale,final:f},i)=>{
    const g=manual.locales[i].final
    assert.equal(f.n,g.n)
    assert.equal(f.normalized.words.after.n,g.normalized.words.after.n)
    assert(!g.arm[1].failed)
    return bar(locale,f.normalized.words.after.macro,g.normalized.words.after.macro)
  })
  const commands=[
    'bar "When you know the language"',
    'about "Same '+total.final.n+' recordings in 0.3.0 Balanced. Selecting the spoken language changes the task. Lower is better."',
    'unit "Word error rate (%)"','columns "Auto" "Language selected"','',...rows,''
  ]
  await writeFile('docs/study/choice.dd',commands.join('\n'))
}
if(process.argv[3]){
  const summary=JSON.parse(await readFile(process.argv[3]))
  assert.equal(summary.evaluation.sha256,code)
  const fresh=summary.reserve
  assert.equal(fresh.split,'reserve')
  assert.deepEqual(fresh.rows.map(r=>r.locale),locales.map(r=>r.locale))
  assert(fresh.combined.failures.every(n=>n===0))
  const commands=[
    'bar "Checking the improvement on new recordings"',
    'about "Automatic live transcription on '+fresh.combined.clips+' additional FLEURS recordings. Both builds heard every clip. Lower is better."',
    'unit "Word error rate (%)"','columns "0.2.0" "0.3.0 Balanced"','',
    ...fresh.rows.map(r=>bar(r.locale,...r.wer)),''
  ]
  await writeFile('docs/study/replication.dd',commands.join('\n'))
}
console.log('Next run npm run study:diagrams and npm run test:diagrams -- --study.')
