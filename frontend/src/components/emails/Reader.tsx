import { ArrowLeft, Trash2 } from 'lucide-react'
import { useEffect, useState } from 'react'
import { api, ApiError } from '../../lib/api'
import { button } from '../ui'
import { Avatar } from './MessageList'
import { senderOf, type FullMessage, type Message } from './model'

// A destructive button that needs a second click within a few seconds
export function ConfirmButton({ label, confirmLabel, busyLabel, busy, disabled, onConfirm }: {
  label: string
  confirmLabel: string
  busyLabel: string
  busy: boolean
  disabled?: boolean
  onConfirm: () => void
}) {
  const [armed, setArmed] = useState(false)

  useEffect(() => {
    if (!armed) return
    const timer = setTimeout(() => setArmed(false), 5000)
    return () => clearTimeout(timer)
  }, [armed])

  return (
    <button
      type="button"
      disabled={busy || disabled}
      onClick={() => {
        if (!armed) return setArmed(true)
        setArmed(false)
        onConfirm()
      }}
      className={
        armed
          ? 'inline-flex items-center justify-center gap-1.5 rounded-md bg-red-700 px-3 py-1.5 text-sm font-medium text-white hover:bg-red-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-red-700'
          : `${button.secondary} text-red-700`
      }
    >
      <Trash2 className="size-4" />
      {busy ? busyLabel : armed ? confirmLabel : label}
    </button>
  )
}

interface Props {
  // the row that was clicked; shown at once while the full email loads
  message: Message
  onBack: () => void
  // the email went to Deleted Items
  onDeleted: (message: Message) => void
  onExpired: () => void
}

// One email in full. Its HTML runs in a sandboxed frame: no scripts, links open in a new tab.
export function Reader({ message, onBack, onDeleted, onExpired }: Props) {
  const [full, setFull] = useState<FullMessage>()
  const [error, setError] = useState<string>()
  const [deleting, setDeleting] = useState(false)
  const query = new URLSearchParams({ mailbox: message.mailbox, id: message.id })

  useEffect(() => {
    let stale = false
    api<FullMessage>(`/emails/message?${new URLSearchParams({ mailbox: message.mailbox, id: message.id })}`)
      .then((loaded) => !stale && setFull(loaded))
      .catch((err: Error) => {
        if (stale) return
        if (err instanceof ApiError && err.status === 401) onExpired()
        else setError(err.message)
      })
    return () => {
      stale = true
    }
  }, [message.mailbox, message.id, onExpired])

  function remove() {
    setDeleting(true)
    setError(undefined)
    api(`/emails/delete?${query}`, { method: 'POST' })
      .then(() => onDeleted(message))
      .catch((err: Error) => {
        setDeleting(false)
        if (err instanceof ApiError && err.status === 401) onExpired()
        else setError(err.message)
      })
  }

  const sender = senderOf(message)
  return (
    <section className="rounded-lg border border-neutral-200 bg-white p-4">
      <div className="flex items-center justify-between gap-3">
        <button type="button" onClick={onBack} className={button.secondary}>
          <ArrowLeft className="size-4" />
          Back
        </button>
        <ConfirmButton label="Delete" confirmLabel="Click again to delete" busyLabel="Deleting…" busy={deleting} onConfirm={remove} />
      </div>
      {error && <p className="mt-3 text-sm text-red-700">{error}</p>}

      <h2 className="mt-4 text-xl font-semibold tracking-tight wrap-break-word">{full?.subject ?? message.subject}</h2>
      <div className="mt-3 flex items-start gap-3">
        <Avatar label={sender} />
        <div className="min-w-0 text-sm wrap-break-word text-neutral-500">
          <p className="font-semibold text-neutral-900">{full?.from || sender}</p>
          {full ? (
            <>
              {full.to && <p>To {full.to}</p>}
              {full.cc && <p>Cc {full.cc}</p>}
              <p>
                {new Date(full.date * 1000).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })} · in {full.mailbox}
              </p>
              {full.attachments.length > 0 && <p>Attachments: {full.attachments.join(', ')}</p>}
            </>
          ) : (
            !error && <p>Loading…</p>
          )}
        </div>
      </div>

      {/* emails are written for a white page, so the frame stays white */}
      <iframe
        title="Email"
        sandbox="allow-popups allow-popups-to-escape-sandbox"
        referrerPolicy="no-referrer"
        srcDoc={full ? `<base target="_blank"><meta name="referrer" content="no-referrer">${full.body}` : ''}
        className="mt-4 block h-[70vh] min-h-96 w-full rounded-md border border-neutral-200 bg-white"
      />
    </section>
  )
}
