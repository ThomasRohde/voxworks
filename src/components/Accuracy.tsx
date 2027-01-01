import {type Playback} from '../speech/media.ts'
import {recheck,recheckRange,retryLimitMs} from '../speech/recheck.ts'
import { useEffect, useMemo, useRef, useState } from 'react'
import { ArrowDown, ArrowUp, Check, ChevronRight, CircleCheck, Ear, Eye, PencilLine, RotateCcw, Undo2 } from 'lucide-react'
import { joinWords } from '../../shared/asr.ts'
import { languages, locales } from '../../shared/languages.ts'
import { type Doc, type Section,clock } from '../../shared/schema.ts'
import { type Issue, lens, locate, review } from '../../shared/quality/lens.ts'
import { flags } from '../../shared/quality/evidence.ts'
import { details, fits, focuses, passageSeconds, type Filter } from '../../shared/quality/focus.ts'
import type { Locale } from '../../shared/languages.ts'
import { checkpoint, findDoc } from '../editing.ts'
import { useText } from '../i18n.ts'
import { display,notify,panel,patchSection,useStudio } from '../store.ts'
import { Player,usePlayback } from './Playback.tsx'
import { Dialog, IconButton, Picker, Toggle } from './ui.tsx'

const keyFor=(q:Issue)=>q.section+'|'+q.id
const isPending=(issue:Issue)=>issue.state==='open'||issue.state==='changed'
type Act=Parameters<typeof review>[2]
type ActOn=(item:Issue, action:Act, teach?:boolean)=>void

type Reading=NonNullable<Issue['alternative']>
function Recheck({track,item,part,show}:{track:Playback;item:Issue;part:Section;show:(v?:Reading)=>void}){
  const t=useText()
  const [language,setLanguage]=useState(item.language)
  const [working,setWorking]=useState(false)
  const [message,setMessage]=useState('')
  const hold=useRef<AbortController|null>(null)
  const memory=(navigator as Navigator&{deviceMemory?:number}).deviceMemory
  useEffect(()=>()=>{hold.current?.abort();hold.current=null},[])
  if(item.alternative)return null
  if(memory&&memory<4)return <small>{t('qualityLow')}</small>
  if(!recheckRange(track,item))return <small>{t('recheckLimit')}</small>
  async function check(){
    if(hold.current)return
    const ctrl=new AbortController()
    hold.current=ctrl
    setWorking(true)
    setMessage('recheckBusy')
    show()
    let timed=false
    const alarm=setTimeout(()=>{timed=true;ctrl.abort()},retryLimitMs)
    try{
      const answer=await recheck(track,item,language,part.words,ctrl.signal)
      if(ctrl.signal.aborted||hold.current!==ctrl)return
      if(typeof answer==='string')setMessage(answer)
      else{show(answer);setMessage('recheckReady')}
    }catch(error){
      if(hold.current!==ctrl)return
      const code=error instanceof Error?error.message:''
      setMessage(['offlineMissing','recheckFormat','recheckLimit','audioMissing'].includes(code)?code:'recheckError')
    }finally{
      clearTimeout(alarm)
      if(hold.current===ctrl){
        if(ctrl.signal.aborted)setMessage(timed?'recheckTimeout':'recheckCancel')
        setWorking(false)
        hold.current=null
      }
    }
  }
  return <details className="qa-check">
    <summary>{t('recheck')}</summary>
    <p>{t('recheckHelp')}</p>
    <div className="qa-line">
      <Picker label={t('recheckLang')} value={language}
        options={locales.map(value=>({value,name:languages[value].name}))}
        disabled={working} change={v=>{setLanguage(v);setMessage('');show()}} />
      {working?<button className="small bordered" onClick={()=>hold.current?.abort()}>{t('cancel')}</button>:
        <button className="small bordered" onClick={()=>void check()}>{t('recheckRun')}</button>}
    </div>
    <p role="status">{message?t(message):''}</p>
  </details>
}

type Speed={speed:string;changeSpeed:(v:string)=>void}
function Listen({doc,section,item,show,speed,changeSpeed}:{doc:Doc;section:Section;item:Issue;show:(v?:Reading)=>void}&Speed){
  const t=useText()
  const file=doc.kind==='transcribe'
  const {track,audio,time,setTime,seek}=usePlayback(file?doc.id:section.id,file?undefined:section.audioId,
    file?doc.source:undefined,file?0:section.audioOffset)
  const clip=useRef(false)
  const available=track&&item.start>=track.offset-.01&&item.end<=track.offset+track.duration+.25
  useEffect(()=>{
    const el=audio.current
    if(el)el.playbackRate=Number(speed)
  },[speed,track,audio])
  useEffect(()=>{
    if(clip.current&&time>=item.end+.35){
      audio.current?.pause()
      clip.current=false
    }
  },[time,item.end,audio])
  if(!available)return <p className="qa-no-track">{t('lensNoAudio')} {file&&t('lensAttach')}</p>
  return <section className="qa-track" aria-label={t('lensListen')}>
    <div className="qa-line">
      <button className="bordered small" onClick={()=>{clip.current=true;seek(Math.max(track.offset,item.start-.2))}}>
        <Ear/>{t('lensListen')}
      </button>
      <Picker label={t('lensSpeed')} value={speed} change={changeSpeed}
        options={['0.5','0.75','1','1.25','1.5'].map(value=>({value,name:value+'×'}))}/>
    </div>
    <div onPointerDown={()=>{clip.current=false}} onKeyDown={()=>{clip.current=false}}>
      <Player track={track} audio={audio} time={time} setTime={setTime}/>
    </div>
    <Recheck track={track} part={section} item={item} show={show}/>
  </section>
}

function ReadingText({text,language}:{text:string;language:Locale}){
  return <p lang={language}>{details(text,language).map((part,i)=>
    part.mark?<mark key={i}>{part.text}</mark>:part.text)}</p>
}
type Note={dirty:(edited:boolean)=>void;warn:()=>void}
function Detail({doc,item,act,speed,changeSpeed,dirty,warn}:{doc:Doc;item:Issue;act:ActOn}&Speed&Note){
  const t=useText()
  const part=doc.sections.find(s=>s.id===item.section)!
  const anchor=locate(part.text,item)
  const visible=(item.applied??item.from).trim()
  const [draft,writeDraft]=useState(visible)
  function setDraft(text:string){writeDraft(text);dirty(text.trim()!==visible)}
  const field=useRef<HTMLTextAreaElement>(null)
  const [teach,setTeach]=useState(false)
  const edited=draft.trim()!==visible
  const canTeach=!!visible&&edited&&!!draft.trim()&&visible.length<=500&&draft.trim().length<=500
  const [preview,setPreview]=useState<Reading>()
  const alternate=item.alternative??preview
  const submit=()=>{
    if(edited&&anchor&&draft.trim())act(item,{type:'edit',text:draft,preview},teach&&canTeach)
    else if(edited)warn()
    else if(!edited)act(item,{type:'confirm'})
  }
  return <article className="qa-detail" aria-label={clock(item.start)}>
    <div className="qa-detail-time">
      <time>{clock(item.start)} – {clock(item.end)}</time><span>{t('lensStatus-'+item.state)}</span>
    </div>
    <p className="qa-excerpt">{item.excerpt}</p>
    <div className="qa-tags">{item.flags.map(f=><span key={f}>{t('flag-'+f)}</span>)}</div>
    <Listen doc={doc} section={part} item={item} show={setPreview} speed={speed} changeSpeed={changeSpeed}/>
    {item.state==='changed'&&<p className="qa-change">{t('lensChanged')}</p>}
    <div className="qa-reading">
      <h3>{t('lensRaw')} · {languages[item.language]?.name}</h3>
      {item.from?<ReadingText text={item.from} language={item.language}/>:<p>{t('lensNoWords')}</p>}
    </div>
    {alternate&&<div className="qa-reading qa-alternate">
      <h3>{t('lensOther')} · {languages[alternate.language]?.name}</h3>
      <ReadingText text={joinWords(alternate.words)} language={alternate.language}/>
      {anchor&&joinWords(alternate.words).trim()!==visible&&<button className="link" onClick={()=>{
        setDraft(joinWords(alternate.words).trim());field.current?.focus()
      }}>{t('lensChoose')} <ChevronRight/></button>}
    </div>}
    {anchor?<label className="qa-input">
      <span>{t('lensCurrent')}{edited&&<small> · {t('lensUnsent')}</small>}</span>
      <textarea rows={3} ref={field} maxLength={7900} value={draft} onChange={e=>setDraft(e.target.value)}
        onKeyDown={e=>{if(e.key==='Enter'&&(e.ctrlKey||e.metaKey)&&!e.nativeEvent.isComposing){e.preventDefault();submit()}}}/>
    </label>:<p className="qa-caution">{t('lensProtected')}</p>}
    {canTeach&&<div className="qa-line"><span>{t('lensTeach')}</span><Toggle label={t('lensTeach')} checked={teach} change={setTeach}/></div>}
    {item.flags.some(f=>['identity','number','currency','negation','commitment'].includes(f))&&<p className="qa-note">{t('lensCheck')}</p>}
    <div className="qa-controls">
      {item.previous!==undefined&&<button className="small bordered" disabled={!anchor} onClick={()=>act(item,{type:'undo'})}><Undo2/>{t('lensUndo')}</button>}
      {isPending(item)?<button className="small" onClick={()=>act(item,{type:'dismiss'})}>{t('lensSkip')}</button>:
        <button className="small" onClick={()=>act(item,{type:'restore'})}><RotateCcw/>{t('lensReopen')}</button>}
      {(isPending(item)||edited)&&<button className="small qa-save" onClick={submit} disabled={edited?!draft.trim()||!anchor:!anchor||!visible}>
        {edited?<PencilLine/>:<Check/>}{t(edited?'lensSave':'lensConfirm')}
      </button>}
    </div>
  </article>
}

export function Accuracy({doc}:{doc:Doc}){
  const t=useText()
  const {busy}=useStudio()
  const [archive,setArchive]=useState(false)
  const [filter,setFilter]=useState<Filter>('all')
  const [speed,changeSpeed]=useState('1')
  const dirty=useRef(false)
  const [discard,setDiscard]=useState<(()=>void)|undefined>()
  const [revision,setRevision]=useState(0)
  const keep=useRef<HTMLButtonElement>(null)
  useEffect(()=>{if(discard)keep.current?.focus()},[discard])
  function move(next:()=>void){
    if(dirty.current)setDiscard(()=>next)
    else next()
  }
  function keepEditing(){
    setDiscard(undefined)
    body.current?.querySelector('textarea')?.focus()
  }
  function discardAndMove(){
    dirty.current=false
    setDiscard(undefined)
    setRevision(r=>r+1)
    discard?.()
  }
  function close(){
    if(discard)keepEditing()
    else move(()=>panel())
  }
  const [cursor,setCursor]=useState(0)
  const issues=useMemo(()=>lens(doc),[doc])
  const gap=doc.sections.reduce((ms,s)=>Math.max(ms,s.clockGapMs??0),0)
  const entries=useMemo(()=>issues.filter(x=>isPending(x)!==archive),[issues,archive])
  const visible=useMemo(()=>filter==='all'?entries:entries.filter(e=>fits(e,filter)),[filter,entries])
  const length=useMemo(()=>clock(Math.ceil(passageSeconds(visible))),[visible])
  const options=useMemo(()=>[
    {value:'all' as const,name:t('lensAll')},
    ...focuses.flatMap(value=>{
      const n=entries.filter(item=>fits(item,value)).length
      return n||value===filter?[{value,name:t(value==='sound'?'lensSound':'lensMeaning')+' · '+n}]:[]
    }),
    ...flags.filter(f=>f===filter||entries.some(q=>q.flags.includes(f))).map(value=>({value,name:t('flag-'+value)}))
  ],[t,entries,filter])
  const index=Math.max(0,Math.min(cursor,visible.length-1))
  const item=visible[index]
  const top=Math.max(0,index-12)
  const active=useRef<HTMLButtonElement>(null)
  const body=useRef<HTMLDivElement>(null)
  function go(i:number){
    const target=Math.max(0,Math.min(i,visible.length-1))
    if(target!==index)move(()=>setCursor(target))
  }
  const selected=item&&keyFor(item)
  useEffect(()=>{
    active.current?.scrollIntoView({block:'nearest'})
    body.current?.scrollTo(0,0)
  },[selected])
  const apply:ActOn=(q,a,teach=false)=>{
    const current=findDoc(doc.id), section=current.sections.find(s=>s.id===q.section)
    if(!section||busy)return
    const next=review(section,q,a)
    if(!next)return notify('lensProtected')
    dirty.current=false
    setDiscard(undefined)
    checkpoint(current)
    patchSection(doc.id,section.id,next)
    if(teach&&a.type==='edit'){
      display({selected:{from:(q.applied??q.from).trim(),to:a.text.trim()},panel:'remember'})
    }
  }
  const act:ActOn=(q,a,teach)=>{
    if(a.type==='edit')apply(q,a,teach)
    else move(()=>apply(q,a,teach))
  }
  return <Dialog wide title={t('accuracy')} close={close}>
    <div className="qa-shell" onKeyDown={e=>{
      if(discard||!e.altKey||!['ArrowDown','ArrowUp'].includes(e.key))return
      e.preventDefault()
      go(index+(e.key==='ArrowDown'?1:-1))
    }}>
      {!!gap&&<p className="qa-timing">{t('reviewTimerDetail').replace('{ms}',String(gap))}</p>}
      {discard&&<div className="qa-guard" role="alert">
        <p>{t('lensDraftHelp')}</p>
        <button ref={keep} className="small bordered" onClick={keepEditing}>{t('lensKeep')}</button>
        <button className="small" onClick={discardAndMove}>{t('lensDiscard')}</button>
      </div>}
      <div className="qa-toolbar">
        <div className="qa-switch">{[false,true].map(a=><button key={String(a)} aria-pressed={archive===a}
          onClick={()=>move(()=>{setArchive(a);setFilter('all');setCursor(0)})}>{t(a?'lensArchive':'lensPending')} <b>{issues.filter(i=>isPending(i)!==a).length}</b></button>)}</div>
        <Picker<Filter> label={t('lensFilter')} value={filter} change={v=>move(()=>{setFilter(v);setCursor(0)})} options={options}/>
      </div>
      {item&&!busy?<div className="qa-columns">
        <div className="qa-left">
          <div className="qa-navigation">
            <span aria-live="polite">{index+1} / {visible.length}<time title={t('lensDuration')} aria-label={t('lensDuration')+' '+length}>{length}</time></span>
            <IconButton label={t('lensPrevious')} aria-keyshortcuts="Alt+ArrowUp" disabled={!index} onClick={()=>go(index-1)}><ArrowUp/></IconButton>
            <IconButton label={t('lensNext')} aria-keyshortcuts="Alt+ArrowDown" disabled={index+1>=visible.length} onClick={()=>go(index+1)}><ArrowDown/></IconButton>
          </div>
          <nav aria-label={t('lensHeading')} className="qa-list">
            {visible.slice(top,Math.min(visible.length,index+18)).map((q,i)=><button key={keyFor(q)}
              onClick={()=>go(i+top)} ref={i+top===index?active:undefined}
              aria-current={i+top===index?true:undefined}>
              <span><time>{clock(q.start)}</time>{t('flag-'+q.flags[0])}</span>
              <span>{q.applied||q.from||t('lensNoWords')}</span>
            </button>)}
          </nav>
        </div>
        <div ref={body} className="qa-scroll">
          <Detail doc={doc} item={item} act={act} speed={speed} changeSpeed={changeSpeed}
            dirty={value=>{dirty.current=value;setDiscard(undefined)}} warn={()=>notify('lensEmpty')}
            key={selected+'|'+item.state+'|'+item.applied+'|'+revision}/>
        </div>
      </div>:<div className="qa-empty"><CircleCheck/><h3>{t('lensNoFlags')}</h3><p>{t('lensDone')}</p></div>}
      <footer className="qa-bottom"><span>{t('lensEvidence')}</span>
        <button className="link" onClick={()=>move(()=>panel('lens'))}><Eye/>{t('lensOriginals')}</button>
      </footer>
    </div>
  </Dialog>
}
