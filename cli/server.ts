import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { randomBytes, createHash } from 'node:crypto'
import { readFile, lstat, rm } from 'node:fs/promises'
import { join, extname } from 'node:path'
import { z } from 'zod'
import { packageBytes } from '../shared/packages.ts'
import { files, packs, type Pack, extensions } from '../shared/languages.ts'
import { stateSchema } from '../shared/schema.ts'
import { readHome, saveHome, atomic, Conflict } from './home.ts'
import { install, localPack, remove, listModels } from './models.ts'
import { showHome } from './platform.ts'

const mime: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css',
  '.json': 'application/json',
  '.webmanifest': 'application/manifest+json',
  '.wasm': 'application/wasm',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
  '.bin': 'application/octet-stream',
}
export type External = (route: string, input: unknown, signal: AbortSignal) => Promise<unknown>
export type HostOptions = { dir: string; dist: string; offline: boolean; port: number; external?: External }
export const fingerprint = (dir: string) => createHash('sha256').update(dir).digest('hex').slice(0, 20)
async function body(req: IncomingMessage, max: number) {
  let size = 0
  const chunks: Buffer[] = []
  for await (const b of req) {
    size += b.length
    if (size > max) throw new RangeError('Body too large')
    chunks.push(b)
  }
  return Buffer.concat(chunks)
}
const json = (res: ServerResponse, status: number, value: unknown) => {
  res.writeHead(status, { 'Content-Type': 'application/json' })
  res.end(JSON.stringify(value))
}
export function createHost({ dir, dist, offline, port, external }: HostOptions) {
  const address = '127.0.0.1:' + port
  const origin = 'http://' + address
  const secret = randomBytes(32).toString('hex')
  const counters = { downloads: 0, copilot: 0 }
  async function handle(req: IncomingMessage, res: ServerResponse) {
    res.setHeader('Cross-Origin-Opener-Policy', 'same-origin')
    res.setHeader('Cross-Origin-Embedder-Policy', 'require-corp')
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin')
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader('X-Frame-Options', 'DENY')
    res.setHeader('Referrer-Policy', 'no-referrer')
    res.setHeader('Cache-Control', 'no-store')
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'self'; frame-ancestors 'none'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; media-src 'self' blob:; img-src 'self' data:; object-src 'none'; base-uri 'none'; form-action 'none'",
    )
    const { headers, method } = req
    const deny = () => json(res, 403, { error: 'denied' })
    const missing = () => json(res, 404, { error: 'missing' })
    if (headers.host !== address || (headers.origin && headers.origin !== origin)) return deny()
    const path = (req.url ?? '').split('?')[0]
    if (!path.startsWith('/') || path.includes('..') || /[^a-zA-Z0-9._/-]/.test(path) || path.includes('//'))
      return deny()
    if (!path.startsWith('/api/')) {
      if (!['GET', 'HEAD'].includes(method ?? '')) return deny()
      const file = path === '/' ? '/index.html' : path
      if (!/^\/(?:[\w.-]+|(?:assets|engine|notices|icons)\/[\w.-]+)$/.test(file)) return missing()
      const type = mime[extname(file)]
      if (!type) return missing()
      const asset = Object.values(files).find((a) => '/' + a.file === file)
      let data = asset ? await packageBytes(asset) : await readFile(join(dist, file))
      if (file === '/index.html')
        data = Buffer.from(data.toString().replace('content="static"', 'content="loopback"'))
      res.writeHead(200, { 'Content-Type': type, 'Content-Length': data.length })
      return res.end(method === 'HEAD' ? undefined : data)
    }
    if (
      headers['x-voxworks'] !== '1' ||
      (headers['sec-fetch-site'] && headers['sec-fetch-site'] !== 'same-origin')
    )
      return deny()
    if (path === '/api/instance' && method === 'GET')
      return json(res, 200, { name: 'voxworks', home: fingerprint(dir), offline })
    if (path === '/api/session' && method === 'GET')
      return json(res, 200, { secret, home: fingerprint(dir), offline, counters, extensions })
    if (headers['x-voxworks-token'] !== secret || (method !== 'GET' && headers.origin !== origin))
      return deny()
    const ctrl = new AbortController()
    res.once('close', () => {
      if (!res.writableEnded) ctrl.abort()
    })
    const get = method === 'GET',
      post = method === 'POST'
    const parse = async (max = 32 * 1024 * 1024) => {
      if (headers['content-type'] !== 'application/json') throw new Error('badType')
      return JSON.parse((await body(req, max)).toString())
    }
    if (path === '/api/state') {
      if (get) return json(res, 200, await readHome(dir))
      if (post) {
        const { revision, state } = z
          .strictObject({ revision: z.string(), state: stateSchema })
          .parse(await parse())
        return json(res, 200, { revision: await saveHome(dir, revision, state) })
      }
    }
    if (path === '/api/open' && post) {
      await showHome(dir)
      return json(res, 200, { ok: true })
    }
    if (path === '/api/models' && get) return json(res, 200, await listModels(dir))
    const model = path.match(/^\/api\/models\/([a-z-]+)$/)?.[1] as Pack
    if (model && packs.includes(model)) {
      if (get) {
        const data = await localPack(dir, model)
        res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': data.length })
        return res.end(data)
      }
      if (method === 'DELETE') {
        await remove(dir, model)
        return json(res, 200, { ok: true })
      }
      if (post) {
        await install(dir, model)
        return json(res, 200, { ok: true })
      }
    }
    const id = path.match(/^\/api\/recordings\/([a-f0-9-]+)$/)?.[1]
    if (id && z.uuid().safeParse(id).success) {
      const file = join(dir, 'recordings', id + '.wav')
      if (get) {
        if (!(await lstat(file)).isFile()) return deny()
        res.setHeader('Content-Type', 'audio/wav')
        return res.end(await readFile(file))
      }
      if (method === 'DELETE') {
        await rm(file, { force: true })
        return json(res, 200, { ok: true })
      }
      if (method === 'PUT') {
        const { settings } = (await readHome(dir)).state
        if (!settings.saveAudio || !settings.saveDocuments || headers['content-type'] !== 'audio/wav')
          return deny()
        const bytes = await body(req, 256 * 1024 * 1024)
        if (bytes.subarray(0, 4).toString() !== 'RIFF' || bytes.subarray(8, 12).toString() !== 'WAVE')
          return deny()
        await atomic(file, bytes)
        return json(res, 200, { ok: true })
      }
    }
    if (post && external && ['/api/copilot/status', '/api/copilot/propose'].includes(path)) {
      if (offline || (await readHome(dir)).state.settings.offline) return deny()
      counters.copilot++
      return json(res, 200, await external(path, await parse(256 * 1024), ctrl.signal))
    }
    return missing()
  }
  return createServer((req, res) => {
    handle(req, res).catch((e) => {
      if (res.headersSent) {
        res.end()
        return
      }
      const status =
        e instanceof Conflict
          ? 409
          : e instanceof RangeError
            ? 413
            : e instanceof z.ZodError || e instanceof SyntaxError
              ? 400
              : e.code === 'ENOENT'
                ? 404
                : ['copilotDenied', 'accountMismatch', 'modelMismatch'].includes(e.message)
                  ? 409
                  : e.message === 'copilotUnavailable'
                    ? 503
                    : e.message === 'copilotFailed'
                      ? 502
                      : 500
      json(res, status, {
        error: errorCode(e, status === 409 ? 'conflict' : status === 413 ? 'tooLarge' : 'storageError'),
      })
    })
  })
}
function errorCode(e: unknown, fallback: string) {
  if ((e as NodeJS.ErrnoException)?.code === 'ENOSPC') return 'quota'
  if (
    e instanceof Error &&
    [
      'integrity',
      'offlineMissing',
      'copilotUnavailable',
      'copilotDenied',
      'copilotFailed',
      'accountMismatch',
      'modelMismatch',
    ].includes(e.message)
  )
    return e.message
  return fallback
}
