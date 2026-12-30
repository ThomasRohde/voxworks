import { openAsBlob } from 'node:fs'
import { packageBytes } from '../shared/packages.ts'
import { files, inflate, languages, verify, type Asset, type Choice } from '../shared/languages.ts'
import { Recognizer, single, joinWords, type Word } from '../shared/asr.ts'
import { waveSource } from '../shared/audio.ts'
import { fileSpeech, fileWindows, identifyFile } from '../shared/recognition.ts'
import { correct, vocabulary } from '../shared/corrections.ts'
import { activeProfile } from '../shared/schema.ts'
import { readHome } from './home.ts'
import { localPack } from './models.ts'

export async function transcribe(dir: string, input: string, language?: Choice) {
  const src = await waveSource(await openAsBlob(input))
  if (!src) throw new Error('CLI input must be PCM or float WAV. Open other formats in Studio.')
  const { state } = await readHome(dir)
  const profile = activeProfile(state)
  let lang = language ?? profile.recognition
  async function asset(a: Asset) {
    return verify(a, Uint8Array.from(await packageBytes(a)).buffer)
  }
  const asr = new Recognizer(single(await asset(files['tinyasr.wasm'])))
  const vad = await inflate(await asset(files['silero_vad.onnx.gz']))
  if (lang === 'auto') {
    const lid = await inflate(await asset(files['tinylid.bin.gz']))
    const result = await identifyFile(src, async (pcm) => asr.detect(pcm, lid, vad, profile.language))
    if (!result) throw new Error('No speech detected. Specify --lang to override.')
    lang = result.language
    console.error('Detected', lang, Math.round(result.probability * 100) + '%')
  }
  const pack = languages[lang].pack
  const bytes = await localPack(dir, pack).catch((e) => {
    throw new Error(
      e?.message === 'offlineMissing'
        ? 'Run voxworks models install ' + pack + ' first'
        : 'Failed to verify ' + pack + '. Run voxworks doctor and repair its npm package.',
    )
  })
  asr.load(
    await inflate(Uint8Array.from(bytes).buffer),
    vad,
    await inflate(await asset(files['tinypar.tpar.gz'])),
  )
  const ctx = { profile: profile.id, workspace: 'transcribe' as const, language: lang }
  asr.start(lang, 'file', vocabulary(state.rules, ctx))
  const words: Word[] = []
  for await (const chunk of fileWindows(src))
    for (const e of asr.push(fileSpeech(chunk))) if (e.type === 'commit') words.push(...e.words)
  for (const e of asr.finish()) if (e.type === 'commit') words.push(...e.words)
  asr.dispose()
  console.log(correct(joinWords(words), state.rules, ctx).text)
}
