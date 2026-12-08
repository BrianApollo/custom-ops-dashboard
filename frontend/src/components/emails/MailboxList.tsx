import { Inbox, Plus, Trash2 } from 'lucide-react'
import { ContextMenu, DropdownMenu } from 'radix-ui'
import { Tip } from '../ui'
import type { ProfileRef } from '../profile-hub/EmailStatus'
import { PROVIDER_LABEL, type Mailbox, type ProviderId, type ProviderInfo } from './model'

// a square icon button in the secondary style
const ADD_BUTTON =
  'inline-flex size-7 shrink-0 items-center justify-center rounded-md border border-neutral-300 bg-white text-neutral-800 hover:bg-neutral-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700 disabled:cursor-not-allowed disabled:opacity-60'

// The small coloured square that says Outlook or Gmail
export function ProviderBadge({ provider }: { provider: ProviderId }) {
  return (
    <span
      title={PROVIDER_LABEL[provider]}
      className={`flex size-5 shrink-0 items-center justify-center rounded text-[11px] font-bold text-white ${provider === 'google' ? 'bg-red-600' : 'bg-blue-700'}`}
    >
      {provider === 'google' ? 'G' : 'O'}
    </span>
  )
}

interface Props {
  mailboxes: Mailbox[]
  providers: ProviderInfo[]
  // the open mailbox's id, '' for all of them
  value: string
  onValueChange: (id: string) => void
  // sends the browser to that provider's sign-in page
  onAdd: (provider: ProviderId) => void
  // the provider whose sign-in address is being fetched
  adding: ProviderId | null
  // the profiles that use each address, by lower-case address; undefined until they have loaded
  profiles: Map<string, ProfileRef[]> | undefined
  // asks to remove a mailbox; the page confirms before anything happens
  onRemove: (mailbox: Mailbox) => void
}

// All mailboxes, then each one. The + adds an Outlook or Gmail mailbox.
// Removing one is kept out of the way: right-click the mailbox.
export function MailboxList({ mailboxes, providers, value, onValueChange, onAdd, adding, profiles, onRemove }: Props) {
  const row = (id: string, selected: boolean) =>
    `flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm ${selected ? 'bg-blue-50 font-semibold text-blue-900' : 'font-medium hover:bg-neutral-100'}`

  return (
    <aside className="flex h-full min-h-0 w-72 shrink-0 flex-col rounded-lg border border-neutral-200 bg-white">
      <div className="flex items-center justify-between gap-2 border-b border-neutral-200 p-3">
        <p className="text-[11px] font-semibold tracking-wider text-neutral-500 uppercase">Mailboxes · {mailboxes.length}</p>
        <DropdownMenu.Root>
          <Tip label="Add a mailbox">
            <DropdownMenu.Trigger aria-label="Add a mailbox" disabled={adding !== null} className={ADD_BUTTON}>
              <Plus className="size-4 shrink-0" />
            </DropdownMenu.Trigger>
          </Tip>
          <DropdownMenu.Portal>
            <DropdownMenu.Content align="end" sideOffset={6} className="z-50 min-w-56 rounded-md border border-neutral-200 bg-white p-1 text-sm shadow-lg">
              {providers.map((provider) => (
                <DropdownMenu.Item
                  key={provider.id}
                  disabled={!provider.ready}
                  onSelect={() => onAdd(provider.id)}
                  className="flex cursor-default items-center gap-2 rounded px-2 py-1.5 outline-none data-disabled:text-neutral-400 data-highlighted:bg-neutral-100"
                >
                  <ProviderBadge provider={provider.id} />
                  Add {provider.label} mailbox{provider.ready ? '' : ' (not set up yet)'}
                </DropdownMenu.Item>
              ))}
              <p className="max-w-64 px-2 pt-1.5 pb-1 text-xs text-neutral-500">You sign in to the mailbox on its own sign-in page and click Allow.</p>
            </DropdownMenu.Content>
          </DropdownMenu.Portal>
        </DropdownMenu.Root>
      </div>

      <div role="listbox" aria-label="Mailboxes" className="min-h-0 flex-1 space-y-0.5 overflow-y-auto p-1.5">
        <button type="button" role="option" aria-selected={value === ''} onClick={() => onValueChange('')} className={row('', value === '')}>
          <span className="flex size-5 shrink-0 items-center justify-center rounded bg-neutral-800 text-white">
            <Inbox className="size-3" />
          </span>
          <span className="min-w-0 flex-1 truncate">All mailboxes</span>
        </button>
        {mailboxes.map((mailbox) => {
          const owners = profiles?.get(mailbox.email.toLowerCase()) ?? []
          return (
          <ContextMenu.Root key={mailbox.id}>
          <ContextMenu.Trigger asChild>
          <button
            type="button"
            role="option"
            aria-selected={mailbox.id === value}
            title={mailbox.email}
            onClick={() => onValueChange(mailbox.id)}
            className={row(mailbox.id, mailbox.id === value)}
          >
            <ProviderBadge provider={mailbox.provider} />
            <span className="min-w-0 flex-1">
              <span className="block truncate">{mailbox.email}</span>
              {profiles && (
                <span className={`block truncate text-[11px] font-normal ${owners.length ? 'text-neutral-500' : 'text-neutral-400 italic'}`}>
                  {owners.length ? owners.map((owner) => owner.name).join(', ') : 'No profile'}
                </span>
              )}
              {mailbox.addedBy && <span className="block truncate text-[11px] font-normal text-violet-700">Added by {mailbox.addedBy}</span>}
            </span>
            {!mailbox.ok && (
              <span className="inline-flex shrink-0 rounded-md bg-amber-50 px-1.5 py-0.5 text-[11px] font-medium whitespace-nowrap text-amber-800 ring-1 ring-amber-600/20 ring-inset">
                Reconnect
              </span>
            )}
          </button>
          </ContextMenu.Trigger>
          <ContextMenu.Portal>
            <ContextMenu.Content className="z-50 min-w-48 rounded-md border border-neutral-200 bg-white p-1 text-sm shadow-lg">
              <ContextMenu.Label className="max-w-64 truncate px-2 py-1 text-xs text-neutral-500">{mailbox.email}</ContextMenu.Label>
              <ContextMenu.Item onSelect={() => onRemove(mailbox)} className="flex cursor-default items-center gap-2 rounded px-2 py-1.5 text-red-700 outline-none data-highlighted:bg-red-50">
                <Trash2 className="size-4" />
                Remove mailbox…
              </ContextMenu.Item>
            </ContextMenu.Content>
          </ContextMenu.Portal>
          </ContextMenu.Root>
          )
        })}
        {mailboxes.length === 0 && <p className="px-2 py-6 text-center text-sm text-neutral-500">No mailboxes yet. Add one with +.</p>}
      </div>
    </aside>
  )
}
