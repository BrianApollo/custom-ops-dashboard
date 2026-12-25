import { Check, ChevronDown, CircleAlert, Clock, Copy, GitMerge, Globe, KeyRound, LifeBuoy, Lock, Mail, Network, Pencil, RefreshCw, Tag, Trash2, type LucideIcon } from 'lucide-react'
import { Popover } from 'radix-ui'
import { useEffect, useState, type ReactNode } from 'react'
import { Link } from 'react-router'
import { useAuth } from '../../auth'
import { api, ApiError, text, type ApiRecord } from '../../lib/api'
import type { ProviderId, ProviderInfo } from '../emails/model'
import { button, Select, StatusBadge, Tip } from '../ui'
import { EmailStatus, type MailboxIndex } from './EmailStatus'
import { MergeDialog, type MergeOption } from './MergeDialog'
import {
  displayName,
  F,
  FB_EMAIL_SOURCES,
  fbEmailSource,
  formatDate,
  hasName,
  isDead,
  isLive,
  isLocked,
  parseOriginal,
  resolveFbEmail,
  rotation,
  stateOf,
  STATUSES,
  uidOf,
  type FbEmailSource,
  type Received,
  type ReceivedKey,
} from './model'
import { VerifyDialog } from './VerifyDialog'

// Unsaved edits of the Current column, by field name. A key is present only
// while its value differs from what is stored.
export type Draft = Record<string, string>

interface Props {
  record: ApiRecord
  draft: Draft
  onDraft: (update: (draft: Draft) => Draft) => void
  // blank Received values being typed in; held by the page so they are still there after another profile was looked at
  receivedDraft: Received
  onReceivedDraft: (update: (draft: Received) => Received) => void
  // a save of Received values for this profile is on its way (held by the page: it outlives leaving and reopening the profile)
  receivedSaving: boolean
  onReceivedSaving: (saving: boolean) => void
  // the record as stored after a write
  onSaved: (record: ApiRecord) => void
  // the profile was deleted on the server
  onDeleted: (id: string) => void
  linkNames: Record<'Linked BM' | 'Linked Pages', Map<string, string>>
  // the Emails page's mailboxes, and the way to sign one in
  mailboxes: MailboxIndex | undefined
  providers: ProviderInfo[]
  onConnect: (address: string, provider: ProviderId) => void
  connecting: boolean
  // supplier names already in use, offered when tagging a profile
  suppliers: string[]
  // the other profiles, for merging two records of the same person (likely matches first)
  others: MergeOption[]
  // profiles with unsaved edits (a merge waits for those to be saved or dropped)
  unsaved: Set<string>
  // `kept` now holds everything, `removed` is gone
  onMerged: (kept: string, removed: string) => void
  // read this profile again from the server
  onRefresh: () => void
}

// One colour per group of credentials, so the page reads as four blocks
const TONES = {
  blue: { card: 'border-blue-200 bg-blue-50/50', icon: 'bg-blue-100 text-blue-800' },
  amber: { card: 'border-amber-200 bg-amber-50/50', icon: 'bg-amber-100 text-amber-800' },
  green: { card: 'border-emerald-200 bg-emerald-50/70', icon: 'bg-emerald-100 text-emerald-800' },
  slate: { card: 'border-slate-200 bg-slate-50', icon: 'bg-slate-200 text-slate-700' },
}

// passwords, keys and proxies: the code font, at the size of the text around them
const MONO = 'font-mono text-sm tracking-tight'

// label | Received | Current | tick or clock | Connect. One template for the heading and every row, so they line up.
const COLUMNS = 'grid grid-cols-[150px_minmax(0,1fr)_minmax(0,1fr)_16px_88px] items-center gap-x-3'

// A value as plain text. It copies with a click; nothing is masked. Nothing set shows as nothing.
function CopyValue({ value, display, mono, tag, className = '' }: { value: string; display?: string; mono?: boolean; tag?: string; className?: string }) {
  const [copied, setCopied] = useState(false)
  useEffect(() => {
    if (!copied) return
    const timer = setTimeout(() => setCopied(false), 1200)
    return () => clearTimeout(timer)
  }, [copied])
  if (!value) return <span className="min-h-7 flex-1" />
  return (
    <Tip label={copied ? 'Copied' : 'Click to copy'}>
      <button
        type="button"
        onClick={() => navigator.clipboard.writeText(value).then(() => setCopied(true))}
        className={`group relative flex min-h-7 min-w-0 flex-1 items-center gap-2 rounded-md px-2.5 py-1 text-left text-sm [overflow-wrap:anywhere] hover:bg-white hover:ring-1 hover:ring-neutral-300 focus-visible:outline-2 focus-visible:outline-blue-700 ${mono ? MONO : ''} ${className}`}
      >
        <span className="line-clamp-2">{display ?? value}</span>
        {tag && <span className="shrink-0 rounded bg-blue-50 px-1.5 py-0.5 font-sans text-[11px] font-medium break-normal text-blue-800 ring-1 ring-inset ring-blue-600/20">{tag}</span>}
        <span className="absolute top-1/2 right-1 flex size-5 -translate-y-1/2 items-center justify-center rounded bg-white text-neutral-500 opacity-0 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100">
          {copied ? <Check className="size-3.5 text-emerald-700" /> : <Copy className="size-3.5" />}
        </span>
      </button>
    </Tip>
  )
}

// icon-only state of a Current value against the Received one; the words are on hover
function Marker({ current, received }: { current: string; received: string | undefined }) {
  if (!received) return <span className="size-4 shrink-0" />
  if (!current) {
    return (
      <Tip label="Empty. Needed for Fully rotated">
        <CircleAlert className="size-4 shrink-0 text-amber-600" aria-label="Empty" />
      </Tip>
    )
  }
  return current === received ? (
    <Tip label="Still the delivered value">
      <Clock className="size-4 shrink-0 text-amber-600" aria-label="Still the delivered value" />
    </Tip>
  ) : (
    <Tip label="Changed from the delivered value">
      <Check className="size-4 shrink-0 text-emerald-700" aria-label="Changed" />
    </Tip>
  )
}

// cookies are long; the box shows the c_user cookie and the length, a click copies everything
const cookieSummary = (cookies: string) => {
  if (!cookies) return ''
  const user = /c_user=\d+/.exec(cookies)?.[0]
  return `${user ?? cookies.slice(0, 24)} · ${cookies.length.toLocaleString()} chars`
}

const inputClass =
  'block min-h-9 w-full rounded-md border border-neutral-300 bg-white px-2.5 py-1.5 text-sm outline-none placeholder:text-neutral-400 focus:border-blue-700 focus:ring-1 focus:ring-blue-700'

export function ProfilePane({ record, draft, onDraft, receivedDraft, onReceivedDraft: setReceivedDraft, receivedSaving, onReceivedSaving, onSaved, onDeleted, linkNames, mailboxes, providers, onConnect, connecting, suppliers, others, unsaved, onMerged, onRefresh }: Props) {
  const [merging, setMerging] = useState(false)
  const [syncing, setSyncing] = useState(false)
  const { expire } = useAuth()
  const [busy, setBusy] = useState(false)
  // the Current column is read-only until Edit is pressed, so nothing is changed by accident
  const [editing, setEditing] = useState(Object.keys(draft).length > 0 || Object.values(receivedDraft).some((value) => value?.trim()))
  const [error, setError] = useState<string>()
  const [editingName, setEditingName] = useState(false)
  const [name, setName] = useState('')
  const [verifying, setVerifying] = useState(false)
  // blank Received values, typed in once; a value that was delivered never changes
  const [confirmingDelete, setConfirmingDelete] = useState(false)
  // a supplier name being typed in the tag's menu
  const [newSupplier, setNewSupplier] = useState('')

  const received = parseOriginal(record.fields[F.original])
  const locked = isLocked(record)
  const stored = (field: string) => text(record, field)
  const current = (field: string) => (field in draft ? draft[field] : stored(field))
  const dirty = Object.keys(draft).length > 0
  const state = stateOf(record)
  const { done, total } = rotation(record)

  function set(field: string, value: string) {
    onDraft((draft) => {
      const next = { ...draft }
      if (value === stored(field)) delete next[field]
      else next[field] = value
      return next
    })
  }

  async function patch(fields: Record<string, unknown>) {
    setBusy(true)
    setError(undefined)
    try {
      onSaved(await api<ApiRecord>(`/data/profiles/${record.id}`, { method: 'PATCH', body: { fields } }))
      return true
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) expire()
      else setError((err as Error).message)
      return false
    } finally {
      setBusy(false)
    }
  }

  async function saveCurrent() {
    const fields: Record<string, unknown> = { ...draft }
    // the Facebook login address follows the chosen mailbox
    const source = (current(F.fbEmailSource) || 'received') as FbEmailSource
    const resolved = resolveFbEmail(source, received, current)
    if (resolved && resolved !== stored(F.fbEmail)) fields[F.fbEmail] = resolved
    if (!(F.fbEmailSource in fields) && stored(F.fbEmailSource) === '') fields[F.fbEmailSource] = source
    const sent = { ...draft }
    if (await patch(fields)) {
      onDraft((draft) => Object.fromEntries(Object.entries(draft).filter(([key, value]) => !(key in sent && sent[key] === value))))
      // Received values typed in but not saved yet keep the page open
      if (!receivedDirty) setEditing(false)
    }
  }

  // only keys that are blank today are sent; the server keeps every delivered value as it is
  async function saveReceived() {
    const added = Object.fromEntries(Object.entries(receivedDraft).filter(([key, v]) => v && v.trim() && !received[key as ReceivedKey]).map(([key, v]) => [key, v!.trim()]))
    if (Object.keys(added).length === 0 || receivedSaving) return
    onReceivedSaving(true)
    const saved = await patch({ [F.original]: JSON.stringify({ ...received, ...added }, null, 2) }).finally(() => onReceivedSaving(false))
    if (saved) {
      // only what was sent and not typed over since (the pane may have been left and reopened while the save was on its way)
      setReceivedDraft((before) => Object.fromEntries(Object.entries(before).filter(([key, value]) => !(key in added && (added as Record<string, string>)[key] === value?.trim()))))
      if (!dirty) setEditing(false)
    }
  }
  const receivedDirty = Object.entries(receivedDraft).some(([key, v]) => v?.trim() && !received[key as ReceivedKey])

  async function deleteProfile() {
    setBusy(true)
    setError(undefined)
    try {
      await api(`/data/profiles/${record.id}`, { method: 'DELETE' })
      onDeleted(record.id)
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) expire()
      else setError((err as Error).message)
      setBusy(false)
      setConfirmingDelete(false)
    }
  }

  // The same sync Infrastructure runs: it reads this profile's Business Managers, ad accounts, pixels and pages
  // from Facebook again, and this page then shows what was stored.
  async function syncNow() {
    setSyncing(true)
    setError(undefined)
    try {
      await api(`/facebook/profiles/${record.id}/sync`, { method: 'POST' })
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) expire()
      else setError(`Could not sync from Facebook: ${(err as Error).message}`)
    } finally {
      setSyncing(false)
      // also after a failure: a login Facebook refused is marked on the profile
      onRefresh()
    }
  }

  async function saveName() {
    setEditingName(false)
    if (name.trim() !== stored(F.name)) await patch({ [F.name]: name.trim() })
  }

  const links = (field: 'Linked BM' | 'Linked Pages') => ((record.fields[field] as string[] | undefined) ?? []).map((id) => linkNames[field].get(id) || id)
  const tokenValid = record.fields[F.tokenValid] === true
  const hasToken = record.fields[F.hasToken] === true

  const verifyBlocked = dirty ? 'Save or discard the unsaved changes first.' : state === 'rotated' ? '' : state === 'unrecorded' ? 'Record the received data first.' : `${total - done} of ${total} credentials are still as delivered.`

  // ---- the Received | Current table ----
  const receivedCell = (key: ReceivedKey, mono = false, multiline = false) =>
    received[key] ? (
      <CopyValue value={received[key] ?? ''} display={key === 'cookies' ? cookieSummary(received.cookies ?? '') : undefined} mono={mono} className="text-neutral-600" />
    ) : !editing ? (
      // nothing was delivered: blank until Edit is pressed
      <span className="min-h-7 flex-1" />
    ) : multiline ? (
      <textarea rows={2} value={receivedDraft[key] ?? ''} placeholder="Not supplied · locks once saved" disabled={busy || receivedSaving} onChange={(e) => setReceivedDraft((before) => ({ ...before, [key]: e.target.value }))} className={`${inputClass} ${MONO}`} />
    ) : (
      <input value={receivedDraft[key] ?? ''} autoComplete="off" placeholder="Not supplied · locks once saved" disabled={busy || receivedSaving} onChange={(e) => setReceivedDraft((before) => ({ ...before, [key]: e.target.value }))} className={`${inputClass} ${mono ? MONO : ''}`} />
    )

  const currentCell = (field: string, mono = false, multiline = false) =>
      !editing ? (
        <CopyValue value={current(field)} mono={mono} className="font-medium" />
      ) : multiline ? (
        <textarea
          rows={2}
          value={current(field)}
          spellCheck={false}
          onChange={(e) => set(field, e.target.value)}
          className={`${inputClass} ${mono ? MONO : ''} ${field in draft ? 'border-amber-500 ring-1 ring-amber-500' : ''}`}
        />
      ) : (
        <input
          value={current(field)}
          spellCheck={false}
          autoComplete="off"
          data-1p-ignore
          data-lpignore="true"
          onChange={(e) => set(field, e.target.value)}
          className={`${inputClass} ${mono ? MONO : ''} ${field in draft ? 'border-amber-500 ring-1 ring-amber-500' : ''}`}
        />
      )
  // the tick or clock for a Current value that has a delivered one to compare with
  const marker = (field: string, receivedKey: ReceivedKey) => <Marker current={current(field)} received={received[receivedKey]} />

  // `mark` and `action` sit in their own narrow columns, so they line up down the page
  const row = (label: string, receivedNode: ReactNode, currentNode: ReactNode, mark: ReactNode = null, action: ReactNode = null) => (
    <div className={`${COLUMNS} px-4 ${editing ? 'py-1' : 'py-0.5'}`}>
      <span className="text-sm text-neutral-600">{label}</span>
      <div className="flex min-w-0 items-center">{receivedNode}</div>
      <div className="flex min-w-0 items-center">{currentNode}</div>
      <div className="flex items-center justify-center">{mark}</div>
      <div className="flex items-center">{action}</div>
    </div>
  )
  // each credential group is its own tinted card with a title, so the page reads as four blocks
  const group = (caption: string, tone: keyof typeof TONES, Icon: LucideIcon, rows: ReactNode) => (
    <div className={`mx-4 my-2.5 rounded-lg border pb-1.5 ${TONES[tone].card}`} role="group" aria-label={caption}>
      <p className="flex items-center gap-2 px-4 pt-2.5 pb-1">
        <span className={`flex size-6 shrink-0 items-center justify-center rounded-md ${TONES[tone].icon}`}>
          <Icon className="size-3.5" />
        </span>
        <span className="text-sm font-semibold">{caption}</span>
      </p>
      {rows}
    </div>
  )
  // a row the supplier never delivers anything for
  const ours = <span className="min-h-7 flex-1" />

  // who the profile came from: picked from the names in use, or typed in
  const supplier = stored(F.supplier)
  const supplierTag = (
    <Popover.Root onOpenChange={() => setNewSupplier('')}>
      <Popover.Trigger asChild>
        <button
          type="button"
          aria-label="Supplier"
          className={`inline-flex max-w-full items-center gap-1.5 rounded-md px-2 py-1 text-xs font-medium focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700 ${
            supplier ? 'bg-violet-50 text-violet-800 ring-1 ring-violet-600/20 ring-inset hover:bg-violet-100' : 'border border-dashed border-neutral-300 text-neutral-500 hover:border-neutral-400 hover:text-neutral-700'
          }`}
        >
          <Tag className="size-3.5 shrink-0" />
          <span className="truncate">{supplier || 'Add supplier'}</span>
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content align="start" sideOffset={6} className="z-50 w-60 rounded-md border border-neutral-200 bg-white p-1 text-sm shadow-lg">
          <p className="px-2 pt-1 pb-1.5 text-xs text-neutral-500">Who this profile came from</p>
          {suppliers.map((name) => (
            <Popover.Close key={name} asChild>
              <button type="button" disabled={busy} onClick={() => void patch({ [F.supplier]: name })} className="flex w-full items-center justify-between rounded px-2 py-1.5 text-left hover:bg-neutral-100">
                <span className="truncate">{name}</span>
                {supplier === name && <Check className="size-4 shrink-0 text-blue-700" />}
              </button>
            </Popover.Close>
          ))}
          <form
            className="mt-1 flex gap-1 border-t border-neutral-200 p-1 pt-2"
            onSubmit={(event) => {
              event.preventDefault()
              if (newSupplier.trim()) void patch({ [F.supplier]: newSupplier.trim() })
              setNewSupplier('')
            }}
          >
            <input value={newSupplier} maxLength={60} placeholder="New supplier name" aria-label="New supplier name" onChange={(e) => setNewSupplier(e.target.value)} className={`${inputClass} min-h-8 py-1`} />
            <button type="submit" disabled={!newSupplier.trim() || busy} className={`${button.secondary} h-8 px-2 text-xs`}>
              Set
            </button>
          </form>
          {supplier && (
            <Popover.Close asChild>
              <button type="button" disabled={busy} onClick={() => void patch({ [F.supplier]: '' })} className="w-full rounded px-2 py-1.5 text-left text-neutral-600 hover:bg-neutral-100">
                Clear supplier
              </button>
            </Popover.Close>
          )}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  )

  const source = (current(F.fbEmailSource) || 'received') as FbEmailSource
  const fbEmailNow = resolveFbEmail(source, received, current)

  // whether an address is connected on the Emails page; hidden while editing, when the address may be half typed
  const emailStatus = (address: string) =>
    !editing && <EmailStatus address={address} index={mailboxes} providers={providers} onConnect={onConnect} blocked={connecting ? 'Opening the sign-in page…' : receivedDirty ? 'Save the Received values first.' : ''} />

  const stepper = (() => {
    const steps = [
      { key: 'received', label: 'Received', sub: locked ? `Locked ${formatDate(stored(F.lockedAt))}` : '' },
      { key: 'rotating', label: state === 'rotating' || state === 'received' ? `Rotating ${done}/${total}` : 'Rotating', sub: '' },
      { key: 'rotated', label: 'Fully rotated', sub: '' },
      { key: 'live', label: 'Live', sub: isLive(record) ? `since ${formatDate(stored(F.setupCompletedOn))}` : '' },
    ]
    const order = ['received', 'rotating', 'rotated', 'live']
    const at = state === 'unrecorded' ? -1 : state === 'received' ? 1 : order.indexOf(state)
    const dead = isDead(record)
    return (
      <ol className="flex items-center gap-3 text-sm">
        {steps.map((step, i) => {
          const complete = !dead && (i < at || state === 'live')
          const now = !dead && i === at && state !== 'live'
          return (
            <li key={step.key} className={`flex items-center gap-3 ${i < steps.length - 1 ? 'flex-1' : ''}`}>
              <span className="flex items-center gap-2.5">
                <span className={`flex size-6 shrink-0 items-center justify-center rounded-full text-[11px] font-semibold ${complete ? 'bg-emerald-600 text-white' : now ? 'bg-blue-700 text-white' : 'border border-neutral-300 text-neutral-400'}`}>
                  {complete ? <Check className="size-3.5" strokeWidth={3} /> : i + 1}
                </span>
                <span className="leading-tight">
                  <span className={`block font-medium ${complete ? 'text-neutral-900' : now ? 'text-neutral-900' : 'text-neutral-400'}`}>{step.label}</span>
                  {step.sub && <span className={`block text-xs ${complete || now ? 'text-neutral-500' : 'text-neutral-400'}`}>{step.sub}</span>}
                </span>
              </span>
              {i < steps.length - 1 && <span className={`h-0.5 flex-1 rounded ${complete ? 'bg-emerald-600' : 'bg-neutral-200'}`} />}
            </li>
          )
        })}
        <li className={`ml-6 flex items-center gap-2.5 ${dead ? '' : 'opacity-40'}`}>
          <span className={`flex size-6 items-center justify-center rounded-full text-[11px] font-semibold ${dead ? 'bg-red-600 text-white' : 'border border-neutral-300 text-neutral-400'}`}>×</span>
          <span className="leading-tight">
            <span className={`block font-medium ${dead ? 'text-red-700' : 'text-neutral-400'}`}>Dead</span>
            {dead && <span className="block text-xs text-neutral-400">{stored(F.status)}</span>}
          </span>
        </li>
      </ol>
    )
  })()

  return (
    <div className="min-w-0 flex-1 space-y-4">
      {/* header */}
      <section className="rounded-lg border border-neutral-200 bg-white px-5 py-4">
        <div className="flex flex-wrap items-center gap-3">
          {editingName ? (
            <input
              autoFocus
              value={name}
              onChange={(e) => setName(e.target.value)}
              onBlur={saveName}
              onKeyDown={(e) => {
                if (e.key === 'Enter') void saveName()
                if (e.key === 'Escape') setEditingName(false)
              }}
              aria-label="Profile name"
              className={`${inputClass} h-9 w-64 text-lg font-semibold`}
            />
          ) : (
            <h2 className={`truncate text-lg font-semibold ${hasName(record) ? '' : 'text-neutral-500 italic'}`} title={hasName(record) ? undefined : 'No name yet: Facebook sync fills it'}>
              {displayName(record)}
            </h2>
          )}
          <Tip label="Edit name">
            <button
              type="button"
              aria-label="Edit name"
              onClick={() => {
                setName(stored(F.name))
                setEditingName(true)
              }}
              className={button.icon}
            >
              <Pencil className="size-3.5" />
            </button>
          </Tip>
          {uidOf(record) && <span className="font-mono text-sm text-neutral-500">UID {uidOf(record)}</span>}

          <Popover.Root>
            <Popover.Trigger asChild>
              <button type="button" aria-label="Change status" className="inline-flex items-center gap-1 rounded-md focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700">
                <StatusBadge status={stored(F.status) || 'No status'} />
                <ChevronDown className="size-3.5 text-neutral-500" />
              </button>
            </Popover.Trigger>
            <Popover.Portal>
              <Popover.Content align="start" sideOffset={6} className="z-50 w-56 rounded-md border border-neutral-200 bg-white p-1 text-sm shadow-lg">
                {STATUSES.map((status) => (
                  <Popover.Close key={status} asChild>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void patch({ [F.status]: status })}
                      className="flex w-full items-center justify-between rounded px-2 py-1.5 text-left hover:bg-neutral-100"
                    >
                      <StatusBadge status={status} />
                      {stored(F.status) === status && <Check className="size-4 text-blue-700" />}
                    </button>
                  </Popover.Close>
                ))}
                <p className="px-2 pt-1.5 pb-1 text-xs text-neutral-500">Inactive and Banned show under Dead.</p>
              </Popover.Content>
            </Popover.Portal>
          </Popover.Root>

          <div className="ml-auto flex flex-wrap items-center gap-2">
            {confirmingDelete ? (
              <>
                <span className="text-sm text-red-700">Delete this profile for good?</span>
                <button type="button" disabled={busy} onClick={() => setConfirmingDelete(false)} className={button.secondary}>
                  Cancel
                </button>
                <button type="button" disabled={busy} onClick={() => void deleteProfile()} className={`${button.primary} bg-red-600 hover:bg-red-700 focus-visible:outline-red-600`}>
                  <Trash2 className="size-3.5" /> {busy ? 'Deleting…' : 'Delete'}
                </button>
              </>
            ) : (
              <Tip label={dirty || receivedDirty ? 'Save or discard your edits first, then merge' : 'Merge with another record of the same profile'}>
                <button type="button" aria-label="Merge with another record" disabled={busy || dirty || receivedDirty} onClick={() => setMerging(true)} className={`${button.secondary} h-8 px-2.5 text-xs`}>
                  <GitMerge className="size-3.5" /> Merge records
                </button>
              </Tip>
            )}
            {confirmingDelete ? null : (
              <Tip label="Delete profile">
                <button type="button" aria-label="Delete profile" disabled={busy} onClick={() => setConfirmingDelete(true)} className={`${button.icon} hover:text-red-700`}>
                  <Trash2 className="size-4" />
                </button>
              </Tip>
            )}
            {isLive(record) ? (
              <button type="button" disabled={busy} onClick={() => void patch({ [F.setupComplete]: false, [F.setupCompletedOn]: '' })} className={button.secondary}>
                Reopen setup
              </button>
            ) : verifyBlocked ? (
              <Tip label={verifyBlocked}>
                <button type="button" aria-disabled className={`${button.primary} cursor-not-allowed opacity-50`}>
                  Verify &amp; complete
                </button>
              </Tip>
            ) : (
              <button type="button" onClick={() => setVerifying(true)} className={button.primary}>
                Verify &amp; complete
              </button>
            )}
          </div>
        </div>

        <div className="mt-4 overflow-x-auto pb-1">{stepper}</div>

        <div className="mt-3 flex flex-wrap items-center gap-2 text-sm">
          <Tip label={hasToken ? 'Reads its Business Managers, ad accounts, pixels and pages from Facebook again' : 'No Facebook login is stored yet: add it on Infrastructure, inside the profile’s AdsPower browser'}>
            <button type="button" disabled={busy || syncing || !hasToken} onClick={() => void syncNow()} className={`${button.secondary} h-8 px-2.5 text-xs`}>
              <RefreshCw className={`size-3.5 ${syncing ? 'animate-spin' : ''}`} /> {syncing ? 'Syncing…' : 'Sync from Facebook'}
            </button>
          </Tip>
          <Link to={`/infrastructure?focus=profile:${record.id}`} className={`${button.secondary} h-8 px-2.5 text-xs`}>
            <Network className="size-3.5" /> Show in Infrastructure
          </Link>
          <span className="text-xs text-neutral-500">
            {((record.fields['Linked Ad Accs'] as string[] | undefined) ?? []).length} ad accounts this login can use
          </span>
        </div>
        <dl className="mt-4 grid grid-cols-2 gap-x-6 gap-y-3 border-t border-neutral-200 pt-4 text-sm lg:grid-cols-4">
          <div>
            <dt className="text-xs text-neutral-500">Token</dt>
            <dd className="mt-0.5">
              {hasToken ? (
                <>
                  <span className={tokenValid ? 'font-medium text-emerald-800' : 'font-medium text-red-700'}>{tokenValid ? 'Valid' : 'Invalid'}</span>
                  {stored(F.tokenEnd) && <span className="text-neutral-500"> · expires {formatDate(stored(F.tokenEnd))}</span>}
                </>
              ) : (
                <span className="text-neutral-500">Not connected</span>
              )}
            </dd>
          </div>
          <div>
            <dt className="text-xs text-neutral-500">Last Sync</dt>
            <dd className="mt-0.5">{stored(F.lastSync) ? formatDate(stored(F.lastSync), true) : <span className="text-neutral-500">Never</span>}</dd>
          </div>
          <div>
            <dt className="text-xs text-neutral-500">Business Managers</dt>
            <dd className="mt-1 flex flex-wrap gap-1">
              {links('Linked BM').length ? links('Linked BM').map((name) => <span key={name} className="rounded bg-blue-50 px-1.5 py-0.5 text-xs font-medium text-blue-800 ring-1 ring-inset ring-blue-600/20">{name}</span>) : <span className="text-neutral-500">None</span>}
            </dd>
          </div>
          <div>
            <dt className="text-xs text-neutral-500">Pages</dt>
            <dd className="mt-1 flex flex-wrap gap-1">
              {links('Linked Pages').length ? links('Linked Pages').map((name) => <span key={name} className="rounded bg-blue-50 px-1.5 py-0.5 text-xs font-medium text-blue-800 ring-1 ring-inset ring-blue-600/20">{name}</span>) : <span className="text-neutral-500">None</span>}
            </dd>
          </div>
        </dl>
        {merging && (
          <MergeDialog
            current={{ id: record.id, label: displayName(record), detail: uidOf(record) }}
            others={others}
            unsaved={unsaved}
            onClose={() => setMerging(false)}
            onMerged={(kept, removed) => {
              setMerging(false)
              onMerged(kept, removed)
            }}
          />
        )}
      </section>

      {/* credentials */}
      <section className="rounded-lg border border-neutral-200 bg-white max-lg:overflow-x-auto">
        <div className={`${COLUMNS} border-b border-neutral-200 px-8 py-2.5 max-lg:min-w-[640px]`}>
          <div className="min-w-0">{supplierTag}</div>
          <p className="flex items-center gap-1.5 pl-2.5 text-sm font-semibold">
            <Lock className="size-3.5 text-neutral-500" /> Received
          </p>
          <p className="pl-2.5 text-sm font-semibold">Current</p>
          <div className="col-span-2 flex justify-end">
            {!editing && (
              <button type="button" onClick={() => setEditing(true)} className={`${button.secondary} h-8 px-2.5 text-xs`}>
                <Pencil className="size-3.5" /> Edit
              </button>
            )}
          </div>
        </div>

        <div className="py-0.5 max-lg:min-w-[640px]">
          {group(
            'Facebook login',
            'blue',
            KeyRound,
            <>
            {row(
              'Facebook Email',
              receivedCell('email'),
              !editing ? (
                  <CopyValue value={fbEmailNow} tag={FB_EMAIL_SOURCES.find((o) => o.value === source)?.label ?? 'Received'} className="font-medium" />
                ) : (
                <Select
                  label="Facebook email source"
                  value={source}
                  onValueChange={(value) => set(F.fbEmailSource, value)}
                  options={FB_EMAIL_SOURCES.map((option) => {
                    const address = resolveFbEmail(option.value, received, current)
                    return { value: option.value, label: `${option.label} · ${address || 'not set'}` }
                  })}
                  className={`h-9 min-w-0 flex-1 ${F.fbEmailSource in draft ? 'border-amber-500 ring-1 ring-amber-500' : ''}`}
                />
                ),
              <Marker current={fbEmailNow} received={received.email} />,
              emailStatus(fbEmailNow),
            )}
            {row('Facebook Password', receivedCell('password', true), currentCell(F.fbPassword, true), marker(F.fbPassword, 'password'))}
            {row('2FA Key', receivedCell('twoFaKey', true), currentCell(F.twoFa, true), marker(F.twoFa, 'twoFaKey'))}
            {row('Recovery Codes', ours, currentCell(F.recoveryCodes, true, true))}
            {row('Phone Number', ours, currentCell(F.phone, true))}
            </>,
          )}
          {group(
            'Mailbox',
            'amber',
            Mail,
            <>
            {row(
              'Email',
              receivedCell('email'),
              currentCell(F.mailboxEmail),
              marker(F.mailboxEmail, 'email'),
              current(F.mailboxEmail) ? emailStatus(current(F.mailboxEmail)) : null,
            )}
            {row('Email Password', receivedCell('emailPassword', true), currentCell(F.mailboxPassword, true), marker(F.mailboxPassword, 'emailPassword'))}
            </>,
          )}
          {group(
            'Recovery mailbox',
            'green',
            LifeBuoy,
            <>
            {row('Recovery Email', receivedCell('recoveryEmail'), currentCell(F.recoveryEmail), marker(F.recoveryEmail, 'recoveryEmail'))}
            {row('Recovery Email Password', receivedCell('recoveryEmailPassword', true), currentCell(F.recoveryPassword, true), marker(F.recoveryPassword, 'recoveryEmailPassword'))}
            </>,
          )}
          {group(
            'Proxy, cookies and notes',
            'slate',
            Globe,
            <>
            {row('Proxy', receivedCell('proxy', true), currentCell(F.proxy, true), marker(F.proxy, 'proxy'))}
            {row(
              'Cookies',
              receivedCell('cookies', true, true),
              ours,
            )}
            {row('Notes', ours, currentCell(F.notes, false, true))}
            </>,
          )}
        </div>

        {/* only there while something is being edited, or to say what went wrong */}
        {(editing || error || receivedDirty) && (
        <div className="flex flex-wrap items-center justify-end gap-2 border-t border-neutral-200 px-4 py-3 max-lg:sticky max-lg:left-0">
          {error && (
            <p role="alert" className="w-full text-sm text-red-700">
              {error}
            </p>
          )}
          {receivedDirty && (
            <button type="button" disabled={busy} onClick={() => void saveReceived()} className={button.secondary}>
              Save Received &amp; lock
            </button>
          )}
          {editing ? (
            <>
              <button
                type="button"
                disabled={busy}
                onClick={() => {
                  onDraft(() => ({}))
                  setReceivedDraft(() => ({}))
                  setEditing(false)
                }}
                className={button.secondary}
              >
                {dirty || receivedDirty ? 'Discard' : 'Done'}
              </button>
              <button type="button" disabled={!dirty || busy} onClick={() => void saveCurrent()} className={button.primary}>
                {busy ? 'Saving…' : 'Save Current'}
              </button>
            </>
          ) : null}
        </div>
        )}
      </section>

      {verifying && (
        <VerifyDialog
          profile={{ id: record.id, name: displayName(record) }}
          onClose={() => setVerifying(false)}
          onCompleted={(saved) => {
            onSaved(saved)
            setVerifying(false)
          }}
        />
      )}
    </div>
  )
}
