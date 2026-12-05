import { Buffer } from 'node:buffer'
import { settings } from '../env'
import { ApiError } from '../lib/errors'

// Encryption for stored mailbox logins, and signing for the round trip through
// Microsoft's or Google's sign-in page. Both use EMAILS_TOKEN_KEY (32 random
// bytes, base64). Losing that key means every mailbox has to be connected again.

const encoder = new TextEncoder()
const decoder = new TextDecoder()

function rawKey() {
  if (!settings.EMAILS_TOKEN_KEY) throw new ApiError(503, 'not_configured', 'Emails is not set up on this dashboard yet')
  return Buffer.from(settings.EMAILS_TOKEN_KEY, 'base64')
}

const aesKey = () => crypto.subtle.importKey('raw', rawKey(), 'AES-GCM', false, ['encrypt', 'decrypt'])
const macKey = () => crypto.subtle.importKey('raw', rawKey(), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify'])

// `<iv>:<ciphertext>`, both base64
export async function encrypt(text: string) {
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const data = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await aesKey(), encoder.encode(text))
  return `${Buffer.from(iv).toString('base64')}:${Buffer.from(data).toString('base64')}`
}

export async function decrypt(stored: string) {
  const [iv, data] = stored.split(':')
  const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: Buffer.from(iv, 'base64') }, await aesKey(), Buffer.from(data, 'base64'))
  return decoder.decode(plain)
}

// A signed value that expires, carried through the provider's sign-in page and back
export async function signState(payload: Record<string, string>, ttlSeconds: number) {
  const body = Buffer.from(JSON.stringify({ ...payload, exp: Math.floor(Date.now() / 1000) + ttlSeconds })).toString('base64url')
  const signature = await crypto.subtle.sign('HMAC', await macKey(), encoder.encode(body))
  return `${body}.${Buffer.from(signature).toString('base64url')}`
}

// null when the value was not signed here, was altered, or has expired
export async function readState(state: unknown): Promise<Record<string, string> | null> {
  if (typeof state !== 'string') return null
  const [body, signature] = state.split('.')
  if (!body || !signature) return null
  try {
    const valid = await crypto.subtle.verify('HMAC', await macKey(), Buffer.from(signature, 'base64url'), encoder.encode(body))
    if (!valid) return null
    const payload = JSON.parse(Buffer.from(body, 'base64url').toString()) as Record<string, string> & { exp?: number }
    return payload.exp && payload.exp >= Date.now() / 1000 ? payload : null
  } catch {
    return null
  }
}
