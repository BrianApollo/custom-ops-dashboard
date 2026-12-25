import { Activity, Building2, CreditCard, Flag, User, type LucideIcon } from 'lucide-react'
import { useMemo } from 'react'
import { useRecords } from '../../data'
import { api, text, type ApiRecord } from '../../lib/api'
import { searchWords } from '../../lib/search'

export type Kind = 'profile' | 'bm' | 'adAccount' | 'page' | 'pixel'
export type Tone = 'green' | 'amber' | 'red' | 'blue' | 'neutral'

interface KindMeta {
  table: string
  label: string
  plural: string
  nameField: string
  // the field holding Facebook's own id
  idField: string
  syncedField: string
  icon: LucideIcon
  // Only what the page shows is asked for. Passwords, 2FA secrets and proxies
  // are left out on purpose, so they never reach this page at all.
  fields: string
}

export const KINDS: Record<Kind, KindMeta> = {
  profile: {
    table: 'profiles',
    label: 'Profile',
    plural: 'Profiles',
    nameField: 'Profile Name',
    idField: 'Profile ID',
    syncedField: 'Last Sync',
    icon: User,
    fields:
      'Profile ID,Profile Name,Profile Status,Permanent Token End Date,Token Valid,Last Sync,Hidden,Profile Email,Profile Link,Profile Review Date,Linked BM,Linked Pages,Linked Ad Accs,BM Roles,hasToken',
  },
  bm: {
    table: 'business_managers',
    label: 'Business Manager',
    plural: 'Business Managers',
    nameField: 'BM Name',
    idField: 'BM ID',
    syncedField: 'Last Synced',
    icon: Building2,
    fields:
      'BM ID,BM Name,BM Status,Verification Status,Manual Status,Last Synced,System User ID,System User Created,Hidden,Linked Profile,Linked Ad Accs,Owned Pixels,Ad Accounts,hasToken',
  },
  adAccount: {
    table: 'ad_accounts',
    label: 'Ad Account',
    plural: 'Ad Accounts',
    nameField: 'Ad Acc Name',
    idField: 'Ad Acc ID',
    syncedField: 'Last Synced',
    icon: CreditCard,
    // `In Use` = we are running on it now (set by hand); `Card` = the card Facebook shows on the account (from the sync);
    // `Our Card` = our own record of the card staff put on it (chosen on the Cards page);
    // `FB Campaigns` = the campaigns on it and `Campaigns Checked` = when they were last read (both from the sync)
    fields: 'Ad Acc ID,Ad Acc Name,Ad Acc Status,Disable Reason,Currency,Account Type,Timezone,Amount Spent,Last Synced,Hidden,Owner BM,Linked BM,Linked Profiles,Linked Pixels,In Use,Card,Our Card,FB Campaigns,Campaigns Checked',
  },
  page: {
    table: 'pages',
    label: 'Page',
    plural: 'Pages',
    nameField: 'Page Name',
    idField: 'Page ID',
    syncedField: 'Last Synced',
    icon: Flag,
    fields: 'Page ID,Page Name,Published,Page Link,Verification Status,Fan Count,Last Synced,Hidden,Linked Profiles,In Use',
  },
  pixel: {
    table: 'pixels',
    label: 'Pixel',
    plural: 'Pixels',
    nameField: 'Pixel Name',
    idField: 'Pixel ID',
    syncedField: 'Last Synced',
    icon: Activity,
    fields: 'Pixel ID,Pixel Name,Available,Last Fired Time,Creation Time,Last Synced,Hidden,Owner BM,Linked Ad Accounts',
  },
}

// Which fields link one kind to another. An ad account is linked to the
// business managers a synced profile reaches it through, and a pixel to the ad
// accounts that list it; the owner of either is shown on its row instead.
// An ad account is also linked to every profile whose own login Facebook lists it for
// (`me/adaccounts`), which is the only link a personal ad account of a profile in no business has.
const LINKS: Record<Kind, Partial<Record<Kind, string[]>>> = {
  profile: { bm: ['Linked BM'], page: ['Linked Pages'], adAccount: ['Linked Ad Accs'] },
  bm: { profile: ['Linked Profile'], adAccount: ['Linked Ad Accs'] },
  adAccount: { bm: ['Linked BM'], profile: ['Linked Profiles'], pixel: ['Linked Pixels'] },
  page: { profile: ['Linked Profiles'] },
  pixel: { adAccount: ['Linked Ad Accounts'] },
}

export interface Item {
  kind: Kind
  id: string
  key: string
  record: ApiRecord
  name: string
  fbId: string
  status: string
  hidden: boolean
  // what the search box is matched against
  haystack: string
}

export interface Data {
  profiles: Item[]
  bms: Item[]
  adAccounts: Item[]
  pages: Item[]
  pixels: Item[]
  byKey: Map<string, Item>
  // the Master Profile row, and the profile it points at
  masterRecordId?: string
  masterProfileId?: string
  // the profile each outside tool logs in to Facebook as
  tools: Partial<Record<Tool, { recordId: string; profileId?: string }>>
}

// Outside tools that act on Facebook as one of our profiles (Jay, 2026-12-24). Neither tool names the profile
// through its API, so it is set by hand. Kept as extra rows of `master_profile` (Name = the tool), which is
// already "a named pointer at a profile": no new table. The server skips these names when it looks for the
// Master Profile (`facebook/credentials.ts`).
export const TOOLS = ['RedTrack', 'Re:amaze'] as const
export type Tool = (typeof TOOLS)[number]
export const isTool = (name: string): name is Tool => (TOOLS as readonly string[]).includes(name)

// what a profile is used for: 'Master' and/or the tools logged in as it
export type Role = 'Master' | Tool
export function rolesOf(data: Data, item: Item): Role[] {
  if (item.kind !== 'profile') return []
  return [...(data.masterProfileId === item.id ? (['Master'] as Role[]) : []), ...TOOLS.filter((tool) => data.tools[tool]?.profileId === item.id)]
}

// point a tool at a profile, or at none
export async function saveTool(data: Data, tool: Tool, profileId: string | undefined) {
  const row = data.tools[tool]
  if (!profileId) {
    if (row) await api(`/data/master_profile/${row.recordId}`, { method: 'DELETE' })
  } else if (row) await api(`/data/master_profile/${row.recordId}`, { method: 'PATCH', body: { fields: { 'Profile Record': [profileId] } } })
  else await api('/data/master_profile', { method: 'POST', body: { fields: { Name: tool, 'Profile Record': [profileId] } } })
}

export const itemKey = (kind: Kind, id: string) => `${kind}:${id}`

// PENDING_RISK_REVIEW -> Pending risk review
const pretty = (status: string) =>
  /_/.test(status) || (status.length > 3 && status === status.toUpperCase())
    ? status.charAt(0).toUpperCase() + status.slice(1).toLowerCase().replace(/_/g, ' ')
    : status

function statusOf(kind: Kind, record: ApiRecord) {
  if (kind === 'profile') return text(record, 'Profile Status')
  // Facebook does not say whether a business is restricted: the pill is what staff set by hand
  if (kind === 'bm') return text(record, 'Manual Status')
  if (kind === 'adAccount') return pretty(text(record, 'Ad Acc Status'))
  if (kind === 'page') return text(record, 'Published')
  const available = text(record, 'Available')
  return available === 'Yes' ? 'Available' : available ? 'Unavailable' : ''
}

// Statuses are free text. Bad ones are tested first: `inactive` contains `active`.
export function statusTone(status: string): Tone {
  const lower = status.toLowerCase()
  if (/inactive|disabled|closed|banned|restricted|unpublished|unavailable|dead/.test(lower)) return 'red'
  if (/pending|unsettled|grace|check/.test(lower)) return 'amber'
  if (lower.includes('active') || ['published', 'available', 'verified', 'alive'].includes(lower)) return 'green'
  return 'neutral'
}

function toItems(kind: Kind, records: ApiRecord[]): Item[] {
  const meta = KINDS[kind]
  return records
    .map((record) => {
      const name = text(record, meta.nameField) || 'Unnamed'
      const fbId = text(record, meta.idField)
      const status = statusOf(kind, record)
      return {
        kind,
        id: record.id,
        key: itemKey(kind, record.id),
        record,
        name,
        fbId,
        status,
        hidden: record.fields.Hidden === true,
        haystack: `${name} ${fbId} ${status}`.toLowerCase(),
      }
    })
    .sort((a, b) => a.name.localeCompare(b.name))
}

// Everything the page shows, loaded whole: the lists are a few hundred rows at most
export function useInfrastructure() {
  const profiles = useRecords(KINDS.profile.table, { fields: KINDS.profile.fields })
  const bms = useRecords(KINDS.bm.table, { fields: KINDS.bm.fields })
  const adAccounts = useRecords(KINDS.adAccount.table, { fields: KINDS.adAccount.fields })
  const pages = useRecords(KINDS.page.table, { fields: KINDS.page.fields })
  const pixels = useRecords(KINDS.pixel.table, { fields: KINDS.pixel.fields })
  // the server uses the oldest row, which is the first one in the default order
  const master = useRecords('master_profile', { fields: 'Name,Profile Record' })
  const sources = [profiles, bms, adAccounts, pages, pixels, master]

  const data = useMemo<Data | undefined>(() => {
    if (!profiles.records || !bms.records || !adAccounts.records || !pages.records || !pixels.records || !master.records) return undefined
    const lists = {
      profiles: toItems('profile', profiles.records),
      bms: toItems('bm', bms.records),
      adAccounts: toItems('adAccount', adAccounts.records),
      pages: toItems('page', pages.records),
      pixels: toItems('pixel', pixels.records),
    }
    // the rows named after a tool are not the Master Profile
    const masterRecord = master.records.find((record) => !isTool(text(record, 'Name')))
    const tools: Data['tools'] = {}
    for (const record of master.records) {
      const name = text(record, 'Name')
      if (isTool(name) && !tools[name]) tools[name] = { recordId: record.id, profileId: (record.fields['Profile Record'] as string[] | undefined)?.[0] }
    }
    return {
      ...lists,
      tools,
      byKey: new Map(Object.values(lists).flatMap((items) => items.map((item) => [item.key, item] as const))),
      masterRecordId: masterRecord?.id,
      masterProfileId: (masterRecord?.fields['Profile Record'] as string[] | undefined)?.[0],
    }
  }, [profiles.records, bms.records, adAccounts.records, pages.records, pixels.records, master.records])

  return {
    data,
    error: sources.find((source) => source.error)?.error,
    loading: sources.some((source) => source.loading),
    reload: () => sources.forEach((source) => source.reload()),
  }
}

// the records of `kind` linked to `item`, by name
export function linked(data: Data, item: Item, kind: Kind): Item[] {
  const ids = new Set<string>()
  for (const field of LINKS[item.kind][kind] ?? []) {
    for (const id of (item.record.fields[field] as string[] | undefined) ?? []) ids.add(id)
  }
  return [...ids].flatMap((id) => data.byKey.get(itemKey(kind, id)) ?? []).sort((a, b) => a.name.localeCompare(b.name))
}

// How far down the chain each kind sits: page → profile → business manager → ad account → pixel
export const LAYER: Record<Kind, number> = { page: 0, profile: 1, bm: 2, adAccount: 3, pixel: 4 }

// Everything a record reaches through that chain, in both directions but never
// doubling back: a profile reaches its pages, its business managers, every ad
// account those hold and those accounts' pixels; a pixel reaches the ad accounts
// using it, the business managers holding them, their profiles and pages. Includes the record.
export function relatedKeys(data: Data, key: string): Set<string> {
  const start = data.byKey.get(key)
  const keys = new Set([key])
  if (!start) return keys
  for (const direction of [1, -1]) {
    let frontier = [start]
    while (frontier.length) {
      const next: Item[] = []
      for (const item of frontier) {
        for (const kind of Object.keys(LINKS[item.kind]) as Kind[]) {
          if (Math.sign(LAYER[kind] - LAYER[item.kind]) !== direction) continue
          for (const other of linked(data, item, kind)) {
            if (keys.has(other.key)) continue
            keys.add(other.key)
            next.push(other)
          }
        }
      }
      frontier = next
    }
  }
  return keys
}

// the business manager that owns an ad account or pixel; none for a personal account or one not synced yet
export function ownerOf(data: Data, item: Item): Item | undefined {
  if (item.kind !== 'adAccount' && item.kind !== 'pixel') return undefined
  const value = item.record.fields['Owner BM'] as string[] | string | undefined
  const id = Array.isArray(value) ? value[0] : value
  return id ? data.byKey.get(itemKey('bm', id)) : undefined
}

// The ad accounts a profile uses without going through one of its own business managers: its personal
// account, or one shared with the person. Such an account may still sit in other businesses, which show it too.
// These are the only ones drawn straight from the profile; the rest are reached through the business.
export function directAccounts(data: Data, profile: Item): Item[] {
  const throughBm = new Set(linked(data, profile, 'bm').flatMap((bm) => linked(data, bm, 'adAccount').map((account) => account.key)))
  return linked(data, profile, 'adAccount').filter((account) => !throughBm.has(account.key))
}

// the kinds an item of each kind links to, in the order the details panel lists them
export const RELATED: Record<Kind, Kind[]> = {
  profile: ['bm', 'adAccount', 'page'],
  bm: ['profile', 'adAccount'],
  adAccount: ['bm', 'profile', 'pixel'],
  page: ['profile'],
  pixel: ['adAccount'],
}

export interface BmNode {
  item: Item
  adAccounts: Item[]
  // the pixels of those ad accounts
  pixels: Item[]
}

export interface ProfileNode {
  item: Item
  bms: BmNode[]
  // the ad accounts it uses without one of its business managers (see directAccounts), and their pixels
  adAccounts: Item[]
  pixels: Item[]
  pages: Item[]
}

export interface Tree {
  profiles: ProfileNode[]
  // records no profile or business manager leads to
  unlinked: { bms: BmNode[]; adAccounts: Item[]; pixels: Item[]; pages: Item[] }
  empty: boolean
}

// Profiles, their business managers and pages, each business manager's ad
// accounts and the pixels those use, and the ad accounts a profile uses directly. A search keeps a record that matches along with
// everything under it, and the path down to any match further in. Whatever
// sits under a hidden record is hidden with it.
export function buildTree(data: Data, search: string, showAll: boolean, focus?: Set<string>): Tree {
  // while one record is focused, only it and what it is connected to are shown, whatever was typed in the search
  const words = focus ? [] : searchWords(search)
  const shown = (item: Item) => (showAll || needsCheck(item) || (!item.hidden && isLive(item))) && (!focus || focus.has(item.key))
  const hit = (item: Item) => words.every((word) => item.haystack.includes(word))
  // `all`: something above matched, so the whole list stays
  const leaves = (items: Item[], all: boolean) => items.filter((item) => shown(item) && (all || hit(item)))

  // the pixels of a list of ad accounts, each once, by name
  const pixelsOf = (accounts: Item[]) =>
    [...new globalThis.Map(accounts.flatMap((account) => linked(data, account, 'pixel')).map((pixel) => [pixel.key, pixel])).values()].sort((a, b) =>
      a.name.localeCompare(b.name),
    )

  const bmNodes = (bms: Item[], all: boolean) =>
    bms.filter(shown).flatMap((bm) => {
      const own = all || hit(bm)
      const accounts = linked(data, bm, 'adAccount').filter(shown)
      const node: BmNode = {
        item: bm,
        adAccounts: leaves(accounts, own),
        pixels: leaves(pixelsOf(accounts), own),
      }
      return own || node.adAccounts.length || node.pixels.length ? [node] : []
    })

  // the ad accounts that sit under a profile on screen. One whose only profile is not shown (banned, hidden)
  // is not lost with it: it stays in the unlinked list below, where it was before profiles had this link.
  const underProfile = new Set<string>()
  const profiles = data.profiles.filter(shown).flatMap((profile) => {
    const own = hit(profile)
    const direct = directAccounts(data, profile).filter(shown)
    for (const account of direct) underProfile.add(account.key)
    const node: ProfileNode = {
      item: profile,
      bms: bmNodes(linked(data, profile, 'bm'), own),
      adAccounts: leaves(direct, own),
      pixels: leaves(pixelsOf(direct), own),
      pages: leaves(linked(data, profile, 'page'), own),
    }
    return own || node.bms.length || node.adAccounts.length || node.pixels.length || node.pages.length ? [node] : []
  })

  const alone = (items: Item[], parent: Kind) => items.filter((item) => linked(data, item, parent).length === 0)
  const owns = (bm: Item) =>
    ['Ad Accounts', 'Owned Pixels'].some((field) => ((bm.record.fields[field] as string[] | undefined) ?? []).length > 0)
  const unlinked = {
    // a business manager kept only to name an ad account's or pixel's owner is not listed on its own
    bms: bmNodes(
      alone(data.bms, 'profile').filter((bm) => linked(data, bm, 'adAccount').length > 0 || !owns(bm)),
      false,
    ),
    adAccounts: leaves(alone(data.adAccounts, 'bm').filter((account) => !underProfile.has(account.key)), false),
    pixels: leaves(alone(data.pixels, 'adAccount'), false),
    pages: leaves(alone(data.pages, 'profile'), false),
  }
  const empty = profiles.length + unlinked.bms.length + unlinked.adAccounts.length + unlinked.pixels.length + unlinked.pages.length === 0
  return { profiles, unlinked, empty }
}

const DAY_MS = 86_400_000

// whole days from today (UTC, as the server writes the date) to a YYYY-MM-DD date
export function daysUntil(date: string) {
  const end = Date.parse(`${date.slice(0, 10)}T00:00:00Z`)
  const today = Date.parse(`${new Date().toISOString().slice(0, 10)}T00:00:00Z`)
  return Number.isNaN(end) ? undefined : Math.round((end - today) / DAY_MS)
}

// What is known about a profile's stored token. The token itself never reaches the browser.
export function tokenState(record: ApiRecord): { label: string; tone: Tone; detail: string } {
  if (!record.fields.hasToken) return { label: 'No token', tone: 'neutral', detail: 'No Facebook token is stored.' }
  const end = text(record, 'Permanent Token End Date').slice(0, 10)
  const days = end ? daysUntil(end) : undefined
  if (days !== undefined && days < 0) {
    return { label: `Token expired ${-days}d ago`, tone: 'red', detail: `A token is stored, but it expired on ${end}.` }
  }
  const expiry = days === undefined ? 'Its expiry date is not known.' : `It expires on ${end} (${days} ${days === 1 ? 'day' : 'days'} left).`
  if (record.fields['Token Valid'] !== true) {
    return {
      label: 'Token not confirmed',
      tone: 'amber',
      detail: `A token is stored, but Facebook has not confirmed it, or rejected it at the last check. ${expiry}`,
    }
  }
  if (days === undefined) return { label: 'Token stored', tone: 'green', detail: `A token is stored. ${expiry}` }
  return { label: `Token: ${days}d left`, tone: days <= 7 ? 'red' : days <= 14 ? 'amber' : 'green', detail: `A token is stored. ${expiry}` }
}

// What customer service cares about: a profile Facebook has not banned and an ad account that can spend.
// A profile on Check stays live: staff must see it. Pages, pixels and business managers are always live here.
// A profile whose token stopped answering: staff must see it, even when the record is hidden or dead
export const needsCheck = (item: Item) => item.kind === 'profile' && item.status.toLowerCase() === 'check'
// Banned or Inactive: never synced, never shown unless Show all is on
export const isDeadProfile = (item: Item) => item.kind === 'profile' && /^(banned|inactive|dead)$/i.test(item.status)

export function isLive(item: Item) {
  if (item.kind === 'profile') return !/^(banned|inactive|dead)$/i.test(item.status)
  if (item.kind === 'adAccount') return item.status.toLowerCase() === 'active'
  return true
}

// Verified / Not verified, as a short mark in a card's corner
export function verificationMark(item: Item): { label: string; title: string } | undefined {
  if (item.kind !== 'bm') return undefined
  const status = text(item.record, 'Verification Status')
  if (!status) return undefined
  return status === 'verified' ? { label: 'V', title: 'Verified' } : { label: 'NV', title: 'Not verified' }
}

export const STATUS_CHOICES: Partial<Record<Kind, { field: string; values: string[] }>> = {
  profile: { field: 'Profile Status', values: ['Active', 'Check', 'Banned'] },
  bm: { field: 'Manual Status', values: ['Alive', 'Dead'] },
}

// The state a record is in when nothing is wrong with it. It is not worth a pill on a card or a row: on a page of
// 35 working profiles, 35 green "Active" pills say nothing, and the one that says "Check" is lost among them
// (Jay, 2026-12-26: show what needs to be shown).
const NORMAL: Record<Kind, string[]> = { profile: ['active'], bm: ['alive', ''], adAccount: ['active'], page: ['published'], pixel: ['available'] }
export const isNormal = (item: Item) => NORMAL[item.kind].includes(item.status.toLowerCase())

// What a profile's stored token calls for, so the one button that is needed is the one that is shown:
// nothing (it works and has weeks left), add one (none stored), add it again (Facebook has refused it or it has run
// out), renew it (it works but ends within two weeks), or try again (the profile is on Check with a token that is
// still marked good: a sync can fail for other reasons, so that is not said to be a refused token).
export type TokenNeed = 'none' | 'add' | 'reconnect' | 'renew' | 'retry'
export function tokenNeed(item: Item): TokenNeed {
  if (item.kind !== 'profile' || isDeadProfile(item)) return 'none'
  if (!item.record.fields.hasToken) return 'add'
  const end = text(item.record, 'Permanent Token End Date').slice(0, 10)
  const days = end ? daysUntil(end) : undefined
  if (item.record.fields['Token Valid'] !== true || (days !== undefined && days < 0)) return 'reconnect'
  if (needsCheck(item)) return 'retry'
  return days !== undefined && days <= 14 ? 'renew' : 'none'
}

// `quiet`: for cards and rows, where only what is out of the ordinary gets a pill. The details sidebar of the
// record itself shows them all.
export function badgesFor(data: Data, item: Item, quiet = false) {
  const badges: { label: string; tone: Tone }[] = []
  for (const role of rolesOf(data, item)) badges.push({ label: role, tone: 'blue' })
  if (item.status && !(quiet && isNormal(item))) badges.push({ label: item.status, tone: statusTone(item.status) })
  const mark = verificationMark(item)
  if (mark && !(quiet && mark.label !== 'V')) badges.push({ label: mark.title, tone: 'neutral' })
  if (item.kind === 'profile') {
    const token = tokenState(item.record)
    if (!quiet) badges.push({ label: token.label, tone: token.tone })
    else if (!isDeadProfile(item) && ['add', 'reconnect', 'renew'].includes(tokenNeed(item))) badges.push({ label: token.label, tone: token.tone === 'neutral' ? 'amber' : token.tone })
  }
  if (item.kind === 'bm') {
    if (!item.record.fields.hasToken) badges.push({ label: 'No system user token', tone: 'amber' })
    else if (!quiet) badges.push({ label: 'System user token', tone: 'green' })
  }
  if (item.hidden) badges.push({ label: 'Hidden', tone: 'neutral' })
  return badges
}

// What on this page is waiting for someone, as short counts for the strip at the top: each with the records it is
// about, so a press shows just those and what they are connected to.
export interface Attention {
  key: string
  label: string
  tone: Tone
  items: Item[]
}
export function attentionOf(data: Data): Attention[] {
  // a profile on Check counts even when it is hidden: staff must see it (the same rule as the map)
  const inUse = (item: Item) => (needsCheck(item) || !item.hidden) && !isDeadProfile(item)
  const profiles = data.profiles.filter(inUse)
  const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`
  const list: Attention[] = []
  const add = (key: string, tone: Tone, items: Item[], one: string, many: string) => items.length && list.push({ key, tone, items, label: count(items.length, one, many) })
  add('check', 'red', profiles.filter(needsCheck), 'profile needs checking', 'profiles need checking')
  add('no-token', 'amber', profiles.filter((item) => !needsCheck(item) && tokenNeed(item) === 'add'), 'profile has no token', 'profiles have no token')
  add('refused', 'red', profiles.filter((item) => !needsCheck(item) && tokenNeed(item) === 'reconnect'), 'profile token is refused', 'profile tokens are refused')
  add('ending', 'amber', profiles.filter((item) => tokenNeed(item) === 'renew'), 'token ends within 14 days', 'tokens end within 14 days')
  // a business that one of the profiles in use belongs to, has no system user token, and staff have not marked dead
  const active = new Set(profiles.flatMap((profile) => linked(data, profile, 'bm').map((bm) => bm.key)))
  add('bm-token', 'amber', data.bms.filter((bm) => !bm.hidden && active.has(bm.key) && !bm.record.fields.hasToken && bm.status.toLowerCase() !== 'dead'), 'Business Manager has no token', 'Business Managers have no token')
  return list
}

// a stored time for reading; a bare date is shown as it is
export function when(value: string) {
  if (!value || /^\d{4}-\d{2}-\d{2}$/.test(value)) return value
  const time = Date.parse(value)
  return Number.isNaN(time) ? value : new Date(time).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })
}
