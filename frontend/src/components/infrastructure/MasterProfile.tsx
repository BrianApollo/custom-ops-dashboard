import { Dialog, Label } from 'radix-ui'
import { useState, type FormEvent } from 'react'
import { api } from '../../lib/api'
import { button, Select } from '../ui'
import { itemKey, saveTool, tokenState, TOOLS, type Data, type Tool } from './model'
import { Badge } from './parts'
import { RoleMark } from './RoleMark'

interface Props {
  data: Data
  // the Master Profile changed, so the lists should be read again
  onChanged: () => void
  // opens an item's details
  onSelect: (key: string) => void
}

// The profile whose token is used when nothing names one: scheduled budget and
// status changes, scaling rules, and any page left on "Master profile".
// One box of the row at the top of the page (see ProfileRoles): it sits furthest right and is laid out like the tool boxes.
function MasterProfile({ data, onChanged, onSelect }: Props) {
  const [changing, setChanging] = useState(false)
  const master = data.profiles.find((profile) => profile.id === data.masterProfileId)
  const token = master && tokenState(master.record)

  return (
    <div className="ml-auto flex min-w-0 items-center gap-2.5 max-sm:ml-0 max-sm:w-full max-sm:flex-wrap">
      <RoleMark role="Master" className="size-5" />
      <div className="min-w-0">
        <h2 className="text-sm font-semibold">Master profile</h2>
        <p className="text-xs text-neutral-500">runs schedules and rules</p>
      </div>
      {master && token ? (
        <div className="flex min-w-0 items-center gap-2.5">
          <button onClick={() => onSelect(itemKey('profile', master.id))} className="min-w-0 truncate text-sm font-medium hover:text-blue-800 hover:underline">
            {master.name}
          </button>
          <Badge tone={token.tone}>{token.label}</Badge>
        </div>
      ) : (
        <p role="status" className="rounded-md bg-amber-50 px-2.5 py-1 text-sm text-amber-900">
          {data.masterProfileId ? 'The Master Profile points at a profile that no longer exists.' : 'None is set, so scheduled actions and rules cannot run.'}
        </p>
      )}
      <button onClick={() => setChanging(true)} className={button.secondary}>
        {master ? 'Change' : 'Set Master Profile'}
      </button>

      {changing && (
        <ChangeDialog
          data={data}
          onClose={() => setChanging(false)}
          onSaved={() => {
            setChanging(false)
            onChanged()
          }}
        />
      )}
    </div>
  )
}

// The row at the top of the Infrastructure page, all on one line (Jay, 2026-12-25): the profile each tool
// logs in as, then the Master Profile furthest to the right.
export function ProfileRoles(props: Props) {
  return (
    <section aria-label="Profiles our tools and schedules use" className="mt-6 flex flex-wrap items-center gap-x-6 gap-y-3 rounded-lg border border-neutral-200 bg-white px-4 py-3">
      <ToolProfiles data={props.data} onChanged={props.onChanged} />
      <MasterProfile {...props} />
    </section>
  )
}

// The profile each outside tool is logged in to Facebook as. Set by hand: the tools do not say.
const NONE = 'none'
const TOOL_NEEDS: Record<Tool, string> = { RedTrack: 'needs every active ad account', 'Re:amaze': 'needs every page we run on' }

function ToolProfiles({ data, onChanged }: { data: Data; onChanged: () => void }) {
  const [error, setError] = useState<string>()
  const options = (current?: string) => [
    { value: NONE, label: 'Not set' },
    ...data.profiles.filter((profile) => !profile.hidden || profile.id === current).map((profile) => ({ value: profile.id, label: profile.name })),
  ]
  async function change(tool: Tool, value: string) {
    setError(undefined)
    try {
      await saveTool(data, tool, value === NONE ? undefined : value)
      onChanged()
    } catch (err) {
      setError((err as Error).message)
    }
  }
  return (
    <>
      {TOOLS.map((tool) => {
        const current = data.tools[tool]?.profileId
        return (
          <div key={tool} className="flex min-w-0 items-center gap-2.5">
            <RoleMark role={tool} className="size-5" />
            <div className="min-w-0">
              <h2 className="text-sm font-semibold">{tool} profile</h2>
              <p className="text-xs text-neutral-500">{TOOL_NEEDS[tool]}</p>
            </div>
            <Select label={`${tool} profile`} value={current ?? NONE} options={options(current)} onValueChange={(value) => change(tool, value)} className="w-44" />
          </div>
        )
      })}
      {error && (
        <p role="alert" className="text-sm text-red-700">
          {error}
        </p>
      )}
    </>
  )
}

function ChangeDialog({ data, onClose, onSaved }: { data: Data; onClose: () => void; onSaved: () => void }) {
  const [profileId, setProfileId] = useState(data.profiles.some((profile) => profile.id === data.masterProfileId) ? data.masterProfileId! : '')
  const [error, setError] = useState<string>()
  const [busy, setBusy] = useState(false)

  // hidden profiles are retired ones; the current choice stays listed even if it has been hidden since
  const options = data.profiles
    .filter((profile) => !profile.hidden || profile.id === data.masterProfileId)
    .map((profile) => ({ value: profile.id, label: `${profile.name} · ${tokenState(profile.record).label}` }))
  const chosen = data.profiles.find((profile) => profile.id === profileId)
  const token = chosen && tokenState(chosen.record)

  async function submit(event: FormEvent) {
    event.preventDefault()
    setBusy(true)
    setError(undefined)
    try {
      const fields = { 'Profile Record': [profileId] }
      // there is one Master Profile row; it is created the first time one is chosen
      if (data.masterRecordId) await api(`/data/master_profile/${data.masterRecordId}`, { method: 'PATCH', body: { fields } })
      else await api('/data/master_profile', { method: 'POST', body: { fields: { Name: 'Master Profile', ...fields } } })
      onSaved()
    } catch (err) {
      setError((err as Error).message)
      setBusy(false)
    }
  }

  return (
    <Dialog.Root open onOpenChange={(open) => !open && onClose()}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-40 bg-black/40" />
        <Dialog.Content className="fixed top-1/2 left-1/2 z-50 w-[calc(100vw-2rem)] max-w-md -translate-x-1/2 -translate-y-1/2 rounded-lg bg-white p-6 shadow-xl">
          <Dialog.Title className="text-base font-semibold">Master profile</Dialog.Title>
          <Dialog.Description className="mt-1 text-sm text-neutral-600">
            From the moment this is saved, scheduled budget and status changes, scaling rules and pages left on “Master profile” act on Facebook as this
            profile. It can only reach the ad accounts this profile has access to.
          </Dialog.Description>
          <form onSubmit={submit} className="mt-5 space-y-4">
            <div>
              <Label.Root htmlFor="master-profile" className="text-sm font-medium">
                Profile
              </Label.Root>
              <Select
                id="master-profile"
                value={profileId}
                options={options}
                placeholder={options.length ? 'Select a profile' : 'No profiles yet'}
                disabled={options.length === 0}
                onValueChange={setProfileId}
                className="mt-1.5 h-9.5 w-full"
              />
            </div>
            {token && token.tone !== 'green' && (
              <p role="status" className="rounded-md bg-amber-50 px-3 py-2 text-sm text-amber-900">
                {chosen.name}: {token.label}. {token.detail} Scheduled actions and rules will fail until this profile has a working token.
              </p>
            )}
            {error && (
              <p role="alert" className="text-sm text-red-700">
                {error}
              </p>
            )}
            <div className="flex justify-end gap-2 pt-2">
              <Dialog.Close type="button" className={button.secondary}>
                Cancel
              </Dialog.Close>
              <button type="submit" disabled={busy || !profileId || profileId === data.masterProfileId} className={button.primary}>
                {busy ? 'Saving…' : 'Save'}
              </button>
            </div>
          </form>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}
