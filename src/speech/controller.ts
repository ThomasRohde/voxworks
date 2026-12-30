import { useSyncExternalStore } from 'react'
import { Job } from './client.ts'
import { joinWords, type Word, type Event } from '../../shared/asr.ts'
import { rate, WaveRecording } from '../../shared/audio.ts'
import { languages, type Locale, automaticPacks, packAsset, type Choice } from '../../shared/languages.ts'
import {
  activeProfile,
  emptySection,
  newId,
  type Doc,
  type Section,
  type Profile,
} from '../../shared/schema.ts'
import { correct, countHits, vocabulary } from '../../shared/corrections.ts'
import { LiveTurns, type MeetingLanguage } from './turns.ts'
import {
  current,
  display,
  notify,
  problem,
  change,
  panel,
  patchDoc,
  flush,
  openDoc,
  refreshModels,
  awaitModels,
  offline,
} from '../store.ts'
import { getPack, storeAudio, download, loopback, type Inventory } from '../platform/service.ts'
import {
  capture,
  decode,
  captureFailure,
  maxLevel,
  addPeaks,
  rememberAudio,
  playback,
  type InputLevels,
} from './media.ts'
import { checkpoint, findDoc } from '../editing.ts'
import { signalFloor, SpeechGain } from './level.ts'

type Phase = 'idle' | 'waiting' | 'recording' | 'paused' | 'processing' | 'download'
type Meter = {
  phase: Phase
  seconds: number
  progress: number
  levels: number[]
  partial: string
  hasWords: boolean
  lastSound: number
  micLabel?: string
  sharing: boolean
  surface?: string
  inputs: InputLevels
  micMuted: boolean
  lang?: Locale
  lock?: MeetingLanguage
  probability?: number
  threads: number
  file: boolean
  audioVersion: number
}
const idle: Meter = {
  phase: 'idle',
  seconds: 0,
  progress: 0,
  levels: [],
  partial: '',
  hasWords: false,
  lastSound: 0,
  sharing: false,
  micMuted: false,
  inputs: { mic: 0, system: 0 },
  threads: 1,
  file: false,
  audioVersion: 0,
}
let meter = idle
const listeners = new Set<() => void>()
function subscribe(fn: () => void) {
  listeners.add(fn)
  return () => {
    listeners.delete(fn)
  }
}
export function useMeter() {
  return useSyncExternalStore(subscribe, () => meter)
}
// Do not rerender the editing surface on every meter tick.
export function useLiveWords() {
  return useSyncExternalStore(subscribe, () => meter.partial)
}
export function useCapturePhase() {
  return useSyncExternalStore(subscribe, () =>
    meter.file ? 'idle' : meter.sharing ? 'shareWaiting' : meter.phase,
  )
}
function update(p: Partial<Meter>) {
  meter = { ...meter, ...p }
  listeners.forEach((f) => f())
}
let active: Session | undefined
let preparing: AbortController | undefined
export function pause() {
  active?.pause()
}
export function muteMic() {
  active?.muteMic()
}
export function holdLanguage(language: MeetingLanguage) {
  active?.holdLanguage(language)
}
export function stop() {
  void active?.stop()
}
export function cancel() {
  preparing?.abort()
  active?.release()
}

const meetingPacks = [languages['da-DK'].pack, languages['en-GB'].pack]
export function needed(choice: Choice, inventory: Inventory, bilingual = false) {
  return (bilingual ? meetingPacks : choice === 'auto' ? automaticPacks : [languages[choice].pack]).filter(
    (id) => inventory[id] !== 'ready',
  )
}
const packSize = (ids: string[]) => ids.reduce((n, id) => n + packAsset(id).size, 0)
export function downloadBytes(choice: Choice, inventory: Inventory, bilingual = false) {
  return loopback ? 0 : packSize(needed(choice, inventory, bilingual))
}
// Static hosting only. Keep the chosen file in memory through provisioning.
// Never switch on the microphone after a potentially lengthy network wait.
export async function provision(ids: string[], file: boolean) {
  const ctrl = (preparing = new AbortController())
  const total = packSize(ids)
  let received = 0
  display({ busy: true, notice: '' })
  update({ ...idle, phase: 'download', file, audioVersion: meter.audioVersion })
  try {
    for (const id of ids) {
      ctrl.signal.throwIfAborted()
      await download(id, ctrl.signal, (n) => update({ progress: (received + n) / total }), offline())
      received += packAsset(id).size
      await refreshModels()
    }
    ctrl.signal.throwIfAborted()
    return true
  } catch (e) {
    if (!ctrl.signal.aborted) problem(e, 'downloadError')
    return false
  } finally {
    preparing = undefined
    update({ ...idle, audioVersion: meter.audioVersion })
    display({ busy: false })
  }
}

export async function start(doc: Doc, file?: File) {
  try {
    await awaitModels()
  } catch {
    notify('storageError')
    return
  }
  if (
    active ||
    preparing ||
    current().data.settings.active[doc.kind] !== doc.id ||
    current().data.settings.workspace !== doc.kind
  )
    return
  const profile = activeProfile(current().data)
  const target = profile.recognition
  const bilingual = !!current().bilingual && doc.kind === 'dictate' && !file
  const missing = needed(target, current().models, bilingual)
  if (missing.length) {
    if (loopback) {
      panel('models')
      notify(target === 'auto' ? 'needAll' : 'needModel')
      return
    }
    if (offline()) return notify('offlineMissing')
    if (!(await provision(missing, !!file))) return
    if (!file) return notify('modelReady')
    if (
      current().data.settings.active[doc.kind] !== doc.id ||
      current().data.settings.workspace !== doc.kind ||
      activeProfile(current().data).recognition !== target
    )
      return
  }
  const run = new Session(findDoc(doc.id), profile, bilingual)
  active = run
  if (file) void run.file(file)
  else void run.record()
}

function append(left: string, right: string, line = false) {
  return left && right
    ? left + (line && !left.endsWith('\n') ? '\n\n' : /\s$/.test(left) ? '' : ' ') + right
    : left + right
}
export function segments(words: Word[], profile: Profile, doc: Doc, lang: Locale) {
  const result: Section[] = []
  let group: Word[] = []
  const finish = () => {
    const text = joinWords(group).trim()
    if (text) {
      const { text: corrected, hits } = correct(text, current().data.rules, {
        profile: profile.id,
        workspace: 'transcribe',
        document: doc.id,
        language: lang,
      })
      result.push({
        ...emptySection(),
        original: text,
        text: corrected,
        corrected,
        hits,
        words: group,
        language: lang,
        duration: group.at(-1)!.end - group[0].start,
      })
    }
    group = []
  }
  for (const w of words) {
    if (
      group.length &&
      (w.start - group.at(-1)!.end > 1.3 || w.start - group[0].start > 23 || w.text.includes('\n'))
    )
      finish()
    if (!w.text.trim()) continue
    group.push(w)
    if (/[.?!…]["”]?$/u.test(w.text) && w.end - group[0].start >= 5) finish()
  }
  if (group.length) finish()
  return result
}
class Session {
  private ctrl = new AbortController()
  private job: Job
  private mic?: Awaited<ReturnType<typeof capture>>
  private queue: Promise<void> = Promise.resolve()
  private turns: LiveTurns
  private retained?: WaveRecording
  private samples = 0
  private lastSound = 0
  private turnStart = 0
  private base: Section
  private switched = false
  private hasWords = false
  private gain = new SpeechGain()
  private input = current().audioInput
  private finishing = false
  private words: Word[] = []
  private lang: Locale
  private section: Section
  private previousText: string
  private previouslyApplied: Section['hits'] = []
  private changedByUser = false
  private fileMode = false
  constructor(
    private doc: Doc,
    private profile: Profile,
    private bilingual: boolean,
  ) {
    this.section = doc.sections[doc.index]
    this.base = this.section
    this.previousText = this.section.text
    this.lang = profile.recognition === 'auto' ? doc.language : profile.recognition
    const brief = current().brief
    const terms = brief?.doc === doc.id && brief.profile === profile.id ? brief.terms : []
    this.job = new Job({
      language: profile.recognition,
      bilingual,
      preference: doc.language,
      pack: getPack,
      hints: (language) =>
        vocabulary(
          current().data.rules,
          {
            profile: profile.id,
            workspace: doc.kind,
            document: doc.id,
            language,
          },
          terms,
        ),
      onThreads: (threads) => update({ threads }),
      onLanguage: (lang, probability) => {
        this.lang = lang
        update({ lang, probability })
      },
      onEvents: (events) => this.events(events),
    })
    this.turns = new LiveTurns(this.job, bilingual ? 'auto' : profile.recognition, bilingual, (seconds) => {
      this.turnStart = seconds
      if (this.hasWords) {
        this.base = findDoc(doc.id).sections[doc.index]
        this.switched = this.base.language !== this.lang
        this.previousText = this.base.text
        this.changedByUser = false
        this.previouslyApplied = []
        this.words = []
      }
    })
  }
  private begin(file: boolean) {
    display({ busy: true, notice: '', selected: undefined })
    update({
      ...idle,
      phase: file ? 'processing' : 'waiting',
      sharing: !file && this.input !== 'mic',
      lang: this.bilingual || this.profile.recognition === 'auto' ? undefined : this.lang,
      lock: this.bilingual ? 'auto' : undefined,
      file,
      audioVersion: meter.audioVersion,
    })
  }
  private events(events: Event[]) {
    if (this.ctrl.signal.aborted) return
    for (const event of events) {
      if (event.type === 'partial') {
        const draft = [...event.open, ...event.tail]
        const space = draft.length && !(this.words.length && draft[0].join) ? ' ' : ''
        update({ partial: space + joinWords(draft) })
      } else if (event.type === 'commit' || event.type === 'replace') {
        const replaced = event.type === 'replace'
        this.words = replaced ? event.words : this.words.concat(event.words)
        if (!this.fileMode) this.commit(replaced, event.words)
        this.hasWords ||= !!this.words.length
        update({ partial: '', hasWords: this.hasWords })
      }
    }
  }
  private commit(replaced: boolean, added: Word[]) {
    // Append stable commits only. The final paragraph pass can revise the machine's
    // own suffix, never an intervening user edit. The lens retains the refined text.
    const base = this.base
    const ctx = {
      profile: this.profile.id,
      language: this.lang,
      workspace: this.doc.kind,
      document: this.doc.id,
    }
    const doc = findDoc(this.doc.id)
    const live = doc.sections.find((s) => s.id === base.id)!
    const raw = joinWords(this.words)
    const result = correct(raw, current().data.rules, ctx)
    if (live.text !== this.previousText) this.changedByUser = true
    let text = append(base.text, result.text, this.switched)
    if (this.changedByUser)
      text = replaced
        ? live.text
        : append(live.text, correct(joinWords(added), current().data.rules, ctx).text)
    if (!this.words.length && !raw) return
    const corrected = append(base.corrected, result.text, this.switched)
    const offset = corrected.length - result.text.length
    const offsetSeconds = this.section.duration + this.turnStart
    const next = {
      ...live,
      original: append(base.original, raw, this.switched),
      corrected,
      text,
      hits: [...base.hits, ...result.hits.map((h) => ({ ...h, offset: offset + h.offset }))],
      language: this.lang,
      skipped: false,
      duration: this.section.duration + this.samples / rate,
      words: [
        ...base.words,
        ...this.words.map((w) => ({ ...w, start: w.start + offsetSeconds, end: w.end + offsetSeconds })),
      ],
    }
    change((s) => ({
      ...s,
      rules: countHits(countHits(s.rules, this.previouslyApplied, -1), result.hits),
      documents: s.documents.map((d) =>
        d.id !== doc.id
          ? d
          : { ...d, updated: Date.now(), sections: d.sections.map((p) => (p.id === base.id ? next : p)) },
      ),
    }))
    this.previouslyApplied = result.hits
    this.previousText = text
  }
  private enqueue(task: () => Promise<void>) {
    this.queue = this.queue
      .then(async () => {
        if (!this.ctrl.signal.aborted) await task()
      })
      .catch((e) => this.fail(e))
  }
  holdLanguage(language: MeetingLanguage) {
    if (!this.bilingual || this.finishing) return
    update({ lock: language })
    this.enqueue(() => this.turns.lock(language))
  }
  async record() {
    this.begin(false)
    const settings = current().data.settings
    if (settings.saveAudio && settings.saveDocuments) this.retained = new WaveRecording()
    const id = this.doc.id
    checkpoint(this.doc)
    try {
      this.mic = await capture(
        {
          input: this.input,
          deviceId: this.profile.microphone,
          voiceFocus: current().voiceFocus ?? this.input === 'both',
        },
        this.ctrl.signal,
        (pcm, inputs) => {
          if (this.ctrl.signal.aborted) return
          this.samples += pcm.length
          this.retained?.push(pcm)
          const peak = maxLevel(pcm)
          const signal = peak > signalFloor
          if (signal) this.lastSound = this.samples
          update({
            seconds: this.samples / rate,
            lastSound: this.lastSound / rate,
            inputs,
            levels: [...meter.levels.slice(-79), peak],
          })
          const speech = this.gain.process(pcm, peak)
          // A short phrase may end before the first ID window. Let its trailing
          // quiet trigger the initial check and one retry without another word.
          const recentSignal = this.lastSound > 0 && this.samples - this.lastSound <= 4 * rate
          this.enqueue(() => this.turns.feed(speech, recentSignal))
        },
        (reason) => {
          if (!this.mic) this.fail(new Error(reason))
          else void this.stop(reason)
        },
        () => update({ sharing: false }),
      )
      if (this.ctrl.signal.aborted) return
      update({ phase: 'recording', sharing: false, micLabel: this.mic.label, surface: this.mic.surface })
      patchDoc(id, { incomplete: true })
      this.enqueue(() => this.turns.boot())
    } catch (e) {
      if (!this.ctrl.signal.aborted) this.fail(new Error(captureFailure(e)))
    }
  }
  muteMic() {
    if (!this.mic || this.input !== 'both' || this.finishing) return
    const micMuted = !meter.micMuted
    this.mic.muteMic(micMuted)
    update({ micMuted, inputs: { ...meter.inputs, mic: 0 } })
  }
  pause() {
    const pause = meter.phase === 'recording'
    this.mic?.pause(pause)
    update({ phase: pause ? 'paused' : 'recording' })
  }
  async stop(warning?: string) {
    if (this.finishing || !this.mic) return
    this.finishing = true
    update({ phase: 'processing' })
    try {
      await this.mic.stop()
      if (this.ctrl.signal.aborted) return
      await this.queue
      if (this.ctrl.signal.aborted) return
      await this.turns.finish()
      const section = this.section
      const elapsed = this.samples / rate
      patchDoc(this.doc.id, (d) => ({
        incomplete: false,
        sections: d.sections.map((s) =>
          s.id === section.id ? { ...s, duration: section.duration + elapsed } : s,
        ),
      }))
      if (this.retained && elapsed > 0) {
        const past = await playback(section.id, section.audioId, section.audioOffset).catch(() => undefined)
        const contiguous =
          past && Math.abs(past.offset + past.duration - section.duration) < 0.1 ? past : undefined
        const offset = contiguous?.offset ?? section.duration
        const duration = elapsed + section.duration - offset
        const { blob, peaks } = this.retained.finish(contiguous)
        this.retained = undefined
        const audioId = newId()
        try {
          if (section.audioId && !past) throw new Error('audioMissing')
          if (loopback && blob.size > 256 * 1024 * 1024) throw new Error('largeMedia')
          await flush()
          await storeAudio(audioId, blob)
        } catch {
          // Leave prior saved recordings and IDs untouched on a quota, size or
          // write failure. The user can still export this take before reloading.
          rememberAudio(section.id, { blob, duration, offset, peaks, unsaved: true })
          notify('unsavedAudio')
          this.release()
          return
        }
        rememberAudio(section.id, { blob, duration, offset, peaks })
        patchDoc(this.doc.id, (d) => ({
          sections: d.sections.map((s) => (s.id === section.id ? { ...s, audioId, audioOffset: offset } : s)),
        }))
      }
      if (warning || !this.hasWords) {
        const status =
          this.input === 'mic'
            ? this.lastSound
              ? 'soundNoWords'
              : 'noInput'
            : this.lastSound
              ? 'sharedNoWords'
              : 'sharedNoInput'
        notify(warning ?? status)
      }
      this.release()
    } catch (e) {
      this.fail(e)
    }
  }
  async file(file: File) {
    this.fileMode = true
    this.begin(true)
    try {
      const source = await decode(file)
      this.ctrl.signal.throwIfAborted()
      const peaks = Array<number>(1600).fill(0)
      await this.job.transcribe(source, (progress, chunk) => {
        addPeaks(peaks, chunk, this.samples, source.duration * rate)
        this.samples += chunk.length
        update({ progress, seconds: this.samples / rate })
      })
      const sections = segments(this.words, this.profile, this.doc, this.lang)
      if (!sections.length) throw new Error('noSpeech')
      const result: Doc = {
        ...this.doc,
        sections,
        title: file.name.replace(/\.[^.]*$/, ''),
        source: file.name,
        duration: source.duration,
        updated: Date.now(),
        index: 0,
      }
      rememberAudio(result.id, { blob: file, peaks, duration: source.duration, offset: 0 })
      change((s) => ({
        ...s,
        documents: s.documents.map((d) => (d.id === result.id ? result : d)),
        rules: countHits(
          s.rules,
          sections.flatMap((p) => p.hits),
        ),
      }))
      this.release()
      openDoc(result)
    } catch (e) {
      this.fail(e)
    }
  }
  private fail(e: unknown) {
    if (this.ctrl.signal.aborted) return
    this.release()
    problem(e, 'engineError')
    void refreshModels().catch(() => {})
  }
  release() {
    if (active !== this) return
    this.ctrl.abort()
    this.job.close()
    if (current().brief?.doc === this.doc.id) display({ brief: undefined })
    active = undefined
    update({
      ...idle,
      threads: meter.threads,
      lang: meter.lang,
      probability: meter.probability,
      audioVersion: meter.audioVersion + 1,
    })
    display({ busy: false })
  }
}
