import { joint } from './assignment.ts'
import { activity, ticks, unit, type Evidence, type Observation } from './inference.ts'
import type { Channel, SpeakerTurn } from './types.ts'

type Centre = {
  id: string
  vector?: Float32Array
  weight: number
  seconds: number
  apart: Set<string>
  simultaneous?: Set<string>
  anchors?: Float32Array[]
}
type Track = { id: string; on: Uint8Array; uncertain: boolean }
type Decision = { obs: Observation; centre: Centre; score: number; match: number; continuity: number }
export const maxCentres = 16
const minimumUpdate = 0.24
export const defaults = {
  join: 0.425,
  merge: 0.58,
  short: 0.29,
  gate: 0.405,
  continuity: 0.6,
  admit: 0.48,
  onset: minimumUpdate,
  lookback: 4.5,
  preserve: true,
  early: 0.6,
  speech: 0,
  concurrent: 0,
  // Optional comparison arms. The existing operating point remains
  // selected until held-out tests justify changing its behaviour.
  joint: false,
  anchors: false,
  simultaneous: false,
  complete: false,
  expected: 0,
}
export type Calibration = typeof defaults

function cosine(a?: Float32Array, b?: Float32Array) {
  if (!a || !b) return -1
  let sum = 0
  for (let i = 0; i < a.length; i++) sum += a[i] * b[i]
  return sum
}

// The smoothed centre retains bounded evidence, not the list of voice prints.
// Restrict the weight of correlated frames shared with the last observation.
function enroll(centre: Centre, obs: Observation, fresh: number) {
  centre.seconds += fresh
  if (!obs.vector || fresh === 0) return
  const w = Math.min(fresh, obs.clean, 4)
  if (w < minimumUpdate || (centre.weight > 2 && obs.clean < 0.8)) return
  if (!centre.vector) centre.vector = obs.vector.slice()
  else {
    for (let i = 0; i < centre.vector.length; i++)
      centre.vector[i] = centre.weight * centre.vector[i] + w * obs.vector[i]
    unit(centre.vector)
  }
  centre.weight = Math.min(24, centre.weight + w)
}

function anchor(c:Centre,obs:Observation,fresh:number) {
  if(!obs.vector||obs.clean<2||fresh<1.2)return
  const values=c.anchors??=[]
  if(values.length>=2)return
  if(!values.length){values.push(obs.vector.slice());return}
  const similarity=cosine(values[0],obs.vector)
  if(similarity>=.35&&similarity<=.79)values.push(obs.vector.slice())
}
function similarity(obs:Observation,c:Centre,anchors:boolean){
  const mean=cosine(obs.vector,c.vector)
  if(!anchors||mean<.28||!c.anchors?.length)return mean
  const other=Math.max(...c.anchors.map(v=>cosine(v,obs.vector)))
  return Math.max(mean,Math.min(mean+.10,other-.07))
}

export class OnlineTracker {
  private bank: Centre[] = []
  private prior: Track[] = []
  private origin = 0
  constructor(
    readonly source: Channel,
    private tuning: Calibration = defaults,
  ) {}
  get size() {
    return this.bank.length
  }
  clear() {
    for (const c of this.bank){
      c.vector?.fill(0)
      for(const v of c.anchors??[])v.fill(0)
    }
    this.bank = []
    this.prior = []
  }
  private newVoice(): Centre {
    const c: Centre = {
      id: this.source + '-' + (this.bank.length + 1),
      weight: 0,
      seconds: 0,
      apart: new Set(),
    }
    this.bank.push(c)
    return c
  }
  private decide(w: Evidence) {
    const pairs: Decision[] = []
    for (const obs of w.observations) {
      for (const centre of this.bank) {
        const prev = this.prior.find((t) => t.id === centre.id)
        let shared = 0,
          old = 0,
          total = 0
        if (prev)
          for (let t = w.start; t < w.cursor; t++) {
            const a = w.masks[t - w.start]
            const b = prev.on[t - this.origin]
            if (a & obs.slot) total++
            if (b) old++
            if (a & obs.slot && b) shared++
          }
        // A high intersection relative to both tracks anchors a position
        // after a permutation of the segmentation model's three local slots.
        const continuity = shared < 4 ? 0 : (2 * shared) / (old + total)
        const match = similarity(obs,centre,this.tuning.anchors)
        const evidence = Math.min(centre.weight, obs.clean)
        const threshold = obs.clean < 1.2 ? this.tuning.short : this.tuning.join
        if (continuity < 0.42 && match < threshold) continue
        // A position in the local segmentation can be reused by a different
        // talker. Once both windows have sufficient clean speech, require
        // acoustic support even for a perfect intersection of masks.
        if (match !== -1 && evidence >= 1.2 && match < this.tuning.gate * Math.min(1, evidence / 3)) continue
        const bonus = match === -1 ? 1.35 : this.tuning.continuity * Math.max(0.35, 1 - evidence / 5)
        pairs.push({ obs, centre, score: Math.max(match, 0) + continuity * bonus, match, continuity })
      }
    }
    const chosen = new Map<number, Decision>()
    const occupied = new Set<string>()
    // Distinct local speakers cannot use the same meeting ID in a window.
    const winners=this.tuning.joint?joint(pairs):pairs.sort((a,b)=>b.score-a.score)
    for (const d of winners) {
      if (chosen.has(d.obs.slot) || occupied.has(d.centre.id)) continue
      chosen.set(d.obs.slot, d)
      occupied.add(d.centre.id)
    }
    for (const obs of w.observations) {
      const fresh =
        w.masks.subarray(w.cursor - w.start).reduce((n, m) => n + Number(Boolean(m & obs.slot)), 0) / ticks
      let d = chosen.get(obs.slot)
      // Wait for enough new frames to initialize a usable centre. Otherwise
      // a short window revision consumes a slot without saving any vector.
      if (
        !d &&
        obs.vector &&
        obs.clean >= this.tuning.admit &&
        fresh > 0 &&
        fresh >= this.tuning.onset &&
        this.size < maxCentres
      ) {
        d = { obs, centre: this.newVoice(), score: 0, match: 0, continuity: 0 }
        chosen.set(obs.slot, d)
      }
      if (d) {
        if(this.tuning.anchors)anchor(d.centre,obs,fresh)
        enroll(d.centre, obs, fresh)
      }
    }
    for (const a of chosen.values())
      for (const b of chosen.values()) {
        if (a === b)continue
        if(this.tuning.simultaneous&&Math.min(a.obs.clean,b.obs.clean)>=.4){
          let common=0
          for(const mask of w.masks)if((mask&a.obs.slot)&&(mask&b.obs.slot))common++
          if(common>=.18*ticks)(a.centre.simultaneous??=new Set<string>()).add(b.centre.id)
        }
        if(Math.min(a.obs.clean, b.obs.clean) < 0.6) continue
        if (
          w.masks.some((m) => (m & a.obs.slot) !== 0 && (m & b.obs.slot) !== 0) ||
          cosine(a.obs.vector, b.obs.vector) < 0.4
        )
          a.centre.apart.add(b.centre.id)
      }
    return chosen
  }
  update(w: Evidence): SpeakerTurn[] {
    const assigned = this.decide(w)
    // Keep clean embedding frames and acoustic matches independent from the
    // decision about turn boundaries. Never invent a slot without evidence.
    const timings =
      w.scores && (this.tuning.speech || this.tuning.concurrent)
        ? activity(w.scores, w.masks.length, this.tuning.speech, this.tuning.concurrent)
        : w.masks
    const tracks: Track[] = []
    for (const obs of w.observations) {
      const d = assigned.get(obs.slot)
      const id = d?.centre.id ?? this.source + '-unknown'
      const uncertain = !d || obs.clean < 0.75 || (d.score > 0 && d.continuity < 0.65 && d.match < 0.48)
      let track = tracks.find((t) => t.id === id)
      if (!track) {
        track = { id, on: new Uint8Array(w.masks.length), uncertain }
        tracks.push(track)
      }
      for (let i = 0; i < w.masks.length; i++) if (timings[i] & obs.slot) track.on[i] = 1
    }
    if (this.tuning.preserve) {
      // A revision without new acoustic evidence must not erase a known
      // label if the previous frame unambiguously belonged to one person.
      const unclear = tracks.find((t) => t.id === this.source + '-unknown')
      if (unclear)
        for (let i = 0; i < w.cursor - w.start; i++) {
          if (!unclear.on[i]) continue
          const options = this.prior.filter(
            (t) => !t.id.endsWith('-unknown') && t.on[i + w.start - this.origin],
          )
          if (options.length !== 1) continue
          const prev = options[0]
          let existing = tracks.find((t) => t.id === prev.id)
          if (!existing) {
            existing = { id: prev.id, on: new Uint8Array(w.masks.length), uncertain: true }
            tracks.push(existing)
          }
          if (!existing.on[i]) {
            existing.on[i] = 1
            unclear.on[i] = 0
          }
        }
    }
    this.prior = tracks
    this.origin = w.start
    const turns: SpeakerTurn[] = []
    for (const t of tracks) {
      let left = -1
      for (let i = 0; i <= t.on.length; i++) {
        if (t.on[i] && left < 0) left = i
        if (!t.on[i] && left >= 0) {
          if (i - left >= 3)
            turns.push({
              source: this.source,
              speaker: t.id,
              start: (w.start + left) / ticks,
              end: (w.start + i) / ticks,
              ...(t.uncertain ? { uncertain: true } : {}),
            })
          left = -1
        }
      }
    }
    return turns.sort((a, b) => a.start - b.start)
  }
  // Match a recurring voice before Stop without rescanning the transcript.
  // Never project two active local tracks onto the same live ID. The editor
  // can veto suggestions for named speakers and manually assigned turns.
  reconcile(live = false): Record<string, string> {
    const aliases: Record<string, string> = {}
    if (live && !this.tuning.early) return aliases
    const active = new Set(live ? this.prior.map((t) => t.id) : [])
    const edges: { a: Centre; b: Centre; match: number }[] = []
    for (let i = 0; i < this.size; i++)
      for (let j = i + 1; j < this.size; j++) {
        const a = this.bank[i],
          b = this.bank[j]
        const match = cosine(a.vector, b.vector)
        const threshold=live ? this.tuning.early : this.tuning.merge
        const first=!live&&this.tuning.expected>0?Math.max(.52,threshold-.04):threshold
        if (match >= first) edges.push({ a, b, match })
      }
    const sets = this.bank.map((c) => [c])
    for (const { a, b } of edges.sort((a, b) => b.match - a.match)) {
      const l = sets.find((x) => x.includes(a))!
      const r = sets.find((x) => x.includes(b))!
      const expected=this.tuning.expected
      if(!live&&expected>=2&&expected<=maxCentres&&sets.length<=expected&&cosine(a.vector,b.vector)<.7)continue
      if (
        l === r ||
        l.some((x) =>
          r.some((y) => {
            if (active.has(x.id) && active.has(y.id)) return true
            if(x.simultaneous?.has(y.id)||y.simultaneous?.has(x.id))return true
            const sim = cosine(x.vector, y.vector)
            if(!live&&this.tuning.complete&&(x.apart.has(y.id)||sim<this.tuning.merge))return true
            return (x.apart.has(y.id) && sim < 0.68) || sim < this.tuning.short
          }),
        )
      )
        continue
      l.push(...r)
      sets.splice(sets.indexOf(r), 1)
    }
    for (const group of sets) {
      const keep = live
        ? group.reduce((a, b) => (this.bank.indexOf(a) < this.bank.indexOf(b) ? a : b))
        : group.sort((a, b) => b.seconds - a.seconds)[0]
      for (const c of group) if (c !== keep) aliases[c.id] = keep.id
    }
    return aliases
  }
}
