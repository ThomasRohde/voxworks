// Input gate for *experiments*. It refuses the evaluation and reserve
// splits. Main comparisons use run.ts against a separately frozen release.
import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import {join} from 'node:path'
import {combine,waveSource} from '../../shared/audio.ts'
import type {Locale} from '../../shared/languages.ts'
import {samples} from './corpora.ts'
import {sha} from './paired.ts'
import protocol from './protocol.json' with {type:'json'}

export async function pilot(stage:string){
  assert(['development','validation'].includes(stage),'Experiments require a pilot split')
  const pin=await readFile('.scratch/paired/manifest.json')
  const manifest=JSON.parse(pin.toString())
  assert.equal(sha(await readFile('tests/accuracy/protocol.json')),manifest.protocol)
  const locales=Object.keys(protocol.languages) as Locale[]
  async function* clips(locale:Locale,limit=Infinity){
    const group=manifest.groups.find((x:{group:string;locale:string})=>x.group===stage&&x.locale===locale)
    const {base,hash,rows}=await samples('fleurs',stage,locale)
    assert(group&&group.n>0&&group.n===rows.length)
    assert.equal(hash,group.hash)
    for(let i=0;i<Math.min(limit,rows.length);i++){
      const row=rows[i]
      const frozen=group.records[i]
      assert.equal(row.sha256,frozen.input)
      assert.match(row.source,/^\d+\.wav$/)
      assert.equal(sha(row.expected),frozen.referenceHash)
      const bytes=await readFile(join(base,row.source))
      assert.equal(sha(bytes),frozen.input)
      const source=await waveSource(new Blob([Uint8Array.from(bytes)]))
      assert(source)
      const chunks:Float32Array[]=[]
      for await(const part of source.chunks())chunks.push(part)
      const pcm=combine(chunks)
      assert.equal(pcm.length,frozen.frames)
      assert.equal(sha(Buffer.from(pcm.buffer,pcm.byteOffset,pcm.byteLength)),frozen.pcm)
      try {
        yield {id:frozen.pcm as string,pcm,locale,expected:row.expected as string,referenceHash:frozen.referenceHash as string}
      }finally{pcm.fill(0)}
    }
  }
  return {pin:sha(pin),stage,locales,clips}
}
