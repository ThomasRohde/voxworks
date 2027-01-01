import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import { runInNewContext } from 'node:vm'
import { combine, rate } from '../shared/audio.ts'
import { SpeechGain } from '../src/speech/level.ts'

const worklet = await readFile('public/recorder.js', 'utf8')
test('very quiet input gets bounded recognition gain without mutating retained audio or clipping loud returns', () => {
  const gain = new SpeechGain()
  const silent = new Float32Array(640)
  const quiet = new Float32Array(640).fill(0.0004)
  const loud = new Float32Array(640).fill(0.08)
  assert.equal(gain.process(silent, 0), silent)
  const lifted = gain.process(quiet, quiet[0])
  assert.notEqual(lifted, quiet)
  assert(quiet.every((x) => x === Math.fround(0.0004)))
  assert(lifted.every((x) => x > quiet[0] && x <= quiet[0] * 16))
  assert.equal(gain.process(loud, loud[0]), loud)
  assert.equal(gain.process(quiet, quiet[0]), quiet)
})

test('Speech gain releases a loud voice after silence, not between syllables or on audible background sound', () => {
  for (const [packets, ambient, release] of [
    [10, 0, false],
    [20, 0, true],
    [20, 0.0008, false],
  ] as const) {
    const gain = new SpeechGain()
    const quiet = new Float32Array(640).fill(0.001)
    const loud = new Float32Array(640).fill(0.7)
    const room = new Float32Array(640).fill(ambient)
    gain.process(loud, loud[0])
    for (let i = 0; i < packets; i++) gain.process(room, room[0])
    const result = gain.process(quiet, quiet[0])
    assert.equal(result !== quiet, release)
    if (release) assert(result[639] > 0.01 && result[639] <= quiet[0] * 16)
    assert.equal(gain.process(loud, loud[0]), loud)
  }
})

function record(sampleRate: number) {
  const packets: Float32Array[] = []
  let ended = false
  let node!: { process: (input: Float32Array[][]) => boolean }
  const port = {
    onmessage: (_: { data: string }) => {},
    postMessage(chunk: Float32Array | null) {
      assert(!ended)
      if (chunk) packets.push(chunk)
      else ended = true
    },
  }
  runInNewContext(worklet, {
    sampleRate,
    AudioWorkletProcessor: class {
      port = port
    },
    registerProcessor(name: string, Processor: new () => typeof node) {
      assert.equal(name, 'voxworks-recorder')
      node = new Processor()
    },
  })
  return {
    push(freq: number, seconds: number) {
      const samples = Float32Array.from({ length: Math.round(seconds * sampleRate) }, (_, i) =>
        Math.sin((i * 2 * Math.PI * freq) / sampleRate),
      )
      for (let i = 0; i < samples.length; i += 128) assert(node.process([[samples.subarray(i, i + 128)]]))
    },
    command: (data: string) => port.onmessage({ data }),
    packets,
    ended: () => ended,
  }
}

function rms(samples: Float32Array) {
  let total = 0
  for (const v of samples) total += v * v
  return Math.sqrt(total / samples.length)
}

for (const sr of [8000, 16000, 32000, 44100, 48000, 96000]) {
  test('worklet preserves the speech band and clock at ' + sr + ' Hz', () => {
    const recorder = record(sr)
    recorder.push(1000, 1)
    recorder.command('stop')
    assert(recorder.ended())
    assert.equal(recorder.packets.length, 25)
    assert(recorder.packets.every((p) => p.length === 640))
    const pcm = combine(recorder.packets)
    assert.equal(pcm.length, rate)
    assert(Math.abs(rms(pcm) - Math.SQRT1_2) < 0.01)
    let cycles = 0
    for (let i = 1; i < pcm.length; i++) if (pcm[i - 1] <= 0 && pcm[i] > 0) cycles++
    assert(Math.abs(cycles - 1000) <= 3)
    if (sr < 32000) return
    const noise = record(sr)
    noise.push(12000, 1)
    noise.command('stop')
    assert(rms(combine(noise.packets).subarray(64)) < 0.004, 'reject aliases from above 8 kHz')
  })
}
test('pause flushes a short packet and resume starts clean with no captured gap', () => {
  const recorder = record(48000)
  recorder.push(1000, 0.017)
  recorder.command('pause')
  assert.equal(recorder.packets[0].length, 272)
  recorder.push(1000, 0.2)
  recorder.command('resume')
  recorder.push(0, 0.03)
  recorder.command('stop')
  assert(recorder.ended())
  assert.equal(recorder.packets.length, 2)
  assert.equal(recorder.packets[1].length, 480)
  assert.equal(rms(recorder.packets[1]), 0)
})

for (const sampleRate of [16000, 44100, 48000])
  test('Dual-source clock survives missing input, mute and pause at ' + sampleRate + ' Hz', () => {
    const packets: [Float32Array, Float32Array][] = []
    let node!: { process: (inputs: Float32Array[][]) => boolean }
    const port = {
      onmessage: (_: { data: string }) => {},
      postMessage(chunk: [Float32Array, Float32Array] | null) {
        if (chunk) {
          assert.equal(chunk[0].length, chunk[1].length)
          assert.notEqual(chunk[0].buffer, chunk[1].buffer)
          packets.push(chunk)
        }
      },
    }
    runInNewContext(worklet, {
      sampleRate,
      AudioWorkletProcessor: class {
        port = port
      },
      registerProcessor(_: string, Processor: new (opts: { numberOfInputs: number }) => typeof node) {
        node = new Processor({ numberOfInputs: 2 })
      },
    })
    const a = new Float32Array(sampleRate / 10).fill(0.25)
    const b = new Float32Array(sampleRate / 10).fill(-0.55)
    node.process([[a], [b]])
    node.process([[], [b]])
    port.onmessage({ data: 'pause' })
    node.process([[a], [b]])
    port.onmessage({ data: 'resume' })
    node.process([[a], []])
    port.onmessage({ data: 'stop' })
    const mic = combine(packets.map((p) => p[0]))
    const shared = combine(packets.map((p) => p[1]))
    assert.equal(mic.length, 4800)
    assert.equal(shared.length, mic.length)
    assert(Math.abs(mic[800] - 0.25) < 0.001)
    assert(Math.abs(shared[800] + 0.55) < 0.001)
    assert.equal(mic[2400], 0)
    assert(Math.abs(shared[2400] + 0.55) < 0.001)
    assert.equal(shared[4000], 0)
    assert(Math.abs(mic[4000] - 0.25) < 0.001)
  })

for(const sampleRate of [16000,44100,48000])
  for(const dual of [false,true])test('Tab polarity, mono fallback and pause retain clock '+sampleRate+' '+dual,()=>{
    const lanes:Float32Array[][]=[[],[]]
    let node!:{process:(inputs:Float32Array[][])=>boolean}
    const port={
      onmessage:(_: {data:string})=>{},
      postMessage(data:[Float32Array,Float32Array]|Float32Array|null){
        if(!data)return
        assert.equal(Array.isArray(data),dual)
        if(Array.isArray(data)){
          lanes[0].push(data[0]);lanes[1].push(data[1])
        }else lanes[0].push(data)
      }
    }
    runInNewContext(worklet,{
      sampleRate,
      AudioWorkletProcessor:class{port=port},
      registerProcessor(_:string, P:new(options:unknown)=>typeof node){
        node=new P({processorOptions:{stereo:true},numberOfInputs:dual?2:1})
      }
    })
    for(const mode of ['opposite','mono','right','equal','different']){
      port.onmessage({data:'resume'})
      const length=sampleRate/5
      for(let i=0;i<length;i+=128){
        const n=Math.min(128,length-i)
        const a=new Float32Array(n).fill(mode==='right'?0:.4)
        const b=new Float32Array(n).fill(mode==='opposite'?-.4:mode==='different'?.2:.4)
        const mic=new Float32Array(n).fill(-.1)
        const pair=mode==='mono'?[a]:[a,b]
        assert(node.process(dual?[[mic,mic],pair]:[pair]))
      }
      port.onmessage({data:'pause'})
    }
    port.onmessage({data:'stop'})
    const share=combine(lanes[dual?1:0])
    assert.equal(share.length,16000)
    for(let i=0;i<5;i++)assert(Math.abs(share[3200*i+1300]-(i===4?.3:.4))<.001)
    if(dual){
      const mic=combine(lanes[0])
      assert.equal(mic.length,share.length)
      for(let i=0;i<5;i++)assert(Math.abs(mic[3200*i+1300]+.1)<.001)
    }
  })
