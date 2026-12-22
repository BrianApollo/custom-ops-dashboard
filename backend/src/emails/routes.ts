import { Router } from 'express'
import { currentUser } from '../auth/session'
import { auditStatement } from '../lib/audit'
import { batch, nowIso, sql } from '../lib/d1'
import { badRequest, forbidden } from '../lib/errors'
import { recordId } from '../lib/ids'
import { isAdmin } from '../permissions'
import { decrypt, encrypt, readState, signState } from './crypto'
import { allCleanupRules, findMatches, forgetMailboxCleanup, oneCleanupRule, runCleanupRule } from './cleanup'
import { callbackUrl, isProvider, param } from './http'
import { allMailboxes, forgetToken, oneMailbox, PROVIDERS, publicMailbox, upstream, withToken } from './mailboxes'
import { allLinks, allRules, forgetMailboxRules, syncMailbox } from './rules'
import { addSupplierAdminRoutes } from './supplierRoutes'
import { linkPath, supplierById } from './suppliers'

// The Emails page: every connected Outlook and Gmail mailbox in one inbox.
// Emails are read from Microsoft or Google at the moment they are shown and
// are never stored here; only the mailbox logins are (src/emails/mailboxes.ts).

// emails fetched per mailbox per request
const PAGE_SIZE = 30

// ---------------------------------------------------------------- sign-in return

// Mounted before the session check: the browser arrives here from Microsoft or
// Google, and the session cookie (SameSite=Strict) does not travel with it. The
// signed `state`, which only an admin or a supplier's own link can obtain,
// stands in for the session.
export const emailsOAuthRouter = Router()

// GET /emails/oauth/{provider}/callback
emailsOAuthRouter.get('/emails/oauth/:provider/callback', async (req, res) => {
  const name = req.params.provider
  const state = await readState(req.query.state)
  // a sign-in started from a supplier's link: it has to still be switched on, and it goes back to that link's page
  const supplier = state?.supplier ? await supplierById(state.supplier) : undefined
  if (state?.supplier && !supplier?.active) return res.redirect('/connect/closed')
  const supplierPage = supplier ? await linkPath(supplier) : ''
  // a sign-in started from a profile goes back to that profile
  const back = (key: string, value: string, extra: Record<string, string> = {}) =>
    res.redirect(
      supplierPage
        ? `${supplierPage}?${new URLSearchParams({ [key]: value })}`
        : state?.profile
          ? `/profile-hub?${new URLSearchParams({ profile: state.profile, [key]: value, ...extra })}`
          : `/emails?${new URLSearchParams({ ...(state?.view === 'rules' ? { view: 'rules' } : {}), [key]: value })}`,
    )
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
        `INSERT INTO mailboxes (id, provider, email, name, refresh_enc, access_enc, access_expires, status, created_at, refreshed_at, can_rules, supplier_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'ok', ?, ?, ?, ?)
         ON CONFLICT (provider, email) DO UPDATE SET
           name = excluded.name, refresh_enc = excluded.refresh_enc, access_enc = excluded.access_enc,
           access_expires = excluded.access_expires, status = 'ok', last_error = NULL, refreshed_at = excluded.refreshed_at, can_rules = excluded.can_rules,
           supplier_id = COALESCE(excluded.supplier_id, mailboxes.supplier_id)`,
        recordId(),
        name,
        who.email,
        who.name || null,
        await encrypt(tokens.refresh_token),
        await encrypt(tokens.access_token),
        Math.floor(Date.now() / 1000) + (tokens.expires_in ?? 3600),
        at,
        at,
        provider.hasRules(tokens.scope ?? '') ? 1 : 0,
        supplier?.id ?? null,
      ),
      auditStatement(at, state.user ?? null, 'emails.connect', 'mailboxes', null, { provider: name, email: who.email, ...(supplier ? { supplier: supplier.name } : {}) }),
    ])
    // the new mailbox gets the rules straight away; a failure here is retried by the page and the nightly run
    const [saved] = (await allMailboxes()).filter((mailbox) => mailbox.provider === name && mailbox.email === who.email)
    if (saved) {
      forgetToken(saved.id)
      await syncMailbox(saved).catch(() => undefined)
    }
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
    // `view=rules` brings a reconnect started on the rules view back to it
    { provider: name, user: currentUser(res).id, nonce: crypto.randomUUID(), ...(hint ? { hint } : {}), ...(profile ? { profile } : {}), ...(param(req, 'view') === 'rules' ? { view: 'rules' } : {}) },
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
    ...forgetMailboxRules(mailbox.id),
    forgetMailboxCleanup(mailbox.id),
    auditStatement(at, currentUser(res).id, 'emails.remove', 'mailboxes', mailbox.id, { provider: mailbox.provider, email: mailbox.email }),
  ])
  forgetToken(mailbox.id)
  res.json({ ok: true })
})

addSupplierAdminRoutes(emailsRouter)

// ---------------------------------------------------------------- inbox rules

const RULE_ACTIONS = ['delete', 'read']
const text = (value: unknown) => (typeof value === 'string' ? value.trim().slice(0, 120) : '')

// GET /emails/rules: every rule, how many mailboxes have it, and where it failed
emailsRouter.get('/emails/rules', async (_req, res) => {
  const [rules, links, mailboxes] = await Promise.all([allRules(), allLinks(), allMailboxes()])
  const emails = new Map(mailboxes.map((mailbox) => [mailbox.id, mailbox.email]))
  res.json({
    mailboxes: mailboxes.map(publicMailbox),
    rules: rules.map((rule) => {
      const mine = links.filter((link) => link.rule_id === rule.id)
      return {
        id: rule.id,
        from: rule.from_contains,
        subject: rule.subject_contains,
        body: rule.body_contains,
        action: rule.action,
        removing: rule.status === 'removing',
        // ids of the mailboxes that have the rule set
        applied: mine.filter((link) => link.provider_rule_id).map((link) => link.mailbox_id),
        errors: mine.filter((link) => link.error).map((link) => ({ email: emails.get(link.mailbox_id) ?? '', error: link.error })),
      }
    }),
  })
})

// POST /emails/rules {from, subject, body, action}: a new rule. The page then calls /emails/rules/sync per mailbox.
emailsRouter.post('/emails/rules', async (req, res) => {
  const body = (req.body ?? {}) as Record<string, unknown>
  const [from, subject, bodyText] = [text(body.from), text(body.subject), text(body.body)]
  const action = String(body.action)
  if (!from && !subject && !bodyText) throw badRequest('Say what the email has to contain: a sender, a subject or a body text')
  if (!RULE_ACTIONS.includes(action)) throw badRequest('action must be delete or read', 'action')
  const same = (await allRules()).find((rule) => rule.status === 'active' && rule.from_contains === from && rule.subject_contains === subject && rule.body_contains === bodyText)
  if (same) throw badRequest('There is already a rule with exactly these conditions')
  const id = recordId()
  const at = nowIso()
  await batch([
    sql('INSERT INTO email_rules (id, from_contains, subject_contains, body_contains, action, status, created_by, created_at) VALUES (?, ?, ?, ?, ?, \'active\', ?, ?)', id, from, subject, bodyText, action, currentUser(res).id, at),
    auditStatement(at, currentUser(res).id, 'emails.rule.create', 'email_rules', id, { from, subject, body: bodyText, action }),
  ])
  res.json({ id })
})

// POST /emails/rules/remove?rule=: stop a rule. It leaves each mailbox on that mailbox's next sync.
emailsRouter.post('/emails/rules/remove', async (req, res) => {
  const id = param(req, 'rule')
  const rule = (await allRules()).find((item) => item.id === id)
  if (!rule) throw badRequest('That rule does not exist', 'rule')
  const at = nowIso()
  await batch([
    sql("UPDATE email_rules SET status = 'removing' WHERE id = ?", id),
    // never reached a mailbox: nothing to take out
    sql("DELETE FROM email_rules WHERE id = ? AND NOT EXISTS (SELECT 1 FROM email_rule_mailboxes l WHERE l.rule_id = ? AND l.provider_rule_id IS NOT NULL)", id, id),
    sql('DELETE FROM email_rule_mailboxes WHERE rule_id = ? AND provider_rule_id IS NULL', id),
    auditStatement(at, currentUser(res).id, 'emails.rule.remove', 'email_rules', id, { from: rule.from_contains, subject: rule.subject_contains, body: rule.body_contains }),
  ])
  res.json({ ok: true })
})

// POST /emails/rules/sync?mailbox=: set the rules this mailbox is missing and take out the ones being removed
emailsRouter.post('/emails/rules/sync', async (req, res) => {
  res.json(await syncMailbox(await oneMailbox(param(req, 'mailbox'))))
})

// ---------------------------------------------------------------- auto-delete rules

// one hour to one year
const MAX_HOURS = 24 * 366

const publicCleanup = (rule: Awaited<ReturnType<typeof allCleanupRules>>[number]) => ({
  id: rule.id,
  mailbox: rule.mailbox_id,
  from: rule.from_contains,
  subject: rule.subject_contains,
  label: rule.label,
  hours: rule.older_than_hours,
  active: Boolean(rule.active),
  lastRun: rule.last_run_at,
  lastMoved: rule.last_moved,
  totalMoved: rule.total_moved,
  error: rule.last_error ?? '',
})

// what a rule is made of, read from a request body
function cleanupFields(body: Record<string, unknown>) {
  const [from, subject, label] = [text(body.from), text(body.subject), text(body.label)]
  const hours = Math.round(Number(body.hours))
  // a rule with no condition would empty the whole mailbox
  if (!from && !subject && !label) throw badRequest('Say which emails: a sender, a subject or a label')
  if (!Number.isFinite(hours) || hours < 1 || hours > MAX_HOURS) throw badRequest('The age has to be between 1 hour and 1 year', 'hours')
  return { from, subject, label, hours }
}

async function ruleAndMailbox(id: string) {
  const rule = await oneCleanupRule(id)
  if (!rule) throw badRequest('That rule does not exist', 'rule')
  return { rule, mailbox: await oneMailbox(rule.mailbox_id) }
}

// GET /emails/cleanup: every auto-delete rule and the mailboxes they can be made for
emailsRouter.get('/emails/cleanup', async (_req, res) => {
  const [rules, mailboxes] = await Promise.all([allCleanupRules(), allMailboxes()])
  res.json({ mailboxes: mailboxes.map(publicMailbox), rules: rules.map(publicCleanup) })
})

// GET /emails/cleanup/labels?mailbox=: the Gmail labels or Outlook folders a rule can be limited to
emailsRouter.get('/emails/cleanup/labels', async (req, res) => {
  const mailbox = await oneMailbox(param(req, 'mailbox'))
  const labels = await withToken(mailbox, (token, provider) => provider.labels(token, mailbox.id)).catch((err) => {
    throw upstream(err)
  })
  res.json({ labels })
})

// POST /emails/cleanup/preview {mailbox, from, subject, label, hours}: how many emails
// the rule would move right now, and a few of them. Nothing is changed.
emailsRouter.post('/emails/cleanup/preview', async (req, res) => {
  const body = (req.body ?? {}) as Record<string, unknown>
  const mailbox = await oneMailbox(String(body.mailbox ?? ''))
  const fields = cleanupFields(body)
  const rule = { from_contains: fields.from, subject_contains: fields.subject, label: fields.label, older_than_hours: fields.hours }
  const size = 50
  const examples = await withToken(mailbox, async (token, provider) => {
    const ids = await findMatches(mailbox, rule, size)
    const shown = await Promise.all(ids.slice(0, 5).map((id) => provider.get(token, id).then((m) => ({ subject: m.subject, from: m.from, date: m.date }))))
    return { count: ids.length, shown }
  }).catch((err) => {
    throw upstream(err)
  })
  res.json({ count: examples.count, atLeast: examples.count === size, examples: examples.shown })
})

// POST /emails/cleanup {mailbox, from, subject, label, hours}: a new rule. It first runs on the next hour.
emailsRouter.post('/emails/cleanup', async (req, res) => {
  const body = (req.body ?? {}) as Record<string, unknown>
  const mailbox = await oneMailbox(String(body.mailbox ?? ''))
  const fields = cleanupFields(body)
  const same = (await allCleanupRules()).find(
    (rule) => rule.mailbox_id === mailbox.id && rule.from_contains === fields.from && rule.subject_contains === fields.subject && rule.label.toLowerCase() === fields.label.toLowerCase(),
  )
  if (same) throw badRequest('This mailbox already has a rule for exactly these emails')
  const id = recordId()
  const at = nowIso()
  await batch([
    sql(
      'INSERT INTO email_cleanup_rules (id, mailbox_id, from_contains, subject_contains, label, older_than_hours, active, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)',
      id,
      mailbox.id,
      fields.from,
      fields.subject,
      fields.label,
      fields.hours,
      currentUser(res).id,
      at,
    ),
    auditStatement(at, currentUser(res).id, 'emails.cleanup.create', 'email_cleanup_rules', id, { email: mailbox.email, ...fields }),
  ])
  res.json({ id })
})

// POST /emails/cleanup/update?rule= {active?, hours?}: pause or resume a rule, or change its age
emailsRouter.post('/emails/cleanup/update', async (req, res) => {
  const { rule, mailbox } = await ruleAndMailbox(param(req, 'rule'))
  const body = (req.body ?? {}) as Record<string, unknown>
  const active = typeof body.active === 'boolean' ? (body.active ? 1 : 0) : rule.active
  const hours = body.hours === undefined ? rule.older_than_hours : Math.round(Number(body.hours))
  if (!Number.isFinite(hours) || hours < 1 || hours > MAX_HOURS) throw badRequest('The age has to be between 1 hour and 1 year', 'hours')
  const at = nowIso()
  await batch([
    sql('UPDATE email_cleanup_rules SET active = ?, older_than_hours = ? WHERE id = ?', active, hours, rule.id),
    auditStatement(at, currentUser(res).id, 'emails.cleanup.update', 'email_cleanup_rules', rule.id, { email: mailbox.email, active: Boolean(active), hours }),
  ])
  res.json({ ok: true })
})

// POST /emails/cleanup/remove?rule=: stop a rule for good. Emails it already moved stay in Trash.
emailsRouter.post('/emails/cleanup/remove', async (req, res) => {
  const { rule, mailbox } = await ruleAndMailbox(param(req, 'rule'))
  const at = nowIso()
  await batch([
    sql('DELETE FROM email_cleanup_rules WHERE id = ?', rule.id),
    auditStatement(at, currentUser(res).id, 'emails.cleanup.remove', 'email_cleanup_rules', rule.id, { email: mailbox.email, from: rule.from_contains, subject: rule.subject_contains, label: rule.label }),
  ])
  res.json({ ok: true })
})

// POST /emails/cleanup/run?rule=: run one rule now, a batch or two at a time. The
// page calls again while `more`, so a big backlog never outlives a request.
emailsRouter.post('/emails/cleanup/run', async (req, res) => {
  const { rule, mailbox } = await ruleAndMailbox(param(req, 'rule'))
  if (param(req, 'first') === '1') {
    await auditStatement(nowIso(), currentUser(res).id, 'emails.cleanup.run', 'email_cleanup_rules', rule.id, { email: mailbox.email }).run()
  }
  res.json(await runCleanupRule(mailbox, rule, 2))
})
