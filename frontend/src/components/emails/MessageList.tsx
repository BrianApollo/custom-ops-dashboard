import { hue, initial, senderOf, when, type Message } from './model'

// The round initial beside a sender
export function Avatar({ label }: { label: string }) {
  return (
    <span
      className="flex size-9 shrink-0 items-center justify-center rounded-full text-sm font-semibold text-white"
      style={{ background: `hsl(${hue(label)} 42% 46%)` }}
    >
      {initial(label)}
    </span>
  )
}

interface Props {
  messages: Message[]
  // each row names its mailbox; pointless when only one is shown
  showMailbox: boolean
  // the profile names that use each address, by lower-case address
  profileNames: Map<string, string>
  onOpen: (message: Message) => void
}

// One row per email, newest first. Unread ones are bold with a blue dot.
export function MessageList({ messages, showMailbox, profileNames, onOpen }: Props) {
  return (
    <div className="divide-y divide-neutral-200 overflow-hidden rounded-lg border border-neutral-200 bg-white">
      {messages.map((message) => {
        const sender = senderOf(message)
        const folder = message.folder && message.folder !== 'Inbox' ? message.folder : ''
        return (
          <button
            key={message.mailbox + message.id}
            type="button"
            onClick={() => onOpen(message)}
            className="flex w-full items-start gap-3 px-3 py-2.5 text-left hover:bg-neutral-50 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-blue-700"
          >
            <span className={`mt-3.5 size-2 shrink-0 rounded-full ${message.unread ? 'bg-blue-700' : ''}`} aria-label={message.unread ? 'Unread' : undefined} />
            <Avatar label={sender} />
            <span className="min-w-0 flex-1">
              <span className="flex items-baseline justify-between gap-3">
                <span className={`truncate text-sm ${message.unread ? 'font-semibold text-neutral-900' : 'text-neutral-600'}`}>{sender}</span>
                <span className={`shrink-0 text-xs tabular-nums ${message.unread ? 'font-semibold text-blue-700' : 'text-neutral-400'}`}>{when(message.date)}</span>
              </span>
              <span className="block truncate text-sm">
                <span className={message.unread ? 'font-semibold text-neutral-900' : 'text-neutral-600'}>{message.subject}</span>
                {message.snippet && <span className="text-neutral-400"> · {message.snippet}</span>}
              </span>
              {(showMailbox || folder) && (
                <span className="mt-1.5 flex flex-wrap gap-1.5">
                  {showMailbox && (
                    <span className="inline-flex max-w-full items-center gap-1.5 rounded-md bg-neutral-100 px-1.5 py-0.5 text-[11px] font-medium text-neutral-600">
                      <span className="size-1.5 shrink-0 rounded-full" style={{ background: `hsl(${hue(message.email)} 55% 50%)` }} />
                      <span className="truncate">
                        {profileNames.get(message.email.toLowerCase()) && <span className="font-semibold text-neutral-800">{profileNames.get(message.email.toLowerCase())} · </span>}
                        {message.email}
                      </span>
                    </span>
                  )}
                  {folder && <span className="inline-flex rounded-md px-1.5 py-0.5 text-[11px] font-medium text-neutral-600 ring-1 ring-neutral-300 ring-inset">{folder}</span>}
                </span>
              )}
            </span>
          </button>
        )
      })}
    </div>
  )
}
