import type { FacebookClient, FbObject } from '../lib/facebook'

// Shares our app IS allowed to send (unlike an ad account into a business, or a person into a business):
// a pixel onto an ad account, and a page to a person. Both are the calls run by hand before
// (skill accotta-pixel-share). They only add access; nothing is removed and no ownership is claimed.
//
// connected = done on Facebook; pending = sent, and someone has to accept it there; failed = Facebook refused
// (its own words in `detail`); unknown = we could not even try (no admin login, owner not known).
export interface AssetShare {
  state: 'connected' | 'pending' | 'failed' | 'unknown'
  // in words: what was done, or on a dry run what would be done
  detail: string
  // the business whose Requests page holds a pending share
  acceptIn?: { id: string; fbId: string; name: string }
}

export interface Bm {
  id: string
  fbId: string
  name: string
}
type Client = Pick<FacebookClient, 'list' | 'post'>
// an admin login of a business; undefined when none of our profiles with a token is one; UNREAD when that could
// not be checked just now, which is never read as "no admin" (review 2026-12-24)
export const UNREAD = 'unread' as const
type AdminFor = (bm: Bm) => Promise<Client | typeof UNREAD | undefined>
const tryLater = (bm: Bm) => `Could not check our logins for ${bm.name} just now, so nothing was changed. Try again.`

const said = (error: unknown) => (error as Error).message
// Facebook must say yes in so many words: an answer without an error is not yet a success
const confirmed = (body: FbObject | null | undefined) => body?.success === true

// Does this business hold the ad account RIGHT NOW? Asked of Facebook, because the stored links can be old:
// a business that lost the account since the last sync must not be handed a pixel for it.
// undefined = Facebook could not be asked, which is treated as "not verified".
async function holdsAccount(admin: Client, bm: Bm, accountFbId: string): Promise<boolean | undefined> {
  try {
    for (const edge of ['owned_ad_accounts', 'client_ad_accounts']) {
      const accounts = await admin.list(`${bm.fbId}/${edge}`, { fields: 'account_id', limit: 200 })
      if (accounts.some((account) => String(account.account_id ?? account.id).replace(/^act_/, '') === accountFbId)) return true
    }
    return false
  } catch {
    return undefined
  }
}

// A pixel onto an ad account. Facebook's rule: the call names ONE business that has both the pixel and the
// account, and is sent by an admin of that business. So, in order:
// 1. the pixel's owner, if the account is in it (nothing else needed);
// 2. a business the account is in that already has the pixel shared to it;
// 3. otherwise the pixel is first shared to one of the account's businesses (`/agencies`), which can come back
//    as a request someone has to accept in that business, and then attached.
export async function sharePixel(adminFor: AdminFor, pixelFbId: string, owner: Bm | undefined, accountFbId: string, accountBms: Bm[], dryRun: boolean): Promise<AssetShare> {
  if (!owner) return { state: 'unknown', detail: 'The owner of this pixel is not known yet. Sync a profile that can see it.' }
  if (!accountBms.length) return { state: 'failed', detail: 'This ad account is in no business (a personal account), so a pixel cannot be attached to it this way.' }
  const ownerAdmin = await adminFor(owner)
  if (ownerAdmin === UNREAD) return { state: 'unknown', detail: tryLater(owner) }
  if (!ownerAdmin) return { state: 'unknown', detail: `No profile with a token is an admin of ${owner.name}, which owns the pixel.` }

  // Businesses the pixel is already shared with. If that list cannot be read it is NOT taken as empty: nothing
  // new is shared to a business on a guess (only the owner's own route is still tried).
  let shared: Set<string> | undefined
  let unread = ''
  try {
    shared = new Set((await ownerAdmin.list(`${pixelFbId}/shared_agencies`, { fields: 'id', limit: 200 })).map((bm) => String(bm.id)))
  } catch (error) {
    shared = undefined
    unread = said(error)
  }
  const ready = [...accountBms.filter((bm) => bm.fbId === owner.fbId), ...accountBms.filter((bm) => bm.fbId !== owner.fbId && shared?.has(bm.fbId))]
  let last = ''
  // set when a business was skipped only because our logins for it could not be checked just now
  let later = ''
  for (const bm of ready) {
    const admin = bm.fbId === owner.fbId ? ownerAdmin : await adminFor(bm)
    // A route that already exists but whose logins could not be checked stops the run, like an unconfirmed
    // account below: going on would hand the pixel to ANOTHER business for nothing.
    if (admin === UNREAD) return { state: 'unknown', detail: tryLater(bm) }
    if (!admin) continue
    // the stored link may be old: only go through a business Facebook says holds the account today
    const holds = await holdsAccount(admin, bm, accountFbId)
    // A route that already exists but could not be confirmed just now stops the run: going on would hand the
    // pixel to ANOTHER business for nothing. Try again later.
    if (holds === undefined) return { state: 'unknown', detail: `Could not confirm that ${bm.name} holds this ad account just now, so nothing was changed. Try again.` }
    if (!holds) {
      last = `${bm.name} no longer holds this ad account (sync to refresh).`
      continue
    }
    if (dryRun) return { state: 'connected', detail: `Would attach it through ${bm.name}.` }
    try {
      const done = await admin.post(`${pixelFbId}/shared_accounts`, { business: bm.fbId, account_id: accountFbId })
      if (confirmed(done)) return { state: 'connected', detail: `Attached through ${bm.name}.` }
      last = `Facebook did not confirm the attach through ${bm.name}.`
    } catch (error) {
      last = said(error)
    }
  }
  if (!shared) return { state: 'unknown', detail: last || `Could not read which businesses already have this pixel (${unread}), so nothing was shared.` }

  // none of the account's businesses has the pixel yet: share it to the first one we can act in
  for (const bm of accountBms) {
    if (bm.fbId === owner.fbId || shared.has(bm.fbId)) continue
    const admin = await adminFor(bm)
    if (admin === UNREAD) {
      later = tryLater(bm)
      continue
    }
    if (!admin) continue
    // never hand the pixel to a business that does not hold the account today
    const holds = await holdsAccount(admin, bm, accountFbId)
    if (!holds) {
      last = holds === false ? `${bm.name} no longer holds this ad account (sync to refresh).` : `Could not confirm that ${bm.name} holds this ad account.`
      continue
    }
    if (dryRun) return { state: 'pending', detail: `Would share the pixel from ${owner.name} to ${bm.name}, then attach it. ${bm.name} may have to accept first.`, acceptIn: bm }
    let sent: FbObject
    try {
      sent = await ownerAdmin.post(`${pixelFbId}/agencies`, { business: bm.fbId, agency_id: bm.fbId, permitted_tasks: ['ADVERTISE', 'ANALYZE'] })
    } catch (error) {
      return { state: 'failed', detail: said(error) }
    }
    // a share between businesses that do not trust each other yet waits for the receiver
    if (sent.pending_request_id) return { state: 'pending', detail: `Sent from ${owner.name}. ${bm.name} has to accept it, then press Share again.`, acceptIn: bm }
    if (!confirmed(sent)) return { state: 'failed', detail: `Facebook did not confirm sharing the pixel to ${bm.name}.` }
    try {
      const done = await admin.post(`${pixelFbId}/shared_accounts`, { business: bm.fbId, account_id: accountFbId })
      return confirmed(done) ? { state: 'connected', detail: `Shared to ${bm.name} and attached.` } : { state: 'failed', detail: `The pixel was shared to ${bm.name}, but Facebook did not confirm attaching it to the ad account.` }
    } catch (error) {
      return { state: 'failed', detail: `The pixel was shared to ${bm.name}, but attaching it failed: ${said(error)}` }
    }
  }
  if (last) return { state: 'failed', detail: last }
  return { state: 'unknown', detail: later || 'No profile with a token is an admin of a business this ad account is in.' }
}

// A page to a person: inside a business that holds the page and that the profile is already in, an admin
// assigns the page to that person. `profile` is how the person is found among the business's people.
// Who the person is inside each business comes from the profile's OWN login (`own`): Facebook's list of that
// login's business users, one per business, is exact. Without that login, only a single email match is
// accepted; a name alone never is, because two people can share a name (review 2026-12-24).
export async function sharePage(adminFor: AdminFor, pageFbId: string, profile: { name: string; email: string; fbId: string }, profileBms: Bm[], dryRun: boolean, own?: Client): Promise<AssetShare> {
  // business id -> this profile's own user id in that business
  let mine: Map<string, string> | undefined
  if (own) {
    try {
      mine = new Map((await own.list('me/business_users', { fields: 'id,business', limit: 200 })).flatMap((user) => (user.business?.id ? [[String(user.business.id), String(user.id)] as [string, string]] : [])))
    } catch (error) {
      // The profile HAS a login but Facebook would not answer for it: that is not "no login". Falling back to
      // the stored email here could hand the page to whoever holds that email now, so nothing is assigned.
      return { state: 'unknown', detail: `Could not ask Facebook who ${profile.name} is in its businesses (${said(error)}), so nothing was assigned. Reconnect the profile's login, or do this one by hand.` }
    }
  }
  if (!profileBms.length) return { state: 'failed', detail: `${profile.name} is in no business yet, so a page cannot be assigned to it this way.` }
  let last = ''
  let later = ''
  let held = false
  for (const bm of profileBms) {
    const admin = await adminFor(bm)
    if (admin === UNREAD) {
      later = tryLater(bm)
      continue
    }
    if (!admin) continue
    let pages: FbObject[]
    try {
      pages = [...(await admin.list(`${bm.fbId}/owned_pages`, { fields: 'id', limit: 200 })), ...(await admin.list(`${bm.fbId}/client_pages`, { fields: 'id', limit: 200 }))]
    } catch (error) {
      last = said(error)
      continue
    }
    if (!pages.some((page) => String(page.id) === pageFbId)) continue
    held = true
    // The person as this business knows them. Access must never go to the wrong person: with the profile's own
    // login it is exactly the user Facebook names; without one, the only person there with the profile's email.
    let people: FbObject[]
    try {
      people = await admin.list(`${bm.fbId}/business_users`, { fields: 'id,name,email', limit: 200 })
    } catch (error) {
      last = said(error)
      continue
    }
    // an empty email (or only spaces) on either side is no evidence of anything
    const clean = (value: unknown) => String(value ?? '').trim().toLowerCase()
    const same = (a: unknown, b: string) => clean(b) !== '' && clean(a) === clean(b)
    const myId = mine?.get(bm.fbId)
    const matches = myId ? people.filter((user) => String(user.id) === myId) : mine ? [] : people.filter((user) => same(user.email, profile.email))
    if (matches.length !== 1) {
      last = mine
        ? `Facebook does not list ${profile.name} as a person in ${bm.name} any more (sync to refresh).`
        : matches.length
          ? `${matches.length} people in ${bm.name} have that email, so it was not assigned. Do this one by hand.`
          : `${profile.name} could not be identified for certain in ${bm.name} (no login stored for the profile, and no person there has its email). Do this one by hand.`
      continue
    }
    const person = matches[0]
    if (dryRun) return { state: 'connected', detail: `Would assign it inside ${bm.name}.` }
    // full use of the page first; a page shared in with fewer rights only takes the shorter list
    for (const tasks of [['MANAGE', 'CREATE_CONTENT', 'MODERATE', 'ADVERTISE', 'ANALYZE'], ['ADVERTISE', 'ANALYZE']]) {
      try {
        const done = await admin.post(`${pageFbId}/assigned_users`, { user: String(person.id), tasks, business: bm.fbId })
        if (confirmed(done)) return { state: 'connected', detail: `Assigned inside ${bm.name}${tasks.length === 2 ? ' (advertise and analyse only)' : ''}.` }
        last = `Facebook did not confirm the assignment inside ${bm.name}.`
      } catch (error) {
        last = said(error)
      }
    }
  }
  if (last) return { state: 'failed', detail: last }
  if (later) return { state: 'unknown', detail: later }
  return held ? { state: 'unknown', detail: 'No profile with a token is an admin of a business that holds this page.' } : { state: 'failed', detail: `None of the businesses ${profile.name} is in holds this page. Share the page to one of them first.` }
}
