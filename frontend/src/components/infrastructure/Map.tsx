import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import { matchesSearch } from '../../lib/search'
import { Info, TriangleAlert } from 'lucide-react'
import { sectionOf } from '../fb-setup/model'
import { directAccounts, isLive, isNormal, KINDS, needsCheck, LAYER, linked, ownerOf, statusTone, verificationMark, type Data, type Item, type Kind, type Tone } from './model'
import { ItemMenu, useItemActions } from './ItemMenu'
import { Badge } from './parts'

interface Props {
  data: Data
  search: string
  showAll: boolean
  // the focused record and everything connected to it; the rest is not drawn
  focus?: Set<string>
  // the focused record
  selectedKey?: string
  // a click on a card
  onSelect: (key: string) => void
}

// which side of each card a line leaves from: side links run left to right, the others top to bottom
type Flow = 'across' | 'down'
interface Edge {
  from: string
  to: string
  flow: Flow
}
interface Line extends Edge {
  path: string
}

const EDGE_TONE: Record<Tone, string> = {
  green: 'border-l-emerald-500',
  amber: 'border-l-amber-500',
  red: 'border-l-red-500',
  blue: 'border-l-blue-500',
  neutral: 'border-l-neutral-300',
}

// a card's key starts with its kind (`profile:rec…`)
const layer = (key: string) => LAYER[key.slice(0, key.indexOf(':')) as Kind]

const GROUP_TONE: Record<Kind, string> = {
  adAccount: 'border-t-emerald-500',
  page: 'border-t-amber-500',
  profile: 'border-t-violet-500',
  bm: 'border-t-blue-500',
  pixel: 'border-t-pink-500',
}

// The whole setup as one picture, read left to right: pages, profiles and business managers
// in the first column (each a block of cards side by side), then ad accounts, then pixels, with a line for every link between them.
// Pointing at a card picks out what it is connected to; clicking one leaves only that
// (`focus`), and right-clicking one opens its menu.
export function Map({ data, search, showAll, focus: kept, selectedKey, onSelect }: Props) {
  const container = useRef<HTMLDivElement>(null)
  const cards = useRef(new globalThis.Map<string, HTMLElement>())
  const [lines, setLines] = useState<Line[]>([])
  const [size, setSize] = useState({ width: 0, height: 0 })
  const [pointed, setPointed] = useState<string>()
  const actions = useItemActions()
  // the ad accounts that run nothing (and need no help) are folded away until asked for: with nothing selected the
  // column holds the ones in play, not every account Facebook still has active
  const [idle, setIdle] = useState(false)

  // while one record is selected, what it is connected to is shown whatever was typed in the search
  const term = kept ? '' : search.trim().toLowerCase()
  const { shown, edges, folded, foldable } = useMemo(() => {
    const visible = (items: Item[]) =>
      items.filter((item) => (showAll || needsCheck(item) || (!item.hidden && isLive(item))) && (!kept || kept.has(item.key)) && matchesSearch(term, item.haystack))
    // in play = running a live campaign or page likes, or needing help (the Ad Accounts page's own filing)
    const now = Date.now()
    const inPlay = (item: Item) => sectionOf(item, now) !== 'preparing'
    const accounts = visible(data.adAccounts)
    const folding = !showAll && !kept && !term && !idle
    const shown: Record<Kind, Item[]> = {
      adAccount: folding ? accounts.filter(inPlay) : accounts,
      page: visible(data.pages),
      profile: visible(data.profiles),
      bm: visible(data.bms),
      pixel: visible(data.pixels),
    }
    const keys = new Set(Object.values(shown).flatMap((items) => items.map((item) => item.key)))
    const edges: Edge[] = []
    const link = (from: Item, to: Item, flow: Flow) => keys.has(from.key) && keys.has(to.key) && edges.push({ from: from.key, to: to.key, flow })
    for (const profile of shown.profile) {
      for (const page of linked(data, profile, 'page')) link(page, profile, 'down')
      for (const bm of linked(data, profile, 'bm')) link(profile, bm, 'down')
      // a personal ad account, or one shared with the person: no business of the profile leads to it
      for (const account of directAccounts(data, profile)) link(profile, account, 'across')
    }
    for (const bm of shown.bm) {
      for (const account of linked(data, bm, 'adAccount')) link(bm, account, 'across')
    }
    for (const account of shown.adAccount) {
      for (const pixel of linked(data, account, 'pixel')) link(account, pixel, 'across')
    }
    return { shown, edges, folded: folding ? accounts.length - shown.adAccount.length : 0, foldable: !showAll && !kept && !term ? accounts.filter((item) => !inPlay(item)).length : 0 }
  }, [data, term, showAll, kept, idle])

  // The lines are drawn from where the cards actually ended up, so they are measured
  // after every layout and again whenever the picture changes size.
  useLayoutEffect(() => {
    const box = container.current
    if (!box) return
    function measure() {
      const frame = box!.getBoundingClientRect()
      const at = (key: string) => {
        const card = cards.current.get(key)
        if (!card) return undefined
        const rect = card.getBoundingClientRect()
        return { left: rect.left - frame.left, right: rect.right - frame.left, top: rect.top - frame.top, bottom: rect.bottom - frame.top }
      }
      setSize({ width: box!.scrollWidth, height: box!.scrollHeight })
      setLines(
        edges.flatMap((edge) => {
          const a = at(edge.from)
          const b = at(edge.to)
          if (!a || !b) return []
          if (edge.flow === 'across') {
            const [x1, y1, x2, y2] = [a.right, (a.top + a.bottom) / 2, b.left, (b.top + b.bottom) / 2]
            const bend = (x1 + x2) / 2
            return [{ ...edge, path: `M ${x1} ${y1} C ${bend} ${y1}, ${bend} ${y2}, ${x2} ${y2}` }]
          }
          const [x1, y1, x2, y2] = [(a.left + a.right) / 2, a.bottom, (b.left + b.right) / 2, b.top]
          const bend = (y1 + y2) / 2
          return [{ ...edge, path: `M ${x1} ${y1} C ${x1} ${bend}, ${x2} ${bend}, ${x2} ${y2}` }]
        }),
      )
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(box)
    return () => observer.disconnect()
  }, [edges])

  // the card being pointed at, or failing that the one whose details are open
  const focus = pointed ?? selectedKey
  // Everything the focused card reaches through the chain page → profile → business manager →
  // ad account → pixel, in both directions but never doubling back (see relatedKeys).
  const related = useMemo(() => {
    if (!focus) return undefined
    const neighbours = new globalThis.Map<string, string[]>()
    for (const edge of edges) {
      neighbours.set(edge.from, [...(neighbours.get(edge.from) ?? []), edge.to])
      neighbours.set(edge.to, [...(neighbours.get(edge.to) ?? []), edge.from])
    }
    const keys = new Set([focus])
    for (const direction of [1, -1]) {
      let frontier = [focus]
      while (frontier.length) {
        const next: string[] = []
        for (const key of frontier) {
          for (const other of neighbours.get(key) ?? []) {
            if (Math.sign(layer(other) - layer(key)) !== direction || keys.has(other)) continue
            keys.add(other)
            next.push(other)
          }
        }
        frontier = next
      }
    }
    return keys
  }, [focus, edges])

  function card(item: Item) {
    const Icon = KINDS[item.kind].icon
    const dimmed = related && !related.has(item.key)
    const owner = ownerOf(data, item)
    const mark = verificationMark(item)
    const noToken = (item.kind === 'profile' || item.kind === 'bm') && !item.record.fields.hasToken
    const noTokenHint =
      item.kind === 'bm'
        ? 'No system user token stored. Open the owning profile in AdsPower and press Add BM Token.'
        : 'No access token stored. Open this profile in AdsPower and press Add Profile Token.'
    // what it leads to, in place of the lines that are only drawn for the card pointed at
    const live = (kind: Kind) => linked(data, item, kind).filter((other) => !other.hidden && isLive(other)).length
    const many = (n: number, one: string, more: string) => (n ? [`${n} ${n === 1 ? one : more}`] : [])
    const leads =
      item.kind === 'profile'
        ? [...many(live('bm'), 'BM', 'BMs'), ...many(live('adAccount'), 'account', 'accounts')].join(' · ')
        : item.kind === 'bm'
          ? many(live('adAccount'), 'account', 'accounts').join('')
          : ''
    return (
      // the pointer is on the card for as long as it is anywhere in this box, the details button included
      <div key={item.key} className="group relative" onMouseEnter={() => setPointed(item.key)} onMouseLeave={() => setPointed(undefined)}>
      <ItemMenu item={item}>
        <button
          ref={(element) => {
            if (element) cards.current.set(item.key, element)
            else cards.current.delete(item.key)
          }}
          onClick={() => onSelect(item.key)}
          onFocus={() => setPointed(item.key)}
          onBlur={() => setPointed(undefined)}
          aria-label={`${KINDS[item.kind].label} ${item.name}${owner ? `, owned by ${owner.name}` : ''}, show only what it is connected to`}
          aria-pressed={selectedKey === item.key}
          className={`relative flex w-36 flex-col items-center gap-1 rounded-md border border-l-4 border-neutral-200 bg-white px-2 py-2 text-center text-xs shadow-sm transition-opacity hover:border-neutral-400 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700 ${EDGE_TONE[item.status ? statusTone(item.status) : 'neutral']} ${selectedKey === item.key ? 'ring-2 ring-blue-700' : ''} ${dimmed ? 'opacity-30' : ''} ${item.hidden ? 'border-dashed' : ''}`}
        >
          {noToken && (
            <span className="absolute top-1 left-1" title={noTokenHint}>
              <span className="flex items-center gap-0.5 rounded bg-amber-50 px-1 text-[9px] leading-4 font-semibold text-amber-800">
                <TriangleAlert className="size-2.5" aria-label={item.kind === 'bm' ? 'No system user token' : 'No access token'} />
                No token
              </span>
            </span>
          )}
          {mark && (
            <span className={`absolute top-1 right-1 rounded px-1 text-[9px] leading-4 font-semibold ${mark.label === 'V' ? 'bg-emerald-50 text-emerald-700' : 'bg-neutral-100 text-neutral-500'}`} title={mark.title}>
              {mark.label}
            </span>
          )}
          <Icon className="size-4 text-neutral-500" />
          {/* two lines for a long name; a name that is only a long number shows its end, the part that differs */}
          <span className="line-clamp-2 w-full font-medium [overflow-wrap:anywhere]" title={item.name}>
            {/^\d{13,}$/.test(item.name) ? `…${item.name.slice(-8)}` : item.name}
          </span>
          {owner && (
            <span className="w-full truncate text-[11px] text-neutral-500" title={`Owned by ${owner.name}`}>
              owned by {owner.name}
            </span>
          )}
          {leads && <span className="w-full truncate text-[11px] text-neutral-500">{leads}</span>}
          {/* a card in its normal state carries no pill: only what is out of the ordinary does */}
          {item.status && !isNormal(item) && <Badge tone={statusTone(item.status)}>{item.status}</Badge>}
        </button>
      </ItemMenu>
        {/* the way into the details sidebar that does not need a right-click; shown on the card pointed at (always, where there is no pointer) */}
        <button
          type="button"
          onClick={() => actions?.openDetails(item.key)}
          onFocus={() => setPointed(item.key)}
          onBlur={() => setPointed(undefined)}
          aria-label={`Details of ${KINDS[item.kind].label.toLowerCase()} ${item.name}`}
          title="Details"
          className="absolute right-1 bottom-1 z-[1] flex size-5 items-center justify-center rounded text-neutral-400 opacity-0 group-hover:opacity-100 hover:bg-neutral-100 hover:text-neutral-900 focus-visible:opacity-100 focus-visible:outline-2 focus-visible:outline-blue-700 [@media(hover:none)]:opacity-100"
        >
          <Info className="size-3.5" />
        </button>
      </div>
    )
  }

  function group(kind: Kind, layout: string) {
    return (
      <section className={`rounded-lg border border-t-4 border-neutral-200 p-3 ${GROUP_TONE[kind]}`}>
        <h2 className="mb-3 text-xs font-semibold tracking-wide text-neutral-600 uppercase">
          {KINDS[kind].plural} <span className="font-normal text-neutral-400">({shown[kind].length})</span>
        </h2>
        {shown[kind].length ? (
          <div className={layout}>{shown[kind].map(card)}</div>
        ) : (
          <p className="w-36 text-center text-xs text-neutral-400">None</p>
        )}
      </section>
    )
  }

  return (
    <div className="overflow-x-auto rounded-lg border border-neutral-200 bg-neutral-50/60">
      {!selectedKey && <p className="px-6 pt-4 text-xs text-neutral-500">Point at a card to see what it is connected to. Click it to keep only those on screen.</p>}
      <div ref={container} className="relative grid min-w-[64rem] grid-cols-[minmax(0,1fr)_auto_auto] items-start gap-x-24 p-6">
        {/* the lines sit under the cards and take no clicks */}
        {/* Only the lines of the card being pointed at or selected are drawn: every line of its chain, not only the
            ones touching it. With nothing pointed at there are none (Jay, 2026-12-26: all of them at once was a mess). */}
        <svg width={size.width} height={size.height} className="pointer-events-none absolute top-0 left-0" aria-hidden>
          {related !== undefined &&
            lines
              .filter((line) => related.has(line.from) && related.has(line.to))
              .map((line) => <path key={`${line.from}>${line.to}`} d={line.path} fill="none" strokeWidth={2} className="stroke-blue-600" />)}
        </svg>

        <div className="relative flex flex-col items-center gap-14">
          {group('page', 'flex flex-wrap justify-center gap-2')}
          {group('profile', 'flex flex-wrap justify-center gap-2')}
          {/* side by side like the pages and profiles above them (Jay, 2026-12-26), not one long column */}
          {group('bm', 'flex flex-wrap justify-center gap-2')}
        </div>
        <div className="relative">
          {group('adAccount', shown.adAccount.length > 30 ? 'grid grid-cols-3 gap-2' : shown.adAccount.length > 10 ? 'grid grid-cols-2 gap-2' : 'flex flex-col gap-2')}
          {foldable > 0 && (
            <button type="button" onClick={() => setIdle(!idle)} aria-expanded={idle} className="mt-2 w-full rounded-md border border-dashed border-neutral-300 bg-white px-2 py-1.5 text-xs font-medium text-neutral-600 hover:border-neutral-400 hover:text-neutral-900">
              {idle ? `Hide the ${foldable} that run nothing` : `Show ${folded} more that run nothing`}
            </button>
          )}
        </div>
        <div className="relative">{group('pixel', 'flex flex-col gap-2')}</div>
      </div>
    </div>
  )
}
