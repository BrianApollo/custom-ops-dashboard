import { Check, Minus, X } from 'lucide-react'
import { Switch } from 'radix-ui'
import type { ReactNode } from 'react'
import type { Item } from '../infrastructure/model'
import { Tip } from '../ui'
import { stageOf } from './model'

// Small pieces the FB assets pages share (Setups, Ad Accounts, Pages), so a tick, a switch and the spend bars
// look the same everywhere.

// How far along an ad account is, as three bars: none lit = never ran, one or two = page likes, three = in real use
export function Spend({ account }: { account: Item }) {
  const stage = stageOf(account)
  const money = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: stage.spent < 100 ? 2 : 0 }).format(stage.spent)
  const label = `${stage.label} · ${money} spent`
  const lit = stage.step === 3 ? 'fill-emerald-600' : 'fill-amber-500'
  return (
    <Tip label={label}>
      <svg viewBox="0 0 14 14" className="size-3.5 shrink-0" role="img" aria-label={label} data-stage={stage.step}>
        {[0, 1, 2].map((bar) => (
          <rect key={bar} x={bar * 5} y={9 - bar * 4} width="3.5" height={5 + bar * 4} rx="1" className={bar < stage.step ? lit : 'fill-neutral-200'} />
        ))}
      </svg>
    </Tip>
  )
}

// yes, no, or cannot say (nothing to check against yet)
export function YesNo({ value, yes, no }: { value: boolean | undefined; yes: string; no: string }) {
  if (value === undefined) {
    return (
      <span className="inline-flex size-7 items-center justify-center rounded-full border border-neutral-200 text-neutral-400">
        <Minus className="size-4" aria-label="Not known" />
      </span>
    )
  }
  return value ? (
    <span className="inline-flex size-7 items-center justify-center rounded-full bg-emerald-100 text-emerald-700">
      <Check className="size-4" strokeWidth={3.5} aria-label={yes} />
    </span>
  ) : (
    <span className="inline-flex size-7 items-center justify-center rounded-full bg-red-100 text-red-600">
      <X className="size-4" strokeWidth={3.5} aria-label={no} />
    </span>
  )
}

export function OnOff({ on, label, onChange }: { on: boolean; label: string; onChange: (on: boolean) => void }) {
  return (
    <Switch.Root
      checked={on}
      onCheckedChange={onChange}
      aria-label={label}
      className="relative h-5 w-9 shrink-0 rounded-full border-[1.5px] border-neutral-300 bg-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700 data-[state=checked]:border-emerald-600 data-[state=checked]:bg-emerald-600"
    >
      <Switch.Thumb className="block size-3.5 translate-x-0.5 rounded-full bg-neutral-300 transition-transform data-[state=checked]:translate-x-[17px] data-[state=checked]:bg-white" />
    </Switch.Root>
  )
}

// a count in a rounded outline at the top of a list page; red when it is a problem to fix
export function Count({ n, tone = 'neutral', children }: { n: number; tone?: 'good' | 'bad' | 'neutral'; children: ReactNode }) {
  const EDGE = { good: 'border-emerald-300 text-emerald-700', bad: 'border-red-300 text-red-700', neutral: 'border-neutral-200 text-neutral-700' }
  return (
    <span className={`inline-flex items-center gap-1.5 rounded-full border-[1.5px] px-3 py-1 text-sm ${EDGE[tone]}`}>
      <b className="font-semibold tabular-nums">{n}</b>
      {children}
    </span>
  )
}

export const TH = 'px-4 py-2.5 text-left text-xs font-semibold whitespace-nowrap text-neutral-600'
export const TD = 'px-4 py-2 align-middle'
// under a column heading: where its values come from
export function From({ children }: { children: ReactNode }) {
  return <span className="block text-[10px] font-medium tracking-wide text-neutral-400 uppercase">{children}</span>
}
