// Read-only chart from a single matched comparison. All dynamic content
// is inserted as text or numeric attributes. No network or browser storage.
const el=id=>document.getElementById(id)
const show=(id,text)=>{el(id).textContent=text}
const num=(n,d=0)=>Number.isFinite(n)?n.toLocaleString('en-GB',{minimumFractionDigits:d,maximumFractionDigits:d}):'—'
const pct=(n,d=2)=>Number.isFinite(n)?num(n,d)+'%':'—'
const pts=n=>Number.isFinite(n)?(n>0?'+':'')+num(n,2):'—'
const ci=values=>values?pts(values[0])+' to '+pts(values[1]):'No interval'
const variant={auto:'Automatic live',manual:'Language locked',file:'Imported file'}
const quality={live:'Live',balanced:'Balanced',precision:'Precision'}
const languages={'da-DK':'Danish','sv-SE':'Swedish','nb-NO':'Norwegian','nn-NO':'Nynorsk','lt-LT':'Lithuanian','fi-FI':'Finnish','en-US':'English','en-GB':'English'}
function node(tag,text,klass){
  const n=document.createElement(tag)
  n.textContent=text
  if(klass)n.className=klass
  return n
}
function opts(name,values,labels,initial) {
  const box=el(name)
  const list=Array.from(new Set(values))
  box.replaceChildren(...list.map(k=>new Option(labels[k],k)))
  box.value=list.includes(initial)?initial:list[0]
}
function headers(id,rows){
  const result=rows.map(([label,...values])=>{
    const row=document.createElement('tr')
    const head=node('th',label)
    head.scope='row'
    row.append(head,...values.map(v=>node('td',v)))
    return row
  })
  el(id).replaceChildren(...result)
}
function svg(tag,attrs) {
  const value=document.createElementNS('http://www.w3.org/2000/svg',tag)
  for(const [k,v] of Object.entries(attrs))value.setAttribute(k,String(v))
  return value
}
function interval(range,extent){
  const plot=svg('svg',{'aria-hidden':'true',focusable:'false'})
  const x=v=>(50+46*(v/extent)).toFixed(3)+'%'
  const mark=(a,b,cls)=>svg('line',{x1:x(a),x2:x(b),y1:'50%',y2:'50%',class:cls})
  for(const n of [-extent,0,extent]){
    plot.append(svg('line',{x1:x(n),x2:x(n),y1:'8%',y2:'92%',class:'guide','stroke-dasharray':n?'2,3':'none'}))
  }
  if(range){
    if(range.ci95)plot.append(mark(...range.ci95,'bar'))
    plot.append(svg('circle',{cx:x(range.points),cy:'50%',r:5.5,class:'dot'}))
  }
  return plot
}
const tone=n=>n<0?'gain':n>0?'loss':''
const named=s=>languages[s]||s
function scores(row){
  const layer=el('layer').value
  const metrics=row[layer]==='same-as-final'?row.final:row[layer]
  const [form,unit]=el('score').value.split('.')
  return metrics[form][unit]
}
let chosen=report.languages[0]
function selection(){
  return report.comparisons.find(c=>c.mode===el('mode').value&&c.label===el('quality').value)
}
function settings(choice) {
  const arms=Object.keys(variant).map(mode=>{
    const comparison=report.comparisons.find(c=>c.mode===mode&&c.label===choice.label)
    const row=comparison?.locales.find(r=>r.locale===chosen)
    if(!row)return
    const values=scores(row)
    const first=row.arms[1].timing?.simulatedFirst?.p50
    return {mode,values,first}
  }).filter(Boolean)
  const auto=arms.find(r=>r.mode==='auto')
  const manual=arms.find(r=>r.mode==='manual')
  const visible=!!auto&&!!manual
  el('settings').hidden=!visible
  if(!visible)return
  const setting=quality[choice.label]
  show('setting-context',named(chosen)+' · '+setting+' · '+el('score').selectedOptions[0].textContent)
  const statistic=el('mean').value
  headers('settings-body',arms.map(({mode,values,first})=>[
    variant[mode],pct(values.before[statistic]),pct(values.after[statistic]),
    mode==='file'?'Full recording':Number.isFinite(first)?num(first,2)+' s':'—'
  ]))
  const change=manual.values.after[statistic]-auto.values.after[statistic]
  const relation=Math.abs(change)<.005?'within 0.01 points of':num(Math.abs(change),2)+' percentage points '+(change<0?'below':'above')
  show('setting-summary','For '+named(chosen)+' in 0.3.0 '+setting+', the locked error rate was '+relation+' the automatic rate. This comparison changes the setting within one version.')
}
function detail() {
  const choice=selection()
  const row=choice.locales.find(l=>l.locale===chosen)
  const {final,arms}=row
  const totals=scores(row)
  const delta=totals[el('mean').value]
  settings(choice)
  show('detail',named(chosen)+' in detail')
  show('duration',num(final.n)+' utterances · '+num(final.hours*60,1)+' minutes · '+num(final.normalized.words.before.n)+' reference words')
  const chars=el('score').value.endsWith('characters')
  show('countLabel',chars?'Character errors':'Word errors')
  const raw=el('layer').value==='unassisted'&&row.unassisted!=='same-as-final'
  const counts=raw?row.unassisted:final
  headers('counts',[
    ['Substitutions',num(totals.before.s),num(totals.after.s)],
    ['Deletions',num(totals.before.d),num(totals.after.d)],
    ['Insertions',num(totals.before.i),num(totals.after.i)],
    ['Empty outputs',...counts.arm.map(v=>num(v.empty))],
    ['Failures',...counts.arm.map(v=>num(v.failed))]
  ])
  el('ties').replaceChildren(node('span',num(totals.improved)+' better','gain'),node('span',num(totals.tied)+' tied'),node('span',num(totals.worse)+' worse','loss'))
  show('delta','Difference in points, 95% interval '+ci(delta?.ci95)+'. '+num(final.strata[0].clusters)+' '+final.strata[0].unit+' clusters.')
  const mode=choice.mode
  const speed=arms.map(v=>v.timing)
  const ms=v=>Number.isFinite(v)?num(v,2)+' s':'—'
  const costs=[
    ['Real-time factor',...speed.map(v=>v?num(v.rtf,3):'—')],
    ['CPU seconds',...speed.map(v=>num(v?.cpuSeconds,1))],
    ['Sampled RSS in MiB',...speed.map(v=>v?num(v.maxObservedPostTrialRss/1048576):'—')]
  ]
  if(mode!=='file')costs.push(
    ['First words p50',...speed.map(v=>ms(v?.simulatedFirst.p50))],
    ['First words p95',...speed.map(v=>ms(v?.simulatedFirst.p95))],
    ['Stable delay p50',...speed.map(v=>ms(v?.simulatedWordDelay.p50))],
    ['Stable delay p95',...speed.map(v=>ms(v?.simulatedWordDelay.p95))],
    ['Finish p95',...speed.map(v=>ms(v?.simulatedEnd.p95))]
  )
  headers('compute',costs)
  show('clock',speed.every(Boolean)?'Single-thread CPU replay. Delay estimates include the simulated queue. RSS is sampled after each trial.':'Timing unavailable for this comparison.')
  const after=arms[1]
  const review=after.review
  const byFocus=review.focus??[]
  const selected=byFocus.find(group=>group.name===el('focus').value)
  const detail=selected??review
  el('focus-wrap').hidden=!byFocus.length
  show('burden',pct(detail.percentWords,1))
  const missed=selected?selected.passages-selected.judged:review.unlocated
  headers('review',[
    ['Passages judged',num(detail.judged)],['With an error',pct(detail.precision,1)],
    ['All errors flagged',pct(detail.errorCoverage,1)],['Marked audio',num((selected?selected.seconds:review.flaggedSeconds)/60,1)+' min'],
    ['Clips retried',pct(after.audit.rate,1)],
    ['Revisions helped / hurt',num(after.audit.helped)+' / '+num(after.audit.hurt)]
  ])
  show('limits',num(missed)+' unlocated passages. '+num(review.omittedTooLong)+' clips exceeded the review scoring limit. Review flags do not measure confidence.'+
    (selected?' Filters overlap. Retries and revisions refer to all clips.':''))
  const critical=arms[0].critical.map((v,i)=>{
    const total=t=>num(t.sub+t.del+t.ins)
    return [v.kind[0].toUpperCase()+v.kind.slice(1),num(v.total),total(v),total(after.critical[i])]
  })
  headers('critical',critical)
  show('identification',mode==='auto'?named(chosen)+' had '+num(arms[0].selection.wrongInitial)+' wrong initial guesses in 0.2.0 and '+num(after.selection.wrongInitial)+' in 0.3.0. The later decoder recovered '+num(after.selection.recovered)+' guesses and lost '+num(after.selection.lost)+'. The opening transcript may still contain errors.':'The recognition language was specified for this comparison.')
  for(const b of el('rows').children)b.setAttribute('aria-pressed',String(b.value===chosen))
}
function render(){
  const view=selection()
  const scoresAll=scores(view.total)
  const mean=el('mean').value
  const delta=scoresAll[mean]
  const primary=report.decision.primary&&view.mode==='auto'&&view.label==='balanced'&&
    el('layer').value==='final'&&el('score').value==='normalized.words'&&mean==='macro'
  show('primary',primary?'Primary comparison':'Supplementary comparison')
  show('baseline',pct(scoresAll.before[mean]))
  show('next',pct(scoresAll.after[mean]))
  show('headline',delta?pts(delta.points)+' percentage points · '+variant[view.mode]+' · '+quality[view.label]:'No matched reference')
  show('interval',ci(delta?.ci95))
  show('reduction',pct(delta?.relativeReduction,2))
  show('n',num(view.total.final.n))
  show('words',num(view.total.final.normalized.words.before.n))
  const bounds=view.locales.flatMap(row=>{
    const d=scores(row)[mean]
    return d?[d.points,...(d.ci95||[])]:[]
  })
  const extent=Math.max(.5,Math.ceil(Math.max(0,...bounds.map(Math.abs))*2)/2)
  show('scale','Axis from −'+num(extent,1)+' to +'+num(extent,1)+' points. Centre line at zero.')
  el('rows').replaceChildren(...view.locales.map(row=>{
    const values=scores(row), diff=values[mean]
    const b=node('button','','plot-row')
    b.type='button'
    b.value=row.locale
    b.setAttribute('aria-controls','inspection')
    b.setAttribute('aria-description','The first rate is for 0.2.0, the second is for 0.3.0. The change is in percentage points. The 95% interval is '+ci(diff?.ci95)+'.')
    const label=node('span',named(row.locale),'language')
    label.append(node('small',row.locale))
    const plot=interval(diff,extent)
    plot.setAttribute('class',tone(diff?.points))
    b.append(label,node('span',pct(values.before[mean])),node('span',pct(values.after[mean])),plot,
      node('strong',pts(diff?.points),tone(diff?.points)))
    b.onclick=()=>{chosen=row.locale;detail()}
    return b
  }))
  detail()
}
function changeQuality(){
  opts('quality',report.comparisons.filter(c=>c.mode===el('mode').value).map(c=>c.label),quality,el('quality').value||'balanced')
}
opts('mode',report.comparisons.map(c=>c.mode),variant,'auto')
changeQuality()
el('focus').onchange=detail
el('controls').onsubmit=e=>e.preventDefault()
el('controls').onchange=e=>{if(e.target.id==='mode')changeQuality();render()}
show('method',report.source.id+' · '+report.split+' · '+report.languages.length+' languages')
const gate=report.decision
show('goals',gate.primary?
  'The predeclared target was a '+gate.target+'% relative reduction in mean normalized word error with automatic live Balanced recognition. The result '+(gate.targetMet?'met':'missed')+' that target. '+(gate.regressions.length?gate.regressions.map(named).join(', ')+' exceeded the '+gate.regressionTolerance+' point regression tolerance.':'No language regressed by more than '+gate.regressionTolerance+' points.')+' '+(gate.coverageGaps.length?'Coverage was insufficient for '+gate.coverageGaps.map(named).join(', ')+'.':'All six languages met the sample size requirement.'):
  'This is a supplementary study. The release target applies only to the six-language primary comparison.')
show('design',report.protocol.main)
el('methods').replaceChildren(...report.methods.map(s=>node('li',s)))
show('origin',[report.runs[0].cpu.model,report.runs[0].cpu.backend,
  ...report.runs.map(r=>r.version+' '+(r.pin||'unpacked')+'\nSource SHA-256 '+r.source),
  'Report SHA-256 '+reportDigest].join('\n'))
render()
