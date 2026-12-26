import { ArrowLeftRight, ArrowRight, BadgeCheck, Check, CheckCheck, ChevronDown, ClipboardPaste, Clock, Copy, FilePlus2, Handshake, Lightbulb, Link2, Plus, RefreshCcw, Send, ShieldCheck, Star, Trash2, User, UserPlus, X } from 'lucide-react'
import { Popover } from 'radix-ui'
import { createContext, Fragment, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { useAuth } from '../auth'
import adspower from '../assets/tools/adspower.png'
import {
  accountHasPixel,
  bestBackup,
  bmHasAccount,
  EMPTY,
  inBm,
  isDown,
  levels,
  linksOf,
  parsePending,
  parseSlots,
  pendingKey,
  profileHasPage,
  progress,
  reaches,
  resolve,
  roleIn,
  ROWS,
  inviteHelp,
  reachOptions,
  shareHelp,
  SLOT_KEYS,
  SLOT_PLAN,
  todos,
  waysIn,
  type Level,
  type Resolved,
  type RowKind,
  type ReachOption,
  type ShareHelp,
  type ShareWay,
  type SlotKey,
  type Slots,
} from '../components/fb-setup/model'
import {
  isDeadProfile,
  KINDS,
  rolesOf,
  saveTool,
  statusTone,
  tokenState,
  TOOLS,
  useInfrastructure,
  when,
  type Data,
  type Item,
  type Kind,
  type Role,
  type Tone,
  type Tool,
} from '../components/infrastructure/model'
import { Spend } from '../components/fb-setup/parts'
import { ROLE_SAYS, RoleMark } from '../components/infrastructure/RoleMark'
import { button, Combobox, Tip } from '../components/ui'
import { useRecords } from '../data'
import { api, ApiError, text, type ApiRecord } from '../lib/api'

const CURRENT_KEY = 'ops.primarySetup'
const TEXT: Record<Tone, string> = {
  green: 'text-emerald-700',
  amber: 'text-amber-700',
  red: 'text-red-700',
  blue: 'text-blue-700',
  neutral: 'text-neutral-600',
}
const ROW_LABEL = 'pt-2.5 text-[11px] font-bold tracking-wider whitespace-nowrap text-neutral-500 uppercase'

interface SyncState {
  // profiles synced, of how many
  total: number
  synced: number
  // the step running now, and where it is in the whole run (system users first, then profiles)
  current?: string
  step: number
  steps: number
  // assets newly given to the businesses' system users
  given: number
  failed: string[]
}
interface AssignResult {
  result: string
  message: string
  assigned: number
  failed: { kind: string; name: string; message: string }[]
}
interface SyncCounts {
  errors: number
}
// what Facebook said is waiting, and how a check's answer is remembered
const Waiting = createContext<{ map: Record<string, string>; note: (key: string, status: string | undefined) => void }>({ map: {}, note: () => {} })
// what each profile is used for (Master, RedTrack, Re:amaze), for the small marks beside its name
const Roles = createContext<(item: Item) => Role[]>(() => [])

// The three levels, in the order to play them. Level 1 is the one that matters first: can the profiles get to
// the ad accounts at all. Levels 2 and 3 are the wiring behind it, one table each.
const LEVELS = [
  { name: 'Reach', goal: 'Every profile reaches every ad account' },
  { name: 'Profiles', goal: 'Every profile is in every BM' },
  { name: 'Ad accounts', goal: 'Every ad account is in every BM' },
] as const

interface Option {
  value: string
  label: string
  detail?: string
  badge?: string
}

export function PrimarySetup() {
  const { expire } = useAuth()
  const { data, error, reload } = useInfrastructure()
  const setups = useRecords('fb_setups', { fields: 'Name,Slots' })
  const [currentId, setCurrentId] = useState(() => localStorage.getItem(CURRENT_KEY) ?? '')
  const [slots, setSlots] = useState<Slots>(EMPTY)
  // what Facebook said is waiting (an invite or a request sent but not accepted), by "<item id>|<bm id>"
  const [pending, setPending] = useState<Record<string, string>>({})
  // the setup `slots` was read from: for one render after switching, `current` is already the next one
  const [loadedId, setLoadedId] = useState('')
  const [name, setName] = useState('')
  const [notice, setNotice] = useState('')
  const [sync, setSync] = useState<SyncState>()
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [picked, setPicked] = useState('')
  // the level whose table is open: 1, 2 or 3
  const [level, setLevel] = useState<number>()
  const syncing = useRef(false)
  const board = useRef<HTMLDivElement>(null)
  const [wires, setWires] = useState<Wire[]>([])
  const [cheer, setCheer] = useState(false)
  // a setup just created: opened once the list has it (until then the one on screen stays)
  const [wanted, setWanted] = useState('')
  const seen = useRef<{ id: string; full: boolean }>(undefined)

  const current: ApiRecord | undefined = setups.records?.find((record) => record.id === currentId) ?? setups.records?.[0]

  // the saved setup is the truth; local state only keeps the screen quick while a save is on its way
  useEffect(() => {
    if (!current) return
    setSlots(parseSlots(current.fields.Slots))
    setPending(parsePending(current.fields.Slots))
    setLoadedId(current.id)
    setName(text(current, 'Name'))
    setConfirmDelete(false)
    if (current.id !== currentId) setCurrentId(current.id)
    localStorage.setItem(CURRENT_KEY, current.id)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [current?.id, current?.fields.Slots, current?.fields.Name])

  useEffect(() => {
    if (!wanted || !setups.records?.some((record) => record.id === wanted)) return
    setCurrentId(wanted)
    setWanted('')
  }, [wanted, setups.records])

  const r = useMemo(() => (data ? resolve(data, slots) : undefined), [data, slots])
  const total = useMemo(() => (r ? progress(r) : undefined), [r])
  const full = !!total && total.need > 0 && total.have === total.need
  const ready = !!total

  // a small cheer when this setup's last missing piece falls into place (not when a finished one is opened)
  useEffect(() => {
    if (!current || loadedId !== current.id || !ready) return
    const before = seen.current
    seen.current = { id: current.id, full }
    if (before?.id !== current.id || before.full || !full) return
    setCheer(true)
    const timer = setTimeout(() => setCheer(false), 1500)
    return () => clearTimeout(timer)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [current?.id, loadedId, full, ready])

  // A line from the tapped asset to every other asset of this setup it has a link to make: solid green when it is
  // connected, dashed amber when it is not yet (Jay, 2026-12-25: staff should see what IS connected, not only what is missing).
  // Drawn from where the tiles really are, so it is worked out again whenever they move.
  useLayoutEffect(() => {
    const box = board.current
    const from = picked && r ? data?.byKey.get(picked) : undefined
    if (!box || !from || !r) return setWires([])
    function draw() {
      const frame = box!.getBoundingClientRect()
      const tile = (key: string) => box!.querySelector<HTMLElement>(`[data-key="${key}"]`)?.getBoundingClientRect()
      const a = tile(from!.key)
      if (!a) return setWires([])
      const lines: Wire[] = []
      for (const link of linksOf(r!, from!)) {
        const b = tile(link.target.key)
        if (!b) continue
        const below = b.top > a.top
        const x1 = a.left + a.width / 2 - frame.left
        const y1 = (below ? a.bottom : a.top) - frame.top
        const x2 = b.left + b.width / 2 - frame.left
        const y2 = (below ? b.top : b.bottom) - frame.top
        const mid = (y1 + y2) / 2
        lines.push({ d: `M${x1},${y1} C${x1},${mid} ${x2},${mid} ${x2},${y2}`, ok: link.ok })
      }
      // the missing ones are drawn last, on top
      setWires([...lines.filter((line) => line.ok), ...lines.filter((line) => !line.ok)])
    }
    draw()
    const watch = new ResizeObserver(draw)
    watch.observe(box)
    return () => watch.disconnect()
  }, [picked, r, data])

  function fail(err: unknown) {
    if (err instanceof ApiError && err.status === 401) expire()
    else setNotice((err as Error).message)
  }

  async function save(next: Slots, waiting: Record<string, string> = pending) {
    if (!current) return
    setSlots(next)
    setPending(waiting)
    setNotice('')
    try {
      await api(`/data/fb_setups/${current.id}`, {
        method: 'PATCH',
        body: { fields: { Slots: JSON.stringify({ ...next, pending: waiting }) } },
      })
      setups.reload()
    } catch (err) {
      fail(err)
    }
  }

  const add = (key: SlotKey, id: string) => id && !slots[key].includes(id) && void save({ ...slots, [key]: [...slots[key], id] })
  const remove = (key: SlotKey, id: string) => void save({ ...slots, [key]: slots[key].filter((other) => other !== id) })

  function noteWaiting(key: string, status: string | undefined) {
    if ((pending[key] ?? undefined) === status) return
    const next = { ...pending }
    if (status) next[key] = status
    else delete next[key]
    void save(slots, next)
  }

  async function setTool(tool: Tool, profileId: string | undefined) {
    if (!data) return
    try {
      await saveTool(data, tool, profileId)
      reload()
    } catch (err) {
      fail(err)
    }
  }

  // a dead asset gives its place to a backup, which leaves the backups
  function swap(dead: Item, backup: Item) {
    const row = ROWS[dead.kind as RowKind]
    void save({
      ...slots,
      [row.main]: slots[row.main].map((id) => (id === dead.id ? backup.id : id)),
      [row.backup]: slots[row.backup].filter((id) => id !== backup.id),
    })
    setPicked('')
  }

  async function createSetup() {
    try {
      const record = await api<ApiRecord>('/data/fb_setups', {
        method: 'POST',
        body: {
          fields: {
            Name: `Setup ${(setups.records?.length ?? 0) + 1}`,
            Slots: JSON.stringify(EMPTY),
          },
        },
      })
      setWanted(record.id)
      setPicked('')
      setups.reload()
    } catch (err) {
      fail(err)
    }
  }

  async function rename() {
    if (!current || name.trim() === text(current, 'Name') || !name.trim()) return
    try {
      await api(`/data/fb_setups/${current.id}`, {
        method: 'PATCH',
        body: { fields: { Name: name.trim() } },
      })
      setups.reload()
    } catch (err) {
      fail(err)
    }
  }

  async function deleteSetup() {
    if (!current) return
    try {
      await api(`/data/fb_setups/${current.id}`, { method: 'DELETE' })
      setCurrentId('')
      setPicked('')
      setups.reload()
    } catch (err) {
      fail(err)
    }
  }

  // Two steps, for this setup only (Jay, 2026-12-24).
  // 1. Each business that has a system user gives it access to every ad account, page and pixel the business
  //    holds (POST /facebook/business-managers/:id/system-user/assign: only adds what is missing).
  // 2. The same sync Infrastructure runs (POST /facebook/profiles/:id/sync) for the setup's profiles.
  // The sync writes the database, so Infrastructure and every other screen show the result too.
  async function runSync() {
    if (!r || syncing.current) return
    const bms = r.allBms.filter((bm) => !isDown(bm) && text(bm.record, 'System User ID'))
    const profiles = r.allProfiles.filter((profile) => profile.record.fields.hasToken && !isDeadProfile(profile))
    syncing.current = true
    const failed: string[] = []
    const steps = bms.length + profiles.length
    let given = 0
    let synced = 0
    const stop = (err: unknown) => {
      if (!(err instanceof ApiError && err.status === 401)) return false
      syncing.current = false
      expire()
      return true
    }
    for (const [index, bm] of bms.entries()) {
      setSync({
        total: profiles.length,
        synced,
        current: `${bm.name} system user`,
        step: index,
        steps,
        given,
        failed: [...failed],
      })
      try {
        const res = await api<AssignResult>(`/facebook/business-managers/${bm.id}/system-user/assign`, { method: 'POST' })
        given += res.assigned
        if (res.result === 'no_admin_profile') failed.push(`${bm.name}: no admin profile with a token, so its system user was left as it is`)
        else if (res.result !== 'success') failed.push(`${bm.name} system user: ${res.message}`)
        else if (res.failed.length) failed.push(`${bm.name} system user: ${res.failed.length} could not be added (${res.failed[0].name}: ${res.failed[0].message})`)
      } catch (err) {
        if (stop(err)) return
        failed.push(`${bm.name} system user: ${(err as Error).message}`)
      }
    }
    for (const [index, profile] of profiles.entries()) {
      setSync({
        total: profiles.length,
        synced,
        current: profile.name,
        step: bms.length + index,
        steps,
        given,
        failed: [...failed],
      })
      try {
        const { counts } = await api<{ counts: SyncCounts }>(`/facebook/profiles/${profile.id}/sync`, { method: 'POST' })
        if (counts.errors) failed.push(`${profile.name}: some of it could not be read`)
        else synced++
      } catch (err) {
        if (stop(err)) return
        failed.push(`${profile.name}: ${(err as Error).message}`)
      }
    }
    // what was waiting is looked at again, one call each, so a refresh shows where it stands
    const waiting = { ...pending }
    for (const key of Object.keys(waiting)) {
      const [itemId, bmId] = key.split('|')
      try {
        const answer = data?.byKey.get(`profile:${itemId}`)
          ? await api<{ state: string; detail?: string }>('/facebook/members/check', { method: 'POST', body: { profileId: itemId, bmId } })
          : await api<{ state: string; detail?: string }>('/facebook/shares/check', { method: 'POST', body: { adAccountId: itemId, bmId, profileIds: [] } })
        if (answer.state === 'pending') waiting[key] = answer.detail || 'PENDING'
        else if (answer.state !== 'unknown') delete waiting[key]
      } catch (err) {
        if (stop(err)) return
      }
    }
    syncing.current = false
    setSync({ total: profiles.length, synced, step: steps, steps, given, failed })
    if (JSON.stringify(waiting) !== JSON.stringify(pending)) void save(slots, waiting)
    reload()
  }

  if (error || setups.error) {
    return (
      <div role="alert" className="rounded-lg border border-dashed border-red-300 px-4 py-10 text-center text-sm text-red-700">
        {error ?? setups.error}
      </div>
    )
  }
  if (!data || !setups.records || !r) return <p className="px-4 py-10 text-center text-sm text-neutral-500">Loading…</p>
  if (!current) {
    return (
      <div className="mx-auto max-w-md px-4 py-16 text-center">
        <h1 className="text-2xl font-semibold tracking-tight">Setups</h1>
        <p className="mt-2 text-sm text-neutral-600">One setup per product: its profiles, Business Managers and ad accounts.</p>
        <button onClick={createSetup} className={`${button.primary} mt-5`}>
          <Plus className="size-4" />
          New setup
        </button>
        {notice && <p className="mt-3 text-sm text-red-700">{notice}</p>}
      </div>
    )
  }

  const used = new Set(SLOT_KEYS.flatMap((key) => slots[key]))
  const candidates = (items: Item[]): Option[] =>
    items
      .filter((item) => !item.hidden && !used.has(item.id) && !isDeadProfile(item))
      .map((item) => ({
        value: item.id,
        label: item.name,
        detail: item.fbId,
        badge: item.status || undefined,
      }))
  const steps = levels(r)
  const dead = [...r.profiles, ...r.bms, ...r.adAccounts].filter(isDown)
  const open = (id: string) => {
    setCurrentId(id)
    setPicked('')
  }
  const syncable = r.allProfiles.filter((profile) => profile.record.fields.hasToken && !isDeadProfile(profile))
  const lastSyncs = r.allProfiles
    .map((profile) => text(profile.record, 'Last Sync'))
    .filter(Boolean)
    .sort()
  const isSyncing = sync?.current !== undefined
  const pickedItem = data.byKey.get(picked)
  const pickedKey = pickedItem && SLOT_KEYS.find((key) => slots[key].includes(pickedItem.id))
  const toggle = (item: Item) => setPicked(picked === item.key ? '' : item.key)
  // how every other tile stands to the tapped one
  const marks = new Map<string, Mark>()
  if (pickedItem) {
    marks.set(pickedItem.key, 'picked')
    for (const link of linksOf(r, pickedItem)) marks.set(link.target.key, link.ok ? 'yes' : 'no')
  }
  const markOf = (item: Item): Mark | undefined => (pickedItem ? (marks.get(item.key) ?? 'other') : undefined)

  return (
    <Waiting.Provider value={{ map: pending, note: noteWaiting }}>
    <Roles.Provider value={(item) => rolesOf(data, item)}>
      <div className="flex flex-wrap items-center gap-2">
        {/* every setup side by side, each with its own ring; the open one is the title and can be renamed */}
        {setups.records.map((record) => {
          if (record.id !== current.id) {
            const other = progress(resolve(data, parseSlots(record.fields.Slots)))
            return (
              <button
                key={record.id}
                onClick={() => open(record.id)}
                data-setup={record.id}
                className="inline-flex items-center gap-1.5 rounded-md px-2 py-1 text-base font-medium text-neutral-400 hover:text-neutral-900 focus-visible:outline-2 focus-visible:outline-blue-700"
              >
                <Ring have={other.have} need={other.need} className="size-4" />
                {text(record, 'Name') || 'Unnamed'}
              </button>
            )
          }
          return (
            <span key={record.id} className="inline-flex items-center gap-1">
              <span className={`relative inline-flex ${cheer ? 'motion-safe:animate-pop rounded-full' : ''}`}>
                <Ring have={total?.have ?? 0} need={total?.need ?? 0} className="size-7" />
                {cheer && <Burst />}
              </span>
              <input
                aria-label="Setup name"
                value={name}
                onChange={(event) => setName(event.target.value)}
                onBlur={rename}
                onKeyDown={(event) => event.key === 'Enter' && (event.target as HTMLInputElement).blur()}
                size={Math.max(4, name.length)}
                className="field-sizing-content min-w-16 rounded-md border border-transparent bg-transparent px-1.5 py-0.5 text-2xl font-semibold tracking-tight outline-none hover:border-neutral-300 focus:border-blue-700"
              />
            </span>
          )
        })}
        <Tip label="New setup">
          <button onClick={createSetup} aria-label="New setup" className={button.icon}>
            <Plus className="size-4" />
          </button>
        </Tip>
        {confirmDelete ? (
          <>
            <button onClick={deleteSetup} className={`${button.secondary} border-red-300 text-red-700`}>
              Delete setup
            </button>
            <button onClick={() => setConfirmDelete(false)} className={button.secondary}>
              Keep
            </button>
          </>
        ) : (
          <Tip label="Delete this setup">
            <button onClick={() => setConfirmDelete(true)} aria-label="Delete this setup" className={button.icon}>
              <Trash2 className="size-4" />
            </button>
          </Tip>
        )}
        <Needed kind="page" items={r.pages} options={candidates(data.pages)} onAdd={(id) => add('pages', id)} onRemove={(id) => remove('pages', id)} />
        <Needed kind="pixel" items={r.pixels} options={candidates(data.pixels)} onAdd={(id) => add('pixels', id)} onRemove={(id) => remove('pixels', id)} />
        {/* the levels and the sync keep together at the right, and move to their own line together when it gets tight */}
        <div className="ml-auto flex flex-wrap items-center justify-end gap-x-3 gap-y-2">
          <Levels list={steps} open={level} onOpen={(n) => setLevel(level === n ? undefined : n)} />
          <Tip label={lastSyncs.length ? `Last synced ${when(lastSyncs[0])}` : 'Not synced yet'}>
            <button onClick={runSync} disabled={isSyncing || !syncable.length} className={button.primary}>
              <RefreshCcw className={`size-4 ${isSyncing ? 'animate-spin' : ''}`} />
              {isSyncing ? `${sync.step + 1} of ${sync.steps}` : 'Sync'}
            </button>
          </Tip>
        </div>
      </div>

      {notice && (
        <p role="alert" className="mt-3 text-sm text-red-700">
          {notice}
        </p>
      )}
      {sync && !isSyncing && (
        <p role="status" className={`mt-3 flex items-center gap-2 text-sm ${sync.failed.length ? 'text-amber-700' : 'text-emerald-700'}`}>
          {`Synced ${sync.synced} of ${sync.total}`}
          {sync.given > 0 && ` · system users given ${sync.given} more`}
          {sync.failed.length > 0 && `. ${sync.failed.join(' · ')}`}
          <button onClick={() => setSync(undefined)} aria-label="Close" className="inline-flex size-5 items-center justify-center rounded text-neutral-500 hover:bg-neutral-100">
            <X className="size-3.5" />
          </button>
        </p>
      )}

      {dead.length > 0 && (
        <ul aria-label="Needs replacing" className="mt-3 space-y-1.5">
          {dead.map((item) => {
            const backup = bestBackup(r, item)
            return (
              <li key={item.key} className="flex flex-wrap items-center gap-x-2.5 gap-y-1 rounded-xl border border-red-300 px-3.5 py-2 text-sm">
                <span className="size-2 shrink-0 rounded-full bg-red-500" />
                <span>
                  <span className="font-semibold">{item.name}</span> <span className="text-red-700">is {item.status.toLowerCase()}</span>
                </span>
                <span className="flex-1" />
                {backup ? (
                  <button onClick={() => swap(item, backup)} className={button.secondary}>
                    <ArrowLeftRight className="size-4" />
                    Swap in {backup.name}
                  </button>
                ) : (
                  <span className="text-xs text-neutral-500">No backup ready</span>
                )}
              </li>
            )
          })}
        </ul>
      )}

      {/* keyed by the setup the slots came from, so tiles start fresh on a switch and only cheer for real changes */}
      <div key={loadedId} ref={board} className="relative mt-4 divide-y divide-neutral-100">
        <svg aria-hidden className="pointer-events-none absolute inset-0 size-full">
          {wires.map(({ d, ok }) => (
            <path key={d} d={d} fill="none" strokeWidth="2" strokeDasharray={ok ? undefined : '5 5'} strokeLinecap="round" className={ok ? 'stroke-emerald-600' : 'stroke-amber-500'} />
          ))}
        </svg>
        <Row
          kind="profile"
          r={r}
          items={r.profiles}
          backups={r.backupProfiles}
          options={candidates(data.profiles)}
          markOf={markOf}
          onPick={toggle}
          onAdd={(id, backup) => add(backup ? 'backupProfiles' : 'profiles', id)}
        />
        <Row kind="bm" r={r} items={r.bms} backups={r.backupBms} options={candidates(data.bms)} markOf={markOf} onPick={toggle} onAdd={(id, backup) => add(backup ? 'backupBms' : 'bms', id)} />
        <Row
          kind="adAccount"
          r={r}
          items={r.adAccounts}
          backups={r.backupAdAccounts}
          options={candidates(data.adAccounts)}
          markOf={markOf}
          onPick={toggle}
          onAdd={(id, backup) => add(backup ? 'backupAdAccounts' : 'adAccounts', id)}
        />
      </div>

      {pickedItem && pickedKey && (
        <Needs
          r={r}
          data={data}
          item={pickedItem}
          onTool={setTool}
          onRemove={() => {
            remove(pickedKey, pickedItem.id)
            setPicked('')
          }}
        />
      )}

      {level && <LevelTable r={r} data={data} n={level} level={steps[level - 1]} picked={pickedItem} onChanged={reload} />}
    </Roles.Provider>
    </Waiting.Provider>
  )
}

// The ring: how much of what this asset should reach is connected. Full and green when all of it is.
function Ring({ have, need, className = 'size-[22px]' }: { have: number; need: number; className?: string }) {
  const share = need ? have / need : 1
  const round = 2 * Math.PI * 8
  const label = need ? `${have} of ${need} connected` : 'Nothing to connect yet'
  return (
    <svg viewBox="0 0 22 22" className={`${className} shrink-0 -rotate-90`} role="img" aria-label={label}>
      <title>{label}</title>
      <circle cx="11" cy="11" r="8" fill="none" strokeWidth="4" className="stroke-neutral-200" />
      {need > 0 && have > 0 && (
        <circle
          cx="11"
          cy="11"
          r="8"
          fill="none"
          strokeWidth="4"
          strokeLinecap="round"
          strokeDasharray={`${round * share} ${round}`}
          className={share === 1 ? 'stroke-emerald-600' : 'stroke-amber-500'}
        />
      )}
    </svg>
  )
}

// a few dots flying out from the setup's ring when it completes
function Burst() {
  const INK = ['bg-emerald-500', 'bg-blue-500', 'bg-amber-400', 'bg-emerald-400']
  return (
    <span aria-hidden className="pointer-events-none absolute inset-0 hidden motion-safe:block">
      {Array.from({ length: 10 }, (_, index) => (
        <span key={index} className={`absolute top-1/2 left-1/2 size-1.5 rounded-full ${INK[index % INK.length]} animate-burst`} style={{ '--turn': `${index * 36}deg` } as CSSProperties} />
      ))}
    </span>
  )
}

// a quiet red or amber dot when the asset itself has a problem (banned, disabled, no token)
function trouble(item: Item): { tone: Tone; label: string } | undefined {
  const tone = item.status ? statusTone(item.status) : 'neutral'
  if (tone === 'red' || tone === 'amber') return { tone, label: item.status }
  if (item.kind === 'profile') {
    const token = tokenState(item.record)
    if (token.tone !== 'green')
      return {
        tone: token.tone === 'red' ? 'red' : 'amber',
        label: token.label,
      }
  }
  if (item.kind === 'bm' && !item.record.fields.hasToken) return { tone: 'amber', label: 'No system user token' }
  return undefined
}

// one line on the board from the tapped tile: `ok` = that link exists (solid green), else it is still to make (dashed amber)
interface Wire {
  d: string
  ok: boolean
}

// picked = the tapped tile; yes / no = connected to it or not; other = nothing to do with it
type Mark = 'picked' | 'yes' | 'no' | 'other'
const MARK: Record<Mark, string> = {
  picked: 'border-blue-700 ring-2 ring-blue-700/20',
  yes: 'border-emerald-600',
  no: 'border-dashed border-amber-500',
  other: 'border-neutral-200 opacity-50',
}

function Tile({ r, item, mark, onPick }: { r: Resolved; item: Item; mark?: Mark; onPick: () => void }) {
  const Icon = KINDS[item.kind].icon
  const links = linksOf(r, item)
  const bad = trouble(item)
  const have = links.filter((link) => link.ok).length
  // the tile wears the ring's colour: green when everything is connected, amber while something is missing;
  // red when the asset itself is gone
  const state = isDown(item) ? 'down' : !links.length ? 'none' : have === links.length ? 'done' : 'part'
  const EDGE = {
    none: 'border-neutral-200 hover:border-neutral-400',
    done: 'border-emerald-500 hover:border-emerald-600',
    part: 'border-amber-400 hover:border-amber-500',
    down: 'border-red-400 hover:border-red-500',
  }
  const INK = {
    none: 'text-neutral-500',
    done: 'text-emerald-600',
    part: 'text-amber-500',
    down: 'text-red-500',
  }
  const ways = item.kind === 'adAccount' && state !== 'down' ? waysIn(r, item) : undefined
  // a short pop when the ring closes while the page is open
  const [pop, setPop] = useState(false)
  const was = useRef(state)
  useEffect(() => {
    const before = was.current
    was.current = state
    if (before !== 'part' || state !== 'done') return
    setPop(true)
    const timer = setTimeout(() => setPop(false), 700)
    return () => clearTimeout(timer)
  }, [state])
  return (
    <button
      onClick={onPick}
      data-key={item.key}
      aria-pressed={mark === 'picked'}
      data-state={state}
      className={`relative z-[1] flex h-[42px] w-56 items-center gap-2 rounded-xl border-[1.5px] bg-white pr-2.5 pl-3 text-left text-sm focus-visible:outline-2 focus-visible:outline-blue-700 ${
        mark ? MARK[mark] : EDGE[state]
      } ${pop ? 'motion-safe:animate-pop' : ''}`}
    >
      <Icon className={`size-4 shrink-0 ${INK[state]}`} />
      <span className="min-w-0 flex-1 truncate font-medium" title={item.name}>
        {item.name}
      </span>
      <RoleMarks item={item} pinned />
      {item.kind === 'adAccount' && state !== 'down' && <Spend account={item} />}
      {ways?.safe && (
        <Tip label={`Backed up: ${ways.bms} BMs and ${ways.profiles} profiles reach it`}>
          <ShieldCheck className="size-4 shrink-0 text-emerald-600" aria-label="Backed up" />
        </Tip>
      )}
      {bad && (
        <Tip label={bad.label}>
          <span className={`size-2 shrink-0 rounded-full ${bad.tone === 'red' ? 'bg-red-500' : 'bg-amber-500'}`} />
        </Tip>
      )}
      <Ring have={have} need={links.length} />
    </button>
  )
}

// An empty place. `slot` = one the setup should fill, `bonus` = welcome but not needed, `plus` = add another.
// All three open the same searchable picker (the shared Combobox).
const ADD_LOOK = {
  slot: 'flex h-[42px] w-56 items-center justify-center gap-1.5 rounded-xl border-[1.5px] border-dashed border-neutral-300 text-sm text-neutral-400 hover:border-blue-600 hover:bg-blue-50/50 hover:text-blue-700 focus-visible:outline-2 focus-visible:outline-blue-700',
  bonus:
    'flex h-[42px] w-56 items-center justify-center gap-1.5 rounded-xl border-[1.5px] border-dashed border-neutral-200 text-sm text-neutral-300 hover:border-blue-600 hover:bg-blue-50/50 hover:text-blue-700 focus-visible:outline-2 focus-visible:outline-blue-700',
  plus: 'flex size-[42px] items-center justify-center rounded-full border-[1.5px] border-neutral-300 text-neutral-500 hover:border-blue-600 hover:bg-blue-50 hover:text-blue-700 focus-visible:outline-2 focus-visible:outline-blue-700',
}

function AddSlot({ kind, look, options, noun, onPick }: { kind: Kind; look: keyof typeof ADD_LOOK; options: Option[]; noun: string; onPick: (id: string) => void }) {
  const Icon = KINDS[kind].icon
  const label = `Add ${/^[aeiou]/i.test(KINDS[kind].label) ? 'an' : 'a'} ${KINDS[kind].label.toLowerCase()}`
  return (
    <Combobox
      value=""
      options={options}
      placeholder={label}
      noun={noun}
      onValueChange={(id) => id && onPick(id)}
      trigger={{
        label,
        className: ADD_LOOK[look],
        content:
          look === 'plus' ? (
            <Plus className="size-4" />
          ) : (
            <>
              <Icon className="size-4" />
              <Plus className="size-3.5" />
            </>
          ),
      }}
    />
  )
}

interface RowProps {
  kind: Kind
  r: Resolved
  items: Item[]
  backups: Item[]
  options: Option[]
  markOf: (item: Item) => Mark | undefined
  onPick: (item: Item) => void
  onAdd: (id: string, backup: boolean) => void
}

function Row({ kind, r, items, backups, options, markOf, onPick, onAdd }: RowProps) {
  const noun = KINDS[kind].plural.toLowerCase()
  const plan = SLOT_PLAN[kind as keyof typeof SLOT_PLAN]
  // empty slots still to fill, then lighter ones that are welcome but not needed; past those, a small plus
  // a dead one keeps its place until it is swapped or removed, but does not count
  const working = items.filter((item) => !isDown(item)).length
  const needed = Math.max(0, plan.need - items.length)
  const welcome = Math.max(0, plan.nice - Math.max(items.length, plan.need))
  const enough = working >= plan.need
  return (
    <section aria-label={KINDS[kind].plural} className="grid gap-3 py-4 lg:grid-cols-[9rem_minmax(0,1fr)_15rem]">
      <h2 className={ROW_LABEL}>
        {kind === 'bm' ? 'BMs' : KINDS[kind].plural}
        <span className={`ml-1 font-semibold ${enough ? 'text-emerald-600' : 'text-neutral-400'}`}>
          {working}/{plan.need}
        </span>
      </h2>
      <div className="flex flex-wrap items-center gap-x-2 gap-y-3">
        {items.map((item) => (
          <Tile key={item.id} r={r} item={item} mark={markOf(item)} onPick={() => onPick(item)} />
        ))}
        {Array.from({ length: needed }, (_, index) => (
          <AddSlot key={`need-${index}`} kind={kind} look="slot" options={options} noun={noun} onPick={(id) => onAdd(id, false)} />
        ))}
        {Array.from({ length: welcome }, (_, index) => (
          <AddSlot key={`nice-${index}`} kind={kind} look="bonus" options={options} noun={noun} onPick={(id) => onAdd(id, false)} />
        ))}
        {needed + welcome === 0 && <AddSlot kind={kind} look="plus" options={options} noun={noun} onPick={(id) => onAdd(id, false)} />}
      </div>
      <div className="lg:border-l lg:border-dashed lg:border-neutral-300 lg:pl-3">
        <p className="mb-1.5 text-[11px] text-neutral-500">Backups</p>
        <div className="flex flex-wrap items-center gap-x-2 gap-y-3">
          {backups.map((item) => (
            <Tile key={item.id} r={r} item={item} mark={markOf(item)} onPick={() => onPick(item)} />
          ))}
          <AddSlot kind={kind} look="plus" options={options} noun={noun} onPick={(id) => onAdd(id, true)} />
        </div>
      </div>
    </section>
  )
}

// The pages or pixels the whole setup is checked against: one pill each, in the kind's own colour (the same
// orange and pink as the Infrastructure map), opened to change them
const NEEDED = {
  page: { dot: 'bg-orange-500', edge: 'hover:border-orange-400', title: 'Pages every profile needs', add: 'Add pages' },
  pixel: { dot: 'bg-pink-500', edge: 'hover:border-pink-400', title: 'Pixels every ad account needs', add: 'Add pixels' },
} as const

function Needed({ kind, items, options, onAdd, onRemove }: { kind: 'page' | 'pixel'; items: Item[]; options: Option[]; onAdd: (id: string) => void; onRemove: (id: string) => void }) {
  const Icon = KINDS[kind].icon
  const look = NEEDED[kind]
  const badge = (
    <span className={`inline-flex size-6 shrink-0 items-center justify-center rounded-full text-white ${look.dot}`}>
      <Icon className="size-3.5" strokeWidth={2.5} />
    </span>
  )
  return (
    <Popover.Root>
      <Popover.Trigger
        aria-label={look.title}
        className={`inline-flex h-9 max-w-64 items-center gap-2 rounded-full border-[1.5px] bg-white pr-2.5 pl-1.5 text-sm focus-visible:outline-2 focus-visible:outline-blue-700 ${
          items.length ? 'border-neutral-300' : 'border-dashed border-neutral-300'
        } ${look.edge}`}
      >
        {badge}
        {items.length ? <span className="truncate font-medium">{items[0].name}</span> : <span className="text-neutral-500">{look.add}</span>}
        {items.length > 1 && <span className="shrink-0 rounded-full border border-neutral-300 px-1.5 text-xs font-semibold text-neutral-600 tabular-nums">+{items.length - 1}</span>}
        <ChevronDown className="size-3.5 shrink-0 text-neutral-400" />
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content align="start" sideOffset={6} className="z-50 w-80 rounded-2xl border border-neutral-200 bg-white p-3.5 shadow-lg">
          <p className="flex items-center gap-2 text-sm font-semibold">
            {badge}
            {look.title}
          </p>
          <ul className="mt-2.5 space-y-1">
            {items.map((item) => (
              <li key={item.id} className="flex items-center gap-2 rounded-lg border border-neutral-200 py-1 pr-1 pl-2.5 text-sm">
                <span className="min-w-0 flex-1 truncate font-medium" title={item.name}>
                  {item.name}
                </span>
                <button onClick={() => onRemove(item.id)} aria-label={`Remove ${item.name}`} className="inline-flex size-6 items-center justify-center rounded-full text-neutral-500 hover:bg-neutral-100 hover:text-neutral-900">
                  <X className="size-3.5" />
                </button>
              </li>
            ))}
          </ul>
          <Combobox value="" options={options} placeholder={items.length ? 'Add another' : look.add} noun={KINDS[kind].plural.toLowerCase()} onValueChange={(id) => id && onAdd(id)} className="mt-2 w-full" />
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  )
}

// What the tapped asset still needs, in one line
function Needs({ r, data, item, onTool, onRemove }: { r: Resolved; data: Data; item: Item; onTool: (tool: Tool, profileId: string | undefined) => void; onRemove: () => void }) {
  const links = linksOf(r, item)
  const missing = links.filter((link) => !link.ok)
  const employee = links.filter((link) => link.employee)
  const ways = item.kind === 'adAccount' ? waysIn(r, item) : undefined
  return (
    <div className="mt-2 flex flex-wrap items-baseline gap-x-2 gap-y-1 rounded-xl border border-neutral-200 px-3.5 py-2.5 text-sm">
      <span className="font-semibold">{item.name}</span>
      {missing.length ? (
        <>
          <span className="text-amber-700">needs</span>
          <span>{missing.map((link) => link.target.name).join(' · ')}</span>
        </>
      ) : (
        <span className="text-emerald-700">{links.length ? 'connected to everything' : 'nothing to connect yet'}</span>
      )}
      {employee.length > 0 && <span className="text-amber-700">· employee in {employee.map((link) => link.target.name).join(', ')}</span>}
      {ways && !ways.safe && <span className="text-amber-700">· not backed up</span>}
      <span className="flex-1" />
      {/* which outside tool logs in as this profile: tap to set, tap again to clear */}
      {item.kind === 'profile' &&
        TOOLS.map((tool) => {
          const on = data.tools[tool]?.profileId === item.id
          return (
            <button
              key={tool}
              onClick={() => onTool(tool, on ? undefined : item.id)}
              aria-pressed={on}
              aria-label={tool}
              className={`inline-flex items-center gap-1.5 self-center rounded-full border-[1.5px] py-0.5 pr-2.5 pl-1.5 text-xs font-medium focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700 ${
                on ? 'border-blue-700 text-neutral-900' : 'border-neutral-200 text-neutral-500 hover:border-neutral-400 hover:text-neutral-900'
              }`}
            >
              <RoleMark role={tool} className={`size-4 ${on ? '' : 'opacity-50 grayscale'}`} />
              {tool}
              {on && <Check className="size-3 text-blue-700" strokeWidth={3.5} />}
            </button>
          )
        })}
      <button onClick={onRemove} className="text-xs text-neutral-500 underline-offset-2 hover:text-neutral-900 hover:underline">
        Remove from setup
      </button>
    </div>
  )
}

// Small logos beside a profile's name: what it is used for
// `pinned`: on a tile they sit on its top edge like badges, so the name keeps its room (Jay, 2026-12-24);
// the white behind them hides the tile's border there.
function RoleMarks({ item, pinned }: { item: Item; pinned?: boolean }) {
  const roles = useContext(Roles)(item)
  if (!roles.length) return null
  return (
    <span className={pinned ? 'absolute -top-[9px] right-3 flex items-center gap-1 rounded-full bg-white px-1' : 'flex shrink-0 items-center gap-1'}>
      {roles.map((role) => (
        <Tip key={role} label={ROLE_SAYS[role]}>
          {/* the span takes the tooltip, so the logo inside can be a plain image */}
          <span className="inline-flex">
            <RoleMark role={role} />
          </span>
        </Tip>
      ))}
    </span>
  )
}

// The three levels as buttons: a ring with the level's number that fills up, a tick once it is done.
// The first one not finished is the one to play (amber edge). Pressing one opens its table.
function Levels({ list, open, onOpen }: { list: Level[]; open?: number; onOpen: (n: number) => void }) {
  const done = list.map((level) => level.need > 0 && level.have === level.need)
  const current = done.indexOf(false)
  return (
    <div role="group" aria-label="Levels" className="flex items-center">
      <span className="mr-2 text-[11px] font-bold tracking-wider text-neutral-500 uppercase">Levels</span>
      {list.map((level, index) => (
        <Fragment key={index}>
          {index > 0 && <span aria-hidden className={`h-0.5 w-3 ${done[index - 1] ? 'bg-emerald-500' : 'bg-neutral-200'}`} />}
          <LevelButton n={index + 1} level={level} done={done[index]} current={index === current} open={open === index + 1} onOpen={() => onOpen(index + 1)} />
        </Fragment>
      ))}
    </div>
  )
}

function LevelButton({ n, level, done, current, open, onOpen }: { n: number; level: Level; done: boolean; current: boolean; open: boolean; onOpen: () => void }) {
  // the same short pop as a tile, when the level is finished while the page is open
  const [pop, setPop] = useState(false)
  const was = useRef(done)
  useEffect(() => {
    const before = was.current
    was.current = done
    if (before || !done) return
    setPop(true)
    const timer = setTimeout(() => setPop(false), 700)
    return () => clearTimeout(timer)
  }, [done])
  const edge = open
    ? 'border-blue-700 ring-2 ring-blue-700/20'
    : done
      ? 'border-emerald-500 hover:border-emerald-600'
      : current
        ? 'border-amber-400 hover:border-amber-500'
        : 'border-neutral-200 hover:border-neutral-400'
  return (
    <button
      onClick={onOpen}
      aria-expanded={open}
      aria-label={`Level ${n}: ${LEVELS[n - 1].name}, ${level.have} of ${level.need}`}
      data-level={n}
      data-done={done}
      className={`inline-flex h-9 items-center gap-2 rounded-full border-[1.5px] bg-white pr-3 pl-1.5 text-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700 ${edge} ${pop ? 'motion-safe:animate-pop' : ''}`}
    >
      {done ? (
        <span className="inline-flex size-6 items-center justify-center rounded-full bg-emerald-600 text-white">
          <Check className="size-3.5" strokeWidth={3.5} />
        </span>
      ) : (
        <span className="relative inline-flex">
          <Ring have={level.have} need={level.need} className="size-6" />
          <span aria-hidden className="absolute inset-0 flex items-center justify-center text-[10px] font-bold text-neutral-700">
            {n}
          </span>
        </span>
      )}
      <span className="font-medium">{LEVELS[n - 1].name}</span>
      <span className={`text-xs tabular-nums ${done ? 'text-emerald-700' : 'text-neutral-500'}`}>
        {level.have}/{level.need}
      </span>
    </button>
  )
}

// One level's table. Level 1 is reach by any route (plain crosses); levels 2 and 3 are the wiring. Backups are listed after the main rows, lighter: they are not part of the count.
// The share plan for the level (what to do, most useful first) stays folded away until asked for.
function LevelTable({ r, data, n, level, picked, onChanged }: { r: Resolved; data: Data; n: number; level: Level; picked?: Item; onChanged: () => void }) {
  const [plan, setPlan] = useState(false)
  // the share whose link was copied last: its steps stay on screen until closed
  const [help, setHelp] = useState<ShareHelp>()
  // level 1: the cross whose options are open, and which of them is being followed
  const [reach, setReach] = useState<{ profile: Item; account: Item; list: ReachOption[]; pick: number }>()
  const [copied, setCopied] = useState('')
  async function copy(value: string) {
    try {
      await navigator.clipboard.writeText(value)
      setCopied(value)
    } catch {
      // a browser that will not let the page copy: the text is on screen to copy by hand
      setCopied('')
    }
  }
  // A pixel onto an ad account, or a page to a profile: these the dashboard really sends to Facebook.
  // The answer says what happened in Facebook's own terms; when it is done the cross becomes a tick.
  const { expire } = useAuth()
  const [busy, setBusy] = useState('')
  const [told, setTold] = useState<{ tone: 'good' | 'wait' | 'bad'; title: string; text: string; link?: string }>()
  async function act(row: Item, column: Item, kind: Kind) {
    setBusy(`${row.id}|${column.id}`)
    setTold(undefined)
    const title = `${column.name} → ${row.name}:`
    try {
      // the setup's own businesses first, when there is a choice of business to do it through
      const bmIds = r.allBms.map((bm) => bm.id)
      const answer =
        kind === 'pixel'
          ? await api<AssetShare>('/facebook/pixels/share', { method: 'POST', body: { pixelId: column.id, adAccountId: row.id, bmIds } })
          : await api<AssetShare>('/facebook/pages/share', { method: 'POST', body: { pageId: column.id, profileId: row.id, bmIds } })
      setTold({
        tone: answer.state === 'connected' ? 'good' : answer.state === 'pending' ? 'wait' : 'bad',
        title,
        text: answer.detail,
        link: answer.acceptIn ? `https://business.facebook.com/latest/settings/requests/?business_id=${answer.acceptIn.fbId}` : undefined,
      })
      if (answer.state === 'connected') onChanged()
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) expire()
      else setTold({ tone: 'bad', title, text: (err as Error).message })
    }
    setBusy('')
  }
  const share = (next: ShareHelp) => {
    setHelp(next)
    // option 1's link is on the clipboard straight away; the other tab copies its own
    void copy(next.ways[0].link)
  }
  // The steps follow the tile picked above (Jay, 2026-12-26: with TB Ad Acc 1 picked the box still showed the
  // steps of the account whose link was copied before, and he shared that one). A picked row of this table moves
  // the open box to that row, the same BM when it is still missing there; with nothing to share it closes.
  // Nothing is copied here: the clipboard only ever follows a press.
  const pickedId = picked?.id
  useEffect(() => {
    if (!picked || !help || picked.id === help.item.id || picked.kind !== help.item.kind) return
    const missing = r.allBms
      .filter((bm) => !isDown(bm) && !isDown(picked) && (n === 3 ? !bmHasAccount(bm, picked) : !inBm(picked, bm)))
      .sort((a, b) => Number(b.id === help.bm.id) - Number(a.id === help.bm.id))
    const next = missing.map((bm) => (n === 3 ? shareHelp(data, r, picked, bm) : inviteHelp(data, r, picked, bm))).find(Boolean)
    setHelp(next)
    setCopied('')
    // only a change of the picked tile moves the box
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pickedId])
  const list = todos(r).filter((todo) => todo.level === n)
  const spare = new Set([...r.backupProfiles, ...r.backupBms, ...r.backupAdAccounts].map((item) => item.id))
  const done = level.need > 0 && level.have === level.need
  return (
    <section aria-label={`Level ${n}`} className="mt-6">
      <h2 className="mb-2.5 flex flex-wrap items-baseline gap-x-2.5 gap-y-1 text-sm">
        <span className="text-[11px] font-bold tracking-wider text-neutral-500 uppercase">Level {n}</span>
        <span className="font-semibold">{LEVELS[n - 1].goal}</span>
        <span className={`tabular-nums ${done ? 'text-emerald-700' : 'text-amber-700'}`}>
          {level.have}/{level.need}
        </span>
      </h2>
      {/* the box takes the width of the table under it (never narrower than its five steps need) */}
      <div className="w-fit max-w-full min-w-[min(46rem,100%)]">
        {n === 1 && reach && (
          <ShareBox
            key={`${reach.list[reach.pick].help.item.id}${reach.list[reach.pick].help.bm.id}`}
            help={reach.list[reach.pick].help}
            copied={copied}
            onCopy={copy}
            onClose={() => setReach(undefined)}
            onChanged={onChanged}
            lead={
              <ReachOptions
                profile={reach.profile}
                account={reach.account}
                list={reach.list}
                pick={reach.pick}
                onPick={(pick) => {
                  setReach({ ...reach, pick })
                  void copy(reach.list[pick].help.ways[0].link)
                }}
              />
            }
          />
        )}
        {told && (
          <div role="status" data-told={told.tone} className={`mb-3 flex w-0 min-w-full flex-wrap items-center gap-x-3 gap-y-1.5 rounded-xl border-[1.5px] px-3.5 py-2.5 text-sm ${TOLD[told.tone]}`}>
            {told.tone === 'good' ? <Check className="size-4 shrink-0" strokeWidth={3} /> : told.tone === 'wait' ? <Clock className="size-4 shrink-0" /> : <X className="size-4 shrink-0" strokeWidth={3} />}
            <span className="min-w-0 flex-1 text-neutral-900">
              <b className="font-semibold">{told.title}</b> {told.text}
            </span>
            {told.link && (
              <button onClick={() => copy(told.link!)} className="inline-flex items-center gap-1 rounded-full border border-neutral-300 bg-white px-2 py-0.5 text-xs font-medium text-neutral-700 hover:border-blue-600 hover:text-blue-700">
                <Link2 className="size-3.5" />
                {copied === told.link ? 'Accept link copied' : 'Copy accept link'}
              </button>
            )}
            <button onClick={() => setTold(undefined)} aria-label="Close" className="inline-flex size-6 items-center justify-center rounded-full text-neutral-500 hover:bg-neutral-100">
              <X className="size-3.5" />
            </button>
          </div>
        )}
        {n !== 1 && help && <ShareBox key={`${help.item.id}${help.bm.id}`} help={help} copied={copied} onCopy={copy} onClose={() => setHelp(undefined)} onChanged={onChanged} />}
        {n === 1 && (
          <Grid
            title="Ad accounts – Profiles"
            spare={spare}
            rows={r.allAccounts}
            onOptions={(account, profile) => {
              const list = reachOptions(data, r, profile, account)
              if (!list.length) return
              setReach({ profile, account, list, pick: 0 })
              // the suggested way's link is on the clipboard straight away
              void copy(list[0].help.ways[0].link)
            }}
            groups={[
              {
                kind: 'profile',
                columns: r.allProfiles,
                // a cross with a way out offers its options; dead assets get none
                cell: (account, profile) => (reaches(profile, account) ? { ok: true } : { ok: false, options: !isDown(account) && !isDown(profile) && reachOptions(data, r, profile, account).length > 0 }),
              },
            ]}
          />
        )}
        {n === 2 && (
          <Grid
            title="Profiles – BMs"
            spare={spare}
            rows={r.allProfiles}
            onShare={share}
            onAct={act}
            busy={busy}
            groups={[
              {
                kind: 'bm',
                columns: r.allBms,
                cell: (profile, bm) => {
                  // not in the business yet: the cross comes with the link and steps to invite it by hand
                  if (!inBm(profile, bm)) return { ok: false, share: isDown(profile) || isDown(bm) ? undefined : inviteHelp(data, r, profile, bm) }
                  const role = roleIn(profile, bm)
                  return role === 'admin' ? { ok: true, label: 'Admin' } : role === 'employee' ? { ok: true, label: 'Employee', tone: 'amber' as Tone } : { ok: true }
                },
              },
              // a page can really be assigned from here, when a business the profile is in holds it
              { kind: 'page', columns: r.pages, cell: (profile, page) => (profileHasPage(profile, page) ? { ok: true } : { ok: false, act: !isDown(profile) }) },
            ]}
          />
        )}
        {n === 3 && (
          <Grid
            title="Ad accounts – BMs"
            spare={spare}
            rows={r.allAccounts}
            onShare={share}
            onAct={act}
            busy={busy}
            groups={[
              {
                kind: 'bm',
                columns: r.allBms,
                // a missing share comes with the link and steps to do it by hand; dead assets get none
                cell: (account, bm) => (bmHasAccount(bm, account) ? { ok: true } : { ok: false, share: isDown(account) || isDown(bm) ? undefined : shareHelp(data, r, account, bm) }),
              },
              // a pixel can really be attached from here
              { kind: 'pixel', columns: r.pixels, cell: (account, pixel) => (accountHasPixel(account, pixel) ? { ok: true } : { ok: false, act: !isDown(account) }) },
            ]}
          />
        )}
      </div>
      {list.length > 0 && (
        <>
          <button onClick={() => setPlan(!plan)} aria-expanded={plan} className="mt-4 inline-flex items-center gap-1 text-xs text-neutral-500 hover:text-neutral-900">
            Share plan
            <ChevronDown className={`size-3.5 ${plan ? 'rotate-180' : ''}`} />
          </button>
          {plan && (
            <ol className="mt-2 divide-y divide-neutral-100 rounded-xl border border-neutral-200">
              {list.map((todo, index) => (
                <li key={todo.key} className={`flex items-center gap-3 px-4 py-2 text-sm ${todo.spare ? 'text-neutral-500' : ''}`} title={todo.how}>
                  <span className="w-5 shrink-0 text-right text-neutral-400 tabular-nums">{index + 1}</span>
                  {todo.text}
                  {todo.spare && <span className="text-xs text-neutral-400">backup</span>}
                </li>
              ))}
            </ol>
          )}
        </>
      )}
    </section>
  )
}

interface Cell {
  ok: boolean
  label?: string
  tone?: Tone
  // a missing share that staff can do by hand: the cross then offers its link
  share?: ShareHelp
  // a reach cross with more than one way out: the cross then offers the options
  options?: boolean
  // a share our app may really send (a pixel onto an ad account, a page to a profile): the cross gets a Share button
  act?: boolean
}

// The two ways wear their own colour, so staff can tell at a glance which one they are following
const WAY = {
  // Send is blue and Request violet (Jay, 2026-12-24)
  send: { title: 'Send it', ink: 'text-blue-700', dot: 'bg-blue-600', edge: 'border-blue-600', button: 'bg-blue-700 hover:bg-blue-800' },
  request: { title: 'Request it', ink: 'text-violet-700', dot: 'bg-violet-600', edge: 'border-violet-600', button: 'bg-violet-700 hover:bg-violet-800' },
  invite: { title: 'Invite', ink: 'text-blue-700', dot: 'bg-blue-600', edge: 'border-blue-600', button: 'bg-blue-700 hover:bg-blue-800' },
} as const

// what the server says after really sending a share
interface AssetShare {
  state: 'connected' | 'pending' | 'failed' | 'unknown'
  detail: string
  acceptIn?: { id: string; fbId: string; name: string }
}
const TOLD = { good: 'border-emerald-500 text-emerald-700', wait: 'border-violet-500 text-violet-700', bad: 'border-red-400 text-red-600' }

interface ShareCheck {
  state: 'connected' | 'pending' | 'none' | 'unknown'
  detail?: string
}

// What opens when "Copy link" beside a cross is pressed: how to get this ad account into this business by hand.
// One way at a time, chosen with the tabs at the top right (Jay's pick, 2026-12-24), its steps as small tiles
// across the width, and a button that asks Facebook about this one share (no whole sync).
function ShareBox({ help, copied, onCopy, onClose, onChanged, lead }: { help: ShareHelp; copied: string; onCopy: (value: string) => void; onClose: () => void; onChanged: () => void; lead?: ReactNode }) {
  const { expire } = useAuth()
  const waiting = useContext(Waiting)
  const [checking, setChecking] = useState(false)
  const [result, setResult] = useState<ShareCheck>()
  const [kind, setKind] = useState<ShareWay['kind']>()
  const chosen = help.ways.find((way) => way.kind === kind) ?? help.ways[0]
  const ItemIcon = KINDS[help.item.kind].icon
  const BmIcon = KINDS.bm.icon
  // a new share starts with no answer
  useEffect(() => setResult(undefined), [help.item.id, help.bm.id])

  async function check() {
    setChecking(true)
    try {
      // who might be able to see the account: everyone the steps name (the owner of a personal account is only known here)
      const profileIds = [...new Set([...(help.ownerProfile ? [help.ownerProfile.id] : []), ...help.ways.flatMap((way) => [...way.openAs, ...(way.accept?.openAs ?? [])]).map((profile) => profile.id)])]
      // one look at Facebook: is the profile in the business, or does the business have the ad account
      const answer =
        help.item.kind === 'profile'
          ? await api<ShareCheck>('/facebook/members/check', { method: 'POST', body: { profileId: help.item.id, bmId: help.bm.id } })
          : await api<ShareCheck>('/facebook/shares/check', { method: 'POST', body: { adAccountId: help.item.id, bmId: help.bm.id, profileIds } })
      setResult(answer)
      // remembered on the setup, so the table shows "waiting" after a refresh too
      if (answer.state !== 'unknown') waiting.note(pendingKey(help.item, help.bm), answer.state === 'pending' ? answer.detail || 'PENDING' : undefined)
      // connected: the server has written the link, so the cross becomes a tick on reload
      if (answer.state === 'connected') onChanged()
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) expire()
      else setResult({ state: 'unknown', detail: (err as Error).message })
    }
    setChecking(false)
  }

  const RESULT = {
    connected: { text: 'Done', look: 'border-emerald-500 text-emerald-700' },
    // Facebook says what an invite is waiting for
    pending: { text: result?.detail === 'PENDING_INTEGRITY_REVIEW' ? `Needs another admin of ${help.bm.name} to approve` : 'Waiting to be accepted', look: 'border-violet-500 text-violet-700' },
    none: { text: 'Not there yet', look: 'border-neutral-300 text-neutral-700' },
    unknown: { text: 'Could not check', look: 'border-amber-400 text-amber-700' },
  }
  return (
    <div role="status" className="mb-3 w-0 min-w-full rounded-2xl border-[1.5px] border-neutral-300 bg-white p-4 text-sm shadow-sm">
      {lead}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 lg:flex-nowrap">
        <p className="flex min-w-0 items-center gap-2 text-base font-semibold">
          <ItemIcon className="size-4 shrink-0 text-neutral-500" />
          <span className="truncate">{help.item.name}</span>
          {/* the ad account's own number, so the box can never be read as another account's */}
          {help.item.kind === 'adAccount' && <span data-box-id className="shrink-0 text-xs font-normal text-neutral-500 tabular-nums">{help.item.fbId}</span>}
          <ArrowRight className="size-4 shrink-0 text-neutral-400" />
          <BmIcon className="size-4 shrink-0 text-neutral-500" />
          <span className="truncate">{help.bm.name}</span>
        </p>
        {/* one short fact that changes what to do (who holds the account decides where a request is accepted) */}
        {help.note && (
          <span
            data-owner={help.note.tone === 'amber' ? 'personal' : 'bm'}
            className={`shrink-0 rounded-full border px-2.5 py-0.5 text-xs font-medium whitespace-nowrap ${help.note.tone === 'amber' ? 'border-amber-400 text-amber-700' : 'border-neutral-300 text-neutral-600'}`}
          >
            {help.note.text}
          </span>
        )}
        <span className="flex-1" />
        {/* the two ways as one joined switch: the chosen half is filled with its own colour */}
        <div role="tablist" aria-label="How to share it" className="inline-flex shrink-0 rounded-full border-[1.5px] border-neutral-300 bg-white p-0.5">
          {help.ways.map((way) => {
            const look = WAY[way.kind]
            const active = way === chosen
            return (
              <button
                key={way.kind}
                role="tab"
                aria-selected={active}
                data-tab={way.kind}
                onClick={() => {
                  setKind(way.kind)
                  // the chosen way's link replaces the other on the clipboard, so a paste cannot open the wrong screen
                  onCopy(way.link)
                }}
                className={`inline-flex items-center gap-2 rounded-full px-3.5 py-1 text-sm font-semibold whitespace-nowrap focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700 ${
                  active ? `text-white ${look.button}` : `hover:bg-neutral-100 ${look.ink}`
                }`}
              >
                {look.title}
                <span className={`font-normal ${active ? 'text-white/85' : 'text-neutral-500'}`}>from {way.fromName}</span>
              </button>
            )
          })}
        </div>
        <button onClick={onClose} aria-label="Close" className="inline-flex size-7 items-center justify-center rounded-full text-neutral-500 hover:bg-neutral-100">
          <X className="size-4" />
        </button>
      </div>

      <ShareSteps key={chosen.kind} way={chosen} help={help} copied={copied} onCopy={onCopy} />

      <div className="mt-4 flex flex-wrap items-center gap-3">
        <Tip label="Looks on Facebook at this one share only">
          {/* in the colour of the step numbers above it */}
          <button onClick={check} disabled={checking} className={`inline-flex items-center gap-1.5 rounded-full px-4 py-1.5 text-sm font-semibold text-white disabled:opacity-70 ${WAY[chosen.kind].button}`}>
            <RefreshCcw className={`size-4 ${checking ? 'animate-spin' : ''}`} />
            {checking ? 'Checking…' : 'Check'}
          </button>
        </Tip>
        {result && (
          <span data-check={result.state} className={`inline-flex items-center gap-1.5 rounded-full border-[1.5px] px-3 py-1 font-medium ${RESULT[result.state].look}`}>
            {result.state === 'connected' && <Check className="size-4" strokeWidth={3} />}
            {RESULT[result.state].text}
            {result.state === 'unknown' && result.detail ? `: ${result.detail}` : ''}
          </span>
        )}
      </div>
    </div>
  )
}

// Level 1 only: the ways out for a profile that cannot reach an ad account, the suggested one first. Picking one
// shows its steps underneath (the same box as the other levels).
function ReachOptions({ profile, account, list, pick, onPick }: { profile: Item; account: Item; list: ReachOption[]; pick: number; onPick: (pick: number) => void }) {
  return (
    <div className="mb-4 border-b border-neutral-200 pb-4">
      <p className="flex flex-wrap items-center gap-x-1.5 text-sm">
        <Lightbulb className="size-4 text-amber-500" />
        <b className="font-semibold">{profile.name}</b> cannot reach <b className="font-semibold">{account.name}</b>
        <span className="text-neutral-500">· {list.length === 1 ? 'one way to fix it' : `${list.length} ways to fix it`}</span>
      </p>
      <div role="radiogroup" aria-label="Ways to fix it" className="mt-2.5 grid gap-2 [grid-template-columns:repeat(auto-fit,minmax(15rem,1fr))]">
        {list.map((option, index) => (
          <button
            key={option.text}
            role="radio"
            aria-checked={index === pick}
            data-option={option.kind}
            onClick={() => onPick(index)}
            className={`rounded-xl border-[1.5px] px-3 py-2 text-left focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700 ${
              index === pick ? 'border-blue-700 ring-2 ring-blue-700/20' : 'border-neutral-200 hover:border-neutral-400'
            }`}
          >
            <span className="flex items-center gap-1.5 text-[11px] font-bold tracking-wide uppercase">
              {index === 0 ? (
                <span className="inline-flex items-center gap-1 text-emerald-700">
                  <Star className="size-3 fill-current" />
                  Suggested
                </span>
              ) : (
                <span className="text-neutral-400">Option {index + 1}</span>
              )}
            </span>
            <span className="mt-0.5 block font-semibold">{option.text}</span>
            <span className="mt-0.5 block text-xs text-neutral-500">
              clears {option.fixes} {option.fixes === 1 ? 'cross' : 'crosses'}
              {option.ours ? '' : ' · a BM outside this setup'}
            </span>
          </button>
        ))}
      </div>
    </div>
  )
}

// One way, as tiles from left to right: a number with a line running to the next one, a logo or an icon,
// what to do in a few words, and under it the names, button or ID that step needs.
function ShareSteps({ way, help, copied, onCopy }: { way: ShareWay; help: ShareHelp; copied: string; onCopy: (value: string) => void }) {
  const look = WAY[way.kind]
  const on = copied === way.link
  // the profiles that can do a step, one under the other
  const people = (profiles: Item[], fallback: string, caption?: string) =>
    profiles.length ? (
      <span className="flex flex-col items-start gap-1">
        {profiles.slice(0, 2).map((profile) => (
          <span key={profile.id} className="inline-flex max-w-full items-center gap-1.5 rounded-full border border-neutral-300 py-0.5 pr-2.5 pl-1.5 text-xs font-semibold">
            <User className="size-3.5 shrink-0 text-neutral-500" />
            <span className="truncate">{profile.name}</span>
          </span>
        ))}
        <span className="text-[11px] text-neutral-500">{caption ?? (profiles.length > 1 ? 'either one' : '')}</span>
      </span>
    ) : (
      <span className="block text-xs font-semibold text-amber-700">
        {fallback}
        {caption && <span className="block font-normal text-neutral-500">{caption}</span>}
      </span>
    )
  const mark = (Icon: typeof User) => (
    <span className={`inline-flex size-9 items-center justify-center rounded-xl border-[1.5px] ${look.edge} ${look.ink}`}>
      <Icon className="size-[18px]" />
    </span>
  )
  const small = (link: string, label: string, done: string) => (
    <button onClick={() => onCopy(link)} className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-xs font-medium ${copied === link ? 'border-emerald-500 text-emerald-700' : 'border-neutral-300 text-neutral-700 hover:border-blue-600 hover:text-blue-700'}`}>
      {copied === link ? <Check className="size-3.5" strokeWidth={3} /> : <Link2 className="size-3.5" />}
      {copied === link ? done : label}
    </button>
  )
  const tiles: { art: ReactNode; title: string; body: ReactNode }[] = [
    {
      art: <img src={adspower} alt="AdsPower" className="size-9 rounded-xl" />,
      title: 'Open AdsPower as',
      body: people(way.openAs, way.personal ? 'the profile that owns the account' : `an admin of ${way.fromName} (none of our profiles is one)`),
    },
    {
      art: mark(ClipboardPaste),
      title: 'Paste the link',
      body: (
        <>
          <span className="block text-xs text-neutral-500">in the address bar</span>
          <button onClick={() => onCopy(way.link)} className={`mt-1.5 inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-semibold text-white ${look.button}`}>
            {on ? <Check className="size-3.5" strokeWidth={3} /> : <Link2 className="size-3.5" />}
            {on ? 'Link copied' : 'Copy link'}
          </button>
        </>
      ),
    },
    way.kind === 'invite'
      ? {
          art: mark(UserPlus),
          title: 'Invite people',
          body: way.paste ? (
            <>
              <span className="block text-xs text-neutral-500">and paste this profile’s email</span>
              <CopyId value={way.paste} copied={copied} onCopy={onCopy} />
            </>
          ) : (
            <span className="block text-xs font-semibold text-amber-700">type the profile’s email (none is stored for it)</span>
          ),
        }
      : way.kind === 'request'
      ? {
          art: mark(FilePlus2),
          title: 'Add, then Request access',
          body: (
            <>
              <span className="block text-xs text-neutral-500">to an ad account, and paste its ID</span>
              <CopyId value={way.paste} copied={copied} onCopy={onCopy} />
            </>
          ),
        }
      : {
          art: mark(Handshake),
          title: way.personal ? `Add ${help.bm.name} as a partner` : 'Assign partner',
          body: (
            <>
              <span className="block text-xs text-neutral-500">{way.personal ? 'in the ad account’s settings, with its Business ID' : `choose Business ID and paste ${help.bm.name}’s`}</span>
              <CopyId value={way.paste} copied={copied} onCopy={onCopy} />
            </>
          ),
        },
    way.kind === 'invite'
      ? {
          art: mark(ShieldCheck),
          title: 'Full control, then send',
          body: (
            <>
              <span className="block text-xs text-neutral-500">if it asks for approval, another admin opens this first</span>
              {way.review && <span className="mt-1 block">{small(way.review, 'Copy approve link', 'Approve link copied')}</span>}
            </>
          ),
        }
      : way.kind === 'request'
      ? { art: mark(ShieldCheck), title: 'Full control, then send', body: <span className="block text-xs text-neutral-500">the owner now has to accept</span> }
      : { art: mark(ShieldCheck), title: 'Full control, then confirm', body: <span className="block text-xs text-neutral-500">that is the last click</span> },
  ]
  // Both ways have five tiles, so the box keeps one size whichever tab is open (Jay, 2026-12-24).
  // Sending ends with "nothing to accept" where a request ends with "accept it".
  if (!way.accept) {
    tiles.push({
      art: mark(BadgeCheck),
      title: 'Nothing to accept',
      body: (
        <>
          <span className="block text-xs text-neutral-500">Done at once: the owner is the one giving it</span>
          {way.review && (
            <span className="mt-1 block" title="Only needed if Facebook asks for a second admin of the owner to approve">
              {small(way.review, 'Copy review link', 'Review link copied')}
            </span>
          )}
        </>
      ),
    })
  }
  if (way.accept) {
    tiles.push({
      art: mark(CheckCheck),
      title: 'Accept it as',
      body: (
        <>
          {people(way.accept.openAs, way.accept.who, way.accept.where)}
          {way.accept.link && <span className="mt-1 block">{small(way.accept.link, 'Copy accept link', 'Accept link copied')}</span>}
        </>
      ),
    })
  }
  return (
    // five equal columns and one height, the same for both ways; narrower screens stack them
    <ol data-way={way.kind} data-on={on} className="mt-4 grid grid-cols-2 gap-x-3 gap-y-5 sm:grid-cols-3 lg:min-h-[12.5rem] lg:grid-cols-5">
      {tiles.map((tile, index) => (
        <li key={tile.title}>
          <div className="flex items-center gap-2">
            <span className={`inline-flex size-6 shrink-0 items-center justify-center rounded-full text-xs font-bold text-white ${look.dot}`}>{index + 1}</span>
            <span aria-hidden className="h-0.5 flex-1 rounded-full bg-neutral-200" />
          </div>
          <div className="mt-2.5 pr-3">
            {tile.art}
            <p className="mt-2 mb-1.5 font-semibold">{tile.title}</p>
            {tile.body}
          </div>
        </li>
      ))}
    </ol>
  )
}

// an id to paste on Facebook, as a small tag with its own copy button
function CopyId({ value, copied, onCopy }: { value: string; copied: string; onCopy: (value: string) => void }) {
  const done = copied === value
  return (
    <button
      onClick={() => onCopy(value)}
      aria-label={`Copy ${value}`}
      className={`mt-1 inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5 align-middle text-[13px] font-semibold tabular-nums ${done ? 'border-emerald-500 text-emerald-700' : 'border-neutral-300 hover:border-blue-600 hover:text-blue-700'}`}
    >
      {value}
      {done ? <Check className="size-3.5" strokeWidth={3} /> : <Copy className="size-3.5 text-neutral-400" />}
    </button>
  )
}

interface GridGroup {
  kind: Kind
  columns: Item[]
  cell: (row: Item, column: Item) => Cell
}

// Ticks and crosses. Nothing here pretends to send a share (Jay, 2026-12-24: "only things that work"): a cross
// that carries `share` has one real button beside it, which copies the link to the right Facebook screen.
function Grid({
  title,
  rows,
  groups,
  spare,
  onShare,
  onOptions,
  onAct,
  busy,
}: {
  title: string
  rows: Item[]
  groups: GridGroup[]
  spare?: Set<string>
  onShare?: (share: ShareHelp) => void
  onOptions?: (row: Item, column: Item) => void
  // really sends the share to Facebook; `busy` is the "<row id>|<column id>" being sent now
  onAct?: (row: Item, column: Item, kind: Kind) => void
  busy?: string
}) {
  const waitingMap = useContext(Waiting).map
  const shown = groups.filter((group) => group.columns.length)
  // the first column of every group after the first carries the dividing line
  const columns = shown.flatMap((group, g) =>
    group.columns.map((column, c) => ({
      group,
      column,
      divide: g > 0 && c === 0,
    })),
  )
  const LINE = 'border-l-2 border-l-neutral-300'
  const GONE = 'text-red-600 line-through'
  // a name, lighter and tagged when it is a backup, with what the profile is used for beside it
  const name = (item: Item) => (
    <>
      <span className={`truncate ${isDown(item) ? GONE : spare?.has(item.id) ? 'text-neutral-500' : ''}`}>{item.name}</span>
      {spare?.has(item.id) && <span className="shrink-0 text-[10px] font-medium tracking-wide text-neutral-400 uppercase">backup</span>}
      <RoleMarks item={item} />
    </>
  )
  return (
    <div className="mt-4 w-fit max-w-full overflow-x-auto rounded-xl border border-neutral-200 first:mt-0">
      <table className="table-fixed text-sm">
        <colgroup>
          <col className="w-56" />
          {columns.map(({ column }) => (
            <col key={column.key} className="w-56" />
          ))}
        </colgroup>
        <thead>
          <tr className="border-b border-neutral-200 text-left text-xs text-neutral-600">
            <th scope="col" className="px-4 py-2.5 font-semibold">
              {title}
            </th>
            {columns.map(({ group, column, divide }) => {
              const Icon = KINDS[group.kind].icon
              return (
                <th key={column.key} scope="col" className={`px-4 py-2.5 font-medium ${divide ? LINE : ''}`}>
                  <span className="flex items-center gap-1.5" title={column.name}>
                    <Icon className="size-3.5 shrink-0 text-neutral-400" />
                    {name(column)}
                  </span>
                </th>
              )
            })}
          </tr>
        </thead>
        <tbody className="divide-y divide-neutral-100">
          {rows.map((row) => (
            <tr key={row.key}>
              <th scope="row" className="px-4 py-2 text-left font-medium" title={row.name}>
                <span className="flex items-center gap-1.5">{name(row)}</span>
              </th>
              {columns.map(({ group, column, divide }) => {
                const cell = group.cell(row, column)
                return (
                  <td key={column.key} className={`px-4 py-2 whitespace-nowrap ${divide ? LINE : ''}`}>
                    {cell.ok ? (
                      <span className={`inline-flex items-center gap-1.5 text-xs font-semibold ${TEXT[cell.tone ?? 'green']}`}>
                        <span className={`inline-flex size-7 items-center justify-center rounded-full ${cell.tone === 'amber' ? 'bg-amber-100' : 'bg-emerald-100'}`}>
                          <Check className="size-4" strokeWidth={3.5} aria-label="Connected" />
                        </span>
                        {cell.label}
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-2">
                        {cell.share && waitingMap[pendingKey(cell.share.item, cell.share.bm)] ? (
                          // read from Facebook by a check, not tapped: an invite or request that is sent and not accepted
                          <span data-waiting className="inline-flex items-center gap-1.5 text-xs font-semibold text-violet-700">
                            <span className="inline-flex size-7 items-center justify-center rounded-full bg-violet-100">
                              <Clock className="size-4" strokeWidth={3} aria-label="Waiting" />
                            </span>
                            {waitingMap[pendingKey(cell.share.item, cell.share.bm)] === 'PENDING_INTEGRITY_REVIEW' ? 'Needs approval' : 'Sent'}
                          </span>
                        ) : (
                          <span className="inline-flex size-7 items-center justify-center rounded-full bg-red-100 text-red-600">
                            <X className="size-4" strokeWidth={3.5} aria-label="Not connected" />
                          </span>
                        )}
                        {cell.share && onShare && (
                          <button
                            onClick={() => onShare(cell.share!)}
                            aria-label={`Copy the link to share ${row.name} with ${column.name}`}
                            className="inline-flex items-center gap-1 rounded-full border border-neutral-300 px-2 py-0.5 text-xs font-medium text-neutral-600 hover:border-blue-600 hover:text-blue-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700"
                          >
                            <Link2 className="size-3.5" />
                            Copy link
                          </button>
                        )}
                        {cell.options && onOptions && (
                          <button
                            onClick={() => onOptions(row, column)}
                            aria-label={`Options for ${column.name} to reach ${row.name}`}
                            className="inline-flex items-center gap-1 rounded-full border border-neutral-300 px-2 py-0.5 text-xs font-medium text-neutral-600 hover:border-blue-600 hover:text-blue-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700"
                          >
                            <Lightbulb className="size-3.5" />
                            Options
                          </button>
                        )}
                        {cell.act && onAct && (
                          <button
                            onClick={() => onAct(row, column, group.kind)}
                            disabled={!!busy}
                            aria-label={`Share ${column.name} with ${row.name}`}
                            className="inline-flex items-center gap-1 rounded-full bg-blue-700 px-2.5 py-0.5 text-xs font-semibold text-white hover:bg-blue-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700 disabled:opacity-60"
                          >
                            {busy === `${row.id}|${column.id}` ? <RefreshCcw className="size-3.5 animate-spin" /> : <Send className="size-3.5" />}
                            {busy === `${row.id}|${column.id}` ? 'Sharing' : 'Share'}
                          </button>
                        )}
                      </span>
                    )}
                  </td>
                )
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}
