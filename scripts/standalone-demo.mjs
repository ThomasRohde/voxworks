// The rehearsal is often copied by itself. Retain the instructions the
// presenter needs, including the Danish walkthrough, with local anchors.
import assert from 'node:assert/strict'
import {readFile, writeFile} from 'node:fs/promises'
import {join} from 'node:path'

export async function standaloneGuide(folder) {
  const page = async name => (await readFile('docs/'+name+'.md','utf8')).replaceAll('\r\n','\n')
  const [agenda,review,speakers,languages]=await Promise.all(['DEMO','REVIEWING','SPEAKERS','LANGUAGES'].map(page))
  function excerpt(source,first,after) {
    const start=source.indexOf(first)
    const end=source.indexOf(after,start)
    assert(start>=0&&end>start,'Missing rehearsal section '+first)
    return source.slice(start,end).trimEnd()
  }
  const main=agenda.slice(agenda.indexOf('## Rehearse offline in a separate workspace')).trimEnd()
    .replace('[Speaker guide](SPEAKERS.md) in the source docs','[The speaker guide](#choose-a-source)')
  const walkthrough=excerpt(review,'## Two minutes with colleagues','The [editable review diagram]')
    .replace('](SPEAKERS.md)','](#choose-a-source)')
  const capture=excerpt(speakers,'## Choose a source','## How it works')
  const pair=excerpt(languages,'## Language Pair','![Manual switches')
  const body=[
    agenda.split('\n')[0],
    'For this local build, run `node .\\demo.mjs` from the directory containing all ten archives. The public `npx voxworks` command uses your configured registry and can open a different version and workspace.',
    '[Language Pair](#language-pair) · [English walkthrough](#two-minutes-with-colleagues) · [Dansk](#to-minutter-på-dansk) · [Tab audio](#try-a-browser-tab) · [Review and undo](#review-and-undo)',
    main,pair,walkthrough,capture
  ].join('\n\n').replaceAll('](LANGUAGES.md#language-pair)','](#language-pair)')+'\n'
  const anchors=new Set([...body.matchAll(/^#{1,6} (.+)$/gm)].map(([,s])=>'#'+s.toLowerCase().replaceAll(' ','-')))
  for(const [,target] of body.matchAll(/\]\(([^)]+)\)/g)){
    assert(anchors.has(target)||/^https?:\/\//.test(target),'Broken offline rehearsal link '+target)
  }
  await writeFile(join(folder,'DEMO.md'),body)
}
