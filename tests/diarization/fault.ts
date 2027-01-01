// Fault injection exists only here. It runs in a test-owned copy *after*
// provisioning. Dist, npm cache outside the disposable home and tarballs
// stay byte-identical. Baselines never use these instrumented workers.
import { strict as assert } from 'node:assert'
import { join, relative, isAbsolute } from 'node:path'
import { readdir, readFile, realpath, writeFile } from 'node:fs/promises'
import { site, sha } from './host.ts'

export const fault = process.env.FAULT
export const during = !!fault && ['lost', 'memory', 'timeout', 'failed'].includes(fault)
export async function inject(dir: string) {
  if (!fault) return
  assert(during || ['unsupported', 'blocked'].includes(fault))
  let root = join(dir, 'dist')
  if (!site) {
    const base = join(dir, 'cache', '_npx')
    const keys = (await readdir(base, { withFileTypes: true })).filter((d) => d.isDirectory())
    assert.equal(keys.length, 1)
    root = join(base, keys[0].name, 'node_modules', 'voxworks', 'dist')
  }
  const folder = join(root, 'assets')
  const files = (await readdir(folder)).filter((f) => /^gpu-worker-[A-Za-z0-9_-]+\.js$/.test(f))
  assert.equal(files.length, 1)
  const target = await realpath(join(folder, files[0]))
  const local = relative(await realpath(dir), target)
  assert(!local.startsWith('..') && !isAbsolute(local))
  const original = await readFile(target, 'utf8')
  assert.equal(sha(original), sha(await readFile(join('dist', 'assets', files[0]))))
  const script = `(()=>{
    const fault=${JSON.stringify(fault)}
    let i=0,device
    if(fault==='lost'&&navigator.gpu){
      const gpu=navigator.gpu, request=gpu.requestAdapter.bind(gpu)
      gpu.requestAdapter=async(...opts)=>{
        const adapter=await request(...opts)
        if(adapter){
          const create=adapter.requestDevice.bind(adapter)
          adapter.requestDevice=async(...args)=>(device=await create(...args))
        }
        return adapter
      }
    }
    self.addEventListener('message',e=>{
      if(e.data.type==='boot'&&['blocked','unsupported'].includes(fault)){
        e.stopImmediatePropagation()
        self.postMessage({error:fault})
      }
      if(e.data.type!=='embed'||e.data.probe||++i!==7)return
      e.stopImmediatePropagation()
      if(fault==='lost')device.destroy()
      else if(fault!=='timeout')self.postMessage({error:fault})
    })
  })();\n`
  await writeFile(target, script + original)
  return {
    fault,
    original: sha(original),
    instrumented: sha(script + original),
    method:
      fault === 'lost'
        ? 'GPUDevice.destroy on private test worker'
        : during
          ? 'mocked response on 7th embedding'
          : 'initialization response',
  }
}
