import { ArrowLeft, Filter, Link2, RefreshCw, Search, Timer, UserRound } from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import { Link, useSearchParams } from 'react-router'
import { useAuth } from '../auth'
import { Cleanup } from '../components/emails/Cleanup'
import { MailboxList, ProviderBadge } from '../components/emails/MailboxList'
import { MessageList } from '../components/emails/MessageList'
import { PROVIDER_LABEL, type Mailbox, type Message, type MessagePage, type ProviderId, type ProviderInfo } from '../components/emails/model'
import { ConfirmButton, Reader } from '../components/emails/Reader'
import { Rules } from '../components/emails/Rules'
import { Suppliers } from '../components/emails/Suppliers'
import { profilesByEmail } from '../components/profile-hub/EmailStatus'
import { F } from '../components/profile-hub/model'
import { button, StatusBadge, Tip } from '../components/ui'
import { useRecords } from '../data'
import { api, ApiError } from '../lib/api'

// just enough of a profile to name it and know its addresses; no passwords
const PROFILE_FIELDS = [F.name, F.fbUid, F.uid, F.profileId, F.fbEmail, F.fbEmailSource, F.mailboxEmail, F.recoveryEmail, F.original].join(',')

// how often the open list checks for new emails
const REFRESH_MS = 30_000

// Every connected Outlook and Gmail mailbox in one inbox: the mailboxes on the
// left, their emails on the right. Emails are read live from Microsoft and
// Google; deleting moves them to the mailbox's own Deleted Items or Trash.
function Inbox() {
  const { expire } = useAuth()
  const [params, setParams] = useSearchParams()
  const selected = params.get('mailbox') ?? ''
  // the inbox rules, in place of the emails
  const rulesView = params.get('view') === 'rules'
  // the suppliers and their private links, in place of the emails
  const suppliersView = params.get('view') === 'suppliers'
  // the auto-delete rules, in place of the emails
  const cleanupView = params.get('view') === 'cleanup'
  const sideView = rulesView || suppliersView || cleanupView

  const [mailboxes, setMailboxes] = useState<Mailbox[]>()
  const [providers, setProviders] = useState<ProviderInfo[]>([])
  const [messages, setMessages] = useState<Message[]>()
  const [hasMore, setHasMore] = useState(false)
  const [failed, setFailed] = useState<MessagePage['failed']>([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string>()
  const [updated, setUpdated] = useState<Date>()
  // older pages are on screen, so the automatic refresh would throw them away
  const [loadedMore, setLoadedMore] = useState(false)
  const [loadingMore, setLoadingMore] = useState(false)

  // what is typed, and what the list is searched by
  const [draft, setDraft] = useState('')
  const [q, setQ] = useState('')
  const [open, setOpen] = useState<Message | null>(null)

  // the result of coming back from a mailbox sign-in
  const [notice, setNotice] = useState<{ tone: 'good' | 'bad'; text: string }>()
  const [adding, setAdding] = useState<ProviderId | null>(null)
  const [removing, setRemoving] = useState(false)
  // the mailbox a right-click asked to remove, until that is confirmed or cancelled
  const [toRemove, setToRemove] = useState<Mailbox | null>(null)
  // progress of a running clear, and how it ended
  const [clearing, setClearing] = useState<string>()
  const [cleared, setCleared] = useState<string>()
  const stopClear = useRef(false)
  // only the newest request's answer is shown
  const request = useRef(0)

  // which profile each mailbox belongs to; the page works the same while this loads or if it fails
  const profileList = useRecords('profiles', { fields: PROFILE_FIELDS })
  const profiles = useMemo(() => (profileList.records ? profilesByEmail(profileList.records) : undefined), [profileList.records])
  const profileNames = useMemo(() => new Map([...(profiles ?? [])].map(([address, owners]) => [address, owners.map((owner) => owner.name).join(', ')])), [profiles])

  const fail = useCallback(
    (err: Error, show: (message: string) => void) => (err instanceof ApiError && err.status === 401 ? expire() : show(err.message)),
    [expire],
  )

  const load = useCallback(
    (quiet = false) => {
      const mine = ++request.current
      if (!quiet) setLoading(true)
      const query = new URLSearchParams()
      if (selected) query.set('mailbox', selected)
      if (q) query.set('q', q)
      return api<MessagePage>(`/emails/messages?${query}`)
        .then((page) => {
          if (mine !== request.current) return
          setMailboxes(page.mailboxes)
          setMessages(page.messages)
          setHasMore(page.hasMore)
          setFailed(page.failed)
          setLoadedMore(false)
          setError(undefined)
          setUpdated(new Date())
        })
        .catch((err: Error) => mine === request.current && fail(err, setError))
        .finally(() => mine === request.current && setLoading(false))
    },
    [selected, q, fail],
  )

  // which kinds of mailbox can be added
  useEffect(() => {
    api<{ mailboxes: Mailbox[]; providers: ProviderInfo[] }>('/emails/mailboxes')
      .then((res) => {
        setProviders(res.providers)
        setMailboxes((current) => current ?? res.mailboxes)
      })
      .catch((err: Error) => fail(err, setError))
  }, [fail])

  useEffect(() => {
    setMessages(undefined)
    void load()
  }, [load])

  useEffect(() => {
    if (loadedMore || open || clearing || sideView) return
    const timer = setInterval(() => void load(true), REFRESH_MS)
    return () => clearInterval(timer)
  }, [load, loadedMore, open, clearing, sideView])

  // back from Microsoft or Google: say how it went, then tidy the address
  useEffect(() => {
    const connected = params.get('connected')
    const problem = params.get('connect_error')
    if (!connected && !problem) return
    setNotice(problem ? { tone: 'bad', text: `Mailbox not connected: ${problem}` } : { tone: 'good', text: `${connected} is connected.` })
    setParams(params.get('view') === 'rules' ? { view: 'rules' } : {}, { replace: true })
  }, [params, setParams])

  function choose(id: string) {
    setOpen(null)
    setCleared(undefined)
    setParams(id ? { mailbox: id } : {}, { replace: true })
  }

  function search(event: FormEvent) {
    event.preventDefault()
    setOpen(null)
    setQ(draft.trim())
  }

  function loadMore() {
    const last = messages?.at(-1)
    if (!last) return
    setLoadingMore(true)
    const query = new URLSearchParams({ before: String(last.date) })
    if (selected) query.set('mailbox', selected)
    api<MessagePage>(`/emails/messages?${query}`)
      .then((page) => {
        setMessages((current = []) => {
          const seen = new Set(current.map((message) => message.mailbox + message.id))
          return [...current, ...page.messages.filter((message) => !seen.has(message.mailbox + message.id))]
        })
        setHasMore(page.hasMore)
        setLoadedMore(true)
      })
      .catch((err: Error) => fail(err, setError))
      .finally(() => setLoadingMore(false))
  }

  // `hint` starts the sign-in page on that address
  function add(provider: ProviderId, hint?: string) {
    setAdding(provider)
    setNotice(undefined)
    api<{ url: string }>(`/emails/connect?${new URLSearchParams({ provider, ...(hint ? { hint } : {}), ...(rulesView ? { view: 'rules' } : {}) })}`, { method: 'POST' })
      .then((res) => window.location.assign(res.url))
      .catch((err: Error) => {
        setAdding(null)
        fail(err, (text) => setNotice({ tone: 'bad', text }))
      })
  }

  function remove(mailbox: Mailbox) {
    setRemoving(true)
    api(`/emails/remove?mailbox=${mailbox.id}`, { method: 'POST' })
      .then(() => {
        setNotice({ tone: 'good', text: `${mailbox.email} was removed.` })
        setMailboxes((current) => current?.filter((item) => item.id !== mailbox.id))
        choose('')
      })
      .catch((err: Error) => fail(err, (text) => setNotice({ tone: 'bad', text })))
      .finally(() => {
        setRemoving(false)
        setToRemove(null)
      })
  }

  // Moves every Inbox email to Deleted Items, a batch at a time, one mailbox after another
  async function clear(targets: Mailbox[]) {
    stopClear.current = false
    setCleared(undefined)
    let total = 0
    let ended = ''
    for (const [index, target] of targets.entries()) {
      for (let first = true; !ended; first = false) {
        if (stopClear.current) {
          ended = 'Stopped.'
          break
        }
        setClearing(`Clearing ${target.email}${targets.length > 1 ? ` (${index + 1} of ${targets.length})` : ''} · ${total.toLocaleString()} emails moved so far…`)
        try {
          const batch = await api<{ moved: number; error: string; done: boolean }>(`/emails/clear?mailbox=${target.id}${first ? '&first=1' : ''}`, { method: 'POST' })
          total += batch.moved
          if (batch.error && batch.moved === 0) ended = `Stopped on ${target.email}: ${batch.error}.`
          if (batch.done) break
        } catch (err) {
          if (err instanceof ApiError && err.status === 401) return expire()
          ended = `Stopped on ${target.email}: ${(err as Error).message}.`
        }
      }
      if (ended) break
    }
    setClearing(undefined)
    setCleared(`${ended || 'Done.'} ${total.toLocaleString()} emails moved to Deleted Items.`)
    void load()
  }

  const mailbox = mailboxes?.find((item) => item.id === selected)
  const clearTargets = selected ? (mailbox ? [mailbox] : []) : (mailboxes ?? []).filter((item) => item.ok)
  const broken = (mailboxes ?? []).filter((item) => !item.ok && (!selected || item.id === selected))
  const count = messages?.length ?? 0

  return (
    <>
      <div className="flex max-w-[1500px] flex-wrap items-start justify-between gap-4">
        <h1 className="text-2xl font-semibold tracking-tight">{rulesView ? 'Email rules' : suppliersView ? 'Email suppliers' : cleanupView ? 'Auto-delete rules' : 'Emails'}</h1>
        <div className="flex items-center gap-2">
          {sideView ? (
            <button type="button" onClick={() => setParams(selected ? { mailbox: selected } : {}, { replace: true })} className={button.secondary}>
              <ArrowLeft className="size-4" />
              Back to emails
            </button>
          ) : (
            <>
              <button type="button" onClick={() => setParams({ view: 'rules' }, { replace: true })} className={button.secondary}>
                <Filter className="size-4" />
                Rules
              </button>
              <button type="button" onClick={() => setParams({ view: 'cleanup' }, { replace: true })} className={button.secondary}>
                <Timer className="size-4" />
                Auto-delete
              </button>
              <button type="button" onClick={() => setParams({ view: 'suppliers' }, { replace: true })} className={button.secondary}>
                <Link2 className="size-4" />
                Suppliers
              </button>
              <Tip label="Refresh">
                <button onClick={() => void load()} disabled={loading} aria-label="Refresh" className={button.icon}>
                  <RefreshCw className={`size-4 ${loading ? 'animate-spin' : ''}`} />
                </button>
              </Tip>
            </>
          )}
        </div>
      </div>

      {suppliersView ? (
        <div className="mt-4">
          <Suppliers onExpired={expire} />
        </div>
      ) : cleanupView ? (
        <div className="mt-4">
          <Cleanup onExpired={expire} />
        </div>
      ) : rulesView ? (
        <div className="mt-4 space-y-3">
          {notice && (
            <p className={`max-w-[1100px] rounded-md px-3 py-2 text-sm ring-1 ring-inset ${notice.tone === 'good' ? 'bg-emerald-50 text-emerald-800 ring-emerald-600/20' : 'bg-red-50 text-red-800 ring-red-600/20'}`}>{notice.text}</p>
          )}
          <Rules onReconnect={add} reconnecting={adding !== null} onExpired={expire} />
        </div>
      ) : !mailboxes ? (
        <p className={`mt-6 text-sm ${error ? 'text-red-700' : 'text-neutral-500'}`}>{error ? `Could not load the mailboxes: ${error}` : 'Loading…'}</p>
      ) : (
        <div className="mt-4 flex max-w-[1500px] items-start gap-4">
          <div className="sticky top-6 h-[calc(100vh-7rem)]">
            <MailboxList mailboxes={mailboxes} providers={providers} value={selected} onValueChange={choose} onAdd={add} adding={adding} profiles={profiles} onRemove={setToRemove} />
          </div>

          <div className="min-w-0 flex-1 space-y-3">
            {notice && (
              <p className={`rounded-md px-3 py-2 text-sm ring-1 ring-inset ${notice.tone === 'good' ? 'bg-emerald-50 text-emerald-800 ring-emerald-600/20' : 'bg-red-50 text-red-800 ring-red-600/20'}`}>
                {notice.text}
              </p>
            )}

            {toRemove && (
              <div role="alertdialog" aria-label="Remove mailbox" className="flex flex-wrap items-center gap-3 rounded-md bg-red-50 px-3 py-2 text-sm text-red-800 ring-1 ring-red-600/20 ring-inset">
                <span className="min-w-0 flex-1">
                  Remove <span className="font-semibold">{toRemove.email}</span> from Emails? Its emails stay in the mailbox; it has to be signed in again to come back.
                </span>
                <button type="button" disabled={removing} onClick={() => setToRemove(null)} className={button.secondary}>
                  Cancel
                </button>
                <button type="button" disabled={removing} onClick={() => remove(toRemove)} className={`${button.primary} bg-red-600 hover:bg-red-700 focus-visible:outline-red-600`}>
                  {removing ? 'Removing…' : 'Remove mailbox'}
                </button>
              </div>
            )}

            {open ? (
              <Reader
                key={open.mailbox + open.id}
                message={open}
                onBack={() => setOpen(null)}
                onExpired={expire}
                onDeleted={(gone) => {
                  setMessages((current) => current?.filter((message) => !(message.mailbox === gone.mailbox && message.id === gone.id)))
                  setOpen(null)
                }}
              />
            ) : (
              <>
                <div className="flex flex-wrap items-center gap-3">
                  <form onSubmit={search} role="search" className="relative min-w-64 flex-1">
                    <Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-neutral-400" />
                    <input
                      type="search"
                      aria-label="Search emails"
                      placeholder={selected ? 'Search this mailbox' : 'Search all mailboxes'}
                      value={draft}
                      onChange={(e) => {
                        setDraft(e.target.value)
                        // clearing the box brings the full list back
                        if (!e.target.value) setQ('')
                      }}
                      className="block h-9 w-full rounded-md border border-neutral-300 bg-white pr-3 pl-8 text-sm outline-none placeholder:text-neutral-400 focus:border-blue-700 focus:ring-1 focus:ring-blue-700"
                    />
                  </form>
                  {clearing ? (
                    <button type="button" onClick={() => (stopClear.current = true)} className={`${button.secondary} text-red-700`}>
                      Stop
                    </button>
                  ) : (
                    clearTargets.length > 0 && (
                      <ConfirmButton
                        label={selected ? 'Clear inbox' : 'Clear all inboxes'}
                        confirmLabel={selected ? 'Click again to clear this inbox' : `Click again to clear all ${clearTargets.length} inboxes`}
                        busyLabel="Clearing…"
                        busy={false}
                        onConfirm={() => void clear(clearTargets)}
                      />
                    )
                  )}
                </div>

                {/* the open mailbox: what it is, whether its login still works, and the way to drop it */}
                {mailbox && (
                  <div className="flex flex-wrap items-center gap-2.5 rounded-lg border border-neutral-200 bg-white px-3 py-2">
                    <ProviderBadge provider={mailbox.provider} />
                    <span className="min-w-0 truncate text-sm font-medium">{mailbox.email}</span>
                    <StatusBadge status={mailbox.ok ? 'Active' : 'Error'} />
                    {mailbox.addedBy && <span className="rounded-md bg-violet-50 px-1.5 py-0.5 text-xs font-medium text-violet-800 ring-1 ring-violet-600/20 ring-inset">Added by {mailbox.addedBy}</span>}
                    {profiles &&
                      ((profiles.get(mailbox.email.toLowerCase()) ?? []).length ? (
                        (profiles.get(mailbox.email.toLowerCase()) ?? []).map((owner) => (
                          <Link key={owner.id} to={`/profile-hub?profile=${owner.id}`} className="inline-flex items-center gap-1 rounded-md bg-neutral-100 px-1.5 py-0.5 text-xs font-medium text-neutral-700 hover:bg-neutral-200 hover:text-neutral-900">
                            <UserRound className="size-3" />
                            {owner.name}
                          </Link>
                        ))
                      ) : (
                        <span className="text-xs text-neutral-400 italic">No profile uses this address</span>
                      ))}
                    <span className="ml-auto flex items-center gap-2">
                      {!mailbox.ok && (
                        <button type="button" onClick={() => add(mailbox.provider)} disabled={adding !== null} className={button.primary}>
                          Reconnect
                        </button>
                      )}
                    </span>
                  </div>
                )}

                {(clearing || cleared) && <p className="text-sm text-neutral-600">{clearing ?? cleared}</p>}
                {broken.map((item) => (
                  <p key={item.id} className="rounded-md bg-amber-50 px-3 py-2 text-sm text-amber-800 ring-1 ring-amber-600/20 ring-inset">
                    {item.email} needs reconnecting: its {PROVIDER_LABEL[item.provider]} sign-in has ended. Open it and press Reconnect.
                  </p>
                ))}
                {failed.map((item) => (
                  <p key={item.email} className="rounded-md bg-amber-50 px-3 py-2 text-sm text-amber-800 ring-1 ring-amber-600/20 ring-inset">
                    {item.email} could not be loaded: {item.error}
                  </p>
                ))}

                {error ? (
                  <p className="text-sm text-red-700">Could not load the emails: {error}</p>
                ) : !messages ? (
                  <p className="text-sm text-neutral-500">Loading…</p>
                ) : count === 0 ? (
                  <p className="rounded-lg border border-dashed border-neutral-300 px-4 py-16 text-center text-sm text-neutral-500">
                    {mailboxes.length === 0
                      ? 'No mailboxes connected yet. Add an Outlook or Gmail mailbox with + and its emails show here.'
                      : q
                        ? 'No emails match that search.'
                        : `No emails here. ${selected ? 'This mailbox has' : 'The connected mailboxes have'} nothing outside Deleted Items.`}
                  </p>
                ) : (
                  <>
                    <p className="text-xs text-neutral-500">
                      <span className="tabular-nums">{count.toLocaleString()}</span> {count === 1 ? 'email' : 'emails'}
                      {q ? ' found' : ''}
                      {loadedMore ? ' · refresh for the newest' : updated ? ` · updated ${updated.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}` : ''}
                    </p>
                    <MessageList messages={messages} showMailbox={!selected && mailboxes.length > 1} profileNames={profileNames} onOpen={setOpen} />
                    {hasMore && (
                      <div className="flex justify-center">
                        <button type="button" onClick={loadMore} disabled={loadingMore} className={button.secondary}>
                          {loadingMore ? 'Loading…' : 'Load older emails'}
                        </button>
                      </div>
                    )}
                  </>
                )}
              </>
            )}
          </div>
        </div>
      )}
    </>
  )
}

// Mailboxes hold Facebook login codes and password resets, so only admins get in
export function Emails() {
  const { user } = useAuth()
  if (user?.role !== 'admin') {
    return (
      <>
        <h1 className="text-2xl font-semibold tracking-tight">Emails</h1>
        <p className="mt-6 rounded-lg border border-dashed border-neutral-300 px-4 py-10 text-center text-sm text-neutral-500">Emails is for admins only.</p>
      </>
    )
  }
  return <Inbox />
}
