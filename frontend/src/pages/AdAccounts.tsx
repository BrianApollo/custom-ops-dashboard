import { RefreshCcw, Search } from 'lucide-react'
import { ToggleGroup } from 'radix-ui'
import { useMemo, useState, type ReactNode } from 'react'
import { useAuth } from '../auth'
import { campaignsOf, helpReason, isDown, isRunning, isSales, parseSlots, reaches, sectionOf, SECTIONS, SLOT_KEYS, stageOf, type Campaign, type Section } from '../components/fb-setup/model'
import { Count, From, Spend, TD, TH, YesNo } from '../components/fb-setup/parts'
import { RoleMark } from '../components/infrastructure/RoleMark'
import { isDeadProfile, itemKey, useInfrastructure, type Item } from '../components/infrastructure/model'
import { button } from '../components/ui'
import { useRecords } from '../data'
import { api, ApiError, text } from '../lib/api'
import { lastFour } from './Cards'

const TAB_KEY = 'ad-accounts-tab'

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
    const now = Date.now()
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
  }, [data])

  if (error) {
    return (
      <div role="alert" className="rounded-lg border border-dashed border-red-300 px-4 py-10 text-center text-sm text-red-700">
        {error}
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
  const rows = filed[tab].filter(({ account, campaigns }) => !words || account.haystack.includes(words) || campaigns.some((campaign) => campaign.name.toLowerCase().includes(words)))
  const unseen = filed.live.filter(({ account }) => seen(account) === false).length
  const noCard = filed.live.filter(({ account }) => !card(account)).length
  // budgets a day, one total per currency (an account bills in its own)
  const dayTotals = new Map<string, number>()
  for (const { account, running } of filed.live) {
    const sum = running.filter(isSales).reduce((s, campaign) => s + (campaign.budget ?? 0), 0)
    if (sum) dayTotals.set(currencyOf(account), (dayTotals.get(currencyOf(account)) ?? 0) + sum)
  }
  const dayTotal = [...dayTotals].map(([currency, amount]) => inCurrency(currency, amount)).join(' + ')
  // An account that is not gone and whose campaigns were not read in the last hours may be filed on old news.
  const DAY = 24 * 60 * 60 * 1000
  const stale = (account: Item) => {
    const at = Date.parse(text(account.record, 'Campaigns Checked'))
    return !isDown(account) && (Number.isNaN(at) || at < (lastSync ?? Date.now() - DAY))
  }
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
    <th scope="row" className={`${TD} sticky left-0 z-[1] bg-white text-left font-medium sm:whitespace-nowrap`}>
      <div className="max-sm:w-32 max-sm:[overflow-wrap:anywhere]">
      <span className={isDown(account) ? 'text-red-600 line-through' : ''}>{account.name}</span>
      {account.status && account.status !== 'Active' && <span className={`ml-2 text-xs font-medium ${isDown(account) ? 'text-red-600' : 'text-amber-600'}`}>{account.status}</span>}
      {account.hidden && <span className="ml-2 rounded border border-neutral-300 px-1 text-[10px] font-medium text-neutral-500 uppercase">hidden</span>}
      <span className="block text-xs font-normal text-neutral-400">{account.fbId}</span>
      </div>
    </th>
  )
  const cardCells = (account: Item) => {
    const ours = ourCard(account)
    const same = ours && lastFour(card(account)) === text(ours, 'Last 4')
    return (
      <>
        <td className={`${TD} whitespace-nowrap ${card(account) ? '' : 'text-neutral-400'}`}>{card(account) || 'No card'}</td>
        <td className={`${TD} whitespace-nowrap`}>
          {ours ? (
            <span className={same ? 'text-emerald-700' : 'font-medium text-red-700'} title={same ? 'Facebook shows the same card' : 'Facebook shows a different card, or none'}>
              {text(ours, 'Name')} · {text(ours, 'Last 4')}
              {!same && <span className="block text-xs font-medium">not the card Facebook shows</span>}
            </span>
          ) : (
            <span className="text-neutral-400">-</span>
          )}
        </td>
      </>
    )
  }
  const bmCell = (account: Item) => {
    const bms = bmsOf(account)
    return (
      <td className={`${TD} max-w-64 truncate text-neutral-600`} title={bms.join(', ')}>
        {bms.length ? bms.join(', ') : <span className="text-neutral-400">None</span>}
      </td>
    )
  }
  const setupCell = (account: Item) => <td className={`${TD} text-neutral-600`}>{setupOf.get(account.id)?.join(', ') ?? <span className="text-neutral-400">None</span>}</td>
  const checkedCell = (account: Item) => (
    <td className={`${TD} whitespace-nowrap ${stale(account) ? 'font-medium text-amber-600' : 'text-neutral-600'}`} title={stale(account) ? 'Not read from Facebook lately: this row may be old news' : undefined}>
      {checked(account) || 'Not checked yet'}
      {stale(account) && checked(account) && <span className="block text-xs font-medium">may be out of date</span>}
    </td>
  )
  const spentCell = (account: Item) => (
    <td className={TD}>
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
    <thead>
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
      <table className="w-full text-sm">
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
        <tbody className="divide-y divide-neutral-100">
          {rows.map(({ account, running }) => {
            const sales = running.filter(isSales)
            const warm = running.filter((campaign) => !isSales(campaign))
            return (
              <tr key={account.id} data-account={account.id}>
                {name(account)}
                <td className={TD}>
                  {sales.map((campaign) => (
                    <span key={campaign.id} className="block font-medium">
                      {campaign.name}
                    </span>
                  ))}
                  {warm.length > 0 && <span className="block text-xs text-amber-700">page likes still running</span>}
                </td>
                <td className={`${TD} whitespace-nowrap tabular-nums`}>
                  {sales.map((campaign) => (
                    <span key={campaign.id} className="block">
                      {money(account, campaign.budget) || <span className="text-neutral-400">-</span>}
                    </span>
                  ))}
                </td>
                {cardCells(account)}
                <td className={TD}>
                  <YesNo value={seen(account)} yes="RedTrack sees it" no="RedTrack cannot see it" />
                </td>
                {setupCell(account)}
                {checkedCell(account)}
              </tr>
            )
          })}
        </tbody>
      </table>
    ),
    pagelikes: (
      <table className="w-full text-sm">
        {head('Ad account', 'Campaign', 'Started', 'Ends', <>Ads<From>Facebook's review</From></>, ...cardHeads, CHECKED)}
        <tbody className="divide-y divide-neutral-100">
          {rows.map(({ account, running }) => (
            <tr key={account.id} data-account={account.id}>
              {name(account)}
              <td className={TD}>
                {running.map((campaign) => (
                  <span key={campaign.id} className="block">
                    {campaign.name}
                  </span>
                ))}
              </td>
              <td className={`${TD} whitespace-nowrap text-neutral-600`}>{short(running[0]?.started) || '-'}</td>
              <td className={`${TD} whitespace-nowrap text-neutral-600`}>{short(running[0]?.ends) || <span className="text-neutral-400">No end set</span>}</td>
              <td className={`${TD} whitespace-nowrap`}>{adsCell(running[0])}</td>
              {cardCells(account)}
              {checkedCell(account)}
            </tr>
          ))}
        </tbody>
      </table>
    ),
    preparing: (
      <table className="w-full text-sm">
        {head('Ad account', 'Where it stands', <>Spent<From>in its life</From></>, ...cardHeads, <>BMs<From>sync</From></>, 'Setup', CHECKED)}
        <tbody className="divide-y divide-neutral-100">
          {rows.map(({ account, campaigns }) => {
            const sold = campaigns.find(isSales)
            const warmed = campaigns.find((campaign) => !isSales(campaign))
            return (
              <tr key={account.id} data-account={account.id}>
                {name(account)}
                <td className={`${TD} whitespace-nowrap`}>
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
              </tr>
            )
          })}
        </tbody>
      </table>
    ),
    help: (
      <table className="w-full text-sm">
        {head('Ad account', 'Why it needs help', 'Campaign', <>Spent<From>in its life</From></>, ...cardHeads, <>BMs<From>sync</From></>, CHECKED)}
        <tbody className="divide-y divide-neutral-100">
          {rows.map(({ account, campaigns, running }) => (
            <tr key={account.id} data-account={account.id}>
              {name(account)}
              <td className={`${TD} font-medium whitespace-nowrap text-red-700`}>{helpReason(account)}</td>
              <td className={`${TD} text-neutral-600`}>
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
            </tr>
          ))}
        </tbody>
      </table>
    ),
    dead: (
      <table className="w-full text-sm">
        {head('Ad account', 'Last campaign', <>Spent<From>in its life</From></>, ...cardHeads, <>BMs<From>sync</From></>, CHECKED)}
        <tbody className="divide-y divide-neutral-100">
          {rows.map(({ account, campaigns }) => (
            <tr key={account.id} data-account={account.id}>
              {name(account)}
              <td className={`${TD} text-neutral-600`}>{campaigns[0]?.name ?? <span className="text-neutral-400">-</span>}</td>
              {spentCell(account)}
              {cardCells(account)}
              {bmCell(account)}
              {checkedCell(account)}
            </tr>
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
            if (!value) return
            setTab(value as Section)
            localStorage.setItem(TAB_KEY, value)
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
        {tab === 'live' && dayTotal && (
          <Count n={filed.live.length} tone="good">
            live · {dayTotal} a day in budgets
          </Count>
        )}
        {tab === 'live' &&
          (redtrack ? (
            unseen > 0 && (
              <Count n={unseen} tone="bad">
                live that RedTrack cannot see
              </Count>
            )
          ) : (
            <span className="rounded-full border-[1.5px] border-amber-300 px-3 py-1 text-sm text-amber-700">No RedTrack profile set (Infrastructure)</span>
          ))}
        {tab === 'live' && noCard > 0 && (
          <Count n={noCard} tone="bad">
            live with no card shown
          </Count>
        )}
        <span className="flex-1" />
        <div className="relative w-56">
          <Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-neutral-400" />
          <input
            type="search"
            aria-label="Search ad accounts"
            placeholder="Search"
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

      <div className="mt-4 overflow-x-auto rounded-xl border border-neutral-200">
        {tables[tab]}
        {rows.length === 0 && <p className="px-4 py-10 text-center text-sm text-neutral-500">{words ? 'Nothing matches.' : EMPTY[tab]}</p>}
      </div>
    </>
  )
}
