import { Check, Copy } from 'lucide-react'
import { useCallback, useEffect, useState, type FormEvent } from 'react'
import { api, ApiError } from '../../lib/api'
import { button, input } from '../ui'

interface Supplier {
  id: string
  name: string
  // false once the link is switched off
  active: boolean
  // the link without this site's address in front
  path: string
  mailboxes: number
  connected: number
}

// Suppliers: people outside the team who connect mailboxes through a private
// link. The link opens one page and nothing else on this dashboard.
export function Suppliers({ onExpired }: { onExpired: () => void }) {
  const [suppliers, setSuppliers] = useState<Supplier[]>()
  const [error, setError] = useState<string>()
  const [name, setName] = useState('')
  const [busy, setBusy] = useState(false)
  // the supplier whose link was just copied
  const [copied, setCopied] = useState('')

  const fail = useCallback((err: unknown) => (err instanceof ApiError && err.status === 401 ? onExpired() : setError((err as Error).message)), [onExpired])
  const load = useCallback(() => api<{ suppliers: Supplier[] }>('/emails/suppliers').then((res) => setSuppliers(res.suppliers)), [])

  useEffect(() => {
    load().catch(fail)
  }, [load, fail])

  function add(event: FormEvent) {
    event.preventDefault()
    setBusy(true)
    setError(undefined)
    api('/emails/suppliers', { method: 'POST', body: { name } })
      .then(() => {
        setName('')
        return load()
      })
      .catch(fail)
      .finally(() => setBusy(false))
  }

  function setActive(supplier: Supplier, active: boolean) {
    setBusy(true)
    setError(undefined)
    api(`/emails/suppliers/active?supplier=${supplier.id}&active=${active ? 1 : 0}`, { method: 'POST' })
      .then(load)
      .catch(fail)
      .finally(() => setBusy(false))
  }

  const linkOf = (supplier: Supplier) => window.location.origin + supplier.path

  function copy(supplier: Supplier) {
    navigator.clipboard
      .writeText(linkOf(supplier))
      .then(() => {
        setCopied(supplier.id)
        setTimeout(() => setCopied((current) => (current === supplier.id ? '' : current)), 2500)
      })
      .catch(() => setError('Could not copy. Select the link and copy it by hand.'))
  }

  return (
    <div className="max-w-[1100px] space-y-4">
      <p className="text-sm text-neutral-600">
        A supplier gets a private link. It opens one page where they sign their mailboxes in, and all they see is the addresses they added. They get no login, and no emails or
        other pages. Anyone holding the link can use it, so send it only to that supplier and switch it off when they are done.
      </p>

      <form onSubmit={add} className="flex flex-wrap items-end gap-3 rounded-lg border border-neutral-200 bg-white p-4">
        <label className="block min-w-60 flex-1 text-xs font-medium text-neutral-600">
          New supplier
          <input value={name} maxLength={80} placeholder="Their name, as you know them" onChange={(e) => setName(e.target.value)} className={`${input} mt-1`} />
        </label>
        <button type="submit" disabled={!name.trim() || busy} className={button.primary}>
          Create link
        </button>
      </form>

      {error && <p className="text-sm text-red-700">{error}</p>}

      {!suppliers ? (
        !error && <p className="text-sm text-neutral-500">Loading…</p>
      ) : suppliers.length === 0 ? (
        <p className="rounded-lg border border-dashed border-neutral-300 px-4 py-10 text-center text-sm text-neutral-500">No suppliers yet.</p>
      ) : (
        <div className="divide-y divide-neutral-200 rounded-lg border border-neutral-200 bg-white">
          {suppliers.map((supplier) => (
            <div key={supplier.id} className="flex flex-wrap items-center gap-3 px-4 py-3">
              <div className="min-w-0 flex-1 text-sm">
                <p className="flex items-center gap-2 font-medium">
                  {supplier.name}
                  <span className={`rounded-md px-1.5 py-0.5 text-[11px] font-medium ring-1 ring-inset ${supplier.active ? 'bg-emerald-50 text-emerald-800 ring-emerald-600/20' : 'bg-neutral-100 text-neutral-600 ring-neutral-500/20'}`}>
                    {supplier.active ? 'Link on' : 'Link off'}
                  </span>
                </p>
                <p className="mt-0.5 text-xs text-neutral-500">
                  {supplier.mailboxes === 0
                    ? 'No mailboxes added yet'
                    : `${supplier.mailboxes} ${supplier.mailboxes === 1 ? 'mailbox' : 'mailboxes'} added${supplier.connected < supplier.mailboxes ? `, ${supplier.mailboxes - supplier.connected} needing a new sign-in` : ''}`}
                </p>
                {supplier.active && <p className="mt-1 truncate font-mono text-xs text-neutral-600 select-all">{linkOf(supplier)}</p>}
              </div>
              {supplier.active && (
                <button type="button" onClick={() => copy(supplier)} className={button.secondary}>
                  {copied === supplier.id ? <Check className="size-4" /> : <Copy className="size-4" />}
                  {copied === supplier.id ? 'Copied' : 'Copy link'}
                </button>
              )}
              <button type="button" disabled={busy} onClick={() => setActive(supplier, !supplier.active)} className={`${button.secondary} ${supplier.active ? 'text-red-700' : ''}`}>
                {supplier.active ? 'Switch off' : 'Switch on'}
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}
