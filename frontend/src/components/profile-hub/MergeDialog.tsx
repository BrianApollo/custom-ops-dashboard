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
  // same name or same UID as the profile the merge was opened from: listed first and marked in the picker
  alike?: boolean
}

interface Side {
  id: string
  name: string
  hasLogin: boolean
  updatedAt: string
}

// what GET /profiles/:id/merge/:from answers (backend/src/routes/profiles.ts)
interface Preview {
  keep: Side
  from: Side
  // both records as the server saw them for this preview; sent back with the merge
  fingerprint: string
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

// Two records of the same person become one (Jay, 2026-12-26). The record with the Facebook login is the one
// kept; blanks are filled from the other, and where both hold a different value the user picks. Everything is
// shown before anything is done, and the server does it in one step or not at all.
export function MergeDialog({ current, others, other: preset, unsaved, onClose, onMerged }: Props) {
  const { expire } = useAuth()
  const [other, setOther] = useState(preset ?? '')
  // which of the two is kept, once chosen by hand; until then the one with the login is
  const [keepId, setKeepId] = useState<string>()
  const [preview, setPreview] = useState<Preview>()
  const [take, setTake] = useState<Set<string>>(new Set())
  const [error, setError] = useState<string>()
  const [busy, setBusy] = useState(false)

  const labelOf = (id: string) => (id === current.id ? current.label : (others.find((option) => option.id === id)?.label ?? 'the other record'))

  useEffect(() => {
    if (!other) return setPreview(undefined)
    let stale = false
    setPreview(undefined)
    setError(undefined)
    setTake(new Set())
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

  async function merge() {
    if (!preview) return
    setBusy(true)
    setError(undefined)
    try {
      await api(`/profiles/${preview.keep.id}/merge`, {
        method: 'POST',
        body: { from: preview.from.id, take: [...take], seen: preview.fingerprint },
      })
      onMerged(preview.keep.id, preview.from.id)
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) expire()
      else setError((err as Error).message)
      setBusy(false)
    }
  }

  const dirty = other !== '' && Boolean(unsaved?.has(other))
  const moving = preview ? Object.entries(preview.moves).filter(([, count]) => count > 0) : []
  const show = (value: unknown) => (value === null || value === undefined || value === '' ? '(blank)' : String(value))

  return (
    <Dialog.Root open onOpenChange={(open) => !open && !busy && onClose()}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-40 bg-black/40" />
        <Dialog.Content className="fixed top-1/2 left-1/2 z-50 max-h-[90vh] w-[calc(100vw-2rem)] max-w-2xl -translate-x-1/2 -translate-y-1/2 overflow-y-auto rounded-lg bg-white p-6 shadow-xl">
          <Dialog.Title className="flex items-center gap-2 text-base font-semibold">
            <GitMerge className="size-4 text-neutral-500" />
            Merge two records of the same profile
          </Dialog.Title>
          <Dialog.Description className="mt-1 text-sm text-neutral-600">
            For a profile that was added twice: once by hand in Profile Hub and once when its Facebook login was stored. One record is kept and gets
            everything; the other is deleted.
          </Dialog.Description>

          <div className="mt-4">
            <p className="text-sm font-medium">
              <span className="text-neutral-500">Merge</span> {current.label} <span className="text-neutral-500">with</span>
            </p>
            <Combobox
              value={other}
              options={others.map((option) => ({ value: option.id, label: option.alike ? `${option.label} (looks the same)` : option.label, detail: option.detail }))}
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
              <div className="grid grid-cols-[1fr_auto_1fr] items-stretch gap-2">
                <div className="rounded-md border-[1.5px] border-emerald-500 px-3 py-2" data-kept={preview.keep.id}>
                  <p className="text-[11px] font-semibold tracking-wide text-emerald-700 uppercase">Kept</p>
                  <p className="font-medium">{labelOf(preview.keep.id)}</p>
                  <p className="text-xs text-neutral-500">{preview.keep.hasLogin ? 'Has the Facebook login' : preview.loginMoves ? 'Gets the Facebook login from the other' : 'No Facebook login'}</p>
                </div>
                <button
                  type="button"
                  onClick={() => setKeepId(preview.from.id)}
                  disabled={busy}
                  aria-label="Keep the other record instead"
                  title="Keep the other record instead"
                  className={`${button.icon} self-center`}
                >
                  <ArrowLeftRight className="size-4" />
                </button>
                <div className="rounded-md border-[1.5px] border-red-300 px-3 py-2" data-removed={preview.from.id}>
                  <p className="text-[11px] font-semibold tracking-wide text-red-700 uppercase">Deleted after the merge</p>
                  <p className="font-medium">{labelOf(preview.from.id)}</p>
                  <p className="text-xs text-neutral-500">{preview.from.hasLogin ? 'Has the Facebook login' : 'No Facebook login'}</p>
                </div>
              </div>

              <div>
                <p className="font-medium">What the kept record gets</p>
                <ul className="mt-1 list-disc space-y-0.5 pl-5 text-neutral-700">
                  {preview.loginMoves && <li>The Facebook login (token, its end date, last sync).</li>}
                  {moving.length > 0 && (
                    <li>
                      {moving.map(([key, count]) => `${count} ${MOVES[key]?.[count === 1 ? 0 : 1] ?? key}`).join(', ')} that only the other record has.
                    </li>
                  )}
                  {preview.filled.length > 0 && <li>Fields it has blank: {preview.filled.join(', ')}.</li>}
                  {!preview.loginMoves && moving.length === 0 && preview.filled.length === 0 && <li>Nothing: the other record holds nothing it lacks.</li>}
                </ul>
              </div>

              {preview.conflicts.length > 0 && (
                <div>
                  <p className="font-medium">Both records fill these differently: pick which value stays</p>
                  <table className="mt-1.5 w-full text-left">
                    <tbody className="divide-y divide-neutral-100">
                      {preview.conflicts.map((conflict) => {
                        const other = take.has(conflict.column)
                        const pick = (taken: boolean) =>
                          setTake((now) => {
                            const next = new Set(now)
                            if (taken) next.add(conflict.column)
                            else next.delete(conflict.column)
                            return next
                          })
                        const cell = (value: unknown, chosen: boolean, taken: boolean, who: string) => (
                          <td className="py-1.5 pr-3 align-top">
                            <label className={`flex cursor-pointer items-start gap-2 rounded px-1.5 py-1 ${chosen ? 'bg-emerald-50' : ''}`}>
                              <input type="radio" name={`take-${conflict.column}`} checked={chosen} onChange={() => pick(taken)} disabled={busy} aria-label={`${conflict.field}: ${who}`} className="mt-1" />
                              <span className={`min-w-0 font-mono text-xs break-all ${chosen ? '' : 'text-neutral-500'}`}>{show(value)}</span>
                            </label>
                          </td>
                        )
                        return (
                          <tr key={conflict.column}>
                            <th scope="row" className="w-36 py-1.5 pr-3 align-top font-medium">
                              {conflict.field}
                            </th>
                            {cell(conflict.keep, !other, false, 'the kept record’s')}
                            {cell(conflict.from, other, true, 'the other record’s')}
                          </tr>
                        )
                      })}
                    </tbody>
                  </table>
                  <p className="mt-1 text-xs text-neutral-500">The value not picked is gone once the other record is deleted.</p>
                </div>
              )}

              {preview.receivedDiffer.length > 0 && (
                <p className="rounded-md bg-amber-50 px-3 py-2 text-amber-900">
                  The two records were delivered with different {preview.receivedDiffer.join(', ')}. The kept record’s delivered values stay; the other’s are
                  dropped.
                </p>
              )}
            </div>
          )}

          {dirty && (
            <p role="alert" className="mt-4 rounded-md bg-amber-50 px-3 py-2 text-sm text-amber-900">
              {labelOf(other)} has edits that are not saved yet. Open it and save or discard them first, so nothing typed is lost in the merge.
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
            <button type="button" onClick={() => void merge()} disabled={!preview || busy || dirty} className={`${button.primary} bg-red-600 hover:bg-red-700 focus-visible:outline-red-600`}>
              {busy ? 'Merging…' : 'Merge and delete the other record'}
            </button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}
