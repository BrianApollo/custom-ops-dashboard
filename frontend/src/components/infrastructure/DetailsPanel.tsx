import { Check, ChevronDown, Copy, ExternalLink, Eye, EyeOff, IdCard, KeyRound, LogIn, Pencil, RefreshCw, ShieldCheck, Star, X } from 'lucide-react'
import { Dialog, Label } from 'radix-ui'
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { Link } from 'react-router'
import { useAuth } from '../../auth'
import { api, ApiError, text } from '../../lib/api'
import { button, input, Tip } from '../ui'
import type { ConnectResult, FacebookLogin } from './facebookLogin'
import { daysUntil, isDeadProfile, isLive, KINDS, linked, needsCheck, ownerOf, RELATED, tokenNeed, tokenState, when, type Data, type Item, type Kind } from './model'
import { ItemBadges, ItemButton } from './parts'

interface Notice {
  tone: 'success' | 'error' | 'info'
  title: string
  lines?: { text: string; bad?: boolean }[]
  // a one-press way back from what was just done
  undo?: () => void
}

const NOTICE_TONES = { success: 'bg-emerald-50 text-emerald-900', error: 'bg-red-50 text-red-800', info: 'bg-blue-50 text-blue-900' }

const plain = (...lines: (string | null | undefined)[]) => lines.flatMap((line) => (line ? [{ text: line }] : []))

interface PanelProps {
  data: Data
  onClose: () => void
  onSelect: (key: string) => void
  // something was written: load the lists again
  onChanged: () => void
  facebook: FacebookLogin
  // runs the Facebook login and stores the token; the page owns it
  connect: () => Promise<ConnectResult>
  // a sync asked for from the right-click menu; each request has its own number, so asking again runs again
  syncRequest?: number
}

// The record opened with More info, as a sidebar on the right. It does not cover the
// page: the map and list stay usable beside it, and only its own close button or Esc
// shuts it. It stays open while its lists reload.
export function DetailsPanel({ item, ...props }: PanelProps & { item: Item | undefined }) {
  return (
    <Dialog.Root modal={false} open={Boolean(item)} onOpenChange={(open) => !open && props.onClose()}>
      <Dialog.Portal>
        <Dialog.Content
          aria-describedby={undefined}
          onInteractOutside={(event) => event.preventDefault()}
          className="fixed inset-y-0 right-0 z-50 flex w-full max-w-md flex-col border-l border-neutral-200 bg-white shadow-xl outline-none"
        >
          {/* a different record starts with no result showing and no form open */}
          {item && <Details key={item.key} item={item} {...props} />}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}

function CopyButton({ value, label }: { value: string; label: string }) {
  const [copied, setCopied] = useState(false)
  return (
    <Tip label={copied ? 'Copied' : label}>
      <button
        aria-label={label}
        onClick={() =>
          void navigator.clipboard.writeText(value).then(() => {
            setCopied(true)
            setTimeout(() => setCopied(false), 1500)
          })
        }
        className="inline-flex size-6 items-center justify-center rounded text-neutral-500 hover:bg-neutral-100 hover:text-neutral-900 focus-visible:outline-2 focus-visible:outline-blue-700"
      >
        {copied ? <Check className="size-3.5 text-emerald-700" /> : <Copy className="size-3.5" />}
      </button>
    </Tip>
  )
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="border-t border-neutral-200 pt-4">
      <h3 className="text-sm font-semibold">{title}</h3>
      <div className="mt-2 space-y-3">{children}</div>
    </section>
  )
}

// A section that stays shut until it is asked for: the tools that are rarely needed (token tools, Master Profile),
// so the sidebar opens on what the record is and what it is linked to (Jay, 2026-12-26).
function Fold({ title, hint, children }: { title: string; hint?: string; children: ReactNode }) {
  const [open, setOpen] = useState(false)
  return (
    <section className="border-t border-neutral-200 pt-3">
      <button type="button" onClick={() => setOpen(!open)} aria-expanded={open} className="flex w-full items-center justify-between gap-2 rounded text-left text-sm font-semibold focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700">
        <span>
          {title}
          {hint && <span className="ml-2 font-normal text-neutral-500">{hint}</span>}
        </span>
        <ChevronDown className={`size-4 shrink-0 text-neutral-500 transition-transform ${open ? 'rotate-180' : ''}`} />
      </button>
      {open && <div className="mt-3 space-y-3">{children}</div>}
    </section>
  )
}

// The records of one kind linked to the open one. It opens on the ones in use; the dead, disabled and hidden
// ones are counted and one press away, so a profile with 68 ad accounts does not open as a wall of dead ones.
function Related({ data, item, kind, onSelect }: { data: Data; item: Item; kind: Kind; onSelect: (key: string) => void }) {
  const [all, setAll] = useState(false)
  const items = linked(data, item, kind)
  const live = items.filter((other) => !other.hidden && isLive(other))
  const rest = items.length - live.length
  const shown = all ? items : live
  return (
    <Section title={`${KINDS[kind].plural} (${live.length})`}>
      {shown.length ? (
        <ul className="-mx-2 space-y-0.5">
          {shown.map((other) => (
            <li key={other.key}>
              <ItemButton data={data} item={other} onSelect={onSelect} />
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-sm text-neutral-500">{items.length ? 'None in use.' : 'None linked.'}</p>
      )}
      {rest > 0 && (
        <button type="button" onClick={() => setAll(!all)} aria-expanded={all} className="text-xs font-medium text-neutral-600 underline underline-offset-2 hover:text-neutral-900">
          {all ? 'Hide' : 'Show'} {rest} dead, disabled or hidden
        </button>
      )}
    </Section>
  )
}

interface Fact {
  label: string
  value: string
  href?: string
}

function facts(data: Data, item: Item): Fact[] {
  const { record } = item
  const field = (label: string, name: string): Fact => ({ label, value: text(record, name) })
  // a value Facebook writes like not_verified, as words
  const words = (label: string, name: string): Fact => {
    const value = text(record, name).replace(/_/g, ' ').toLowerCase()
    return { label, value: value.charAt(0).toUpperCase() + value.slice(1) }
  }
  const time = (label: string, name: string): Fact => ({ label, value: when(text(record, name)) })
  const link = (label: string, name: string): Fact => ({ label, value: text(record, name), href: text(record, name) })
  const all: Record<Item['kind'], Fact[]> = {
    profile: [field('Email', 'Profile Email'), link('Profile link', 'Profile Link'), field('Review date', 'Profile Review Date')],
    bm: [words('Verification', 'Verification Status'), field('System user ID', 'System User ID')],
    adAccount: [
      { label: 'Owner BM', value: ownerOf(data, item)?.name ?? '' },
      field('Currency', 'Currency'),
      field('Timezone', 'Timezone'),
      {
        label: 'Amount spent',
        value:
          record.fields['Amount Spent'] === undefined
            ? ''
            : `${Number(record.fields['Amount Spent']).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ${text(record, 'Currency')}`.trim(),
      },
      field('Account type', 'Account Type'),
      field('Disable reason', 'Disable Reason'),
    ],
    page: [
      { label: 'Fans', value: record.fields['Fan Count'] === undefined ? '' : Number(record.fields['Fan Count']).toLocaleString() },
      words('Verification', 'Verification Status'),
      link('Page link', 'Page Link'),
    ],
    pixel: [
      { label: 'Owner BM', value: ownerOf(data, item)?.name ?? '' },
      { label: 'Last fired', value: when(text(record, 'Last Fired Time')) || 'Never' },
      time('Created', 'Creation Time'),
    ],
  }
  return all[item.kind].filter((fact) => fact.value)
}

// only http(s) links are made clickable: these values are typed in by people
const safeHref = (href: string | undefined) => (href && /^https?:\/\//i.test(href) ? href : undefined)

function Details({ item, data, onClose, onSelect, onChanged, facebook, connect, syncRequest }: PanelProps & { item: Item }) {
  const { expire } = useAuth()
  const meta = KINDS[item.kind]
  const Icon = meta.icon
  // the action that is running, by name
  const [busy, setBusy] = useState<string>()
  const [notice, setNotice] = useState<Notice>()
  const [renaming, setRenaming] = useState(false)
  const [name, setName] = useState(item.name)
  const [confirmingMaster, setConfirmingMaster] = useState(false)
  // the AdsPower question before a login is stored from here, as the button at the top of the page asks it
  const [confirmingLogin, setConfirmingLogin] = useState(false)
  const [pasting, setPasting] = useState(false)
  const [pasted, setPasted] = useState('')
  // the stored system user token, while an admin has chosen to look at it
  const [revealed, setRevealed] = useState<string>()

  const hasToken = Boolean(item.record.fields.hasToken)
  const synced = when(text(item.record, meta.syncedField))

  // Runs one action and shows what came back. Facebook's own message is the
  // error text, so it is shown as it is.
  async function run(action: string, work: () => Promise<Notice>) {
    setBusy(action)
    setNotice(undefined)
    try {
      setNotice(await work())
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) expire()
      else setNotice({ tone: 'error', title: (err as Error).message })
    } finally {
      setBusy(undefined)
      // also after a failure: a rejected token is marked on the profile
      onChanged()
    }
  }

  const patch = (fields: Record<string, unknown>) => api(`/data/${meta.table}/${item.id}`, { method: 'PATCH', body: { fields } })
  const facebookPath = item.kind === 'profile' ? `/facebook/profiles/${item.id}` : `/facebook/business-managers/${item.id}`

  function rename(event: FormEvent) {
    event.preventDefault()
    void run('rename', async () => {
      await patch({ [meta.nameField]: name.trim() })
      setRenaming(false)
      return { tone: 'success', title: `Renamed to ${name.trim()}.` }
    })
  }

  // Hidden is one flag on the record: it takes the record off Infrastructure for everyone and deletes nothing
  const setHidden = (hidden: boolean): Promise<void> =>
    run('hide', async () => {
      await patch({ Hidden: hidden })
      return hidden
        ? {
            tone: 'success',
            title: 'Hidden from Infrastructure, for everyone.',
            lines: plain('Nothing was deleted, and it still shows on the other pages.', needsCheck(item) ? 'It stays on screen while it is on Check.' : 'To see it here again, turn on “Include dead, disabled and hidden”.'),
            undo: () => void setHidden(false),
          }
        : { tone: 'success', title: 'Shown again.', undo: () => void setHidden(true) }
    })
  const toggleHidden = () => setHidden(!item.hidden)

  const sync = () =>
    run('sync', async () => {
      const res = await api<{
        counts: { bms: number; pages: number; adAccounts: number; pixels: number; errors: number }
        log: { message: string; level: 'info' | 'success' | 'error' }[]
      }>(`${facebookPath}/sync`, { method: 'POST' })
      const { counts } = res
      return {
        tone: counts.errors ? 'error' : 'success',
        title: `${counts.errors ? 'Synced with errors' : 'Synced'}: ${counts.bms} Business Managers, ${counts.adAccounts} ad accounts, ${counts.pixels} pixels, ${counts.pages} pages.`,
        lines: res.log.map((entry) => ({ text: entry.message, bad: entry.level === 'error' })),
      }
    })

  // a sync asked for from the right-click menu runs once, here, so its result shows above
  const handledSync = useRef<number | undefined>(undefined)
  useEffect(() => {
    if (syncRequest === undefined || handledSync.current === syncRequest || item.kind !== 'profile' || !hasToken) return
    handledSync.current = syncRequest
    void sync()
    // only a new request starts a sync, not a reload of the lists
  }, [syncRequest])

  // One test in place of the old Check and Validate: is the token still good and until when (Facebook's answer is
  // saved on the profile), and whose it is.
  const testToken = () =>
    run('test', async () => {
      const valid = await api<{ isValid: boolean; expiresOn: string | null; scopes?: string[] }>(`${facebookPath}/token/validate`, { method: 'POST' })
      if (!valid.isValid) {
        return { tone: 'error', title: 'Facebook says this token is invalid or expired.', lines: plain('Add the token again from inside the profile’s AdsPower browser.') }
      }
      const who = await api<{ valid: boolean; name: string | null; fbUserId: string | null; error: string | null }>(`${facebookPath}/token/check`)
      const days = valid.expiresOn ? daysUntil(valid.expiresOn) : undefined
      return {
        tone: who.valid ? 'success' : 'error',
        title: who.valid ? `The token works. It belongs to ${who.name} (${who.fbUserId}).` : 'Facebook rejected this token.',
        lines: plain(
          valid.expiresOn ? `Good until ${valid.expiresOn}${days === undefined ? '' : ` (${days} days left)`}.` : 'It has no expiry date.',
          valid.scopes?.length ? `Permissions: ${valid.scopes.join(', ')}` : undefined,
          who.error,
        ),
      }
    })

  const refreshToken = () =>
    run('refresh', async () => {
      const res = await api<{ expiresOn: string; daysLeft: number }>(`${facebookPath}/token/refresh`, { method: 'POST' })
      return { tone: 'success', title: `Token refreshed. It expires on ${res.expiresOn} (${res.daysLeft} days).` }
    })

  const connectLogin = () =>
    run('connect', async () => {
      const res = await connect()
      // the login decides which profile gets the token, not the profile that is open
      if (res.profileId !== item.id) {
        return {
          tone: 'info',
          title: `That login is ${res.name} (${res.fbUserId}), not this profile.`,
          lines: plain(
            res.created ? 'A new profile was created for it and its token stored there.' : 'Its token was stored on the profile with that name or Facebook id.',
            'This profile was not changed.',
          ),
        }
      }
      return { tone: 'success', title: `Connected as ${res.name}. The token expires on ${res.tokenExpiresOn}.` }
    })

  const setMaster = () =>
    run('master', async () => {
      const fields = { 'Profile Record': [item.id] }
      if (data.masterRecordId) await api(`/data/master_profile/${data.masterRecordId}`, { method: 'PATCH', body: { fields } })
      else await api('/data/master_profile', { method: 'POST', body: { fields: { Name: 'Master Profile', ...fields } } })
      setConfirmingMaster(false)
      return { tone: 'success', title: `${item.name} is now the Master Profile.` }
    })

  const validateSystemToken = () =>
    run('validate', async () => {
      const res = await api<{ isValid: boolean }>(`${facebookPath}/system-user-token/validate`, { method: 'POST' })
      return res.isValid
        ? { tone: 'success', title: 'Facebook says the system user token is valid.' }
        : { tone: 'error', title: 'Facebook says the system user token is not valid.', lines: plain('Generate a new one, or paste one.') }
    })

  const revealSystemToken = () =>
    run('reveal', async () => {
      const res = await api<{ token: string }>(`${facebookPath}/system-user-token`)
      setRevealed(res.token)
      return { tone: 'info', title: 'The token is shown below. Every look is recorded in the audit log.' }
    })

  function saveSystemToken(event: FormEvent) {
    event.preventDefault()
    void run('paste', async () => {
      await api(`${facebookPath}/system-user-token`, { method: 'PUT', body: { token: pasted.trim() } })
      setPasted('')
      setPasting(false)
      return { tone: 'success', title: 'Facebook confirmed the token and it was saved.' }
    })
  }

  const generateSystemToken = () =>
    run('generate', async () => {
      const res = await api<{ result: string; systemUserId: string | null; systemUserName: string | null; message: string }>(
        `${facebookPath}/system-user-token/generate`,
        { method: 'POST' },
      )
      const who = res.systemUserName ?? res.systemUserId
      switch (res.result) {
        case 'success':
          return { tone: 'success', title: `System user token saved${who ? ` for ${who}` : ''}.` }
        case 'no_admin_profile':
          return {
            tone: 'error',
            title: 'No admin profile found.',
            lines: plain(res.message, 'Link and sync a profile that is an admin of this Business Manager and has a token, or paste a token made in Business Settings.'),
          }
        case 'cannot_create_system_user':
          return {
            tone: 'error',
            title: 'Facebook would not create a system user.',
            lines: plain(res.message, 'Create one in Business Settings under Users, System users, then generate again or paste its token.'),
          }
        case 'app_not_in_business':
          return {
            tone: 'error',
            title: 'The dashboard’s Facebook app is not added to this Business Manager.',
            lines: plain(res.message, 'Add the app in Business Settings under Accounts, Apps, then generate again.', who ? `System user: ${who}` : undefined),
          }
        default:
          return { tone: 'error', title: 'Facebook returned an error.', lines: plain(res.message) }
      }
    })

  const action = (id: string, label: string, working: string, icon: ReactNode, onClick: () => void, disabled = false) => (
    <button onClick={onClick} disabled={Boolean(busy) || disabled} className={button.secondary}>
      {icon}
      {busy === id ? working : label}
    </button>
  )

  const token = item.kind === 'profile' ? tokenState(item.record) : undefined
  const need = tokenNeed(item)
  // Add Profile Token with its AdsPower warning and question. It sits at the top when the token's state asks for
  // it (none stored, refused, running out) and under More when the token is fine.
  const addToken = (
    <div className="rounded-md border border-amber-200 bg-amber-50 p-2.5">
      <p className="text-xs font-medium text-amber-900">
        Only inside this profile’s own AdsPower browser. From any other browser the login of whoever is signed in to Facebook there gets stored instead.
      </p>
      {confirmingLogin ? (
        <div role="alertdialog" aria-label="AdsPower check" className="mt-2 rounded-md border border-amber-400 bg-white p-2.5 text-sm">
          <p>
            You are adding a Facebook login for <strong className="font-semibold">{item.name}</strong>. Is this page open in <strong className="font-semibold">{item.name}’s</strong> AdsPower
            browser, with Facebook signed in as {item.name}?
          </p>
          <div className="mt-2 flex flex-wrap gap-2">
            <button type="button" autoFocus onClick={() => setConfirmingLogin(false)} className={button.secondary}>
              Cancel
            </button>
            <button
              type="button"
              disabled={Boolean(busy)}
              onClick={() => {
                setConfirmingLogin(false)
                void connectLogin()
              }}
              className={button.primary}
            >
              Yes, continue as {item.name}
            </button>
          </div>
        </div>
      ) : (
        <div className="mt-2">
          <Tip label={facebook.problem ?? 'Asks first: only from inside this profile’s AdsPower browser'}>
            {action('connect', need === 'none' || need === 'retry' ? 'Add the token again' : 'Add Profile Token', 'Waiting for Facebook…', <LogIn className="size-4" />, () => setConfirmingLogin(true), !facebook.ready)}
          </Tip>
        </div>
      )}
    </div>
  )
  const isMaster = item.kind === 'profile' && data.masterProfileId === item.id
  const systemUserCreated = when(text(item.record, 'System User Created'))

  return (
    <>
      <header className="border-b border-neutral-200 px-5 py-4">
        <div className="flex items-start justify-between gap-3">
          <p className="flex items-center gap-1.5 text-xs font-medium tracking-wide text-neutral-500 uppercase">
            <Icon className="size-4" />
            {meta.label}
          </p>
          <Dialog.Close aria-label="Close" className={`${button.icon} -mt-1 -mr-2`}>
            <X className="size-4" />
          </Dialog.Close>
        </div>

        {renaming ? (
          <form onSubmit={rename} className="mt-2">
            {/* the title stays for screen readers while the name is being edited */}
            <Dialog.Title className="sr-only">{item.name}</Dialog.Title>
            <Label.Root htmlFor="infra-rename" className="text-sm font-medium">
              Name
            </Label.Root>
            <input id="infra-rename" autoFocus required value={name} onChange={(e) => setName(e.target.value)} className={`${input} mt-1.5`} />
            {item.kind === 'profile' && <p className="mt-1 text-xs text-neutral-500">A sync sets a profile’s name back to its name on Facebook.</p>}
            <div className="mt-2 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => {
                  setRenaming(false)
                  setName(item.name)
                }}
                className={button.secondary}
              >
                Cancel
              </button>
              <button type="submit" disabled={Boolean(busy) || !name.trim() || name.trim() === item.name} className={button.primary}>
                {busy === 'rename' ? 'Saving…' : 'Save'}
              </button>
            </div>
          </form>
        ) : (
          <div className="mt-1 flex items-center gap-1">
            <Dialog.Title className="min-w-0 truncate text-lg font-semibold">{item.name}</Dialog.Title>
            <Tip label="Rename">
              <button onClick={() => setRenaming(true)} aria-label="Rename" className={`${button.icon} shrink-0`}>
                <Pencil className="size-4" />
              </button>
            </Tip>
          </div>
        )}

        <p className="mt-1 flex items-center gap-1 text-sm text-neutral-600">
          {item.fbId ? (
            <>
              <span className="tabular-nums">{item.fbId}</span>
              <CopyButton value={item.fbId} label="Copy Facebook id" />
            </>
          ) : (
            'No Facebook id'
          )}
        </p>
        <div className="mt-2 flex flex-wrap gap-1">
          <ItemBadges data={data} item={item} />
        </div>
        <p className="mt-2 text-xs text-neutral-500">{synced ? `Last synced ${synced}` : 'Not synced yet'}</p>
      </header>

      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-5 py-4">
        {notice && (
          <div role={notice.tone === 'error' ? 'alert' : 'status'} className={`rounded-md px-3 py-2 text-sm ${NOTICE_TONES[notice.tone]}`}>
            <p className="font-medium wrap-break-word">{notice.title}</p>
            {notice.lines && notice.lines.length > 0 && (
              <ul className="mt-1 space-y-0.5 text-xs">
                {notice.lines.map((line, i) => (
                  <li key={i} className={`wrap-break-word ${line.bad ? 'font-medium text-red-800' : ''}`}>
                    {line.text}
                  </li>
                ))}
              </ul>
            )}
            {notice.undo && (
              <button type="button" onClick={notice.undo} disabled={Boolean(busy)} className="mt-1.5 text-xs font-semibold underline underline-offset-2">
                Undo
              </button>
            )}
          </div>
        )}

        {item.kind === 'profile' && token && (
          <div className="space-y-2" data-need={need}>
            <p className={`text-sm ${need === 'reconnect' ? 'font-medium text-red-700' : need === 'none' ? 'text-neutral-700' : 'font-medium text-amber-800'}`}>
              {need === 'retry' ? `The last sync failed, so this profile is on Check. The token is still marked good: test it, or sync again. ` : ''}
              {isDeadProfile(item)
                ? `Marked ${item.status}: it is not synced.`
                : need === 'add'
                  ? 'No Facebook token is stored yet, so nothing can be synced.'
                  : need === 'reconnect'
                    ? 'Facebook does not accept the stored token. Add it again from inside this profile’s AdsPower browser.'
                    : need === 'renew'
                      ? `${token.detail} Renew it now; if the date does not move, add the token again in AdsPower.`
                      : token.detail}
            </p>
            <div className="flex flex-wrap gap-2">
              {hasToken && !isDeadProfile(item) && (
                <Tip label="Reads this profile’s Business Managers, ad accounts, pixels and pages from Facebook again. Links Facebook no longer lists are removed; no record is deleted.">
                  {action('sync', 'Sync from Facebook', 'Syncing…', <RefreshCw className={`size-4 ${busy === 'sync' ? 'animate-spin' : ''}`} />, sync)}
                </Tip>
              )}
              {need === 'renew' && (
                <Tip label="Trades the stored token for a new long-lived one">{action('refresh', 'Renew token', 'Renewing…', <RefreshCw className="size-4" />, refreshToken)}</Tip>
              )}
              {need === 'retry' && (
                <Tip label="Asks Facebook if the token is still good, until when, and whose it is. Saves the answer.">
                  {action('test', 'Test token', 'Testing…', <ShieldCheck className="size-4" />, testToken)}
                </Tip>
              )}
              <Link to={`/profile-hub?profile=${item.id}`} className={button.secondary}>
                <IdCard className="size-4" />
                Open in Profile Hub
              </Link>
            </div>
            {/* the token button is here only when the token's state asks for it; otherwise it waits under More */}
            {need !== 'none' && need !== 'retry' && addToken}
          </div>
        )}

        {facts(data, item).length > 0 && (
          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-sm">
            {facts(data, item).map((fact) => (
              <div key={fact.label} className="col-span-2 grid grid-cols-subgrid">
                <dt className="text-neutral-500">{fact.label}</dt>
                <dd className="min-w-0 wrap-break-word">
                  {safeHref(fact.href) ? (
                    <a href={safeHref(fact.href)} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-blue-700 hover:underline">
                      Open <ExternalLink className="size-3.5" />
                    </a>
                  ) : (
                    fact.value
                  )}
                </dd>
              </div>
            ))}
          </dl>
        )}

        {item.kind === 'bm' && (
          <Fold title="System user token" hint={hasToken ? 'stored' : 'none stored'}>
            <p className="text-sm text-neutral-700">
              {hasToken ? `A token is stored${systemUserCreated ? `, saved ${systemUserCreated}` : ''}.` : 'No token is stored.'} It is only shown when asked for.
            </p>
            <div className="flex flex-wrap gap-2">
              {hasToken && (
                <Tip label="Asks Facebook if the stored token is valid. Changes nothing.">
                  {action('validate', 'Check', 'Checking…', <ShieldCheck className="size-4" />, validateSystemToken)}
                </Tip>
              )}
              {hasToken &&
                (revealed ? (
                  action('reveal', 'Hide token', 'Loading…', <EyeOff className="size-4" />, () => setRevealed(undefined))
                ) : (
                  <Tip label="Shows the stored token so it can be copied. The look is recorded.">
                    {action('reveal', 'Show token', 'Loading…', <Eye className="size-4" />, revealSystemToken)}
                  </Tip>
                ))}
              <Tip label="Finds or creates this Business Manager’s system user and stores a token for it">
                {action('generate', hasToken ? 'Generate again' : 'Generate', 'Generating…', <KeyRound className="size-4" />, generateSystemToken)}
              </Tip>
              {!pasting && action('paste', 'Paste a token', 'Saving…', <Pencil className="size-4" />, () => setPasting(true))}
            </div>
            {revealed && (
              <div className="flex items-start gap-2 rounded-md border border-neutral-200 bg-neutral-50 p-2">
                <code className="min-w-0 flex-1 text-xs break-all select-all">{revealed}</code>
                <CopyButton value={revealed} label="Copy token" />
              </div>
            )}
            {pasting && (
              <form onSubmit={saveSystemToken}>
                <Label.Root htmlFor="infra-system-token" className="text-sm font-medium">
                  System user token
                </Label.Root>
                {/* masked, never filled with the stored token, and cleared once saved */}
                <input
                  id="infra-system-token"
                  type="password"
                  autoComplete="off"
                  autoFocus
                  required
                  value={pasted}
                  onChange={(e) => setPasted(e.target.value)}
                  className={`${input} mt-1.5`}
                />
                <p className="mt-1 text-xs text-neutral-500">
                  Facebook is asked to confirm the token before it is saved{hasToken ? '. It replaces the stored one' : ''}.
                </p>
                <div className="mt-2 flex justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      setPasting(false)
                      setPasted('')
                    }}
                    className={button.secondary}
                  >
                    Cancel
                  </button>
                  <button type="submit" disabled={Boolean(busy) || !pasted.trim()} className={button.primary}>
                    {busy === 'paste' ? 'Checking with Facebook…' : 'Validate and save'}
                  </button>
                </div>
              </form>
            )}
          </Fold>
        )}

        {RELATED[item.kind].map((kind) => (
          <Related key={kind} data={data} item={item} kind={kind} onSelect={onSelect} />
        ))}

        {/* everything that is rarely needed, out of the way of a hurried press */}
        <Fold title="More">
          {item.kind === 'profile' && token && (
            <div className="space-y-2">
              <h4 className="text-xs font-semibold tracking-wide text-neutral-500 uppercase">Token</h4>
              <div className="flex flex-wrap gap-2">
                {need !== 'retry' && (
                  <Tip label="Asks Facebook if the token is still good, until when, and whose it is. Saves the answer.">
                    {action('test', 'Test token', 'Testing…', <ShieldCheck className="size-4" />, testToken, !hasToken)}
                  </Tip>
                )}
                {need !== 'renew' && (
                  <Tip label="Trades the stored token for a new long-lived one. This also happens by itself every 10 days.">
                    {action('refresh', 'Renew now', 'Renewing…', <RefreshCw className="size-4" />, refreshToken, !hasToken)}
                  </Tip>
                )}
              </div>
              {(need === 'none' || need === 'retry') && addToken}
            </div>
          )}
          {item.kind === 'profile' && (
            <div className="space-y-2">
              <h4 className="text-xs font-semibold tracking-wide text-neutral-500 uppercase">Master Profile</h4>
              {isMaster ? (
                <p className="text-sm text-neutral-700">This is the Master Profile. Scheduled actions, rules and anything not tied to a profile use its token.</p>
              ) : confirmingMaster ? (
                <div className="rounded-md bg-amber-50 px-3 py-2 text-sm text-amber-900">
                  <p>Scheduled actions and rules will run with this profile’s token from now on. Campaigns it cannot manage will fail.</p>
                  <div className="mt-2 flex gap-2">
                    <button onClick={setMaster} disabled={Boolean(busy)} className={button.primary}>
                      {busy === 'master' ? 'Saving…' : 'Make it the Master Profile'}
                    </button>
                    <button onClick={() => setConfirmingMaster(false)} className={button.secondary}>
                      Cancel
                    </button>
                  </div>
                </div>
              ) : (
                <>
                  {action('master', 'Set as Master Profile', 'Saving…', <Star className="size-4" />, () => setConfirmingMaster(true))}
                  {!hasToken && <p className="text-xs text-neutral-500">This profile has no token, so scheduled work would fail until one is connected.</p>}
                </>
              )}
            </div>
          )}
          <div className="space-y-1.5">
            <h4 className="text-xs font-semibold tracking-wide text-neutral-500 uppercase">{item.hidden ? 'Hidden' : 'Hide'}</h4>
            {action('hide', item.hidden ? 'Show again' : 'Hide from Infrastructure', 'Saving…', item.hidden ? <Eye className="size-4" /> : <EyeOff className="size-4" />, toggleHidden)}
            <p className="text-xs text-neutral-500">{item.hidden ? 'It is hidden from Infrastructure for everyone.' : 'Takes it off Infrastructure for everyone. Nothing is deleted, and it can be shown again.'}</p>
          </div>
        </Fold>
      </div>

      <footer className="flex items-center justify-end gap-2 border-t border-neutral-200 px-5 py-3">
        <button onClick={onClose} className={button.secondary}>
          Close
        </button>
      </footer>
    </>
  )
}
