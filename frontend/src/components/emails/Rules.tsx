import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react'
import { api, ApiError } from '../../lib/api'
import { button, input, Select } from '../ui'
import { ProviderBadge } from './MailboxList'
import { type Mailbox, type ProviderId } from './model'
import { ConfirmButton } from './Reader'

type Action = 'delete' | 'read'

interface Rule {
  id: string
  from: string
  subject: string
  body: string
  action: Action
  // still being taken out of mailboxes
  removing: boolean
  // ids of the mailboxes that have it set
  applied: string[]
  errors: { email: string; error: string }[]
}

const ACTIONS: { value: Action; label: string }[] = [
  { value: 'delete', label: 'Delete it' },
  { value: 'read', label: 'Mark it as read' },
]

// "From contains X and subject contains Y"
const conditions = (rule: Pick<Rule, 'from' | 'subject' | 'body'>) =>
  [rule.from && ['From', rule.from], rule.subject && ['Subject', rule.subject], rule.body && ['Body', rule.body]].filter(Boolean) as [string, string][]

interface Props {
  // signs a mailbox in again, which is how one made before rules existed gets the permission
  onReconnect: (provider: ProviderId, address: string) => void
  reconnecting: boolean
  onExpired: () => void
}

// Inbox rules: written once here, then set inside every connected mailbox, so
// Outlook or Gmail applies them itself as mail arrives.
export function Rules({ onReconnect, reconnecting, onExpired }: Props) {
  const [rules, setRules] = useState<Rule[]>()
  const [mailboxes, setMailboxes] = useState<Mailbox[]>([])
  const [error, setError] = useState<string>()
  const [form, setForm] = useState({ from: '', subject: '', body: '', action: 'delete' as Action })
  const [saving, setSaving] = useState(false)
  // progress of rules being set in, or taken out of, the mailboxes
  const [syncing, setSyncing] = useState<string>()
  const synced = useRef(false)

  const fail = useCallback((err: unknown) => (err instanceof ApiError && err.status === 401 ? onExpired() : setError((err as Error).message)), [onExpired])

  const load = useCallback(
    () =>
      api<{ rules: Rule[]; mailboxes: Mailbox[] }>('/emails/rules').then((res) => {
        setRules(res.rules)
        setMailboxes(res.mailboxes)
        return res
      }),
    [],
  )

  // One mailbox after another, so a long list never outlives a request
  const sync = useCallback(
    async (targets: Mailbox[]) => {
      for (const [index, mailbox] of targets.entries()) {
        setSyncing(`Updating ${mailbox.email} (${index + 1} of ${targets.length})…`)
        try {
          await api(`/emails/rules/sync?mailbox=${mailbox.id}`, { method: 'POST' })
        } catch (err) {
          if (err instanceof ApiError && err.status === 401) return onExpired()
          // recorded against the rule by the next load, or simply tried again later
        }
      }
      setSyncing(undefined)
      await load().catch(fail)
    },
    [load, fail, onExpired],
  )

  const able = (list: Mailbox[]) => list.filter((mailbox) => mailbox.ok && mailbox.rules)

  // on opening: finish anything a mailbox is still missing, or still has to lose
  useEffect(() => {
    load()
      .then((res) => {
        if (synced.current) return
        synced.current = true
        const ready = able(res.mailboxes)
        const behind = res.rules.some((rule) => rule.removing || ready.some((mailbox) => !rule.applied.includes(mailbox.id)))
        if (behind && ready.length) void sync(ready)
      })
      .catch(fail)
  }, [load, sync, fail])

  function add(event: FormEvent) {
    event.preventDefault()
    setSaving(true)
    setError(undefined)
    api('/emails/rules', { method: 'POST', body: form })
      .then(() => {
        setForm({ from: '', subject: '', body: '', action: form.action })
        return sync(able(mailboxes))
      })
      .catch(fail)
      .finally(() => setSaving(false))
  }

  function remove(rule: Rule) {
    setError(undefined)
    api(`/emails/rules/remove?rule=${rule.id}`, { method: 'POST' })
      .then(() => sync(able(mailboxes)))
      .catch(fail)
  }

  const ready = able(mailboxes)
  const waiting = mailboxes.filter((mailbox) => mailbox.ok && !mailbox.rules)
  const empty = !form.from.trim() && !form.subject.trim() && !form.body.trim()
  const field = (key: 'from' | 'subject' | 'body', label: string, placeholder: string) => (
    <label className="block min-w-40 flex-1 text-xs font-medium text-neutral-600">
      {label}
      <input value={form[key]} placeholder={placeholder} maxLength={120} onChange={(e) => setForm({ ...form, [key]: e.target.value })} className={`${input} mt-1 w-full`} />
    </label>
  )

  return (
    <div className="max-w-[1100px] space-y-4">
      <p className="text-sm text-neutral-600">
        A rule is set inside each mailbox, so Outlook or Gmail applies it the moment an email arrives, even when nobody has this page open. It only affects emails that arrive
        after it is set. Deleted emails go to that mailbox's Deleted Items or Trash.
      </p>

      <form onSubmit={add} className="rounded-lg border border-neutral-200 bg-white p-4">
        <p className="text-sm font-semibold">New rule</p>
        <p className="mt-0.5 text-xs text-neutral-500">Fill in one or more. An email has to match every one you fill in.</p>
        <div className="mt-3 flex flex-wrap items-end gap-3">
          {field('from', 'From contains', 'e.g. newsletter@ or a sender name')}
          {field('subject', 'Subject contains', 'e.g. receipt')}
          {field('body', 'Body contains', 'e.g. unsubscribe')}
          <label className="block w-44 text-xs font-medium text-neutral-600">
            Then
            <Select label="What to do with the email" value={form.action} onValueChange={(value) => setForm({ ...form, action: value as Action })} options={ACTIONS} className="mt-1 h-9 w-full" />
          </label>
          <button type="submit" disabled={empty || saving || !!syncing} className={button.primary}>
            {saving ? 'Adding…' : 'Add rule'}
          </button>
        </div>
      </form>

      {error && <p className="text-sm text-red-700">{error}</p>}
      {syncing && <p className="text-sm text-neutral-600">{syncing}</p>}

      {!rules ? (
        !error && <p className="text-sm text-neutral-500">Loading…</p>
      ) : rules.length === 0 ? (
        <p className="rounded-lg border border-dashed border-neutral-300 px-4 py-10 text-center text-sm text-neutral-500">No rules yet.</p>
      ) : (
        <div className="divide-y divide-neutral-200 rounded-lg border border-neutral-200 bg-white">
          {rules.map((rule) => {
            const on = ready.filter((mailbox) => rule.applied.includes(mailbox.id)).length
            return (
              <div key={rule.id} className={`flex flex-wrap items-center gap-3 px-4 py-3 ${rule.removing ? 'opacity-60' : ''}`}>
                <div className="min-w-0 flex-1 text-sm">
                  <p className="flex flex-wrap items-center gap-1.5">
                    {conditions(rule).map(([label, value], index) => (
                      <span key={label} className="inline-flex items-center gap-1.5">
                        {index > 0 && <span className="text-neutral-400">and</span>}
                        <span className="text-neutral-500">{label} contains</span>
                        <span className="rounded bg-neutral-100 px-1.5 py-0.5 font-medium">{value}</span>
                      </span>
                    ))}
                    <span className="text-neutral-400">→</span>
                    <span className={`font-medium ${rule.action === 'delete' ? 'text-red-700' : 'text-neutral-800'}`}>{rule.action === 'delete' ? 'Delete' : 'Mark as read'}</span>
                  </p>
                  <p className="mt-1 text-xs text-neutral-500">
                    {rule.removing ? 'Being removed' : on === ready.length && ready.length > 0 ? `Set in all ${ready.length} mailboxes` : `Set in ${on} of ${ready.length} mailboxes`}
                  </p>
                  {rule.errors.map((item) => (
                    <p key={item.email} className="mt-1 text-xs text-amber-800">
                      {item.email}: {item.error}
                    </p>
                  ))}
                </div>
                {!rule.removing && <ConfirmButton label="Remove rule" confirmLabel="Click again to remove" busyLabel="Removing…" busy={false} disabled={!!syncing} onConfirm={() => remove(rule)} />}
              </div>
            )
          })}
        </div>
      )}

      {waiting.length > 0 && (
        <div className="rounded-lg border border-amber-200 bg-amber-50 p-4">
          <p className="text-sm font-semibold text-amber-900">
            {waiting.length} {waiting.length === 1 ? 'mailbox needs' : 'mailboxes need'} signing in once more before rules reach {waiting.length === 1 ? 'it' : 'them'}
          </p>
          <p className="mt-0.5 text-xs text-amber-800">They were connected before rules existed. Reconnect asks for the one extra permission; nothing else changes.</p>
          <div className="mt-3 space-y-1.5">
            {waiting.map((mailbox) => (
              <div key={mailbox.id} className="flex items-center gap-2.5 text-sm">
                <ProviderBadge provider={mailbox.provider} />
                <span className="min-w-0 flex-1 truncate">{mailbox.email}</span>
                <button type="button" disabled={reconnecting} onClick={() => onReconnect(mailbox.provider, mailbox.email)} className={`${button.secondary} h-8 px-2.5 text-xs`}>
                  Reconnect
                </button>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  )
}
