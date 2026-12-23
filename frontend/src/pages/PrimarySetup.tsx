import { Check, Plus, RefreshCcw, Trash2, X } from 'lucide-react'
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { useAuth } from '../auth'
import {
  accountHasPixel,
  accountLines,
  bmHasAccount,
  bmLines,
  BM_SLOTS,
  EMPTY,
  inBm,
  parseSlots,
  profileHasPage,
  profileLines,
  PROFILE_SLOTS,
  resolve,
  roleIn,
  summary,
  todos,
  waysIn,
  type Line,
  type SlotKey,
  type Slots,
} from '../components/fb-setup/model'
import { isDeadProfile, KINDS, statusTone, tokenState, useInfrastructure, when, type Data, type Item, type Kind, type Tone } from '../components/infrastructure/model'
import { Badge } from '../components/infrastructure/parts'
import { button, Combobox, input, Select, Tip } from '../components/ui'
import { useRecords } from '../data'
import { api, ApiError, text, type ApiRecord } from '../lib/api'

const CURRENT_KEY = 'ops.primarySetup'
const TEXT: Record<Tone, string> = { green: 'text-emerald-700', amber: 'text-amber-700', red: 'text-red-700', blue: 'text-blue-700', neutral: 'text-neutral-600' }

interface SyncResult {
  name: string
  ok: boolean
  detail: string
}
interface SyncState {
  total: number
  current?: string
  results: SyncResult[]
}
interface SyncCounts {
  bms: number
  adAccounts: number
  pixels: number
  pages: number
  errors: number
}

export function PrimarySetup() {
  const { expire } = useAuth()
  const { data, error, loading, reload } = useInfrastructure()
  const setups = useRecords('fb_setups', { fields: 'Name,Slots' })
  const [currentId, setCurrentId] = useState(() => localStorage.getItem(CURRENT_KEY) ?? '')
  const [slots, setSlots] = useState<Slots>(EMPTY)
  const [name, setName] = useState('')
  const [notice, setNotice] = useState('')
  const [sync, setSync] = useState<SyncState>()
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [showAllTodos, setShowAllTodos] = useState(false)
  const syncing = useRef(false)

  const current: ApiRecord | undefined = setups.records?.find((record) => record.id === currentId) ?? setups.records?.[0]

  // the saved setup is the truth; local state only keeps the screen quick while a save is on its way
  useEffect(() => {
    if (!current) return
    setSlots(parseSlots(current.fields.Slots))
    setName(text(current, 'Name'))
    setConfirmDelete(false)
    if (current.id !== currentId) setCurrentId(current.id)
    localStorage.setItem(CURRENT_KEY, current.id)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [current?.id, current?.fields.Slots, current?.fields.Name])

  const r = useMemo(() => (data ? resolve(data, slots) : undefined), [data, slots])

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

  async function createSetup() {
    try {
      const record = await api<ApiRecord>('/data/fb_setups', {
        method: 'POST',
        body: { fields: { Name: `Setup ${(setups.records?.length ?? 0) + 1}`, Slots: JSON.stringify(EMPTY) } },
      })
      setCurrentId(record.id)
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
    const results: SyncResult[] = []
    for (const profile of profiles) {
      setSync({ total: profiles.length, current: profile.name, results: [...results] })
      try {
        const { counts } = await api<{ counts: SyncCounts }>(`/facebook/profiles/${profile.id}/sync`, { method: 'POST' })
        results.push({
          name: profile.name,
          ok: counts.errors === 0,
          detail: `${counts.bms} BMs, ${counts.adAccounts} ad accounts, ${counts.pixels} pixels, ${counts.pages} pages${counts.errors ? `, ${counts.errors} could not be read` : ''}`,
        })
      } catch (err) {
        if (err instanceof ApiError && err.status === 401) {
          syncing.current = false
          expire()
          return
        }
        results.push({ name: profile.name, ok: false, detail: (err as Error).message })
      }
    }
    syncing.current = false
    setSync({ total: profiles.length, results })
    reload()
  }

  const title = (
    <div>
      <h1 className="text-2xl font-semibold tracking-tight">Primary Setup</h1>
      <p className="mt-1 text-sm text-neutral-600">Pick the profiles, Business Managers and ad accounts that work together. The page shows what is still not connected.</p>
    </div>
  )

  if (error || setups.error) {
    return (
      <>
        {title}
        <div role="alert" className="mt-6 rounded-lg border border-dashed border-red-300 px-4 py-10 text-center text-sm text-red-700">
          {error ?? setups.error}
        </div>
      </>
    )
  }
  if (!data || !setups.records || !r) {
    return (
      <>
        {title}
        <p className="mt-6 rounded-lg border border-dashed border-neutral-300 px-4 py-10 text-center text-sm text-neutral-500">Loading…</p>
      </>
    )
  }
  if (!current) {
    return (
      <>
        {title}
        <div className="mt-6 rounded-lg border border-dashed border-neutral-300 px-4 py-10 text-center">
          <p className="text-sm text-neutral-600">No setup yet. A setup is one group of profiles, Business Managers and ad accounts, for example one per product.</p>
          <button onClick={createSetup} className={`${button.primary} mt-4`}>
            <Plus className="size-4" />
            Create the first setup
          </button>
          {notice && <p className="mt-3 text-sm text-red-700">{notice}</p>}
        </div>
      </>
    )
  }

  const used = new Set([...slots.profiles, ...slots.backupProfiles, ...slots.bms, ...slots.backupBms, ...slots.adAccounts, ...slots.backupAdAccounts, ...slots.pages, ...slots.pixels])
  const candidates = (items: Item[]) =>
    items
      .filter((item) => !item.hidden && !used.has(item.id) && !isDeadProfile(item))
      .map((item) => ({ value: item.id, label: item.name, detail: item.fbId, badge: item.status || undefined }))
  const sum = summary(r)
  const list = todos(r)
  const syncable = r.allProfiles.filter((profile) => profile.record.fields.hasToken && !isDeadProfile(profile))
  const lastSyncs = r.allProfiles.map((profile) => text(profile.record, 'Last Sync')).filter(Boolean).sort()
  const isSyncing = sync?.current !== undefined

  return (
    <>
      <div className="flex flex-wrap items-start justify-between gap-4">
        {title}
        <div className="flex flex-wrap items-center gap-2">
          {setups.records.length > 1 && (
            <Select
              label="Setup"
              value={current.id}
              options={setups.records.map((record) => ({ value: record.id, label: text(record, 'Name') || 'Unnamed setup' }))}
              onValueChange={setCurrentId}
              className="w-44"
            />
          )}
          <button onClick={createSetup} className={button.secondary}>
            <Plus className="size-4" />
            New setup
          </button>
          <Tip label={syncable.length ? `Re-reads these ${syncable.length} profiles from Facebook and saves what they are connected to` : 'Add a profile that has a token first'}>
            <button onClick={runSync} disabled={isSyncing || !syncable.length} className={button.primary}>
              <RefreshCcw className={`size-4 ${isSyncing ? 'animate-spin' : ''}`} />
              {isSyncing ? `Syncing ${sync.results.length + 1} of ${sync.total}` : 'Sync this setup'}
            </button>
          </Tip>
        </div>
      </div>

      <div className="mt-5 flex flex-wrap items-center gap-2">
        <div className="w-64">
          <input
            aria-label="Setup name"
            value={name}
            onChange={(event) => setName(event.target.value)}
            onBlur={rename}
            onKeyDown={(event) => event.key === 'Enter' && (event.target as HTMLInputElement).blur()}
            className={`${input} font-medium`}
          />
        </div>
        {confirmDelete ? (
          <>
            <button onClick={deleteSetup} className={`${button.secondary} border-red-300 text-red-700`}>
              Delete this setup
            </button>
            <button onClick={() => setConfirmDelete(false)} className={button.secondary}>
              Keep it
            </button>
          </>
        ) : (
          <Tip label="Delete this setup (the profiles and accounts themselves are not touched)">
            <button onClick={() => setConfirmDelete(true)} aria-label="Delete this setup" className={button.icon}>
              <Trash2 className="size-4" />
            </button>
          </Tip>
        )}
        <span className="ml-auto text-xs text-neutral-500">
          {lastSyncs.length ? `Oldest profile sync in this setup: ${when(lastSyncs[0])}` : 'Not synced yet'}
        </span>
      </div>

      {notice && (
        <p role="alert" className="mt-3 rounded-lg border border-red-200 px-3 py-2 text-sm text-red-700">
          {notice}
        </p>
      )}
      {sync && <SyncPanel sync={sync} onClose={() => setSync(undefined)} />}

      <div className="mt-5 grid gap-3 sm:grid-cols-3">
        <Stat label="Links still missing" value={sum.missing} tone={sum.missing ? 'amber' : 'green'} detail={sum.missing ? 'Listed under "What to connect"' : 'Everything in this setup is connected'} />
        <Stat
          label="Ad accounts with one way in"
          value={sum.accounts ? `${sum.thin} of ${sum.accounts}` : '0'}
          tone={sum.thin ? 'amber' : 'green'}
          detail="Safe means 2 Business Managers and 2 working profiles reach it"
        />
        <Stat label="In this setup" value={`${r.allProfiles.length} · ${r.allBms.length} · ${r.allAccounts.length}`} tone="neutral" detail="Profiles · Business Managers · ad accounts" />
      </div>

      <div className="mt-5 grid gap-3 lg:grid-cols-2">
        <Needed kind="page" title="Pages every profile needs" items={r.pages} options={candidates(data.pages)} onAdd={(id) => add('pages', id)} onRemove={(id) => remove('pages', id)} />
        <Needed kind="pixel" title="Pixels every ad account needs" items={r.pixels} options={candidates(data.pixels)} onAdd={(id) => add('pixels', id)} onRemove={(id) => remove('pixels', id)} />
      </div>

      <Row
        kind="profile"
        data={data}
        items={r.profiles}
        backups={r.backupProfiles}
        places={PROFILE_SLOTS}
        options={candidates(data.profiles)}
        lines={(item) => profileLines(r, item)}
        onAdd={(id, backup) => add(backup ? 'backupProfiles' : 'profiles', id)}
        onRemove={(id, backup) => remove(backup ? 'backupProfiles' : 'profiles', id)}
      />
      <Row
        kind="bm"
        data={data}
        items={r.bms}
        backups={r.backupBms}
        places={BM_SLOTS}
        options={candidates(data.bms)}
        lines={(item) => bmLines(r, item)}
        onAdd={(id, backup) => add(backup ? 'backupBms' : 'bms', id)}
        onRemove={(id, backup) => remove(backup ? 'backupBms' : 'bms', id)}
      />
      <Row
        kind="adAccount"
        data={data}
        items={r.adAccounts}
        backups={r.backupAdAccounts}
        options={candidates(data.adAccounts)}
        lines={(item) => accountLines(r, item)}
        extra={(item) => {
          const ways = waysIn(r, item)
          if (ways.safe) return <p className="mt-1.5 text-xs text-emerald-700">Backed up: {ways.bms} BMs, {ways.profiles} profiles</p>
          return (
            <p className="mt-1.5 text-xs font-medium text-amber-700">
              {ways.bms === 0 ? 'No way in from this setup' : `Not backed up: ${ways.bms} BM${ways.bms === 1 ? '' : 's'}, ${ways.profiles} profile${ways.profiles === 1 ? '' : 's'}`}
            </p>
          )
        }}
        onAdd={(id, backup) => add(backup ? 'backupAdAccounts' : 'adAccounts', id)}
        onRemove={(id, backup) => remove(backup ? 'backupAdAccounts' : 'adAccounts', id)}
      />

      <h2 className="mt-10 text-lg font-semibold tracking-tight">What to connect</h2>
      {list.length === 0 ? (
        <p className="mt-2 text-sm text-neutral-600">{used.size ? 'Nothing. Every profile, Business Manager, ad account, page and pixel in this setup is connected.' : 'Add profiles, Business Managers and ad accounts above to see what is missing.'}</p>
      ) : (
        <>
          <p className="mt-1 text-sm text-neutral-600">Most useful first: a share that gives an ad account its second way in comes before the rest.</p>
          <ol className="mt-3 divide-y divide-neutral-200 rounded-lg border border-neutral-200 bg-white">
            {(showAllTodos ? list : list.slice(0, 10)).map((todo, index) => (
              <li key={todo.key} className="flex gap-3 px-4 py-2.5 text-sm">
                <span className="w-6 shrink-0 text-right text-neutral-400 tabular-nums">{index + 1}</span>
                <span className="min-w-0">
                  <span className="font-medium">{todo.text}</span>
                  <span className="block text-xs text-neutral-500">{todo.how}</span>
                </span>
              </li>
            ))}
          </ol>
          {list.length > 10 && (
            <button onClick={() => setShowAllTodos(!showAllTodos)} className={`${button.secondary} mt-3`}>
              {showAllTodos ? 'Show the first 10' : `Show all ${list.length}`}
            </button>
          )}
        </>
      )}

      {r.allAccounts.length > 0 && (r.allBms.length > 0 || r.pixels.length > 0) && (
        <Grid
          title="Ad accounts"
          rows={r.allAccounts}
          groups={[
            { kind: 'bm', columns: r.allBms, cell: (account, bm) => (bmHasAccount(bm, account) ? { ok: true } : { ok: false }) },
            { kind: 'pixel', columns: r.pixels, cell: (account, pixel) => (accountHasPixel(account, pixel) ? { ok: true } : { ok: false }) },
          ]}
        />
      )}
      {r.allProfiles.length > 0 && (r.allBms.length > 0 || r.pages.length > 0) && (
        <Grid
          title="Profiles"
          rows={r.allProfiles}
          groups={[
            {
              kind: 'bm',
              columns: r.allBms,
              cell: (profile, bm) => {
                if (!inBm(profile, bm)) return { ok: false }
                const role = roleIn(profile, bm)
                return role === 'admin' ? { ok: true, label: 'Admin' } : role === 'employee' ? { ok: true, label: 'Employee', tone: 'amber' as Tone } : { ok: true, label: 'In' }
              },
            },
            { kind: 'page', columns: r.pages, cell: (profile, page) => (profileHasPage(profile, page) ? { ok: true } : { ok: false }) },
          ]}
          note={'"In" means connected, role not read yet: press Sync this setup. "Employee" works today and is still to be made an admin.'}
        />
      )}
      <p className="mt-6 text-xs text-neutral-500">
        Everything here is read from the dashboard's own records, the same ones Infrastructure shows. {loading ? 'Refreshing…' : ''}
      </p>
    </>
  )
}

function Stat({ label, value, tone, detail }: { label: string; value: ReactNode; tone: Tone; detail: string }) {
  return (
    <div className="rounded-lg border border-neutral-200 bg-white px-4 py-3">
      <p className="text-xs font-medium text-neutral-600">{label}</p>
      <p className={`mt-0.5 text-2xl font-semibold tabular-nums ${tone === 'neutral' ? 'text-neutral-900' : TEXT[tone]}`}>{value}</p>
      <p className="mt-0.5 text-xs text-neutral-500">{detail}</p>
    </div>
  )
}

interface Option {
  value: string
  label: string
  detail?: string
  badge?: string
}

// The pages or pixels the whole setup is checked against
function Needed({ kind, title, items, options, onAdd, onRemove }: { kind: Kind; title: string; items: Item[]; options: Option[]; onAdd: (id: string) => void; onRemove: (id: string) => void }) {
  const Icon = KINDS[kind].icon
  return (
    <div className="rounded-lg border border-neutral-200 bg-white px-4 py-3">
      <p className="flex items-center gap-1.5 text-sm font-medium">
        <Icon className="size-4 text-neutral-500" />
        {title}
      </p>
      <div className="mt-2 flex flex-wrap items-center gap-2">
        {items.map((item) => (
          <span key={item.id} className="inline-flex items-center gap-1 rounded-md py-0.5 pr-1 pl-2 text-sm ring-1 ring-neutral-300 ring-inset">
            <span className="max-w-48 truncate" title={`${item.name} · ${item.fbId}`}>
              {item.name}
            </span>
            {item.status && <Badge tone={statusTone(item.status)}>{item.status}</Badge>}
            <button onClick={() => onRemove(item.id)} aria-label={`Remove ${item.name}`} className="inline-flex size-6 items-center justify-center rounded text-neutral-500 hover:bg-neutral-100 hover:text-neutral-900">
              <X className="size-3.5" />
            </button>
          </span>
        ))}
        <Combobox value="" options={options} placeholder={`Add a ${KINDS[kind].label.toLowerCase()}`} noun={KINDS[kind].plural.toLowerCase()} onValueChange={onAdd} className="w-52" />
      </div>
    </div>
  )
}

interface RowProps {
  kind: Kind
  data: Data
  items: Item[]
  backups: Item[]
  // how many places the row shows; none = as many as they like
  places?: number
  options: Option[]
  lines: (item: Item) => Line[]
  extra?: (item: Item) => ReactNode
  onAdd: (id: string, backup: boolean) => void
  onRemove: (id: string, backup: boolean) => void
}

// One kind of asset: its places on the left, its backups on the right
function Row({ kind, data, items, backups, places, options, lines, extra, onAdd, onRemove }: RowProps) {
  const meta = KINDS[kind]
  const open = places === undefined ? 0 : Math.max(0, places - items.length - 1)
  const full = places !== undefined && items.length >= places
  return (
    <section aria-label={meta.plural} className="mt-5 rounded-lg border border-neutral-200 bg-white">
      <div className="grid lg:grid-cols-[minmax(0,1fr)_17rem]">
        <div className="min-w-0 p-4">
          <h2 className="flex items-center gap-2 text-sm font-semibold">
            <meta.icon className="size-4 text-neutral-500" />
            {meta.plural}
            <span className="font-normal text-neutral-500">{places === undefined ? `${items.length}` : `${items.length} of ${places}`}</span>
          </h2>
          <div className="mt-3 grid grid-cols-[repeat(auto-fill,minmax(13rem,1fr))] gap-3">
            {items.map((item) => (
              <Card key={item.id} data={data} item={item} lines={lines(item)} extra={extra?.(item)} onRemove={() => onRemove(item.id, false)} />
            ))}
            {!full && <Picker kind={kind} options={options} onPick={(id) => onAdd(id, false)} />}
            {Array.from({ length: open }, (_, index) => (
              <div key={index} className="flex min-h-24 items-center justify-center rounded-lg border border-dashed border-neutral-200 text-xs text-neutral-400">
                Empty
              </div>
            ))}
          </div>
        </div>
        <div className="min-w-0 border-t border-neutral-200 p-4 lg:border-t-0 lg:border-l">
          <h3 className="text-sm font-semibold text-neutral-700">Backups</h3>
          <div className="mt-3 grid grid-cols-1 gap-3">
            {backups.map((item) => (
              <Card key={item.id} data={data} item={item} lines={lines(item)} extra={extra?.(item)} onRemove={() => onRemove(item.id, true)} />
            ))}
            <Picker kind={kind} options={options} onPick={(id) => onAdd(id, true)} backup />
          </div>
        </div>
      </div>
    </section>
  )
}

function Picker({ kind, options, onPick, backup }: { kind: Kind; options: Option[]; onPick: (id: string) => void; backup?: boolean }) {
  const label = KINDS[kind].label.toLowerCase()
  const article = /^[aeiou]/.test(label) ? 'an' : 'a'
  return (
    <div className="flex min-h-24 min-w-0 items-center rounded-lg border border-dashed border-neutral-300 p-3">
      <Combobox value="" options={options} placeholder={backup ? `Add a backup ${label}` : `Pick ${article} ${label}`} noun={KINDS[kind].plural.toLowerCase()} onValueChange={(id) => id && onPick(id)} className="w-full" />
    </div>
  )
}

function Card({ data, item, lines, extra, onRemove }: { data: Data; item: Item; lines: Line[]; extra?: ReactNode; onRemove: () => void }) {
  const Icon = KINDS[item.kind].icon
  const token = item.kind === 'profile' ? tokenState(item.record) : undefined
  return (
    <div className="min-w-0 rounded-lg border border-neutral-200 p-3">
      <div className="flex items-start gap-2">
        <Icon className="mt-0.5 size-4 shrink-0 text-neutral-500" />
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-medium" title={item.name}>
            {item.name}
          </p>
          <p className="truncate text-xs text-neutral-500 tabular-nums">{item.fbId || 'No Facebook id'}</p>
        </div>
        <button onClick={onRemove} aria-label={`Remove ${item.name} from this setup`} className="inline-flex size-6 shrink-0 items-center justify-center rounded text-neutral-400 hover:bg-neutral-100 hover:text-neutral-900">
          <X className="size-3.5" />
        </button>
      </div>
      <div className="mt-2 flex flex-wrap gap-1">
        {data.masterProfileId === item.id && item.kind === 'profile' && <Badge tone="blue">Master</Badge>}
        {item.status && <Badge tone={statusTone(item.status)}>{item.status}</Badge>}
        {token && token.tone !== 'green' && <Badge tone={token.tone}>{token.label}</Badge>}
        {item.kind === 'bm' && !item.record.fields.hasToken && <Badge tone="amber">No system user token</Badge>}
      </div>
      <ul className="mt-2 space-y-1.5">
        {lines.map((line) => (
          <li key={line.label} className="text-xs">
            <span className="flex items-baseline justify-between gap-2">
              <span className="text-neutral-600">{line.label}</span>
              <span className={`font-semibold tabular-nums ${TEXT[line.tone]}`}>
                {line.have}/{line.need}
                {line.note && <span className="font-medium"> · {line.note}</span>}
              </span>
            </span>
            {line.missing.length > 0 && (
              <span className="block truncate text-amber-700" title={line.missing.join(', ')}>
                Needs {line.missing.length > 2 ? `${line.missing.length}: ` : ''}
                {line.missing.join(', ')}
              </span>
            )}
          </li>
        ))}
      </ul>
      {extra}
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

// The whole picture as a table: one row per ad account or profile, one column per thing it should reach
function Grid({ title, rows, groups, note }: { title: string; rows: Item[]; groups: GridGroup[]; note?: string }) {
  const shown = groups.filter((group) => group.columns.length)
  return (
    <div className="mt-8">
      <h3 className="text-sm font-semibold">{title}</h3>
      <div className="mt-2 overflow-x-auto rounded-lg border border-neutral-200 bg-white">
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b border-neutral-200 text-left text-xs text-neutral-600">
              <th scope="col" className="px-3 py-2 font-medium">
                {title}
              </th>
              {shown.flatMap((group) =>
                group.columns.map((column) => {
                  const Icon = KINDS[group.kind].icon
                  return (
                    <th key={column.key} scope="col" className="px-3 py-2 font-medium whitespace-nowrap">
                      <span className="inline-flex items-center gap-1" title={`${KINDS[group.kind].label} · ${column.fbId}`}>
                        <Icon className="size-3.5 text-neutral-400" />
                        {column.name}
                      </span>
                    </th>
                  )
                }),
              )}
            </tr>
          </thead>
          <tbody className="divide-y divide-neutral-100">
            {rows.map((row) => (
              <tr key={row.key}>
                <th scope="row" className="px-3 py-2 text-left font-medium whitespace-nowrap">
                  {row.name}
                </th>
                {shown.flatMap((group) =>
                  group.columns.map((column) => {
                    const cell = group.cell(row, column)
                    return (
                      <td key={column.key} className="px-3 py-2 whitespace-nowrap">
                        {cell.ok ? (
                          <span className={`inline-flex items-center gap-1 ${TEXT[cell.tone ?? 'green']}`}>
                            <Check className="size-4" />
                            {cell.label}
                          </span>
                        ) : (
                          <span className="font-medium text-amber-700">Missing</span>
                        )}
                      </td>
                    )
                  }),
                )}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {note && <p className="mt-1.5 text-xs text-neutral-500">{note}</p>}
    </div>
  )
}

function SyncPanel({ sync, onClose }: { sync: SyncState; onClose: () => void }) {
  const done = sync.current === undefined
  const failed = sync.results.filter((result) => !result.ok)
  return (
    <div role="status" className="mt-3 rounded-lg border border-neutral-200 bg-white px-4 py-3 text-sm">
      <div className="flex items-start justify-between gap-3">
        <p className="font-medium">
          {done
            ? `Synced ${sync.results.length - failed.length} of ${sync.total} profiles. Infrastructure shows the same result.`
            : `Syncing ${sync.current} (${sync.results.length + 1} of ${sync.total}). Keep this tab open.`}
        </p>
        {done && (
          <button onClick={onClose} aria-label="Close" className="inline-flex size-6 items-center justify-center rounded text-neutral-500 hover:bg-neutral-100">
            <X className="size-3.5" />
          </button>
        )}
      </div>
      {sync.results.length > 0 && (
        <ul className="mt-2 space-y-1 text-xs">
          {sync.results.map((result) => (
            <li key={result.name} className={result.ok ? 'text-neutral-600' : 'text-red-700'}>
              <span className="font-medium">{result.name}:</span> {result.detail}
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
