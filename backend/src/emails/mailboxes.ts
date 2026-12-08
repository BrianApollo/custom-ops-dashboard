import { nowIso, rows, sql, type Row } from '../lib/d1'
import { ApiError, notFound } from '../lib/errors'
import { decrypt, encrypt } from './crypto'
import { google } from './google'
import { microsoft } from './microsoft'
import { ProviderError, type Provider, type ProviderId } from './provider'

// The connected mailboxes and their logins. A mailbox row holds a long-lived
// login (refresh token) and the short-lived token made from it, both encrypted.

export const PROVIDERS: Record<ProviderId, Provider> = { microsoft, google }

export interface Mailbox {
  id: string
  provider: ProviderId
  email: string
  name: string | null
  refresh_enc: string
  access_enc: string | null
  // unix seconds
  access_expires: number
  // ok, or reconnect when the provider has ended the login
  status: string
  last_error: string | null
  // 1 when the sign-in also allowed setting inbox rules
  can_rules: number
  // the supplier whose link added it, and their name (joined in by allMailboxes)
  supplier_id: string | null
  supplier_name?: string | null
}

const now = () => Math.floor(Date.now() / 1000)

export const allMailboxes = async () => (await rows(sql('SELECT m.*, s.name AS supplier_name FROM mailboxes m LEFT JOIN email_suppliers s ON s.id = m.supplier_id ORDER BY m.email'))) as unknown as Mailbox[]

export async function oneMailbox(id: string) {
  const [mailbox] = (await rows(sql('SELECT * FROM mailboxes WHERE id = ?', id))) as unknown as Mailbox[]
  if (!mailbox) throw notFound('Mailbox')
  return mailbox
}

// What the browser may know about a mailbox: never the tokens
export const publicMailbox = (mailbox: Mailbox | Row) => ({
  id: mailbox.id as string,
  email: mailbox.email as string,
  provider: mailbox.provider as ProviderId,
  ok: mailbox.status === 'ok',
  error: mailbox.status === 'ok' ? '' : ((mailbox.last_error as string | null) ?? ''),
  // false until the mailbox is signed in again with the inbox-rules permission
  rules: Boolean(mailbox.can_rules),
  // the supplier who connected it through their link, '' when the team did
  addedBy: (mailbox.supplier_name as string | null | undefined) ?? '',
})

// mailbox id -> a token that still works, so most requests skip the database write
const tokenCache = new Map<string, { token: string; expires: number }>()

export const forgetToken = (id: string) => tokenCache.delete(id)

// Trades the stored login for a fresh token and saves both
export async function refreshMailbox(mailbox: Mailbox) {
  let tokens
  try {
    tokens = await PROVIDERS[mailbox.provider].refresh(await decrypt(mailbox.refresh_enc), Boolean(mailbox.can_rules))
  } catch (err) {
    if (err instanceof ProviderError && err.permanent) {
      await sql("UPDATE mailboxes SET status = 'reconnect', last_error = ? WHERE id = ?", err.message.slice(0, 300), mailbox.id).run()
      tokenCache.delete(mailbox.id)
    }
    throw err
  }
  const expires = now() + (tokens.expires_in ?? 3600)
  await sql(
    "UPDATE mailboxes SET refresh_enc = ?, access_enc = ?, access_expires = ?, status = 'ok', last_error = NULL, refreshed_at = ? WHERE id = ?",
    tokens.refresh_token ? await encrypt(tokens.refresh_token) : mailbox.refresh_enc,
    await encrypt(tokens.access_token),
    expires,
    nowIso(),
    mailbox.id,
  ).run()
  tokenCache.set(mailbox.id, { token: tokens.access_token, expires })
  return tokens.access_token
}

async function accessToken(mailbox: Mailbox) {
  const hit = tokenCache.get(mailbox.id)
  if (hit && hit.expires - now() > 120) return hit.token
  if (mailbox.access_enc && mailbox.access_expires - now() > 120) {
    const token = await decrypt(mailbox.access_enc)
    tokenCache.set(mailbox.id, { token, expires: mailbox.access_expires })
    return token
  }
  return refreshMailbox(mailbox)
}

// Runs a provider call with a working token. A stale token is refreshed once and the call repeated.
export async function withToken<T>(mailbox: Mailbox, call: (token: string, provider: Provider) => Promise<T>): Promise<T> {
  const provider = PROVIDERS[mailbox.provider]
  try {
    return await call(await accessToken(mailbox), provider)
  } catch (err) {
    if (!(err instanceof ProviderError && err.status === 401)) throw err
    tokenCache.delete(mailbox.id)
    return call(await refreshMailbox(mailbox), provider)
  }
}

// The provider's own words reach the page, as a failed-upstream error
export const upstream = (err: unknown) =>
  err instanceof ProviderError ? new ApiError(502, 'mailbox_error', err.message) : (err as Error)

// Run from the nightly cron. A login that is used stays alive (Microsoft ends
// one after about 90 idle days), and one the provider has ended is marked so
// the page can say it needs reconnecting.
export async function refreshMailboxLogins() {
  for (const mailbox of await allMailboxes()) {
    if (mailbox.status !== 'ok') continue
    try {
      await refreshMailbox(mailbox)
    } catch (err) {
      // a permanent failure is already recorded on the row; anything else is tried again tomorrow
      console.error(`Mailbox ${mailbox.email} could not be refreshed`, err)
    }
  }
}
