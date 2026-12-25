import type { FieldMapping } from '@ops/shared'
import { Router } from 'express'
import { currentUser } from '../auth/session'
import { receivedValues } from '../data/profiles'
import { getTable } from '../data/registry'
import { otherPosition } from '../data/write'
import { batch, nowIso, rows, sql, type Row } from '../lib/d1'
import { conflict, forbidden, invalid, notFound } from '../lib/errors'
import { RECORD_ID } from '../lib/ids'
import { isAdmin } from '../permissions'

// Merging two profile records that are the same person (Jay, 2026-12-26): one typed into the Profile Hub from a
// supplier line, the other made when the profile's Facebook login was stored. It is a route of its own, not the
// generic data API, because the links, the fields and the removal of the leftover record have to happen
// together or not at all, which separate PATCH and DELETE calls cannot promise.
//
// What a merge does to the record that is KEPT:
//   - the Facebook login (token, its end date, the app's id for the profile, last sync) comes from whichever
//     record has one; two records that each hold a DIFFERENT login are two people and are refused
//   - a blank field is filled from the other record; a filled one is never overwritten, unless the caller
//     names it in `take` (the fields both records fill differently are listed by the preview)
//   - what the supplier delivered (`original_data`) and the roles per business (`bm_roles`) are joined key by
//     key, the kept record's value winning
//   - the other record's Business Managers, pages, ad accounts, files, Master / tool roles and Setups slots
//     move to it
// Then the other record is deleted.
//
// All or nothing: the merge is ONE transaction, and its first two statements compare BOTH records, column by
// column, and every setup that names the other record, with what was read to plan it. If anything differs (a
// save, a sync, another merge, a setup edited or added in between) those statements fail on purpose, the
// transaction is rolled back and nothing at all is written. Links, roles and files are moved by the database
// itself inside that transaction, so there is nothing of theirs to read too early.
export const profilesRouter = Router()

type Junction = Extract<FieldMapping, { kind: 'junction' }>

// the stored login travels as one piece
const LOGIN = ['permanent_token', 'permanent_token_end_date', 'token_valid', 'profile_id', 'last_sync']
// never merged: the record's own identity and dates, and whether staff hid it
const OWN = new Set(['id', 'created_at', 'updated_at', 'hidden'])
// joined key by key
const KEYED = new Set(['original_data', 'bm_roles'])
// filled when blank, but a difference is not something to ask about: the sync renames a profile from Facebook,
// the status is the kept record's, and the two dates follow the fields they belong to
const QUIET = new Set(['profile_name', 'profile_status', 'received_locked_at', 'setup_completed_on'])

const blank = (value: unknown) => value === null || value === undefined || String(value).trim() === ''
const hasLogin = (row: Row) => !blank(row.permanent_token)
const same = (a: unknown, b: unknown) => String(a).trim() === String(b).trim()

function object(raw: unknown): Record<string, unknown> {
  try {
    const parsed: unknown = typeof raw === 'string' && raw.trim() ? JSON.parse(raw) : {}
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {}
  } catch {
    return {}
  }
}

// column -> the name the dashboard shows for it
function fieldNames() {
  const names = new Map<string, string>()
  for (const [name, field] of getTable('profiles').fields) if (field.kind === 'column' && !names.has(field.column)) names.set(field.column, name)
  return names
}

export interface MergePlan {
  // column -> new value on the kept record
  set: Record<string, unknown>
  // columns filled from the other record because the kept one had none
  filled: string[]
  // columns both records fill differently; `taken` = the caller chose the other record's value
  conflicts: { column: string; keep: unknown; from: unknown; taken: boolean }[]
  // the login is on the other record and moves to the kept one
  loginMoves: boolean
  // delivered values (keys of original_data) the two records hold differently; the kept record's stay
  receivedDiffer: string[]
}

// What the kept record becomes. Pure: the same answer for the preview and for the merge itself.
export function planMerge(keep: Row, from: Row, take: Set<string>): MergePlan {
  if (hasLogin(keep) && hasLogin(from) && !same(keep.profile_id, from.profile_id)) {
    throw conflict('Each of these records holds its own Facebook login, so they are two different profiles. They cannot be merged.')
  }
  // the UID a profile arrived with is its identity: two records that carry different ones are two people
  const [mine, theirs] = [realUids(keep), realUids(from)]
  if (mine.size && theirs.size && ![...mine].some((uid) => theirs.has(uid))) {
    throw conflict('These records carry different Facebook UIDs, so they are two different profiles. They cannot be merged.')
  }
  const plan: MergePlan = { set: {}, filled: [], conflicts: [], loginMoves: !hasLogin(keep) && hasLogin(from), receivedDiffer: [] }
  for (const column of Object.keys(keep)) {
    if (OWN.has(column)) continue
    const mine = keep[column]
    const theirs = from[column]
    if (LOGIN.includes(column)) {
      if (plan.loginMoves) plan.set[column] = theirs ?? null
    } else if (column === 'original_data') {
      // what was delivered: only values that are there count, and the kept record's are never replaced
      const a = receivedValues(mine)
      const b = receivedValues(theirs)
      plan.receivedDiffer = Object.keys(b).filter((key) => key in a && !same(a[key], b[key]))
      if (Object.keys(b).some((key) => !(key in a))) {
        plan.set[column] = JSON.stringify({ ...b, ...a }, null, 2)
        plan.filled.push(column)
      }
    } else if (KEYED.has(column)) {
      const a = object(mine)
      const b = object(theirs)
      if (Object.keys(b).some((key) => !(key in a))) {
        plan.set[column] = JSON.stringify({ ...b, ...a })
        plan.filled.push(column)
      }
    } else if (typeof mine === 'number' || typeof theirs === 'number') {
      // a tick (setup complete, the old SOP steps): ticked if either record has it ticked
      if (!mine && theirs) {
        plan.set[column] = theirs
        plan.filled.push(column)
      }
    } else if (blank(theirs) || (!blank(mine) && same(mine, theirs))) {
      continue
    } else if (blank(mine)) {
      plan.set[column] = theirs
      plan.filled.push(column)
    } else if (!QUIET.has(column)) {
      const taken = take.has(column)
      plan.conflicts.push({ column, keep: mine, from: theirs, taken })
      if (taken) plan.set[column] = theirs
    }
  }
  // the lock on the delivered data comes with it
  if ('original_data' in plan.set && blank(keep.received_locked_at)) plan.set.received_locked_at = from.received_locked_at ?? nowIso()
  return plan
}

// a setup's saved slots with one record id swapped for another: in its lists (each id once) and in the
// "<item id>|<bm id>" keys and pairs it keeps beside them
function swapId(value: unknown, from: string, keep: string): unknown {
  const text = (s: string) => s.split('|').map((part) => (part === from ? keep : part)).join('|')
  if (typeof value === 'string') return text(value)
  if (Array.isArray(value)) {
    const out = value.map((item) => swapId(item, from, keep))
    return out.filter((item, index) => typeof item !== 'string' || out.indexOf(item) === index)
  }
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, item]) => [text(key), swapId(item, from, keep)]))
  return value
}

// one setup's slots after the swap: a record that would now sit in a main slot and in the backup slot of the same
// kind keeps the main one
function swapSlots(raw: string, from: string, keep: string) {
  const slots = swapId(JSON.parse(raw), from, keep) as Record<string, unknown>
  for (const [backup, list] of Object.entries(slots)) {
    const main = backup.startsWith('backup') ? slots[backup.charAt(6).toLowerCase() + backup.slice(7)] : undefined
    if (Array.isArray(list) && Array.isArray(main)) slots[backup] = list.filter((id) => !main.includes(id))
  }
  return JSON.stringify(slots)
}

async function load(keepId: string, fromId: string) {
  if (!RECORD_ID.test(keepId)) throw invalid('Not a profile id', 'id')
  if (!RECORD_ID.test(fromId)) throw invalid('from must be a profile id', 'from')
  if (keepId === fromId) throw invalid('A profile cannot be merged with itself', 'from')
  const found = await rows(sql('SELECT * FROM profiles WHERE id IN (?, ?)', keepId, fromId))
  const keep = found.find((row) => row.id === keepId)
  const from = found.find((row) => row.id === fromId)
  if (!keep) throw notFound(`Profile ${keepId}`)
  if (!from) throw notFound(`Profile ${fromId}`)
  return { keep, from }
}

// A mark of both records exactly as they are, every column: the preview hands it out and the merge asks for it
// back, so what was confirmed on screen is what is merged. It is a hash; nothing can be read out of it.
async function fingerprint(keep: Row, from: Row) {
  const whole = (row: Row) => Object.keys(row).sort().map((column) => [column, row[column] ?? null])
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify([whole(keep), whole(from)])))
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('')
}

// The setups that name a record, with their slots as they will be once `from` is swapped for `keep`. A setup whose
// saved slots cannot be read cannot be rewritten, so a merge that would leave the removed id in it is refused.
async function setupsNaming(fromId: string, keepId: string) {
  return (await rows(sql(`SELECT id, name, slots FROM fb_setups WHERE instr(coalesce(slots, ''), ?) > 0`, fromId))).map((row) => {
    try {
      return { id: row.id as string, before: row.slots as string, after: swapSlots(row.slots as string, fromId, keepId) }
    } catch {
      throw conflict(`The setup “${row.name ?? row.id}” holds this profile, but its saved slots cannot be read. Open that setup and save it again (or delete it), then merge.`)
    }
  })
}

const junctions = () => [...getTable('profiles').fields.values()].filter((field): field is Junction => field.kind === 'junction')
// the real Facebook UIDs a record carries (the one it arrived with); the id Facebook gives OUR APP for a profile is
// a different number and is never proof of who it is
// Only a number of at least eight digits is taken for one: "unknown", "n/a" or a half-typed value proves nothing.
const realUids = (row: Row) => new Set([row.uid, row.profile_fb_uid].map((value) => String(value ?? '').trim()).filter((value) => /^\d{8,}$/.test(value)))

// How sure it is that two records are the same person: they share a real Facebook UID, or only their names are the
// same, or nothing ties them together. Anything short of a shared UID has to be confirmed by the person merging.
export type Evidence = 'uid' | 'name' | 'none'
export function evidenceOf(keep: Row, from: Row): Evidence {
  // proof is one UID per record, the same on both: a record whose own two UID fields disagree is not sure of itself
  const [mine, theirs] = [[...realUids(keep)], [...realUids(from)]]
  if (mine.length === 1 && theirs.length === 1 && mine[0] === theirs[0]) return 'uid'
  const plain = (value: unknown) => String(value ?? '').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '')
  return plain(keep.profile_name) !== '' && plain(keep.profile_name) === plain(from.profile_name) ? 'name' : 'none'
}

// what the confirm box shows of each record, so two with the same name can still be told apart
const summary = (row: Row) => {
  const uid = [...realUids(row)][0] ?? ''
  return {
    id: row.id as string,
    name: (row.profile_name as string | null) ?? '',
    hasLogin: hasLogin(row),
    updatedAt: row.updated_at as string,
    uid,
    // the app's own id for the profile, when it is not just a copy of the UID (a hub entry is saved with both the same)
    appId: !blank(row.profile_id) && String(row.profile_id).trim() !== uid ? String(row.profile_id).trim() : '',
    email: (row.profile_email as string | null) ?? '',
    supplier: (row.supplier as string | null) ?? '',
    createdAt: row.created_at as string,
  }
}

// What a merge would do, for the confirm box. Reads only.
export async function previewMerge(keepId: string, fromId: string) {
  const { keep, from } = await load(keepId, fromId)
  const plan = planMerge(keep, from, new Set())
  // refused here already, so the confirm box never offers a merge that cannot be done
  await setupsNaming(fromId, keepId)
  const names = fieldNames()
  const label = (column: string) => names.get(column) ?? column
  const links = junctions()
  const [counts] = await rows(
    sql(
      `SELECT ${links
        .map((j, index) => `(SELECT count(*) FROM ${j.table} a WHERE a.${j.selfColumn} = ?2 AND NOT EXISTS (SELECT 1 FROM ${j.table} b WHERE b.${j.selfColumn} = ?1 AND b.${j.otherColumn} = a.${j.otherColumn})) AS link${index}`)
        .join(', ')},
         (SELECT count(*) FROM master_profile WHERE profile_id = ?2) AS roles,
         (SELECT count(*) FROM fb_setups WHERE instr(coalesce(slots, ''), ?2) > 0) AS setups,
         (SELECT count(*) FROM attachments WHERE table_name = 'profiles' AND record_id = ?2) AS files`,
      keepId,
      fromId,
    ),
  )
  return {
    keep: summary(keep),
    from: summary(from),
    fingerprint: await fingerprint(keep, from),
    evidence: evidenceOf(keep, from),
    loginMoves: plan.loginMoves,
    filled: plan.filled.map(label),
    conflicts: plan.conflicts.map(({ column, keep: mine, from: theirs }) => ({ column, field: label(column), keep: mine, from: theirs })),
    receivedDiffer: plan.receivedDiffer,
    moves: {
      ...Object.fromEntries(links.map((j, index) => [j.target, Number(counts[`link${index}`])])),
      roles: Number(counts.roles),
      setups: Number(counts.setups),
      files: Number(counts.files),
    },
  }
}

// A statement that does nothing when `ok` holds and fails when it does not, which rolls the whole transaction back
// (SQLite has no RAISE outside a trigger; json() of a text that is not JSON is the error it can be made to give).
const REFUSED = 'merge-refused-something-changed'
const mustHold = (ok: string) => `SELECT CASE WHEN ${ok} THEN 1 ELSE json('${REFUSED}') END AS held`

// The merge. `seen` is the preview's fingerprint of both records: if either has changed in any column since the
// confirm box was drawn, nothing is merged.
// `sure` is the person's own word that the two are the same profile; it is asked for whenever the records do not
// share a real Facebook UID (see evidenceOf).
export async function mergeProfiles(keepId: string, fromId: string, take: string[], seen: unknown, actorId: string | null, sure = false) {
  if (typeof seen !== 'string' || !seen) throw invalid('seen must be the fingerprint the preview gave', 'seen')
  const { keep, from } = await load(keepId, fromId)
  const CHANGED = 'Something changed since you looked (one of the two profiles, or a setup that holds one). Nothing was merged; open the merge again.'
  if (seen !== (await fingerprint(keep, from))) throw conflict(CHANGED)
  const evidence = evidenceOf(keep, from)
  if (evidence !== 'uid' && !sure) throw invalid('These records do not share a Facebook UID. Confirm that they are the same profile before merging.', 'sure')
  const plan = planMerge(keep, from, new Set(take))
  const unknown = take.filter((column) => !plan.conflicts.some((c) => c.column === column))
  if (unknown.length) throw invalid(`Not a field the two records fill differently: ${unknown.join(', ')}`, 'take')

  const setups = await setupsNaming(fromId, keepId)
  const now = nowIso()
  // a record exactly as it was read: every column compared (`IS` also matches an empty one), so a change that
  // left `updated_at` alone, or was made in the same millisecond, is still seen
  const asRead = (row: Row) => {
    const columns = Object.keys(row)
    return sql(mustHold(`(SELECT count(*) FROM profiles WHERE ${columns.map((column, index) => `${column} IS ?${index + 1}`).join(' AND ')}) = 1`), ...columns.map((column) => row[column]))
  }
  const columns = Object.keys(plan.set)
  const statements = [
    asRead(keep),
    asRead(from),
    // the setups that name the other record are exactly the ones that were read, each with the slots that were read
    sql(
      mustHold(
        `NOT EXISTS (SELECT 1 FROM fb_setups s WHERE instr(coalesce(s.slots, ''), ?1) > 0
           AND NOT EXISTS (SELECT 1 FROM json_each(?2) e WHERE json_extract(e.value, '$.id') = s.id AND json_extract(e.value, '$.before') = s.slots))
         AND NOT EXISTS (SELECT 1 FROM json_each(?2) e
           WHERE NOT EXISTS (SELECT 1 FROM fb_setups s WHERE s.id = json_extract(e.value, '$.id') AND s.slots = json_extract(e.value, '$.before')))`,
      ),
      fromId,
      JSON.stringify(setups.map(({ id, before }) => ({ id, before }))),
    ),
    // the other record's links, added after the kept record's own; a link both have stays as the kept one has it
    ...junctions().map((j) =>
      sql(
        `INSERT INTO ${j.table} (${j.selfColumn}, ${j.otherColumn}, ${j.positionColumn}, ${otherPosition(j)})
         SELECT ?1, a.${j.otherColumn},
           coalesce((SELECT max(x.${j.positionColumn}) + 1 FROM ${j.table} x WHERE x.${j.selfColumn} = ?1), 0) + row_number() OVER (ORDER BY a.${j.positionColumn}) - 1,
           a.${otherPosition(j)}
         FROM ${j.table} a WHERE a.${j.selfColumn} = ?2
         ON CONFLICT (${j.selfColumn}, ${j.otherColumn}) DO NOTHING`,
        keepId,
        fromId,
      ),
    ),
    // Master Profile and the tool rows that pointed at the other record
    sql('UPDATE master_profile SET profile_id = ?1, updated_at = ?3 WHERE profile_id = ?2', keepId, fromId, now),
    // every file of the other record, after the kept record's own files of the same field: none is dropped
    sql(
      `UPDATE attachments SET record_id = ?1,
         position = position + coalesce((SELECT max(k.position) + 1 FROM attachments k WHERE k.table_name = 'profiles' AND k.record_id = ?1 AND k.field_name = attachments.field_name), 0)
       WHERE table_name = 'profiles' AND record_id = ?2`,
      keepId,
      fromId,
    ),
    ...setups.filter((setup) => setup.after !== setup.before).map((setup) => sql('UPDATE fb_setups SET slots = ?1, updated_at = ?2 WHERE id = ?3', setup.after, now, setup.id)),
    sql(
      `UPDATE profiles SET ${columns.map((column, index) => `${column} = ?${index + 3}`).join(', ')}${columns.length ? ', ' : ''}updated_at = ?2 WHERE id = ?1`,
      keepId,
      now,
      ...columns.map((column) => plan.set[column]),
    ),
    // names of what moved, never a value
    sql(
      `INSERT INTO audit_log (at, user_id, action, table_name, record_id, detail) VALUES (?1, ?2, 'profile_merge', 'profiles', ?3, ?4)`,
      now,
      actorId,
      keepId,
      JSON.stringify({ from: fromId, evidence, loginMoved: plan.loginMoves, filled: plan.filled, took: take, setups: setups.map((setup) => setup.id) }),
    ),
    // last: the other record, and with it (by the tables' own rule) the links it still held
    sql('DELETE FROM profiles WHERE id = ?', fromId),
  ]
  try {
    await batch(statements)
  } catch (error) {
    if (String((error as Error)?.message ?? error).includes('JSON')) throw conflict(CHANGED)
    throw error
  }
  return { merged: true, kept: keepId, removed: fromId }
}

const admin = (res: Parameters<typeof currentUser>[0]) => {
  const user = currentUser(res)
  if (!isAdmin(user.role)) throw forbidden()
  return user
}

// GET /profiles/:id/merge/:from: what merging :from into :id would do
profilesRouter.get('/profiles/:id/merge/:from', async (req, res) => {
  admin(res)
  res.set('Cache-Control', 'no-store')
  res.json(await previewMerge(req.params.id, req.params.from))
})

// POST /profiles/:id/merge { from, take?: [column], seen: <the preview's fingerprint>, sure?: true }: merges :from into :id and deletes :from
profilesRouter.post('/profiles/:id/merge', async (req, res) => {
  const user = admin(res)
  const body = (req.body ?? {}) as { from?: unknown; take?: unknown; seen?: unknown; sure?: unknown }
  if (typeof body.from !== 'string') throw invalid('from must be a profile id', 'from')
  const take = body.take === undefined ? [] : body.take
  if (!Array.isArray(take) || take.some((column) => typeof column !== 'string')) throw invalid('take must be a list of field columns', 'take')
  res.json(await mergeProfiles(req.params.id, body.from, take as string[], body.seen, user.id, body.sure === true))
})
