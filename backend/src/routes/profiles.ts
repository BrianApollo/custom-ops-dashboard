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
// Then the other record is deleted. Nothing is written unless both records are exactly as they were read.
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

const junctions = () => [...getTable('profiles').fields.values()].filter((field): field is Junction => field.kind === 'junction')
const summary = (row: Row) => ({ id: row.id as string, name: (row.profile_name as string | null) ?? '', hasLogin: hasLogin(row), updatedAt: row.updated_at as string })

// What a merge would do, for the confirm box. Reads only.
export async function previewMerge(keepId: string, fromId: string) {
  const { keep, from } = await load(keepId, fromId)
  const plan = planMerge(keep, from, new Set())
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

// The merge. `seen` is each record's `updated_at` as the caller's preview showed it: every statement asks that
// both are still that, so a record changed in between (or two merges at once) changes nothing at all.
export async function mergeProfiles(keepId: string, fromId: string, take: string[], seen: { keep?: unknown; from?: unknown }, actorId: string | null) {
  const { keep, from } = await load(keepId, fromId)
  const CHANGED = 'One of the two profiles was changed since you looked. Nothing was merged; open the merge again.'
  if ((seen.keep !== undefined && seen.keep !== keep.updated_at) || (seen.from !== undefined && seen.from !== from.updated_at)) throw conflict(CHANGED)
  const plan = planMerge(keep, from, new Set(take))
  const unknown = take.filter((column) => !plan.conflicts.some((c) => c.column === column))
  if (unknown.length) throw invalid(`Not a field the two records fill differently: ${unknown.join(', ')}`, 'take')

  // the kept record's new stamp is one no earlier write can have left on it
  const stamp = nowIso()
  const now = stamp === keep.updated_at ? new Date(Date.parse(stamp) + 1).toISOString() : stamp
  // ?1 kept id, ?2 other id, ?3 / ?4 their stamps as read, ?5 the new stamp
  const base = [keepId, fromId, keep.updated_at, from.updated_at, now]
  // for the statements that never name the new stamp: a statement is given exactly the values it names
  const four = base.slice(0, 4)
  const UNTOUCHED = '(SELECT count(*) FROM profiles WHERE (id = ?1 AND updated_at = ?3) OR (id = ?2 AND updated_at = ?4)) = 2'
  // after the kept record has been written by THIS request, and the other one is still as it was read
  const MINE = 'EXISTS (SELECT 1 FROM profiles WHERE id = ?1 AND updated_at = ?5) AND EXISTS (SELECT 1 FROM profiles WHERE id = ?2 AND updated_at = ?4)'

  const setups = (await rows(sql(`SELECT id, slots FROM fb_setups WHERE instr(coalesce(slots, ''), ?) > 0`, fromId))).flatMap((row) => {
    try {
      return [{ id: row.id as string, before: row.slots as string, after: JSON.stringify(swapId(JSON.parse(row.slots as string), fromId, keepId)) }]
    } catch {
      return []
    }
  })
  const columns = Object.keys(plan.set)
  const statements = [
    // the other record's links, added after the kept record's own; a link both have stays as the kept one has it
    ...junctions().map((j) =>
      sql(
        `INSERT INTO ${j.table} (${j.selfColumn}, ${j.otherColumn}, ${j.positionColumn}, ${otherPosition(j)})
         SELECT ?1, a.${j.otherColumn},
           coalesce((SELECT max(x.${j.positionColumn}) + 1 FROM ${j.table} x WHERE x.${j.selfColumn} = ?1), 0) + row_number() OVER (ORDER BY a.${j.positionColumn}) - 1,
           a.${otherPosition(j)}
         FROM ${j.table} a WHERE a.${j.selfColumn} = ?2 AND ${UNTOUCHED}
         ON CONFLICT (${j.selfColumn}, ${j.otherColumn}) DO NOTHING`,
        ...four,
      ),
    ),
    // Master Profile and the tool rows that pointed at the other record
    sql(`UPDATE master_profile SET profile_id = ?1, updated_at = ?5 WHERE profile_id = ?2 AND ${UNTOUCHED}`, ...base),
    // files of a field the kept record has none for
    sql(
      `UPDATE attachments SET record_id = ?1 WHERE table_name = 'profiles' AND record_id = ?2 AND ${UNTOUCHED}
         AND field_name NOT IN (SELECT k.field_name FROM attachments k WHERE k.table_name = 'profiles' AND k.record_id = ?1)`,
      ...four,
    ),
    ...setups.map((setup) => sql(`UPDATE fb_setups SET slots = ?6, updated_at = ?5 WHERE id = ?7 AND slots = ?8 AND ${UNTOUCHED}`, ...base, setup.after, setup.id, setup.before)),
    // the kept record itself: from here on its stamp is this request's
    sql(
      `UPDATE profiles SET ${columns.map((column, index) => `${column} = ?${index + 6}`).join(', ')}${columns.length ? ', ' : ''}updated_at = ?5
       WHERE id = ?1 AND ${UNTOUCHED} RETURNING id`,
      ...base,
      ...columns.map((column) => plan.set[column]),
    ),
    sql(
      `INSERT INTO audit_log (at, user_id, action, table_name, record_id, detail) SELECT ?5, ?6, 'profile_merge', 'profiles', ?1, ?7 WHERE ${MINE}`,
      ...base,
      actorId,
      // names of what moved, never a value
      JSON.stringify({ from: fromId, fromName: from.profile_name ?? null, loginMoved: plan.loginMoves, filled: plan.filled, took: take, setups: setups.map((setup) => setup.id) }),
    ),
    // files the kept record already had a copy of go with the other record
    sql(`DELETE FROM attachments WHERE table_name = 'profiles' AND record_id = ?2 AND ${MINE}`, ...base),
    // last: the other record, and with it (by the tables' own rule) the links it still held
    sql(`DELETE FROM profiles WHERE id = ?2 AND updated_at = ?4 AND EXISTS (SELECT 1 FROM profiles WHERE id = ?1 AND updated_at = ?5)`, ...base),
  ]
  const results = await batch(statements)
  // the kept record's own statement tells whether this request went through
  const written = results[statements.length - 4]
  if (!written.results.length) throw conflict(CHANGED)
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

// POST /profiles/:id/merge { from, take?: [column], seen: { keep, from } }: merges :from into :id and deletes :from
profilesRouter.post('/profiles/:id/merge', async (req, res) => {
  const user = admin(res)
  const body = (req.body ?? {}) as { from?: unknown; take?: unknown; seen?: { keep?: unknown; from?: unknown } }
  if (typeof body.from !== 'string') throw invalid('from must be a profile id', 'from')
  const take = body.take === undefined ? [] : body.take
  if (!Array.isArray(take) || take.some((column) => typeof column !== 'string')) throw invalid('take must be a list of field columns', 'take')
  res.json(await mergeProfiles(req.params.id, body.from, take as string[], body.seen ?? {}, user.id))
})
