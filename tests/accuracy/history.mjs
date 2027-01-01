// Match historical totals by file digest. These results used two
// different language settings, so they cannot measure a second pass.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import {join} from 'node:path'

const folder = process.argv[2] ?? 'artifacts/accuracy'
const rows = []
for(const lang of ['da-DK','en-US']){
  const wrong = {}
  let n = 0, words = 0, live = 0, file = 0, wrongLive = 0, wrongFile = 0, better = 0, worse = 0
  const seen = new Set()
  const manifests = []
  for (const split of ['test','confirm']) {
    const read = mode => JSON.parse(fs.readFileSync(join(folder,[lang,split,mode].join('-')+'.json'),'utf8'))
    const a=read('live'), b=read('file')
    assert.equal(a.revision,b.revision)
    assert.equal(a.manifest,b.manifest)
    assert.equal(a.results.length,b.results.length)
    manifests.push(a.manifest)
    const byHash=new Map(b.results.map(r=>[r.sha256,r]))
    for(const r of a.results) {
      const t=byHash.get(r.sha256)
      assert(t && r.id === t.id && r.words === t.words && r.source === t.source)
      assert(!seen.has(r.sha256))
      seen.add(r.sha256)
      n++
      words+=r.words
      live+=r.after
      file+=t.after
      const code=r.liveID.after?.language.slice(0,2)??'unknown'
      if(code!==lang.slice(0,2)){
        wrong[code]=(wrong[code]??0)+1
        wrongLive+=r.after
        wrongFile+=t.after
      }
      if(t.after<r.after)better++
      if(t.after>r.after)worse++
    }
  }
  rows.push({lang,n,words,live,file,wrong,wrongLive,wrongFile,correctLanguageLive:live-wrongLive,correctLanguageFile:file-wrongFile,better,worse,tied:n-better-worse,manifests})
}
console.log(JSON.stringify({version:'historical 0.1.0',corpus:'FLEURS',settings:'automatic live vs known-language file',rows},null,2))
