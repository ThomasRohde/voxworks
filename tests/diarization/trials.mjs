// Report earlier attempts with their own build pins. Preserve regressions
// separately from any repeat after a fix. No IDs, voice tags or time spans.
import assert from 'node:assert/strict'
import { readFile,writeFile } from 'node:fs/promises'
import { join } from 'node:path'

const folder='artifacts/diarization'
const read=async(name)=>JSON.parse(await readFile(join(folder,name+'.json'),'utf8'))
const versions=process.argv.slice(2)
assert(versions.length>0)
const trials=[]
for(const version of versions) {
  assert(/^[a-zA-Z0-9._-]+$/.test(version))
  const matrix=await read(version+'-bilingual-npx-pages-matrix')
  const runs=[]
  for(const entry of matrix){
    assert(/^[a-zA-Z0-9._-]+$/.test(entry.id))
    const {id,exit}=entry
    const {edition,pins,browser,inputSha,wall,stats,words,mode,languageCheck,languages,live,final,drift,asrSamples,samples,pcmAudit}=await read(id)
    assert.equal(edition,entry.edition)
    assert.equal(mode,entry.mode)
    const trace=(await readFile(join(folder,id+'.jsonl'),'utf8')).trim().split(/\r?\n/).map(x=>JSON.parse(x))
    runs.push({edition,pins,browser,inputSha,wall,mode,exit,backend:stats.backend,dispatches:stats.gpuDispatches,peakWordQueue:stats.peakAsrQueue,
      live:live?.collar,final:final?.collar,words,languageCheck,languageSequence:languages.map(e=>e.lang),
      drift,peakTabDriftMs:Math.max(...trace.map(x=>Math.abs(x.tabSkewMs))),
      peakTabToAppMs:Math.max(...trace.map(x=>Math.abs(x.tabSkewMs-x.driftMs))),
      captured:samples,decoded:asrSamples,unexamined:pcmAudit?.unexamined,dropped:stats.dropped})
  }
  trials.push({version,runs})
}
await writeFile(join(folder,'bilingual-trials.json'),JSON.stringify(trials,null,2)+'\n')
console.table(trials.flatMap(t=>t.runs.map(r=>({version:t.version,edition:r.edition,mode:r.mode,passed:r.exit===0,languageTime:r.languageCheck?.matchedPct,peakTabDrift:r.peakTabDriftMs}))))

