import type { FieldMapping } from '@ops/shared'
import { Router } from 'express'
import { currentUser } from '../auth/session'
import { getTable } from '../data/registry'
import { appendLinkStatement, linkStatements } from '../data/write'
import { auditStatement } from '../lib/audit'
import { batch, IN_LIST, list, nowIso, rows, sql } from '../lib/d1'
import { ApiError, invalid, notFound } from '../lib/errors'
import { FacebookClient, type FbObject } from '../lib/facebook'
import { recordId } from '../lib/ids'
import { withCredential } from './credentials'
import { sharePage, sharePixel, UNREAD, type Bm } from './assets'
import { checkMember, checkShare } from './shares'
import { adminLookup } from './tokens'

export const syncRouter = Router()

type Junction = Extract<FieldMapping, { kind: 'junction' }>
const link = (table: string, field: string) => getTable(table).fields.get(field) as Junction

// each link is added from the child's side, as the dashboard has always done
const BM_PROFILES = link('business_managers', 'Linked Profile')
const PAGE_PROFILES = link('pages', 'Linked Profiles')
// replaced whole from the business manager's side, since Facebook gives its full list
const BM_AD_ACCOUNTS = link('business_managers', 'Linked Ad Accs')
// replaced whole from the ad account's side, for the same reason
const ACCOUNT_PIXELS = link('ad_accounts', 'Linked Pixels')
// replaced whole from the profile's side: `me/adaccounts` is Facebook's full list of what this login can use.
// It is what puts a personal ad account, or one shared with the person, under a profile that is in no business.
const PROFILE_AD_ACCOUNTS = link('profiles', 'Linked Ad Accs')

const ACCOUNT_FIELDS = 'id,name,account_status,currency,amount_spent,timezone_name,business{id,name},funding_source_details'
const PIXEL_FIELDS = 'id,name,last_fired_time,is_unavailable,owner_business{id,name}'
const fbAccountId = (account: FbObject) => String(account.id).replace(/^act_/, '')

// A Business Manager's own ad accounts and the ones partners share with it, read
// with the profile's token. A profile that may not see them, such as an employee
// of the business, is retried with the business's system user token when one is stored.
async function bmAccounts(client: FacebookClient, bmId: string) {
  const read = (c: FacebookClient) =>
    Promise.all([
      c.list(`${bmId}/owned_ad_accounts`, { fields: ACCOUNT_FIELDS, limit: 200 }),
      c.list(`${bmId}/client_ad_accounts`, { fields: ACCOUNT_FIELDS, limit: 200 }),
    ])
  try {
    return await read(client)
  } catch (error) {
    const fallback = await systemUserClient(bmId)
    if (!fallback) throw error
    return await read(fallback)
  }
}

// The pixels an ad account can use, owned or shared to it. An account the profile
// cannot read itself is retried with the system user token of the business manager
// that listed it, when one is stored.
async function accountPixels(client: FacebookClient, fbAccount: string, listedBy: string | undefined) {
  const read = (c: FacebookClient) => c.list(`act_${fbAccount}/adspixels`, { fields: PIXEL_FIELDS, limit: 100 })
  try {
    return await read(client)
  } catch (error) {
    const fallback = listedBy ? await systemUserClient(listedBy) : undefined
    if (!fallback) throw error
    return await read(fallback)
  }
}

// The campaigns on an ad account, with their ad sets (budget, end) and their ads (review state), read the same way
// as its pixels. Stored on the account, so only a whole list will do.
const ADSET_FIELDS = 'effective_status,daily_budget,end_time'
const CAMPAIGN_FIELDS = `id,name,objective,effective_status,daily_budget,start_time,created_time,adsets.limit(50){${ADSET_FIELDS}},ads.limit(200){effective_status}`
async function accountCampaigns(client: FacebookClient, fbAccount: string, listedBy: string | undefined) {
  const read = async (c: FacebookClient) => {
    const campaigns = await c.list(`act_${fbAccount}/campaigns`, { fields: CAMPAIGN_FIELDS, limit: 50 }, { whole: true })
    // Whether a campaign runs is decided by its ad sets, so a campaign whose ad sets did not all come with it has
    // them read on their own, whole. If that cannot be done the account's read fails and what was stored is kept.
    for (const campaign of campaigns) {
      if (campaign.adsets?.paging?.next) campaign.adsets = { data: await c.list(`${campaign.id}/adsets`, { fields: ADSET_FIELDS, limit: 200 }, { whole: true }) }
    }
    return campaigns
  }
  try {
    return await read(client)
  } catch (error) {
    const fallback = listedBy ? await systemUserClient(listedBy) : undefined
    if (!fallback) throw error
    return await read(fallback)
  }
}

// What the dashboard keeps of one campaign. `budget` is per day in the account's currency (the campaign's own, or
// its running ad sets' together); `sets` is how many of its ad sets are switched on (a campaign left on with every
// ad set paused runs nothing); `ends` is set only when every running ad set has an end, and is the latest one.
// It is given every ad set of the campaign (see accountCampaigns) and refuses to guess from part of them;
// `ads` is null when Facebook did not give them all (they only feed the review counts).
export interface CampaignNote {
  id: string
  name: string
  objective: string
  status: string
  budget: number | null
  sets: number
  started: string | null
  ends: string | null
  ads: { total: number; approved: number; rejected: number; review: number } | null
}
export function campaignNote(c: FbObject): CampaignNote {
  if (c.adsets?.paging?.next) throw new ApiError(502, 'facebook_error', `Facebook did not give every ad set of campaign ${c.id}`)
  const sets = ((c.adsets?.data as FbObject[] | undefined) ?? []).filter((set) => set.effective_status === 'ACTIVE')
  const cents = c.daily_budget ? Number(c.daily_budget) : sets.reduce((sum, set) => sum + (Number(set.daily_budget) || 0), 0)
  const ends = sets.map((set) => isoTime(set.end_time))
  const ads = (c.ads?.data as FbObject[] | undefined) ?? []
  const count = (...states: string[]) => ads.filter((ad) => states.includes(ad.effective_status)).length
  return {
    id: String(c.id),
    name: String(c.name ?? ''),
    objective: String(c.objective ?? ''),
    status: String(c.effective_status ?? ''),
    budget: cents > 0 ? cents / 100 : null,
    sets: sets.length,
    started: isoTime(c.start_time) ?? isoTime(c.created_time),
    ends: sets.length && ends.every((end) => end !== null) ? (ends as string[]).sort().at(-1)! : null,
    ads: c.ads?.paging?.next
      ? null
      : { total: ads.length, approved: count('ACTIVE', 'PREAPPROVED'), rejected: count('DISAPPROVED'), review: count('PENDING_REVIEW', 'IN_PROCESS') },
  }
}
// Facebook's account_status for an account that is gone for good: nothing runs there, so its campaigns are not read
const GONE = new Set([2, 101])

async function systemUserClient(bmId: string) {
  const [row] = await rows(
    sql(`SELECT system_user_token AS token FROM business_managers WHERE bm_id = ? AND system_user_token != '' LIMIT 1`, bmId),
  )
  return row?.token ? new FacebookClient(row.token as string) : undefined
}

const AD_ACCOUNT_STATUS: Record<number, string> = {
  1: 'ACTIVE',
  2: 'DISABLED',
  3: 'UNSETTLED',
  7: 'PENDING_RISK_REVIEW',
  9: 'IN_GRACE_PERIOD',
  100: 'PENDING_CLOSURE',
  101: 'CLOSED',
}

// Facebook writes times as 2026-10-09T12:00:00+0000; the database holds ISO UTC
const isoTime = (value: unknown) => {
  const time = typeof value === 'string' ? Date.parse(value) : NaN
  return Number.isNaN(time) ? null : new Date(time).toISOString()
}

// Which Facebook ids already have a row. A new id gets a record id now, so the
// insert and the links that point at it can go in one batch.
async function recordIds(table: string, keyColumn: string, facebookIds: string[]) {
  const existing = await rows(sql(`SELECT id, ${keyColumn} AS fb FROM ${table} WHERE ${keyColumn} IN ${IN_LIST} ORDER BY created_at DESC`, list(facebookIds)))
  const known = new Map(existing.map((row) => [row.fb as string, row.id as string]))
  return {
    isNew: (fb: string) => !known.has(fb),
    idOf: (fb: string) => known.get(fb) ?? known.set(fb, recordId()).get(fb)!,
    find: (fb: string | undefined) => (fb ? known.get(fb) : undefined),
  }
}

// POST /profiles/{id}/sync
// Reads the profile's business managers, ad accounts, pixels and pages from
// Facebook and brings the four tables up to date. Names follow Facebook: a
// Business Manager, ad account or page renamed there is renamed here too.
//
// Each ad account gets its owner (owner_bm_id, empty for a personal account).
// An ad account is linked only to the profile's own Business Managers that hold
// it, owned or shared in by a partner; its owner is not linked unless the
// profile belongs to it too.
//
// Pixels are read from every one of those ad accounts and linked to the ad
// accounts that list them. Each pixel gets its owner the same way.
syncRouter.post('/profiles/:id/sync', async (req, res) => {
  res.json(await syncProfile(req.params.id, currentUser(res).id))
})

// The sync itself, for the route above and the weekly job (src/executor/profiles.ts).
// `actorId` is who the audit log records: the person, or null for the scheduled run.
export async function syncProfile(profileId: string, actorId: string | null) {
  const [profile] = await rows(sql('SELECT id FROM profiles WHERE id = ?', profileId))
  if (!profile) throw notFound(`Profile ${profileId}`)

  try {
    return await syncWithToken(profileId, actorId)
  } catch (error) {
    // Facebook did not answer this profile's token: staff check the profile by hand (Infrastructure page)
    await markProfileCheck(profileId)
    throw error
  }
}

// A profile whose token stops working goes to Check, unless it is already known dead
export async function markProfileCheck(profileId: string) {
  await sql(
    `UPDATE profiles SET profile_status = CASE WHEN profile_status IN ('Banned', 'Inactive') THEN profile_status ELSE 'Check' END, updated_at = ?
     WHERE id = ?`,
    nowIso(),
    profileId,
  ).run()
}

async function syncWithToken(profileId: string, actorId: string | null) {
  return withCredential(`profile:${profileId}`, async ({ client }) => {
    const now = nowIso()
    const counts = { bms: 0, pages: 0, adAccounts: 0, pixels: 0, errors: 0 }
    const log: { message: string; level: 'info' | 'success' | 'error' }[] = []
    const step = async (name: string, work: () => Promise<void>) => {
      try {
        await work()
      } catch (error) {
        counts.errors++
        log.push({ message: `${name} failed: ${(error as Error).message}`, level: 'error' })
      }
    }

    const me = await client.get('me', { fields: 'id,name' })
    // a profile marked Banned or Inactive in the Profile Hub stays that way; a sync only confirms a working one
    await sql(
      `UPDATE profiles SET profile_id = ?, profile_name = ?, token_valid = 1, updated_at = ?,
         profile_status = CASE WHEN profile_status IN ('Banned', 'Inactive') THEN profile_status ELSE 'Active' END
       WHERE id = ?`,
      me.id,
      me.name,
      now,
      profileId,
    ).run()
    log.push({ message: `Connected as ${me.name}`, level: 'info' })

    // the accounts the profile can use, and each of its business managers' own and shared lists
    const [businesses, pages, accounts] = await Promise.all([
      client.list('me/businesses', { fields: 'id,name,verification_status,permitted_roles', limit: 100 }),
      client.list('me/accounts', { fields: 'id,name,is_published,fan_count,link', limit: 100 }),
      // the profile's own links are replaced with this list, so only a whole one will do
      client.list('me/adaccounts', { fields: ACCOUNT_FIELDS, limit: 200 }, { whole: true }),
    ])
    // ...and every line of it must name an ad account, before anything is written from it
    if (accounts.some((a) => !/^\d+$/.test(fbAccountId(a)))) {
      throw new ApiError(502, 'facebook_error', 'Facebook listed an ad account without an id; the ad accounts were left as they were')
    }
    // a business manager whose lists cannot be read keeps the links it had
    const bmLists = (
      await Promise.all(
        businesses.map(async (business) => {
          try {
            const [owned, shared] = await bmAccounts(client, business.id)
            return { business, owned, shared }
          } catch (error) {
            counts.errors++
            log.push({ message: `${business.name}: could not read its ad accounts: ${(error as Error).message}`, level: 'error' })
            return undefined
          }
        }),
      )
    ).filter((read) => read !== undefined)
    // every ad account seen, once
    const allAccounts = new Map<string, FbObject>()
    for (const account of [...accounts, ...bmLists.flatMap((read) => [...read.owned, ...read.shared])]) {
      if (!allAccounts.has(fbAccountId(account))) allAccounts.set(fbAccountId(account), account)
    }
    // the business manager that listed each account, whose system user token can read its pixels
    const listedBy = new Map<string, string>()
    for (const { business, owned, shared } of bmLists) {
      for (const account of [...owned, ...shared]) if (!listedBy.has(fbAccountId(account))) listedBy.set(fbAccountId(account), business.id)
    }
    // `pixels` is undefined for an account whose list could not be read; it keeps the links it had
    const pixelReads = await Promise.all(
      [...allAccounts.keys()].map(async (fb) => {
        try {
          return { fb, pixels: await accountPixels(client, fb, listedBy.get(fb)) }
        } catch {
          return { fb, pixels: undefined }
        }
      }),
    )
    const allPixels = new Map<string, FbObject>()
    for (const { pixels } of pixelReads) for (const pixel of pixels ?? []) if (!allPixels.has(pixel.id)) allPixels.set(pixel.id, pixel)

    const bms = await recordIds('business_managers', 'bm_id', [
      ...businesses.map((b) => b.id as string),
      ...[...allAccounts.values()].flatMap((a) => (a.business?.id ? [a.business.id as string] : [])),
      ...[...allPixels.values()].flatMap((p) => (p.owner_business?.id ? [p.owner_business.id as string] : [])),
    ])

    await step('Business Managers', async () => {
      const statements = businesses.flatMap((b) => {
        const fresh = bms.isNew(b.id)
        const id = bms.idOf(b.id)
        const status = b.verification_status ?? 'Active'
        const verification = b.verification_status ?? 'not_verified'
        return [
          fresh
            ? sql(
                `INSERT INTO business_managers (id, bm_id, bm_name, bm_status, verification_status, last_synced, created_at, updated_at)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
                id, b.id, b.name, status, verification, now, now, now,
              )
            : sql(
                'UPDATE business_managers SET bm_name = ?, bm_status = ?, verification_status = ?, last_synced = ?, updated_at = ? WHERE id = ?',
                b.name, status, verification, now, now, id,
              ),
          appendLinkStatement(BM_PROFILES, id, [profileId]),
        ]
      })
      // the role this profile holds in each business (admin or employee), kept on the profile for the Primary Setup page;
      // businesses not seen this time keep what was stored
      const roles = Object.fromEntries(
        businesses.flatMap((b) => (Array.isArray(b.permitted_roles) ? [[bms.idOf(b.id), b.permitted_roles as string[]]] : [])),
      )
      if (Object.keys(roles).length) {
        statements.push(sql(`UPDATE profiles SET bm_roles = json_patch(coalesce(bm_roles, '{}'), ?) WHERE id = ?`, JSON.stringify(roles), profileId))
      }
      if (statements.length) await batch(statements)
      counts.bms = businesses.length
      log.push({ message: `Found ${businesses.length} Business Manager(s)`, level: 'success' })
    })

    const accountIds = await recordIds('ad_accounts', 'ad_acc_id', [...allAccounts.keys()])
    await step('Ad Accounts', async () => {
      // an owner the profile does not belong to is kept as a bare record, so the
      // account or pixel can name it; it is not linked to the profile or marked synced
      const owners = new Map<string, string>()
      for (const a of allAccounts.values()) if (a.business?.id) owners.set(a.business.id, a.business.name ?? '')
      for (const p of allPixels.values()) if (p.owner_business?.id) owners.set(p.owner_business.id, p.owner_business.name ?? '')
      const ownerStatements = [...owners].flatMap(([bmId, name]) => {
        if (businesses.some((b) => b.id === bmId)) return []
        if (bms.isNew(bmId)) {
          return [
            sql(
              'INSERT INTO business_managers (id, bm_id, bm_name, created_at, updated_at) VALUES (?, ?, ?, ?, ?)',
              bms.idOf(bmId), bmId, name || null, now, now,
            ),
          ]
        }
        return name ? [sql('UPDATE business_managers SET bm_name = ?, updated_at = ? WHERE id = ?', name, now, bms.idOf(bmId))] : []
      })

      const accountStatements = [...allAccounts].map(([fb, a]) => {
        const fresh = accountIds.isNew(fb)
        const id = accountIds.idOf(fb)
        const status = AD_ACCOUNT_STATUS[a.account_status] ?? 'Unknown'
        const spent = a.amount_spent === undefined ? null : Number(a.amount_spent) / 100
        const owner = bms.find(a.business?.id) ?? null
        // "Mastercard *1786"; only some logins are shown it, so a sync that sees none keeps what is stored
        const card = (a.funding_source_details?.display_string as string | undefined) ?? null
        return fresh
          ? sql(
              `INSERT INTO ad_accounts (id, ad_acc_id, ad_acc_name, ad_acc_status, currency, amount_spent, timezone, owner_bm_id, card, last_synced, created_at, updated_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
              id, fb, a.name, status, a.currency ?? null, spent, a.timezone_name ?? null, owner, card, now, now, now,
            )
          : sql(
              `UPDATE ad_accounts SET ad_acc_name = ?, ad_acc_status = ?, currency = ?, amount_spent = ?, timezone = ?, owner_bm_id = ?,
                 card = coalesce(?, card), last_synced = ?, updated_at = ? WHERE id = ?`,
              a.name, status, a.currency ?? null, spent, a.timezone_name ?? null, owner, card, now, now, id,
            )
      })

      // each business manager read is linked to exactly what Facebook lists for it
      const linkLines = bmLists.flatMap(({ business, owned, shared }) =>
        linkStatements(BM_AD_ACCOUNTS, bms.idOf(business.id), [...owned, ...shared].map((a) => accountIds.idOf(fbAccountId(a))), false),
      )

      // the profile is linked to exactly the accounts Facebook lists for its own login
      const usable = [...new Set(accounts.map((a) => accountIds.idOf(fbAccountId(a))))]
      const profileLines = linkStatements(PROFILE_AD_ACCOUNTS, profileId, usable, false)

      const statements = [...ownerStatements, ...accountStatements, ...linkLines, ...profileLines]
      if (statements.length) await batch(statements)
      counts.adAccounts = allAccounts.size
      log.push({ message: `Found ${allAccounts.size} Ad Account(s), ${accounts.length} of them usable by this profile`, level: 'success' })
      for (const { business, owned, shared } of bmLists) {
        log.push({ message: `${business.name}: ${owned.length} owned, ${shared.length} shared by partners`, level: 'info' })
      }
    })

    await step('Pixels', async () => {
      const pixelIds = await recordIds('pixels', 'pixel_id', [...allPixels.keys()])
      const pixelStatements = [...allPixels.values()].map((pixel) => {
        const fresh = pixelIds.isNew(pixel.id)
        const id = pixelIds.idOf(pixel.id)
        // Facebook leaves the owner out when the profile may not see it; the one stored then stays
        const owner = bms.find(pixel.owner_business?.id) ?? null
        const fired = isoTime(pixel.last_fired_time)
        // Facebook's own flag: a pixel it will no longer let ads use
        const available = pixel.is_unavailable ? 'No' : 'Yes'
        return fresh
          ? sql(
              `INSERT INTO pixels (id, pixel_id, pixel_name, last_fired_time, available, owner_bm_id, last_synced, created_at, updated_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
              id, pixel.id, pixel.name ?? null, fired, available, owner, now, now, now,
            )
          : sql(
              `UPDATE pixels SET pixel_name = coalesce(?, pixel_name), last_fired_time = ?, available = ?,
                 owner_bm_id = coalesce(?, owner_bm_id), last_synced = ?, updated_at = ? WHERE id = ?`,
              pixel.name ?? null, fired, available, owner, now, now, id,
            )
      })
      // each ad account read is linked to exactly the pixels Facebook lists for it
      const read = pixelReads.filter((r) => r.pixels !== undefined)
      const linkLines = read.flatMap(({ fb, pixels }) =>
        linkStatements(ACCOUNT_PIXELS, accountIds.idOf(fb), pixels!.map((p) => pixelIds.idOf(p.id)), false),
      )
      const statements = [...pixelStatements, ...linkLines]
      if (statements.length) await batch(statements)
      counts.pixels = allPixels.size
      log.push({ message: `Found ${allPixels.size} Pixel(s) on ${read.length} ad account(s)`, level: 'success' })
      const unread = pixelReads.length - read.length
      if (unread) log.push({ message: `The pixels of ${unread} ad account(s) could not be read; their links were kept`, level: 'info' })
    })

    await step('Pages', async () => {
      const pageIds = await recordIds('pages', 'page_id', pages.map((p) => p.id as string))
      const statements = pages.flatMap((p) => {
        const fresh = pageIds.isNew(p.id)
        const id = pageIds.idOf(p.id)
        const published = p.is_published ? 'Published' : 'Unpublished'
        return [
          fresh
            ? sql(
                `INSERT INTO pages (id, page_id, page_name, published, fan_count, page_link, last_synced, created_at, updated_at)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
                id, p.id, p.name, published, p.fan_count ?? null, p.link ?? null, now, now, now,
              )
            : sql(
                'UPDATE pages SET page_name = ?, published = ?, fan_count = ?, page_link = ?, last_synced = ?, updated_at = ? WHERE id = ?',
                p.name, published, p.fan_count ?? null, p.link ?? null, now, now, id,
              ),
          appendLinkStatement(PAGE_PROFILES, id, [profileId]),
        ]
      })
      if (statements.length) await batch(statements)
      counts.pages = pages.length
      log.push({ message: `Found ${pages.length} Page(s)`, level: 'success' })
    })

    await batch([
      sql('UPDATE profiles SET last_sync = ?, updated_at = ? WHERE id = ?', now, now, profileId),
      auditStatement(now, actorId, 'facebook_sync', 'profiles', profileId, counts),
    ])

    // Last, after everything the sync has always done is saved: the campaigns on every account that is not gone
    // (what runs there decides where the Ad Accounts page files it). An account whose list could not be read, or
    // was not whole, keeps what was stored with the time it was stored; this profile may simply not be allowed
    // to read it, so that is not an error of the sync. The page shows each account's own "last checked".
    await step('Campaigns', async () => {
      const reads = await Promise.all(
        [...allAccounts]
          .filter(([, account]) => !GONE.has(Number(account.account_status)))
          .map(async ([fb]) => {
            try {
              return { fb, campaigns: (await accountCampaigns(client, fb, listedBy.get(fb))).map(campaignNote) }
            } catch {
              return { fb, campaigns: undefined }
            }
          }),
      )
      const read = reads.filter((r) => r.campaigns !== undefined)
      const statements = read.map(({ fb, campaigns }) =>
        sql('UPDATE ad_accounts SET campaigns = ?, campaigns_synced = ? WHERE id = ?', JSON.stringify(campaigns), now, accountIds.idOf(fb)),
      )
      if (statements.length) await batch(statements)
      const running = read.reduce((sum, r) => sum + r.campaigns!.filter((c) => c.status === 'ACTIVE').length, 0)
      log.push({ message: `Read the campaigns of ${read.length} ad account(s): ${running} switched on`, level: 'success' })
      const unread = reads.length - read.length
      if (unread) log.push({ message: `The campaigns of ${unread} ad account(s) could not be read with this profile; what was stored was kept`, level: 'info' })
    })
    log.push({
      message: counts.errors ? `Sync finished with ${counts.errors} error(s)` : 'Sync complete',
      level: counts.errors ? 'error' : 'success',
    })
    return { counts, log }
  })
}

// One look at Facebook for one ad account and one business: is it shared, is a request waiting? When it is
// shared the link is written the way a sync would write it, so every screen shows it. Nothing is changed on
// Facebook. `profileIds` are the page's suggestion of who can see the account (the profile that owns a personal
// account is not stored anywhere); the owning business's and the receiving business's profiles are added here.
syncRouter.post('/shares/check', async (req, res) => {
  const { adAccountId, bmId } = req.body ?? {}
  const hints = Array.isArray(req.body?.profileIds) ? (req.body.profileIds as unknown[]).filter((id): id is string => typeof id === 'string' && /^rec[A-Za-z0-9]{14}$/.test(id)).slice(0, 6) : []
  const [account] = await rows(sql('SELECT ad_acc_id, owner_bm_id FROM ad_accounts WHERE id = ?', String(adAccountId)))
  if (!account) throw notFound(`Ad account ${adAccountId}`)
  const [bm] = await rows(sql('SELECT bm_id FROM business_managers WHERE id = ?', String(bmId)))
  if (!bm) throw notFound(`Business Manager ${bmId}`)

  const tokensIn = async (bmRecordId: string) =>
    (
      await rows(
        sql(
          `SELECT p.permanent_token AS token FROM profile_business_managers j JOIN profiles p ON p.id = j.profile_id
           WHERE j.business_manager_id = ? AND p.permanent_token IS NOT NULL AND p.permanent_token != ''
             AND coalesce(p.profile_status, '') NOT IN ('Banned', 'Inactive')
           ORDER BY j.position_in_business_manager`,
          bmRecordId,
        ),
      )
    ).map((row) => row.token as string)
  const hinted = hints.length
    ? (
        await rows(
          sql(
            `SELECT permanent_token AS token FROM profiles WHERE id IN (SELECT value FROM json_each(?))
               AND permanent_token IS NOT NULL AND permanent_token != ''`,
            JSON.stringify(hints),
          ),
        )
      ).map((row) => row.token as string)
    : []
  const owners = account.owner_bm_id ? await tokensIn(account.owner_bm_id as string) : []
  const clients = (tokens: string[], most: number) => [...new Set(tokens)].slice(0, most).map((token) => new FacebookClient(token))

  const result = await checkShare(clients([...hinted, ...owners], 4), clients(await tokensIn(String(bmId)), 2), String(account.ad_acc_id), String(bm.bm_id))
  if (result.state === 'connected') await batch([appendLinkStatement(BM_AD_ACCOUNTS, String(bmId), [String(adAccountId)])])
  res.json(result)
})

// One look at Facebook for one profile and one business: is the profile in it, or is its invite still waiting?
// When it is in, the link and its role are written the way a sync would write them. Nothing changes on Facebook.
syncRouter.post('/members/check', async (req, res) => {
  const { profileId, bmId } = req.body ?? {}
  const [profile] = await rows(sql('SELECT permanent_token AS token, profile_email AS email FROM profiles WHERE id = ?', String(profileId)))
  if (!profile) throw notFound(`Profile ${profileId}`)
  const [bm] = await rows(sql('SELECT bm_id FROM business_managers WHERE id = ?', String(bmId)))
  if (!bm) throw notFound(`Business Manager ${bmId}`)
  // admins to ask about a waiting invite: the business's other linked profiles that have a token
  const others = await rows(
    sql(
      `SELECT p.permanent_token AS token FROM profile_business_managers j JOIN profiles p ON p.id = j.profile_id
       WHERE j.business_manager_id = ? AND p.id != ? AND p.permanent_token IS NOT NULL AND p.permanent_token != ''
         AND coalesce(p.profile_status, '') NOT IN ('Banned', 'Inactive')
       ORDER BY j.position_in_business_manager LIMIT 3`,
      String(bmId),
      String(profileId),
    ),
  )
  const result = await checkMember(
    profile.token ? new FacebookClient(profile.token as string) : undefined,
    others.map((row) => new FacebookClient(row.token as string)),
    String(bm.bm_id),
    String(profile.email ?? ''),
  )
  if (result.state === 'connected') {
    await batch([
      appendLinkStatement(BM_PROFILES, String(bmId), [String(profileId)]),
      sql(`UPDATE profiles SET bm_roles = json_patch(coalesce(bm_roles, '{}'), ?) WHERE id = ?`, JSON.stringify({ [String(bmId)]: result.roles ?? [] }), String(profileId)),
    ])
  }
  res.json({ state: result.state, calls: result.calls, detail: result.detail })
})

// `dryRun` must be a real true or false. Anything else (the text "true", 1) is refused: it must never fall
// through to a live write (review 2026-12-24).
function isDryRun(body: unknown): boolean {
  const value = (body as { dryRun?: unknown } | undefined)?.dryRun
  if (value === undefined || value === false) return false
  if (value === true) return true
  throw invalid('dryRun must be true or false', 'dryRun')
}

// a business as the share functions want it, and an admin login for it (asked once per business per request)
const asBm = (row: Record<string, unknown>): Bm => ({ id: String(row.id), fbId: String(row.bm_id), name: String(row.bm_name ?? row.bm_id) })
function admins() {
  const found = new Map<string, Promise<FacebookClient | typeof UNREAD | undefined>>()
  return (bm: Bm) => {
    // a lookup that could not be made is passed on as such, never as "no admin"
    if (!found.has(bm.id)) found.set(bm.id, adminLookup(bm.id, bm.fbId).then((lookup) => lookup.client ?? (lookup.unread ? UNREAD : undefined)))
    return found.get(bm.id)!
  }
}

// A pixel onto an ad account, really sent to Facebook (it is a share our app may make). `bmIds` is the page's
// order of preference among the account's businesses (the setup's own first). `dryRun` only says what it would do.
syncRouter.post('/pixels/share', async (req, res) => {
  const dryRun = isDryRun(req.body)
  const { pixelId, adAccountId } = req.body ?? {}
  const prefer = Array.isArray(req.body?.bmIds) ? (req.body.bmIds as unknown[]).map(String) : []
  const [pixel] = await rows(sql('SELECT pixel_id, owner_bm_id FROM pixels WHERE id = ?', String(pixelId)))
  if (!pixel) throw notFound(`Pixel ${pixelId}`)
  const [account] = await rows(sql('SELECT ad_acc_id, owner_bm_id FROM ad_accounts WHERE id = ?', String(adAccountId)))
  if (!account) throw notFound(`Ad account ${adAccountId}`)
  const [owner] = pixel.owner_bm_id ? await rows(sql('SELECT id, bm_id, bm_name FROM business_managers WHERE id = ?', pixel.owner_bm_id)) : []
  const bms = (
    await rows(
      sql(
        `SELECT b.id, b.bm_id, b.bm_name FROM business_managers b
         WHERE (b.id = ?1 OR b.id IN (SELECT business_manager_id FROM business_manager_ad_accounts WHERE ad_account_id = ?2))
           AND coalesce(b.manual_status, '') != 'Dead' AND b.bm_id IS NOT NULL`,
        account.owner_bm_id ?? '',
        String(adAccountId),
      ),
    )
  ).map(asBm)
  const rank = (bm: Bm) => (prefer.includes(bm.id) ? prefer.indexOf(bm.id) : prefer.length)
  bms.sort((a, b) => rank(a) - rank(b))
  const result = await sharePixel(admins(), String(pixel.pixel_id), owner ? asBm(owner) : undefined, String(account.ad_acc_id), bms, dryRun)
  if (result.state === 'connected' && !dryRun) {
    await batch([
      appendLinkStatement(ACCOUNT_PIXELS, String(adAccountId), [String(pixelId)]),
      auditStatement(nowIso(), currentUser(res).id, 'facebook_pixel_share', 'ad_accounts', String(adAccountId)),
    ])
  }
  res.json(result)
})

// A page to a profile, really sent to Facebook: assigned inside a business that holds the page and that the
// profile is already in.
syncRouter.post('/pages/share', async (req, res) => {
  const dryRun = isDryRun(req.body)
  const { pageId, profileId } = req.body ?? {}
  const prefer = Array.isArray(req.body?.bmIds) ? (req.body.bmIds as unknown[]).map(String) : []
  const [page] = await rows(sql('SELECT page_id FROM pages WHERE id = ?', String(pageId)))
  if (!page) throw notFound(`Page ${pageId}`)
  const [profile] = await rows(sql('SELECT profile_name, profile_email, profile_id, permanent_token AS token FROM profiles WHERE id = ?', String(profileId)))
  if (!profile) throw notFound(`Profile ${profileId}`)
  const bms = (
    await rows(
      sql(
        `SELECT b.id, b.bm_id, b.bm_name FROM profile_business_managers j JOIN business_managers b ON b.id = j.business_manager_id
         WHERE j.profile_id = ? AND coalesce(b.manual_status, '') != 'Dead' AND b.bm_id IS NOT NULL`,
        String(profileId),
      ),
    )
  ).map(asBm)
  const rank = (bm: Bm) => (prefer.includes(bm.id) ? prefer.indexOf(bm.id) : prefer.length)
  bms.sort((a, b) => rank(a) - rank(b))
  const result = await sharePage(
    admins(),
    String(page.page_id),
    { name: String(profile.profile_name ?? ''), email: String(profile.profile_email ?? ''), fbId: String(profile.profile_id ?? '') },
    bms,
    dryRun,
    // the profile's own login says exactly who it is inside each business
    profile.token ? new FacebookClient(profile.token as string) : undefined,
  )
  if (result.state === 'connected' && !dryRun) {
    await batch([
      appendLinkStatement(PAGE_PROFILES, String(pageId), [String(profileId)]),
      auditStatement(nowIso(), currentUser(res).id, 'facebook_page_share', 'pages', String(pageId)),
    ])
  }
  res.json(result)
})
