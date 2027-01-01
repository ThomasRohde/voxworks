import assert from 'node:assert/strict'
import { mkdir, readdir, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { browser, scratch } from './harness.ts'

const study=process.argv.includes('--study')
const directory=study?'docs/study':'docs/diagrams'
const tmp = await scratch()
try {
  const sources = (await readdir(directory)).filter((p) => p.endsWith('.dd')).sort()
  assert(sources.length > 0)
  await mkdir('artifacts', { recursive: true })
  const { page, context, requests, errors } = await browser(join(tmp.dir, 'diagrams'))
  try {
    await context.setOffline(true)
    const rendered = []
    for (const source of sources) {
      const id = source.slice(0, -3)
      await page.goto(pathToFileURL(resolve(directory, id + '.svg')).href)
      await page.evaluate(() => document.fonts.ready)
      const doc = await page.evaluate(() => {
        const svg = document.querySelector('svg')!
        return {
          title: svg.querySelector('title')?.textContent,
          width: svg.width.baseVal.value,
          height: svg.height.baseVal.value,
          fonts: Array.from(document.fonts)
            .filter((f) => f.status === 'loaded')
            .map((f) => f.family),
          labels: svg.querySelectorAll('text').length,
        }
      })
      assert(doc.title && doc.width && doc.height && doc.labels && doc.fonts.length, JSON.stringify(doc))
      await page
        .locator('svg')
        .first()
        .screenshot({ path: 'artifacts/' + id + '.png', animations: 'disabled' })
      console.log(source, doc.title, doc.width, doc.height, doc.fonts)
      rendered.push({ source, ...doc })
    }
    const external = requests.filter((u) => /^https?:/.test(u))
    assert.deepEqual(external, [])
    assert.deepEqual(errors, [])
    await writeFile(study?'artifacts/study-diagrams.json':'artifacts/diagrams.json', JSON.stringify({ rendered, external }, null, 2) + '\n')
  } finally {
    await context.close()
  }
} finally {
  await tmp.cleanup()
}
