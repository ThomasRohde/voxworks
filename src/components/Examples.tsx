import {useEffect,useMemo,useRef,useState} from 'react'
import {Check,Play,Pause,AudioLines,TriangleAlert} from 'lucide-react'
import {rate,wavBlob} from '../../shared/audio.ts'
import {languages} from '../../shared/languages.ts'
import {clock} from '../../shared/schema.ts'
import {examples,type Example} from '../speech/examples.ts'
import {useText} from '../i18n.ts'
import {Dialog} from './ui.tsx'
import './experiment.css'

function Preview({sample,name,focus,range}:{sample:Float32Array;name:string;
  focus:(el:HTMLAudioElement)=>void;range?:{start:number;end:number}}){
  const t=useText()
  const ref=useRef<HTMLAudioElement>(null)
  const [playing,setPlaying]=useState(false)
  const [position,setPosition]=useState(0)
  const [error,setError]=useState(false)
  const duration=sample.length/rate
  const levels=useMemo(()=>{
    const size=120
    return Array.from({length:size},(_,i)=>{
      let peak=0
      for(let j=Math.floor(i*sample.length/size);j<Math.floor((i+1)*sample.length/size);j++)
        peak=Math.max(peak,Math.abs(sample[j]))
      return Math.max(.8,Math.min(18,Math.sqrt(peak)*25))
    })
  },[sample])
  useEffect(()=>{
    const el=ref.current!
    const url=URL.createObjectURL(wavBlob([sample]))
    el.src=url
    return ()=>{el.pause();el.removeAttribute('src');URL.revokeObjectURL(url)}
  },[sample])
  function toggle(){
    const el=ref.current!
    if(playing)el.pause()
    else{focus(el);void el.play().catch(()=>setError(true))}
  }
  return <div className="trial-audio">
    <audio ref={ref} onPlay={()=>setPlaying(true)} onPause={()=>setPlaying(false)}
      onTimeUpdate={e=>setPosition(e.currentTarget.currentTime)}/>
    <button aria-label={t(playing?'pause':'trialPlay')+' · '+name} onClick={toggle}>
      {playing?<Pause/>:<Play/>}
    </button>
    <svg viewBox="0 0 360 44" aria-hidden="true" focusable="false" preserveAspectRatio="none">
      {range&&<rect x={360*range.start/duration} y="1" height="42" width={360*(range.end-range.start)/duration} rx="3"/>}
      {levels.map((h,i)=><path d={'M '+(3*i+1.5)+' '+(22-h)+' v '+(2*h)}
        key={i} data-heard={position/duration>i/levels.length}/>)}
    </svg>
    <time>{clock(duration)}</time>
    {error&&<small role="alert">{t('audioError')}</small>}
  </div>
}
function Findings({result}:{result:Example}){
  const t=useText()
  const {a,b}=result
  const play=useRef<HTMLAudioElement|null>(null)
  function focus(el:HTMLAudioElement){if(play.current!==el)play.current?.pause();play.current=el}
  const works=a.check.mode==='phase'&&!a.before.words.length&&a.after.words.length>0
  return <div className="trial-grid">
    <article data-trial="phase">
      <span className="trial-stamp">{works?<Check/>:<AudioLines/>}{t(works?'trialRecovered':'trialResult')}</span>
      <h3>{t('trialTwo')}</h3>
      <p>{t('trialOpposite')}</p>
      <Preview sample={a.sample} name={t('trialTwo')} focus={focus}/>
      <dl>
        <dt>{t('trialAverage')}</dt>
        <dd className="trial-before" lang={a.before.language}>{a.before.text||t('lensNoWords')}</dd>
        <dt>{t('trialChecked')} · {a.after.language&&languages[a.after.language].name}</dt>
        <dd className="trial-words" lang={a.after.language}>{a.after.text||t('lensNoWords')}</dd>
      </dl>
    </article>
    <article data-trial="gap">
      <span className="trial-stamp"><TriangleAlert/>{t('trialUnknown')}</span>
      <h3>{t('trialCut')}</h3>
      <p>{t('trialCutHint')}</p>
      <Preview sample={b.sample} name={t('trialCut')} focus={focus} range={b}/>
      <dl>
        <dt>{t('trialRange')} · {clock(b.start)} – {clock(b.end)}</dt>
        <dd className="trial-marked" lang={b.raw.language}>
          {b.left} <mark>{t('trialGap')}</mark> {b.right}
        </dd>
      </dl>
      <details>
        <summary>{t('lensRaw')}</summary>
        <p lang={b.raw.language}>{b.raw.text||t('lensNoWords')}</p>
        <small>{t('trialInside')} {b.unsure}</small>
      </details>
    </article>
  </div>
}

export function Examples({close,ready}:{close:()=>void;ready:boolean}){
  const t=useText()
  const active=useRef<AbortController|null>(null)
  const [step,progress]=useState(0)
  const [error,message]=useState('')
  const [result,display]=useState<Example>()
  useEffect(()=>()=>{active.current?.abort();active.current=null},[])
  async function run(){
    if(active.current||!ready)return
    const ctrl=new AbortController()
    active.current=ctrl
    message('')
    progress(1)
    try{
      const data=await examples(ctrl.signal,progress)
      if(!ctrl.signal.aborted)display(data)
    }catch(error){
      if(!ctrl.signal.aborted)message(error instanceof Error&&error.message==='offlineMissing'?'trialModels':'trialFailed')
    }finally{
      if(active.current===ctrl){active.current=null;progress(0)}
    }
  }
  return <Dialog wide close={close} title={t('trialTitle')}>
    <section className="trial">
      <p>{t('trialHow')}</p>
      {result?<Findings result={result}/>:<div className="trial-start">
        <AudioLines/>
        {step?<><progress value={step} max={4} aria-label={t('processing')}/>
          <p role="status">{t('trialStep'+step)}</p>
          <button className="bordered" onClick={close}>{t('cancel')}</button></>:
          ready?<button className="primary" data-start onClick={()=>void run()}>{t('trialRun')}</button>:
          <p>{t('trialModels')}</p>}
        {error&&<p role="alert">{t(error)}</p>}
      </div>}
      <p className="trial-credit"><a href="./notices/NOTICE.txt" download="Voxworks-NOTICE.txt">FLEURS · Conneau et al. · CC BY 4.0</a> · {t('trialCredit')}</p>
    </section>
  </Dialog>
}
