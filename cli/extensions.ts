// Optional speech packs are data packages installed by npm in a managed prefix.
// We never import their JS, run installers or follow package-supplied paths.
import { join } from 'node:path'
import { readFile, lstat } from 'node:fs/promises'
import { z } from 'zod'
import {
  type Extension,
  type Locale,
  register,
  files,
  extensions,
  inflate,
  verify,
} from '../shared/languages.ts'
import { Recognizer, single } from '../shared/asr.ts'
import { packageBytes } from '../shared/packages.ts'
import { atomic, withLock } from './home.ts'

const packageName = z.string().regex(/^voxworks-model-[a-z][a-z0-9-]{0,62}$/)
const version = z.string().regex(/^\d+\.\d+\.\d+$/)
const locale = z
  .string()
  .regex(/^[a-z]{2,3}-[A-Z]{2}$/)
  .transform((v) => v as Locale)
const entry = z.object({
  name: packageName,
  version,
  voxworksSpeech: z.strictObject({
    abi: z.literal(10),
    pack: z.string().regex(/^[a-z]{2,8}(-[a-z]{2,8}){0,14}$/),
    sha256: z.string().regex(/^[0-9a-f]{64}$/),
    size: z
      .number()
      .int()
      .positive()
      .max(100 * 1024 * 1024),
    languages: z
      .array(
        z.strictObject({
          locale,
          name: z.string().trim().min(1).max(64),
          code: z.string().regex(/^[\p{L}0-9-]{1,48}$/u),
        }),
      )
      .min(1)
      .max(32)
      .refine((items) => new Set(items.map((item) => item.locale)).size === items.length),
  }),
})
const registry = z.strictObject({ version: z.literal(1), packages: z.array(entry).max(64) })
const index = (dir: string) => join(dir, 'models', 'registered.json')
async function readSmall(file: string) {
  const info = await lstat(file)
  if (!info.isFile() || info.size > 1024 * 1024) throw new Error('Invalid pack metadata')
  return JSON.parse(await readFile(file, 'utf8'))
}
async function fromPrefix(dir: string, name: string) {
  let path = join(dir, 'models')
  for (const part of ['node_modules', packageName.parse(name)]) {
    path = join(path, part)
    if (!(await lstat(path)).isDirectory()) throw new Error('Expected npm directory in managed prefix')
  }
  const raw = await readSmall(join(path, 'package.json'))
  if (
    raw.name !== name ||
    Object.keys(raw.scripts ?? {}).length ||
    ['dependencies', 'optionalDependencies', 'peerDependencies', 'bundledDependencies', 'bin'].some(
      (k) => raw[k] && Object.keys(raw[k]).length,
    )
  )
    throw new Error('Expected a data-only speech pack')
  return { meta: entry.parse(raw), path }
}
export async function extraBytes(dir: string, item: Extension) {
  const { meta, path } = await fromPrefix(dir, item.name)
  if (JSON.stringify(meta) !== JSON.stringify(item)) throw new Error('integrity')
  const m = meta.voxworksSpeech
  const filename = join(path, m.pack + '.tzf.gz')
  const info = await lstat(filename)
  if (!info.isFile() || info.size !== m.size) throw new Error('integrity')
  const bytes = await readFile(filename)
  await verify(
    { package: item.name, version: item.version, file: '', path: '', size: m.size, sha256: m.sha256 },
    Uint8Array.from(bytes).buffer,
  )
  return bytes
}
export async function loadExtensions(dir: string) {
  let raw
  try {
    raw = await readSmall(index(dir))
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return
    throw e
  }
  for (const item of registry.parse(raw).packages) register(item)
}
export async function registerInstalled(dir: string, spec: string) {
  const [name, v, ...rest] = spec.split('@')
  if (rest.length || !packageName.safeParse(name).success || !version.safeParse(v).success)
    throw new Error('Specify voxworks-model-NAME@MAJOR.MINOR.PATCH')
  const { meta } = await fromPrefix(dir, name)
  if (meta.version !== v) throw new Error('Expected ' + spec)
  const bytes = await extraBytes(dir, meta)
  const read = async (name: keyof typeof files) => Uint8Array.from(await packageBytes(files[name])).buffer
  const engine = new Recognizer(single(await read('tinyasr.wasm')))
  try {
    const codes = engine.load(
      await inflate(Uint8Array.from(bytes).buffer),
      await inflate(await read('silero_vad.onnx.gz')),
      await inflate(await read('tinypar.tpar.gz')),
    )
    for (const lang of meta.voxworksSpeech.languages)
      if (!codes.includes(lang.code)) throw new Error('Missing language ' + lang.code)
  } finally {
    engine.dispose()
  }
  await withLock(dir, async () => {
    await loadExtensions(dir)
    const old = extensions.find((p) => p.name === name)
    if (old) {
      if (
        old.voxworksSpeech.pack !== meta.voxworksSpeech.pack ||
        old.voxworksSpeech.languages.some(
          (l) => !meta.voxworksSpeech.languages.some((n) => n.locale === l.locale && l.code === n.code),
        )
      )
        throw new Error('Upgrade must preserve registered languages')
      if (
        meta.voxworksSpeech.languages.some(
          (l) => !old.voxworksSpeech.languages.some((n) => n.locale === l.locale),
        )
      )
        throw new Error('Use a new data package for new languages')
    } else register(meta)
    const packages = extensions.map((item) => (item.name === name ? meta : item))
    await atomic(index(dir), JSON.stringify(registry.parse({ version: 1, packages }), null, 2) + '\n')
  })
  return meta.voxworksSpeech.languages.map((l) => l.locale)
}
