import { nowIso, rows, sql } from '../lib/d1'
import { allMailboxes, withToken, type Mailbox } from './mailboxes'
import type { OldQuery } from './provider'

// Auto-delete rules. A rule belongs to one mailbox and says: emails that match,
// once they are older than so many hours, go to that mailbox's Trash or Deleted
// Items. Outlook and Gmail have no rule of their own that waits, so this Worker
// runs them every hour (the cron in wrangler.template.jsonc) and the page can
// run one on the spot.

export interface CleanupRule {
  id: string
  mailbox_id: string
  from_contains: string
  subject_contains: string
  // a Gmail label or an Outlook folder, by name; '' for anywhere
  label: string
  older_than_hours: number
  // 0 while paused
  active: number
  last_run_at: string | null
  last_moved: number
  total_moved: number
  last_error: string | null
  created_at: string
}

// The cron every auto-delete run starts from; src/index.ts tells it apart from the nightly one
export const CLEANUP_CRON = '15 * * * *'

// emails looked for, and moved, in one step
const BATCH = 50
// steps per rule in one hourly run: a backlog drains over a few hours instead of outliving the run
const HOURLY_STEPS = 6

export const allCleanupRules = async () => (await rows(sql('SELECT * FROM email_cleanup_rules ORDER BY created_at'))) as unknown as CleanupRule[]

export async function oneCleanupRule(id: string) {
  const [rule] = (await rows(sql('SELECT * FROM email_cleanup_rules WHERE id = ?', id))) as unknown as CleanupRule[]
  return rule
}

export const queryOf = (rule: Pick<CleanupRule, 'from_contains' | 'subject_contains' | 'label' | 'older_than_hours'>, nowSeconds = Math.floor(Date.now() / 1000)): OldQuery => ({
  from: rule.from_contains,
  subject: rule.subject_contains,
  label: rule.label,
  before: nowSeconds - rule.older_than_hours * 3600,
})

// The emails a rule would move right now, at most `size` of them. Nothing is changed.
export const findMatches = (mailbox: Mailbox, rule: Parameters<typeof queryOf>[0], size = BATCH) =>
  withToken(mailbox, (token, provider) => provider.findOld(token, mailbox.id, queryOf(rule), size))

// One step: find a batch and move it. `more` says the batch was full, so there may be another.
export async function cleanupStep(mailbox: Mailbox, rule: CleanupRule) {
  const ids = await findMatches(mailbox, rule)
  if (ids.length === 0) return { moved: 0, more: false, error: '' }
  const result = await withToken(mailbox, (token, provider) => provider.trashMany(token, ids))
  // a batch that moved nothing would be found again forever
  return { moved: result.moved, more: ids.length === BATCH && result.moved > 0, error: result.error }
}

const record = (rule: CleanupRule, moved: number, error: string) =>
  sql('UPDATE email_cleanup_rules SET last_run_at = ?, last_moved = ?, total_moved = total_moved + ?, last_error = ? WHERE id = ?', nowIso(), moved, moved, error ? error.slice(0, 300) : null, rule.id).run()

// Runs one rule for up to `steps` batches and writes down what happened
export async function runCleanupRule(mailbox: Mailbox, rule: CleanupRule, steps: number) {
  let moved = 0
  let more = false
  let error = ''
  try {
    for (let step = 0; step < steps; step++) {
      const result = await cleanupStep(mailbox, rule)
      moved += result.moved
      more = result.more
      error = result.error
      if (!result.more) break
    }
  } catch (err) {
    error = (err as Error).message
    more = false
  }
  await record(rule, moved, error)
  return { moved, more, error }
}

// Run from the hourly cron: every rule that is switched on, in every mailbox whose login still works
export async function runAllCleanup() {
  const mailboxes = new Map((await allMailboxes()).map((mailbox) => [mailbox.id, mailbox]))
  let moved = 0
  for (const rule of await allCleanupRules()) {
    if (!rule.active) continue
    const mailbox = mailboxes.get(rule.mailbox_id)
    if (!mailbox || mailbox.status !== 'ok') continue
    const result = await runCleanupRule(mailbox, rule, HOURLY_STEPS)
    moved += result.moved
    if (result.error) console.error(`[emails] auto-delete in ${mailbox.email} failed: ${result.error}`)
  }
  console.log(`[emails] auto-delete moved ${moved} emails`)
}

// A mailbox that leaves Emails takes its auto-delete rules with it
export const forgetMailboxCleanup = (mailboxId: string) => sql('DELETE FROM email_cleanup_rules WHERE mailbox_id = ?', mailboxId)
