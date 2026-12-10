import { useCallback, useEffect, useState } from 'react'
import { useParams, useSearchParams } from 'react-router'
import { ProviderBadge } from '../components/emails/MailboxList'
import type { ProviderId, ProviderInfo } from '../components/emails/model'
import { button } from '../components/ui'
import { api, ApiError } from '../lib/api'

interface Page {
  name: string
  mailboxes: { email: string; provider: ProviderId; ok: boolean }[]
  providers: ProviderInfo[]
}

// A supplier's own page, opened by their private link and needing no login.
// They sign mailboxes in here; all it ever shows is the addresses they added.
export function SupplierConnect() {
  const { key = '' } = useParams()
  const [params, setParams] = useSearchParams()
  const [page, setPage] = useState<Page>()
  // the link is wrong or has been switched off
  const [closed, setClosed] = useState(false)
  const [error, setError] = useState<string>()
  const [notice, setNotice] = useState<{ tone: 'good' | 'bad'; text: string }>()
  const [adding, setAdding] = useState<ProviderId | null>(null)

  const load = useCallback(
    () =>
      api<Page>(`/connect/${encodeURIComponent(key)}`)
        .then(setPage)
        .catch((err: Error) => (err instanceof ApiError && err.status === 404 ? setClosed(true) : setError(err.message))),
    [key],
  )

  useEffect(() => {
    document.title = 'Connect mailboxes'
    void load()
  }, [load])

  // back from Microsoft or Google: say how it went, then tidy the address
  useEffect(() => {
    const connected = params.get('connected')
    const problem = params.get('connect_error')
    if (!connected && !problem) return
    setNotice(problem ? { tone: 'bad', text: `Not connected: ${problem}` } : { tone: 'good', text: `${connected} is connected. You can add the next one.` })
    setParams({}, { replace: true })
  }, [params, setParams])

  function add(provider: ProviderId, hint?: string) {
    setAdding(provider)
    setNotice(undefined)
    api<{ url: string }>(`/connect/${encodeURIComponent(key)}/add?${new URLSearchParams({ provider, ...(hint ? { hint } : {}) })}`, { method: 'POST' })
      .then((res) => window.location.assign(res.url))
      .catch((err: Error) => {
        setAdding(null)
        setNotice({ tone: 'bad', text: err.message })
      })
  }

  if (closed) {
    return (
      <main className="mx-auto max-w-xl px-4 py-16 text-center">
        <h1 className="text-xl font-semibold tracking-tight">This link is not active</h1>
        <p className="mt-2 text-sm text-neutral-600">Ask the person who sent it to you for a new one.</p>
      </main>
    )
  }
  if (!page) return <p className={`p-8 text-sm ${error ? 'text-red-700' : 'text-neutral-500'}`}>{error ? `Could not load this page: ${error}` : 'Loading…'}</p>

  const broken = page.mailboxes.filter((mailbox) => !mailbox.ok).length

  return (
    <main className="mx-auto max-w-2xl px-4 py-10">
      <h1 className="text-2xl font-semibold tracking-tight">Connect mailboxes</h1>
      <p className="mt-1 text-sm text-neutral-600">
        {page.name}, add each mailbox here. You sign in on Outlook's or Gmail's own page and click Allow. Your password is never typed on this page.
      </p>

      {notice && (
        <p className={`mt-4 rounded-md px-3 py-2 text-sm ring-1 ring-inset ${notice.tone === 'good' ? 'bg-emerald-50 text-emerald-800 ring-emerald-600/20' : 'bg-red-50 text-red-800 ring-red-600/20'}`}>
          {notice.text}
        </p>
      )}

      <div className="mt-5 rounded-lg border border-neutral-200 bg-white p-4">
        <p className="text-sm font-semibold">Add a mailbox</p>
        <div className="mt-3 flex flex-wrap gap-2">
          {page.providers.map((provider) => (
            <button key={provider.id} type="button" disabled={!provider.ready || adding !== null} onClick={() => add(provider.id)} className={button.primary}>
              {adding === provider.id ? 'Opening…' : `Add ${provider.label} mailbox`}
              {provider.ready ? '' : ' (not available yet)'}
            </button>
          ))}
        </div>
        <ol className="mt-4 list-decimal space-y-1 pl-5 text-xs text-neutral-600">
          <li>Press the button for the kind of mailbox.</li>
          <li>Sign in to that mailbox. If another mailbox is already signed in, choose "Use another account".</li>
          <li>Click Allow or Accept. You come back here and the mailbox shows in the list below.</li>
          <li>Do the same for the next mailbox.</li>
        </ol>
      </div>

      <div className="mt-6">
        <p className="text-[11px] font-semibold tracking-wider text-neutral-500 uppercase">
          Mailboxes you have added · {page.mailboxes.length}
          {broken > 0 ? ` · ${broken} to sign in again` : ''}
        </p>
        {page.mailboxes.length === 0 ? (
          <p className="mt-2 rounded-lg border border-dashed border-neutral-300 px-4 py-10 text-center text-sm text-neutral-500">None yet.</p>
        ) : (
          <div className="mt-2 divide-y divide-neutral-200 rounded-lg border border-neutral-200 bg-white">
            {page.mailboxes.map((mailbox) => (
              <div key={mailbox.provider + mailbox.email} className="flex items-center gap-2.5 px-3 py-2 text-sm">
                <ProviderBadge provider={mailbox.provider} />
                <span className="min-w-0 flex-1 truncate">{mailbox.email}</span>
                {mailbox.ok ? (
                  <span className="inline-flex shrink-0 items-center gap-1.5 rounded-md bg-emerald-50 px-2 py-0.5 text-xs font-medium text-emerald-800 ring-1 ring-emerald-600/20 ring-inset">
                    <span className="size-1.5 rounded-full bg-emerald-500" />
                    Connected
                  </span>
                ) : (
                  <button type="button" disabled={adding !== null} onClick={() => add(mailbox.provider, mailbox.email)} className={`${button.secondary} h-7 px-2 text-xs`}>
                    Sign in again
                  </button>
                )}
              </div>
            ))}
          </div>
        )}
      </div>
    </main>
  )
}
