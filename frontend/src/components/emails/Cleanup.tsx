import { useCallback, useEffect, useState, type FormEvent } from 'react'
import { api, ApiError } from '../../lib/api'
import { button, input, Select } from '../ui'
import { ProviderBadge } from './MailboxList'
import { when, type Mailbox } from './model'
import { ConfirmButton } from './Reader'

interface CleanupRule {
  id: string
  // the mailbox's id
  mailbox: string
  from: string
  subject: string
  // a Gmail label or an Outlook folder; '' for anywhere
  label: string
  hours: number
  // false while paused
  active: boolean
  lastRun: string | null
  lastMoved: number
  totalMoved: number
  error: string
}

interface Preview {
  count: number
  // true when there are more than were counted
  atLeast: boolean
  examples: { subject: string; from: string; date: number }[]
}

type Unit = 'hours' | 'days'

const UNITS: { value: Unit; label: string }[] = [
  { value: 'hours', label: 'hours' },
  { value: 'days', label: 'days' },
]

// the label Select cannot hold an empty value
const ANYWHERE = '__anywhere__'

// "24 hours", "7 days"
export function age(hours: number) {
  const days = hours / 24
  return hours >= 48 && Number.isInteger(days) ? `${days} days` : `${hours} ${hours === 1 ? 'hour' : 'hours'}`
}

const EMPTY = { from: '', subject: '', label: ANYWHERE, amount: '24', unit: 'hours' as Unit }

interface Props {
  onExpired: () => void
}

// Auto-delete rules: per mailbox, "emails like this go to Trash once they are
// this old". The server runs them every hour; nothing has to be open.
export function Cleanup({ onExpired }: Props) {
  const [rules, setRules] = useState<CleanupRule[]>()
  const [mailboxes, setMailboxes] = useState<Mailbox[]>([])
  const [mailbox, setMailbox] = useState('')
  const [labels, setLabels] = useState<string[]>()
  const [form, setForm] = useState(EMPTY)
  const [preview, setPreview] = useState<Preview>()
  const [busy, setBusy] = useState<'check' | 'add'>()
  // the rule being run now, and how many emails it has moved so far
  const [running, setRunning] = useState<{ id: string; moved: number }>()
  const [error, setError] = useState<string>()

  const fail = useCallback((err: unknown) => (err instanceof ApiError && err.status === 401 ? onExpired() : setError((err as Error).message)), [onExpired])

  const load = useCallback(
    () =>
      api<{ rules: CleanupRule[]; mailboxes: Mailbox[] }>('/emails/cleanup').then((res) => {
        setRules(res.rules)
        setMailboxes(res.mailboxes)
        return res
      }),
    [],
  )

  useEffect(() => {
    load()
      // start on the first mailbox that can be worked on
      .then((res) => setMailbox((current) => current || res.mailboxes.find((item) => item.ok)?.id || ''))
      .catch(fail)
  }, [load, fail])

  // the labels or folders of the chosen mailbox
  useEffect(() => {
    setLabels(undefined)
    setPreview(undefined)
    setForm((current) => ({ ...current, label: ANYWHERE }))
    if (!mailbox) return
    let stale = false
    api<{ labels: string[] }>(`/emails/cleanup/labels?mailbox=${mailbox}`)
      .then((res) => !stale && setLabels(res.labels))
      .catch((err) => !stale && (setLabels([]), fail(err)))
    return () => {
      stale = true
    }
  }, [mailbox, fail])

  const hours = Math.round(Number(form.amount) * (form.unit === 'days' ? 24 : 1))
  const body = { mailbox, from: form.from, subject: form.subject, label: form.label === ANYWHERE ? '' : form.label, hours }
  const incomplete = !mailbox || (!form.from.trim() && !form.subject.trim() && form.label === ANYWHERE) || !(hours >= 1)

  const change = (patch: Partial<typeof EMPTY>) => {
    setForm({ ...form, ...patch })
    setPreview(undefined)
  }

  function check() {
    setBusy('check')
    setError(undefined)
    api<Preview>('/emails/cleanup/preview', { method: 'POST', body })
      .then(setPreview)
      .catch(fail)
      .finally(() => setBusy(undefined))
  }

  function add(event: FormEvent) {
    event.preventDefault()
    setBusy('add')
    setError(undefined)
    api('/emails/cleanup', { method: 'POST', body })
      .then(() => {
        setForm({ ...EMPTY, amount: form.amount, unit: form.unit })
        setPreview(undefined)
        return load()
      })
      .catch(fail)
      .finally(() => setBusy(undefined))
  }

  const act = (path: string, payload?: unknown) => {
    setError(undefined)
    return api(path, { method: 'POST', ...(payload ? { body: payload } : {}) })
      .then(load)
      .catch(fail)
  }

  // batch after batch, until the rule finds nothing more
  async function run(rule: CleanupRule) {
    setError(undefined)
    let moved = 0
    setRunning({ id: rule.id, moved })
    try {
      for (let first = true; ; first = false) {
        const res = await api<{ moved: number; more: boolean; error: string }>(`/emails/cleanup/run?rule=${rule.id}${first ? '&first=1' : ''}`, { method: 'POST' })
        moved += res.moved
        setRunning({ id: rule.id, moved })
        if (res.error) setError(res.error)
        if (!res.more) break
      }
    } catch (err) {
      fail(err)
    }
    setRunning(undefined)
    await load().catch(fail)
  }

  const usable = mailboxes.filter((item) => item.ok)
  const chosen = mailboxes.find((item) => item.id === mailbox)
  const place = chosen?.provider === 'microsoft' ? 'Folder' : 'Label'
  // mailboxes that have rules, the chosen one first
  const groups = mailboxes
    .filter((item) => (rules ?? []).some((rule) => rule.mailbox === item.id))
    .sort((a, b) => Number(b.id === mailbox) - Number(a.id === mailbox) || a.email.localeCompare(b.email))

  const field = (key: 'from' | 'subject', label: string, placeholder: string) => (
    <label className="block min-w-40 flex-1 text-xs font-medium text-neutral-600">
      {label}
      <input value={form[key]} placeholder={placeholder} maxLength={120} onChange={(e) => change({ [key]: e.target.value })} className={`${input} mt-1 w-full`} />
    </label>
  )

  return (
    <div className="max-w-[1100px] space-y-4">
      <p className="text-sm text-neutral-600">
        An auto-delete rule belongs to one mailbox. Every hour the dashboard looks in that mailbox for emails that match and are older than the age you set, and moves them to its
        Trash or Deleted Items, where the mailbox keeps them for about 30 more days. It runs by itself; this page does not have to be open.
      </p>

      <form onSubmit={add} className="rounded-lg border border-neutral-200 bg-white p-4">
        <p className="text-sm font-semibold">New auto-delete rule</p>
        <p className="mt-0.5 text-xs text-neutral-500">Pick the mailbox, then say which emails. An email has to match everything you fill in.</p>
        <div className="mt-3 flex flex-wrap items-end gap-3">
          <label className="block w-72 text-xs font-medium text-neutral-600">
            Mailbox
            <Select
              label="Mailbox"
              value={mailbox}
              placeholder="Choose a mailbox"
              // inside a form the Select reports '' while its options are still arriving; that is not a choice
              onValueChange={(value) => value && setMailbox(value)}
              options={usable.map((item) => ({ value: item.id, label: item.email }))}
              className="mt-1 h-9 w-full"
            />
          </label>
          <label className="block w-60 text-xs font-medium text-neutral-600">
            {place}
            <Select
              label={place}
              value={form.label}
              disabled={!labels}
              onValueChange={(value) => value && change({ label: value })}
              options={[{ value: ANYWHERE, label: labels ? 'Anywhere in the mailbox' : 'Loading…' }, ...(labels ?? []).map((name) => ({ value: name, label: name }))]}
              className="mt-1 h-9 w-full"
            />
          </label>
        </div>
        <div className="mt-3 flex flex-wrap items-end gap-3">
          {field('from', 'From contains', 'e.g. notifications@mail.slash.com')}
          {field('subject', 'Subject contains', 'e.g. verification code')}
          <label className="block text-xs font-medium text-neutral-600">
            Delete when older than
            <span className="mt-1 flex items-center gap-2">
              <input type="number" min={1} max={366} value={form.amount} onChange={(e) => change({ amount: e.target.value })} className={`${input} w-20`} aria-label="How old" />
              <Select label="Hours or days" value={form.unit} onValueChange={(value) => value && change({ unit: value as Unit })} options={UNITS} className="h-9 w-24" />
            </span>
          </label>
          <button type="button" disabled={incomplete || !!busy} onClick={check} className={button.secondary}>
            {busy === 'check' ? 'Checking…' : 'Check what it matches'}
          </button>
          <button type="submit" disabled={incomplete || !!busy} className={button.primary}>
            {busy === 'add' ? 'Adding…' : 'Add rule'}
          </button>
        </div>

        {preview && (
          <div className="mt-3 rounded-md border border-neutral-200 px-3 py-2 text-sm">
            {preview.count === 0 ? (
              <p className="text-neutral-600">Nothing in this mailbox matches right now. The rule would still catch emails as they get old enough.</p>
            ) : (
              <>
                <p className="font-medium">
                  {preview.atLeast ? `${preview.count} or more` : preview.count} {preview.count === 1 ? 'email matches' : 'emails match'} right now and would be deleted on the first run.
                </p>
                <ul className="mt-1.5 space-y-0.5 text-xs text-neutral-600">
                  {preview.examples.map((example, index) => (
                    <li key={index} className="truncate">
                      {when(example.date)} · {example.from} · {example.subject}
                    </li>
                  ))}
                </ul>
              </>
            )}
          </div>
        )}
      </form>

      {error && <p className="text-sm text-red-700">{error}</p>}

      {!rules ? (
        !error && <p className="text-sm text-neutral-500">Loading…</p>
      ) : groups.length === 0 ? (
        <p className="rounded-lg border border-dashed border-neutral-300 px-4 py-10 text-center text-sm text-neutral-500">No auto-delete rules yet.</p>
      ) : (
        groups.map((group) => (
          <div key={group.id} className="rounded-lg border border-neutral-200 bg-white">
            <div className="flex items-center gap-2.5 border-b border-neutral-200 px-4 py-2.5">
              <ProviderBadge provider={group.provider} />
              <p className="min-w-0 flex-1 truncate text-sm font-semibold">{group.email}</p>
              {!group.ok && <p className="text-xs text-amber-800">Needs reconnecting on the Emails page; its rules wait until then</p>}
            </div>
            <div className="divide-y divide-neutral-200">
              {rules
                .filter((rule) => rule.mailbox === group.id)
                .map((rule) => {
                  const parts = [rule.label && [group.provider === 'microsoft' ? 'In folder' : 'With label', rule.label], rule.from && ['From contains', rule.from], rule.subject && ['Subject contains', rule.subject]].filter(
                    Boolean,
                  ) as [string, string][]
                  const mine = running?.id === rule.id
                  return (
                    <div key={rule.id} className={`flex flex-wrap items-center gap-3 px-4 py-3 ${rule.active ? '' : 'opacity-60'}`}>
                      <div className="min-w-0 flex-1 text-sm">
                        <p className="flex flex-wrap items-center gap-1.5">
                          {parts.map(([label, value], index) => (
                            <span key={label} className="inline-flex items-center gap-1.5">
                              {index > 0 && <span className="text-neutral-400">and</span>}
                              <span className="text-neutral-500">{label}</span>
                              <span className="rounded bg-neutral-100 px-1.5 py-0.5 font-medium">{value}</span>
                            </span>
                          ))}
                          <span className="text-neutral-400">→</span>
                          <span className="font-medium text-red-700">Delete after {age(rule.hours)}</span>
                        </p>
                        <p className="mt-1 text-xs text-neutral-500">
                          {mine
                            ? `Running… ${running.moved} deleted so far`
                            : [
                                rule.active ? '' : 'Paused',
                                rule.lastRun ? `Last ran ${when(Math.floor(Date.parse(rule.lastRun) / 1000))}, deleted ${rule.lastMoved}` : 'Has not run yet; the first run is within the hour',
                                rule.totalMoved ? `${rule.totalMoved} deleted in total` : '',
                              ]
                                .filter(Boolean)
                                .join(' · ')}
                        </p>
                        {rule.error && !mine && <p className="mt-1 text-xs text-amber-800">Last run: {rule.error}</p>}
                      </div>
                      <button type="button" disabled={!!running || !group.ok} onClick={() => void run(rule)} className={`${button.secondary} h-8 px-2.5 text-xs`}>
                        Run now
                      </button>
                      <button
                        type="button"
                        disabled={!!running}
                        onClick={() => void act(`/emails/cleanup/update?rule=${rule.id}`, { active: !rule.active })}
                        className={`${button.secondary} h-8 px-2.5 text-xs`}
                      >
                        {rule.active ? 'Pause' : 'Resume'}
                      </button>
                      <ConfirmButton
                        label="Remove"
                        confirmLabel="Click again to remove"
                        busyLabel="Removing…"
                        busy={false}
                        disabled={!!running}
                        onConfirm={() => void act(`/emails/cleanup/remove?rule=${rule.id}`)}
                      />
                    </div>
                  )
                })}
            </div>
          </div>
        ))
      )}
    </div>
  )
}
