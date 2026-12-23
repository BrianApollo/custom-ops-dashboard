import type { FacebookClient } from '../lib/facebook'

// Has an ad account reached a business? Asked for ONE pair, so a share done by hand can be confirmed without a
// whole sync (Jay, 2026-12-24).
// connected = the business has the account; pending = a request exists and waits to be accepted;
// none = Facebook shows nothing for this pair; unknown = no login we hold could look.
export type ShareState = 'connected' | 'pending' | 'none' | 'unknown'
export interface ShareCheck {
  state: ShareState
  // Facebook calls made
  calls: number
  detail?: string
}

type Reader = Pick<FacebookClient, 'list'>

// `accountSide`: logins that can see the ad account's own list of partner businesses (an admin of the owning
// business, or the profile that owns a personal account). That list answers in one call, and it is the only
// place a pending request shows. `bmSide`: admins of the business, used only if no account-side login can read:
// they can say "it is there", but not whether a request is waiting.
export async function checkShare(accountSide: Reader[], bmSide: Reader[], fbAccountId: string, fbBmId: string): Promise<ShareCheck> {
  let calls = 0
  let last = ''
  for (const client of accountSide) {
    calls++
    try {
      const partners = await client.list(`act_${fbAccountId}/agencies`, {
        fields: 'id,access_status',
        limit: 200,
      })
      const mine = partners.find((partner) => String(partner.id) === fbBmId)
      if (!mine) return { state: 'none', calls }
      const status = String(mine.access_status ?? '')
      return status === 'CONFIRMED' ? { state: 'connected', calls } : { state: 'pending', calls, detail: status }
    } catch (error) {
      last = (error as Error).message
    }
  }
  for (const client of bmSide) {
    try {
      for (const edge of ['client_ad_accounts', 'owned_ad_accounts']) {
        calls++
        const accounts = await client.list(`${fbBmId}/${edge}`, {
          fields: 'account_id',
          limit: 500,
        })
        if (accounts.some((account) => String(account.account_id ?? account.id).replace(/^act_/, '') === fbAccountId)) return { state: 'connected', calls }
      }
      return {
        state: 'none',
        calls,
        detail: 'Seen from the business only: a waiting request would not show.',
      }
    } catch (error) {
      last = (error as Error).message
    }
  }
  return {
    state: 'unknown',
    calls,
    detail: last || 'No profile with a token can look at this ad account or business.',
  }
}
