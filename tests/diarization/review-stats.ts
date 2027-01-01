import assert from 'node:assert/strict'
import type { Section } from '../../shared/schema.ts'
import { reviewOnly } from '../../shared/quality/evidence.ts'
import { percentile } from './host.ts'

type Observed={
  probes:number; starts:number; samples:number; messages:number
  replies:number; errors:number; latency:number[]
}

// Only numeric measurements leave the disposable profile. A cancelled
// review worker is intentionally allowed to have unanswered requests.
export function reviewStats(x:Observed,sections:Section[]){
  const {latency,...counts}=x
  assert(x.replies<=x.messages&&x.replies===latency.length)
  assert(x.replies>=x.errors&&x.errors===0)
  assert(x.samples<=x.starts*16000*24,'Oversized diagnostic replay')
  const rows=sections.flatMap(s=>s.evidence??[])
  const automated=rows.filter(v=>v.state==='changed')
  assert(!automated.some(reviewOnly),'Sensitive automatic change')
  return {
    ...counts,
    unanswered:x.messages-x.replies,
    p50:latency.length?percentile(latency,.5):null,
    p95:latency.length?percentile(latency,.95):null,
    flags:rows.length,
    alternatives:rows.filter(v=>v.alternative).length,
    automatic:automated.length,
    unresolved:rows.filter(v=>v.state==='open').length
  }
}
