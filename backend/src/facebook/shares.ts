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

// Is a profile in a business? One look, for one pair, so an invite done by hand can be confirmed without a
// whole sync. `own` is the profile's own login when it has one: its list of businesses answers at once, with
// its role. A waiting invite only shows to an admin of the business, by the email it was sent to.
export interface MemberCheck extends ShareCheck {
  roles?: string[]
}
export async function checkMember(own: Reader | undefined, admins: Reader[], fbBmId: string, email: string): Promise<MemberCheck> {
  let calls = 0
  let last = ''
  let looked = false
  if (own) {
    calls++
    try {
      const mine = await own.list('me/businesses', { fields: 'id,permitted_roles', limit: 100 })
      looked = true
      const business = mine.find((other) => String(other.id) === fbBmId)
      if (business) return { state: 'connected', calls, roles: (business.permitted_roles as string[] | undefined) ?? [] }
    } catch (error) {
      last = (error as Error).message
    }
  }
  for (const admin of admins) {
    calls++
    try {
      const pending = await admin.list(`${fbBmId}/pending_users`, { fields: 'email,role,status', limit: 200 })
      looked = true
      // `status` says what it is waiting for: PENDING_INTEGRITY_REVIEW = another admin of the business must approve
      // before Facebook sends the email at all (seen 2026-12-24, KF BM 01); anything else = sent, not accepted yet
      const invite = email ? pending.find((other) => String(other.email ?? '').toLowerCase() === email.toLowerCase()) : undefined
      if (invite) return { state: 'pending', calls, detail: String(invite.status ?? '') }
      break
    } catch (error) {
      last = (error as Error).message
    }
  }
  return looked ? { state: 'none', calls } : { state: 'unknown', calls, detail: last || 'No profile with a token can look at this business.' }
}
