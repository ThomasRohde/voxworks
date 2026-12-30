import { useEffect, useRef, type ReactNode, type ButtonHTMLAttributes } from 'react'
import { X, ChevronDown, Check, FileText } from 'lucide-react'
import { languages, locales, type Choice } from '../../shared/languages.ts'
import { documentText, type Doc } from '../../shared/schema.ts'
import { useText, translate } from '../i18n.ts'
import { panel, useStudio, notify } from '../store.ts'

export function IconButton({
  label,
  children,
  className = '',
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & { label: string }) {
  return (
    <button type="button" className={'icon ' + className} title={label} aria-label={label} {...rest}>
      {children}
    </button>
  )
}
export function Dialog({
  title,
  children,
  close = () => panel(),
  wide = false,
}: {
  title: string
  children: ReactNode
  close?: () => void
  wide?: boolean
}) {
  const ref = useRef<HTMLDialogElement>(null)
  const t = useText()
  const { notice } = useStudio()
  useEffect(() => {
    const dialog = ref.current!
    dialog.showModal()
    const target = dialog.querySelector<HTMLElement>('[data-start]')
    target?.focus()
    return () => dialog.close()
  }, [])
  return (
    <dialog
      ref={ref}
      aria-label={title}
      className={wide ? 'wide' : ''}
      onCancel={(e) => {
        e.preventDefault()
        close()
      }}
      onClick={(e) => {
        if (e.target === ref.current) {
          const r = ref.current.getBoundingClientRect()
          if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) close()
        }
      }}
    >
      <header className="dialog-heading">
        <h2>{title}</h2>
        <IconButton label={t('close')} onClick={close}>
          <X />
        </IconButton>
      </header>
      {notice && (
        <div className="error-banner" role="status">
          {t(notice)}
          <button aria-label={t('dismiss')} onClick={() => notify('')}>
            ×
          </button>
        </div>
      )}
      <div className="dialog-body">{children}</div>
    </dialog>
  )
}
export function Picker<T extends string>({
  value,
  options,
  label,
  title,
  change,
  disabled = false,
  compact = false,
}: {
  value: T
  options: { value: T; name: string }[]
  label: string
  title?: string
  change: (v: T) => void
  disabled?: boolean
  compact?: boolean
}) {
  return (
    <span className={'picker' + (compact ? ' compact' : '')}>
      <select
        aria-label={label}
        title={title || label}
        disabled={disabled}
        value={value}
        onChange={(e) => change(e.target.value as T)}
      >
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.name}
          </option>
        ))}
      </select>
      <ChevronDown size={14} />
    </span>
  )
}
export function Language<T extends Choice>({
  value,
  label,
  change,
  auto,
  compact,
  disabled,
}: {
  value: T
  label: string
  change: (v: T) => void
  auto?: boolean
  compact?: boolean
  disabled?: boolean
}) {
  const t = useText()
  return (
    <Picker
      label={label}
      value={value}
      change={change}
      compact={compact}
      disabled={disabled}
      options={[
        ...(auto ? [{ value: 'auto' as T, name: t('auto') }] : []),
        ...locales.map((l) => ({ value: l as T, name: languages[l].name })),
      ]}
    />
  )
}
export function Row({ label, note, children }: { label: string; note?: string; children: ReactNode }) {
  return (
    <div className="row">
      <div className="row-label">
        <strong>{label}</strong>
        {note && <small>{note}</small>}
      </div>
      {children}
    </div>
  )
}
export function Toggle({
  label,
  checked,
  change,
  disabled = false,
}: {
  label: string
  checked: boolean
  change: (v: boolean) => void
  disabled?: boolean
}) {
  return (
    <button
      type="button"
      role="switch"
      className="switch"
      disabled={disabled}
      aria-checked={checked}
      aria-label={label}
      onClick={() => change(!checked)}
    >
      <span />
    </button>
  )
}
export function titleFor(doc: Doc) {
  return doc.title || documentText(doc).trim().split('\n')[0]?.slice(0, 68) || translate('untitled')
}
export function DocRow({ doc, active, onClick }: { doc: Doc; active?: boolean; onClick: () => void }) {
  return (
    <button className="doc-row" onClick={onClick} title={titleFor(doc)}>
      <FileText />
      <span>{titleFor(doc)}</span>
      {active && <Check size={14} />}
    </button>
  )
}
export function downloadFile(name: string, data: string | Blob, type = 'text/plain;charset=utf-8') {
  const link = document.createElement('a')
  link.href = URL.createObjectURL(data instanceof Blob ? data : new Blob([data], { type }))
  link.download = name.replace(/[\\/:*?"<>|]/g, '-')
  link.click()
  setTimeout(() => URL.revokeObjectURL(link.href), 30000)
}
export function size(bytes: number) {
  return (bytes / 1e6).toFixed(1) + ' MB'
}
