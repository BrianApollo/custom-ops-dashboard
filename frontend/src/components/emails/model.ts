// What the Emails page gets from /emails (backend/src/emails/routes.ts)

export type ProviderId = 'microsoft' | 'google'

export interface Mailbox {
  id: string
  email: string
  provider: ProviderId
  // false once Microsoft or Google has ended the login; it has to be added again
  ok: boolean
  error: string
  // false until it is signed in again with the inbox-rules permission
  rules: boolean
  // the supplier who connected it through their private link, '' when the team did
  addedBy: string
}

export interface ProviderInfo {
  id: ProviderId
  label: string
  // false until this dashboard has that provider's app keys
  ready: boolean
}

export interface Message {
  id: string
  // the mailbox's id and address
  mailbox: string
  email: string
  subject: string
  from: { name: string; email: string }
  // unix seconds
  date: number
  snippet: string
  unread: boolean
  folder: string
}

export interface FullMessage {
  mailbox: string
  subject: string
  from: string
  to: string
  cc: string
  date: number
  // HTML, shown inside a sandboxed frame
  body: string
  attachments: string[]
}

export interface MessagePage {
  mailboxes: Mailbox[]
  messages: Message[]
  hasMore: boolean
  failed: { email: string; error: string }[]
}

export const PROVIDER_LABEL: Record<ProviderId, string> = { microsoft: 'Outlook', google: 'Gmail' }

export const senderOf = (message: Message) => message.from.name || message.from.email || 'Unknown sender'

// the time today, otherwise the day
export function when(seconds: number) {
  const date = new Date(seconds * 1000)
  const now = new Date()
  return date.toDateString() === now.toDateString()
    ? date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
    : date.toLocaleDateString([], { day: 'numeric', month: 'short', year: date.getFullYear() === now.getFullYear() ? undefined : 'numeric' })
}

// a steady colour per sender or mailbox, so the same one is recognisable down the list
export function hue(text: string) {
  let h = 0
  for (let i = 0; i < text.length; i++) h = (h * 31 + text.charCodeAt(i)) % 360
  return h
}

export const initial = (label: string) => (label.replace(/^[^A-Za-z0-9]+/, '').charAt(0) || '?').toUpperCase()
