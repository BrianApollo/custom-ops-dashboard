import { KeyRound, LogIn, RefreshCcw, RefreshCw, Search, TriangleAlert, X } from 'lucide-react'
import { Label, Switch, ToggleGroup } from 'radix-ui'
import { useEffect, useMemo, useRef, useState } from 'react'
import { Link } from 'react-router'
import { useAuth } from '../auth'
import { DetailsPanel } from '../components/infrastructure/DetailsPanel'
import { ItemActionsProvider, type ItemActions } from '../components/infrastructure/ItemMenu'
import { useFacebookLogin, type ConnectResult, type SystemUserConnectResult } from '../components/infrastructure/facebookLogin'
import { Map as InfrastructureMap } from '../components/infrastructure/Map'
import { ProfileRoles } from '../components/infrastructure/MasterProfile'
import { sectionOf } from '../components/fb-setup/model'
import { attentionOf, buildTree, isDeadProfile, isLive, itemKey, needsCheck, KINDS, relatedKeys, useInfrastructure, type Item, type Kind } from '../components/infrastructure/model'
import { Tree } from '../components/infrastructure/Tree'
import { button, Tip } from '../components/ui'
import { MergeDialog } from '../components/profile-hub/MergeDialog'
import { api, ApiError, text } from '../lib/api'

const LISTS: { kind: Kind; list: 'profiles' | 'bms' | 'adAccounts' | 'pages' | 'pixels' }[] = [
  { kind: 'profile', list: 'profiles' },
  { kind: 'bm', list: 'bms' },
  { kind: 'adAccount', list: 'adAccounts' },
  { kind: 'page', list: 'pages' },
  { kind: 'pixel', list: 'pixels' },
]

const VIEW_KEY = 'ops.infrastructure.view'

interface SyncCounts {
  bms: number
  pages: number
  adAccounts: number
  pixels: number
  errors: number
}

// one profile's outcome in a Sync all run
interface SyncAllResult {
  key: string
  name: string
  ok: boolean
  detail: string
}

interface SyncAllState {
  total: number
  results: SyncAllResult[]
  // the profile being synced now; empty once the run has ended
  current?: string
  stopped?: boolean
}

// The Facebook routes and these tables answer admins only, so nobody else is shown the page
export function Infrastructure() {
  const { user } = useAuth()
  if (user?.role !== 'admin') {
    return (
      <>
        <h1 className="text-2xl font-semibold tracking-tight">Infrastructure</h1>
        <p className="mt-6 rounded-lg border border-dashed border-neutral-300 px-4 py-10 text-center text-sm text-neutral-500">
          Infrastructure is for admins only.
        </p>
      </>
    )
  }
  return <AdminInfrastructure />
}

function AdminInfrastructure() {
  const { expire } = useAuth()
  const { data, error, loading, reload } = useInfrastructure()
  const facebook = useFacebookLogin()
  const [search, setSearch] = useState('')
  // customer service only cares what is live: dead profiles, disabled ad accounts and hidden records are behind this
  const [showAll, setShowAll] = useState(false)
  // the token buttons only make sense inside the profile's AdsPower browser; a click asks first
  const [adsPowerAsk, setAdsPowerAsk] = useState<'profile' | 'bm'>()
  // the picture of everything and its links, or the nested list; the choice is remembered
  // the view last chosen; on a narrow screen with nothing chosen yet the list, because the map needs width
  const [view, setView] = useState(() => (localStorage.getItem(VIEW_KEY) ?? (window.innerWidth < 768 ? 'list' : 'map')) === 'list' ? 'list' : 'map')
  // a click focuses a record: only it and what it is connected to stay on screen
  // `?focus=profile:rec…` (the link from Profile Hub) arrives with that record focused and its details open
  const [arrive] = useState(() => new URLSearchParams(window.location.search).get('focus') ?? undefined)
  const [focusKey, setFocusKey] = useState<string | undefined>(arrive)
  // a record made by Add Profile Token that may be a hub entry's twin: which hub entry to merge it with
  const [mergeWith, setMergeWith] = useState<string>()
  // the record opened with More info, in the sidebar
  const [detailsKey, setDetailsKey] = useState<string | undefined>(arrive)
  // bumped by the menu's Sync, which the sidebar then runs
  const [syncRequest, setSyncRequest] = useState<number>()
  const [actionError, setActionError] = useState<string>()
  // the record just hidden or shown again from the right-click menu, so it can be said and undone
  const [hiddenNote, setHiddenNote] = useState<{ key: string; name: string; hidden: boolean }>()
  const [connecting, setConnecting] = useState(false)
  const [connected, setConnected] = useState<{ result?: ConnectResult; error?: string }>()
  const [connectingSystemUser, setConnectingSystemUser] = useState(false)
  const [systemUser, setSystemUser] = useState<{ result?: SystemUserConnectResult; error?: string }>()
  const [syncAll, setSyncAll] = useState<SyncAllState>()
  const stopSyncAll = useRef(false)
  const syncingAll = syncAll?.current !== undefined

  const focused = focusKey ? data?.byKey.get(focusKey) : undefined
  // What is waiting for someone (the strip at the top). Pressing one of its counts shows just those records and
  // what they are connected to; a card clicked after that takes over, as always.
  const attention = useMemo(() => (data ? attentionOf(data) : []), [data])
  const [attentionKey, setAttentionKey] = useState<string>()
  const chosen = attention.find((entry) => entry.key === attentionKey)
  const focus = useMemo(() => {
    if (!data) return undefined
    if (focused) return relatedKeys(data, focused.key)
    return chosen ? new Set(chosen.items.flatMap((item) => [...relatedKeys(data, item.key)])) : undefined
  }, [data, focused, chosen])
  const tree = useMemo(() => data && buildTree(data, search, showAll, focus), [data, search, showAll, focus])
  // Clicking the focused record again shows everything again. While the sidebar is
  // open, it follows the click and shows the record clicked.
  const toggleFocus = (key: string) => {
    setFocusKey((before) => (before === key ? undefined : key))
    if (detailsKey && detailsKey !== key) {
      setSyncRequest(undefined)
      setDetailsKey(key)
    }
  }

  // Esc lets go of the focus; while the sidebar is open, Esc closes that first
  useEffect(() => {
    if (!focusKey || detailsKey) return
    const onKey = (event: KeyboardEvent) => event.key === 'Escape' && setFocusKey(undefined)
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [focusKey, detailsKey])

  const actions: ItemActions = {
    openDetails: (key) => {
      setSyncRequest(undefined)
      setDetailsKey(key)
    },
    sync: (key) => {
      setDetailsKey(key)
      setSyncRequest(Date.now())
    },
    toggleHidden: (item: Item, to: boolean = !item.hidden) => {
      setActionError(undefined)
      setHiddenNote(undefined)
      api(`/data/${KINDS[item.kind].table}/${item.id}`, { method: 'PATCH', body: { fields: { Hidden: to } } })
        .then(() => {
          setHiddenNote({ key: item.key, name: item.name, hidden: to })
          reload()
        })
        .catch((err: unknown) => {
          if (err instanceof ApiError && err.status === 401) expire()
          else setActionError(`Could not ${to ? 'hide' : 'show'} ${item.name}: ${(err as Error).message}`)
        })
    },
    setField: (item: Item, field: string, value: string) => {
      setActionError(undefined)
      api(`/data/${KINDS[item.kind].table}/${item.id}`, { method: 'PATCH', body: { fields: { [field]: value } } })
        .then(reload)
        .catch((err: unknown) => {
          if (err instanceof ApiError && err.status === 401) expire()
          else setActionError(`Could not change ${item.name}: ${(err as Error).message}`)
        })
    },
  }
  const hiddenCount = data ? LISTS.reduce((sum, { list }) => sum + data[list].filter((item) => !needsCheck(item) && (item.hidden || !isLive(item))).length, 0) : 0
  const liveProfiles = data ? data.profiles.filter((item) => !item.hidden && isLive(item)).length : 0
  const liveAdAccounts = data ? data.adAccounts.filter((item) => !item.hidden && isLive(item)).length : 0
  // the same count the Ad Accounts page shows on its Live campaigns tab (one rule, `sectionOf`)
  const selling = useMemo(() => {
    const now = Date.now()
    return data ? data.adAccounts.filter((item) => sectionOf(item, now) === 'live').length : 0
  }, [data])
  const checking = data ? data.profiles.filter((item) => !item.hidden && needsCheck(item)).length : 0
  // ad accounts the Ad Accounts page files under Needs help (a failed payment, a review, never read)
  const helping = useMemo(() => {
    const now = Date.now()
    return data ? data.adAccounts.filter((item) => sectionOf(item, now) === 'help').length : 0
  }, [data])

  // The login popup, then the server swaps the short-lived token for a stored
  // long-lived one. Facebook decides who logged in, so the server picks the profile.
  // hub entries that have no Facebook login stored: the ones a new login could belong to
  const noLogin = (data?.profiles ?? [])
    .filter((profile) => !profile.record.fields.hasToken && !isDeadProfile(profile) && profile.id !== connected?.result?.profileId)
    .map((profile) => ({ id: profile.id, label: profile.name === 'Unnamed' ? text(profile.record, 'Profile Email').split('@')[0] || 'Unnamed' : profile.name, detail: profile.fbId ? `ID ${profile.fbId}` : 'no ID' }))
  // Of those, the ones whose name (or email name) holds every word of the name Facebook gave: a possible twin of the
  // record the login just made. The rest are not suggested as matches; they can still be found by hand.
  const possible = (() => {
    const plain = (value: string) => value.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '')
    const words = (connected?.result?.name ?? '').toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((word) => word.length >= 3)
    return words.length ? noLogin.filter((profile) => words.every((word) => plain(profile.label).includes(word))) : []
  })()

  async function connect() {
    const shortLivedToken = await facebook.login()
    const result = await api<ConnectResult>('/facebook/connect', { method: 'POST', body: { shortLivedToken } })
    reload()
    return result
  }

  async function connectFromPage() {
    setConnecting(true)
    setConnected(undefined)
    try {
      const result = await connect()
      setConnected({ result })
      // its details open as soon as the reloaded list holds it
      setDetailsKey(itemKey('profile', result.profileId))
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) expire()
      else setConnected({ error: (err as Error).message })
    } finally {
      setConnecting(false)
    }
  }

  // The system user popup, then the server swaps its code for the business's
  // system user token and stores it on that Business Manager
  async function connectSystemUserFromPage() {
    setConnectingSystemUser(true)
    setSystemUser(undefined)
    try {
      const code = await facebook.loginSystemUser()
      const result = await api<SystemUserConnectResult>('/facebook/connect-system-user', { method: 'POST', body: { code } })
      reload()
      setSystemUser({ result })
      setDetailsKey(itemKey('bm', result.bmRecordId))
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) expire()
      else setSystemUser({ error: (err as Error).message })
    } finally {
      setConnectingSystemUser(false)
    }
  }

  // Syncs every profile with a token, one after another, as the Sync button in
  // the sidebar does. Stop lets the profile being synced finish and ends there.
  async function runSyncAll() {
    if (!data || syncingAll) return
    // red (Banned / Inactive) profiles are left alone; green and orange ones are checked
    const profiles = data.profiles.filter((profile) => profile.record.fields.hasToken && !isDeadProfile(profile))
    stopSyncAll.current = false
    const results: SyncAllResult[] = []
    for (const profile of profiles) {
      if (stopSyncAll.current) break
      setSyncAll({ total: profiles.length, results: [...results], current: profile.name })
      try {
        const { counts } = await api<{ counts: SyncCounts }>(`/facebook/profiles/${profile.id}/sync`, { method: 'POST' })
        results.push({
          key: profile.key,
          name: profile.name,
          ok: counts.errors === 0,
          detail: `${counts.bms} BMs, ${counts.adAccounts} ad accounts, ${counts.pixels} pixels, ${counts.pages} pages${counts.errors ? `, ${counts.errors} error(s): open the profile and sync it to see them` : ''}`,
        })
      } catch (err) {
        if (err instanceof ApiError && err.status === 401) {
          expire()
          return
        }
        results.push({ key: profile.key, name: profile.name, ok: false, detail: (err as Error).message })
      }
    }
    setSyncAll({ total: profiles.length, results, stopped: stopSyncAll.current })
    reload()
  }

  return (
    <ItemActionsProvider value={actions}>
      {/* on wide screens the page makes room for the sidebar instead of sitting under it */}
      <div className={detailsKey ? 'lg:pr-[28rem]' : ''}>
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <h1 className="text-2xl font-semibold tracking-tight">Infrastructure</h1>
            <p className="mt-1 text-sm text-neutral-600">Facebook profiles, their Business Managers, ad accounts, pixels and pages.</p>
          </div>
          <div className="flex max-w-full flex-wrap items-center gap-2">
            <Tip label="Refresh">
              <button onClick={reload} disabled={loading} aria-label="Refresh" className={button.icon}>
                <RefreshCw className={`size-4 ${loading ? 'animate-spin' : ''}`} />
              </button>
            </Tip>
            {syncingAll ? (
              <button onClick={() => (stopSyncAll.current = true)} className={button.secondary}>
                <X className="size-4" />
                Stop after this profile
              </button>
            ) : (
              <Tip label="Sync every profile that has a token from Facebook, one at a time">
                <button onClick={runSyncAll} disabled={!data} className={button.secondary}>
                  <RefreshCcw className="size-4" />
                  Sync all
                </button>
              </Tip>
            )}
            <div className="flex max-w-full flex-wrap items-center gap-2 rounded-lg border border-amber-200 bg-amber-50 py-1 pr-1 pl-2.5">
              <span className="flex items-center gap-1 text-xs font-medium text-amber-800" title="Open the profile in AdsPower, open this page there, then press. From any other browser the token of whoever is logged in to Facebook there is stored on the wrong profile.">
                <TriangleAlert className="size-3.5" />
                AdsPower only
              </span>
              <Tip label={facebook.problem ?? 'Sign in as the profile, inside its AdsPower browser, to store or renew its token'}>
                <button onClick={() => setAdsPowerAsk('profile')} disabled={!facebook.ready || connecting || connectingSystemUser} className={button.primary}>
                  <LogIn className="size-4" />
                  {connecting ? 'Waiting for Facebook…' : 'Add Profile Token'}
                </button>
              </Tip>
              {facebook.systemUserReady && (
                <Tip label="Sign in as an admin of the business portfolio, inside its AdsPower browser, to store its system user token on that Business Manager">
                  <button onClick={() => setAdsPowerAsk('bm')} disabled={connecting || connectingSystemUser} className={button.secondary}>
                    <KeyRound className="size-4" />
                    {connectingSystemUser ? 'Waiting for Facebook…' : 'Add BM Token'}
                  </button>
                </Tip>
              )}
            </div>
          </div>
      </div>

      {adsPowerAsk && (
        <div role="alertdialog" aria-label="AdsPower check" className="mt-3 flex flex-wrap items-center gap-3 rounded-md border border-amber-400 bg-white px-3 py-3 text-sm shadow-sm">
          <TriangleAlert className="size-5 shrink-0 text-amber-600" />
          <span className="flex-1">
            Are you inside the {adsPowerAsk === 'profile' ? 'profile’s' : 'business admin’s'} <strong className="font-semibold">AdsPower browser</strong> right now?
            If not, press Cancel and open this page in AdsPower first.
          </span>
          <button onClick={() => setAdsPowerAsk(undefined)} className={button.secondary}>
            Cancel
          </button>
          <button
            onClick={() => {
              const which = adsPowerAsk
              setAdsPowerAsk(undefined)
              void (which === 'profile' ? connectFromPage() : connectSystemUserFromPage())
            }}
            className={button.primary}
          >
            Yes, I am in AdsPower
          </button>
        </div>
      )}

      {facebook.problem && (
        <p role="status" className="mt-3 rounded-md bg-amber-50 px-3 py-2 text-sm text-amber-900">
          The Facebook login is not available: {facebook.problem}
        </p>
      )}
      {connected?.error && (
        <p role="alert" className="mt-3 rounded-md bg-red-50 px-3 py-2 text-sm text-red-800">
          Could not connect the Facebook login: {connected.error}
        </p>
      )}
      {connected?.result && (
        <p role="status" className="mt-3 rounded-md bg-emerald-50 px-3 py-2 text-sm text-emerald-900">
          Connected as {connected.result.name} ({connected.result.fbUserId}). {connected.result.created ? 'A new profile was created. ' : ''}
          The token is stored and expires on {connected.result.tokenExpiresOn}. Sync the profile to load its Business Managers, ad accounts, pixels
          and pages.
        </p>
      )}
      {/* A login that matched no record made a new one. If the profile was already typed into Profile Hub, that
          entry is still there without a login: offer to make the two one before a duplicate is left behind. */}
      {connected?.result?.created && data && noLogin.length > 0 && data.byKey.has(itemKey('profile', connected.result.profileId)) && (
        <div role="status" className="mt-2 rounded-md bg-amber-50 px-3 py-2 text-sm text-amber-900">
          {possible.length > 0 ? (
            <>
              <p>
                <strong className="font-semibold">{connected.result.name}</strong> may already be in Profile Hub under {possible.length === 1 ? 'this entry' : 'one of these entries'}, which{' '}
                {possible.length === 1 ? 'has' : 'have'} a matching name and no Facebook login yet:
              </p>
              <div className="mt-2 flex flex-wrap gap-2">
                {possible.map((profile) => (
                  <button key={profile.id} onClick={() => setMergeWith(profile.id)} className={button.secondary}>
                    Review possible match: {profile.label}
                    {profile.detail ? <span className="text-neutral-500"> · {profile.detail}</span> : null}
                  </button>
                ))}
              </div>
            </>
          ) : (
            <p className="flex flex-wrap items-center gap-x-2 gap-y-1">
              <span>
                Was <strong className="font-semibold">{connected.result.name}</strong> already added in Profile Hub under another name?
              </span>
              <button onClick={() => setMergeWith('')} className="font-medium underline underline-offset-2">
                Find the existing record
              </button>
            </p>
          )}
        </div>
      )}
      {mergeWith !== undefined && connected?.result && (
        <MergeDialog
          current={{ id: connected.result.profileId, label: connected.result.name }}
          others={noLogin}
          other={mergeWith || undefined}
          onClose={() => setMergeWith(undefined)}
          onMerged={(kept) => {
            setMergeWith(undefined)
            setConnected(undefined)
            setDetailsKey(itemKey('profile', kept))
            reload()
          }}
        />
      )}

      {systemUser?.error && (
        <p role="alert" className="mt-3 rounded-md bg-red-50 px-3 py-2 text-sm text-red-800">
          Could not connect the system user: {systemUser.error}
        </p>
      )}
      {systemUser?.result && (
        <p role="status" className="mt-3 rounded-md bg-emerald-50 px-3 py-2 text-sm text-emerald-900">
          Stored the system user token of {systemUser.result.bmName} ({systemUser.result.bmId}), as {systemUser.result.systemUserName}.{' '}
          {systemUser.result.created ? 'A new Business Manager was created. ' : ''}
          {systemUser.result.tokenExpiresOn ? `The token expires on ${systemUser.result.tokenExpiresOn}.` : 'The token never expires.'}
        </p>
      )}

      {syncAll && (
        <section
          role="status"
          aria-label="Sync all"
          className={`mt-3 rounded-md px-3 py-2 text-sm ${
            syncingAll ? 'bg-blue-50 text-blue-900' : syncAll.results.every((r) => r.ok) ? 'bg-emerald-50 text-emerald-900' : 'bg-amber-50 text-amber-900'
          }`}
        >
          <div className="flex items-start justify-between gap-3">
            <p className="font-medium">
              {syncingAll
                ? `Syncing ${syncAll.current} (${syncAll.results.length + 1} of ${syncAll.total})…`
                : syncAll.total === 0
                  ? 'No profile has a token to sync with.'
                  : `${syncAll.stopped ? 'Stopped' : 'Done'}: ${syncAll.results.filter((r) => r.ok).length} of ${syncAll.results.length} profile(s) synced without errors${
                      syncAll.stopped ? `, ${syncAll.total - syncAll.results.length} not synced` : ''
                    }.`}
            </p>
            {!syncingAll && (
              <button onClick={() => setSyncAll(undefined)} aria-label="Dismiss" className={button.icon}>
                <X className="size-4" />
              </button>
            )}
          </div>
          {syncAll.results.length > 0 && (
            <ul className="mt-1 space-y-0.5 text-xs">
              {syncAll.results.map((result) => (
                <li key={result.key} className={result.ok ? '' : 'font-medium text-red-800'}>
                  {result.ok ? '✓' : '✗'} {result.name}: {result.detail}
                </li>
              ))}
            </ul>
          )}
        </section>
      )}

      {data && <ProfileRoles data={data} onChanged={reload} onSelect={actions.openDetails} />}

      {/* first thing on the page after the roles: what is waiting for someone, or that nothing is */}
      {data && (
        <div aria-label="Needs attention" className="mt-4 flex flex-wrap items-center gap-2 text-sm">
          {attention.length + helping === 0 ? (
            <span className="font-medium text-emerald-700">Nothing here needs attention.</span>
          ) : (
            <>
              <span className="font-semibold text-neutral-800">Needs attention</span>
              {attention.map((entry) => (
                <button
                  key={entry.key}
                  type="button"
                  onClick={() => {
                    setFocusKey(undefined)
                    setAttentionKey(attentionKey === entry.key ? undefined : entry.key)
                  }}
                  aria-pressed={attentionKey === entry.key}
                  className={`rounded-full border-[1.5px] px-3 py-1 font-medium focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700 ${
                    entry.tone === 'red' ? 'border-red-300 text-red-700 hover:bg-red-50' : 'border-amber-300 text-amber-800 hover:bg-amber-50'
                  } ${attentionKey === entry.key ? (entry.tone === 'red' ? 'bg-red-50' : 'bg-amber-50') : 'bg-white'}`}
                >
                  {entry.label}
                </button>
              ))}
              {helping > 0 && (
                <Link to="/ad-accounts?tab=help" className="rounded-full border-[1.5px] border-red-300 bg-white px-3 py-1 font-medium text-red-700 hover:bg-red-50">
                  {helping} ad account{helping === 1 ? ' needs' : 's need'} help
                </Link>
              )}
            </>
          )}
        </div>
      )}

      <div className="mt-4 flex flex-wrap items-center gap-x-4 gap-y-2">
        <div className="relative min-w-56 flex-1 sm:max-w-sm">
          <Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-neutral-400" />
          <input
            type="search"
            aria-label="Search infrastructure"
            placeholder="Search by name, Facebook id or status…"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="block h-9.5 w-full rounded-md border border-neutral-300 bg-white pr-3 pl-8 text-sm outline-none placeholder:text-neutral-400 focus:border-blue-700 focus:ring-1 focus:ring-blue-700"
          />
        </div>
        <div className="flex items-center gap-2">
          <Switch.Root
            id="infra-show-hidden"
            checked={showAll}
            onCheckedChange={setShowAll}
            className="relative h-5 w-9 shrink-0 rounded-full bg-neutral-300 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700 data-[state=checked]:bg-blue-700"
          >
            <Switch.Thumb className="block size-4 translate-x-0.5 rounded-full bg-white shadow transition-transform data-[state=checked]:translate-x-4.5" />
          </Switch.Root>
          <Label.Root htmlFor="infra-show-hidden" className="text-sm">
            Include dead, disabled and hidden{hiddenCount ? ` (${hiddenCount})` : ''}
          </Label.Root>
        </div>
        <ToggleGroup.Root
          type="single"
          value={view}
          // clicking the selected side again leaves it selected
          onValueChange={(next) => {
            if (!next) return
            localStorage.setItem(VIEW_KEY, next)
            setView(next)
          }}
          aria-label="How to show the infrastructure"
          className="ml-auto inline-flex rounded-md border border-neutral-300 bg-white p-0.5"
        >
          {[
            { value: 'map', label: 'Map' },
            { value: 'list', label: 'List' },
          ].map((option) => (
            <ToggleGroup.Item
              key={option.value}
              value={option.value}
              className="rounded px-2.5 py-1 text-sm font-medium text-neutral-600 hover:text-neutral-900 focus-visible:outline-2 focus-visible:outline-blue-700 data-[state=on]:bg-blue-700 data-[state=on]:text-white"
            >
              {option.label}
            </ToggleGroup.Item>
          ))}
        </ToggleGroup.Root>
      </div>

      {actionError && (
        <p role="alert" className="mt-3 rounded-md bg-red-50 px-3 py-2 text-sm text-red-800">
          {actionError}
        </p>
      )}

      {hiddenNote && (
        <div role="status" className="mt-3 flex flex-wrap items-center gap-2 rounded-md bg-neutral-100 px-3 py-2 text-sm text-neutral-800">
          <span>
            {hiddenNote.hidden ? (
              <>
                <strong className="font-semibold">{hiddenNote.name}</strong> is hidden from Infrastructure, for everyone. Nothing was deleted, and it still shows on the other pages.
                {data?.byKey.get(hiddenNote.key) && needsCheck(data.byKey.get(hiddenNote.key)!) ? ' It stays on screen while it is on Check.' : ''}
              </>
            ) : (
              <>
                <strong className="font-semibold">{hiddenNote.name}</strong> is shown again.
              </>
            )}
          </span>
          <button
            onClick={() => {
              // the exact opposite of what was just done, whatever the list on screen says at this moment
              const item = data?.byKey.get(hiddenNote.key)
              if (item) actions.toggleHidden(item, !hiddenNote.hidden)
            }}
            className={`${button.secondary} ml-auto`}
          >
            Undo
          </button>
        </div>
      )}

      {!focused && chosen && (
        <div role="status" className="mt-4 flex flex-wrap items-center gap-2 rounded-md bg-blue-50 px-3 py-2 text-sm text-blue-900">
          <span>
            Showing only: <strong className="font-semibold">{chosen.label}</strong>, and what {chosen.items.length === 1 ? 'it is' : 'they are'} connected to
            {search.trim() ? ' (the search is set aside meanwhile)' : ''}.
          </span>
          <button onClick={() => setAttentionKey(undefined)} className={`${button.secondary} ml-auto`}>
            <X className="size-4" />
            Show everything
          </button>
        </div>
      )}

      {focused && (
        <div role="status" className="mt-4 flex flex-wrap items-center gap-2 rounded-md bg-blue-50 px-3 py-2 text-sm text-blue-900">
          <span>
            Showing only what is connected to {KINDS[focused.kind].label.toLowerCase()} <strong className="font-semibold">{focused.name}</strong>
            {search.trim() ? ' (the search is set aside while one record is selected)' : ''}. Click it again or press Esc to go back.
          </span>
          <button onClick={() => setFocusKey(undefined)} className={`${button.secondary} ml-auto`}>
            <X className="size-4" />
            Clear selection
          </button>
        </div>
      )}

      {data && (
        <p className="mt-4 text-sm text-neutral-600" aria-live="polite">
          <strong className="font-semibold text-neutral-900">{liveProfiles.toLocaleString()}</strong> profiles in use
          {checking > 0 ? ` (${checking} ${checking === 1 ? 'needs' : 'need'} checking)` : ''} · <strong className="font-semibold text-neutral-900">{liveAdAccounts.toLocaleString()}</strong> active ad accounts ·{' '}
          <strong className="font-semibold text-neutral-900">{selling.toLocaleString()}</strong> running a live campaign
          {showAll && ` · showing everything: ${LISTS.map(({ kind, list }) => `${data[list].length.toLocaleString()} ${KINDS[kind].plural.toLowerCase()}`).join(', ')}`}
        </p>
      )}

      <div className="mt-3">
        {error ? (
          <div role="alert" className="rounded-lg border border-dashed border-red-300 px-4 py-10 text-center text-sm text-red-700">
            <p>Could not load infrastructure: {error}</p>
            <button onClick={reload} className={`${button.secondary} mt-3`}>
              Try again
            </button>
          </div>
        ) : !data || !tree ? (
          <p className="rounded-lg border border-dashed border-neutral-300 px-4 py-10 text-center text-sm text-neutral-500">Loading…</p>
        ) : tree.empty ? (
          <p className="rounded-lg border border-dashed border-neutral-300 px-4 py-10 text-center text-sm text-neutral-500">
            {search.trim()
              ? 'Nothing matches the search.'
              : hiddenCount && !showAll
                ? 'Nothing is in use. Turn on “Include dead, disabled and hidden” to see the rest.'
                : 'No profiles yet. Open AdsPower and press Add Profile Token to add the first one.'}
          </p>
        ) : view === 'map' ? (
          <InfrastructureMap data={data} search={search} showAll={showAll} focus={focus} selectedKey={focusKey} onSelect={toggleFocus} />
        ) : (
          <Tree data={data} tree={tree} selectedKey={focusKey} onSelect={toggleFocus} searching={search.trim() !== '' && !focus} />
        )}
      </div>

      </div>

      {data && (
        <DetailsPanel
          item={detailsKey ? data.byKey.get(detailsKey) : undefined}
          data={data}
          onClose={() => setDetailsKey(undefined)}
          onSelect={actions.openDetails}
          onChanged={reload}
          facebook={facebook}
          connect={connect}
          syncRequest={syncRequest}
        />
      )}
    </ItemActionsProvider>
  )
}
