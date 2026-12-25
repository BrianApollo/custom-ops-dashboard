import { forbidden } from '../lib/errors'
import type { WritePlan } from './write'

// Profile Hub rule: what a profile arrived with (`Original Data`) is written
// once. The first write stamps `received_locked_at`; after that a value that
// was delivered can never change through the data routes, so the Received
// column stays what the supplier delivered while the live credentials are
// rotated. A key that is still blank may be filled in later, once.

export const RECEIVED_COLUMNS = ['original_data', 'received_locked_at']

// the delivered values of a record: the keys that hold something
export const receivedValues = (raw: unknown): Record<string, string> => {
  if (typeof raw !== 'string' || !raw.trim()) return {}
  try {
    const parsed: unknown = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
    return Object.fromEntries(Object.entries(parsed as Record<string, unknown>).filter(([, v]) => typeof v === 'string' && v.trim()) as [string, string][])
  } catch {
    return {}
  }
}

export function lockReceived(plan: WritePlan, lockedAt: unknown, stored: unknown, now: string) {
  const touches = RECEIVED_COLUMNS.filter((column) => column in plan.columns)
  if (touches.length === 0) return
  if (!lockedAt) {
    if (plan.columns.original_data) plan.columns.received_locked_at = now
    return
  }
  if ('received_locked_at' in plan.columns) throw forbidden('The received data is locked and cannot be changed', 'Original Data')
  // locked: only blank keys may be added; every delivered value must stay as it is
  const before = receivedValues(stored)
  const after = receivedValues(plan.columns.original_data)
  for (const [key, value] of Object.entries(before)) {
    if (after[key] !== value) throw forbidden(`The received ${key} is locked and cannot be changed`, 'Original Data')
  }
  plan.columns.original_data = JSON.stringify({ ...before, ...after }, null, 2)
}
