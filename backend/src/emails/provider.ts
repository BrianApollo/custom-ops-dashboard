// What the Emails page needs from a mailbox host. Microsoft (Outlook, Hotmail,
// Microsoft 365) and Google (Gmail) each implement it; nothing outside this
// folder knows which one a mailbox uses.

export type ProviderId = 'microsoft' | 'google'

export interface Tokens {
  access_token: string
  // Microsoft sends a new one on every refresh; Google only on the first sign-in
  refresh_token?: string
  expires_in?: number
  // what the sign-in allowed, space separated
  scope?: string
}

// An inbox rule: an email matches when it has every text that is filled in
export interface EmailRule {
  from: string
  subject: string
  body: string
  action: 'delete' | 'read'
}

// What an auto-delete rule looks for: every text that is filled in has to match,
// and the email has to be older than `before` (unix seconds)
export interface OldQuery {
  from: string
  subject: string
  // a Gmail label or an Outlook folder, by name; '' for anywhere
  label: string
  before: number
}

export interface Person {
  name: string
  email: string
}

export interface ListedMessage {
  id: string
  subject: string
  from: Person
  // unix seconds
  date: number
  snippet: string
  unread: boolean
  // Inbox, Junk Email, Spam…; '' when not known
  folder: string
}

export interface FullMessage {
  subject: string
  from: string
  to: string
  cc: string
  date: number
  // one of the two is set
  html: string | null
  text: string | null
  attachments: string[]
}

export interface Provider {
  label: string
  // how many emails one clearBatch call moves at most
  clearBatchSize: number
  configured(): boolean
  // `hint` is the address the sign-in page should start with
  authUrl(state: string, redirect: string, hint?: string): string
  exchange(code: string, redirect: string): Promise<Tokens>
  // `rules` says the login was given the inbox-rules permission, so the new token asks for it too
  refresh(refreshToken: string, rules: boolean): Promise<Tokens>
  // ends the login at the provider, where that is possible
  revoke?(refreshToken: string): Promise<void>
  profile(token: string): Promise<{ email: string; name: string }>
  // newest first; `before` (unix seconds) keeps only older emails. `full` says there may be more.
  list(token: string, mailboxId: string, query: { q: string; before: number; size: number }): Promise<{ rows: ListedMessage[]; full: boolean }>
  get(token: string, id: string): Promise<FullMessage>
  // to the mailbox's own Deleted Items or Trash, where it can still be recovered
  trash(token: string, id: string): Promise<void>
  clearBatch(token: string, size: number): Promise<{ found: number; moved: number; error: string }>
  // ids of up to `size` emails an auto-delete rule matches; Trash and Deleted Items are left out
  findOld(token: string, mailboxId: string, query: OldQuery, size: number): Promise<string[]>
  // moves them to Trash or Deleted Items in one request
  trashMany(token: string, ids: string[]): Promise<{ moved: number; error: string }>
  // the Gmail labels or Outlook folders an auto-delete rule can be limited to
  labels(token: string, mailboxId: string): Promise<string[]>
  // whether a sign-in's `scope` includes setting inbox rules
  hasRules(scope: string): boolean
  // sets the rule inside the mailbox and returns the provider's id for it
  createRule(token: string, rule: EmailRule): Promise<string>
  // a rule that is already gone counts as removed
  deleteRule(token: string, id: string): Promise<void>
}

// A failed call to the provider. `permanent` means the stored login is dead and
// the mailbox has to be connected again; `status` is the provider's HTTP status.
export class ProviderError extends Error {
  status: number
  permanent: boolean

  constructor(message: string, status = 0, permanent = false) {
    super(message)
    this.status = status
    this.permanent = permanent
  }
}
