// Make a local, self-contained record without committing, staging or reading
// the user's npm configuration, browser profiles or speech research folders.
// Run from the working tree to seal. Run the copy inside a snapshot to verify.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createReadStream, constants } from 'node:fs'
import { mkdir, lstat, readFile, readdir, copyFile, writeFile } from 'node:fs/promises'
import { dirname, join, relative, resolve } from 'node:path'
import { homedir } from 'node:os'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const [action, ...args] = process.argv.slice(2)
assert(
  ['--inventory', '--record', '--check-inputs', '--preserve', '--seal', '--verify', '--demo'].includes(action),
  'Use --inventory, --record, --check-inputs, --preserve, --seal, --verify or --demo',
)
const read = async (target) => JSON.parse(await readFile(target, 'utf8'))
const { name, version } = await read(join(root, 'package.json'))
assert.equal(name, 'voxworks')
assert.match(version, /^\d+\.\d+\.\d+$/)
const release = 'artifacts/release-' + version
const snapshot = 'snapshot.json'
const safe = (key) => {
  assert(
    /^[a-zA-Z0-9._/-]+$/.test(key) && key.split('/').every((p) => p && p !== '..' && p !== '.'),
    'Unsafe file name ' + key,
  )
  return key
}
async function regular(dir, key) {
  let path = dir
  const parts = safe(key).split('/')
  for (const [i, part] of parts.entries()) {
    path = join(path, part)
    const stat = await lstat(path)
    assert(i + 1 === parts.length ? stat.isFile() : stat.isDirectory(), 'Expected ordinary path ' + key)
  }
  return path
}
async function digest(dir, key) {
  const sha = createHash('sha256')
  const sri = key.endsWith('.tgz') && createHash('sha512')
  let bytes = 0
  for await (const chunk of createReadStream(await regular(dir, key))) {
    sha.update(chunk)
    if (sri) sri.update(chunk)
    bytes += chunk.length
  }
  return { bytes, sha256: sha.digest('hex'), ...(sri ? { integrity: 'sha512-' + sri.digest('base64') } : {}) }
}
const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8', windowsHide: true })
// The isolated accuracy workspace lives outside the tracked source tree.
// Its allowlisted files are checked against the sealed comparator. No git
// index, unrelated parent files or real user home are needed in this mode.
async function overlay(){
  const stamp=await read(join(root,'..','assembled.json'))
  const from=resolve(root,'../../frozen-0.2.0')
  const baseline=await read(await regular(from,snapshot))
  assert.equal(baseline.version,'0.2.0')
  assert.equal((await digest(from,snapshot)).sha256,stamp.source)
  assert.deepEqual(baseline.pin,stamp.comparator)
  const tracked=[], additions=[]
  const paths=['cli','docs','packages','public','scripts','shared','src','tests','.github/workflows']
  const files=(await readdir(root,{withFileTypes:true})).filter(d=>d.isFile()).map(d=>d.name)
  for(const name of paths){
    const folder=join(root,name)
    assert((await lstat(folder)).isDirectory(),'Unsafe directory '+name)
    for(const entry of await readdir(folder,{recursive:true,withFileTypes:true})){
      if(entry.isDirectory())continue
      const path=relative(root,join(entry.parentPath,entry.name)).replaceAll('\\','/')
      if(/^(?:public\/(?:engine|models)\/)|(?:^|\/)(?:node_modules|__pycache__)\//.test(path))continue
      assert(entry.isFile(),'Links are not accepted in study sources')
      files.push(path)
    }
  }
  for(const key of files){
    safe(key)
    const previous=baseline.records[key]
    if(/\.(wav|bin)$/.test(key))
      assert(previous&&(await digest(root,key)).sha256===previous.sha256,'Unrecognized study audio '+key)
    if(previous)tracked.push(key)
    else additions.push(key)
  }
  const sources=Object.keys(baseline.records).filter(k=>! /^(?:bin|dist|artifacts)\//.test(k))
  assert.deepEqual(sources.sort(),tracked.slice().sort(),'Missing comparator source files')
  return {tracked,additions,commit:baseline.baseCommit,comparator:stamp.source}
}
const isolated=args.length===1&&args[0]==='--study'
async function inventory() {
  const versioned = (flags) =>
    git('ls-files', '-z', ...flags)
      .split('\0')
      .filter(Boolean)
  const source=isolated?await overlay():{
    tracked:versioned(['--cached']),additions:versioned(['--others','--exclude-standard']),
    commit:git('rev-parse','HEAD').trim(),comparator:undefined
  }
  const {tracked,additions}=source
  assert(tracked.length,'No source index. Use --study inside the separate benchmark workspace.')
  const files = new Set([...tracked, ...additions])
  for (const key of files) {
    safe(key)
    assert(
      /^(?:\.github\/workflows\/[a-z-]+\.yml|(?:cli|docs|packages|public|scripts|shared|src|tests)\/[^.].*|\.gitattributes|\.gitignore|\.prettierrc\.json|LICENSE|README\.md|THIRD_PARTY\.md|index\.html|package(?:-lock)?\.json|tsconfig\.json|vite\.config\.ts)$/.test(
        key,
      ),
      'Unexpected project file ' + key,
    )
    assert(
      !/(?:\/\.|\/(?:node_modules|__pycache__|\.scratch|profiles?|recordings?)\/|(?:^|\/)(?:secret|credentials?|tokens?)[.-]|\.(?:log|env|pfx|pem|npmrc|key|bak|sqlite|tgz|pyc|tar|zip|webm|flac|mp3|opus|m4a|pcm|mp4)$)/i.test(
        key,
      ),
      'Exclude private or generated files ' + key,
    )
    if (/\.(wav|bin)$/.test(key))
      assert(
        tracked.includes(key) &&
          (key.startsWith('tests/speech/') || key === 'src/samples/soundcheck.pcm.bin'),
      )
    if (/\.(png|svg)$/.test(key)) {
      if(key==='docs/evidence/clocks.svg'){
        const svg=await readFile(await regular(root,key),'utf8')
        assert(svg.startsWith('<svg ') && !/(?:<script|<foreignObject|<image|href\s*=|on\w+\s*=|url\s*\()/i.test(svg),'Unsafe evidence graphic')
      }else assert(/^(docs\/(screenshots|diagrams|study)|public\/icons)\//.test(key))
    }
    if (/\.(onnx|wasm|gz)$/.test(key)) assert(key.startsWith('packages/voxworks-'))
    if (/\.(?:m?js|tsx?|py|ps1|json|md|txt|css|yml|html)$/i.test(key)) {
      const text = await readFile(await regular(root, key), 'utf8')
      assert(
        !/(?:[A-Z]:[\\/]+Users[\\/]+(?!<)|\/Users\/[^/ ]+\/|-----BEGIN [A-Z ]*PRIVATE KEY-----|_authToken\s*=\s*[^$\s]|(?:ghp_|github_pat_|npm_)[a-zA-Z0-9]{32,})/i.test(
          text,
        ),
        'Review private data in ' + key,
      )
    }
  }
  for (const dir of ['bin', 'dist']) {
    for (const item of await readdir(join(root, dir), { recursive: true, withFileTypes: true })) {
      if (item.isDirectory()) continue
      assert(item.isFile())
      const key = safe(relative(root, join(item.parentPath, item.name)).replaceAll('\\', '/'))
      assert(
        /^(?:bin\/(?:voxworks|provider-host)\.mjs|dist\/(?:(?:assets|engine|models|icons|notices)\/[a-zA-Z0-9._-]+|index\.html|sw\.js|recorder\.js|manifest\.webmanifest))$/.test(
          key,
        ),
        'Review build output ' + key,
      )
      files.add(key)
    }
  }
  const packages = await read(await regular(root, release + '/packages.json'))
  for (const key of ['packages.json', 'demo.mjs', 'DEMO.md']) files.add(release + '/' + key)
  const prior = await read(await regular(root, 'tests/diarization/0.1.0.json'))
  const old = prior.find((p) => p.name === name)
  const archives = new Map([[safe('artifacts/release-0.1.0/' + old.file), old]])
  const preceding=await read(await regular(root,'tests/diarization/0.2.0.json'))
  const previousApp=preceding.find(p=>p.name===name)
  assert.equal(previousApp.version,'0.2.0')
  archives.set(safe('artifacts/release-0.2.0/'+previousApp.file),previousApp)
  for (const p of packages) {
    assert.equal(p.file, p.name + '-' + p.version + '.tgz')
    archives.set(safe(release + '/' + p.file), p)
  }
  for (const key of archives.keys()) files.add(key)
  const records = {}
  for (const key of [...files].sort()) {
    const file = await digest(root, key)
    const entry = archives.get(key)
    if (entry) {
      assert.equal(file.integrity, entry.integrity, 'Archive digest ' + key)
      assert.equal(file.bytes, entry.bytes)
    }
    records[key] = file
  }
  const app = packages.find((p) => p.name === name)
  assert.equal(app.version, version)
  const pin = { npx: app.integrity, pages: records['dist/sw.js'].sha256 }
  // A pre-measurement digest protects the release and the whole word
  // harness, not just the executable. The later report lives separately.
  const inputs = {
    version, pin, packages,
    files: Object.fromEntries(Object.entries(records).filter(([key]) => !key.startsWith('docs/study/'))),
  }
  const inputPath = 'artifacts/study-inputs-' + version + '.json'
  if (action === '--record')
    await writeFile(join(root,inputPath),JSON.stringify(inputs,null,2)+'\n',{flag:'wx'})
  if (action !== '--inventory') {
    const earlier = await read(await regular(root,inputPath))
    assert.deepEqual(inputs, earlier, 'Candidate changed after the measurement freeze')
    records[inputPath] = await digest(root,inputPath)
  }
  if (action === '--preserve') {
    // An unqualified copy has a different name and an explicit failure
    // record. It can never satisfy the --seal qualification check.
    for(const key of ['README.md','recognition.html','blocked.json','evaluation.json'])
      assert(records['docs/study/'+key],'Missing blocked study evidence '+key)
    const blocked=await read(join(root,'docs/study/blocked.json'))
    assert.equal(blocked.qualified,false)
    assert.equal(blocked.version,version)
    assert.deepEqual(blocked.pin,pin)
    assert.equal(blocked.evaluation,records['docs/study/evaluation.json'].sha256)
    assert.equal(blocked.chart,records['docs/study/recognition.html'].sha256)
    assert(Array.isArray(blocked.failures)&&blocked.failures.length>0&&blocked.failures.every(v=>typeof v==='string'&&v.trim()))
  }
  if (action === '--seal') {
    assert(!records['docs/study/blocked.json'],'An unqualified copy cannot be sealed as a verified study')
    for (const key of ['README.md','recognition.html','qualification.json','evaluation.json','browser.json'])
      assert(records['docs/study/'+key],'Missing evidence '+key)
    const result = await read(join(root, 'docs/study/qualification.json'))
    assert.equal(result.comparator,previousApp.integrity)
    assert.equal(result.evaluation,records['docs/study/evaluation.json'].sha256)
    assert.equal(result.chart,records['docs/study/recognition.html'].sha256)
    assert.equal(result.browser,records['docs/study/browser.json'].sha256)
    assert.deepEqual(result.pin, pin)
    assert.deepEqual(result.packages, packages)
    assert.equal(result.version, version)
  }
  return {
    version,
    purpose:action==='--preserve'?'blocked-internal-review':'local-study',
    verifiedChecks:action==='--seal',
    publicationAuthorized:false,
    baseCommit:source.commit,
    comparatorSource:source.comparator,
    includesLocalChanges: true,
    created: new Date().toISOString(),
    node: process.version,
    pin,
    additions: additions.sort(),
    records,
  }
}
async function verify(dir) {
  const data = await read(await regular(dir, snapshot))
  assert.equal(data.version, version)
  assert(data.records['scripts/snapshot.mjs'] && data.records['package-lock.json'])
  assert.equal(data.publicationAuthorized,false)
  assert(data.purpose==='local-study'||data.purpose==='blocked-internal-review')
  assert.equal(data.verifiedChecks,data.purpose==='local-study')
  if(!data.verifiedChecks)assert(data.records['docs/study/blocked.json'])
  else assert(data.records['docs/study/qualification.json'])
  console.log(data.verifiedChecks?'Local study checks verified. No release authorization.':'Unqualified internal candidate. Read docs/study/blocked.json.')
  for (const [key, file] of Object.entries(data.records)) {
    assert.deepEqual(await digest(dir, key), file, 'Snapshot changed at ' + key)
  }
  const app = await read(join(dir, release, 'packages.json'))
  for (const entry of app) assert.equal(data.records[release + '/' + entry.file].integrity, entry.integrity)
  assert.equal(data.pin.npx, app.find((p) => p.name === name).integrity)
  assert.equal(data.pin.pages, data.records['dist/sw.js'].sha256)
  console.log(
    'Verified',
    Object.keys(data.records).length,
    'files and',
    app.length,
    'release archives for',
    version,
  )
  console.log('Snapshot manifest SHA-256', (await digest(dir, snapshot)).sha256)
}
if (['--inventory','--record','--check-inputs','--preserve','--seal'].includes(action)) {
  assert.equal(args.length, isolated?1:0)
  const data = await inventory()
  console.log(
    'Reviewed',
    Object.keys(data.records).length,
    'project and release files including',
    data.additions.length,
    'untracked sources',
  )
  console.log(
    'Bytes',
    Object.values(data.records).reduce((n, f) => n + f.bytes, 0),
    data.pin,
  )
  if (action === '--seal' || action === '--preserve') {
    const out = join(root, 'artifacts', (action==='--seal'?'frozen-':'review-') + version)
    // Refuse to replace an earlier snapshot. No hard links back to a live tree.
    assert((await lstat(join(root, 'artifacts'))).isDirectory())
    await mkdir(out)
    for (const key of Object.keys(data.records)) {
      const dest = join(out, key)
      await mkdir(dirname(dest), { recursive: true })
      await copyFile(await regular(root, key), dest, constants.COPYFILE_EXCL)
    }
    await writeFile(join(out, snapshot), JSON.stringify(data, null, 2) + '\n', { flag: 'wx' })
    await verify(out)
  }
} else {
  await verify(root)
  if (action === '--demo') {
    process.env.VOXWORKS_HOME = join(
      resolve(process.env.VOXWORKS_HOME || join(homedir(), '.voxworks')),
      'candidates',
      version,
    )
    process.argv.splice(2, 1)
    if (!args.some((arg) => /^--port(?:=|$)/.test(arg)))
      process.argv.push('--port', String(47380 + Number(version.split('.')[1])))
    await import(pathToFileURL(join(root, release, 'demo.mjs')).href)
  }
}
