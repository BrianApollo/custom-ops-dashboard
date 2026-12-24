import { Router } from 'express'
import { currentUser } from '../auth/session'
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
  // "the first statement of THIS request made the link": the ad account carries the card with this request's
  // timestamp. The delete and the audit row both hang on it, so a refused request changes nothing at all.
  // (Two identical requests in one millisecond share the timestamp: the second finds the card already linked to
  // that same account and already emptied, and the audit row is not written twice.)
  const LINKED = 'EXISTS (SELECT 1 FROM ad_accounts WHERE id = ?3 AND our_card_id = ?1 AND updated_at = ?2)'
  const [linked] = await batch([
    sql('UPDATE ad_accounts SET our_card_id = ?1, updated_at = ?2 WHERE id = ?3 AND our_card_id IS ?4 RETURNING id', cardId, now, adAccountId, from),
    // Every value on the right is the row as it was, so the last four digits are taken before the number goes.
    // What stays is four digits or nothing: a stored `last4` only if it is exactly that, else the end of the
    // number with spaces and dashes taken out.
    sql(
      `UPDATE cards SET last4 = CASE
           WHEN last4 GLOB '[0-9][0-9][0-9][0-9]' THEN last4
           WHEN substr(replace(replace(card_number, ' ', ''), '-', ''), -4) GLOB '[0-9][0-9][0-9][0-9]' THEN substr(replace(replace(card_number, ' ', ''), '-', ''), -4)
           ELSE NULL END,
         card_number = NULL, expiry = NULL, cvv = NULL, postcode = NULL, status = 'Connected', updated_at = ?2
       WHERE id = ?1 AND ${LINKED}`,
      cardId,
      now,
      adAccountId,
    ),
    sql(
      `INSERT INTO audit_log (at, user_id, action, table_name, record_id, detail)
       SELECT ?2, ?4, 'card_connect', 'cards', ?1, ?5 WHERE ${LINKED}
         AND NOT EXISTS (SELECT 1 FROM audit_log WHERE at = ?2 AND action = 'card_connect' AND record_id = ?1 AND detail = ?5)`,
      cardId,
      now,
      adAccountId,
      currentUser(res).id,
      JSON.stringify({ adAccountId, from }),
    ),
  ])
  if (!linked.results.length) throw conflict('That ad account was changed by someone else just now. Nothing was changed.')
  res.json({ connected: true })
})

// POST /cards/:id/disconnect { adAccountId }: takes the card off that ad account, only if it is still on it.
// The card's details stay deleted.
cardsRouter.post('/cards/:id/disconnect', async (req, res) => {
  const cardId = req.params.id
  const adAccountId = ids(res, cardId, req.body)
  const now = nowIso()
  const [cleared] = await batch([
    sql('UPDATE ad_accounts SET our_card_id = NULL, updated_at = ?1 WHERE id = ?2 AND our_card_id = ?3 RETURNING id', now, adAccountId, cardId),
    // recorded only if this request took the card off (the account is empty with this request's timestamp)
    sql(
      `INSERT INTO audit_log (at, user_id, action, table_name, record_id, detail)
       SELECT ?1, ?4, 'card_disconnect', 'cards', ?3, ?5 WHERE EXISTS (SELECT 1 FROM ad_accounts WHERE id = ?2 AND our_card_id IS NULL AND updated_at = ?1)
         AND NOT EXISTS (SELECT 1 FROM audit_log WHERE at = ?1 AND action = 'card_disconnect' AND record_id = ?3 AND detail = ?5)`,
      now,
      adAccountId,
      cardId,
      currentUser(res).id,
      JSON.stringify({ adAccountId }),
    ),
  ])
  if (!cleared.results.length) throw conflict('That ad account was changed by someone else just now. Nothing was changed.')
  res.json({ connected: false })
})
