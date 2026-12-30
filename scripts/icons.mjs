import { Resvg } from '@resvg/resvg-js'
import { readFile, writeFile } from 'node:fs/promises'
const mark = await readFile('public/icons/mark.svg', 'utf8')
for (const [size, name] of [
  [192, 'icon-192'],
  [512, 'icon-512'],
  [512, 'maskable'],
  [180, 'touch'],
]) {
  const s = name === 'maskable' ? 28 : 32
  const icon = mark.replace(
    '<path',
    `<rect stroke="none" width="48" height="48" fill="#202322" rx="${name.includes('icon') ? 10 : 0}"/><path transform="translate(${(48 - s) / 2} ${(48 - s) / 2}) scale(${s / 48})"`,
  )
  await writeFile(
    'public/icons/' + name + '.png',
    new Resvg(icon, { fitTo: { mode: 'width', value: size } }).render().asPng(),
  )
}
