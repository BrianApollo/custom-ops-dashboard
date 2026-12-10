import type { Request } from 'express'
import type { ProviderId } from './provider'

// Small request helpers shared by the Emails routes

export const isProvider = (value: unknown): value is ProviderId => value === 'microsoft' || value === 'google'
export const param = (req: Request, name: string) => (typeof req.query[name] === 'string' ? (req.query[name] as string) : '')

// The sign-in page sends the browser back to the same address the dashboard is on
export const callbackUrl = (req: Request, provider: ProviderId) => {
  const host = req.get('host') ?? ''
  return `${host.startsWith('localhost') ? 'http' : 'https'}://${host}/api/v1/emails/oauth/${provider}/callback`
}
