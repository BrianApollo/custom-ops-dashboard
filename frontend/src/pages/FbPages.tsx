import { useState } from 'react'
import { useAuth } from '../auth'
import { profileHasPage } from '../components/fb-setup/model'
import { Count, From, OnOff, TD, TH, YesNo } from '../components/fb-setup/parts'
import { RoleMark } from '../components/infrastructure/RoleMark'
import { itemKey, useInfrastructure, type Item } from '../components/infrastructure/model'
import { api, ApiError, text } from '../lib/api'

// The Facebook pages (Jay, 2026-12-24): which ones we run ads on, and whether customer service (the profile
// Re:amaze is logged in as) can answer on each. Same records as Infrastructure; the only thing written here is
// the "We run on it" switch (field `In Use`).
export function FbPages() {
  const { expire } = useAuth()
  const { data, error, reload } = useInfrastructure()
  const [notice, setNotice] = useState('')
  const [pending, setPending] = useState<Record<string, boolean>>({})

  if (error) {
    return (
      <div role="alert" className="rounded-lg border border-dashed border-red-300 px-4 py-10 text-center text-sm text-red-700">
        {error}
      </div>
    )
  }
  if (!data) return <p className="px-4 py-10 text-center text-sm text-neutral-500">Loading…</p>

  const reamaze = data.profiles.find((profile) => profile.id === data.tools['Re:amaze']?.profileId)
  const inUse = (page: Item) => pending[page.id] ?? page.record.fields['In Use'] === true
  const has = (page: Item) => (reamaze ? profileHasPage(reamaze, page) : undefined)
  const rows = data.pages.filter((page) => !page.hidden).sort((a, b) => Number(inUse(b)) - Number(inUse(a)) || a.name.localeCompare(b.name))
  const running = rows.filter(inUse)
  const missing = running.filter((page) => has(page) === false).length

  async function flip(page: Item, on: boolean) {
    setPending((now) => ({ ...now, [page.id]: on }))
    setNotice('')
    try {
      await api(`/data/pages/${page.id}`, { method: 'PATCH', body: { fields: { 'In Use': on } } })
      reload()
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) expire()
      else setNotice((err as Error).message)
      setPending((now) => ({ ...now, [page.id]: !on }))
    }
  }

  return (
    <>
      <h1 className="text-2xl font-semibold tracking-tight">Pages</h1>
      <div className="mt-4 flex flex-wrap items-center gap-2">
        <Count n={running.length} tone="good">
          we run on
        </Count>
        {reamaze ? (
          <Count n={missing} tone={missing ? 'bad' : 'good'}>
            of those Re:amaze does not have
          </Count>
        ) : (
          <span className="rounded-full border-[1.5px] border-amber-300 px-3 py-1 text-sm text-amber-700">No Re:amaze profile set (Infrastructure)</span>
        )}
      </div>
      {notice && (
        <p role="alert" className="mt-3 text-sm text-red-700">
          {notice}
        </p>
      )}

      <div className="mt-4 w-fit max-w-full overflow-x-auto rounded-xl border border-neutral-200">
        <table className="text-sm">
          <thead>
            <tr className="border-b border-neutral-200">
              <th scope="col" className={`${TH} w-72`}>
                Page
              </th>
              <th scope="col" className={TH}>
                We run on it<From>by hand</From>
              </th>
              <th scope="col" className={TH}>
                <span className="flex items-center gap-1.5">
                  <RoleMark role="Re:amaze" className="size-4" />
                  Re:amaze has it
                </span>
                <From>{reamaze ? `as ${reamaze.name}` : 'no profile set'}</From>
              </th>
              <th scope="col" className={TH}>
                Profiles<From>sync</From>
              </th>
              <th scope="col" className={TH}>
                Published<From>sync</From>
              </th>
            </tr>
          </thead>
          <tbody className="divide-y divide-neutral-100">
            {rows.map((page) => {
              const profiles = ((page.record.fields['Linked Profiles'] as string[] | undefined) ?? []).flatMap((id) => data.byKey.get(itemKey('profile', id)) ?? [])
              const published = text(page.record, 'Published')
              return (
                <tr key={page.id} data-page={page.id} data-running={inUse(page)}>
                  <th scope="row" className={`${TD} text-left font-medium`}>
                    {page.name}
                  </th>
                  <td className={TD}>
                    <OnOff on={inUse(page)} label={`${page.name}: we run on it`} onChange={(on) => flip(page, on)} />
                  </td>
                  <td className={TD}>
                    <YesNo value={has(page)} yes="Re:amaze has it" no="Re:amaze does not have it" />
                  </td>
                  <td className={`${TD} text-neutral-600 tabular-nums`} title={profiles.map((profile) => profile.name).join(', ')}>
                    {profiles.length}
                  </td>
                  <td className={`${TD} ${/^unpublished/i.test(published) ? 'font-medium text-red-600' : 'text-neutral-600'}`}>{published}</td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
    </>
  )
}
