import { httpServerHandler } from 'cloudflare:node'
import { app } from './app'
import { CLEANUP_CRON, runAllCleanup } from './emails/cleanup'
import { refreshMailboxLogins } from './emails/mailboxes'
import { syncAllRules } from './emails/rules'
import { runNightly } from './executor/nightly'
import { PROFILE_CRONS, startProfileJob } from './executor/profiles'

// Cloudflare Workflows finds the class among the Worker's exports (wrangler.template.jsonc)
export { ImageGenerationWorkflow } from './generation/workflow'
export { VideoCheckWorkflow } from './scoring/workflow'
export { ProfileJobWorkflow } from './executor/profiles'

const PORT = 3000

app.listen(PORT)

export default {
  ...httpServerHandler({ port: PORT }),
  // each cron in wrangler.template.jsonc runs its own job
  async scheduled(controller: ScheduledController, _env: unknown, ctx: ExecutionContext) {
    const job = PROFILE_CRONS[controller.cron]
    // the nightly run also keeps the Emails page's mailbox logins alive
    // the hourly run only does the Emails page's auto-delete rules (src/emails/cleanup.ts)
    if (controller.cron === CLEANUP_CRON) {
      ctx.waitUntil(runAllCleanup().catch((error) => console.error('[emails] auto-delete did not run:', error)))
      return
    }
    ctx.waitUntil(
      job
        ? startProfileJob(job, new Date(controller.scheduledTime)).then(() => undefined)
        : Promise.allSettled([runNightly(), refreshMailboxLogins().then(syncAllRules)]).then(() => undefined),
    )
  },
} satisfies ExportedHandler
