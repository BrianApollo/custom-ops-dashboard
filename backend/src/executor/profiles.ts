import { WorkflowEntrypoint, type WorkflowEvent, type WorkflowStep, type WorkflowStepConfig } from 'cloudflare:workers'
import { settings } from '../env'
import { syncProfile } from '../facebook/sync'
import { refreshProfileToken } from '../facebook/tokens'
import { rows, sql } from '../lib/d1'

// The two scheduled profile jobs:
//   sync     every Monday 08:00 Bangkok: each profile with a token is synced from Facebook
//   refresh  the 1st, 11th and 21st of each month 07:30 Bangkok: each profile's token is exchanged for a fresh one
//            (a fresh token lasts 60 days, so a missed run still leaves weeks of slack)
// Each runs as one Workflow, one step per profile, so a profile that fails is
// retried on its own and does not stop the rest. Results are in audit_log
// (facebook_sync, facebook_token_refresh) and in the Workflow's output.

export type ProfileJob = 'sync' | 'refresh'

// the crons in wrangler.template.jsonc that start each job
export const PROFILE_CRONS: Record<string, ProfileJob> = {
  '0 1 * * 1': 'sync',
  '30 0 1,11,21 * *': 'refresh',
}

export interface ProfileJobParams {
  job: ProfileJob
}

const STEP: WorkflowStepConfig = { retries: { limit: 1, delay: '1 minute', backoff: 'constant' }, timeout: '10 minutes' }

export class ProfileJobWorkflow extends WorkflowEntrypoint<Env, ProfileJobParams> {
  async run(event: WorkflowEvent<ProfileJobParams>, step: WorkflowStep) {
    const { job } = event.payload
    const ids = await step.do('list profiles', async () => {
      // Banned / Inactive profiles are left alone; Active and Check ones are tried
      const found = await rows(
        sql(`SELECT id FROM profiles WHERE permanent_token IS NOT NULL AND permanent_token != '' AND coalesce(profile_status, '') NOT IN ('Banned', 'Inactive') ORDER BY created_at, id`),
      )
      return found.map((row) => row.id as string)
    })

    const results: { profileId: string; ok: boolean; detail: string }[] = []
    for (const profileId of ids) {
      try {
        const detail = await step.do(`${job} ${profileId}`, STEP, async () => {
          if (job === 'refresh') {
            const refreshed = await refreshProfileToken(profileId, null)
            return `token ends ${refreshed.expiresOn}${refreshed.isValid ? '' : ', not valid'}`
          }
          const { counts } = await syncProfile(profileId, null)
          return `${counts.bms} BMs, ${counts.adAccounts} ad accounts, ${counts.pixels} pixels, ${counts.pages} pages, ${counts.errors} errors`
        })
        results.push({ profileId, ok: true, detail })
      } catch (error) {
        results.push({ profileId, ok: false, detail: String((error as Error)?.message ?? error) })
      }
    }
    const failed = results.filter((r) => !r.ok).length
    console.log(`[profiles] ${job}: ${results.length} profile(s), ${failed} failed`)
    return { job, results }
  }
}

// Starts a job. A scheduled start is named by the job and the day, so a cron
// that fires twice starts it only once; a start by hand always runs.
export async function startProfileJob(job: ProfileJob, at: Date, byHand = false) {
  const id = `${job}-${at.toISOString().slice(0, 10)}${byHand ? `-manual-${at.getTime()}` : ''}`
  try {
    const instance = await settings.PROFILE_JOBS.create({ id, params: { job } })
    return { job, instanceId: instance.id }
  } catch (error) {
    console.error(`[profiles] ${job} did not start as ${id}:`, error)
    throw error
  }
}
