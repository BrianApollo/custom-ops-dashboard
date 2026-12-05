import { DropdownMenu } from 'radix-ui'
import { Link } from 'react-router'
import { text, type ApiRecord } from '../../lib/api'
import { PROVIDER_LABEL, type Mailbox, type ProviderId, type ProviderInfo } from '../emails/model'
import { Tip } from '../ui'
import { displayName, F, fbEmailSource, parseOriginal, resolveFbEmail } from './model'

// Whether a profile's email addresses are connected on the Emails page.

// connected mailboxes by lower-case address; undefined until they have loaded
export type MailboxIndex = Map<string, Mailbox>
export const indexMailboxes = (mailboxes: Mailbox[]): MailboxIndex => new Map(mailboxes.map((mailbox) => [mailbox.email.toLowerCase(), mailbox]))

// ok: connected and its sign-in works. broken: connected, but the sign-in has ended. missing: not on the Emails page.
export type EmailState = 'ok' | 'broken' | 'missing'

export function emailState(index: MailboxIndex, address: string): EmailState {
  const mailbox = index.get(address.trim().toLowerCase())
  return !mailbox ? 'missing' : mailbox.ok ? 'ok' : 'broken'
}

// The addresses that count for a profile: its Facebook login email and its own mailbox
export function emailsOf(record: ApiRecord) {
  const facebook = resolveFbEmail(fbEmailSource(record), parseOriginal(record.fields[F.original]), (field) => text(record, field))
  const seen = new Set<string>()
  return [facebook, text(record, F.mailboxEmail)].map((address) => address.trim()).filter((address) => address && !seen.has(address.toLowerCase()) && seen.add(address.toLowerCase()))
}

// One state for the whole profile: the worst of its addresses. null when it has no address.
export function profileEmailState(record: ApiRecord, index: MailboxIndex): EmailState | null {
  const states = emailsOf(record).map((address) => emailState(index, address))
  if (states.length === 0) return null
  return states.includes('broken') ? 'broken' : states.includes('missing') ? 'missing' : 'ok'
}

// The other way round, for the Emails page: which profiles use an address, by
// lower-case address. The recovery email counts here too, so a connected
// recovery mailbox still says whose it is.
export type ProfileRef = { id: string; name: string }
export function profilesByEmail(records: ApiRecord[]) {
  const index = new Map<string, ProfileRef[]>()
  for (const record of records) {
    const addresses = new Set([...emailsOf(record), text(record, F.recoveryEmail).trim()].filter(Boolean).map((address) => address.toLowerCase()))
    for (const address of addresses) index.set(address, [...(index.get(address) ?? []), { id: record.id, name: displayName(record) }])
  }
  return index
}

const DOT: Record<EmailState, { tone: string; label: string }> = {
  ok: { tone: 'bg-emerald-500', label: 'Email connected' },
  broken: { tone: 'bg-amber-500', label: 'Email needs reconnecting' },
  missing: { tone: 'bg-neutral-300', label: 'Email not connected' },
}

// The dot at the start of a row in the profile list
export function EmailDot({ state }: { state: EmailState | null }) {
  if (!state) return <span className="size-2 shrink-0" />
  return (
    <Tip label={DOT[state].label} side="right">
      <span role="img" aria-label={DOT[state].label} className={`size-2 shrink-0 rounded-full ${DOT[state].tone}`} />
    </Tip>
  )
}

const MICROSOFT = /@(outlook|hotmail|live|msn|windowslive)\.[a-z.]+$/i
const GOOGLE = /@(gmail|googlemail)\.com$/i
// which sign-in an address belongs to, when its ending says so
export const guessProvider = (address: string): ProviderId | null => (MICROSOFT.test(address) ? 'microsoft' : GOOGLE.test(address) ? 'google' : null)

const CHIP = 'inline-flex h-6 shrink-0 items-center gap-1.5 rounded-md px-2 text-[11px] font-medium whitespace-nowrap ring-1 ring-inset focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-blue-700 disabled:cursor-not-allowed disabled:opacity-60'

interface Props {
  address: string
  index: MailboxIndex | undefined
  providers: ProviderInfo[]
  // sends the browser to that provider's sign-in page for this address
  onConnect: (address: string, provider: ProviderId) => void
  // a sign-in is being started, or leaving the page would lose edits
  blocked: string
}

// Beside an email on a profile: its state on the Emails page, and the way to fix it
export function EmailStatus({ address, index, providers, onConnect, blocked }: Props) {
  if (!address.trim() || !index) return null
  const mailbox = index.get(address.trim().toLowerCase())

  if (mailbox?.ok) {
    return (
      <Tip label="Connected on the Emails page. Click to open its inbox.">
        <Link to={`/emails?mailbox=${mailbox.id}`} className={`${CHIP} bg-emerald-50 text-emerald-800 ring-emerald-600/20 hover:bg-emerald-100`}>
          <span className="size-1.5 rounded-full bg-emerald-500" />
          Connected
        </Link>
      </Tip>
    )
  }

  const tone = mailbox ? 'bg-amber-50 text-amber-800 ring-amber-600/20 hover:bg-amber-100' : 'bg-white text-neutral-700 ring-neutral-300 hover:bg-neutral-50'
  const dot = <span className={`size-1.5 rounded-full ${mailbox ? 'bg-amber-500' : 'bg-neutral-300'}`} />
  const label = mailbox ? 'Reconnect' : 'Connect'
  const why = blocked || (mailbox ? `Its ${PROVIDER_LABEL[mailbox.provider]} sign-in has ended. Sign in again to bring it back.` : 'Not on the Emails page yet. Sign in to this mailbox to add it.')

  // a mailbox that was connected before, or an address whose ending says what it is, needs no question
  const known = mailbox?.provider ?? guessProvider(address)
  if (known) {
    const ready = providers.find((provider) => provider.id === known)?.ready ?? false
    return (
      <Tip label={ready ? why : `${PROVIDER_LABEL[known]} is not set up on this dashboard yet.`}>
        <button type="button" disabled={!!blocked || !ready} onClick={() => onConnect(address.trim(), known)} className={`${CHIP} ${tone}`}>
          {dot}
          {label}
        </button>
      </Tip>
    )
  }

  // any other address could be either kind, so the person picks
  return (
    <DropdownMenu.Root>
      <Tip label={why}>
        <DropdownMenu.Trigger disabled={!!blocked} className={`${CHIP} ${tone}`}>
          {dot}
          {label}
        </DropdownMenu.Trigger>
      </Tip>
      <DropdownMenu.Portal>
        <DropdownMenu.Content align="end" sideOffset={6} className="z-50 min-w-52 rounded-md border border-neutral-200 bg-white p-1 text-sm shadow-lg">
          {providers.map((provider) => (
            <DropdownMenu.Item
              key={provider.id}
              disabled={!provider.ready}
              onSelect={() => onConnect(address.trim(), provider.id)}
              className="cursor-default rounded px-2 py-1.5 outline-none data-disabled:text-neutral-400 data-highlighted:bg-neutral-100"
            >
              It is {provider.label === 'Outlook' ? 'an' : 'a'} {provider.label} mailbox{provider.ready ? '' : ' (not set up yet)'}
            </DropdownMenu.Item>
          ))}
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  )
}
