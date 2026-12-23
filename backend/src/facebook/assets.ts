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
// an admin login of a business, or undefined when none of our profiles with a token is one
type AdminFor = (bm: Bm) => Promise<Client | undefined>

const said = (error: unknown) => (error as Error).message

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
  if (!ownerAdmin) return { state: 'unknown', detail: `No profile with a token is an admin of ${owner.name}, which owns the pixel.` }

  // businesses the pixel is already shared with
  const shared = new Set((await ownerAdmin.list(`${pixelFbId}/shared_agencies`, { fields: 'id', limit: 200 }).catch(() => [] as FbObject[])).map((bm) => String(bm.id)))
  const ready = [...accountBms.filter((bm) => bm.fbId === owner.fbId), ...accountBms.filter((bm) => bm.fbId !== owner.fbId && shared.has(bm.fbId))]
  let last = ''
  for (const bm of ready) {
    const admin = bm.fbId === owner.fbId ? ownerAdmin : await adminFor(bm)
    if (!admin) continue
    if (dryRun) return { state: 'connected', detail: `Would attach it through ${bm.name}.` }
    try {
      await admin.post(`${pixelFbId}/shared_accounts`, { business: bm.fbId, account_id: accountFbId })
      return { state: 'connected', detail: `Attached through ${bm.name}.` }
    } catch (error) {
      last = said(error)
    }
  }

  // none of the account's businesses has the pixel yet: share it to the first one we can act in
  for (const bm of accountBms) {
    if (bm.fbId === owner.fbId || shared.has(bm.fbId)) continue
    const admin = await adminFor(bm)
    if (!admin) continue
    if (dryRun) return { state: 'pending', detail: `Would share the pixel from ${owner.name} to ${bm.name}, then attach it. ${bm.name} may have to accept first.`, acceptIn: bm }
    let sent: FbObject
    try {
      sent = await ownerAdmin.post(`${pixelFbId}/agencies`, { business: bm.fbId, agency_id: bm.fbId, permitted_tasks: ['ADVERTISE', 'ANALYZE'] })
    } catch (error) {
      return { state: 'failed', detail: said(error) }
    }
    // a share between businesses that do not trust each other yet waits for the receiver
    if (sent.pending_request_id) return { state: 'pending', detail: `Sent from ${owner.name}. ${bm.name} has to accept it, then press Share again.`, acceptIn: bm }
    try {
      await admin.post(`${pixelFbId}/shared_accounts`, { business: bm.fbId, account_id: accountFbId })
      return { state: 'connected', detail: `Shared to ${bm.name} and attached.` }
    } catch (error) {
      return { state: 'failed', detail: said(error) }
    }
  }
  return last ? { state: 'failed', detail: last } : { state: 'unknown', detail: 'No profile with a token is an admin of a business this ad account is in.' }
}

// A page to a person: inside a business that holds the page and that the profile is already in, an admin
// assigns the page to that person. `profile` is how the person is found among the business's people.
export async function sharePage(adminFor: AdminFor, pageFbId: string, profile: { name: string; email: string; fbId: string }, profileBms: Bm[], dryRun: boolean): Promise<AssetShare> {
  if (!profileBms.length) return { state: 'failed', detail: `${profile.name} is in no business yet, so a page cannot be assigned to it this way.` }
  let last = ''
  let held = false
  for (const bm of profileBms) {
    const admin = await adminFor(bm)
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
    // the person as this business knows them
    const people = await admin.list(`${bm.fbId}/business_users`, { fields: 'id,name,email', limit: 200 }).catch(() => [] as FbObject[])
    const same = (a: unknown, b: string) => !!b && String(a ?? '').trim().toLowerCase() === b.trim().toLowerCase()
    const person = people.find((user) => same(user.email, profile.email)) ?? people.find((user) => same(user.name, profile.name))
    if (!person) {
      last = `${profile.name} was not found among the people of ${bm.name}.`
      continue
    }
    if (dryRun) return { state: 'connected', detail: `Would assign it inside ${bm.name}.` }
    // full use of the page first; a page shared in with fewer rights only takes the shorter list
    for (const tasks of [['MANAGE', 'CREATE_CONTENT', 'MODERATE', 'ADVERTISE', 'ANALYZE'], ['ADVERTISE', 'ANALYZE']]) {
      try {
        await admin.post(`${pageFbId}/assigned_users`, { user: String(person.id), tasks, business: bm.fbId })
        return { state: 'connected', detail: `Assigned inside ${bm.name}${tasks.length === 2 ? ' (advertise and analyse only)' : ''}.` }
      } catch (error) {
        last = said(error)
      }
    }
  }
  if (last) return { state: 'failed', detail: last }
  return held ? { state: 'unknown', detail: 'No profile with a token is an admin of a business that holds this page.' } : { state: 'failed', detail: `None of the businesses ${profile.name} is in holds this page. Share the page to one of them first.` }
}
