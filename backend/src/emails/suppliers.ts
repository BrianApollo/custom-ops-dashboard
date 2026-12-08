import { Buffer } from 'node:buffer'
import { rows, sql } from '../lib/d1'
import { decrypt } from './crypto'

// Suppliers: people outside the team who hand over mailboxes. Each gets a
// private link (/connect/<key>) that opens one page, where they sign mailboxes
// in. The link is the whole of their access: no dashboard login, and nothing
// but the addresses they added themselves is ever shown to them.

export interface Supplier {
  id: string
  name: string
  key_hash: string
  key_enc: string
  // 0 once the link is switched off
  active: number
  created_at: string
}

// 32 random bytes, base64url
export const KEY = /^[A-Za-z0-9_-]{43}$/
export const newKey = () => Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString('base64url')

// Only the hash is searchable, so the database alone never gives a working link away
export async function hashKey(key: string) {
  return Buffer.from(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(key))).toString('hex')
}

export const allSuppliers = async () => (await rows(sql('SELECT * FROM email_suppliers ORDER BY created_at'))) as unknown as Supplier[]

export async function supplierById(id: string) {
  const [supplier] = (await rows(sql('SELECT * FROM email_suppliers WHERE id = ?', id))) as unknown as Supplier[]
  return supplier as Supplier | undefined
}

// The supplier a link belongs to; nothing for a wrong key or a link that is switched off
export async function supplierByKey(key: string) {
  if (!KEY.test(key)) return undefined
  const [supplier] = (await rows(sql('SELECT * FROM email_suppliers WHERE key_hash = ? AND active = 1', await hashKey(key)))) as unknown as Supplier[]
  return supplier as Supplier | undefined
}

export const linkPath = async (supplier: Supplier) => `/connect/${await decrypt(supplier.key_enc)}`
