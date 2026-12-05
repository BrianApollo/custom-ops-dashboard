import { nowIso, rows, sql } from '../lib/d1'
import { allMailboxes, withToken, type Mailbox } from './mailboxes'
import type { EmailRule } from './provider'

// Inbox rules. A rule is written once here and then set inside every connected
// mailbox, so Outlook or Gmail applies it itself the moment an email arrives;
// nothing here has to be running. `email_rule_mailboxes` remembers the id each
// mailbox gave the rule, which is what lets it be taken out again.

export interface RuleRow {
  id: string
  from_contains: string
  subject_contains: string
  body_contains: string
  action: 'delete' | 'read'
  // active, or removing while it is still being taken out of mailboxes
  status: string
  created_at: string
}

interface Link {
  rule_id: string
  mailbox_id: string
  provider_rule_id: string | null
  error: string | null
}

export const allRules = async () => (await rows(sql('SELECT * FROM email_rules ORDER BY created_at'))) as unknown as RuleRow[]
export const allLinks = async () => (await rows(sql('SELECT * FROM email_rule_mailboxes'))) as unknown as Link[]

const asRule = (row: RuleRow): EmailRule => ({ from: row.from_contains, subject: row.subject_contains, body: row.body_contains, action: row.action })

// a rule being removed is gone once no mailbox still has it
const dropFinished = () =>
  sql("DELETE FROM email_rules WHERE status = 'removing' AND NOT EXISTS (SELECT 1 FROM email_rule_mailboxes l WHERE l.rule_id = email_rules.id AND l.provider_rule_id IS NOT NULL)")

// Brings one mailbox in line: sets the rules it is missing and takes out the
// ones being removed. Failures are recorded per rule and tried again next time.
export async function syncMailbox(mailbox: Mailbox) {
  const result = { applied: 0, removed: 0, failed: 0 }
  if (mailbox.status !== 'ok' || !mailbox.can_rules) return result
  const links = new Map(((await rows(sql('SELECT * FROM email_rule_mailboxes WHERE mailbox_id = ?', mailbox.id))) as unknown as Link[]).map((link) => [link.rule_id, link]))

  for (const rule of await allRules()) {
    const link = links.get(rule.id)
    try {
      if (rule.status === 'active' && !link?.provider_rule_id) {
        const id = await withToken(mailbox, (token, provider) => provider.createRule(token, asRule(rule)))
        await sql(
          `INSERT INTO email_rule_mailboxes (rule_id, mailbox_id, provider_rule_id, error, synced_at) VALUES (?, ?, ?, NULL, ?)
           ON CONFLICT (rule_id, mailbox_id) DO UPDATE SET provider_rule_id = excluded.provider_rule_id, error = NULL, synced_at = excluded.synced_at`,
          rule.id,
          mailbox.id,
          id,
          nowIso(),
        ).run()
        result.applied++
      } else if (rule.status === 'removing' && link) {
        const providerId = link.provider_rule_id
        if (providerId) await withToken(mailbox, (token, provider) => provider.deleteRule(token, providerId))
        await sql('DELETE FROM email_rule_mailboxes WHERE rule_id = ? AND mailbox_id = ?', rule.id, mailbox.id).run()
        result.removed++
      }
    } catch (err) {
      result.failed++
      await sql(
        `INSERT INTO email_rule_mailboxes (rule_id, mailbox_id, provider_rule_id, error, synced_at) VALUES (?, ?, NULL, ?, ?)
         ON CONFLICT (rule_id, mailbox_id) DO UPDATE SET error = excluded.error, synced_at = excluded.synced_at`,
        rule.id,
        mailbox.id,
        (err as Error).message.slice(0, 300),
        nowIso(),
      ).run()
    }
  }
  await dropFinished().run()
  return result
}

// A mailbox that leaves Emails takes its rule records with it. The rules stay
// inside the mailbox itself; signing it in again picks them back up.
export const forgetMailboxRules = (mailboxId: string) => [sql('DELETE FROM email_rule_mailboxes WHERE mailbox_id = ?', mailboxId), dropFinished()]

// Run from the nightly cron: whatever a mailbox is still missing, or still has to lose
export async function syncAllRules() {
  for (const mailbox of await allMailboxes()) {
    try {
      await syncMailbox(mailbox)
    } catch (err) {
      console.error(`Rules for ${mailbox.email} could not be synced`, err)
    }
  }
}
