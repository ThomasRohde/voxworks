// Link previews are specific to the public Pages deployment. Keep them out
// of the npm app, which uses only local resources and has no canonical URL.
import assert from 'node:assert/strict'
import { copyFile, readFile, writeFile } from 'node:fs/promises'

const revision = process.env.GITHUB_SHA
assert.match(revision ?? '', /^[a-f0-9]{40}$/)
const url = new URL(process.env.SITE_URL.replace(/\/?$/, '/'))
assert.equal(url.protocol, 'https:')
assert(!url.search && !url.hash && !url.username && !url.password)
const description = 'Transcribe meetings in six languages in your browser. Try a Danish and English sample without a microphone. Speech stays on your device.'
const meta = `  <meta name="voxworks-revision" content="${revision}" />
  <meta name="description" content="${description}" />
  <meta property="og:type" content="website" />
  <meta property="og:title" content="Voxworks Studio" />
  <meta property="og:description" content="${description}" />
  <meta property="og:url" content="${url.href}" />
  <meta property="og:image" content="${new URL('studio.png', url).href}" />
  <meta property="og:image:alt" content="Voxworks Studio with live transcription controls" />
  <meta name="twitter:card" content="summary_large_image" />`
const html = await readFile('dist/index.html', 'utf8')
assert(html.includes('</head>') && !html.includes('voxworks-revision'))
await copyFile('docs/screenshots/studio.png', 'dist/studio.png')
await writeFile('dist/index.html', html.replace('</head>', meta + '\n</head>'))
