import { ArrowLeftRight, GitMerge } from 'lucide-react'
import { Dialog } from 'radix-ui'
import { useEffect, useState } from 'react'
import { useAuth } from '../../auth'
import { api, ApiError } from '../../lib/api'
import { button, Combobox } from '../ui'

// One profile in the picker: `detail` is its UID or app id, shown small and matched by the search
export interface MergeOption {
  id: string
  label: string
  detail?: string
  // what it shares with the profile the merge was opened from: the same real Facebook UID, or only the same name.
  // Listed first and said in the picker, in those words: a shared name is not proof.
  match?: 'uid' | 'name'
}

interface Side {
  id: string
  name: string
  hasLogin: boolean
  updatedAt: string
  // the real Facebook UID it arrived with, and the app's own id for the profile (a different number)
  uid: string
  appId: string
  email: string
  supplier: string
  createdAt: string
}

// what GET /profiles/:id/merge/:from answers (backend/src/routes/profiles.ts)
interface Preview {
  keep: Side
  from: Side
  // both records as the server saw them for this preview; sent back with the merge
  fingerprint: string
  // how sure it is that the two are one person: a shared real UID, only the same name, or nothing
  evidence: 'uid' | 'name' | 'none'
  loginMoves: boolean
  filled: string[]
  conflicts: { column: string; field: string; keep: unknown; from: unknown }[]
  receivedDiffer: string[]
  moves: Record<string, number>
}

const MOVES: Record<string, [string, string]> = {
  business_managers: ['Business Manager', 'Business Managers'],
  pages: ['page', 'pages'],
  ad_accounts: ['ad account', 'ad accounts'],
  roles: ['role (Master / RedTrack / Re:amaze)', 'roles (Master / RedTrack / Re:amaze)'],
  setups: ['setup slot', 'setup slots'],
  files: ['file', 'files'],
}
const MATCH = { uid: 'same Facebook UID', name: 'same name only' }

// the end of a record's own id: what tells two records with the same name apart, on screen and on the button
const tail = (id: string) => id.slice(-4)
const day = (value: string) => {
  const time = Date.parse(value)
  return Number.isNaN(time) ? '' : new Date(time).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' })
}

interface Props {
  // the profile the merge was opened from
  current: MergeOption
  // every other profile it could be the same person as
  others: MergeOption[]
  // chosen before the box opens (the page already knows which one)
  other?: string
  // profiles with edits typed in but not saved: merging would lose them, so they have to be saved or dropped first
  unsaved?: Set<string>
  onClose: () => void
  // `kept` stays, `removed` no longer exists
  onMerged: (kept: string, removed: string) => void
}

// Two records of the same person become one and the other is DELETED (Jay, 2026-12-26), so the box is built to be
// hard to misread: both records are shown with what tells them apart, the one to be deleted is named on the
// button, a field both fill differently has no value picked for the user, and a pair that does not share a real
// Facebook UID has to be confirmed in so many words. The server does it in one step or not at all.
export function MergeDialog({ current, others, other: preset, unsaved, onClose, onMerged }: Props) {
  const { expire } = useAuth()
  const [other, setOther] = useState(preset ?? '')
  // which of the two is kept, once chosen by hand; until then the one with the login is
  const [keepId, setKeepId] = useState<string>()
  const [preview, setPreview] = useState<Preview>()
  // per field both fill differently: whose value stays. Nothing is chosen until the user chooses.
  const [picked, setPicked] = useState<Record<string, 'keep' | 'from'>>({})
  // the user's own word that the two are one person, asked for when they share no real UID
  const [checked, setChecked] = useState(false)
  const [typed, setTyped] = useState('')
  const [error, setError] = useState<string>()
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    if (!other) return setPreview(undefined)
    let stale = false
    setPreview(undefined)
    setError(undefined)
    // a new pair, or the same pair the other way round: every choice starts again
    setPicked({})
    setChecked(false)
    setTyped('')
    const keep = keepId ?? current.id
    const from = keep === current.id ? other : current.id
    const load = (a: string, b: string) => api<Preview>(`/profiles/${a}/merge/${b}`)
    load(keep, from)
      // not chosen by hand: the record with the login is the one kept
      .then((answer) => (keepId === undefined && !answer.keep.hasLogin && answer.from.hasLogin ? load(from, keep) : answer))
      .then((answer) => !stale && setPreview(answer))
      .catch((err: Error) => {
        if (stale) return
        if (err instanceof ApiError && err.status === 401) expire()
        else setError(err.message)
      })
    return () => {
      stale = true
    }
  }, [other, keepId, current.id, expire])

  const dirty = other !== '' && Boolean(unsaved?.has(other))
  const moving = preview ? Object.entries(preview.moves).filter(([, count]) => count > 0) : []
  const open = preview ? preview.conflicts.filter((conflict) => !picked[conflict.column]) : []
  const losing = preview ? preview.conflicts.length - open.length : 0
  const sure = !preview || preview.evidence === 'uid' || (preview.evidence === 'name' ? checked : typed.trim().toLowerCase() === tail(preview.from.id).toLowerCase())
  const ready = Boolean(preview) && !busy && !dirty && open.length === 0 && sure
  const show = (value: unknown) => (value === null || value === undefined || value === '' ? '(blank)' : String(value))

  async function merge() {
    if (!preview || !ready) return
    setBusy(true)
    setError(undefined)
    try {
      await api(`/profiles/${preview.keep.id}/merge`, {
        method: 'POST',
        body: {
          from: preview.from.id,
          take: preview.conflicts.filter((conflict) => picked[conflict.column] === 'from').map((conflict) => conflict.column),
          seen: preview.fingerprint,
          sure: preview.evidence !== 'uid',
        },
      })
      onMerged(preview.keep.id, preview.from.id)
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) expire()
      else setError((err as Error).message)
      setBusy(false)
    }
  }

  // one record, with everything that tells it from the other
  const side = (record: Side, kept: boolean) => (
    <div className={`rounded-md border-[1.5px] px-3 py-2 ${kept ? 'border-emerald-500' : 'border-red-400'}`} {...(kept ? { 'data-kept': record.id } : { 'data-removed': record.id })}>
      <p className={`text-[11px] font-semibold tracking-wide uppercase ${kept ? 'text-emerald-700' : 'text-red-700'}`}>{kept ? 'Keep' : 'Delete after the merge'}</p>
      <p className="font-medium">
        {record.name || 'No name'} <span className="font-mono text-xs font-normal text-neutral-500">record …{tail(record.id)}</span>
      </p>
      <dl className="mt-1 space-y-0.5 text-xs text-neutral-600">
        <div>{record.hasLogin ? 'Facebook login stored' : preview?.loginMoves && kept ? 'Gets the Facebook login from the other record' : 'No Facebook login'}</div>
        <div>{record.uid ? `Facebook UID ${record.uid}` : 'Facebook UID not known'}</div>
        {record.appId && <div>App id {record.appId}</div>}
        {record.email && <div className="break-all">{record.email}</div>}
        <div>
          {record.supplier ? `Supplier ${record.supplier}` : 'No supplier set'}
          {day(record.createdAt) ? ` · added ${day(record.createdAt)}` : ''}
        </div>
        {record.id === current.id && <div className="font-medium text-neutral-800">The record you opened</div>}
      </dl>
    </div>
  )

  return (
    <Dialog.Root open onOpenChange={(next) => !next && !busy && onClose()}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-40 bg-black/40" />
        <Dialog.Content className="fixed top-1/2 left-1/2 z-50 max-h-[92vh] w-[calc(100vw-2rem)] max-w-2xl -translate-x-1/2 -translate-y-1/2 overflow-y-auto rounded-lg bg-white p-6 shadow-xl">
          <Dialog.Title className="flex items-center gap-2 text-base font-semibold">
            <GitMerge className="size-4 text-neutral-500" />
            Merge two records of one profile
          </Dialog.Title>
          <Dialog.Description className="mt-1 text-sm text-neutral-600">
            Combine two records of the same person. You choose which details stay. The other record is permanently deleted.
          </Dialog.Description>

          <div className="mt-4">
            <p className="text-sm font-medium">
              <span className="text-neutral-500">Merge</span> {current.label} <span className="font-mono text-xs font-normal text-neutral-500">record …{tail(current.id)}</span>{' '}
              <span className="text-neutral-500">with</span>
            </p>
            <Combobox
              value={other}
              options={others.map((option) => ({ value: option.id, label: option.match ? `${option.label} (${MATCH[option.match]})` : option.label, detail: option.detail }))}
              placeholder="Choose the other record"
              noun="profiles"
              disabled={busy}
              id="merge-other"
              onValueChange={(id) => {
                setKeepId(undefined)
                setOther(id)
              }}
              className="mt-1.5 h-9.5 w-full"
            />
          </div>

          {other && !preview && !error && <p className="mt-4 text-sm text-neutral-500">Comparing the two…</p>}

          {preview && (
            <div className="mt-4 space-y-4 text-sm">
              <div className="grid gap-2 sm:grid-cols-2">
                {side(preview.keep, true)}
                {side(preview.from, false)}
              </div>
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                <button type="button" onClick={() => setKeepId(preview.from.id)} disabled={busy} className={`${button.secondary} h-8 px-2.5 text-xs`}>
                  <ArrowLeftRight className="size-3.5" />
                  Change which record is kept
                </button>
                {preview.from.id === current.id && (
                  <p role="status" className="text-xs font-medium text-amber-800">
                    {preview.keep.hasLogin && !preview.from.hasLogin ? 'Keeping the record with the Facebook login. ' : ''}The record you opened (…{tail(current.id)}) is the one that will be
                    deleted.
                  </p>
                )}
              </div>

              {/* how sure it is that the two are one person */}
              {preview.evidence === 'uid' ? (
                <p className="rounded-md bg-emerald-50 px-3 py-2 text-emerald-900">Both records carry the same Facebook UID.</p>
              ) : (
                <div role="alert" className={`rounded-md px-3 py-2 ${preview.evidence === 'name' ? 'bg-amber-50 text-amber-900' : 'bg-red-50 text-red-900'}`}>
                  <p className="font-semibold">These records may belong to different people.</p>
                  <p className="mt-0.5">
                    {preview.evidence === 'name'
                      ? 'Only their names are the same; they do not share a Facebook UID. Compare the UID, email and supplier above before you merge.'
                      : 'Nothing ties them together: they share no Facebook UID and their names differ. Merge only if you know they are the same Facebook profile.'}
                  </p>
                  {preview.evidence === 'name' ? (
                    <label className="mt-2 flex cursor-pointer items-start gap-2 font-medium">
                      <input type="checkbox" checked={checked} onChange={(event) => setChecked(event.target.checked)} disabled={busy} className="mt-1" />I have checked: both records are the same
                      Facebook profile
                    </label>
                  ) : (
                    <label className="mt-2 block font-medium">
                      To confirm, type the end of the record that will be deleted: <span className="font-mono">{tail(preview.from.id)}</span>
                      <input
                        value={typed}
                        onChange={(event) => setTyped(event.target.value)}
                        disabled={busy}
                        aria-label="Type the end of the record that will be deleted"
                        autoComplete="off"
                        className="mt-1 block h-8 w-28 rounded-md border border-red-300 bg-white px-2 font-mono text-sm text-neutral-900 outline-none focus:border-red-600"
                      />
                    </label>
                  )}
                </div>
              )}

              {preview.conflicts.length > 0 && (
                <div>
                  <div className="flex flex-wrap items-baseline justify-between gap-2">
                    <p className="font-medium">Both records fill these differently. Choose the value that stays:</p>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => setPicked(Object.fromEntries(preview.conflicts.map((conflict) => [conflict.column, 'keep' as const])))}
                      className="text-xs font-medium text-neutral-700 underline underline-offset-2 hover:text-neutral-900"
                    >
                      Keep all values of record …{tail(preview.keep.id)}
                    </button>
                  </div>
                  <table className="mt-1.5 w-full text-left">
                    <thead>
                      <tr className="text-xs text-neutral-500">
                        <th scope="col" className="w-36 py-1 pr-3 font-medium">
                          Field
                        </th>
                        <th scope="col" className="py-1 pr-3 font-medium">
                          Record kept …{tail(preview.keep.id)}
                        </th>
                        <th scope="col" className="py-1 pr-3 font-medium">
                          Record to delete …{tail(preview.from.id)}
                        </th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-neutral-100">
                      {preview.conflicts.map((conflict) => {
                        const cell = (value: unknown, whose: 'keep' | 'from') => {
                          const chosen = picked[conflict.column] === whose
                          return (
                            <td className="py-1.5 pr-3 align-top">
                              <label className={`flex cursor-pointer items-start gap-2 rounded px-1.5 py-1 ${chosen ? 'bg-emerald-50' : ''}`}>
                                <input
                                  type="radio"
                                  name={`take-${conflict.column}`}
                                  checked={chosen}
                                  onChange={() => setPicked((now) => ({ ...now, [conflict.column]: whose }))}
                                  disabled={busy}
                                  aria-label={`${conflict.field}: ${whose === 'keep' ? 'the kept record’s' : 'the other record’s'}`}
                                  className="mt-1"
                                />
                                <span className="min-w-0 font-mono text-xs break-all text-neutral-900">{show(value)}</span>
                              </label>
                            </td>
                          )
                        }
                        return (
                          <tr key={conflict.column}>
                            <th scope="row" className="w-36 py-1.5 pr-3 align-top font-medium">
                              {conflict.field}
                              {!picked[conflict.column] && <span className="block text-xs font-normal text-amber-700">choose one</span>}
                            </th>
                            {cell(conflict.keep, 'keep')}
                            {cell(conflict.from, 'from')}
                          </tr>
                        )
                      })}
                    </tbody>
                  </table>
                </div>
              )}

              {preview.receivedDiffer.length > 0 && (
                <p className="rounded-md bg-amber-50 px-3 py-2 text-amber-900">
                  The two records were delivered with different {preview.receivedDiffer.join(', ')}. The kept record’s delivered values stay; the other’s are
                  lost.
                </p>
              )}

              <div className="rounded-md border border-neutral-200 px-3 py-2">
                <p className="font-medium">What will happen</p>
                <dl className="mt-1 grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 text-neutral-700">
                  {(preview.loginMoves || moving.length > 0) && (
                    <>
                      <dt className="font-medium">Moving</dt>
                      <dd>
                        {[preview.loginMoves ? 'the Facebook login' : '', ...moving.map(([key, count]) => `${count} ${MOVES[key]?.[count === 1 ? 0 : 1] ?? key}`)].filter(Boolean).join(', ')} to record …
                        {tail(preview.keep.id)}
                      </dd>
                    </>
                  )}
                  {preview.filled.length > 0 && (
                    <>
                      <dt className="font-medium">Filling</dt>
                      <dd>its blank fields: {preview.filled.join(', ')}</dd>
                    </>
                  )}
                  {!preview.loginMoves && moving.length === 0 && preview.filled.length === 0 && (
                    <>
                      <dt className="font-medium">Moving</dt>
                      <dd>No additional details to transfer.</dd>
                    </>
                  )}
                  {preview.conflicts.length > 0 && (
                    <>
                      <dt className="font-medium">Losing</dt>
                      <dd>
                        {open.length > 0
                          ? `${open.length} value${open.length === 1 ? '' : 's'} still to choose above`
                          : `${losing} value${losing === 1 ? '' : 's'} you did not pick (gone with the deleted record)`}
                      </dd>
                    </>
                  )}
                  <dt className="font-medium text-red-700">Deleting</dt>
                  <dd className="text-red-700">
                    {preview.from.name || 'No name'}, record …{tail(preview.from.id)}, for good
                  </dd>
                </dl>
              </div>
            </div>
          )}

          {dirty && (
            <p role="alert" className="mt-4 rounded-md bg-amber-50 px-3 py-2 text-sm text-amber-900">
              {others.find((option) => option.id === other)?.label ?? 'That record'} has edits that are not saved yet. Open it and save or discard them first, so nothing typed is lost
              in the merge.
            </p>
          )}
          {error && (
            <p role="alert" className="mt-4 rounded-md bg-red-50 px-3 py-2 text-sm text-red-800">
              {error}
            </p>
          )}

          <div className="mt-6 flex justify-end gap-2">
            <Dialog.Close type="button" disabled={busy} className={button.secondary}>
              Cancel
            </Dialog.Close>
            <button type="button" onClick={() => void merge()} disabled={!ready} className={`${button.primary} bg-red-600 hover:bg-red-700 focus-visible:outline-red-600`}>
              {busy ? 'Merging…' : preview ? `Merge and delete record …${tail(preview.from.id)}` : 'Merge'}
            </button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}
