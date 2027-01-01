// The fast path from tinylid_detect in the pinned v10 WASM, retaining
// the second candidate from the SAME prediction. There is no decoder
// probability here. No word data or language priors enter these scores.
import type { Abi } from '../asr.ts'
import { rate } from '../audio.ts'

export type Shortlist = {
  first: string
  probability: number
  second: string
  alternative: number
  voiced: number
}

// Only the built-in inventory uses this path. An older or incompatible
// binding returns undefined and uses regular identification. Silence
// returns null so it never triggers a second VAD or a spurious vote.
const codes = ['da', 'sv', 'no', 'lt', 'fi', 'en']
function inspect(x: Abi, memory: WebAssembly.Memory, h: number, size: number) {
  const indexes = new Map<string, number>()
  const decoder = new TextDecoder()
  for (let i = 0; i < size; i++) {
    const ptr = x.tinylid_language(h, i)
    if (!ptr || ptr >= memory.buffer.byteLength) return
    const bytes = new Uint8Array(memory.buffer, ptr, Math.min(96, memory.buffer.byteLength - ptr))
    const end = bytes.indexOf(0)
    if (end < 1) return
    const label = decoder.decode(bytes.slice(0, end))
    if (codes.includes(label)) indexes.set(label, i)
  }
  if (indexes.size === codes.length) return indexes
}

export function shortlist(
  x: Abi, memory: WebAssembly.Memory, handle: number,
  input: number, frames: number, candidates: number,
): Shortlist | null | undefined {
  if (!input || !candidates || !Number.isInteger(frames) || frames <= 0 || frames > 12 * rate) return
  if (!(x.tinylid_speech && x.tinylid_predict_parallel && x.tinylid_restrict &&
    x.tinylid_language && x.tinylid_num_languages && x.tinylid_alloc && x.tinylid_dealloc)) return
  const size = x.tinylid_num_languages(handle)
  if (size < codes.length || size > 2048) return
  const indexes = inspect(x, memory, handle, size)
  if (!indexes) return
  const bytes = 4 * (frames + 2 * size)
  const speech = x.tinylid_alloc(bytes)
  if (!speech) return
  const scores = speech + 4 * frames
  const allowed = scores + 4 * size
  try {
    // i64 count is a BigInt on actual web runtimes.
    const count = Number(x.tinylid_speech(handle, input, frames, speech))
    if (!Number.isSafeInteger(count) || count < 0 || count > frames) return
    if (!count) return null
    if (x.tinylid_predict_parallel(handle, speech, count, rate, 0, scores) !== 0 ||
        x.tinylid_restrict(handle, scores, candidates, allowed) !== 0) return
    const values = new Float32Array(memory.buffer, allowed, size)
    const ranked = Array.from(indexes, ([code, i]) => ({ code, p: values[i] }))
    if (ranked.some(({ p }) => !Number.isFinite(p) || p < 0 || p > 1.00001)) return
    ranked.sort((a, b) => b.p - a.p)
    const [best, next] = ranked
    if (best.p <= 0 || next.p === best.p) return
    return {
      first: best.code, probability: best.p,
      second: next.code, alternative: next.p,
      voiced: count / rate,
    }
  } finally {
    new Uint8Array(memory.buffer, speech, bytes).fill(0)
    x.tinylid_dealloc(speech, bytes)
  }
}
