import { Check, Copy, Search, X } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { useAuth } from '../auth'
import { Confirm, type Confirmation } from '../components/campaign-view/shared'
import { Count, From, TD, TH } from '../components/fb-setup/parts'
import { isDown } from '../components/fb-setup/model'
import { useInfrastructure, type Item } from '../components/infrastructure/model'
import { Combobox } from '../components/ui'
import { useRecords } from '../data'
import { api, ApiError, text, type ApiRecord } from '../lib/api'

// Bank cards for staff to put on ad accounts (Jay, 2026-12-25). The full details are shown on purpose: staff
// copy them into Facebook. Two records sit side by side: OUR record of where a card went (picked here, stored
// as `Our Card` on the ad account) and what Facebook itself says is on that account (`Card`, from the sync).
// Once a card is connected to an ad account its number, date and code are DELETED from the database and only
// the last four digits stay (Jay, same day): the details are needed once, to type them into Facebook.
// Reads and writes go through the ordinary data API; nothing here talks to the bank.

// the last four digits in what Facebook shows for an account's card ("VISA *1234")
export const lastFour = (shown: string) => shown.match(/(\d{4})\D*$/)?.[1] ?? ''
const grouped = (digits: string) => digits.replace(/\s+/g, '').replace(/(.{4})(?=.)/g, '$1 ')
// "Facebook 2" before "Facebook 10"
const byName = (a: ApiRecord, b: ApiRecord) => text(a, 'Name').localeCompare(text(b, 'Name'), undefined, { numeric: true })

// A value staff copy: click it and it is on the clipboard
function CopyValue({ value, shown, label, copied, onCopy }: { value: string; shown?: string; label: string; copied: boolean; onCopy: () => void }) {
  if (!value) return <span className="text-neutral-400">-</span>
  return (
    <button
      type="button"
      onClick={() => navigator.clipboard.writeText(value).then(onCopy)}
      aria-label={`Copy ${label}`}
      className="group inline-flex items-center gap-1.5 rounded-md px-1.5 py-1 font-mono text-[13px] whitespace-nowrap text-neutral-900 hover:bg-blue-50 focus-visible:outline-2 focus-visible:outline-blue-700"
    >
      {shown ?? value}
      {copied ? <Check className="size-3.5 text-emerald-600" /> : <Copy className="size-3.5 text-neutral-300 group-hover:text-blue-700" />}
    </button>
  )
}

export function Cards() {
  const { expire } = useAuth()
  // the daily limit is stored (`Daily Limit`) but not shown here
  const cards = useRecords('cards', { fields: 'Name,Card Number,Expiry,CVV,Postcode,Last 4,Status,Notes' })
  const { data, error, reload } = useInfrastructure()
  const [query, setQuery] = useState('')
  const [notice, setNotice] = useState('')
  const [copied, setCopied] = useState('')
  const [busy, setBusy] = useState('')
  const [confirmation, setConfirmation] = useState<Confirmation | null>(null)
  // cards whose details this screen has already asked the server to delete
  const wiped = useRef(new Set<string>())

  // our record: card id -> the ad accounts staff said it is on
  const onCard = useMemo(() => {
    const map = new Map<string, Item[]>()
    for (const account of data?.adAccounts ?? []) {
      const id = ((account.record.fields['Our Card'] as string[] | undefined) ?? [])[0]
      if (id) map.set(id, [...(map.get(id) ?? []), account])
    }
    return map
  }, [data])

  // The rule: a connected card holds no details. Normally they are deleted the moment it is connected; this
  // catches a card where that second step did not get through (a lost connection, say).
  useEffect(() => {
    for (const card of cards.records ?? []) {
      if (onCard.get(card.id)?.length && (text(card, 'Card Number') || text(card, 'CVV')) && !wiped.current.has(card.id)) void wipe(card.id)
    }
  })

  const failure = cards.error ?? error
  if (failure) {
    return (
      <div role="alert" className="rounded-lg border border-dashed border-red-300 px-4 py-10 text-center text-sm text-red-700">
        {failure}
      </div>
    )
  }
  if (!cards.records || !data) return <p className="px-4 py-10 text-center text-sm text-neutral-500">Loading…</p>

  const all = [...cards.records].sort(byName)
  const words = query.trim().toLowerCase()
  const rows = all.filter((card) => {
    if (!words) return true
    const accounts = (onCard.get(card.id) ?? []).map((account) => account.name).join(' ')
    return `${text(card, 'Name')} ${text(card, 'Last 4')} ${text(card, 'Notes')} ${accounts}`.toLowerCase().includes(words)
  })
  const free = all.filter((card) => !onCard.get(card.id)?.length && text(card, 'Card Number')).length
  // an account we say carries this card, while Facebook shows another card (or none) on it
  const differs = (card: ApiRecord, account: Item) => lastFour(text(account.record, 'Card')) !== text(card, 'Last 4')
  const wrong = all.reduce((n, card) => n + (onCard.get(card.id) ?? []).filter((account) => differs(card, account)).length, 0)
  const options = data.adAccounts
    .filter((account) => !account.hidden && !isDown(account))
    .sort((a, b) => a.name.localeCompare(b.name))
    // the Facebook id tells two accounts with one name apart; the card Facebook shows helps to find the right one
    .map((account) => ({ value: account.id, label: account.name, detail: [account.fbId, text(account.record, 'Card')].filter(Boolean).join(' · ') }))

  function mark(key: string) {
    setCopied(key)
    window.setTimeout(() => setCopied((now) => (now === key ? '' : now)), 1500)
  }

  // Deletes a card's number, date and code from the database; the name and last four digits stay
  async function wipe(cardId: string) {
    wiped.current.add(cardId)
    try {
      await api(`/data/cards/${cardId}`, { method: 'PATCH', body: { fields: { 'Card Number': null, Expiry: null, CVV: null, Status: 'Connected' } } })
      cards.reload()
    } catch (err) {
      wiped.current.delete(cardId)
      if (err instanceof ApiError && err.status === 401) expire()
      else setNotice(`The card is connected, but its details could not be deleted yet: ${(err as Error).message}`)
    }
  }

  // Our record lives on the ad account: one card per account, a card may sit on several accounts.
  // `from` is the card this screen shows on the account (undefined = none). The account is read again first:
  // if someone else has changed it since this screen loaded, nothing is written and the screen refreshes, so
  // an old screen can never undo a newer choice.
  async function connect(account: Item | undefined, cardId: string | null, from: string | undefined) {
    if (!account) return
    setBusy(account.id)
    setNotice('')
    try {
      const fresh = await api<ApiRecord>(`/data/ad_accounts/${account.id}?fields=Our Card`)
      const now = ((fresh.fields['Our Card'] as string[] | undefined) ?? [])[0]
      if (now !== from) {
        const other = cards.records?.find((card) => card.id === now)
        setNotice(`${account.name} was changed by someone else just now${other ? ` (it is on ${text(other, 'Name')})` : ''}. The list has been refreshed; nothing was changed.`)
        reload()
        return
      }
      await api(`/data/ad_accounts/${account.id}`, { method: 'PATCH', body: { fields: { 'Our Card': cardId ? [cardId] : [] } } })
      // connected: the details have done their job
      if (cardId) await wipe(cardId)
      reload()
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) expire()
      else setNotice((err as Error).message)
    } finally {
      setBusy('')
    }
  }

  return (
    <>
      <h1 className="text-2xl font-semibold tracking-tight">Cards</h1>
      <p className="mt-1 text-sm text-neutral-600">Click a number to copy it. When the card is saved on an ad account in Facebook, pick that ad account here: the card's details are then deleted and only its last 4 digits stay.</p>
      <div className="mt-4 flex flex-wrap items-center gap-2">
        <Count n={all.length}>cards</Count>
        <Count n={free} tone={free ? 'good' : 'neutral'}>
          free to use
        </Count>
        {wrong > 0 && (
          <Count n={wrong} tone="bad">
            where Facebook shows a different card
          </Count>
        )}
        <span className="flex-1" />
        <div className="relative w-56">
          <Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-neutral-400" />
          <input
            type="search"
            aria-label="Search cards"
            placeholder="Search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            className="h-8 w-full rounded-md border border-neutral-300 pr-2 pl-8 text-sm outline-none focus:border-blue-700"
          />
        </div>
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
              <th scope="col" className={`${TH} sticky left-0 bg-white`}>
                Card
              </th>
              <th scope="col" className={TH}>
                Card number
              </th>
              <th scope="col" className={TH}>
                Month / year
              </th>
              <th scope="col" className={TH}>
                CVV
              </th>
              <th scope="col" className={TH}>
                Postcode
              </th>
              <th scope="col" className={TH}>
                Connected to<From>our record: pick the ad account</From>
              </th>
              <th scope="col" className={TH}>
                Facebook shows<From>card on that account, from the sync</From>
              </th>
            </tr>
          </thead>
          <tbody className="divide-y divide-neutral-100">
            {rows.map((card) => {
              const accounts = onCard.get(card.id) ?? []
              const number = text(card, 'Card Number')
              const connected = accounts.length > 0
              // still being made at the bank
              const making = !number && text(card, 'Status') === 'Getting details'
              // the full details are on show only while the card waits to be used
              const open = !!number && !connected
              return (
                <tr key={card.id} data-card={card.id}>
                  <th scope="row" className={`${TD} sticky left-0 bg-white text-left font-medium whitespace-nowrap`}>
                    {text(card, 'Name')}
                  </th>
                  <td className={TD}>
                    {open ? (
                      <CopyValue value={number} shown={grouped(number)} label={`${text(card, 'Name')} card number`} copied={copied === `${card.id}n`} onCopy={() => mark(`${card.id}n`)} />
                    ) : making ? (
                      <span className="text-neutral-400">Not ready yet</span>
                    ) : (
                      <span className="px-1.5 font-mono text-[13px] whitespace-nowrap text-neutral-600" title={connected ? 'Connected: the full details have been deleted' : 'The full details have been deleted'}>
                        •••• {text(card, 'Last 4')}
                      </span>
                    )}
                  </td>
                  <td className={TD}>
                    <CopyValue value={open ? text(card, 'Expiry') : ''} label="month and year" copied={copied === `${card.id}e`} onCopy={() => mark(`${card.id}e`)} />
                  </td>
                  <td className={TD}>
                    <CopyValue value={open ? text(card, 'CVV') : ''} label="CVV" copied={copied === `${card.id}c`} onCopy={() => mark(`${card.id}c`)} />
                  </td>
                  <td className={TD}>
                    <CopyValue value={open ? text(card, 'Postcode') : ''} label="postcode" copied={copied === `${card.id}p`} onCopy={() => mark(`${card.id}p`)} />
                  </td>
                  <td className={TD}>
                    <div className="flex flex-wrap items-center gap-1.5">
                      {accounts.map((account) => (
                        <span key={account.id} className="inline-flex items-center gap-1 rounded-full border-[1.5px] border-blue-300 py-0.5 pr-1 pl-2.5 text-xs font-medium whitespace-nowrap text-blue-800">
                          {account.name}
                          <button type="button" aria-label={`Take ${text(card, 'Name')} off ${account.name}`} disabled={busy === account.id} onClick={() => connect(account, null, card.id)} className="rounded-full p-0.5 text-blue-400 hover:bg-blue-50 hover:text-blue-800 disabled:opacity-50">
                            <X className="size-3" />
                          </button>
                        </span>
                      ))}
                      <Combobox
                        id={`card-${card.id}`}
                        value=""
                        options={options.filter((option) => !accounts.some((account) => account.id === option.value))}
                        placeholder="Pick ad account"
                        noun="ad accounts"
                        disabled={making}
                        onValueChange={(accountId) => {
                          const account = data.adAccounts.find((item) => item.id === accountId)
                          if (!account) return
                          const go = () => connect(account, card.id, ((account.record.fields['Our Card'] as string[] | undefined) ?? [])[0])
                          // nothing left to delete: connect straight away
                          if (!number) return go()
                          setConfirmation({
                            title: `${text(card, 'Name')} is on ${account.name}?`,
                            body: (
                              <>
                                Only say yes once the card is saved on that ad account in Facebook. Its number, date and code are then <b>deleted here for good</b>; only the last 4 digits ({text(card, 'Last 4')}) stay.
                              </>
                            ),
                            action: 'Yes, connect and delete details',
                            run: go,
                          })
                        }}
                        trigger={{
                          className: 'inline-flex items-center rounded-full border-[1.5px] border-dashed border-neutral-300 px-2.5 py-0.5 text-xs font-medium whitespace-nowrap text-neutral-600 hover:border-blue-700 hover:text-blue-700 disabled:opacity-50',
                          content: accounts.length ? '+ Add' : '+ Pick ad account',
                          label: `Pick the ad account ${text(card, 'Name')} is on`,
                        }}
                      />
                    </div>
                  </td>
                  <td className={TD}>
                    {accounts.length === 0 && <span className="text-neutral-400">-</span>}
                    {accounts.map((account) => {
                      const shown = text(account.record, 'Card')
                      return differs(card, account) ? (
                        <span key={account.id} className="block text-xs font-medium whitespace-nowrap text-red-700">
                          {shown ? `${shown} (not this card)` : 'No card yet'}
                        </span>
                      ) : (
                        <span key={account.id} className="flex items-center gap-1 text-xs font-medium whitespace-nowrap text-emerald-700">
                          <Check className="size-3.5" />
                          {shown}
                        </span>
                      )
                    })}
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
        {rows.length === 0 && <p className="px-4 py-10 text-center text-sm text-neutral-500">{all.length ? 'Nothing matches.' : 'No cards yet.'}</p>}
      </div>
      <Confirm confirmation={confirmation} onClose={() => setConfirmation(null)} />
    </>
  )
}
