import { useSyncExternalStore } from 'react'
import { pairLanguage } from '../../shared/language-pair.ts'
import { Job, type SpeechOptions } from './client.ts'
import { ManualTurns } from './manual-turns.ts'
import type { Finding, QualityStats } from '../../shared/quality/check.ts'
import type { Quality } from '../../shared/quality/window.ts'
import { CaptureTiming } from '../../shared/quality/timing.ts'
import { settle,maxEvidence,languageRuns } from '../../shared/quality/lens.ts'
import { SpeakerClient } from './speaker-client.ts'
import { emptySheet, replaceSheet, scopeFor, sheetFor, updateSheet } from '../../shared/speakers/document.ts'
import type { SpeakerSource, SpeakerStats } from '../../shared/speakers/types.ts'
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
  type SpeakerSheet,
} from '../../shared/schema.ts'
import { correct, countHits, vocabulary } from '../../shared/corrections.ts'
import { LiveTurns, type MeetingLanguage } from './turns.ts'
import {
  current,
  manualPair,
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
import { checkpointTake, findDoc } from '../editing.ts'
import { signalFloor, SpeechGain } from './level.ts'

type Phase = 'idle' | 'waiting' | 'recording' | 'paused' | 'processing' | 'download'
type Meter = {
  phase: Phase
  seconds: number
  progress: number
  levels: number[]
  handover?: string
  partial: string
  draft?: Word[]
  hasWords: boolean
  lastSound: number
  lastShared: number
  wordQueue: number
  timingWarning:boolean
  micLabel?: string
  sharing: boolean
  surface?: string
  inputs: InputLevels
  micMuted: boolean
  lang?: Locale
  lock?: Choice
  probability?: number
  threads: number
  file: boolean
  audioVersion: number
  speakers?: SpeakerStats
  speakerScope?: string
  stableTo?: number
  quality?:Quality
  qualityStats?:QualityStats
  lowMemory?:boolean
}
const idle: Meter = {
  phase: 'idle',
  seconds: 0,
  progress: 0,
  levels: [],
  partial: '',
  handover: undefined,
  hasWords: false,
  lastSound: 0,
  lastShared: 0,
  wordQueue: 0,
  timingWarning:false,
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
export function useDraftWords() {
  return useSyncExternalStore(subscribe, () => meter.draft)
}
export function useSpeakerStats(scope?: string) {
  return useSyncExternalStore(subscribe, () =>
    !scope || meter.speakerScope === scope ? meter.speakers : undefined,
  )
}
export function useStableBoundary(scope: string) {
  return useSyncExternalStore(subscribe, () => (meter.speakerScope === scope ? meter.stableTo : undefined))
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
export function takeLanguage(language: Choice) {
  active?.takeLanguage(language)
}
export function holdLanguage(language: MeetingLanguage) {
  active?.holdLanguage(language)
}
export function flipLanguage() {
  active?.flipLanguage()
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
  const manual = !file && doc.kind === 'dictate' && profile.languagePair?.enabled
    ? profile.languagePair : undefined
  const target = manual ? pairLanguage(manual) : profile.recognition
  const bilingual = (!!manual || !!current().bilingual) && doc.kind === 'dictate' && !file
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
      activeProfile(current().data).recognition !== profile.recognition
    )
      return
  }
  const run = new Session(findDoc(doc.id), profile, bilingual, manual)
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
  private job?: Job
  private parallel?: ManualTurns
  private speakers?: SpeakerClient
  private fileSpeakers?: SpeakerSheet
  private asrWaiting = 0
  private mic?: Awaited<ReturnType<typeof capture>>
  private queue: Promise<void> = Promise.resolve()
  private turns?: LiveTurns
  private retained?: WaveRecording
  private samples = 0
  private lastSound = 0
  private turnStart = 0
  private base: Section
  private switched = false
  private hasWords = false
  private timing=new CaptureTiming()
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
  private findings:Finding[]=[]
  private userEdited=false
  private manualChoice=false
  private currentChoice?: Choice
  private quality:Quality
  private lowMemory:boolean
  constructor(
    private doc: Doc,
    private profile: Profile,
    private bilingual: boolean,
    private manual?: Profile['languagePair'],
  ) {
    this.section = doc.sections[doc.index]
    this.base = this.section
    this.previousText = this.section.text
    const opening = manual ? pairLanguage(manual) : bilingual ? 'auto' : profile.recognition
    this.lang = opening === 'auto' ? doc.language : opening
    const brief = current().brief
    const terms = brief?.doc === doc.id && brief.profile === profile.id ? brief.terms : []
    const requested=current().data.settings.quality??'balanced'
    const memory=(navigator as Navigator&{deviceMemory?:number}).deviceMemory
    this.lowMemory=requested!=='live'&&!!memory&&memory<4
    this.quality=this.lowMemory?'live':requested
    const config: SpeechOptions = {
      quality:this.quality,
      offset:this.section.duration,
      waiting:()=>this.asrWaiting/rate,
      onQuality:stats=>{if(active===this)update({qualityStats:stats})},
      onReview:finding=>{
        if(active===this&&this.findings.length<maxEvidence)this.findings.push(finding)
      },
      language: opening,
      bilingual: bilingual && !manual,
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
            recent: this.asrWaiting<rate*.5 ? joinWords(this.words.slice(-60)) : undefined,
          },
          terms,
        ),
      onThreads: (threads) => update({ threads }),
      onLanguage: (lang, probability) => {
        this.lang = lang
        update({ lang, probability })
      },
      onEvents: (events) => this.events(events),
    }
    const beginTurn = (seconds: number) => {
        this.turnStart = seconds
        if (this.hasWords) {
          this.base = findDoc(doc.id).sections[doc.index]
          this.switched = this.base.language !== this.lang
          this.previousText = this.base.text
          this.changedByUser = false
          this.previouslyApplied = []
          this.words = []
        }
    }
    if (manual && !(memory && memory < 4) && navigator.hardwareConcurrency !== 1) {
      this.parallel=new ManualTurns(pairLanguage(manual),manual.english,{
        ...config,
        // The visible selection can advance before earlier words are saved.
        onLanguage:lang=>{if(active===this)update({lang,probability:undefined})}
      },{
        begin:(language,seconds)=>{
          this.lang=language
          beginTurn(seconds)
        },
        preview:handover=>{if(active===this)update({handover})},
        fail:error=>this.fail(error)
      },o=>new Job(o), (memory??0)>=8 && navigator.hardwareConcurrency>=8)
      return
    }
    this.job=new Job(config)
    this.turns = new LiveTurns(
      this.job,
      opening,
      bilingual,
      beginTurn,
      () => {
        // The unisolated Pages build has one CPU thread for live recognition.
        // Keep native sentence boundaries on the threaded path while it keeps up.
        return meter.threads === 1 || this.asrWaiting >= 3 * rate ? this.lang : undefined
      },
    )
  }
  private begin(file: boolean) {
    display({ busy: true, notice: '', selected: undefined })
    update({
      ...idle,
      phase: file ? 'processing' : 'waiting',
      quality:this.quality,lowMemory:this.lowMemory,
      sharing: !file && this.input !== 'mic',
      lang: !this.manual && (this.bilingual || this.profile.recognition === 'auto') ? undefined : this.lang,
      lock: file ? undefined : this.manual ? pairLanguage(this.manual) : this.bilingual ? 'auto' : this.profile.recognition,
      file,
      audioVersion: meter.audioVersion,
    })
  }
  private trackSpeakers(source: SpeakerSource) {
    const settings = current().data.settings
    if (!settings.speakers) return
    const scope = scopeFor(this.doc)
    const take = newId().replaceAll('-', '').slice(0, 16)
    const offset = this.fileMode ? 0 : this.section.duration
    const surface = this.mic?.surface
    update({ speakerScope: scope, stableTo: offset })
    this.speakers = new SpeakerClient({
      source,
      mode: settings.performance ?? 'auto',
      patch: (p) => {
        if (this.ctrl.signal.aborted) return
        update({ stableTo: p.stableTo + offset })
        if (this.fileMode) {
          this.fileSpeakers = updateSheet(this.fileSpeakers ?? emptySheet(scope), p, take, offset)
        } else {
          patchDoc(this.doc.id, (d) => ({
            speakers: replaceSheet(
              d,
              updateSheet(sheetFor(d, scope) ?? emptySheet(scope), p, take, offset, surface),
            ),
          }))
        }
      },
      status: (speakers) => {
        if (!this.ctrl.signal.aborted) update({ speakers })
      },
    })
  }
  private events(events: Event[]) {
    if (this.ctrl.signal.aborted) return
    for (const event of events) {
      if (event.type === 'partial') {
        const draft = [...event.open, ...event.tail]
        const space = draft.length && !(this.words.length && draft[0].join) ? ' ' : ''
        const offset = this.section.duration + this.turnStart
        update({
          partial: space + joinWords(draft),
          draft:
            this.speakers && !this.fileMode
              ? draft.map((w) => ({ ...w, start: w.start + offset, end: w.end + offset }))
              : undefined,
        })
      } else if (event.type === 'commit' || event.type === 'replace') {
        const replaced = event.type === 'replace'
        this.words = replaced ? event.words : this.words.concat(event.words)
        if (!this.fileMode) this.commit(replaced, event.words)
        this.hasWords ||= !!this.words.length
        update({ partial: '', draft: undefined, hasWords: this.hasWords })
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
    if (live.text !== this.previousText) this.userEdited = this.changedByUser = true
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
      languageRuns: languageRuns(base,this.lang,offsetSeconds),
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
  takeLanguage(language: Choice) {
    if (this.bilingual || !this.mic || this.finishing || this.fileMode ||
        meter.lock === language || (language !== 'auto' && !Object.hasOwn(languages,language))) return
    // Use only packs already in the current inventory. A Pages user
    // must never start a model download while sharing a tab.
    if (needed(language,current().models).length) return notify('offlineMissing')
    update({lock:language})
    this.enqueue(async () => {
      try {
        await this.job!.prepareChoice(language)
      } catch {
        if (active===this && !this.ctrl.signal.aborted) {
          if (meter.lock===language) update({lock:this.currentChoice??this.profile.recognition})
          notify('offlineMissing')
        }
        return
      }
      this.manualChoice=true
      this.job?.auditor?.drop()
      if (language==='auto') update({lang:undefined,probability:undefined})
      await this.turns!.select(language)
      this.currentChoice=language
    })
  }
  flipLanguage() {
    if (!this.manual) return
    this.holdLanguage(meter.lock === 'da-DK' ? this.manual.english : 'da-DK')
  }
  holdLanguage(language: MeetingLanguage) {
    if (!this.bilingual || !this.mic || this.finishing || meter.lock === language) return
    if (this.manual && language !== 'da-DK' && language !== this.manual.english) return
    this.manualChoice=true
    // Capture and speaker tracking stay on the original timeline. Switch
    // the destination of future samples before returning from this event.
    if (this.parallel && language !== 'auto') {
      this.parallel.boot(language)
      if (this.parallel.overloaded) void this.stop('asrBacklog')
    } else this.enqueue(async () => {
      this.job?.auditor?.drop()
      await this.turns!.lock(language)
    })
    update({ lock: language, probability: undefined })
    if (this.manual && language !== 'auto') manualPair(true,language)
  }
  async record() {
    this.begin(false)
    const english = this.manual?.english
    // Queue warmup without awaiting it before the user-gesture protected
    // capture request. The first PCM is kept in the normal bounded queue.
    if (this.parallel) this.parallel.warm()
    else if (english) this.enqueue(() => this.job!.preparePair(english))
    const settings = current().data.settings
    if (settings.saveAudio && settings.saveDocuments) this.retained = new WaveRecording()
    const id = this.doc.id
    checkpointTake(this.doc)
    try {
      this.mic = await capture(
        {
          input: this.input,
          deviceId: this.profile.microphone,
          voiceFocus: current().voiceFocus ?? this.input === 'both',
        },
        this.ctrl.signal,
        (pcm, inputs, sources) => {
          if (this.ctrl.signal.aborted) return
          this.samples += pcm.length
          this.retained?.push(pcm)
          const peak = maxLevel(pcm)
          const signal = peak > signalFloor
          if (signal) this.lastSound = this.samples
          update({
            seconds: this.samples / rate,
            timingWarning:this.timing.observe(performance.now(),this.samples)>0,
            lastSound: this.lastSound / rate,
            lastShared: inputs.system > signalFloor ? this.samples / rate : meter.lastShared,
            wordQueue: Math.floor((this.asrWaiting + pcm.length) / rate),
            inputs,
            levels: [...meter.levels.slice(-79), peak],
          })
          this.speakers?.feed(sources, this.asrWaiting / rate, signal)
          const speech = this.gain.process(pcm, peak)
          // A short phrase may end before the first ID window. Let its trailing
          // quiet trigger the initial check and one retry without another word.
          const recentSignal = this.lastSound > 0 && this.samples - this.lastSound <= 4 * rate
          this.asrWaiting += speech.length
          if(this.asrWaiting>=1.5*rate) {
            this.job?.auditor?.overload()
            this.parallel?.overload()
          }
          const complete=()=>{
              this.asrWaiting -= speech.length
              const wordQueue = Math.floor(this.asrWaiting / rate)
              if (
                (this.finishing || meter.phase === 'paused') &&
                active === this &&
                wordQueue !== meter.wordQueue
              )
                update({ wordQueue })
          }
          if (this.parallel) this.parallel.feed(speech,complete)
          else this.enqueue(async () => {
            try { await this.turns!.feed(speech,recentSignal) }
            finally { complete() }
          })
          // Bound the recorder backlog if a decoder stops responding. The
          // user's words take priority over attempting further capture.
          if ((this.asrWaiting > rate * 30 || this.parallel?.overloaded) && !this.finishing) void this.stop('asrBacklog')
        },
        (reason) => {
          if (!this.mic) this.fail(new Error(reason))
          else void this.stop(reason)
        },
        () => update({ sharing: false }),
      )
      if (this.ctrl.signal.aborted) return
      update({ phase: 'recording', sharing: false, micLabel: this.mic.label, surface: this.mic.surface })
      this.trackSpeakers(this.input === 'system' ? 'shared' : this.input)
      patchDoc(id, { incomplete: true })
      if (this.parallel) this.parallel.boot()
      else this.enqueue(() => this.turns!.boot())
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
    this.timing.pause(pause)
    this.job?.auditor?.pause(pause)
    this.parallel?.pause(pause)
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
      const completing = this.speakers?.finish()
      await this.queue
      if (this.ctrl.signal.aborted) return
      if (this.parallel) await this.parallel.finish()
      else await this.turns!.finish()
      await this.job?.auditor?.drain()
      await completing
      if (this.ctrl.signal.aborted) return
      const section = this.section
      const elapsed = this.samples / rate
      patchDoc(this.doc.id, (d) => ({
        incomplete: false,
        sections: d.sections.map((s) =>
          s.id === section.id ? { ...settle(s,this.findings,!this.manualChoice&&!this.userEdited&&s.text===this.previousText,sheetFor(d,s.id)), duration: section.duration + elapsed,
            clockGapMs:Math.max(s.clockGapMs??0,this.timing.sustainedMs)||undefined } : s,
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
      this.trackSpeakers('file')
      await this.job!.transcribe(source, (progress, chunk) => {
        addPeaks(peaks, chunk, this.samples, source.duration * rate)
        this.samples += chunk.length
        update({ progress, seconds: this.samples / rate })
        return this.speakers?.file(chunk)
      })
      await this.speakers?.finish()
      this.ctrl.signal.throwIfAborted()
      const rawSections=segments(this.words,this.profile,this.doc,this.lang)
      if(!rawSections.length&&this.findings.some(f=>f.item.reason==='omission'))
        rawSections.push({...emptySection(),language:this.lang,duration:source.duration})
      if(!rawSections.length)throw new Error('noSpeech')
      // A retry spanning several original file segments is review-only.
      // Route each finding to a single section on the source timeline.
      const assignments=new Map<string,Finding[]>()
      for(const f of this.findings){
        const owner=rawSections.find(s=>(s.words.at(-1)?.end??Infinity)>=f.item.start)??rawSections.at(-1)!
        const list=assignments.get(owner.id)??[]
        list.push(f)
        assignments.set(owner.id,list)
      }
      const sections=rawSections.map(s=>settle(s,assignments.get(s.id)??[],false,this.fileSpeakers))
      const result: Doc = {
        ...this.doc,
        sections,
        ...(this.fileSpeakers ? { speakers: [this.fileSpeakers] } : {}),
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
    this.job?.close()
    this.parallel?.close()
    this.findings=[]
    this.speakers?.close()
    if (current().brief?.doc === this.doc.id) display({ brief: undefined })
    active = undefined
    update({
      ...idle,
      threads: meter.threads,
      lang: meter.lang,
      probability: meter.probability,
      audioVersion: meter.audioVersion + 1,
      speakerScope: meter.speakerScope,
      speakers: meter.speakers,
      quality:meter.quality,
      lowMemory:meter.lowMemory,
      qualityStats:this.job?.auditor?{...this.job.auditor.stats}:this.parallel?.stats(),
    })
    display({ busy: false })
  }
}
