import { RefreshCw } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import { useSearchParams } from 'react-router'
import { useAuth } from '../auth'
import type { Mailbox, ProviderId, ProviderInfo } from '../components/emails/model'
import { AddProfile } from '../components/profile-hub/AddProfile'
import { indexMailboxes } from '../components/profile-hub/EmailStatus'
import { displayName, F, LIST_FIELDS, uidOf, type Received } from '../components/profile-hub/model'
import { ProfileList } from '../components/profile-hub/ProfileList'
import { ProfilePane, type Draft } from '../components/profile-hub/ProfilePane'
import { button, Tip } from '../components/ui'
import { useRecords } from '../data'
import { api, ApiError, text, type ApiRecord } from '../lib/api'

const names = (records: ApiRecord[] | undefined, field: string) => new Map((records ?? []).map((record) => [record.id, text(record, field)]))

// Every Facebook profile: what it arrived with, what it uses now, and how far
// it is from live. The list on the left, one profile on the right.
function Hub() {
  const { expire } = useAuth()
  const [params, setParams] = useSearchParams()
  const selectedId = params.get('profile') ?? ''
  const adding = params.get('add') === '1'
  // narrow screens show the list or the open profile, one at a time: true while the list is looked at with a profile (or the Add form) still open underneath
  const [browsing, setBrowsing] = useState(false)

  const list = useRecords('profiles', { fields: LIST_FIELDS.join(',') })
  const bms = useRecords('business_managers', { fields: 'BM Name' })
  const pages = useRecords('pages', { fields: 'Page Name' })

  // full records, by id: loaded when a profile is opened and replaced by every save
  const [details, setDetails] = useState<Record<string, ApiRecord>>({})
  const [detailError, setDetailError] = useState<string>()
  const [version, setVersion] = useState(0)
  // unsaved edits per profile, kept while another profile is looked at
  const [drafts, setDrafts] = useState<Record<string, Draft>>({})
  // the same for blank Received values being typed in
  const [receivedDrafts, setReceivedDrafts] = useState<Record<string, Received>>({})
  // profiles whose Received values are being saved right now: their boxes stay locked until the answer is in
  const [receivedSaving, setReceivedSaving] = useState<Set<string>>(new Set())
  // Add profile holds something typed or pasted: leaving it asks first
  const [addDirty, setAddDirty] = useState(false)
  const leaveAdd = () => !adding || !addDirty || window.confirm('Leave Add profile? What you typed or pasted there is not saved.')

  // the Emails page's mailboxes, so each profile can show whether its email is connected there
  const [mailboxes, setMailboxes] = useState<Mailbox[]>()
  const [providers, setProviders] = useState<ProviderInfo[]>([])
  const [connecting, setConnecting] = useState(false)
  const [notice, setNotice] = useState<{ tone: 'good' | 'bad'; text: string }>()
  const mailboxIndex = useMemo(() => (mailboxes ? indexMailboxes(mailboxes) : undefined), [mailboxes])

  useEffect(() => {
    let stale = false
    api<{ mailboxes: Mailbox[]; providers: ProviderInfo[] }>('/emails/mailboxes')
      .then((res) => {
        if (stale) return
        setMailboxes(res.mailboxes)
        setProviders(res.providers)
      })
      // the hub works without it; the email states are just left out
      .catch((err: Error) => err instanceof ApiError && err.status === 401 && expire())
    return () => {
      stale = true
    }
  }, [version, expire])

  // back from a mailbox sign-in that was started on a profile: say how it went, then tidy the address
  useEffect(() => {
    const connected = params.get('connected')
    const problem = params.get('connect_error')
    if (!connected && !problem) return
    const expected = params.get('expected')
    setNotice(
      problem
        ? { tone: 'bad', text: `Mailbox not connected: ${problem}` }
        : expected
          ? { tone: 'bad', text: `${connected} was signed in and is now on the Emails page, but this profile's email is ${expected}. Sign in to ${expected} to connect it.` }
          : { tone: 'good', text: `${connected} is connected.` },
    )
    setParams(selectedId ? { profile: selectedId } : {}, { replace: true })
  }, [params, setParams, selectedId])

  function connect(address: string, provider: ProviderId) {
    setConnecting(true)
    setNotice(undefined)
    const query = new URLSearchParams({ provider, hint: address })
    if (selectedId) query.set('profile', selectedId)
    api<{ url: string }>(`/emails/connect?${query}`, { method: 'POST' })
      .then((res) => window.location.assign(res.url))
      .catch((err: Error) => {
        setConnecting(false)
        if (err instanceof ApiError && err.status === 401) expire()
        else setNotice({ tone: 'bad', text: err.message })
      })
  }

  // suppliers who have a mailbox link on the Emails page; offered as tags beside the names already in use
  const [linkSuppliers, setLinkSuppliers] = useState<string[]>([])
  useEffect(() => {
    api<{ suppliers: { name: string }[] }>('/emails/suppliers')
      .then((res) => setLinkSuppliers(res.suppliers.map((supplier) => supplier.name)))
      .catch(() => undefined)
  }, [version])

  useEffect(() => {
    if (!selectedId) return
    let stale = false
    setDetailError(undefined)
    api<ApiRecord>(`/data/profiles/${selectedId}`)
      .then((record) => !stale && setDetails((current) => ({ ...current, [selectedId]: record })))
      .catch((err: Error) => {
        if (stale) return
        if (err instanceof ApiError && err.status === 401) expire()
        else setDetailError(err.message)
      })
    return () => {
      stale = true
    }
  }, [selectedId, version, expire])

  const unsaved = useMemo(
    () => new Set([...Object.keys(drafts).filter((id) => Object.keys(drafts[id]).length > 0), ...Object.keys(receivedDrafts).filter((id) => Object.values(receivedDrafts[id]).some((value) => value?.trim()))]),
    [drafts, receivedDrafts],
  )

  // leaving the page would drop edits that only exist here
  useEffect(() => {
    if (unsaved.size === 0) return
    const warn = (event: BeforeUnloadEvent) => event.preventDefault()
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [unsaved])

  // a save answers with the whole record, so the list's state follows without a reload
  const records = useMemo(() => (list.records ?? []).map((record) => details[record.id] ?? record), [list.records, details])
  const linkNames = useMemo(
    () => ({ 'Linked BM': names(bms.records, 'BM Name'), 'Linked Pages': names(pages.records, 'Page Name') }),
    [bms.records, pages.records],
  )

  const supplierNames = useMemo(
    () => [...new Set([...linkSuppliers, ...records.map((item) => text(item, F.supplier))].filter(Boolean))].sort((a, b) => a.localeCompare(b)),
    [linkSuppliers, records],
  )

  const record = selectedId ? details[selectedId] : undefined
  const stored = (saved: ApiRecord) => setDetails((current) => ({ ...current, [saved.id]: saved }))
  function removed(id: string) {
    setDetails((current) => Object.fromEntries(Object.entries(current).filter(([key]) => key !== id)))
    setDrafts((current) => Object.fromEntries(Object.entries(current).filter(([key]) => key !== id)))
    setReceivedDrafts((current) => Object.fromEntries(Object.entries(current).filter(([key]) => key !== id)))
    setParams({}, { replace: true })
    list.reload()
  }

  // The other records the open one could be merged with: the ones that look like the same person first
  // (same name, or the same UID), then the rest by name.
  const others = useMemo(() => {
    const plain = (value: string) => value.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '')
    // the real Facebook UID a profile arrived with (a number of eight digits or more, as the server asks); the
    // app's own id for it is a different number and proves nothing
    const realUid = (item: ApiRecord) => [text(item, F.fbUid), text(item, F.uid)].map((value) => value.trim()).find((value) => /^\d{8,}$/.test(value)) ?? ''
    const open = records.find((item) => item.id === selectedId)
    const match = (item: ApiRecord) =>
      !open
        ? undefined
        : realUid(item) !== '' && realUid(item) === realUid(open)
          ? ('uid' as const)
          : plain(text(item, F.name)) !== '' && plain(text(item, F.name)) === plain(text(open, F.name))
            ? ('name' as const)
            : undefined
    const rank = (item: ApiRecord) => (match(item) === 'uid' ? 2 : match(item) === 'name' ? 1 : 0)
    return records
      .filter((item) => item.id !== selectedId)
      .sort((a, b) => rank(b) - rank(a) || displayName(a).localeCompare(displayName(b)))
      .map((item) => ({ id: item.id, label: displayName(item), detail: realUid(item) ? `UID ${realUid(item)}` : text(item, F.profileId) ? `App id ${text(item, F.profileId)}` : 'no UID', match: match(item) }))
  }, [records, selectedId])

  // after a merge: the removed record is dropped here, the kept one is read again and opened
  function merged(kept: string, removed: string) {
    setDetails((current) => Object.fromEntries(Object.entries(current).filter(([key]) => key !== removed && key !== kept)))
    setDrafts((current) => Object.fromEntries(Object.entries(current).filter(([key]) => key !== removed)))
    setReceivedDrafts((current) => Object.fromEntries(Object.entries(current).filter(([key]) => key !== removed)))
    setNotice({ tone: 'good', text: 'Merged: one record now holds everything, and the other is gone.' })
    setParams({ profile: kept }, { replace: true })
    setVersion((v) => v + 1)
    list.reload()
  }

  function refresh() {
    setDetails({})
    setVersion((v) => v + 1)
    list.reload()
    bms.reload()
    pages.reload()
  }

  return (
    <>
      <div className="flex max-w-[1500px] flex-wrap items-start justify-between gap-4">
        <h1 className="text-2xl font-semibold tracking-tight">Profile Hub</h1>
        <Tip label="Refresh">
          <button onClick={refresh} disabled={list.loading} aria-label="Refresh" className={button.icon}>
            <RefreshCw className={`size-4 ${list.loading ? 'animate-spin' : ''}`} />
          </button>
        </Tip>
      </div>

      {list.error ? (
        <p className="mt-6 text-sm text-red-700">Could not load profiles: {list.error}</p>
      ) : !list.records ? (
        <p className="mt-6 text-sm text-neutral-500">Loading…</p>
      ) : (
        <>
        {notice && (
          <p className={`mt-4 max-w-[1500px] rounded-md px-3 py-2 text-sm ring-1 ring-inset ${notice.tone === 'good' ? 'bg-emerald-50 text-emerald-800 ring-emerald-600/20' : 'bg-red-50 text-red-800 ring-red-600/20'}`}>
            {notice.text}
          </p>
        )}
        {/* side by side on a wide screen; on a narrow one the list, or the open profile with a way back */}
        <div className="mt-4 flex max-w-[1500px] items-start gap-4">
          <div className={`sticky top-6 h-[calc(100vh-7rem)] ${(selectedId || adding) && !browsing ? 'hidden lg:block' : 'w-full lg:w-auto'}`}>
            <ProfileList
              records={records}
              value={adding ? '' : selectedId}
              onValueChange={(id) => {
                if (!leaveAdd()) return
                setAddDirty(false)
                setBrowsing(false)
                setParams({ profile: id }, { replace: true })
              }}
              onAdd={() => {
                setBrowsing(false)
                setParams({ add: '1' }, { replace: true })
              }}
              unsaved={unsaved}
              mailboxes={mailboxIndex}
            />
          </div>

          {/* hidden, not closed, while the list is looked at: unsaved typing in the profile or the Add form stays */}
          <div className={`min-w-0 flex-1 max-lg:overflow-x-auto ${(selectedId || adding) && !browsing ? '' : 'hidden lg:block'}`}>
          <button type="button" onClick={() => setBrowsing(true)} className={`${button.secondary} mb-3 lg:hidden`}>
            ← All profiles
          </button>
          {adding ? (
            <AddProfile
              existing={records}
              onDirty={setAddDirty}
              onOpen={(id) => setParams({ profile: id }, { replace: true })}
              onClose={() => setParams(selectedId ? { profile: selectedId } : {}, { replace: true })}
              onCreated={(id) => {
                list.reload()
                setParams({ profile: id }, { replace: true })
              }}
            />
          ) : !selectedId ? (
            <p className="flex-1 rounded-lg border border-dashed border-neutral-300 px-4 py-16 text-center text-sm text-neutral-500">Choose a profile, or add one with +.</p>
          ) : !record ? (
            <p className={`flex-1 text-sm ${detailError ? 'text-red-700' : 'text-neutral-500'}`}>{detailError ? `Could not load this profile: ${detailError}` : 'Loading…'}</p>
          ) : (
            <ProfilePane
              // per-profile UI state (name editing) does not carry over
              key={record.id}
              record={record}
              draft={drafts[record.id] ?? {}}
              onDraft={(update) => setDrafts((current) => ({ ...current, [record.id]: update(current[record.id] ?? {}) }))}
              receivedDraft={receivedDrafts[record.id] ?? {}}
              receivedSaving={receivedSaving.has(record.id)}
              onReceivedSaving={(saving) =>
                setReceivedSaving((current) => {
                  const next = new Set(current)
                  if (saving) next.add(record.id)
                  else next.delete(record.id)
                  return next
                })
              }
              onReceivedDraft={(update) => setReceivedDrafts((current) => ({ ...current, [record.id]: update(current[record.id] ?? {}) }))}
              onSaved={stored}
              onDeleted={removed}
              linkNames={linkNames}
              mailboxes={mailboxIndex}
              providers={providers}
              onConnect={connect}
              connecting={connecting}
              suppliers={supplierNames}
              others={others}
              unsaved={unsaved}
              onMerged={merged}
              onRefresh={() => {
                setVersion((v) => v + 1)
                list.reload()
              }}
            />
          )}
          </div>
        </div>
        </>
      )}
    </>
  )
}

// Passwords, 2FA secrets and recovery codes are only ever sent to admins
export function ProfileHub() {
  const { user } = useAuth()
  if (user?.role !== 'admin') {
    return (
      <>
        <h1 className="text-2xl font-semibold tracking-tight">Profile Hub</h1>
        <p className="mt-6 rounded-lg border border-dashed border-neutral-300 px-4 py-10 text-center text-sm text-neutral-500">
          Profile Hub is for admins only.
        </p>
      </>
    )
  }
  return <Hub />
}
