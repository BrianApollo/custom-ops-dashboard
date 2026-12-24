import { assignToSystemUser } from './assign'
import { markProfileCheck } from './sync'
import { Router } from 'express'
import { currentUser } from '../auth/session'
import { auditStatement } from '../lib/audit'
import { batch, nowIso, rows, sql } from '../lib/d1'
import { ApiError, invalid, notFound } from '../lib/errors'
import { exchangeCode, exchangeToken, FacebookClient, facebookConfig, type FbObject, inspectToken, TOKEN_INVALID } from '../lib/facebook'
import { recordId } from '../lib/ids'

// Connecting a Facebook login and looking after the stored tokens. A token
// comes in from the browser in two places only (connect, and pasting a system
// user token) and never goes back out.
export const tokensRouter = Router()

const DAY_MS = 86_400_000
const day = (ms: number) => new Date(ms).toISOString().slice(0, 10)

const SYSTEM_USER_SCOPE = 'business_management,ads_management,ads_read,pages_read_engagement,pages_manage_metadata'

// the app id is public; the login popup needs it
tokensRouter.get('/config', (_req, res) => {
  res.json(facebookConfig())
})

// Takes the short-lived token from the login popup, swaps it for a long-lived
// one and stores it on the matching profile, creating the profile if needed
tokensRouter.post('/connect', async (req, res) => {
  const shortLived = req.body?.shortLivedToken
  if (typeof shortLived !== 'string' || !shortLived) throw invalid('shortLivedToken is required', 'shortLivedToken')

  const { token, expiresIn } = await exchangeToken(shortLived)
  const me = await new FacebookClient(token).get('me', { fields: 'id,name' })
  const info = await inspectToken(token)
  const expiresOn = day(info.dataAccessExpiresAt ? info.dataAccessExpiresAt * 1000 : Date.now() + expiresIn * 1000)

  const now = nowIso()
  // a profile added from a supplier line in the Profile Hub is found by the UID it arrived with
  const [existing] = await rows(
    sql(
      `SELECT id FROM profiles WHERE profile_id = ?1 OR profile_fb_uid = ?1 OR uid = ?1 OR profile_name = ?2
       ORDER BY (profile_id = ?1 OR profile_fb_uid = ?1 OR uid = ?1) DESC, created_at LIMIT 1`,
      me.id,
      me.name,
    ),
  )
  const profileId = (existing?.id as string | undefined) ?? recordId()
  await batch([
    existing
      ? sql(
          `UPDATE profiles SET profile_name = ?, profile_id = ?, permanent_token = ?, permanent_token_end_date = ?,
             profile_status = CASE WHEN profile_status IN ('Banned', 'Inactive') THEN profile_status ELSE 'Active' END,
             token_valid = 1, last_sync = ?, updated_at = ? WHERE id = ?`,
          me.name,
          me.id,
          token,
          expiresOn,
          now,
          now,
          profileId,
        )
      : sql(
          `INSERT INTO profiles (id, profile_name, profile_id, permanent_token, permanent_token_end_date,
             profile_status, token_valid, last_sync, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, 'Active', 1, ?, ?, ?)`,
          profileId,
          me.name,
          me.id,
          token,
          expiresOn,
          now,
          now,
          now,
        ),
    auditStatement(now, currentUser(res).id, 'facebook_connect', 'profiles', profileId),
  ])
  res.json({ profileId, fbUserId: me.id, name: me.name, tokenExpiresOn: expiresOn, created: !existing })
})

// Takes the code from the system user login popup (a Facebook Login for
// Business configuration of the system-user kind). Facebook has already made
// a system user for the app inside the business portfolio the admin chose;
// the code is swapped for that user's token, which is stored on the matching
// Business Manager, creating the row if needed. Nothing is created in the
// business portfolio by hand, so there is no app to add to a system user.
tokensRouter.post('/connect-system-user', async (req, res) => {
  const code = req.body?.code
  if (typeof code !== 'string' || !code) throw invalid('code is required', 'code')

  const { token } = await exchangeCode(code)
  const info = await inspectToken(token)
  if (!info.isValid) throw new ApiError(502, 'facebook_error', 'Facebook handed back a token it does not accept')
  const client = new FacebookClient(token)
  // a Business Integration System User names its business portfolio itself
  const me = await client.get('me', { fields: 'id,name,client_business_id' })

  // the one business portfolio the system user belongs to. Asked for in three
  // ways: the client_business_id above, then the businesses the token may list,
  // then the business its business_management permission was narrowed to
  const bmIds = [
    me.client_business_id as string | undefined,
    ...(await client.list('me/businesses', { fields: 'id', limit: 100 }).catch(() => [])).map((b) => String(b.id)),
    ...(info.granularScopes.find((s) => s.scope === 'business_management')?.target_ids ?? []),
  ].filter((id): id is string => Boolean(id))
  let business: FbObject | undefined
  if (bmIds[0]) {
    // the details are a courtesy; the id alone is enough to store the token
    business = await client.get(bmIds[0], { fields: 'id,name,verification_status' }).catch(() => ({ id: bmIds[0] }))
  }
  if (!business) throw new ApiError(502, 'facebook_error', 'Facebook did not say which business portfolio the system user belongs to')

  const bmId = String(business.id)
  const bmName = String(business.name ?? bmId)
  const verification = (business.verification_status as string | undefined) ?? 'not_verified'
  const expiresOn = info.expiresAt ? day(info.expiresAt * 1000) : null

  const now = nowIso()
  const [existing] = await rows(sql('SELECT id FROM business_managers WHERE bm_id = ? ORDER BY created_at LIMIT 1', bmId))
  const bmRecordId = (existing?.id as string | undefined) ?? recordId()
  await batch([
    existing
      ? sql(
          `UPDATE business_managers SET bm_name = ?, system_user_id = ?, system_user_token = ?, system_user_created = ?, updated_at = ?
           WHERE id = ?`,
          bmName,
          me.id,
          token,
          now,
          now,
          bmRecordId,
        )
      : sql(
          `INSERT INTO business_managers (id, bm_id, bm_name, bm_status, verification_status, system_user_id, system_user_token,
             system_user_created, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          bmRecordId,
          bmId,
          bmName,
          business.verification_status ?? 'Active',
          verification,
          me.id,
          token,
          now,
          now,
          now,
        ),
    auditStatement(now, currentUser(res).id, 'facebook_system_user_connect', 'business_managers', bmRecordId),
  ])
  res.json({
    bmRecordId,
    bmId,
    bmName,
    systemUserId: me.id,
    systemUserName: me.name,
    tokenExpiresOn: expiresOn,
    scopes: info.scopes,
    created: !existing,
  })
})

async function storedToken(table: 'profiles' | 'business_managers', id: string) {
  const column = table === 'profiles' ? 'permanent_token' : 'system_user_token'
  const [row] = await rows(sql(`SELECT ${column} AS token FROM ${table} WHERE id = ?`, id))
  const label = table === 'profiles' ? `Profile ${id}` : `Business Manager ${id}`
  if (!row) throw notFound(label)
  if (!row.token) throw new ApiError(409, 'facebook_token_missing', `${label} has no Facebook token stored`)
  return row.token as string
}

tokensRouter.post('/profiles/:id/token/validate', async (req, res) => {
  const info = await inspectToken(await storedToken('profiles', req.params.id))
  const expiry = info.dataAccessExpiresAt ?? info.expiresAt
  const expiresOn = expiry ? day(expiry * 1000) : null
  await sql(
    `UPDATE profiles SET token_valid = ?, permanent_token_end_date = coalesce(?, permanent_token_end_date), updated_at = ?
     WHERE id = ?`,
    info.isValid ? 1 : 0,
    expiresOn,
    nowIso(),
    req.params.id,
  ).run()
  res.json({ isValid: info.isValid, expiresOn, scopes: info.scopes, fbUserId: info.userId })
})

// Trades the stored token for a fresh long-lived one
tokensRouter.post('/profiles/:id/token/refresh', async (req, res) => {
  res.json(await refreshProfileToken(req.params.id, currentUser(res).id))
})

// For the route above and the monthly job (src/executor/profiles.ts). The new
// token is inspected, and the date stored is the earlier of the two Facebook
// gives: when the token itself expires, and when its access to data does (90
// days after the person last logged in to the app, which an exchange does not
// move). A token Facebook rejects is marked invalid.
export async function refreshProfileToken(profileId: string, actorId: string | null) {
  let exchanged: Awaited<ReturnType<typeof exchangeToken>>
  try {
    exchanged = await exchangeToken(await storedToken('profiles', profileId))
  } catch (error) {
    if (error instanceof ApiError && error.code === TOKEN_INVALID) {
      await sql('UPDATE profiles SET token_valid = 0, updated_at = ? WHERE id = ?', nowIso(), profileId).run()
      await markProfileCheck(profileId)
    }
    throw error
  }
  const { token, expiresIn } = exchanged
  const info = await inspectToken(token)
  const ends = [info.expiresAt, info.dataAccessExpiresAt].flatMap((at) => (at ? [at * 1000] : []))
  const endsAt = ends.length ? Math.min(...ends) : Date.now() + expiresIn * 1000
  const expiresOn = day(endsAt)
  const now = nowIso()
  await batch([
    sql(
      'UPDATE profiles SET permanent_token = ?, permanent_token_end_date = ?, token_valid = ?, updated_at = ? WHERE id = ?',
      token,
      expiresOn,
      info.isValid ? 1 : 0,
      now,
      profileId,
    ),
    auditStatement(now, actorId, 'facebook_token_refresh', 'profiles', profileId, { expiresOn }),
  ])
  return { expiresOn, daysLeft: Math.floor((endsAt - Date.now()) / DAY_MS), isValid: info.isValid }
}

// Asks Facebook who the token belongs to. Writes nothing.
tokensRouter.get('/profiles/:id/token/check', async (req, res) => {
  const token = await storedToken('profiles', req.params.id)
  try {
    const me = await new FacebookClient(token).get('me', { fields: 'id,name' })
    res.json({ valid: true, name: me.name, fbUserId: me.id, error: null })
  } catch (error) {
    res.json({ valid: false, name: null, fbUserId: null, error: (error as Error).message })
  }
})

tokensRouter.post('/business-managers/:id/system-user-token/validate', async (req, res) => {
  const info = await inspectToken(await storedToken('business_managers', req.params.id))
  res.json({ isValid: info.isValid })
})

// Shows an admin the stored system user token, for use outside the dashboard.
// The only place a token goes back out; every look is written to the audit log.
tokensRouter.get('/business-managers/:id/system-user-token', async (req, res) => {
  const token = await storedToken('business_managers', req.params.id)
  await auditStatement(nowIso(), currentUser(res).id, 'facebook_system_user_token_reveal', 'business_managers', req.params.id).run()
  res.json({ token })
})

// Saves a system user token pasted in by an admin, after Facebook confirms it
tokensRouter.put('/business-managers/:id/system-user-token', async (req, res) => {
  const token = req.body?.token
  if (typeof token !== 'string' || !token.trim()) throw invalid('token is required', 'token')
  const [bm] = await rows(sql('SELECT id FROM business_managers WHERE id = ?', req.params.id))
  if (!bm) throw notFound(`Business Manager ${req.params.id}`)
  if (!(await inspectToken(token.trim())).isValid) throw invalid('Facebook says this token is not valid', 'token')

  const now = nowIso()
  await batch([
    sql(
      'UPDATE business_managers SET system_user_token = ?, system_user_created = ?, updated_at = ? WHERE id = ?',
      token.trim(),
      now,
      now,
      req.params.id,
    ),
    auditStatement(now, currentUser(res).id, 'facebook_system_user_token_set', 'business_managers', req.params.id),
  ])
  res.json({ saved: true })
})

// Creates (or finds) the business manager's system user and a token for it.
// The outcomes an admin has to act on come back as a `result`, not as an error.
// A linked profile with a token that Facebook says is an admin of the business: the only kind of login that
// may create a system user or hand it assets (the system user's own token may not assign to itself).
export async function adminClient(bmRecordId: string, fbBmId: string) {
  return (await adminLookup(bmRecordId, fbBmId)).client
}

// The same, and it also says when the question could not be asked: `unread` is true when no admin was found AND
// a profile's login could not be checked just now (anything but a token Facebook has ended, which is a plain
// "not an admin login"). The shares must not read that as "we have no admin there" (review 2026-12-24).
export async function adminLookup(bmRecordId: string, fbBmId: string): Promise<{ client?: FacebookClient; unread: boolean }> {
  let unread = false
  const profiles = await rows(
    sql(
      `SELECT p.permanent_token AS token FROM profile_business_managers j JOIN profiles p ON p.id = j.profile_id
       WHERE j.business_manager_id = ? AND p.permanent_token IS NOT NULL AND p.permanent_token != ''
       ORDER BY j.position_in_business_manager`,
      bmRecordId,
    ),
  )
  for (const profile of profiles) {
    const client = new FacebookClient(profile.token as string)
    const businesses = await client.list('me/businesses', { fields: 'id,permitted_roles', limit: 100 }).catch((error) => {
      if (!(error instanceof ApiError && error.code === TOKEN_INVALID)) unread = true
      return [] as FbObject[]
    })
    if (businesses.some((b) => b.id === fbBmId && (b.permitted_roles ?? []).includes('ADMIN'))) return { client, unread: false }
  }
  return { unread }
}

tokensRouter.post('/business-managers/:id/system-user-token/generate', async (req, res) => {
  const [bm] = await rows(sql('SELECT bm_id, bm_name, system_user_id FROM business_managers WHERE id = ?', req.params.id))
  if (!bm) throw notFound(`Business Manager ${req.params.id}`)
  const done = (result: string, message: string, systemUserId: string | null = null, systemUserName: string | null = null) =>
    res.json({ result, systemUserId, systemUserName, message })

  // 1. a linked profile that is an admin of this business manager
  const admin = await adminClient(req.params.id, bm.bm_id as string)
  if (!admin) return done('no_admin_profile', 'No linked profile with a token is an admin of this Business Manager.')

  try {
    // 2. the system user: an existing one, the saved one, or a new one
    const existing = await admin.list(`${bm.bm_id}/system_users`, { fields: 'id,name,role' })
    const chosen = existing.find((u) => String(u.name).includes('Dashboard Bot')) ?? existing[0]
    let systemUserId = (chosen?.id as string | undefined) ?? (bm.system_user_id as string | null)
    let systemUserName = (chosen?.name as string | undefined) ?? null
    if (!systemUserId) {
      systemUserName = `Dashboard Bot - ${bm.bm_name}`
      try {
        systemUserId = (await admin.post(`${bm.bm_id}/system_users`, { name: systemUserName, role: 'ADMIN' })).id as string
      } catch (error) {
        return done('cannot_create_system_user', (error as Error).message)
      }
    }

    // 3. its token
    let token: string
    try {
      const created = await admin.post(`${systemUserId}/access_tokens`, {
        business_app: facebookConfig().appId,
        scope: SYSTEM_USER_SCOPE,
      })
      token = created.access_token as string
    } catch (error) {
      const message = (error as Error).message
      const code = String((error as ApiError).extra?.facebook ? ((error as ApiError).extra.facebook as { code?: number }).code : '')
      // the app has not been added to this business manager
      return code === '3953' || message.includes('3953') || message.includes('does not belong to the business')
        ? done('app_not_in_business', message, systemUserId, systemUserName)
        : done('error', message, systemUserId, systemUserName)
    }

    const now = nowIso()
    await batch([
      sql(
        `UPDATE business_managers SET system_user_id = ?, system_user_token = ?, system_user_created = ?, updated_at = ?
         WHERE id = ?`,
        systemUserId,
        token,
        now,
        now,
        req.params.id,
      ),
      auditStatement(now, currentUser(res).id, 'facebook_system_user_token_generate', 'business_managers', req.params.id),
    ])
    done('success', 'System user token saved.', systemUserId, systemUserName)
  } catch (error) {
    done('error', (error as Error).message)
  }
})

// Gives the business's system user access to every ad account, page and pixel the business holds (its own and
// the ones shared with it). Only adds access; nothing is removed, and no ownership is claimed. Sent as a
// linked admin profile, because a system user cannot assign to itself. `dryRun` only reports what it would do.
tokensRouter.post('/business-managers/:id/system-user/assign', async (req, res) => {
  // checked before anything else is read: a real true or false only: the text "true" must never fall through to a live write (review 2026-12-24)
  if (req.body?.dryRun !== undefined && typeof req.body.dryRun !== 'boolean') throw invalid('dryRun must be true or false', 'dryRun')
  const [bm] = await rows(sql('SELECT bm_id, bm_name, system_user_id FROM business_managers WHERE id = ?', req.params.id))
  if (!bm) throw notFound(`Business Manager ${req.params.id}`)
  const dryRun = req.body?.dryRun === true
  const failed: { kind: string; name: string; message: string }[] = []
  const done = (result: string, message: string, assigned = 0, already = 0) => res.json({ result, message, assigned, already, failed, dryRun })

  const systemUserId = bm.system_user_id as string | null
  if (!systemUserId) return done('no_system_user', 'This Business Manager has no system user yet.')
  const admin = await adminClient(req.params.id, bm.bm_id as string)
  if (!admin) return done('no_admin_profile', 'No linked profile with a token is an admin of this Business Manager.')

  let assigned = 0
  let already = 0
  try {
    const outcome = await assignToSystemUser(admin, bm.bm_id as string, systemUserId, dryRun)
    assigned = outcome.assigned
    already = outcome.already
    failed.push(...outcome.failed)
  } catch (error) {
    return done('error', (error as Error).message, assigned, already)
  }
  if (!dryRun && assigned) {
    await auditStatement(nowIso(), currentUser(res).id, 'facebook_system_user_assign', 'business_managers', req.params.id).run()
  }
  done('success', dryRun ? `Would add ${assigned}; ${already} already there.` : `Added ${assigned}; ${already} already there.`, assigned, already)
})
