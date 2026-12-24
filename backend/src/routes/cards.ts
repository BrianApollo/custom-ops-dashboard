import { Router } from 'express'
import { currentUser } from '../auth/session'
import { auditStatement } from '../lib/audit'
import { batch, nowIso, rows, sql } from '../lib/d1'
import { conflict, forbidden, invalid, notFound } from '../lib/errors'
import { RECORD_ID } from '../lib/ids'
import { isAdmin } from '../permissions'

// The Cards page's two writes (Jay, 2026-12-25). They are routes of their own, not the generic data API,
// because "this card is on that ad account" and "delete the card's details" have to happen together or not
// at all: once a card is connected, its number, date, code and postcode are deleted and only the last four
// digits stay. `Our Card` on an ad account is read-only in the data API, so these are its only writers and
// a connected card can never hold details.
export const cardsRouter = Router()

function ids(res: Parameters<typeof currentUser>[0], cardId: string, body: unknown) {
  if (!isAdmin(currentUser(res).role)) throw forbidden()
  const adAccountId = (body as { adAccountId?: unknown } | undefined)?.adAccountId
  if (!RECORD_ID.test(cardId)) throw invalid('Not a card id', 'id')
  if (typeof adAccountId !== 'string' || !RECORD_ID.test(adAccountId)) throw invalid('adAccountId must be a record id', 'adAccountId')
  return adAccountId
}

// POST /cards/:id/connect { adAccountId, from }
// `from` is the card the caller's screen shows on that ad account (null = none). The link is only written if
// that is still true, so an old screen cannot undo someone else's newer choice. In the same transaction the
// card's details are deleted, and only if the card really is on an ad account at that moment.
cardsRouter.post('/cards/:id/connect', async (req, res) => {
  const cardId = req.params.id
  const adAccountId = ids(res, cardId, req.body)
  const from = (req.body as { from?: unknown }).from ?? null
  if (from !== null && (typeof from !== 'string' || !RECORD_ID.test(from))) throw invalid('from must be a card id or null', 'from')
  const [card] = await rows(sql('SELECT status FROM cards WHERE id = ?', cardId))
  if (!card) throw notFound(`Card ${cardId}`)
  if (card.status === 'Getting details') throw conflict('This card is still being made.')
  const [account] = await rows(sql('SELECT id FROM ad_accounts WHERE id = ?', adAccountId))
  if (!account) throw notFound(`Ad account ${adAccountId}`)

  const now = nowIso()
  const [linked] = await batch([
    sql('UPDATE ad_accounts SET our_card_id = ?1, updated_at = ?2 WHERE id = ?3 AND our_card_id IS ?4 RETURNING id', cardId, now, adAccountId, from),
    // every value on the right is the row as it was, so the last four digits are taken before the number goes
    sql(
      `UPDATE cards SET last4 = coalesce(nullif(last4, ''), substr(card_number, -4)), card_number = NULL, expiry = NULL, cvv = NULL, postcode = NULL,
         status = 'Connected', updated_at = ?2
       WHERE id = ?1 AND EXISTS (SELECT 1 FROM ad_accounts WHERE our_card_id = ?1)`,
      cardId,
      now,
    ),
  ])
  if (!linked.results.length) throw conflict('That ad account was changed by someone else just now. Nothing was changed.')
  await batch([auditStatement(now, currentUser(res).id, 'card_connect', 'ad_accounts', adAccountId)])
  res.json({ connected: true })
})

// POST /cards/:id/disconnect { adAccountId }: takes the card off that ad account, only if it is still on it.
// The card's details stay deleted.
cardsRouter.post('/cards/:id/disconnect', async (req, res) => {
  const cardId = req.params.id
  const adAccountId = ids(res, cardId, req.body)
  const now = nowIso()
  const cleared = await rows(sql('UPDATE ad_accounts SET our_card_id = NULL, updated_at = ?1 WHERE id = ?2 AND our_card_id = ?3 RETURNING id', now, adAccountId, cardId))
  if (!cleared.length) throw conflict('That ad account was changed by someone else just now. Nothing was changed.')
  await batch([auditStatement(now, currentUser(res).id, 'card_disconnect', 'ad_accounts', adAccountId)])
  res.json({ connected: false })
})
