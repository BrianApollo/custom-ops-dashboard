import { ArrowLeftRight, Check, ChevronDown, Clock, Plus, RefreshCcw, ShieldCheck, Trash2, X } from 'lucide-react'
import { Popover } from 'radix-ui'
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import { useAuth } from '../auth'
import {
  accountHasPixel,
  bestBackup,
  bmHasAccount,
  EMPTY,
  inBm,
  isDown,
  linksOf,
  pairKey,
  parseSlots,
  profileHasPage,
  progress,
  reaches,
  resolve,
  roleIn,
  ROWS,
  SLOT_KEYS,
  SLOT_PLAN,
  stageOf,
  todos,
  waysIn,
  type Resolved,
  type RowKind,
  type SlotKey,
  type Slots,
} from '../components/fb-setup/model'
import { isDeadProfile, KINDS, statusTone, tokenState, useInfrastructure, when, type Item, type Kind, type Tone } from '../components/infrastructure/model'
import { button, Combobox, Tip } from '../components/ui'
import { useRecords } from '../data'
import { api, ApiError, text, type ApiRecord } from '../lib/api'

const CURRENT_KEY = 'ops.primarySetup'
const TEXT: Record<Tone, string> = { green: 'text-emerald-700', amber: 'text-amber-700', red: 'text-red-700', blue: 'text-blue-700', neutral: 'text-neutral-600' }
const ROW_LABEL = 'pt-2.5 text-[11px] font-bold tracking-wider whitespace-nowrap text-neutral-500 uppercase'

interface SyncState {
  total: number
  current?: string
  done: number
  failed: string[]
}
interface SyncCounts {
  errors: number
}
interface Wire {
  d: string
  waiting: boolean
}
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
  // the setup `slots` was read from: for one render after switching, `current` is already the next one
  const [loadedId, setLoadedId] = useState('')
  const [name, setName] = useState('')
  const [notice, setNotice] = useState('')
  const [sync, setSync] = useState<SyncState>()
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [picked, setPicked] = useState('')
  const [showList, setShowList] = useState(false)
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

  // A dashed line from the tapped asset to each asset of this setup it is not connected to yet.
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
        const b = link.ok ? undefined : tile(link.target.key)
        if (!b) continue
        const below = b.top > a.top
        const x1 = a.left + a.width / 2 - frame.left
        const y1 = (below ? a.bottom : a.top) - frame.top
        const x2 = b.left + b.width / 2 - frame.left
        const y2 = (below ? b.top : b.bottom) - frame.top
        const mid = (y1 + y2) / 2
        lines.push({ d: `M${x1},${y1} C${x1},${mid} ${x2},${mid} ${x2},${y2}`, waiting: !!link.waiting })
      }
      setWires(lines)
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

  async function save(next: Slots) {
    if (!current) return
    setSlots(next)
    setNotice('')
    try {
      await api(`/data/fb_setups/${current.id}`, { method: 'PATCH', body: { fields: { Slots: JSON.stringify(next) } } })
      setups.reload()
    } catch (err) {
      fail(err)
    }
  }

  const add = (key: SlotKey, id: string) => id && !slots[key].includes(id) && void save({ ...slots, [key]: [...slots[key], id] })
  const remove = (key: SlotKey, id: string) => void save({ ...slots, [key]: slots[key].filter((other) => other !== id) })

  // A cross in the tables, tapped: the share has been sent, so it waits instead of nagging. Tapped again: not sent.
  // Marks for links that have since connected, or left the setup, are dropped on the way.
  function toggleWaiting(a: Item, b: Item) {
    if (!r) return
    const key = pairKey(a.id, b.id)
    const open = new Set(todos(r).map((todo) => todo.pair))
    const kept = slots.waiting.filter((other) => other !== key && open.has(other))
    void save({ ...slots, waiting: slots.waiting.includes(key) ? kept : [...kept, key] })
  }

  // a dead asset gives its place to a backup, which leaves the backups
  function swap(dead: Item, backup: Item) {
    const row = ROWS[dead.kind as RowKind]
    void save({ ...slots, [row.main]: slots[row.main].map((id) => (id === dead.id ? backup.id : id)), [row.backup]: slots[row.backup].filter((id) => id !== backup.id) })
    setPicked('')
  }

  async function createSetup() {
    try {
      const record = await api<ApiRecord>('/data/fb_setups', {
        method: 'POST',
        body: { fields: { Name: `Setup ${(setups.records?.length ?? 0) + 1}`, Slots: JSON.stringify(EMPTY) } },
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
      await api(`/data/fb_setups/${current.id}`, { method: 'PATCH', body: { fields: { Name: name.trim() } } })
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

  // The same sync Infrastructure runs (POST /facebook/profiles/:id/sync), only for the profiles of this setup.
  // It writes the database, so Infrastructure and every other screen show the result too.
  async function runSync() {
    if (!r || syncing.current) return
    const profiles = r.allProfiles.filter((profile) => profile.record.fields.hasToken && !isDeadProfile(profile))
    syncing.current = true
    const failed: string[] = []
    for (const [index, profile] of profiles.entries()) {
      setSync({ total: profiles.length, current: profile.name, done: index, failed: [...failed] })
      try {
        const { counts } = await api<{ counts: SyncCounts }>(`/facebook/profiles/${profile.id}/sync`, { method: 'POST' })
        if (counts.errors) failed.push(`${profile.name}: some of it could not be read`)
      } catch (err) {
        if (err instanceof ApiError && err.status === 401) {
          syncing.current = false
          expire()
          return
        }
        failed.push(`${profile.name}: ${(err as Error).message}`)
      }
    }
    syncing.current = false
    setSync({ total: profiles.length, done: profiles.length, failed })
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
        <h1 className="text-2xl font-semibold tracking-tight">Primary Setup</h1>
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
      .map((item) => ({ value: item.id, label: item.name, detail: item.fbId, badge: item.status || undefined }))
  const list = todos(r)
  const toDo = list.filter((todo) => !todo.waiting).length
  const sent = list.length - toDo
  const dead = [...r.profiles, ...r.bms, ...r.adAccounts].filter(isDown)
  const open = (id: string) => {
    setCurrentId(id)
    setPicked('')
  }
  const syncable = r.allProfiles.filter((profile) => profile.record.fields.hasToken && !isDeadProfile(profile))
  const lastSyncs = r.allProfiles.map((profile) => text(profile.record, 'Last Sync')).filter(Boolean).sort()
  const isSyncing = sync?.current !== undefined
  const pickedItem = data.byKey.get(picked)
  const pickedKey = pickedItem && SLOT_KEYS.find((key) => slots[key].includes(pickedItem.id))
  const toggle = (item: Item) => setPicked(picked === item.key ? '' : item.key)
  // how every other tile stands to the tapped one
  const marks = new Map<string, Mark>()
  if (pickedItem) {
    marks.set(pickedItem.key, 'picked')
    for (const link of linksOf(r, pickedItem)) marks.set(link.target.key, link.ok ? 'yes' : link.waiting ? 'wait' : 'no')
  }
  const markOf = (item: Item): Mark | undefined => (pickedItem ? (marks.get(item.key) ?? 'other') : undefined)

  return (
    <div>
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
        <Needed kind="page" items={r.pages} options={candidates(data.pages)} onAdd={(id) => add('pages', id)} onRemove={(id) => remove('pages', id)} />
        <Needed kind="pixel" items={r.pixels} options={candidates(data.pixels)} onAdd={(id) => add('pixels', id)} onRemove={(id) => remove('pixels', id)} />
        <span className="flex-1" />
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
        <button onClick={() => setShowList(!showList)} aria-expanded={showList} className={button.secondary}>
          Connections
          <span className={`tabular-nums ${toDo ? 'text-amber-700' : 'text-emerald-700'}`}>{toDo}</span>
          {sent > 0 && (
            <span className="inline-flex items-center gap-0.5 text-blue-700 tabular-nums">
              <Clock className="size-3.5" aria-label="Waiting" />
              {sent}
            </span>
          )}
          <ChevronDown className={`size-4 ${showList ? 'rotate-180' : ''}`} />
        </button>
        <Tip label={lastSyncs.length ? `Last synced ${when(lastSyncs[0])}` : 'Not synced yet'}>
          <button onClick={runSync} disabled={isSyncing || !syncable.length} className={button.primary}>
            <RefreshCcw className={`size-4 ${isSyncing ? 'animate-spin' : ''}`} />
            {isSyncing ? `${sync.done + 1} of ${sync.total}` : 'Sync'}
          </button>
        </Tip>
      </div>

      {notice && (
        <p role="alert" className="mt-3 text-sm text-red-700">
          {notice}
        </p>
      )}
      {sync && !isSyncing && (
        <p role="status" className={`mt-3 flex items-center gap-2 text-sm ${sync.failed.length ? 'text-amber-700' : 'text-emerald-700'}`}>
          {sync.failed.length ? `Synced ${sync.total - sync.failed.length} of ${sync.total}. ${sync.failed.join(' · ')}` : `Synced ${sync.total} of ${sync.total}`}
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
          {wires.map((wire) => (
            <path key={wire.d} d={wire.d} fill="none" strokeWidth="2" strokeDasharray="5 5" strokeLinecap="round" className={wire.waiting ? 'stroke-blue-400' : 'stroke-amber-500'} />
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
          item={pickedItem}
          onRemove={() => {
            remove(pickedKey, pickedItem.id)
            setPicked('')
          }}
        />
      )}

      {showList && <ToConnect r={r} onWait={toggleWaiting} />}
    </div>
  )
}

// The ring: how much of what this asset should reach is connected. Full and green when all of it is.
// The part of it whose share has been sent and is waiting shows in blue after the connected part.
function Ring({ have, need, waiting = 0, className = 'size-[22px]' }: { have: number; need: number; waiting?: number; className?: string }) {
  const share = need ? have / need : 1
  const round = 2 * Math.PI * 8
  const label = need ? `${have} of ${need} connected${waiting ? `, ${waiting} waiting` : ''}` : 'Nothing to connect yet'
  return (
    <svg viewBox="0 0 22 22" className={`${className} shrink-0 -rotate-90`} role="img" aria-label={label}>
      <title>{label}</title>
      <circle cx="11" cy="11" r="8" fill="none" strokeWidth="4" className="stroke-neutral-200" />
      {waiting > 0 && <circle cx="11" cy="11" r="8" fill="none" strokeWidth="4" strokeLinecap="round" strokeDasharray={`${(round * (have + waiting)) / need} ${round}`} className="stroke-blue-300" />}
      {need > 0 && have > 0 && <circle cx="11" cy="11" r="8" fill="none" strokeWidth="4" strokeLinecap="round" strokeDasharray={`${round * share} ${round}`} className={share === 1 ? 'stroke-emerald-600' : 'stroke-amber-500'} />}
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

// How far along an ad account is, as three bars: none lit = never ran, one or two = page likes, three = in real use
function Spend({ account }: { account: Item }) {
  const stage = stageOf(account)
  const money = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: stage.spent < 100 ? 2 : 0 }).format(stage.spent)
  const label = `${stage.label} · ${money} spent`
  const lit = stage.step === 3 ? 'fill-emerald-600' : 'fill-amber-500'
  return (
    <Tip label={label}>
      <svg viewBox="0 0 14 14" className="size-3.5 shrink-0" role="img" aria-label={label} data-stage={stage.step}>
        {[0, 1, 2].map((bar) => (
          <rect key={bar} x={bar * 5} y={9 - bar * 4} width="3.5" height={5 + bar * 4} rx="1" className={bar < stage.step ? lit : 'fill-neutral-200'} />
        ))}
      </svg>
    </Tip>
  )
}

// a quiet red or amber dot when the asset itself has a problem (banned, disabled, no token)
function trouble(item: Item): { tone: Tone; label: string } | undefined {
  const tone = item.status ? statusTone(item.status) : 'neutral'
  if (tone === 'red' || tone === 'amber') return { tone, label: item.status }
  if (item.kind === 'profile') {
    const token = tokenState(item.record)
    if (token.tone !== 'green') return { tone: token.tone === 'red' ? 'red' : 'amber', label: token.label }
  }
  if (item.kind === 'bm' && !item.record.fields.hasToken) return { tone: 'amber', label: 'No system user token' }
  return undefined
}

// picked = the tapped tile; yes / no = connected to it or not; other = nothing to do with it
type Mark = 'picked' | 'yes' | 'wait' | 'no' | 'other'
const MARK: Record<Mark, string> = {
  picked: 'border-blue-700 ring-2 ring-blue-700/20',
  yes: 'border-emerald-600',
  wait: 'border-dashed border-blue-400',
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
  const INK = { none: 'text-neutral-500', done: 'text-emerald-600', part: 'text-amber-500', down: 'text-red-500' }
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
      <Ring have={have} need={links.length} waiting={links.filter((link) => link.waiting).length} />
    </button>
  )
}

// An empty place. `slot` = one the setup should fill, `bonus` = welcome but not needed, `plus` = add another.
// All three open the same searchable picker (the shared Combobox).
const ADD_LOOK = {
  slot: 'flex h-[42px] w-56 items-center justify-center gap-1.5 rounded-xl border-[1.5px] border-dashed border-neutral-300 text-sm text-neutral-400 hover:border-blue-600 hover:bg-blue-50/50 hover:text-blue-700 focus-visible:outline-2 focus-visible:outline-blue-700',
  bonus: 'flex h-[42px] w-56 items-center justify-center gap-1.5 rounded-xl border-[1.5px] border-dashed border-neutral-200 text-sm text-neutral-300 hover:border-blue-600 hover:bg-blue-50/50 hover:text-blue-700 focus-visible:outline-2 focus-visible:outline-blue-700',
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
      <div className="flex flex-wrap items-center gap-2">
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
        <div className="flex flex-wrap items-center gap-2">
          {backups.map((item) => (
            <Tile key={item.id} r={r} item={item} mark={markOf(item)} onPick={() => onPick(item)} />
          ))}
          <AddSlot kind={kind} look="plus" options={options} noun={noun} onPick={(id) => onAdd(id, true)} />
        </div>
      </div>
    </section>
  )
}

// The pages or pixels the whole setup is checked against: one chip, opened to change them
function Needed({ kind, items, options, onAdd, onRemove }: { kind: Kind; items: Item[]; options: Option[]; onAdd: (id: string) => void; onRemove: (id: string) => void }) {
  const Icon = KINDS[kind].icon
  const plural = KINDS[kind].plural
  return (
    <Popover.Root>
      <Popover.Trigger className="inline-flex max-w-72 items-center gap-1.5 rounded-full border border-neutral-300 px-3 py-1 text-xs text-neutral-600 hover:border-neutral-400 focus-visible:outline-2 focus-visible:outline-blue-700">
        <Icon className="size-3.5 shrink-0" />
        <span className="truncate">{items.length ? items.map((item) => item.name).join(' · ') : `${plural} needed`}</span>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content align="start" sideOffset={6} className="z-50 w-72 rounded-lg border border-neutral-200 bg-white p-3 shadow-lg">
          <p className="text-xs font-semibold text-neutral-700">{kind === 'page' ? 'Pages every profile needs' : 'Pixels every ad account needs'}</p>
          <ul className="mt-2 space-y-1">
            {items.map((item) => (
              <li key={item.id} className="flex items-center gap-2 text-sm">
                <span className="min-w-0 flex-1 truncate" title={item.name}>
                  {item.name}
                </span>
                <button onClick={() => onRemove(item.id)} aria-label={`Remove ${item.name}`} className="inline-flex size-6 items-center justify-center rounded text-neutral-500 hover:bg-neutral-100 hover:text-neutral-900">
                  <X className="size-3.5" />
                </button>
              </li>
            ))}
          </ul>
          <Combobox value="" options={options} placeholder="Add" noun={plural.toLowerCase()} onValueChange={(id) => id && onAdd(id)} className="mt-2 w-full" />
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  )
}

// What the tapped asset still needs, in one line
function Needs({ r, item, onRemove }: { r: Resolved; item: Item; onRemove: () => void }) {
  const links = linksOf(r, item)
  const missing = links.filter((link) => !link.ok && !link.waiting)
  const waiting = links.filter((link) => link.waiting)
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
        !waiting.length && <span className="text-emerald-700">{links.length ? 'connected to everything' : 'nothing to connect yet'}</span>
      )}
      {waiting.length > 0 && (
        <>
          <span className="text-blue-700">{missing.length ? '· waiting for' : 'waiting for'}</span>
          <span>{waiting.map((link) => link.target.name).join(' · ')}</span>
        </>
      )}
      {employee.length > 0 && <span className="text-amber-700">· employee in {employee.map((link) => link.target.name).join(', ')}</span>}
      {ways && !ways.safe && <span className="text-amber-700">· not backed up</span>}
      <span className="flex-1" />
      <button onClick={onRemove} className="text-xs text-neutral-500 underline-offset-2 hover:text-neutral-900 hover:underline">
        Remove from setup
      </button>
    </div>
  )
}

// Behind the "Connections" button: the two tables. The share plan (what to do, most useful first)
// stays folded away under them until someone asks for it.
function ToConnect({ r, onWait }: { r: Resolved; onWait: (a: Item, b: Item) => void }) {
  const list = todos(r)
  const [plan, setPlan] = useState(false)
  return (
    <div className="mt-6">
      {r.allProfiles.length > 0 && (r.allBms.length > 0 || r.pages.length > 0) && (
        <Grid
          title="Profiles – BMs"
          waiting={r.waiting}
          onWait={onWait}
          rows={r.allProfiles}
          groups={[
            {
              kind: 'bm',
              columns: r.allBms,
              cell: (profile, bm) => {
                if (!inBm(profile, bm)) return { ok: false }
                const role = roleIn(profile, bm)
                return role === 'admin' ? { ok: true, label: 'Admin' } : role === 'employee' ? { ok: true, label: 'Employee', tone: 'amber' as Tone } : { ok: true }
              },
            },
            { kind: 'page', columns: r.pages, cell: (profile, page) => ({ ok: profileHasPage(profile, page) }) },
          ]}
        />
      )}
      {r.allAccounts.length > 0 && (r.allBms.length > 0 || r.pixels.length > 0) && (
        <Grid
          title="BMs – Ad accounts"
          waiting={r.waiting}
          onWait={onWait}
          rows={r.allAccounts}
          groups={[
            { kind: 'bm', columns: r.allBms, cell: (account, bm) => ({ ok: bmHasAccount(bm, account) }) },
            { kind: 'pixel', columns: r.pixels, cell: (account, pixel) => ({ ok: accountHasPixel(account, pixel) }) },
          ]}
        />
      )}
      {/* reach, whatever the route: can this profile get to this ad account at all */}
      {r.allProfiles.length > 0 && r.allAccounts.length > 0 && (
        <Grid title="Ad accounts – Profiles, any route" rows={r.allAccounts} groups={[{ kind: 'profile', columns: r.allProfiles, cell: (account, profile) => ({ ok: reaches(profile, account) }) }]} />
      )}
      {list.length === 0 ? (
        <p className="mt-4 text-sm text-emerald-700">Everything in this setup is connected.</p>
      ) : (
        <>
          <button onClick={() => setPlan(!plan)} aria-expanded={plan} className="mt-4 inline-flex items-center gap-1 text-xs text-neutral-500 hover:text-neutral-900">
            Share plan
            <ChevronDown className={`size-3.5 ${plan ? 'rotate-180' : ''}`} />
          </button>
          {plan && (
            <ol className="mt-2 divide-y divide-neutral-100 rounded-xl border border-neutral-200">
              {list.map((todo, index) => (
                <li key={todo.key} className={`flex items-center gap-3 px-4 py-2 text-sm ${todo.waiting ? 'text-neutral-500' : ''}`} title={todo.how}>
                  <span className="w-5 shrink-0 text-right text-neutral-400 tabular-nums">{index + 1}</span>
                  {todo.text}
                  {todo.waiting && (
                    <span className="inline-flex items-center gap-1 text-xs font-medium text-blue-700">
                      <Clock className="size-3.5" />
                      Waiting
                    </span>
                  )}
                </li>
              ))}
            </ol>
          )}
        </>
      )}
    </div>
  )
}

interface Cell {
  ok: boolean
  label?: string
  tone?: Tone
}
interface GridGroup {
  kind: Kind
  columns: Item[]
  cell: (row: Item, column: Item) => Cell
}

// A cross is a button: tap it once the share has been sent and it becomes a clock; tap the clock to undo.
// A table without `onWait` (reach by any route) has plain crosses: there is no single share to send.
function Grid({ title, rows, groups, waiting, onWait }: { title: string; rows: Item[]; groups: GridGroup[]; waiting?: Set<string>; onWait?: (row: Item, column: Item) => void }) {
  const shown = groups.filter((group) => group.columns.length)
  // the first column of every group after the first carries the dividing line
  const columns = shown.flatMap((group, g) => group.columns.map((column, c) => ({ group, column, divide: g > 0 && c === 0 })))
  const LINE = 'border-l-2 border-l-neutral-300'
  const GONE = 'text-red-600 line-through'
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
                    <span className={`truncate ${isDown(column) ? GONE : ''}`}>{column.name}</span>
                  </span>
                </th>
              )
            })}
          </tr>
        </thead>
        <tbody className="divide-y divide-neutral-100">
          {rows.map((row) => (
            <tr key={row.key}>
              <th scope="row" className={`truncate px-4 py-2 text-left font-medium ${isDown(row) ? GONE : ''}`} title={row.name}>
                {row.name}
              </th>
              {columns.map(({ group, column, divide }) => {
                const cell = group.cell(row, column)
                const wait = !cell.ok && !!waiting?.has(pairKey(row.id, column.id))
                return (
                  <td key={column.key} className={`px-4 py-2 whitespace-nowrap ${divide ? LINE : ''}`}>
                    {cell.ok ? (
                      <span className={`inline-flex items-center gap-1.5 text-xs font-semibold ${TEXT[cell.tone ?? 'green']}`}>
                        <span className={`inline-flex size-7 items-center justify-center rounded-full ${cell.tone === 'amber' ? 'bg-amber-100' : 'bg-emerald-100'}`}>
                          <Check className="size-4" strokeWidth={3.5} aria-label="Connected" />
                        </span>
                        {cell.label}
                      </span>
                    ) : !onWait ? (
                      <span className="inline-flex size-7 items-center justify-center rounded-full bg-red-100 text-red-600">
                        <X className="size-4" strokeWidth={3.5} aria-label="Cannot reach" />
                      </span>
                    ) : (
                      <Tip label={wait ? 'Sent. Tap if it was not' : 'Tap once the share is sent'}>
                        <button
                          onClick={() => onWait(row, column)}
                          aria-pressed={wait}
                          aria-label={`${row.name} – ${column.name}: ${wait ? 'waiting' : 'not connected'}`}
                          className={`inline-flex items-center gap-1.5 rounded-full text-xs font-semibold focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700 ${wait ? 'text-blue-700' : 'text-red-600'}`}
                        >
                          <span className={`inline-flex size-7 items-center justify-center rounded-full ${wait ? 'bg-blue-100' : 'bg-red-100 hover:bg-red-200'}`}>
                            {wait ? <Clock className="size-4" strokeWidth={3} /> : <X className="size-4" strokeWidth={3.5} />}
                          </span>
                          {wait && 'Waiting'}
                        </button>
                      </Tip>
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
