import { settings } from '../env'
import { ProviderError, type EmailRule, type OldQuery, type Person, type Provider, type Tokens } from './provider'

// Outlook, Hotmail and Microsoft 365 mailboxes, through Microsoft Graph

const GRAPH = 'https://graph.microsoft.com/v1.0'
const LOGIN = 'https://login.microsoftonline.com/common/oauth2/v2.0'
const SCOPE = 'offline_access openid email profile User.Read Mail.ReadWrite'
// inbox rules; mailboxes connected before rules existed do not have it until they are reconnected
const RULES_SCOPE = 'MailboxSettings.ReadWrite'
// ImmutableId: an email keeps its id when it moves folder. The body comes as HTML so the reader can show it.
const PREFER = 'IdType="ImmutableId", outlook.body-content-type="html"'

async function token(fields: Record<string, string>): Promise<Tokens> {
  const res = await fetch(`${LOGIN}/token`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: settings.MS_CLIENT_ID ?? '', client_secret: settings.MS_CLIENT_SECRET ?? '', ...fields }),
  })
  const body = (await res.json().catch(() => ({}))) as Tokens & { error?: string; error_description?: string }
  if (!res.ok) {
    // invalid_grant: the stored login is dead (password changed, access removed, expired)
    const permanent = body.error === 'invalid_grant' || body.error === 'interaction_required'
    throw new ProviderError(body.error_description?.split('\n')[0] ?? `Microsoft sign-in error ${res.status}`, res.status, permanent)
  }
  return body
}

async function graph<T>(accessToken: string, path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path.startsWith('http') ? path : GRAPH + path, {
    ...init,
    headers: { Authorization: `Bearer ${accessToken}`, Prefer: PREFER, ...init?.headers },
  })
  if (res.status === 204) return {} as T
  const body = (await res.json().catch(() => ({}))) as { error?: { message?: string } }
  if (!res.ok) throw new ProviderError(body.error?.message ?? `Microsoft error ${res.status}`, res.status)
  return body as T
}

const post = <T>(accessToken: string, path: string, body: unknown) =>
  graph<T>(accessToken, path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })

interface BatchResponse {
  responses?: { id: string; status: number; body?: { id?: string; value?: { id: string; displayName: string }[]; error?: { message?: string } } }[]
}

interface Folders {
  at: number
  names: Record<string, string>
  trash: string
}

// Folder names and the id of Deleted Items, fetched in one request and kept for 10 minutes
const folderCache = new Map<string, Folders>()

async function folders(accessToken: string, mailboxId: string) {
  const hit = folderCache.get(mailboxId)
  if (hit && Date.now() - hit.at < 600_000) return hit
  const out: Folders = { at: Date.now(), names: {}, trash: '' }
  try {
    const batch = await post<BatchResponse>(accessToken, '/$batch', {
      requests: [
        { id: 'all', method: 'GET', url: '/me/mailFolders?$top=100&$select=id,displayName', headers: { Prefer: PREFER } },
        { id: 'trash', method: 'GET', url: '/me/mailFolders/deleteditems?$select=id', headers: { Prefer: PREFER } },
      ],
    })
    for (const res of batch.responses ?? []) {
      if (res.status >= 300 || !res.body) continue
      if (res.id === 'all') for (const folder of res.body.value ?? []) out.names[folder.id] = folder.displayName
      else out.trash = res.body.id ?? ''
    }
  } catch {
    // folder names are a nicety; the list still works without them
  }
  folderCache.set(mailboxId, out)
  return out
}

interface Recipient {
  emailAddress?: { name?: string; address?: string }
}

interface GraphMessage {
  id: string
  subject?: string
  from?: Recipient
  toRecipients?: Recipient[]
  ccRecipients?: Recipient[]
  receivedDateTime: string
  bodyPreview?: string
  isRead?: boolean
  parentFolderId?: string
  hasAttachments?: boolean
  body?: { contentType?: string; content?: string }
}

const person = (recipient?: Recipient): Person => ({ name: recipient?.emailAddress?.name ?? '', email: recipient?.emailAddress?.address ?? '' })
const people = (list?: Recipient[]) =>
  (list ?? [])
    .map(person)
    .map((p) => (p.name && p.name !== p.email ? `${p.name} <${p.email}>` : p.email))
    .join(', ')
const seconds = (iso: string) => Math.floor(Date.parse(iso) / 1000)

const ruleName = (rule: EmailRule) =>
  [rule.from && `from ${rule.from}`, rule.subject && `subject ${rule.subject}`, rule.body && `body ${rule.body}`].filter(Boolean).join(', ') + (rule.action === 'delete' ? ' -> delete' : ' -> read')

// a text inside an OData filter
const odata = (text: string) => text.replace(/'/g, "''")

// The OData filter for an auto-delete rule. The date comes first, as Graph wants for the sort that goes with it.
export const oldFilter = (query: OldQuery) =>
  [
    `receivedDateTime lt ${new Date(query.before * 1000).toISOString()}`,
    query.from && `(contains(from/emailAddress/address,'${odata(query.from)}') or contains(from/emailAddress/name,'${odata(query.from)}'))`,
    query.subject && `contains(subject,'${odata(query.subject)}')`,
  ]
    .filter(Boolean)
    .join(' and ')

async function moveToDeleted(accessToken: string, ids: string[]) {
  let moved = 0
  let error = ''
  // Graph allows 20 calls in one batch request
  for (let at = 0; at < ids.length; at += 20) {
    const batch = await post<BatchResponse>(accessToken, '/$batch', {
      requests: ids.slice(at, at + 20).map((id, index) => ({
        id: String(index),
        method: 'POST',
        url: `/me/messages/${encodeURIComponent(id)}/move`,
        headers: { 'Content-Type': 'application/json' },
        body: { destinationId: 'deleteditems' },
      })),
    })
    for (const res of batch.responses ?? []) {
      if (res.status < 300) moved++
      else error = res.body?.error?.message ?? `Microsoft error ${res.status}`
    }
  }
  return { moved, error }
}

export const microsoft: Provider = {
  label: 'Outlook',
  // Graph allows 20 calls in one batch request
  clearBatchSize: 20,
  configured: () => Boolean(settings.MS_CLIENT_ID && settings.MS_CLIENT_SECRET),

  authUrl: (state, redirect, hint) =>
    `${LOGIN}/authorize?${new URLSearchParams({
      client_id: settings.MS_CLIENT_ID ?? '',
      response_type: 'code',
      redirect_uri: redirect,
      response_mode: 'query',
      scope: `${SCOPE} ${RULES_SCOPE}`,
      state,
      // with an address to start from, the account picker is skipped
      ...(hint ? { login_hint: hint } : { prompt: 'select_account' }),
    })}`,

  exchange: (code, redirect) => token({ grant_type: 'authorization_code', code, redirect_uri: redirect, scope: `${SCOPE} ${RULES_SCOPE}` }),
  // asking for a permission the login never had would fail the refresh, so rules are only asked for where they were given
  refresh: (refreshToken, rules) => token({ grant_type: 'refresh_token', refresh_token: refreshToken, scope: rules ? `${SCOPE} ${RULES_SCOPE}` : SCOPE }),

  hasRules: (scope) => scope.toLowerCase().includes(RULES_SCOPE.toLowerCase()),

  async createRule(accessToken, rule) {
    const created = await post<{ id: string }>(accessToken, '/me/mailFolders/inbox/messageRules', {
      displayName: `Media Ops: ${ruleName(rule)}`.slice(0, 250),
      sequence: 1,
      isEnabled: true,
      conditions: {
        ...(rule.from ? { senderContains: [rule.from] } : {}),
        ...(rule.subject ? { subjectContains: [rule.subject] } : {}),
        ...(rule.body ? { bodyContains: [rule.body] } : {}),
      },
      actions: rule.action === 'delete' ? { delete: true, stopProcessingRules: true } : { markAsRead: true },
    })
    return created.id
  },

  async deleteRule(accessToken, id) {
    await graph(accessToken, `/me/mailFolders/inbox/messageRules/${encodeURIComponent(id)}`, { method: 'DELETE' }).catch((err) => {
      if (!(err instanceof ProviderError && err.status === 404)) throw err
    })
  },

  async profile(accessToken) {
    const me = await graph<{ mail?: string; userPrincipalName?: string; displayName?: string }>(accessToken, '/me?$select=mail,userPrincipalName,displayName')
    return { email: (me.mail ?? me.userPrincipalName ?? '').toLowerCase(), name: me.displayName ?? '' }
  },

  async list(accessToken, mailboxId, { q, before, size }) {
    const known = await folders(accessToken, mailboxId)
    const select = 'id,subject,from,receivedDateTime,bodyPreview,isRead,parentFolderId'
    let page: { value?: GraphMessage[] }
    if (q) {
      page = await graph(accessToken, `/me/messages?${new URLSearchParams({ $search: `"${q.replace(/"/g, '')}"`, $top: String(size), $select: select })}`)
    } else {
      const run = (filter: string) =>
        graph<{ value?: GraphMessage[] }>(
          accessToken,
          `/me/messages?${new URLSearchParams({ $filter: filter, $orderby: 'receivedDateTime desc', $top: String(size), $select: select })}`,
        )
      const byDate = `receivedDateTime lt ${before ? new Date(before * 1000).toISOString() : '2100-01-01T00:00:00Z'}`
      try {
        // Deleted Items is left out at the source, so a cleared inbox does not fill the page with deleted emails
        page = await run(known.trash ? `${byDate} and parentFolderId ne '${known.trash}'` : byDate)
      } catch (err) {
        if (!(err instanceof ProviderError && err.status === 400 && known.trash)) throw err
        page = await run(byDate)
      }
    }
    const raw = page.value ?? []
    return {
      full: raw.length === size,
      rows: raw
        .filter((m) => !known.trash || m.parentFolderId !== known.trash)
        .map((m) => ({
          id: m.id,
          subject: m.subject || '(no subject)',
          from: person(m.from),
          date: seconds(m.receivedDateTime),
          snippet: m.bodyPreview ?? '',
          unread: m.isRead === false,
          folder: known.names[m.parentFolderId ?? ''] ?? '',
        })),
    }
  },

  async get(accessToken, id) {
    const path = `/me/messages/${encodeURIComponent(id)}`
    const m = await graph<GraphMessage>(accessToken, `${path}?$select=subject,from,toRecipients,ccRecipients,receivedDateTime,body,hasAttachments`)
    let attachments: string[] = []
    if (m.hasAttachments) {
      try {
        const list = await graph<{ value?: { name?: string; isInline?: boolean }[] }>(accessToken, `${path}/attachments?$select=name,isInline`)
        attachments = (list.value ?? []).filter((a) => !a.isInline).map((a) => a.name || 'attachment')
      } catch {
        // the email still opens without the attachment names
      }
    }
    const isText = m.body?.contentType === 'text'
    return {
      subject: m.subject || '(no subject)',
      from: people(m.from ? [m.from] : []),
      to: people(m.toRecipients),
      cc: people(m.ccRecipients),
      date: seconds(m.receivedDateTime),
      html: isText ? null : (m.body?.content ?? ''),
      text: isText ? (m.body?.content ?? '') : null,
      attachments,
    }
  },

  async trash(accessToken, id) {
    await post(accessToken, `/me/messages/${encodeURIComponent(id)}/move`, { destinationId: 'deleteditems' })
  },

  async clearBatch(accessToken, size) {
    const page = await graph<{ value?: { id: string }[] }>(accessToken, `/me/mailFolders/inbox/messages?$top=${size}&$select=id`)
    const ids = (page.value ?? []).map((m) => m.id)
    return { found: ids.length, ...(await moveToDeleted(accessToken, ids)) }
  },

  async findOld(accessToken, mailboxId, query, size) {
    const known = await folders(accessToken, mailboxId)
    let from = '/me/messages'
    if (query.label) {
      const id = Object.keys(known.names).find((key) => known.names[key].toLowerCase() === query.label.toLowerCase())
      // a folder that was renamed or removed matches nothing, instead of the whole mailbox
      if (!id) throw new ProviderError(`This mailbox has no folder called "${query.label}"`)
      if (id === known.trash) return []
      from = `/me/mailFolders/${encodeURIComponent(id)}/messages`
    }
    const page = await graph<{ value?: GraphMessage[] }>(
      accessToken,
      `${from}?${new URLSearchParams({ $filter: oldFilter(query), $orderby: 'receivedDateTime desc', $top: String(size), $select: 'id,parentFolderId' })}`,
    )
    // what is already in Deleted Items stays there
    return (page.value ?? []).filter((m) => !known.trash || m.parentFolderId !== known.trash).map((m) => m.id)
  },

  trashMany: moveToDeleted,

  async labels(accessToken, mailboxId) {
    const known = await folders(accessToken, mailboxId)
    return Object.entries(known.names)
      .filter(([id]) => id !== known.trash)
      .map(([, name]) => name)
      .sort((a, b) => a.localeCompare(b))
  },
}
