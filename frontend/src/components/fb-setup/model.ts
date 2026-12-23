// Primary Setup: all of this is plain arithmetic over what Infrastructure already loads
// (useInfrastructure). Nothing here talks to Facebook or to the server.
import { text } from '../../lib/api'
import { isDeadProfile, type Data, type Item, type Tone } from '../infrastructure/model'

// record ids, as stored in fb_setups.slots
export interface Slots {
  profiles: string[]
  backupProfiles: string[]
  bms: string[]
  backupBms: string[]
  adAccounts: string[]
  backupAdAccounts: string[]
  // what every profile must reach, and what every ad account must have
  pages: string[]
  pixels: string[]
}

export type SlotKey = keyof Slots

export const EMPTY: Slots = { profiles: [], backupProfiles: [], bms: [], backupBms: [], adAccounts: [], backupAdAccounts: [], pages: [], pixels: [] }

// how many open places a row shows; ad accounts and backups have no limit
export const PROFILE_SLOTS = 5
export const BM_SLOTS = 3

export function parseSlots(raw: unknown): Slots {
  let value: Partial<Record<SlotKey, unknown>> = {}
  try {
    value = typeof raw === 'string' && raw ? JSON.parse(raw) : {}
  } catch {
    // a broken value reads as an empty setup; the next save writes a good one
  }
  const list = (key: SlotKey) => (Array.isArray(value?.[key]) ? (value[key] as unknown[]).filter((id): id is string => typeof id === 'string') : [])
  return Object.fromEntries((Object.keys(EMPTY) as SlotKey[]).map((key) => [key, list(key)])) as unknown as Slots
}

// a link field is a list of record ids; an owner is a single one
function ids(item: Item, field: string): string[] {
  const value = item.record.fields[field]
  return Array.isArray(value) ? (value as string[]) : typeof value === 'string' && value ? [value] : []
}

export const inBm = (profile: Item, bm: Item) => ids(profile, 'Linked BM').includes(bm.id)
export const bmHasAccount = (bm: Item, account: Item) => ids(account, 'Linked BM').includes(bm.id) || ids(account, 'Owner BM').includes(bm.id)
export const accountHasPixel = (account: Item, pixel: Item) => ids(account, 'Linked Pixels').includes(pixel.id)
export const profileHasPage = (profile: Item, page: Item) => ids(profile, 'Linked Pages').includes(page.id)

// The role Facebook reported at the profile's last sync. 'unknown' until the profile has been synced
// since roles started being stored.
export function roleIn(profile: Item, bm: Item): 'admin' | 'employee' | 'unknown' {
  try {
    const roles = JSON.parse(text(profile.record, 'BM Roles') || '{}') as Record<string, string[]>
    const mine = roles[bm.id]
    if (!Array.isArray(mine)) return 'unknown'
    return mine.some((role) => String(role).toUpperCase() === 'ADMIN') ? 'admin' : 'employee'
  } catch {
    return 'unknown'
  }
}

export interface Resolved {
  profiles: Item[]
  backupProfiles: Item[]
  bms: Item[]
  backupBms: Item[]
  adAccounts: Item[]
  backupAdAccounts: Item[]
  pages: Item[]
  pixels: Item[]
  allProfiles: Item[]
  allBms: Item[]
  allAccounts: Item[]
}

// ids that no longer exist are dropped quietly
export function resolve(data: Data, slots: Slots): Resolved {
  const pick = (kind: Item['kind'], list: string[]) => list.flatMap((id) => data.byKey.get(`${kind}:${id}`) ?? [])
  const r = {
    profiles: pick('profile', slots.profiles),
    backupProfiles: pick('profile', slots.backupProfiles),
    bms: pick('bm', slots.bms),
    backupBms: pick('bm', slots.backupBms),
    adAccounts: pick('adAccount', slots.adAccounts),
    backupAdAccounts: pick('adAccount', slots.backupAdAccounts),
    pages: pick('page', slots.pages),
    pixels: pick('pixel', slots.pixels),
  }
  return { ...r, allProfiles: [...r.profiles, ...r.backupProfiles], allBms: [...r.bms, ...r.backupBms], allAccounts: [...r.adAccounts, ...r.backupAdAccounts] }
}

// One line under a card: "BMs 2/3"
export interface Line {
  label: string
  have: number
  need: number
  tone: Tone
  // the names still to connect
  missing: string[]
  note?: string
}

function line(label: string, targets: Item[], has: (target: Item) => boolean, note?: string): Line | undefined {
  if (!targets.length) return undefined
  const missing = targets.filter((target) => !has(target)).map((target) => target.name)
  const have = targets.length - missing.length
  return { label, have, need: targets.length, missing, note, tone: missing.length ? 'amber' : note ? 'amber' : 'green' }
}

const compact = (lines: (Line | undefined)[]) => lines.filter((l): l is Line => l !== undefined)

export function profileLines(r: Resolved, profile: Item): Line[] {
  // connected but not yet an admin is its own state: it works today, and is still to do
  const employees = r.allBms.filter((bm) => inBm(profile, bm) && roleIn(profile, bm) === 'employee').length
  const note = employees ? `${employees} as employee` : undefined
  return compact([
    line('BMs', r.bms, (bm) => inBm(profile, bm), note),
    line('Backup BMs', r.backupBms, (bm) => inBm(profile, bm)),
    line('Pages', r.pages, (page) => profileHasPage(profile, page)),
  ])
}

export function bmLines(r: Resolved, bm: Item): Line[] {
  return compact([
    line('Profiles', r.profiles, (profile) => inBm(profile, bm)),
    line('Backup profiles', r.backupProfiles, (profile) => inBm(profile, bm)),
    line('Ad accounts', r.allAccounts, (account) => bmHasAccount(bm, account)),
  ])
}

// How many ways in an ad account has: business managers of this setup that hold it, and working
// profiles of this setup that sit in at least one of those. Two of each means one can die.
export function waysIn(r: Resolved, account: Item) {
  const holders = r.allBms.filter((bm) => bmHasAccount(bm, account))
  const people = r.allProfiles.filter((profile) => !isDeadProfile(profile) && holders.some((bm) => inBm(profile, bm)))
  return { bms: holders.length, profiles: people.length, safe: holders.length >= 2 && people.length >= 2 }
}

export function accountLines(r: Resolved, account: Item): Line[] {
  return compact([
    line('BMs', r.bms, (bm) => bmHasAccount(bm, account)),
    line('Backup BMs', r.backupBms, (bm) => bmHasAccount(bm, account)),
    line('Pixels', r.pixels, (pixel) => accountHasPixel(account, pixel)),
  ])
}

// One missing link, in words, with who can do it. `weight` orders the list: most useful first.
export interface Todo {
  key: string
  text: string
  how: string
  weight: number
}

export function todos(r: Resolved): Todo[] {
  const list: Todo[] = []
  for (const account of r.allAccounts) {
    const ways = waysIn(r, account)
    for (const bm of r.allBms) {
      if (bmHasAccount(bm, account)) continue
      // a share that takes an account from one way in to two matters most
      list.push({
        key: `share:${account.id}:${bm.id}`,
        text: `Share ad account ${account.name} with ${bm.name}`,
        how: 'In Business Settings of the business that owns the ad account: Partners, share the ad account.',
        weight: ways.bms === 0 ? 40 : ways.bms === 1 ? 30 : 10,
      })
    }
    for (const pixel of r.pixels) {
      if (accountHasPixel(account, pixel)) continue
      list.push({
        key: `pixel:${account.id}:${pixel.id}`,
        text: `Connect pixel ${pixel.name} to ad account ${account.name}`,
        how: "In the pixel owner's Business Settings: Data Sources, add the ad account to the pixel.",
        weight: 20,
      })
    }
  }
  for (const profile of r.allProfiles) {
    for (const bm of r.allBms) {
      if (!inBm(profile, bm)) {
        const unlocked = r.allAccounts.filter((account) => bmHasAccount(bm, account)).length
        list.push({
          key: `join:${profile.id}:${bm.id}`,
          text: `Add ${profile.name} to ${bm.name}`,
          how: 'An admin of that business invites the profile; the profile accepts inside its AdsPower browser.',
          weight: 15 + unlocked,
        })
      } else if (roleIn(profile, bm) === 'employee') {
        list.push({
          key: `admin:${profile.id}:${bm.id}`,
          text: `Make ${profile.name} an admin of ${bm.name}`,
          how: 'It is an employee there today. An admin of that business changes the role under People.',
          weight: 5,
        })
      }
    }
    for (const page of r.pages) {
      if (profileHasPage(profile, page)) continue
      list.push({
        key: `page:${profile.id}:${page.id}`,
        text: `Give ${profile.name} access to page ${page.name}`,
        how: 'In the Business Settings that hold the page: Pages, add the person.',
        weight: 8,
      })
    }
  }
  return list.sort((a, b) => b.weight - a.weight || a.text.localeCompare(b.text))
}

// the headline numbers
export function summary(r: Resolved) {
  const list = todos(r)
  return {
    missing: list.length,
    thin: r.allAccounts.filter((account) => !waysIn(r, account).safe).length,
    accounts: r.allAccounts.length,
  }
}
