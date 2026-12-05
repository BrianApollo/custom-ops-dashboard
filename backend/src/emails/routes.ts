import { Router, type Request } from 'express'
import { currentUser } from '../auth/session'
import { auditStatement } from '../lib/audit'
import { batch, nowIso, sql } from '../lib/d1'
import { badRequest, forbidden } from '../lib/errors'
import { recordId } from '../lib/ids'
import { isAdmin } from '../permissions'
import { decrypt, encrypt, readState, signState } from './crypto'
import { allMailboxes, forgetToken, oneMailbox, PROVIDERS, publicMailbox, upstream, withToken } from './mailboxes'
import type { ProviderId } from './provider'

// The Emails page: every connected Outlook and Gmail mailbox in one inbox.
// Emails are read from Microsoft or Google at the moment they are shown and
// are never stored here; only the mailbox logins are (src/emails/mailboxes.ts).

// emails fetched per mailbox per request
const PAGE_SIZE = 30

const isProvider = (value: unknown): value is ProviderId => value === 'microsoft' || value === 'google'
const param = (req: Request, name: string) => (typeof req.query[name] === 'string' ? (req.query[name] as string) : '')

// The sign-in page sends the browser back to the same address the dashboard is on
const callbackUrl = (req: Request, provider: ProviderId) => {
  const host = req.get('host') ?? ''
  return `${host.startsWith('localhost') ? 'http' : 'https'}://${host}/api/v1/emails/oauth/${provider}/callback`
}

// ---------------------------------------------------------------- sign-in return

// Mounted before the session check: the browser arrives here from Microsoft or
// Google, and the session cookie (SameSite=Strict) does not travel with it. The
// signed `state`, which only an admin can obtain, stands in for the session.
export const emailsOAuthRouter = Router()

// GET /emails/oauth/{provider}/callback
emailsOAuthRouter.get('/emails/oauth/:provider/callback', async (req, res) => {
  const name = req.params.provider
  const state = await readState(req.query.state)
  // a sign-in started from a profile goes back to that profile
  const back = (key: string, value: string, extra: Record<string, string> = {}) =>
    res.redirect(state?.profile ? `/profile-hub?${new URLSearchParams({ profile: state.profile, [key]: value, ...extra })}` : `/emails?${new URLSearchParams({ [key]: value })}`)
  if (!isProvider(name) || !state || state.provider !== name) return back('connect_error', 'That sign-in link expired. Add the mailbox again.')
  if (param(req, 'error')) return back('connect_error', param(req, 'error_description') || param(req, 'error'))
  const code = param(req, 'code')
  if (!code) return back('connect_error', 'The sign-in did not finish. Add the mailbox again.')

  const provider = PROVIDERS[name]
  try {
    const tokens = await provider.exchange(code, callbackUrl(req, name))
    if (!tokens.refresh_token) {
      throw new Error(`${provider.label} did not give a long-lived login. Remove this dashboard's access inside the mailbox, then add it again.`)
    }
    const who = await provider.profile(tokens.access_token)
    if (!who.email) throw new Error("Could not read the mailbox's address")
    const at = nowIso()
    // connecting a mailbox that is already here renews its login
    await batch([
      sql(
        `INSERT INTO mailboxes (id, provider, email, name, refresh_enc, access_enc, access_expires, status, created_at, refreshed_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'ok', ?, ?)
         ON CONFLICT (provider, email) DO UPDATE SET
           name = excluded.name, refresh_enc = excluded.refresh_enc, access_enc = excluded.access_enc,
           access_expires = excluded.access_expires, status = 'ok', last_error = NULL, refreshed_at = excluded.refreshed_at`,
        recordId(),
        name,
        who.email,
        who.name || null,
        await encrypt(tokens.refresh_token),
        await encrypt(tokens.access_token),
        Math.floor(Date.now() / 1000) + (tokens.expires_in ?? 3600),
        at,
        at,
      ),
      auditStatement(at, state.user, 'emails.connect', 'mailboxes', null, { provider: name, email: who.email }),
    ])
    // signing in to a different mailbox than the profile's still connects it; the profile page says so
    const other = state.hint && state.hint.toLowerCase() !== who.email.toLowerCase()
    return back('connected', who.email, other ? { expected: state.hint } : {})
  } catch (err) {
    return back('connect_error', (err as Error).message)
  }
})

// ---------------------------------------------------------------- the page's API

export const emailsRouter = Router()

// mailboxes hold Facebook login codes and password resets
emailsRouter.use('/emails', (_req, res, next) => {
  if (!isAdmin(currentUser(res).role)) throw forbidden()
  next()
})

// GET /emails/mailboxes: the connected mailboxes, and which kinds can be added
emailsRouter.get('/emails/mailboxes', async (_req, res) => {
  res.json({
    mailboxes: (await allMailboxes()).map(publicMailbox),
    providers: Object.entries(PROVIDERS).map(([id, provider]) => ({ id, label: provider.label, ready: provider.configured() })),
  })
})

// GET /emails/messages?mailbox=&q=&before=: newest emails across the chosen
// mailbox, or all of them. `before` (unix seconds) pages back in time.
emailsRouter.get('/emails/messages', async (req, res) => {
  const only = param(req, 'mailbox')
  const q = param(req, 'q').trim().slice(0, 200)
  const before = Number.parseInt(param(req, 'before'), 10) || 0

  const mailboxes = await allMailboxes()
  const failed: { email: string; error: string }[] = []
  const perMailbox = await Promise.all(
    mailboxes
      .filter((mailbox) => mailbox.status === 'ok' && (!only || mailbox.id === only))
      .map(async (mailbox) => {
        try {
          // one second later than asked, so an email sharing the last one's second is not skipped; the page drops repeats
          const page = await withToken(mailbox, (token, provider) => provider.list(token, mailbox.id, { q, before: before ? before + 1 : 0, size: PAGE_SIZE }))
          return {
            full: page.full,
            rows: page.rows.map((message) => ({
              ...message,
              mailbox: mailbox.id,
              email: mailbox.email,
              snippet: message.snippet.replace(/\s+/g, ' ').trim().slice(0, 200),
            })),
          }
        } catch (err) {
          failed.push({ email: mailbox.email, error: (err as Error).message })
          return { full: false, rows: [] }
        }
      }),
  )

  let messages = perMailbox.flatMap((page) => page.rows).sort((a, b) => b.date - a.date)
  // A mailbox that returned a full page may hold more emails older than its
  // last one. The merged list stops at the newest such point, so nothing is
  // shown out of order; "load older" continues from there.
  let hasMore = false
  if (!q) {
    let cut = 0
    for (const page of perMailbox) {
      if (page.full && page.rows.length) cut = Math.max(cut, Math.min(...page.rows.map((message) => message.date)))
    }
    if (cut) {
      hasMore = true
      messages = messages.filter((message) => message.date >= cut)
    }
  }

  // read again after a failure, so a login that just ended shows as needing a reconnect
  res.json({ mailboxes: (failed.length ? await allMailboxes() : mailboxes).map(publicMailbox), messages, hasMore, failed })
})

const escapeHtml = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

// GET /emails/message?mailbox=&id=: one email in full
emailsRouter.get('/emails/message', async (req, res) => {
  const mailbox = await oneMailbox(param(req, 'mailbox'))
  const id = param(req, 'id')
  if (!id) throw badRequest('id is required', 'id')
  const message = await withToken(mailbox, (token, provider) => provider.get(token, id)).catch((err) => {
    throw upstream(err)
  })
  res.json({
    mailbox: mailbox.email,
    subject: message.subject,
    from: message.from,
    to: message.to,
    cc: message.cc,
    date: message.date,
    // shown inside a sandboxed frame; plain-text emails are wrapped so they read the same way
    body: message.html ?? `<pre style="white-space:pre-wrap;font:14px/1.5 system-ui,sans-serif">${escapeHtml(message.text ?? '')}</pre>`,
    attachments: message.attachments,
  })
})

// POST /emails/delete?mailbox=&id=: move one email to Deleted Items or Trash
emailsRouter.post('/emails/delete', async (req, res) => {
  const mailbox = await oneMailbox(param(req, 'mailbox'))
  const id = param(req, 'id')
  if (!id) throw badRequest('id is required', 'id')
  await withToken(mailbox, (token, provider) => provider.trash(token, id)).catch((err) => {
    throw upstream(err)
  })
  res.json({ ok: true })
})

// POST /emails/clear?mailbox=: move one batch of Inbox emails to Deleted Items
// or Trash. The page calls again until `done`, so a long clear never outlives a request.
emailsRouter.post('/emails/clear', async (req, res) => {
  const mailbox = await oneMailbox(param(req, 'mailbox'))
  const result = await withToken(mailbox, (token, provider) => provider.clearBatch(token, provider.clearBatchSize).then((r) => ({ ...r, size: provider.clearBatchSize }))).catch(
    (err) => {
      throw upstream(err)
    },
  )
  // recorded once per clear, on its first batch
  if (param(req, 'first') === '1') {
    await auditStatement(nowIso(), currentUser(res).id, 'emails.clear', 'mailboxes', mailbox.id, { email: mailbox.email }).run()
  }
  res.json({
    moved: result.moved,
    failed: result.found - result.moved,
    error: result.error,
    done: result.found < result.size && result.moved === result.found,
  })
})

// POST /emails/connect?provider=&hint=&profile=: the sign-in address to send the
// browser to. `hint` is the mailbox to sign in to; `profile` is the Profile Hub
// profile to return to afterwards.
emailsRouter.post('/emails/connect', async (req, res) => {
  const name = param(req, 'provider')
  if (!isProvider(name)) throw badRequest('provider must be microsoft or google', 'provider')
  const provider = PROVIDERS[name]
  if (!provider.configured()) throw badRequest(`${provider.label} is not set up on this dashboard yet`)
  const hint = param(req, 'hint').trim()
  if (hint && !/^[^\s@]{1,64}@[^\s@]{1,190}$/.test(hint)) throw badRequest('hint must be an email address', 'hint')
  const profile = param(req, 'profile')
  if (profile && !/^[A-Za-z0-9_-]{1,64}$/.test(profile)) throw badRequest('profile is not a profile id', 'profile')
  const state = await signState(
    { provider: name, user: currentUser(res).id, nonce: crypto.randomUUID(), ...(hint ? { hint } : {}), ...(profile ? { profile } : {}) },
    600,
  )
  res.json({ url: provider.authUrl(state, callbackUrl(req, name), hint || undefined) })
})

// POST /emails/remove?mailbox=: forget a mailbox and its login
emailsRouter.post('/emails/remove', async (req, res) => {
  const mailbox = await oneMailbox(param(req, 'mailbox'))
  const provider = PROVIDERS[mailbox.provider]
  if (provider.revoke) {
    // best effort: the row goes either way
    await decrypt(mailbox.refresh_enc)
      .then((token) => provider.revoke!(token))
      .catch(() => undefined)
  }
  const at = nowIso()
  await batch([
    sql('DELETE FROM mailboxes WHERE id = ?', mailbox.id),
    auditStatement(at, currentUser(res).id, 'emails.remove', 'mailboxes', mailbox.id, { provider: mailbox.provider, email: mailbox.email }),
  ])
  forgetToken(mailbox.id)
  res.json({ ok: true })
})
