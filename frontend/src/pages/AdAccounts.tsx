import { Search } from 'lucide-react'
import { ToggleGroup } from 'radix-ui'
import { useMemo, useState } from 'react'
import { useAuth } from '../auth'
import { isDown, parseSlots, reaches, SLOT_KEYS, stageOf } from '../components/fb-setup/model'
import { Count, From, OnOff, Spend, TD, TH, YesNo } from '../components/fb-setup/parts'
import { RoleMark } from '../components/infrastructure/RoleMark'
import { itemKey, useInfrastructure, type Item } from '../components/infrastructure/model'
import { useRecords } from '../data'
import { api, ApiError, text } from '../lib/api'
import { lastFour } from './Cards'

// Every ad account in one list (Jay, 2026-12-24): is it one we are running on, how far along is it, what card
// is on it, and can RedTrack see it. Same records as Infrastructure (useInfrastructure); the only thing written
// here is the Active switch (field `In Use`), through the ordinary data API.
export function AdAccounts() {
  const { expire } = useAuth()
  const { data, error, reload } = useInfrastructure()
  const setups = useRecords('fb_setups', { fields: 'Name,Slots' })
  // our own record of the card staff put on each account (picked on the Cards page)
  const cards = useRecords('cards', { fields: 'Name,Last 4' })
  const [show, setShow] = useState<'active' | 'all'>('active')
  const [query, setQuery] = useState('')
  const [notice, setNotice] = useState('')
  // switches flipped but not confirmed by a reload yet, so the row answers at once
  const [pending, setPending] = useState<Record<string, boolean>>({})

  // which setup each ad account sits in
  const setupOf = useMemo(() => {
    const names = new Map<string, string[]>()
    for (const record of setups.records ?? []) {
      const slots = parseSlots(record.fields.Slots)
      for (const id of SLOT_KEYS.flatMap((key) => slots[key])) names.set(id, [...(names.get(id) ?? []), text(record, 'Name') || 'Unnamed'])
    }
    return names
  }, [setups.records])

  if (error) {
    return (
      <div role="alert" className="rounded-lg border border-dashed border-red-300 px-4 py-10 text-center text-sm text-red-700">
        {error}
      </div>
    )
  }
  if (!data) return <p className="px-4 py-10 text-center text-sm text-neutral-500">Loading…</p>

  const redtrack = data.profiles.find((profile) => profile.id === data.tools.RedTrack?.profileId)
  const isActive = (account: Item) => pending[account.id] ?? account.record.fields['In Use'] === true
  const seen = (account: Item) => (redtrack ? reaches(redtrack, account) : undefined)
  const card = (account: Item) => text(account.record, 'Card')
  const ourCard = (account: Item) => (cards.records ?? []).find((record) => record.id === ((account.record.fields['Our Card'] as string[] | undefined) ?? [])[0])
  const all = data.adAccounts.filter((account) => !account.hidden)
  const active = all.filter(isActive)
  const words = query.trim().toLowerCase()
  const rows = (show === 'active' ? active : all)
    .filter((account) => !words || account.haystack.includes(words))
    .sort((a, b) => Number(isActive(b)) - Number(isActive(a)) || Number(isDown(a)) - Number(isDown(b)) || stageOf(b).step - stageOf(a).step || a.name.localeCompare(b.name))

  async function flip(account: Item, on: boolean) {
    setPending((now) => ({ ...now, [account.id]: on }))
    setNotice('')
    try {
      await api(`/data/ad_accounts/${account.id}`, { method: 'PATCH', body: { fields: { 'In Use': on } } })
      reload()
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) expire()
      else setNotice((err as Error).message)
      setPending((now) => ({ ...now, [account.id]: !on }))
    }
  }

  const unseen = active.filter((account) => seen(account) === false).length
  const noCard = active.filter((account) => !card(account)).length
  const dead = active.filter(isDown).length

  return (
    <>
      <h1 className="text-2xl font-semibold tracking-tight">Ad Accounts</h1>
      <div className="mt-4 flex flex-wrap items-center gap-2">
        <Count n={active.length} tone="good">
          active
        </Count>
        {redtrack ? (
          <Count n={unseen} tone={unseen ? 'bad' : 'good'}>
            active that RedTrack cannot see
          </Count>
        ) : (
          <span className="rounded-full border-[1.5px] border-amber-300 px-3 py-1 text-sm text-amber-700">No RedTrack profile set (Infrastructure)</span>
        )}
        {noCard > 0 && (
          <Count n={noCard} tone="bad">
            active with no card
          </Count>
        )}
        {dead > 0 && (
          <Count n={dead} tone="bad">
            marked active but disabled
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
        <ToggleGroup.Root type="single" value={show} onValueChange={(value) => value && setShow(value as 'active' | 'all')} aria-label="Which ad accounts" className="inline-flex rounded-md border border-neutral-300 p-0.5">
          {(['active', 'all'] as const).map((value) => (
            <ToggleGroup.Item key={value} value={value} className="rounded px-3 py-1 text-sm text-neutral-600 data-[state=on]:bg-blue-700 data-[state=on]:font-medium data-[state=on]:text-white">
              {value === 'active' ? 'Active' : `All ${all.length}`}
            </ToggleGroup.Item>
          ))}
        </ToggleGroup.Root>
      </div>
      {notice && (
        <p role="alert" className="mt-3 text-sm text-red-700">
          {notice}
        </p>
      )}

      <div className="mt-4 overflow-x-auto rounded-xl border border-neutral-200">
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b border-neutral-200">
              <th scope="col" className={TH}>
                Ad account
              </th>
              <th scope="col" className={TH}>
                Active<From>by hand</From>
              </th>
              <th scope="col" className={TH}>
                Stage<From>from spend</From>
              </th>
              <th scope="col" className={TH}>
                Card<From>from Facebook</From>
              </th>
              <th scope="col" className={TH}>
                Our card<From>our record, Cards page</From>
              </th>
              <th scope="col" className={TH}>
                BMs<From>sync</From>
              </th>
              <th scope="col" className={TH}>
                <span className="flex items-center gap-1.5">
                  <RoleMark role="RedTrack" className="size-4" />
                  RedTrack sees it
                </span>
                <From>{redtrack ? `as ${redtrack.name}` : 'no profile set'}</From>
              </th>
              <th scope="col" className={TH}>
                Setup
              </th>
            </tr>
          </thead>
          <tbody className="divide-y divide-neutral-100">
            {rows.map((account) => {
              const bms = [...new Set([...((account.record.fields['Linked BM'] as string[] | undefined) ?? []), ...((account.record.fields['Owner BM'] as string[] | undefined) ?? [])])]
                .flatMap((id) => data.byKey.get(itemKey('bm', id)) ?? [])
                .map((bm) => bm.name)
              const down = isDown(account)
              const ours = ourCard(account)
              return (
                <tr key={account.id} data-account={account.id} data-active={isActive(account)}>
                  <th scope="row" className={`${TD} text-left font-medium`}>
                    <span className={down ? 'text-red-600 line-through' : ''}>{account.name}</span>
                    {down && <span className="ml-2 text-xs font-medium text-red-600">{account.status}</span>}
                  </th>
                  <td className={TD}>
                    <OnOff on={isActive(account)} label={`${account.name}: active`} onChange={(on) => flip(account, on)} />
                  </td>
                  <td className={TD}>
                    <Spend account={account} />
                  </td>
                  <td className={`${TD} whitespace-nowrap ${card(account) ? '' : 'text-neutral-400'}`}>{card(account) || 'No card'}</td>
                  <td className={`${TD} whitespace-nowrap`}>
                    {ours ? (
                      <span className={lastFour(card(account)) === text(ours, 'Last 4') ? 'text-emerald-700' : 'font-medium text-red-700'} title={lastFour(card(account)) === text(ours, 'Last 4') ? 'Facebook shows the same card' : 'Facebook shows a different card'}>
                        {text(ours, 'Name')} · {text(ours, 'Last 4')}
                      </span>
                    ) : (
                      <span className="text-neutral-400">-</span>
                    )}
                  </td>
                  <td className={`${TD} max-w-64 truncate text-neutral-600`} title={bms.join(', ')}>
                    {bms.length ? bms.join(', ') : <span className="text-neutral-400">None</span>}
                  </td>
                  <td className={TD}>
                    <YesNo value={seen(account)} yes="RedTrack sees it" no="RedTrack cannot see it" />
                  </td>
                  <td className={`${TD} text-neutral-600`}>{setupOf.get(account.id)?.join(', ') ?? <span className="text-neutral-400">None</span>}</td>
                </tr>
              )
            })}
          </tbody>
        </table>
        {rows.length === 0 && <p className="px-4 py-10 text-center text-sm text-neutral-500">{show === 'active' ? 'No ad account is switched to active yet. Open All and switch on the ones we are running on.' : 'Nothing matches.'}</p>}
      </div>
    </>
  )
}
