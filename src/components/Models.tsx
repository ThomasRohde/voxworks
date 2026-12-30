import { useEffect, useRef, useState } from 'react'
import { CheckCircle2, Download, RefreshCw, Trash2 } from 'lucide-react'
import {
  packs,
  packLanguages,
  packAsset,
  revision,
  languages,
  type Pack,
  automaticPacks,
} from '../../shared/languages.ts'
import { activeProfile } from '../../shared/schema.ts'
import { download, loopback, removeModel } from '../platform/service.ts'
import { offline, refreshModels, useStudio } from '../store.ts'
import { Dialog, IconButton, size } from './ui.tsx'
import { useText } from '../i18n.ts'

export function Models() {
  const { models, data, busy, installedShell } = useStudio()
  const t = useText()
  const profile = activeProfile(data)
  const [progress, setProgress] = useState<{ id: Pack; n: number }>()
  const [failure, setFailure] = useState<{ id: Pack; error: string }>()
  const [quota, setQuota] = useState(0)
  const controller = useRef<AbortController | null>(null)
  useEffect(() => () => controller.current?.abort(), [])
  useEffect(() => {
    if (!loopback)
      navigator.storage
        ?.estimate?.()
        .then(({ quota, usage }) => setQuota((quota ?? 0) - (usage ?? 0)))
        .catch(() => {})
  }, [models])
  const missing = packs.filter((p) => models[p] !== 'ready')
  const bytes = (list: Pack[]) => list.reduce((sum, id) => sum + packAsset(id).size, 0)
  const choose = (p: Pack) =>
    profile.recognition === 'auto' ? automaticPacks.includes(p) : languages[profile.recognition].pack === p
  async function install(ids: Pack[]) {
    const ctrl = (controller.current = new AbortController())
    for (const id of ids) {
      if (ctrl.signal.aborted) break
      setProgress({ id, n: 0 })
      setFailure(undefined)
      try {
        await download(id, ctrl.signal, (n) => setProgress({ id, n }), offline())
        await refreshModels()
      } catch (e) {
        if (!ctrl.signal.aborted) {
          const key = e instanceof Error ? e.message : ''
          setFailure({
            id,
            error:
              e instanceof Error && e.name === 'QuotaExceededError'
                ? 'quota'
                : ['quota', 'integrity', 'offlineMissing'].includes(key)
                  ? key
                  : 'downloadError',
          })
        }
        break
      }
    }
    setProgress(undefined)
  }
  return (
    <Dialog title={t('models')}>
      <p>{t(loopback ? 'builtInInfo' : 'modelInfo')}</p>
      {!loopback && offline() && <p className="warning">{t('offlineMissing')}</p>}
      {[...packs]
        .sort((a, b) => Number(choose(b)) - Number(choose(a)))
        .map((id) => {
          const asset = packAsset(id)
          const ready = models[id] === 'ready'
          const selected = choose(id)
          return (
            <div key={id} className="pack">
              <div className="row">
                <div className="row-label">
                  <strong>
                    {packLanguages(id)
                      .map((code) => languages[code].name)
                      .join(', ')}
                  </strong>
                  <small>
                    {size(asset.size)} · {t(models[id] ?? (loopback ? 'disabled' : 'missing'))}
                    {selected ? ' · ' + t('needed') : ''}
                  </small>
                </div>
                {ready ? (
                  <>
                    <CheckCircle2 className="green" />
                    <IconButton
                      disabled={busy || !!progress}
                      label={t(loopback ? 'deactivate' : 'remove') + ' ' + id}
                      onClick={async () => {
                        if (confirm(t(loopback ? 'disablePack' : 'removeModel'))) {
                          try {
                            await removeModel(id)
                            await refreshModels()
                          } catch {
                            setFailure({ id, error: 'storageError' })
                          }
                        }
                      }}
                    >
                      <Trash2 />
                    </IconButton>
                  </>
                ) : progress?.id === id ? (
                  <button className="bordered" onClick={() => controller.current?.abort()}>
                    {t('cancel')}
                  </button>
                ) : (
                  <button
                    className={selected ? 'primary' : 'bordered'}
                    disabled={busy || !!progress || (!loopback && offline())}
                    onClick={() => void install([id])}
                  >
                    {failure?.id === id ? <RefreshCw /> : <Download />}
                    {t(failure?.id === id ? 'retry' : loopback ? 'activate' : 'download')}
                  </button>
                )}
              </div>
              {progress?.id === id && (
                <div className="inline">
                  <progress max={asset.size} value={progress.n} />
                  {Math.round((100 * progress.n) / asset.size)}%
                </div>
              )}
              {failure?.id === id && (
                <p role="alert" className="warning">
                  {t(failure.error)}
                </p>
              )}
              {loopback && models[id] === 'corrupt' && (
                <small>
                  {t('integrity')} <code>npx --offline voxworks doctor</code>
                </small>
              )}
              <details>
                <summary>
                  {id} · {t('version')} {asset.version} ·{' '}
                  {automaticPacks.includes(id) ? revision.slice(0, 8) : asset.package}
                </summary>
                <code>SHA-256 {asset.sha256}</code>
              </details>
            </div>
          )
        })}
      <div className="actions wrap">
        {!!missing.length && (
          <button
            className="bordered"
            disabled={busy || !!progress || (!loopback && offline())}
            onClick={() => void install(missing)}
          >
            <Download />
            {t(loopback ? 'enableAll' : 'downloadAll')} · {size(bytes(missing))}
          </button>
        )}
        <small>
          {t('stored')} · {size(bytes(packs.filter((id) => models[id] === 'ready')))}
        </small>
      </div>
      <small>
        {t('shell')} · {t(installedShell ? 'ready' : 'missing')} ·{' '}
        {loopback ? t('managedNpm') : t('modelStorage')}
      </small>
      {quota > 0 && (
        <small>
          {t('enough')} ≈ {size(quota)}
        </small>
      )}
    </Dialog>
  )
}
