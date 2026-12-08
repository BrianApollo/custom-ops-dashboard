import { Router, type Request, type Router as RouterType } from 'express'
import { currentUser } from '../auth/session'
import { auditStatement } from '../lib/audit'
import { batch, nowIso, rows, sql } from '../lib/d1'
import { badRequest, notFound } from '../lib/errors'
import { recordId } from '../lib/ids'
import { encrypt, signState } from './crypto'
import { callbackUrl, isProvider, param } from './http'
import { PROVIDERS } from './mailboxes'
import { allSuppliers, hashKey, linkPath, newKey, supplierById, supplierByKey } from './suppliers'

// ---------------------------------------------------------------- the supplier's page

// Mounted before the session check: a supplier has no login. The key in the
// address is checked on every request, and these three routes are all it opens.
export const supplierPublicRouter = Router()

async function supplierOf(req: Request) {
  const supplier = await supplierByKey(String(req.params.key ?? ''))
  // the same answer for a wrong key and a switched-off link
  if (!supplier) throw notFound('Link')
  return supplier
}

// GET /connect/{key}: the supplier's name and the addresses they have added. Never an email.
supplierPublicRouter.get('/connect/:key', async (req, res) => {
  const supplier = await supplierOf(req)
  const mailboxes = await rows(sql('SELECT email, provider, status FROM mailboxes WHERE supplier_id = ? ORDER BY created_at DESC, email', supplier.id))
  res.json({
    name: supplier.name,
    mailboxes: mailboxes.map((mailbox) => ({ email: mailbox.email, provider: mailbox.provider, ok: mailbox.status === 'ok' })),
    providers: Object.entries(PROVIDERS).map(([id, provider]) => ({ id, label: provider.label, ready: provider.configured() })),
  })
})

// POST /connect/{key}/add?provider=&hint=: the sign-in address to send the browser to
supplierPublicRouter.post('/connect/:key/add', async (req, res) => {
  const supplier = await supplierOf(req)
  const name = param(req, 'provider')
  if (!isProvider(name)) throw badRequest('provider must be microsoft or google', 'provider')
  const provider = PROVIDERS[name]
  if (!provider.configured()) throw badRequest(`${provider.label} is not set up yet`)
  const hint = param(req, 'hint').trim()
  if (hint && !/^[^\s@]{1,64}@[^\s@]{1,190}$/.test(hint)) throw badRequest('That is not an email address', 'hint')
  // half an hour: a sign-in with a code sent by text can take a while
  const state = await signState({ provider: name, supplier: supplier.id, nonce: crypto.randomUUID(), ...(hint ? { hint } : {}) }, 1800)
  res.json({ url: provider.authUrl(state, callbackUrl(req, name), hint || undefined) })
})

// ---------------------------------------------------------------- managing suppliers (admins)

// Added to the Emails router, behind its admin check
export function addSupplierAdminRoutes(router: RouterType) {
  // GET /emails/suppliers: every supplier, their link, and how many mailboxes it has brought in
  router.get('/emails/suppliers', async (_req, res) => {
    const [suppliers, counts] = await Promise.all([
      allSuppliers(),
      rows(sql("SELECT supplier_id, COUNT(*) AS total, SUM(status = 'ok') AS ok FROM mailboxes WHERE supplier_id IS NOT NULL GROUP BY supplier_id")),
    ])
    const bySupplier = new Map(counts.map((row) => [row.supplier_id as string, row]))
    res.json({
      suppliers: await Promise.all(
        suppliers.map(async (supplier) => ({
          id: supplier.id,
          name: supplier.name,
          active: Boolean(supplier.active),
          // the page puts its own address in front
          path: await linkPath(supplier),
          mailboxes: Number(bySupplier.get(supplier.id)?.total ?? 0),
          connected: Number(bySupplier.get(supplier.id)?.ok ?? 0),
        })),
      ),
    })
  })

  // POST /emails/suppliers {name}: a new supplier and their link
  router.post('/emails/suppliers', async (req, res) => {
    const name = typeof req.body?.name === 'string' ? req.body.name.trim().slice(0, 80) : ''
    if (!name) throw badRequest('Give the supplier a name', 'name')
    const key = newKey()
    const id = recordId()
    const at = nowIso()
    await batch([
      sql('INSERT INTO email_suppliers (id, name, key_hash, key_enc, active, created_by, created_at) VALUES (?, ?, ?, ?, 1, ?, ?)', id, name, await hashKey(key), await encrypt(key), currentUser(res).id, at),
      auditStatement(at, currentUser(res).id, 'emails.supplier.create', 'email_suppliers', id, { name }),
    ])
    res.json({ id })
  })

  // POST /emails/suppliers/active?supplier=&active=1|0: switch a link on or off. Its mailboxes stay either way.
  router.post('/emails/suppliers/active', async (req, res) => {
    const supplier = await supplierById(param(req, 'supplier'))
    if (!supplier) throw badRequest('That supplier does not exist', 'supplier')
    const active = param(req, 'active') === '1' ? 1 : 0
    const at = nowIso()
    await batch([
      sql('UPDATE email_suppliers SET active = ? WHERE id = ?', active, supplier.id),
      auditStatement(at, currentUser(res).id, active ? 'emails.supplier.on' : 'emails.supplier.off', 'email_suppliers', supplier.id, { name: supplier.name }),
    ])
    res.json({ ok: true })
  })
}
