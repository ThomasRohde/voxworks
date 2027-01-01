import type {Studio,Rule,Doc} from './schema.ts'

// Older clients treat unknown fields in version 1 as damage and may restore
// an older backup. Mark records they cannot interpret before they try to
// repair them. Keep untouched v1 homes and the IndexedDB stores in place.
export function storageVersion(s:Partial<Studio>):1|2 {
  if(s.profiles?.some(p=>p.languagePair!==undefined||p.autoFallback!==undefined)||
      s.settings?.quality!==undefined||
      s.rules?.some(r=>r.near!==undefined)||
      s.history?.some(h=>h.before?.near!==undefined||h.after?.near!==undefined)||
      s.documents?.some(doc=>doc.sections.some(p=>p.evidence!==undefined||p.languageRuns!==undefined||p.clockGapMs!==undefined)))return 2
  return 1
}

// Only for an explicit portable export. Never pass the result to the
// current home or local database. 0.2 has no way to enforce a cue. Dropping
// just the condition would silently broaden the correction. Omit the rule
// and its undo chain, including earlier revisions in which it was global.
export function copyFor02(studio:Studio):Studio {
  const hidden=new Set<string>()
  const inspect=(r?:Rule|null)=>{if(r?.near)hidden.add(r.id)}
  for(const r of studio.rules)inspect(r)
  for(const h of studio.history){inspect(h.before);inspect(h.after)}
  const keep=(r?:Rule|null)=>!r||!hidden.has(r.id)
  const settings={...studio.settings}
  delete settings.quality
  const documents:Doc[]=studio.documents.map(d=>({...d,sections:d.sections.map(s=>{
    const legacy={...s}
    delete legacy.clockGapMs
    delete legacy.evidence
    delete legacy.languageRuns
    return legacy
  })}))
  return {
    ...studio,settings,documents,
    profiles: studio.profiles.map(p => {
      const legacy = { ...p }
      delete legacy.languagePair
      delete legacy.autoFallback
      return legacy
    }),
    rules:studio.rules.filter(keep),
    history:studio.history.filter(h=>keep(h.before)&&keep(h.after))
  }
}
