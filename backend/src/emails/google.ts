import { Buffer } from 'node:buffer'
import { settings } from '../env'
import { ProviderError, type EmailRule, type OldQuery, type Person, type Provider, type Tokens } from './provider'

// Gmail and Google Workspace mailboxes, through the Gmail API

const GMAIL = 'https://gmail.googleapis.com/gmail/v1/users/me'
// gmail.settings.basic is for inbox rules (Gmail calls them filters)
const RULES_SCOPE = 'https://www.googleapis.com/auth/gmail.settings.basic'
const SCOPE = `openid email profile https://www.googleapis.com/auth/gmail.modify ${RULES_SCOPE}`

async function token(fields: Record<string, string>): Promise<Tokens> {
  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: settings.GOOGLE_CLIENT_ID ?? '', client_secret: settings.GOOGLE_CLIENT_SECRET ?? '', ...fields }),
  })
  const body = (await res.json().catch(() => ({}))) as Tokens & { error?: string; error_description?: string }
  if (!res.ok) {
    // invalid_grant: the login expired or access was removed
    throw new ProviderError(body.error_description ?? body.error ?? `Google sign-in error ${res.status}`, res.status, body.error === 'invalid_grant')
  }
  return body
}

async function gmail<T>(accessToken: string, path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(GMAIL + path, { ...init, headers: { Authorization: `Bearer ${accessToken}`, ...init?.headers } })
  const body = (await res.json().catch(() => ({}))) as { error?: { message?: string } }
  if (!res.ok) throw new ProviderError(body.error?.message ?? `Gmail error ${res.status}`, res.status)
  return body as T
}

interface Call {
  method: 'GET' | 'POST'
  path: string
}

interface BatchAnswer<T> {
  status: number
  body: T | null
}

// Several Gmail calls travel as one multipart request
export function buildBatch(calls: Call[], boundary: string) {
  const parts = calls.map((call, index) => `--${boundary}\r\nContent-Type: application/http\r\nContent-ID: <c${index}>\r\n\r\n${call.method} ${call.path}\r\n\r\n`)
  return `${parts.join('')}--${boundary}--`
}

// The answers, in the order the calls were sent. A call with no answer has status 0.
export function parseBatch<T>(text: string, boundary: string, count: number): BatchAnswer<T>[] {
  const out: BatchAnswer<T>[] = Array.from({ length: count }, () => ({ status: 0, body: null }))
  for (const part of text.split(`--${boundary}`)) {
    const id = /Content-ID:\s*<response-c(\d+)>/i.exec(part)
    const http = /HTTP\/[\d.]+\s+(\d{3})/.exec(part)
    if (!id || !http) continue
    const rest = part.slice(http.index)
    const from = rest.indexOf('{')
    const to = rest.lastIndexOf('}')
    let body: T | null = null
    if (from !== -1 && to > from) {
      try {
        body = JSON.parse(rest.slice(from, to + 1)) as T
      } catch {
        body = null
      }
    }
    out[Number(id[1])] = { status: Number(http[1]), body }
  }
  return out
}

async function batch<T>(accessToken: string, calls: Call[]) {
  const boundary = `batch_${crypto.randomUUID().replace(/-/g, '')}`
  const res = await fetch('https://gmail.googleapis.com/batch/gmail/v1', {
    method: 'POST',
    headers: { Authorization: `Bearer ${accessToken}`, 'content-type': `multipart/mixed; boundary=${boundary}` },
    body: buildBatch(calls, boundary),
  })
  if (!res.ok) throw new ProviderError(`Gmail error ${res.status}`, res.status)
  const answerBoundary = /boundary=("?)([^";]+)\1/i.exec(res.headers.get('content-type') ?? '')
  if (!answerBoundary) throw new ProviderError('Gmail sent an answer that could not be read')
  return parseBatch<T>(await res.text(), answerBoundary[2], calls.length)
}

interface Part {
  mimeType?: string
  filename?: string
  headers?: { name: string; value: string }[]
  body?: { data?: string }
  parts?: Part[]
}

interface GmailMessage {
  id: string
  internalDate?: string
  snippet?: string
  labelIds?: string[]
  payload?: Part
  error?: { message?: string }
}

const header = (message: GmailMessage, name: string) => message.payload?.headers?.find((h) => h.name.toLowerCase() === name)?.value ?? ''

// `Jane Doe <jane@x.com>` -> { name, email }
export function parseFrom(value: string): Person {
  const match = /^\s*"?([^"<]*?)"?\s*<([^>]+)>\s*$/.exec(value)
  return match ? { name: match[1].trim(), email: match[2].trim() } : { name: '', email: value.trim() }
}

const folderOf = (labels: string[]) => (labels.includes('INBOX') ? 'Inbox' : labels.includes('SPAM') ? 'Spam' : labels.includes('SENT') ? 'Sent' : '')

function decodePart(part: Part) {
  if (!part.body?.data) return ''
  const bytes = Buffer.from(part.body.data, 'base64url')
  const type = part.headers?.find((h) => h.name.toLowerCase() === 'content-type')?.value ?? ''
  const charset = /charset="?([^";]+)/i.exec(type)?.[1] ?? 'utf-8'
  try {
    return new TextDecoder(charset).decode(bytes)
  } catch {
    return new TextDecoder().decode(bytes)
  }
}

// The email's HTML body, its plain-text body and its attachment names
export function readParts(payload?: Part) {
  const out = { html: '', text: '', attachments: [] as string[] }
  const walk = (part?: Part) => {
    if (!part) return
    if (part.filename) out.attachments.push(part.filename)
    else if (part.mimeType === 'text/html' && !out.html) out.html = decodePart(part)
    else if (part.mimeType === 'text/plain' && !out.text) out.text = decodePart(part)
    part.parts?.forEach(walk)
  }
  walk(payload)
  return out
}

const seconds = (message: GmailMessage) => Math.floor(Number(message.internalDate ?? 0) / 1000)

// Gmail matches body text through its search box syntax; the quotes keep a phrase together
const filterOf = (rule: EmailRule) => ({
  criteria: {
    ...(rule.from ? { from: rule.from } : {}),
    ...(rule.subject ? { subject: rule.subject } : {}),
    ...(rule.body ? { query: `"${rule.body.replace(/"/g, '')}"` } : {}),
  } as Partial<Record<'from' | 'subject' | 'query', string>>,
  action: rule.action === 'delete' ? { addLabelIds: ['TRASH'] } : { removeLabelIds: ['UNREAD'] },
})

interface GmailLabel {
  id: string
  name: string
  type?: string
}

// the labels a person made; Gmail's own (INBOX, CATEGORY_…) are left out, bar the inbox
const userLabels = async (accessToken: string) => ((await gmail<{ labels?: GmailLabel[] }>(accessToken, '/labels')).labels ?? []).filter((label) => label.type === 'user' || label.id === 'INBOX')

const labelName = (label: GmailLabel) => (label.id === 'INBOX' ? 'Inbox' : label.name)

// a phrase for Gmail's search box
const quoted = (text: string) => `"${text.replace(/"/g, '')}"`

// What Gmail's search box would be given for an auto-delete rule, without the label
export const oldSearch = (query: OldQuery) =>
  [query.from && `from:${quoted(query.from)}`, query.subject && `subject:${quoted(query.subject)}`, `before:${query.before}`, '-in:chats', '-in:draft'].filter(Boolean).join(' ')

async function trashIds(accessToken: string, ids: string[]) {
  if (ids.length === 0) return { moved: 0, error: '' }
  const answers = await batch<GmailMessage>(
    accessToken,
    ids.map((id) => ({ method: 'POST', path: `/gmail/v1/users/me/messages/${id}/trash` })),
  )
  let moved = 0
  let error = ''
  for (const answer of answers) {
    if (answer.status === 200) moved++
    else error = answer.body?.error?.message ?? `Gmail error ${answer.status || 'no answer'}`
  }
  return { moved, error }
}

export const google: Provider = {
  label: 'Gmail',
  clearBatchSize: 50,
  configured: () => Boolean(settings.GOOGLE_CLIENT_ID && settings.GOOGLE_CLIENT_SECRET),

  authUrl: (state, redirect, hint) =>
    `https://accounts.google.com/o/oauth2/v2/auth?${new URLSearchParams({
      client_id: settings.GOOGLE_CLIENT_ID ?? '',
      response_type: 'code',
      redirect_uri: redirect,
      scope: SCOPE,
      state,
      // a long-lived login; `consent` makes Google hand it back every time
      access_type: 'offline',
      prompt: hint ? 'consent' : 'consent select_account',
      ...(hint ? { login_hint: hint } : {}),
    })}`,

  exchange: (code, redirect) => token({ grant_type: 'authorization_code', code, redirect_uri: redirect }),
  // Google's refresh keeps whatever the sign-in allowed; there is nothing to ask for
  refresh: (refreshToken) => token({ grant_type: 'refresh_token', refresh_token: refreshToken }),

  hasRules: (scope) => scope.split(/\s+/).includes(RULES_SCOPE),

  async createRule(accessToken, rule) {
    const filter = filterOf(rule)
    try {
      const created = await gmail<{ id: string }>(accessToken, '/settings/filters', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(filter) })
      return created.id
    } catch (err) {
      // Gmail refuses a second filter with the same conditions; the one already there is ours to track
      if (!(err instanceof ProviderError && /already exists/i.test(err.message))) throw err
      const all = await gmail<{ filter?: { id: string; criteria?: Record<string, string> }[] }>(accessToken, '/settings/filters')
      const same = (all.filter ?? []).find((f) => (['from', 'subject', 'query'] as const).every((key) => (f.criteria?.[key] ?? '') === (filter.criteria[key] ?? '')))
      if (!same) throw err
      return same.id
    }
  },

  async deleteRule(accessToken, id) {
    await gmail(accessToken, `/settings/filters/${encodeURIComponent(id)}`, { method: 'DELETE' }).catch((err) => {
      if (!(err instanceof ProviderError && err.status === 404)) throw err
    })
  },

  async revoke(refreshToken) {
    await fetch('https://oauth2.googleapis.com/revoke', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ token: refreshToken }),
    })
  },

  async profile(accessToken) {
    const profile = await gmail<{ emailAddress?: string }>(accessToken, '/profile')
    return { email: (profile.emailAddress ?? '').toLowerCase(), name: '' }
  },

  // Gmail leaves Trash and Spam out of this list by default
  async list(accessToken, _mailboxId, { q, before, size }) {
    let query = q || '-in:draft -in:chats'
    if (!q && before) query += ` before:${before}`
    const page = await gmail<{ messages?: { id: string }[]; nextPageToken?: string }>(
      accessToken,
      `/messages?${new URLSearchParams({ maxResults: String(size), q: query })}`,
    )
    const ids = (page.messages ?? []).map((m) => m.id)
    if (ids.length === 0) return { rows: [], full: false }
    const answers = await batch<GmailMessage>(
      accessToken,
      ids.map((id) => ({ method: 'GET', path: `/gmail/v1/users/me/messages/${id}?format=metadata&metadataHeaders=Subject&metadataHeaders=From` })),
    )
    return {
      full: Boolean(page.nextPageToken),
      rows: answers.flatMap(({ status, body: m }) => {
        if (status !== 200 || !m) return []
        const labels = m.labelIds ?? []
        return [
          {
            id: m.id,
            subject: header(m, 'subject') || '(no subject)',
            from: parseFrom(header(m, 'from')),
            date: seconds(m),
            snippet: m.snippet ?? '',
            unread: labels.includes('UNREAD'),
            folder: folderOf(labels),
          },
        ]
      }),
    }
  },

  async get(accessToken, id) {
    const m = await gmail<GmailMessage>(accessToken, `/messages/${encodeURIComponent(id)}?format=full`)
    const parts = readParts(m.payload)
    return {
      subject: header(m, 'subject') || '(no subject)',
      from: header(m, 'from'),
      to: header(m, 'to'),
      cc: header(m, 'cc'),
      date: seconds(m),
      html: parts.html || null,
      text: parts.html ? null : parts.text,
      attachments: parts.attachments,
    }
  },

  // Gmail keeps Trash for 30 days
  async trash(accessToken, id) {
    await gmail(accessToken, `/messages/${encodeURIComponent(id)}/trash`, { method: 'POST' })
  },

  async clearBatch(accessToken, size) {
    const page = await gmail<{ messages?: { id: string }[] }>(accessToken, `/messages?${new URLSearchParams({ maxResults: String(size), labelIds: 'INBOX' })}`)
    const ids = (page.messages ?? []).map((m) => m.id)
    return { found: ids.length, ...(await trashIds(accessToken, ids)) }
  },

  // Gmail leaves Trash and Spam out of a search by default
  async findOld(accessToken, _mailboxId, query, size) {
    const params = new URLSearchParams({ maxResults: String(size), q: oldSearch(query) })
    if (query.label) {
      const label = (await userLabels(accessToken)).find((item) => labelName(item).toLowerCase() === query.label.toLowerCase())
      // a label that was renamed or removed matches nothing, instead of the whole mailbox
      if (!label) throw new ProviderError(`This mailbox has no label called "${query.label}"`)
      params.set('labelIds', label.id)
    }
    const page = await gmail<{ messages?: { id: string }[] }>(accessToken, `/messages?${params}`)
    return (page.messages ?? []).map((m) => m.id)
  },

  trashMany: trashIds,

  async labels(accessToken) {
    return (await userLabels(accessToken)).map(labelName).sort((a, b) => a.localeCompare(b))
  },
}
