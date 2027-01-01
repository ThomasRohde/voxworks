// Pure offline evaluator. Neither references nor decoded words appear in the report.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'

export function tokens(value: string, locale: string, strict = false) {
  const clean = value.normalize('NFC').trim().replace(/\s+/gu, ' ')
  if (strict) return clean ? clean.split(' ') : []
  const text = clean.toLocaleLowerCase(locale).replaceAll('’', "'").replaceAll('−', '-')
  return Array.from(text.matchAll(/(?<![\p{L}\p{N}])[+-]?\p{N}+(?:[.,:/]\p{N}+)*(?![\p{L}\p{M}])|[\p{L}\p{M}\p{N}]+(?:'[\p{L}\p{M}]+)*|[%€£$¥]/gu), m => m[0])
}

export type Counts = { n: number; s: number; d: number; i: number }
export const errors = ({ s, d, i }: Counts) => s + d + i
export const zero = (): Counts => ({ n: 0, s: 0, d: 0, i: 0 })
export function add(to: Counts, from: Counts) {
  to.n += from.n
  to.s += from.s
  to.d += from.d
  to.i += from.i
  return to
}
export const percent = (n: number, d: number) => d ? 100 * n / d : null
export const rate = (v: Counts) => percent(errors(v), v.n)

// Two rolling cost rows, packed as [total, substitutions, deletions].
// Recover insertions from total. Do not retain a clip-length square matrix.
export function edits(reference: string[], hypothesis: string[]): Counts {
  const n = reference.length, m = hypothesis.length
  if (!n || !m) return {n, s: 0, d: n, i: m}
  let a = new Uint32Array((m + 1) * 3)
  let b = new Uint32Array(a.length)
  for (let j = 1; j <= m; j++) a[j * 3] = j
  for (let k = 1; k <= n; k++) {
    b[0] = b[2] = k
    b[1] = 0
    const word = reference[k - 1]
    for (let j = 1; j <= m; j++) {
      const t = j * 3
      const change = Number(word !== hypothesis[j - 1])
      const diag = a[t - 3] + change, del = a[t] + 1, ins = b[t - 3] + 1
      if (diag <= del && diag <= ins) {
        b[t] = diag
        b[t+1] = a[t-2] + change
        b[t+2] = a[t-1]
      } else if (del <= ins) {
        b[t] = del
        b[t+1] = a[t+1]
        b[t+2] = a[t+2] + 1
      } else {
        b[t] = ins
        b[t+1] = b[t-2]
        b[t+2] = b[t-1]
      }
    }
    const tmp = a
    a = b
    b = tmp
  }
  const s = a[3*m+1], d = a[3*m+2], i = a[3*m] - s - d
  assert.equal(n - d + i, m)
  return { n, s, d, i }
}

export function compare(reference: string, hypothesis: string, locale: string) {
  function one(strict: boolean) {
    const a = tokens(reference, locale, strict), b = tokens(hypothesis, locale, strict)
    return {
      words: edits(a,b),
      characters: edits(Array.from(a.join(' ')), Array.from(b.join(' '))),
      emitted: b.length
    }
  }
  return { normalized: one(false), strict: one(true) }
}

export const sha = (v: string | Buffer) => createHash('sha256').update(v).digest('hex')
export type Scores = ReturnType<typeof compare>
export type Observation = {
  source: string
  locale: string
  condition: string
  mode: string
  recording: string
  speaker?: string
  input: string
  referenceHash: string
  seconds: number
  status: 'ok' | 'failed' | 'empty'
  detected?: string
  scores: Scores
}

function rng(seed: number) {
  let x = seed >>> 0
  assert(x, 'Seed must be non-zero')
  return () => {
    x ^= x << 13
    x ^= x >>> 17
    x ^= x << 5
    return (x >>> 0) / 4294967296
  }
}
function ci(samples: number[]) {
  if (!samples.length) return null
  samples.sort((a,b) => a-b)
  return [samples[Math.floor(.025 * (samples.length - 1))], samples[Math.ceil(.975 * (samples.length - 1))]]
}

export function assertPairs(left: Observation[], right: Observation[]) {
  const clips = new Set<string>()
  assert(left.length > 0 && left.length === right.length)
  for (let i = 0; i < left.length; i++) {
    const a = left[i], b = right[i]
    for (const k of ['source', 'locale', 'condition', 'mode', 'recording', 'speaker', 'input', 'referenceHash', 'seconds'] as const) {
      assert.equal(a[k], b[k], 'Unpaired ' + k + ' at ' + i)
    }
    assert(a.input && a.referenceHash && a.recording && Number.isFinite(a.seconds) && a.seconds > 0)
    assert(!clips.has(a.input), 'Duplicate audio in one comparison')
    clips.add(a.input)
    for (const form of ['strict','normalized'] as const) {
      const x = a.scores[form], y = b.scores[form]
      for(const row of [a,b]) {
        const {words,emitted} = row.scores[form]
        assert.equal(words.n-words.d+words.i, emitted)
        if(row.status==='failed'||row.status==='empty'&&form==='normalized')assert(!emitted&&words.d===words.n)
      }
      assert.equal(x.words.n, y.words.n)
      assert.equal(x.characters.n,y.characters.n)
    }
  }
}

// Language-stratified, paired resampling. Use one unit per recording
// when speaker metadata is missing, never one per derived perturbation.
export function paired(left: Observation[], right: Observation[], rounds=5000, seed=122631) {
  assertPairs(left,right)
  const locales = [...new Set(left.map(r=>r.locale))].sort()
  const hours = left.reduce((n,r)=>n+r.seconds,0)/3600
  const indices = locales.map(lang=>left.flatMap((r,i)=>r.locale===lang?[i]:[]))
  const groups = indices.map(rows=>{
    const bySpeaker = rows.every(i=>left[i].speaker)
    const clusters = new Map<string, number[]>()
    for (const i of rows) {
      const r=left[i]
      const key = r.source+'/'+(bySpeaker?r.speaker:r.recording)
      if(!clusters.has(key)) clusters.set(key,[])
      clusters.get(key)!.push(i)
    }
    return { unit: bySpeaker?'speaker':'recording', groups:Array.from(clusters.values()) }
  })
  function metrics(form: 'strict'|'normalized', unit: 'words'|'characters') {
    const random = rng(seed)
    const read = (row: Observation) => row.scores[form][unit]
    function summary(rows: Observation[]) {
      const c = rows.reduce((v,r)=>add(v,read(r)),zero())
      const rates = indices.map(ix=>rate(ix.reduce((v,i)=>add(v,read(rows[i])),zero())))
      return { ...c, errors:errors(c), pooled:rate(c), macro:rates.some(x=>x===null)?null:rates.reduce<number>((s,n)=>s+n!,0)/rates.length }
    }
    const before = summary(left)
    const after = summary(right)
    let improved=0,worse=0
    for(let i=0;i<left.length;i++){
      const delta=errors(read(right[i]))-errors(read(left[i]))
      if(delta>0)worse++
      if(delta<0)improved++
    }
    const values=groups.map(g=>g.groups.map(ix=>ix.reduce(([n,a,b],i)=>{
      const x=read(left[i])
      return [n+x.n,a+errors(x),b+errors(read(right[i]))]
    },[0,0,0])))
    const pooled:number[]=[], macro:number[]=[], relative:number[]=[],relativePooled:number[]=[]
    if(values.every(c=>c.length>=2))for(let t=0;t<rounds;t++){
      let total=0,base=0,next=0,m0=0,m1=0,valid=true
      for(const clusters of values) {
        let n=0,a=0,b=0
        for(let j=0;j<clusters.length;j++){
          const row=clusters[Math.floor(random()*clusters.length)]
          n+=row[0]
          a+=row[1]
          b+=row[2]
        }
        total+=n
        base+=a
        next+=b
        if(!n)valid=false
        else {m0+=a/n;m1+=b/n}
      }
      if(total)pooled.push(100*(next-base)/total)
      if(base)relativePooled.push(100*(base-next)/base)
      if(valid)macro.push(100*(m1-m0)/values.length)
      if(valid&&m0>0)relative.push(100*(m0-m1)/m0)
    }
    function deltas(a:number|null,b:number|null,point:number[],rel:number[]){
      if(a===null||b===null)return null
      return { points:b-a, ci95:ci(point), relativeReduction:percent(a-b,a), relativeCI95:a?ci(rel):null }
    }
    return {before,after,improved,worse,tied:left.length-improved-worse,pooled:deltas(before.pooled,after.pooled,pooled,relativePooled),macro:deltas(before.macro,after.macro,macro,relative)}
  }
  const stats=(rows:Observation[])=>({
    failed:rows.filter(r=>r.status==='failed').length,
    empty:rows.filter(r=>!r.scores.normalized.emitted).length,
    initialGuesses:rows.filter(r=>r.detected).length,
    wrongInitial:rows.filter(r=>r.detected && family(r.locale)!==family(r.detected)).length,
  })
  return {n:left.length,hours,rounds,seed,arm:[stats(left),stats(right)],strata:groups.map((g,i)=>({locale:locales[i],unit:g.unit,clusters:g.groups.length})),normalized:{words:metrics('normalized','words'),characters:metrics('normalized','characters')},strict:{words:metrics('strict','words'),characters:metrics('strict','characters')}}
}
export function family(locale:string){return locale.slice(0,2).replace(/^n[bn]$/,'no')}
