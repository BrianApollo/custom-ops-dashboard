import type { FacebookClient, FbObject } from '../lib/facebook'

// What a business's own system user is given on each kind of asset the business holds, so its token can read
// and run them. The first list of tasks is tried, then the shorter one (some pages and pixels refuse the full
// list). The same calls were run by hand on KF BM 01 on 2026-12-18 (skill accotta-pixel-share).
const SYSTEM_USER_ASSETS = [
  {
    kind: 'ad account',
    edges: ['owned_ad_accounts', 'client_ad_accounts'],
    assigned: 'assigned_ad_accounts',
    tasks: [['MANAGE', 'ADVERTISE', 'ANALYZE']],
  },
  {
    kind: 'page',
    edges: ['owned_pages', 'client_pages'],
    assigned: 'assigned_pages',
    tasks: [
      ['MANAGE', 'CREATE_CONTENT', 'MODERATE', 'ADVERTISE', 'ANALYZE'],
      ['ADVERTISE', 'ANALYZE'],
    ],
  },
  // Facebook has no list of a system user's pixels, so each pixel is asked who it is assigned to
  {
    kind: 'pixel',
    edges: ['owned_pixels', 'client_pixels'],
    assigned: undefined,
    tasks: [
      ['EDIT', 'ANALYZE', 'UPLOAD', 'ADVERTISE'],
      ['ADVERTISE', 'ANALYZE'],
    ],
  },
] as const

export interface AssignOutcome {
  // given now (or, on a dry run, what would be given)
  assigned: number
  already: number
  failed: { kind: string; name: string; message: string }[]
}

const bare = (id: unknown) => String(id).replace(/^act_/, '')

// Gives a business's system user access to every ad account, page and pixel the business holds: its own and the
// ones shared with it. Only adds access; nothing is removed and no ownership is claimed. `admin` must be a login
// that is an admin of the business, because a system user cannot assign to itself. A dry run only reads.
export async function assignToSystemUser(admin: Pick<FacebookClient, 'list' | 'batch'>, fbBmId: string, systemUserId: string, dryRun: boolean): Promise<AssignOutcome> {
  const outcome: AssignOutcome = { assigned: 0, already: 0, failed: [] }
  for (const group of SYSTEM_USER_ASSETS) {
    // What the business holds. A list that cannot be read stops the run with Facebook's own words: reading
    // "nothing" there would report a business as done when it was never looked at.
    const held = new Map<string, FbObject>()
    for (const edge of group.edges) {
      const items = await admin.list(`${fbBmId}/${edge}`, {
        fields: group.kind === 'pixel' ? 'id,name,is_unavailable' : 'id,name',
        limit: 200,
      })
      // A pixel Facebook has switched off for ads is left out: assigning it is refused every time
      // (seen on Dolla H 2, 2026-12-24: 6 of its 7 shared pixels) and it could not be used anyway.
      for (const item of items) if (!item.is_unavailable) held.set(bare(item.id), item)
    }
    // what the system user has already
    const has = new Map<string, string[]>()
    if (group.assigned) {
      const mine = await admin.list(`${systemUserId}/${group.assigned}`, {
        fields: 'id,tasks',
        limit: 200,
      })
      for (const item of mine) has.set(bare(item.id), (item.tasks as string[] | undefined) ?? [...group.tasks[0]])
    } else {
      const ids = [...held.keys()]
      for (let from = 0; from < ids.length; from += 50) {
        const chunk = ids.slice(from, from + 50)
        const query = new URLSearchParams({
          business: fbBmId,
          fields: 'id,tasks',
          limit: '200',
        }).toString()
        // A pixel whose list cannot be read is NOT assigned on a guess: it is reported and left alone.
        // (Review 2026-12-24: treating an unread list as "not assigned" could send fifty writes on one refused read.)
        let results: Awaited<ReturnType<typeof admin.batch>> = []
        let refusal = ''
        try {
          results = await admin.batch(
            chunk.map((id) => ({
              method: 'GET' as const,
              relative_url: `${id}/assigned_users?${query}`,
            })),
          )
        } catch (error) {
          refusal = (error as Error).message
        }
        chunk.forEach((id, index) => {
          const result = results[index]
          // an answer with no list in it, or with more pages than were read, is not proof that access is missing
          const list = result?.body?.data
          const unread = !result || result.error || !Array.isArray(list) || Boolean((result.body?.paging as { next?: string } | undefined)?.next)
          if (unread) {
            const item = held.get(id)
            held.delete(id)
            outcome.failed.push({ kind: group.kind, name: String(item?.name ?? id), message: `Could not check who it is assigned to, so it was left alone: ${result?.error || refusal || 'incomplete answer'}` })
            return
          }
          const me = (list as FbObject[]).find((user) => String(user.id) === systemUserId)
          if (me) has.set(id, (me.tasks as string[] | undefined) ?? [])
        })
      }
    }
    let todo = [...held.values()].filter((item) => {
      const tasks = has.get(bare(item.id))
      // a page may only allow the shorter list, so having that much counts
      const enough = tasks !== undefined && group.tasks.some((list) => list.every((task) => tasks.includes(task)))
      if (enough) outcome.already++
      return !enough
    })
    if (dryRun) {
      outcome.assigned += todo.length
      continue
    }
    for (const [attempt, tasks] of group.tasks.entries()) {
      const refused: FbObject[] = []
      // Facebook takes 50 calls in one request
      for (let from = 0; from < todo.length; from += 50) {
        const chunk = todo.slice(from, from + 50)
        const results = await admin.batch(
          chunk.map((item) => ({
            method: 'POST' as const,
            relative_url: `${item.id}/assigned_users`,
            body: new URLSearchParams({
              user: systemUserId,
              tasks: JSON.stringify(tasks),
              business: fbBmId,
            }).toString(),
          })),
        )
        results.forEach((result, index) => {
          // counted only when Facebook says yes in so many words
          if (!result.error && result.body?.success === true) outcome.assigned++
          else if (result.error && attempt < group.tasks.length - 1) refused.push(chunk[index])
          else
            outcome.failed.push({
              kind: group.kind,
              name: String(chunk[index].name ?? chunk[index].id),
              message: result.error ?? 'Facebook did not confirm the assignment',
            })
        })
      }
      todo = refused
      if (!todo.length) break
    }
  }
  return outcome
}
