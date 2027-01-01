// Produce a single offline, copyable report from a measured JSON comparison.
// All labels are inserted as text, assets are embedded and execution is pinned.
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {readFile,mkdir,writeFile} from 'node:fs/promises'
import {join,resolve} from 'node:path'

const [input,dest='artifacts/paired/recognition.html']=process.argv.slice(2)
assert(input&&/\.json$/.test(input)&&/\.html$/.test(dest))
const source=await readFile(resolve(input))
const data=JSON.parse(source.toString())
assert(data.protocol.schema===1&&data.languages.length>0&&data.comparisons.length>0)
assert.deepEqual(data.runs.map(r=>r.version),['0.2.0','0.3.0'])
for(const study of data.comparisons){
  assert.deepEqual(study.locales.map(r=>r.locale),data.languages)
  assert(study.locales.every(r=>r.final.n>0&&r.arms.length===2))
  assert.equal(study.locales.reduce((n,r)=>n+r.final.n,0),study.total.final.n)
}
const html=async name=>(await readFile(join(import.meta.dirname,'chart',name),'utf8')).replaceAll('\r\n','\n').trim()
const hash=(v,encoding='base64')=>createHash('sha256').update(v).digest(encoding)
const escape=(x)=>JSON.stringify(x).replace(/[<>&\u2028\u2029]/gu,v=>'\\u'+v.charCodeAt(0).toString(16).padStart(4,'0'))
const summary=(arm)=>({
  ...arm,
  critical:arm.critical.map(({kind,total,sub,del,ins})=>({kind,total,sub,del,ins})),
  review:{...arm.review,categories:undefined}
})
const entry=({locale,final:f,unassisted:q,arms})=>({locale,final:f,unassisted:q,arms:arms.map(summary)})
const report={
  source:{id:data.source.id},split:data.split,languages:data.languages,
  runs:data.runs.map(({version,pin,source,cpu})=>({version,pin,source,cpu})),
  protocol:{main:data.protocol.main},methods:data.methods,decision:data.decision,
  comparisons:data.comparisons.map(({mode,label,total,locales})=>({mode,label,total:entry(total),locales:locales.map(entry)}))
}
const js="'use strict'\nconst reportDigest="+escape(hash(source,'hex'))+"\nconst report="+escape(report)+"\n"+await html('plot.js')
const css=await html('plot.css')
const markup=(await html('index.html'))
  .replace('__SCRIPT_PIN__',hash(js)).replace('__STYLE_PIN__',hash(css))
  .replace('__STYLE__',()=>css).replace('__SCRIPT__',()=>js)+'\n'
assert(!/file:\/|[a-z]:\\\\Users\\\\|[a-z]:\/Users\/|\.scratch\/|data:audio\/|\\u0000/i.test(markup))
await mkdir('artifacts/paired',{recursive:true})
await writeFile(dest,markup)
console.log(dest,Buffer.byteLength(markup),'bytes',hash(markup,'hex'))
