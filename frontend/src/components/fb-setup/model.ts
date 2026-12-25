// Primary Setup: all of this is plain arithmetic over what Infrastructure already loads
// (useInfrastructure). Nothing here talks to Facebook or to the server.
import { text } from '../../lib/api'
import { isDeadProfile, ownerOf, statusTone, type Data, type Item } from '../infrastructure/model'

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

export const EMPTY: Slots = {
  profiles: [],
  backupProfiles: [],
  bms: [],
  backupBms: [],
  adAccounts: [],
  backupAdAccounts: [],
  pages: [],
  pixels: [],
}
// (a setup saved before 2026-12-24 may still carry a `waiting` list of shares marked as sent: it is ignored)
export const SLOT_KEYS = Object.keys(EMPTY) as SlotKey[]

// where each kind sits in a setup: its row and that row's backups
export const ROWS = {
  profile: { main: 'profiles', backup: 'backupProfiles' },
  bm: { main: 'bms', backup: 'backupBms' },
  adAccount: { main: 'adAccounts', backup: 'backupAdAccounts' },
} as const
export type RowKind = keyof typeof ROWS

// Slots (Jay, 2026-12-24): `need` is what a setup should have; up to `nice` is the best case and shown as
// lighter slots; more than that is always allowed. Backups have no slots.
export const SLOT_PLAN = {
  profile: { need: 5, nice: 5 },
  bm: { need: 3, nice: 5 },
  adAccount: { need: 10, nice: 10 },
} as const

export function parseSlots(raw: unknown): Slots {
  let value: Partial<Record<keyof Slots, unknown>> = {}
  try {
    value = typeof raw === 'string' && raw ? JSON.parse(raw) : {}
  } catch {
    // a broken value reads as an empty setup; the next save writes a good one
  }
  const list = (key: keyof Slots) => (Array.isArray(value?.[key]) ? (value[key] as unknown[]).filter((id): id is string => typeof id === 'string') : [])
  return Object.fromEntries((Object.keys(EMPTY) as (keyof Slots)[]).map((key) => [key, list(key)])) as unknown as Slots
}

// What Facebook itself said is waiting, kept beside the slots in the same saved JSON under `pending`:
// "<item id>|<bm id>" -> Facebook's status (PENDING_INTEGRITY_REVIEW = another admin must approve first; anything
// else = sent, not accepted yet). Only ever written from an answer of the check routes, never by a tap.
export const pendingKey = (item: Item, bm: Item) => `${item.id}|${bm.id}`
export function parsePending(raw: unknown): Record<string, string> {
  try {
    const value = typeof raw === 'string' && raw ? (JSON.parse(raw) as { pending?: unknown }).pending : undefined
    if (!value || typeof value !== 'object' || Array.isArray(value)) return {}
    return Object.fromEntries(Object.entries(value).filter((entry): entry is [string, string] => typeof entry[1] === 'string'))
  } catch {
    return {}
  }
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

// Reach, whatever the route (Jay, 2026-12-24): the profile sits in some business, in this setup or not, that holds
// the ad account. Worked out from the stored links, so an employee who was never assigned the account still
// shows as reaching it. Since 2026-12-25 the sync stores the true list (`Linked Ad Accs` on the profile, see
// DEV_GUIDE section 12); this page does not read it yet, so a profile that uses an account directly still shows a cross here.
export const reaches = (profile: Item, account: Item) => {
  const mine = new Set(ids(profile, 'Linked BM'))
  return [...ids(account, 'Linked BM'), ...ids(account, 'Owner BM')].some((bm) => mine.has(bm))
}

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

// Gone for our purposes: a banned profile, a business marked Dead, a disabled or closed ad account.
// A dead asset asks for nothing and nothing is asked to connect to it; the page offers a backup instead.
export const isDown = (item: Item) => item.kind in ROWS && statusTone(item.status) === 'red'

// ---- Where an ad account is filed on the Ad Accounts page (Jay, 2026-12-25). One place per account:
// dead, or else alive in one of three states: preparing -> page likes or a live campaign (-> dead).
// An account we cannot place for sure goes to "needs help" (Jay: "for ones that we don't know"): Facebook
// gives it a status that is neither working nor gone (a failed payment, a review), or its campaigns have
// never been read. Worked out from what the sync stores: the account's status and its campaigns.
export interface Campaign {
  id: string
  name: string
  objective: string
  status: string
  // per day, in the account's currency
  budget: number | null
  // how many of its ad sets are switched on
  sets: number
  started: string | null
  // set only when every running ad set has an end date
  ends: string | null
  ads: { total: number; approved: number; rejected: number; review: number } | null
}
export type Section = 'live' | 'pagelikes' | 'preparing' | 'help' | 'dead'
export const SECTIONS: { key: Section; label: string }[] = [
  { key: 'live', label: 'Live campaigns' },
  { key: 'pagelikes', label: 'Page likes' },
  { key: 'preparing', label: 'Preparing' },
  { key: 'help', label: 'Needs help' },
  { key: 'dead', label: 'Dead' },
]
// Why an account that is not dead cannot be placed, in words for staff; undefined when it can.
// The status is Facebook's own word as the sync stores it (ACTIVE, UNSETTLED, ...).
export function helpReason(account: Item): string | undefined {
  const status = String(account.record.fields['Ad Acc Status'] ?? '')
  if (status === 'UNSETTLED') return 'Payment failed: pay the bill to bring it back'
  if (status === 'IN_GRACE_PERIOD') return 'Payment failed, still running for now: pay the bill'
  if (status === 'PENDING_RISK_REVIEW') return 'Facebook is reviewing the account'
  if (status === 'PENDING_CLOSURE') return 'The account is being closed'
  if (status !== 'ACTIVE') return 'Facebook gave a status we do not know'
  if (!account.record.fields['Campaigns Checked']) return 'Campaigns not checked yet: run Sync'
  return undefined
}
// newest first; an account the sync has not read campaigns for yet has none
export function campaignsOf(account: Item): Campaign[] {
  try {
    const list = JSON.parse(String(account.record.fields['FB Campaigns'] ?? '[]')) as Campaign[]
    return Array.isArray(list) ? [...list].sort((a, b) => String(b.started ?? '').localeCompare(String(a.started ?? ''))) : []
  } catch {
    return []
  }
}
// a real campaign sells; anything else we run (engagement, traffic) is a page-like warm-up
export const isSales = (campaign: Campaign) => campaign.objective === 'OUTCOME_SALES' || campaign.objective === 'CONVERSIONS'
// What a campaign that does not sell is for, in a word, when it is NOT the usual page-like warm-up (engagement):
// the Page likes tab holds every running campaign that is not a sale, so the odd one out is named.
const OTHER_KINDS: Record<string, string> = { OUTCOME_TRAFFIC: 'traffic', LINK_CLICKS: 'traffic', OUTCOME_AWARENESS: 'awareness', REACH: 'awareness', BRAND_AWARENESS: 'awareness', OUTCOME_LEADS: 'leads', LEAD_GENERATION: 'leads', OUTCOME_APP_PROMOTION: 'app installs', APP_INSTALLS: 'app installs', VIDEO_VIEWS: 'video views', MESSAGES: 'messages' }
export const warmKind = (campaign: Campaign) => OTHER_KINDS[campaign.objective] ?? ''
// Switched on, with an ad set switched on (staff end a warm-up by pausing its ad set), already started, and not
// past the end its ad sets were given (a warm-up ends itself after a day). The sync always stores the number of
// ad sets that are on; a record without one is not taken for running.
export const isRunning = (campaign: Campaign, now: number) =>
  campaign.status === 'ACTIVE' &&
  Number(campaign.sets) > 0 &&
  (!campaign.started || Date.parse(campaign.started) <= now) &&
  (!campaign.ends || Date.parse(campaign.ends) > now)
export function sectionOf(account: Item, now: number): Section {
  if (isDown(account)) return 'dead'
  if (helpReason(account)) return 'help'
  const running = campaignsOf(account).filter((campaign) => isRunning(campaign, now))
  // a live campaign wins: an account selling while its warm-up still runs is a live one
  if (running.some(isSales)) return 'live'
  return running.length ? 'pagelikes' : 'preparing'
}

// How far along an ad account is, from what it has spent in its life (dollars, as the sync stores it).
// Jay, 2026-12-24: nothing = no page-like campaign ran; up to $2 = page likes running, first bill not paid;
// up to $20 = page likes, first bill probably paid; more = in real use.
export const STAGES = ['Not started', 'Page likes, first bill not paid', 'Page likes, first bill probably paid', 'Active'] as const
export function stageOf(account: Item): {
  step: 0 | 1 | 2 | 3
  label: string
  spent: number
} {
  const spent = Number(account.record.fields['Amount Spent']) || 0
  const step = spent <= 0 ? 0 : spent <= 2 ? 1 : spent <= 20 ? 2 : 3
  return { step, label: STAGES[step], spent }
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
  return {
    ...r,
    allProfiles: [...r.profiles, ...r.backupProfiles],
    allBms: [...r.bms, ...r.backupBms],
    allAccounts: [...r.adAccounts, ...r.backupAdAccounts],
  }
}

// Everything one asset should be connected to in this setup, and whether it is.
// The ring on a tile is the share of these that are there. Only the main rows count as targets (Jay, 2026-12-24):
// a backup is a spare, so a missing link to one does not hold a tile back. A backup's own ring is how ready
// it is to step in: its links to the main rows.
export interface Link {
  target: Item
  ok: boolean
  // connected, but only as an employee of that business
  employee?: boolean
}

export function linksOf(r: Resolved, item: Item): Link[] {
  const link = (target: Item, ok: boolean, employee = false): Link => ({
    target,
    ok,
    employee,
  })
  const up = (items: Item[]) => items.filter((other) => !isDown(other))
  if (item.kind === 'profile') {
    return [...up(r.bms).map((bm) => link(bm, inBm(item, bm), inBm(item, bm) && roleIn(item, bm) === 'employee')), ...r.pages.map((page) => link(page, profileHasPage(item, page)))]
  }
  if (item.kind === 'bm') {
    return [...up(r.profiles).map((profile) => link(profile, inBm(profile, item))), ...up(r.adAccounts).map((account) => link(account, bmHasAccount(item, account)))]
  }
  return [...up(r.bms).map((bm) => link(bm, bmHasAccount(bm, item))), ...r.pixels.map((pixel) => link(pixel, accountHasPixel(item, pixel)))]
}

// The three levels of a setup, main rows only, each as have / need:
// 1 Reach: every profile can get to every ad account, whatever the route.
// 2 Profiles: every profile is in every business (and has the pages).
// 3 Ad accounts: every business holds every ad account (and each account has the pixels).
export interface Level {
  have: number
  need: number
}
export function levels(r: Resolved): [Level, Level, Level] {
  const profiles = r.profiles.filter((item) => !isDown(item))
  const accounts = r.adAccounts.filter((item) => !isDown(item))
  const reach = profiles.flatMap((profile) => accounts.map((account) => reaches(profile, account)))
  const sum = (items: Item[]): Level => {
    const links = items.flatMap((item) => linksOf(r, item))
    return { have: links.filter((link) => link.ok).length, need: links.length }
  }
  return [{ have: reach.filter(Boolean).length, need: reach.length }, sum(profiles), sum(accounts)]
}

// The whole setup as one ring: every connection it needs, plus one for each needed slot still empty.
export function progress(r: Resolved): { have: number; need: number } {
  let have = 0
  let need = 0
  for (const kind of Object.keys(ROWS) as RowKind[]) need += Math.max(0, SLOT_PLAN[kind].need - r[ROWS[kind].main].filter((item) => !isDown(item)).length)
  // counted from the profiles and the ad accounts, so each pair is counted once; backups are not part of it
  for (const item of [...r.profiles, ...r.adAccounts]) {
    if (isDown(item)) continue
    for (const link of linksOf(r, item)) {
      need += 1
      if (link.ok) have += 1
    }
  }
  return { have, need }
}

// The backup to put in a dead asset's place: a working one of the same kind, the best connected first.
export function bestBackup(r: Resolved, item: Item): Item | undefined {
  if (!(item.kind in ROWS)) return undefined
  const share = (other: Item) => {
    const links = linksOf(r, other)
    return links.length ? links.filter((link) => link.ok).length / links.length : 0
  }
  return r[ROWS[item.kind as RowKind].backup].filter((other) => !isDown(other)).sort((a, b) => share(b) - share(a))[0]
}

// How many ways in an ad account has: business managers of this setup that hold it, and working
// profiles of this setup that sit in at least one of those. Two of each means one can die.
export function waysIn(r: Resolved, account: Item) {
  const holders = r.allBms.filter((bm) => !isDown(bm) && bmHasAccount(bm, account))
  const people = r.allProfiles.filter((profile) => !isDeadProfile(profile) && holders.some((bm) => inBm(profile, bm)))
  return {
    bms: holders.length,
    profiles: people.length,
    safe: holders.length >= 2 && people.length >= 2,
  }
}

// One missing link, in words, with who can do it. `weight` orders the list: most useful first.
export interface Todo {
  key: string
  text: string
  how: string
  weight: number
  // which level's table it belongs to: 2 = profiles into businesses, 3 = ad accounts into businesses
  level: 2 | 3
  // one side is a backup: worth doing, but after everything for the main rows
  spare?: boolean
}

export function todos(r: Resolved): Todo[] {
  const list: Todo[] = []
  // dead assets are left out: there is nothing to connect to them
  const profiles = r.allProfiles.filter((item) => !isDown(item))
  const bms = r.allBms.filter((item) => !isDown(item))
  const accounts = r.allAccounts.filter((item) => !isDown(item))
  const main = new Set([...r.profiles, ...r.bms, ...r.adAccounts].map((item) => item.id))
  const missing = (a: Item, b: Item, todo: Omit<Todo, 'spare'>) => {
    // pages and pixels are not in a row, so only the asset's side decides; two backups owe each other nothing
    const spares = [a, b].filter((item) => item.kind in ROWS && !main.has(item.id)).length
    if (spares === 2) return
    list.push({ ...todo, spare: spares === 1 })
  }
  for (const account of accounts) {
    const ways = waysIn(r, account)
    for (const bm of bms) {
      if (bmHasAccount(bm, account)) continue
      // a share that takes an account from one way in to two matters most
      missing(account, bm, {
        key: `share:${account.id}:${bm.id}`,
        text: `Share ad account ${account.name} with ${bm.name}`,
        how: 'In Business Settings of the business that owns the ad account: Partners, share the ad account.',
        weight: ways.bms === 0 ? 40 : ways.bms === 1 ? 30 : 10,
        level: 3,
      })
    }
    for (const pixel of r.pixels) {
      if (accountHasPixel(account, pixel)) continue
      missing(account, pixel, {
        key: `pixel:${account.id}:${pixel.id}`,
        text: `Connect pixel ${pixel.name} to ad account ${account.name}`,
        how: "In the pixel owner's Business Settings: Data Sources, add the ad account to the pixel.",
        weight: 20,
        level: 3,
      })
    }
  }
  for (const profile of profiles) {
    for (const bm of bms) {
      if (!inBm(profile, bm)) {
        const unlocked = accounts.filter((account) => bmHasAccount(bm, account)).length
        missing(profile, bm, {
          key: `join:${profile.id}:${bm.id}`,
          text: `Add ${profile.name} to ${bm.name}`,
          how: 'An admin of that business invites the profile; the profile accepts inside its AdsPower browser.',
          weight: 15 + unlocked,
          level: 2,
        })
      } else if (roleIn(profile, bm) === 'employee') {
        list.push({
          key: `admin:${profile.id}:${bm.id}`,
          text: `Make ${profile.name} an admin of ${bm.name}`,
          how: 'It is an employee there today. An admin of that business changes the role under People.',
          weight: 5,
          level: 2,
        })
      }
    }
    for (const page of r.pages) {
      if (profileHasPage(profile, page)) continue
      missing(profile, page, {
        key: `page:${profile.id}:${page.id}`,
        text: `Give ${profile.name} access to page ${page.name}`,
        how: 'In the Business Settings that hold the page: Pages, add the person.',
        weight: 8,
        level: 2,
      })
    }
  }
  // the main rows first, then what is for a backup
  return list.sort((a, b) => Number(a.spare ?? false) - Number(b.spare ?? false) || b.weight - a.weight || a.text.localeCompare(b.text))
}

// Things our app is not allowed to send to Facebook (an ad account into a business, a profile into a business)
// are done by hand in AdsPower. The page hands the staff everything they need (Jay, 2026-12-24): a link that
// opens the right screen, which business it is sent from, which profile to open, what to paste there, and
// where it is accepted. One `ShareHelp` per missing link, with one or two ways to do it.
//
// Ad account into a business:
// `send`: whoever holds the account hands it over, with nothing to accept. Option 1 when a business owns it.
// `request`: the business that wants the account asks for it; then the account's owner accepts.
// Profile into a business:
// `invite`: an admin of the business invites the profile by its email; the profile accepts from that email.
export interface ShareWay {
  kind: 'request' | 'send' | 'invite'
  // where it is sent from, in words (a business, or the profile that owns a personal account), and which of our
  // profiles can do it (any one of them); `personal` = sent from a profile's own ad account settings
  fromName: string
  personal?: boolean
  openAs: Item[]
  link: string
  // what to paste on Facebook's screen ('' when we do not hold it, e.g. a profile with no email stored)
  paste: string
  // it has to be accepted: by whom (`who` in words when we cannot name a profile), where in words, and a link
  accept?: { openAs: Item[]; who: string; where: string; link?: string }
  // Sending needs no acceptance, but Facebook sometimes asks a second admin of the OWNING business to approve
  // it (its docs: `requires_admin_approval`); this is where that admin does so
  review?: string
}
export interface ShareHelp {
  // what is being connected to `bm`: an ad account, or a profile
  item: Item
  bm: Item
  // one short fact for the top of the box (who holds the account decides where a request is accepted)
  note?: { tone: 'plain' | 'amber'; text: string }
  // the profile that owns a personal ad account, guessed from the account's name; it may be missing
  ownerProfile?: Item
  ways: ShareWay[]
}

const SETTINGS = 'https://business.facebook.com/latest/settings'
// Sending a PERSONAL ad account from its own settings is a guess nobody has confirmed on Facebook's screen, so
// it is not offered. Set this to true once someone has done it that way (the steps are already written).
const SEND_FROM_PERSONAL = false

// working profiles that are admin of a business (or in it with the role not read yet), the setup's own first
function adminsOf(data: Data, r: Resolved, business: Item) {
  const inSetup = new Set(r.allProfiles.map((profile) => profile.id))
  return data.profiles
    .filter((profile) => !profile.hidden && !isDeadProfile(profile) && inBm(profile, business) && roleIn(profile, business) !== 'employee')
    .sort((a, b) => Number(inSetup.has(b.id)) - Number(inSetup.has(a.id)) || Number(roleIn(b, business) === 'admin') - Number(roleIn(a, business) === 'admin') || a.name.localeCompare(b.name))
}

export function shareHelp(data: Data, r: Resolved, account: Item, bm: Item): ShareHelp | undefined {
  if (!account.fbId || !bm.fbId) return undefined
  const owner = ownerOf(data, account)
  const ownerAdmins = owner?.fbId ? adminsOf(data, r, owner) : []
  const plain = (name: string) =>
    name
      .toLowerCase()
      .replace(/[^a-z0-9 ]/g, '')
      .trim()
  // the owner of a personal account is not stored, so it is the profile the account is named after, when there is one
  const personalOwner = owner ? undefined : data.profiles.find((profile) => plain(profile.name).length > 3 && plain(account.name).includes(plain(profile.name)))
  const accountSettings = `https://adsmanager.facebook.com/adsmanager/manage/ad_account_settings/ad_account_setup?act=${account.fbId}`
  // what follows # is not sent to Facebook: it only keeps the id to paste in sight, in the address bar
  const request: ShareWay = {
    kind: 'request',
    fromName: bm.name,
    openAs: adminsOf(data, r, bm),
    link: `${SETTINGS}/ad_accounts?business_id=${bm.fbId}#request-${account.fbId}`,
    paste: account.fbId,
    accept: owner?.fbId
      ? { openAs: ownerAdmins, who: `an admin of ${owner.name}`, where: `in ${owner.name}’s requests`, link: `${SETTINGS}/requests/?business_id=${owner.fbId}` }
      : // A personal ad account has no business: the request waits on the account itself and the profile that
        // owns it accepts (seen 2026-12-24: Caden Dugue's account showed KF BM 01 as CLIENT_RESPONSE_PENDING).
        { openAs: personalOwner ? [personalOwner] : [], who: 'the profile that owns the account', where: 'in the ad account’s settings', link: accountSettings },
  }
  const send: ShareWay = owner?.fbId
    ? {
        kind: 'send',
        fromName: owner.name,
        // may be empty: the steps then say that none of our profiles is an admin of the owner
        openAs: ownerAdmins,
        link: `${SETTINGS}/ad_accounts?business_id=${owner.fbId}&selected_asset_id=${account.fbId}&selected_asset_type=ad-account#share-to-${bm.fbId}`,
        paste: bm.fbId,
        review: `${SETTINGS}/requests/?business_id=${owner.fbId}`,
      }
    : {
        kind: 'send',
        personal: true,
        // short, so the tab stays on one line
        fromName: personalOwner ? personalOwner.name : 'its owner',
        openAs: personalOwner ? [personalOwner] : [],
        link: `${accountSettings}#share-to-${bm.fbId}`,
        paste: bm.fbId,
      }
  // Option 1 is Send when a business owns the account (Jay, 2026-12-24): it lands at once. For a personal ad
  // account the request is the way known to work (Caden Dugue's, the same day).
  const ways = owner?.fbId ? [send, request] : [request, send]
  return {
    item: account,
    bm,
    note: owner?.fbId ? { tone: 'plain', text: `Owned by the BM ${owner.name}` } : { tone: 'amber', text: 'Personal ad account' },
    ownerProfile: personalOwner,
    // only ways known to work are shown to staff (Jay's rule)
    ways: ways.filter((way) => !way.personal || SEND_FROM_PERSONAL),
  }
}

// A profile into a business: an admin of the business invites it by email (People, in Business Settings), and
// the profile accepts from the invite email, opened in its own AdsPower browser.
export function inviteHelp(data: Data, r: Resolved, profile: Item, bm: Item): ShareHelp | undefined {
  if (!bm.fbId) return undefined
  const email = text(profile.record, 'Profile Email')
  return {
    item: profile,
    bm,
    note: email.includes('@') ? undefined : { tone: 'amber', text: 'No email stored for this profile (Profile Hub)' },
    ways: [
      {
        kind: 'invite',
        fromName: bm.name,
        openAs: adminsOf(data, r, bm).filter((admin) => admin.id !== profile.id),
        link: `${SETTINGS}/business_users?business_id=${bm.fbId}`,
        paste: email.includes('@') ? email : '',
        accept: { openAs: [profile], who: profile.name, where: 'from the invite email' },
        // Facebook may hold the invite until ANOTHER full-control admin of the business approves it; the email is
        // only sent after that (seen 2026-12-24 on KF BM 01: "Invitation request sent for approval")
        // the Requests page of the business: where Jay approved one on 2026-12-24 (KF BM 01)
        review: `${SETTINGS}/requests/?business_id=${bm.fbId}`,
      },
    ],
  }
}

// Level 1 (reach by any route): a profile that cannot get to an ad account has more than one way out, so the
// page lists them and says which it would pick. Two kinds: put the profile into a business that already holds
// the account, or get the account into a business the profile is already in. Each option says how many of the
// setup's reach crosses it would clear, because one move often fixes several.
export interface ReachOption {
  kind: 'join' | 'share'
  text: string
  // crosses of level 1 this one move clears (this one included)
  fixes: number
  // the business is one of this setup's own
  ours: boolean
  help: ShareHelp
}

export function reachOptions(data: Data, r: Resolved, profile: Item, account: Item): ReachOption[] {
  const main = new Set(r.bms.map((bm) => bm.id))
  const inSetup = new Set(r.allBms.map((bm) => bm.id))
  const profiles = r.profiles.filter((item) => !isDown(item))
  const accounts = r.adAccounts.filter((item) => !isDown(item))
  const options: ReachOption[] = []
  for (const bm of data.bms) {
    if (bm.hidden || isDown(bm)) continue
    const holds = bmHasAccount(bm, account)
    const member = inBm(profile, bm)
    if (holds && !member) {
      const help = inviteHelp(data, r, profile, bm)
      // every account this business holds that the profile cannot reach today becomes reachable
      const fixes = new Set([account.id, ...accounts.filter((other) => bmHasAccount(bm, other) && !reaches(profile, other)).map((other) => other.id)]).size
      if (help) options.push({ kind: 'join', text: `Add ${profile.name} to ${bm.name}`, fixes, ours: inSetup.has(bm.id), help })
    } else if (member && !holds) {
      const help = shareHelp(data, r, account, bm)
      // every profile in this business that cannot reach the account today can afterwards
      const fixes = new Set([profile.id, ...profiles.filter((other) => inBm(other, bm) && !reaches(other, account)).map((other) => other.id)]).size
      if (help) options.push({ kind: 'share', text: `Share ${account.name} to ${bm.name}`, fixes, ours: inSetup.has(bm.id), help })
    }
  }
  // The pick: a business of this setup before an outside one (that is where the setup is heading anyway), then
  // the move that clears the most crosses, then a share before an invite (a share can land at once; an invite
  // waits for an email to be opened).
  const rank = (option: ReachOption) => (main.has(option.help.bm.id) ? 0 : option.ours ? 1 : 2)
  return options.sort((a, b) => rank(a) - rank(b) || b.fixes - a.fixes || Number(a.kind === 'join') - Number(b.kind === 'join') || a.text.localeCompare(b.text)).slice(0, 4)
}
