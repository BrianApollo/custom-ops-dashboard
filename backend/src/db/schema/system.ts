import { index, integer, primaryKey, sqliteTable, text, uniqueIndex } from 'drizzle-orm/sqlite-core'
import { users } from './tables'

// Tables the backend needs for itself; none of these exist in Airtable.

export const sessions = sqliteTable(
  'sessions',
  {
    // SHA-256 of the session token, so a database leak does not expose live sessions
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    createdAt: text('created_at').notNull(),
    expiresAt: text('expires_at').notNull(),
    revokedAt: text('revoked_at'),
  },
  (t) => [index('idx_sessions_user_id').on(t.userId), index('idx_sessions_expires_at').on(t.expiresAt)],
)

export const auditLog = sqliteTable(
  'audit_log',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    at: text('at').notNull(),
    // no foreign key: the log outlives the user
    userId: text('user_id'),
    action: text('action').notNull(),
    tableName: text('table_name'),
    recordId: text('record_id'),
    detail: text('detail'),
  },
  (t) => [index('idx_audit_log_at').on(t.at)],
)

// failed login counters, keyed `ip:<address>` or `email:<address>`
export const rateLimits = sqliteTable('rate_limits', {
  key: text('key').primaryKey(),
  count: integer('count').notNull(),
  windowStart: text('window_start').notNull(),
})

// Work that outlasts one request, such as waiting for Facebook to process a
// video. Each poll of the job moves it one step on.
export const jobs = sqliteTable('jobs', {
  id: text('id').primaryKey(),
  kind: text('kind').notNull(),
  // processing, finishing, done or failed
  status: text('status').notNull(),
  // JSON: what was asked for, and what has been learned so far
  input: text('input').notNull(),
  result: text('result'),
  error: text('error'),
  createdBy: text('created_by').notNull(),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
})

// lets a repeated create request return the records the first one made
export const idempotencyKeys = sqliteTable('idempotency_keys', {
  key: text('key').primaryKey(),
  userId: text('user_id').notNull(),
  tableName: text('table_name').notNull(),
  recordIds: text('record_ids').notNull(),
  createdAt: text('created_at').notNull(),
})

// Mailboxes connected on the Emails page (src/emails). The emails themselves
// stay with Microsoft or Google; only the login for each mailbox is kept.
export const mailboxes = sqliteTable(
  'mailboxes',
  {
    id: text('id').primaryKey(),
    // microsoft or google
    provider: text('provider').notNull(),
    email: text('email').notNull(),
    name: text('name'),
    // the long-lived login and the short-lived token made from it, both encrypted with EMAILS_TOKEN_KEY
    refreshEnc: text('refresh_enc').notNull(),
    accessEnc: text('access_enc'),
    // unix seconds
    accessExpires: integer('access_expires').notNull().default(0),
    // ok, or reconnect once the provider has ended the login
    status: text('status').notNull().default('ok'),
    lastError: text('last_error'),
    createdAt: text('created_at').notNull(),
    refreshedAt: text('refreshed_at'),
    // 1 when the sign-in also allowed setting inbox rules (src/emails/rules.ts)
    canRules: integer('can_rules').notNull().default(0),
    // the supplier whose private link added it, if one did (src/emails/suppliers.ts)
    supplierId: text('supplier_id'),
  },
  (t) => [uniqueIndex('idx_mailboxes_provider_email').on(t.provider, t.email)],
)

// People outside the team who connect mailboxes through a private link. The
// link's key is stored hashed for looking it up, and encrypted so an admin can copy the link again.
export const emailSuppliers = sqliteTable(
  'email_suppliers',
  {
    id: text('id').primaryKey(),
    name: text('name').notNull(),
    keyHash: text('key_hash').notNull(),
    keyEnc: text('key_enc').notNull(),
    // 0 once the link is switched off
    active: integer('active').notNull().default(1),
    createdBy: text('created_by'),
    createdAt: text('created_at').notNull(),
  },
  (t) => [uniqueIndex('idx_email_suppliers_key_hash').on(t.keyHash)],
)

// Inbox rules written once on the Emails page and set inside every connected
// mailbox, so Outlook or Gmail applies them itself as mail arrives.
export const emailRules = sqliteTable('email_rules', {
  id: text('id').primaryKey(),
  // an email matches when it has every text that is filled in
  fromContains: text('from_contains').notNull().default(''),
  subjectContains: text('subject_contains').notNull().default(''),
  bodyContains: text('body_contains').notNull().default(''),
  // delete (to Deleted Items / Trash) or read (mark as read)
  action: text('action').notNull(),
  // active, or removing while it is still being taken out of mailboxes
  status: text('status').notNull().default('active'),
  createdBy: text('created_by'),
  createdAt: text('created_at').notNull(),
})

// One row per rule per mailbox: the id the provider gave the rule there, or why it could not be set
export const emailRuleMailboxes = sqliteTable(
  'email_rule_mailboxes',
  {
    ruleId: text('rule_id').notNull(),
    mailboxId: text('mailbox_id').notNull(),
    providerRuleId: text('provider_rule_id'),
    error: text('error'),
    syncedAt: text('synced_at').notNull(),
  },
  (t) => [primaryKey({ columns: [t.ruleId, t.mailboxId] })],
)
