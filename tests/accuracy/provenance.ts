import { readFile, readdir, lstat } from 'node:fs/promises'
import { join } from 'node:path'
import assert from 'node:assert/strict'
import { sha } from './paired.ts'

export async function sourceDigest(dir:string,files:string[]){
  const tree:Record<string,string>={}
  for(const name of files){
    const full=join(dir,name)
    const stat=await lstat(full)
    assert(!stat.isSymbolicLink())
    if(stat.isDirectory()){
      for(const path of (await readdir(full,{recursive:true})).sort()){
        if(!/\.(?:mjs|js|ts|json)$/u.test(path))continue
        assert(!(await lstat(join(full,path))).isSymbolicLink())
        tree[name+'/'+path.replaceAll('\\','/')]=sha(await readFile(join(full,path)))
      }
    }else tree[name]=sha(await readFile(full))
  }
  return sha(JSON.stringify(tree))
}
