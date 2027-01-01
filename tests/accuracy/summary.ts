import assert from 'node:assert/strict'
import { paired, percent, type Observation } from './paired.ts'
import { focuses } from '../../shared/quality/focus.ts'
import { critical,distribution } from './insights.ts'
import type { Row } from './measure.ts'
import protocol from './protocol.json' with {type:'json'}

export function summarize(rows:Row[],cache=false){
  const n=rows.length
  assert(n)
  const sum=(f:(r:Row)=>number)=>rows.reduce((s,r)=>s+f(r),0)
  const seconds=sum(x=>x.seconds)
  const measured=rows.flatMap(r=>r.metrics?[r.metrics]:[])
  const total=(key:keyof Row['audit'])=>sum(x=>x.audit[key])
  const rev=(key:keyof Row['revisions'])=>sum(x=>x.revisions[key])
  const time=measured.reduce((s,m)=>s+m.seconds,0)
  const cpu=measured.reduce((s,m)=>s+m.cpu,0)
  const decoded=sum(x=>x.metrics?x.seconds:0)
  const hasTimings=measured.length>0&&measured.every(v=>!v.savedFrames&&!v.savedProbes)&&!cache
  const retry=sum(x=>Number(x.audit.tries>0))
  const judged=rows.flatMap(r=>r.details.tooLong?[]:[r.details])
  const review=(k:Exclude<keyof (typeof judged)[number]['review'],'categories'>)=>
    judged.reduce((s,x)=>s+x.review[k],0)
  const caught=review('errorsCaught'),issues=review('withErrors')
  const labels=[...new Set(judged.flatMap(x=>x.review.categories.map(v=>v.flag)))].sort()
  const wrongFinal=rows.filter(v=>v.selection.atEnd&&family(v.selection.atEnd)!==family(v.locale)).length
  const initialWrong=(v:Row)=>v.selection.atStart&&family(v.selection.atStart)!==family(v.locale)
  function family(locale:string){return locale.slice(0,2).replace(/^n[bn]$/u,'no')}
  const covered=rows.filter(v=>v.coverage.markedSpeech!==null)
  return {
    utterances:n,seconds,hours:seconds/3600,
    timing:hasTimings?{
      trials:measured.length,seconds:time,processedSeconds:decoded,cpuSeconds:cpu,
      rtf:decoded?time/decoded:null,cpuRTF:decoded?cpu/decoded:null,
      maxObservedPostTrialRss:measured.reduce((mx,m)=>Math.max(mx,m.rss),0),
      latestRss:measured.at(-1)?.rss,
      loads:sum(r=>r.metrics?.loads??0),loadSeconds:sum(r=>r.metrics?.loadTime??0),
      firstAudioSeconds:distribution(measured.map(r=>r.secondsToFirst)),
      firstCommitAudioSeconds:distribution(measured.map(r=>r.secondsToCommit)),
      stablePrefixAudioSeconds:distribution(measured.map(r=>r.secondsToStable)),
      stableWordDelay:distribution(rows.flatMap(r=>r.delays)),
      simulatedFirst:distribution(measured.map(r=>r.simulatedFirst)),
      simulatedWordDelay:distribution(rows.flatMap(r=>r.queuedDelays)),
      simulatedWorstBacklog:distribution(measured.map(r=>r.simulatedPeak)),
      endCompute:distribution(measured.map(r=>r.stop)),
      simulatedEnd:distribution(measured.map(r=>r.simulatedDrain))
    }:null,
    reuse:{frames:sum(x=>x.metrics?.savedFrames??0),probes:sum(x=>x.metrics?.savedProbes??0)},
    selection:{
      automatic:sum(v=>Number(!!v.selection.atStart)),wrongInitial:sum(v=>Number(!!initialWrong(v))),
      wrongFinal,recovered:sum(v=>Number(!!initialWrong(v)&&!!v.selection.atEnd&&family(v.selection.atEnd)===family(v.locale))),
      lost:sum(v=>Number(!!v.selection.atStart&&!initialWrong(v)&&!!v.selection.atEnd&&family(v.selection.atEnd)!==family(v.locale))),
      switched:sum(v=>v.selection.switched),correctDecoderSeconds:sum(x=>x.selection.correctDecoderSeconds),
      firstMatchingSelection:distribution(rows.map(r=>r.selection.firstMatch??-1))
    },
    coverage:{
      gaps:sum(r=>r.coverage.gapsAboveOneSecond),
      secondsWithoutTimedWord:sum(r=>r.coverage.noTimedWord),invalidTimestamps:sum(r=>r.coverage.invalidWords),
      speechAnnotated:covered.length,markedSpeech:covered.length?sum(r=>r.coverage.markedSpeech??0):null,
      missedMarked:covered.length?sum(r=>r.coverage.missedMarked??0):null,
    },
    audit:{
      probes:total('probes'),trialsWithRetries:retry,rate:percent(retry,n),passes:total('tries'),
      expired:total('expired'),failed:total('failed'),cancelled:total('cancelled'),
      auditMs:hasTimings?total('elapsed'):null,findings:rev('findings'),alternatives:rev('alternatives'),
      unresolved:rev('uncertain'),applied:rev('applied'),protectedRevisions:rev('violation'),possibleGaps:rev('omission'),
      editsSaved:rev('helped'),editsAdded:rev('hurt'),
      helped:sum(r=>Number(r.revisions.helped>0)),hurt:sum(r=>Number(r.revisions.hurt>0)),
      changed:sum(r=>Number(r.revisions.applied>0))
    },
    critical:critical.map(kind=>judged.reduce((s,row)=>{
      const x=row.byKind.find(v=>v.kind===kind)!
      s.total+=x.total;s.correct+=x.correct;s.sub+=x.sub;s.ins+=x.ins;s.del+=x.del
      return s
    },{kind,total:0,correct:0,sub:0,del:0,ins:0})),
    review:{
      omittedTooLong:rows.length-judged.length,
      passages:review('passages'),judged:review('judged'),unlocated:review('unlocated'),erroneous:issues,
      precision:percent(issues,review('judged')),errorsCaught:caught,totalErrors:review('errors'),
      errorCoverage:percent(caught,review('errors')),
      wordsForReview:review('words'),emitted:review('emitted'),percentWords:percent(review('words'),review('emitted')),
      // Keep old count-only reports readable. Never backfill subset counts
      // from category totals where a span can have several flags.
      focus:judged.length&&judged.every(x=>x.focus?.length===focuses.length)?focuses.map((name,i)=>{
        const stats=judged.map(x=>x.focus[i])
        assert(stats.every(x=>x.name===name))
        const s=(key:Exclude<keyof typeof stats[number],'name'>)=>stats.reduce((n,x)=>n+x[key],0)
        return {name,passages:s('passages'),judged:s('judged'),withErrors:s('withErrors'),words:s('words'),
          errorsCaught:s('errorsCaught'),seconds:s('seconds'),precision:percent(s('withErrors'),s('judged')),
          percentWords:percent(s('words'),review('emitted')),errorCoverage:percent(s('errorsCaught'),review('errors'))}
      }):undefined,
      flaggedSeconds:review('seconds'),categories:labels.map(flag=>judged.reduce((s,row)=>{
        const x=row.review.categories.find(v=>v.flag===flag)
        if(x){s.total+=x.total;s.judged+=x.judged;s.errors+=x.withErrors}
        return s
      },{flag,total:0,judged:0,errors:0}))
    }
  }
}

function raw(r:Row):Observation{
  return {...r,scores:r.raw,status:r.status==='failed'?'failed':r.raw.normalized.emitted?'ok':'empty'}
}
export function both(left:Row[],right:Row[],cache=false,rounds=protocol.bootstrap){
  assert(left.length&&right.length)
  const final=paired(left,right,rounds,protocol.seed)
  const revised=left.some(v=>v.revisions.applied)||right.some(v=>v.revisions.applied)
  return {
    final,unassisted:revised?paired(left.map(raw),right.map(raw),rounds,protocol.seed):'same-as-final',
    arms:[summarize(left,cache),summarize(right,cache)]
  }
}
