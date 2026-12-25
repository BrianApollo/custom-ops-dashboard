import { RefreshCcw, Search } from 'lucide-react'
import { ToggleGroup } from 'radix-ui'
import { Children, cloneElement, isValidElement, useEffect, useMemo, useState, type ReactNode } from 'react'
import { useAuth } from '../auth'
import { campaignsOf, helpReason, isDown, isRunning, isSales, parseSlots, reaches, sectionOf, SECTIONS, SLOT_KEYS, stageOf, warmKind, type Campaign, type Section } from '../components/fb-setup/model'
import { Count, From, Spend, TD, TH, YesNo } from '../components/fb-setup/parts'
import { RoleMark } from '../components/infrastructure/RoleMark'
import { isDeadProfile, itemKey, useInfrastructure, type Item } from '../components/infrastructure/model'
import { button } from '../components/ui'
import { useRecords } from '../data'
import { api, ApiError, text } from '../lib/api'
import { lastFour } from './Cards'

const TAB_KEY = 'ad-accounts-tab'

// On a phone a row is a small card: each cell on its own line with its column's name in front (`data-label`, set
// by Row from LABELS), so budget, card, RedTrack and the last check are all on the screen without scrolling sideways.
const CELL = `${TD} max-sm:relative max-sm:block max-sm:min-h-6 max-sm:max-w-none max-sm:py-0.5 max-sm:pr-0 max-sm:pl-28 max-sm:before:absolute max-sm:before:top-1 max-sm:before:left-0 max-sm:before:text-xs max-sm:before:text-neutral-500 max-sm:before:content-[attr(data-label)]`
const CARD = ['Card on Facebook', 'Our card']
const LABELS: Record<Section, string[]> = {
  live: ['', 'Campaign', 'Budget a day', ...CARD, 'RedTrack sees it', 'Setup', 'Last checked'],
  pagelikes: ['', 'Campaign', 'Started', 'Ends', 'Ads', ...CARD, 'Last checked'],
  preparing: ['', 'Where it stands', 'Spent', ...CARD, 'BMs', 'Setup', 'Last checked'],
  help: ['', 'Why', 'Campaign', 'Spent', ...CARD, 'BMs', 'Last checked'],
  dead: ['', 'Last campaign', 'Spent', ...CARD, 'BMs', 'Last checked'],
}
function Row({ id, labels, children }: { id: string; labels: string[]; children: ReactNode }) {
  return (
    <tr data-account={id} className="max-sm:block max-sm:px-4 max-sm:py-3 max-sm:[&_*]:whitespace-normal!">
      {Children.toArray(children).map((cell, index) => (isValidElement<{ 'data-label'?: string }>(cell) ? cloneElement(cell, { 'data-label': labels[index] }) : cell))}
    </tr>
  )
}

// 25 Dec 04:49
const short = (value: string | null | undefined) => {
  const time = value ? Date.parse(value) : NaN
  return Number.isNaN(time) ? '' : new Date(time).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hour12: false })
}

// Every ad account, filed in one place (Jay, 2026-12-25): running a live campaign, running page likes,
// preparing (alive, nothing running), needs help (we cannot say: a failed payment, a review, never read) or dead. Nothing is set by hand: the account's status and its campaigns come
// from the Facebook sync (`sectionOf` in fb-setup/model.ts), so pressing Sync is what moves an account.
// Same records as Infrastructure (useInfrastructure); this page writes nothing itself.
export function AdAccounts() {
  const { expire } = useAuth()
  const { data, error, reload } = useInfrastructure()
  const setups = useRecords('fb_setups', { fields: 'Name,Slots' })
  // our own record of the card staff put on each account (picked on the Cards page)
  const cards = useRecords('cards', { fields: 'Name,Last 4' })
  // `?tab=help` (the link from Infrastructure's attention strip) opens on that tab; otherwise the one last used
  const [tab, setTab] = useState<Section>(() => {
    const asked = new URLSearchParams(window.location.search).get('tab')
    return SECTIONS.find((section) => section.key === asked)?.key ?? SECTIONS.find((section) => section.key === localStorage.getItem(TAB_KEY))?.key ?? 'live'
  })
  const [query, setQuery] = useState('')
  const [notice, setNotice] = useState<{ tone: 'good' | 'bad'; text: string }>()
  const [syncing, setSyncing] = useState<{ done: number; total: number; name: string }>()
  // when the last Sync pressed on this page began: an account not read since then is marked
  const [lastSync, setLastSync] = useState<number>()
  // The time the filing is worked out for. It moves on every minute and when the browser tab is looked at again,
  // so a campaign that starts or ends while the page stays open changes place without a reload.
  const [clock, setClock] = useState(() => Date.now())
  useEffect(() => {
    const tick = () => setClock(Date.now())
    const timer = window.setInterval(tick, 60_000)
    document.addEventListener('visibilitychange', tick)
    return () => {
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', tick)
    }
  }, [])
  // a count pressed at the top: only the rows it counts are listed
  const [only, setOnly] = useState<'unseen' | 'nocard' | 'stale'>()

  // which setup each ad account sits in
  const setupOf = useMemo(() => {
    const names = new Map<string, string[]>()
    for (const record of setups.records ?? []) {
      const slots = parseSlots(record.fields.Slots)
      for (const id of SLOT_KEYS.flatMap((key) => slots[key])) names.set(id, [...(names.get(id) ?? []), text(record, 'Name') || 'Unnamed'])
    }
    return names
  }, [setups.records])

  // each account's place, worked out once per load ("running" depends on the time: a warm-up ends itself)
  const filed = useMemo(() => {
    const now = clock
    const out: Record<Section, { account: Item; campaigns: Campaign[]; running: Campaign[] }[]> = { live: [], pagelikes: [], preparing: [], help: [], dead: [] }
    // every account has a place, the ones hidden on Infrastructure too (they carry a small "hidden" mark)
    for (const account of data?.adAccounts ?? []) {
      const campaigns = campaignsOf(account)
      out[sectionOf(account, now)].push({ account, campaigns, running: campaigns.filter((campaign) => isRunning(campaign, now)) })
    }
    const budget = (row: { running: Campaign[] }) => row.running.filter(isSales).reduce((sum, campaign) => sum + (campaign.budget ?? 0), 0)
    out.live.sort((a, b) => budget(b) - budget(a) || a.account.name.localeCompare(b.account.name))
    out.pagelikes.sort((a, b) => String(b.running[0]?.started ?? '').localeCompare(String(a.running[0]?.started ?? '')))
    out.preparing.sort((a, b) => b.campaigns.length - a.campaigns.length || stageOf(b.account).step - stageOf(a.account).step || a.account.name.localeCompare(b.account.name))
    out.dead.sort((a, b) => a.account.name.localeCompare(b.account.name))
    // the ones that had something running come first: they are the ones losing money while they wait
    out.help.sort((a, b) => b.running.length - a.running.length || b.campaigns.length - a.campaigns.length || a.account.name.localeCompare(b.account.name))
    return out
  }, [data, clock])

  if (error) {
    return (
      <div role="alert" className="rounded-lg border border-dashed border-red-300 px-4 py-10 text-center text-sm text-red-700">
        {error}
        <button type="button" onClick={reload} className={`${button.secondary} mx-auto mt-3 flex`}>
          Try again
        </button>
      </div>
    )
  }
  if (!data) return <p className="px-4 py-10 text-center text-sm text-neutral-500">Loading…</p>

  const redtrack = data.profiles.find((profile) => profile.id === data.tools.RedTrack?.profileId)
  const seen = (account: Item) => (redtrack ? reaches(redtrack, account) : undefined)
  const card = (account: Item) => text(account.record, 'Card')
  const ourCard = (account: Item) => (cards.records ?? []).find((record) => record.id === ((account.record.fields['Our Card'] as string[] | undefined) ?? [])[0])
  const checked = (account: Item) => short(text(account.record, 'Campaigns Checked'))
  const currencyOf = (account: Item) => text(account.record, 'Currency') || 'USD'
  const inCurrency = (currency: string, amount: number) => {
    try {
      return new Intl.NumberFormat('en-US', { style: 'currency', currency, maximumFractionDigits: 0 }).format(amount)
    } catch {
      return `${Math.round(amount).toLocaleString('en-US')} ${currency}`
    }
  }
  const money = (account: Item, amount: number | null) => (amount === null ? '' : inCurrency(currencyOf(account), amount))
  const bmsOf = (account: Item) =>
    [...new Set([...((account.record.fields['Linked BM'] as string[] | undefined) ?? []), ...((account.record.fields['Owner BM'] as string[] | undefined) ?? [])])]
      .flatMap((id) => data.byKey.get(itemKey('bm', id)) ?? [])
      .map((bm) => bm.name)

  const words = query.trim().toLowerCase()
  const matches = ({ account, campaigns }: { account: Item; campaigns: Campaign[] }) => !words || account.haystack.includes(words) || campaigns.some((campaign) => campaign.name.toLowerCase().includes(words))
  const unseen = filed.live.filter(({ account }) => seen(account) === false).length
  const noCard = filed.live.filter(({ account }) => !card(account)).length
  // budgets a day, one total per currency (an account bills in its own)
  const dayTotals = new Map<string, number>()
  for (const { account, running } of filed.live) {
    const sum = running.filter(isSales).reduce((s, campaign) => s + (campaign.budget ?? 0), 0)
    if (sum) dayTotals.set(currencyOf(account), (dayTotals.get(currencyOf(account)) ?? 0) + sum)
  }
  const dayTotal = [...dayTotals].map(([currency, amount]) => inCurrency(currency, amount)).join(' + ')
  // a campaign whose budget could not be read adds nothing to the total, so the total says how many those are
  const noBudget = filed.live.flatMap(({ running }) => running.filter(isSales)).filter((campaign) => campaign.budget == null).length
  // An account that is not gone and whose campaigns were not read in the last hours may be filed on old news.
  const DAY = 24 * 60 * 60 * 1000
  const stale = (account: Item) => {
    const at = Date.parse(text(account.record, 'Campaigns Checked'))
    return !isDown(account) && (Number.isNaN(at) || at < (lastSync ?? Date.now() - DAY))
  }
  const flagged = (account: Item) => (only === 'unseen' ? seen(account) === false : only === 'nocard' ? !card(account) : only === 'stale' ? stale(account) : true)
  const rows = filed[tab].filter((row) => matches(row) && flagged(row.account))
  const staleHere = filed[tab].filter(({ account }) => stale(account)).length
  // the same search in the other tabs, for when this one has nothing
  const elsewhere = words ? SECTIONS.filter(({ key }) => key !== tab).map((section) => ({ ...section, n: filed[section.key].filter(matches).length })).filter(({ n }) => n > 0) : []
  const choose = (next: Section) => {
    setTab(next)
    setOnly(undefined)
    localStorage.setItem(TAB_KEY, next)
  }
  // a count that lists only its rows when pressed
  const flag = (id: NonNullable<typeof only>, n: number, label: string, tone: 'bad' | 'neutral' = 'bad') => (
    <button
      type="button"
      aria-pressed={only === id}
      title={only === id ? 'Show every row again' : 'Show only these'}
      onClick={() => setOnly(only === id ? undefined : id)}
      className={`rounded-full focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700 ${only === id ? 'ring-2 ring-blue-700 ring-offset-1' : 'hover:bg-neutral-50'}`}
    >
      <Count n={n} tone={tone}>
        {label}
      </Count>
    </button>
  )
  // a second list (setups, our cards) that has not arrived is not the same as "none"
  const waiting = (source: { error?: string }) => (source.error ? <span className="text-red-700">Could not load</span> : <span className="text-neutral-400">Checking…</span>)
  const missed = lastSync ? SECTIONS.flatMap(({ key }) => filed[key]).filter(({ account }) => stale(account)).map(({ account }) => account.name) : []

  // The existing per-profile sync, one profile after another (as "Sync all" on Infrastructure does): it re-reads
  // every account's status and campaigns, and the page then files the accounts again.
  async function sync() {
    if (!data || syncing) return
    const profiles = data.profiles.filter((profile) => profile.record.fields.hasToken && !isDeadProfile(profile))
    setNotice(undefined)
    const began = Date.now()
    const failed: string[] = []
    for (const [index, profile] of profiles.entries()) {
      setSyncing({ done: index, total: profiles.length, name: profile.name })
      try {
        const { counts } = await api<{ counts: { errors: number } }>(`/facebook/profiles/${profile.id}/sync`, { method: 'POST' })
        if (counts.errors) failed.push(`${profile.name} (part of it)`)
      } catch (err) {
        if (err instanceof ApiError && err.status === 401) {
          setSyncing(undefined)
          return expire()
        }
        failed.push(profile.name)
      }
    }
    setSyncing(undefined)
    setLastSync(began)
    setNotice(
      failed.length
        ? { tone: 'bad', text: `Checked ${profiles.length - failed.length} of ${profiles.length} profiles. Could not check: ${failed.join(', ')}.` }
        : { tone: 'good', text: `Checked all ${profiles.length} profiles.` },
    )
    reload()
  }

  const name = (account: Item) => (
    <th scope="row" className={`${TD} sticky left-0 z-[1] bg-white text-left font-medium whitespace-nowrap max-sm:static max-sm:block max-sm:px-0 max-sm:pt-0 max-sm:pb-1 max-sm:text-base`}>
      <div>
      <span>{account.name}</span>
      {account.status && account.status !== 'Active' && <span className={`ml-2 text-xs font-medium ${isDown(account) ? 'text-red-600' : 'text-amber-600'}`}>{account.status}</span>}
      {account.hidden && <span className="ml-2 rounded border border-neutral-300 px-1 text-[10px] font-medium text-neutral-500 uppercase">hidden</span>}
      <span className="block text-xs font-normal text-neutral-400">{account.fbId}</span>
      </div>
    </th>
  )
  const cardCells = (account: Item) => {
    const ours = ourCard(account)
    const same = ours && lastFour(card(account)) === text(ours, 'Last 4')
    return [
        <td key="facebook" className={`${CELL} whitespace-nowrap ${card(account) ? '' : 'text-neutral-400'}`}>{card(account) || 'No card'}</td>,
        <td key="ours" className={`${CELL} whitespace-nowrap`}>
          {!cards.records ? (
            waiting(cards)
          ) : ours ? (
            <span className={same ? 'text-emerald-700' : 'font-medium text-red-700'} title={same ? 'Facebook shows the same card' : 'Facebook shows a different card, or none'}>
              {text(ours, 'Name')} · {text(ours, 'Last 4')}
              {!same && <span className="block text-xs font-medium">not the card Facebook shows</span>}
            </span>
          ) : (
            <span className="text-neutral-400">-</span>
          )}
        </td>,
    ]
  }
  const bmCell = (account: Item) => {
    const bms = bmsOf(account)
    return (
      <td className={`${CELL} max-w-64 truncate text-neutral-600`} title={bms.join(', ')}>
        {bms.length ? bms.join(', ') : <span className="text-neutral-400">None</span>}
      </td>
    )
  }
  const setupCell = (account: Item) => <td className={`${CELL} text-neutral-600`}>{!setups.records ? waiting(setups) : (setupOf.get(account.id)?.join(', ') ?? <span className="text-neutral-400">None</span>)}</td>
  const checkedCell = (account: Item) => (
    <td className={`${CELL} whitespace-nowrap ${stale(account) ? 'font-medium text-amber-600' : 'text-neutral-600'}`} title={stale(account) ? 'Not read from Facebook lately: this row may be old news' : undefined}>
      {checked(account) || 'Not checked yet'}
      {stale(account) && checked(account) && <span className="block text-xs font-medium">may be out of date</span>}
    </td>
  )
  const spentCell = (account: Item) => (
    <td className={CELL}>
      <span className="flex items-center gap-2 whitespace-nowrap text-neutral-600">
        <Spend account={account} />
        {money(account, stageOf(account).spent)}
      </span>
    </td>
  )
  // how the ads of a campaign stand with Facebook's review
  const adsCell = (campaign: Campaign | undefined) => {
    const ads = campaign?.ads
    if (!ads || !ads.total) return <span className="text-neutral-400">-</span>
    if (ads.rejected) return <span className="font-medium text-red-700">{ads.rejected} of {ads.total} rejected</span>
    if (ads.review) return <span className="text-amber-700">{ads.review} of {ads.total} in review</span>
    return <span className="text-emerald-700">{ads.approved} of {ads.total} approved</span>
  }
  const head = (...columns: ReactNode[]) => (
    <thead className="max-sm:hidden">
      <tr className="border-b border-neutral-200">
        {columns.map((column, index) => (
          <th key={index} scope="col" className={`${TH} ${index === 0 ? 'sticky left-0 z-[1] bg-white' : ''}`}>
            {column}
          </th>
        ))}
      </tr>
    </thead>
  )
  const cardHeads = [
    <>
      Card<From>from Facebook</From>
    </>,
    <>
      Our card<From>our record, Cards page</From>
    </>,
  ]
  const CHECKED = (
    <>
      Last checked<From>sync</From>
    </>
  )

  const tables: Record<Section, ReactNode> = {
    live: (
      <table className="w-full text-sm max-sm:block">
        {head(
          'Ad account',
          'Campaign',
          <>
            Budget<From>a day</From>
          </>,
          ...cardHeads,
          <>
            <span className="flex items-center gap-1.5">
              <RoleMark role="RedTrack" className="size-4" />
              RedTrack sees it
            </span>
            <From>{redtrack ? `as ${redtrack.name}` : 'no profile set'}</From>
          </>,
          'Setup',
          CHECKED,
        )}
        <tbody className="divide-y divide-neutral-100 max-sm:block">
          {rows.map(({ account, running }) => {
            const sales = running.filter(isSales)
            const warm = running.filter((campaign) => !isSales(campaign))
            return (
              <Row key={account.id} id={account.id} labels={LABELS.live}>
                {name(account)}
                <td className={CELL}>
                  {sales.map((campaign) => (
                    <span key={campaign.id} className="block font-medium">
                      {campaign.name}
                    </span>
                  ))}
                  {warm.length > 0 && <span className="block text-xs text-amber-700">{[...new Set(warm.map((campaign) => warmKind(campaign) || 'page likes'))].join(' and ')} still running</span>}
                </td>
                <td className={`${CELL} whitespace-nowrap tabular-nums`}>
                  {sales.map((campaign) => (
                    <span key={campaign.id} className="block">
                      {money(account, campaign.budget) || <span className="text-neutral-400">-</span>}
                    </span>
                  ))}
                </td>
                {cardCells(account)}
                <td className={CELL}>
                  <YesNo value={seen(account)} yes="RedTrack sees it" no="RedTrack cannot see it" />
                </td>
                {setupCell(account)}
                {checkedCell(account)}
              </Row>
            )
          })}
        </tbody>
      </table>
    ),
    pagelikes: (
      <table className="w-full text-sm max-sm:block">
        {head('Ad account', 'Campaign', 'Started', 'Ends', <>Ads<From>Facebook's review</From></>, ...cardHeads, CHECKED)}
        <tbody className="divide-y divide-neutral-100 max-sm:block">
          {rows.map(({ account, running }) => (
            <Row key={account.id} id={account.id} labels={LABELS.pagelikes}>
              {name(account)}
              <td className={CELL}>
                {running.map((campaign) => (
                  <span key={campaign.id} className="block">
                    {campaign.name}
                    {warmKind(campaign) && <span className="ml-1.5 text-xs font-medium text-amber-700">{warmKind(campaign)}, not page likes</span>}
                  </span>
                ))}
              </td>
              <td className={`${CELL} whitespace-nowrap text-neutral-600`}>{short(running[0]?.started) || '-'}</td>
              <td className={`${CELL} whitespace-nowrap text-neutral-600`}>{short(running[0]?.ends) || <span className="text-neutral-400">No end set</span>}</td>
              <td className={`${CELL} whitespace-nowrap`}>{adsCell(running[0])}</td>
              {cardCells(account)}
              {checkedCell(account)}
            </Row>
          ))}
        </tbody>
      </table>
    ),
    preparing: (
      <table className="w-full text-sm max-sm:block">
        {head('Ad account', 'Where it stands', <>Spent<From>in its life</From></>, ...cardHeads, <>BMs<From>sync</From></>, 'Setup', CHECKED)}
        <tbody className="divide-y divide-neutral-100 max-sm:block">
          {rows.map(({ account, campaigns }) => {
            const sold = campaigns.find(isSales)
            const warmed = campaigns.find((campaign) => !isSales(campaign))
            return (
              <Row key={account.id} id={account.id} labels={LABELS.preparing}>
                {name(account)}
                <td className={`${CELL} whitespace-nowrap`}>
                  {!checked(account) ? (
                    <span className="text-neutral-400">-</span>
                  ) : sold ? (
                    <span className="text-neutral-700">Campaign switched off: {sold.name}</span>
                  ) : warmed ? (
                    <span className="text-emerald-700">Page likes finished{warmed.started ? ` · ${short(warmed.started)}` : ''}</span>
                  ) : (
                    <span className="text-neutral-500">No campaign yet</span>
                  )}
                </td>
                {spentCell(account)}
                {cardCells(account)}
                {bmCell(account)}
                {setupCell(account)}
                {checkedCell(account)}
              </Row>
            )
          })}
        </tbody>
      </table>
    ),
    help: (
      <table className="w-full text-sm max-sm:block">
        {head('Ad account', 'Why it needs help', 'Campaign', <>Spent<From>in its life</From></>, ...cardHeads, <>BMs<From>sync</From></>, CHECKED)}
        <tbody className="divide-y divide-neutral-100 max-sm:block">
          {rows.map(({ account, campaigns, running }) => (
            <Row key={account.id} id={account.id} labels={LABELS.help}>
              {name(account)}
              <td className={`${CELL} font-medium whitespace-nowrap text-red-700`}>{helpReason(account)}</td>
              <td className={`${CELL} text-neutral-600`}>
                {(running.length ? running : campaigns.slice(0, 1)).map((campaign) => (
                  <span key={campaign.id} className="block whitespace-nowrap">
                    {campaign.name}
                    {running.includes(campaign) && <span className="ml-1.5 text-xs text-amber-700">was switched on{campaign.budget ? ` · ${money(account, campaign.budget)} a day` : ''}</span>}
                  </span>
                ))}
                {campaigns.length === 0 && <span className="text-neutral-400">-</span>}
              </td>
              {spentCell(account)}
              {cardCells(account)}
              {bmCell(account)}
              {checkedCell(account)}
            </Row>
          ))}
        </tbody>
      </table>
    ),
    dead: (
      <table className="w-full text-sm max-sm:block">
        {head('Ad account', 'Last campaign', <>Spent<From>in its life</From></>, ...cardHeads, <>BMs<From>sync</From></>, CHECKED)}
        <tbody className="divide-y divide-neutral-100 max-sm:block">
          {rows.map(({ account, campaigns }) => (
            <Row key={account.id} id={account.id} labels={LABELS.dead}>
              {name(account)}
              <td className={`${CELL} text-neutral-600`}>{campaigns[0]?.name ?? <span className="text-neutral-400">-</span>}</td>
              {spentCell(account)}
              {cardCells(account)}
              {bmCell(account)}
              {checkedCell(account)}
            </Row>
          ))}
        </tbody>
      </table>
    ),
  }
  const EMPTY: Record<Section, string> = {
    live: 'No confirmed live campaigns.',
    pagelikes: 'No confirmed page-like campaigns.',
    preparing: 'No ad account is waiting to be started.',
    help: 'No ad account needs help.',
    dead: 'No dead ad accounts.',
  }

  return (
    <>
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="text-2xl font-semibold tracking-tight">Ad Accounts</h1>
        <span className="flex-1" />
        {syncing && (
          <span role="status" className="text-sm text-neutral-600">
            Checking {syncing.done + 1} of {syncing.total}: {syncing.name}
          </span>
        )}
        <button onClick={sync} disabled={Boolean(syncing)} className={button.secondary} title="Reads every profile's ad accounts and campaigns from Facebook again">
          <RefreshCcw className={`size-4 ${syncing ? 'animate-spin' : ''}`} />
          {syncing ? 'Syncing…' : 'Sync'}
        </button>
      </div>

      <div className="mt-4 flex flex-wrap items-center gap-2">
        <ToggleGroup.Root
          type="single"
          value={tab}
          onValueChange={(value) => {
            if (value) choose(value as Section)
          }}
          aria-label="Which ad accounts"
          className="inline-flex max-w-full overflow-x-auto rounded-md border border-neutral-300 p-0.5 whitespace-nowrap"
        >
          {SECTIONS.map(({ key, label }) => (
            <ToggleGroup.Item key={key} value={key} className="rounded px-3 py-1 text-sm text-neutral-600 data-[state=on]:bg-blue-700 data-[state=on]:font-medium data-[state=on]:text-white">
              {label} <span className={`tabular-nums ${key === 'help' && filed.help.length && tab !== 'help' ? 'font-semibold text-red-600' : 'opacity-70'}`}>{filed[key].length}</span>
            </ToggleGroup.Item>
          ))}
        </ToggleGroup.Root>
        {tab === 'live' && filed.live.length > 0 && (
          <Count n={filed.live.length} tone="good">
            account{filed.live.length === 1 ? '' : 's'} running sales{dayTotal ? ` · ${dayTotal} a day in budgets` : ''}
            {noBudget > 0 && ` · ${noBudget} campaign${noBudget === 1 ? '' : 's'} with no budget read`}
          </Count>
        )}
        {tab === 'live' &&
          (redtrack ? (
            unseen > 0 && flag('unseen', unseen, 'live that RedTrack cannot see')
          ) : (
            <span className="rounded-full border-[1.5px] border-amber-300 px-3 py-1 text-sm text-amber-700">No RedTrack profile set (Infrastructure)</span>
          ))}
        {tab === 'live' && noCard > 0 && flag('nocard', noCard, 'live with no card shown')}
        {tab !== 'dead' && staleHere > 0 && flag('stale', staleHere, 'may be out of date', 'neutral')}
        <span className="flex-1" />
        <div className="relative w-56">
          <Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-neutral-400" />
          <input
            type="search"
            aria-label="Search ad accounts"
            placeholder="Search this tab"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            className="h-8 w-full rounded-md border border-neutral-300 pr-2 pl-8 text-sm outline-none focus:border-blue-700"
          />
        </div>
      </div>
      {notice && (
        <p role={notice.tone === 'bad' ? 'alert' : 'status'} className={`mt-3 text-sm ${notice.tone === 'bad' ? 'text-red-700' : 'text-emerald-700'}`}>
          {notice.text}
        </p>
      )}
      {!syncing && missed.length > 0 && (
        <p role="alert" className="mt-2 text-sm text-amber-700">
          {missed.length} ad account{missed.length === 1 ? '' : 's'} could not be read in that sync, so {missed.length === 1 ? 'its row' : 'their rows'} may be old news (the date in orange): {missed.slice(0, 8).join(', ')}
          {missed.length > 8 ? ` and ${missed.length - 8} more` : ''}.
        </p>
      )}

      {(setups.error || cards.error) && (
        <p role="alert" className="mt-2 text-sm text-red-700">
          Could not load {[setups.error && 'the setups', cards.error && 'our cards'].filter(Boolean).join(' and ')}, so those columns are not filled in.{' '}
          <button
            type="button"
            onClick={() => {
              if (setups.error) setups.reload()
              if (cards.error) cards.reload()
            }}
            className="font-medium underline underline-offset-2"
          >
            Try again
          </button>
        </p>
      )}
      {(words || only) && (
        <p role="status" className="mt-3 text-sm text-neutral-600">
          Showing {rows.length} of {filed[tab].length} in {SECTIONS.find((section) => section.key === tab)?.label}; the counts above are for the whole tab.{' '}
          {only && (
            <button type="button" onClick={() => setOnly(undefined)} className="font-medium text-blue-800 underline underline-offset-2">
              Clear filter
            </button>
          )}
        </p>
      )}

      <div className="mt-4 overflow-x-auto rounded-xl border border-neutral-200">
        {tables[tab]}
        {rows.length === 0 && (
          <p className="px-4 py-10 text-center text-sm text-neutral-500">
            {words || only ? `No matches in ${SECTIONS.find((section) => section.key === tab)?.label}.` : EMPTY[tab]}
            {elsewhere.map((section) => (
              <button key={section.key} type="button" onClick={() => choose(section.key)} className="ml-2 font-medium text-blue-800 underline underline-offset-2">
                {section.n} in {section.label}
              </button>
            ))}
          </p>
        )}
      </div>
    </>
  )
}
