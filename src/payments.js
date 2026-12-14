// Finishing a PayMongo payment: from the teacher's return to the site, or from PayMongo's webhook (whichever comes first).
// PayMongo is always asked for the checkout itself, so a forged call can't add credits.
const db = require('./db');
const paymongo = require('./paymongo');
const { grantWith } = require('./routes/codes');

/** Returns { state: 'paid' | 'held' | 'open', credits, teacherId } (paid = credits added, now or before). */
async function finishPaymongo(checkoutId) {
  const row = await db.one('SELECT * FROM paymongo_checkouts WHERE id = $1', [checkoutId]);
  if (!row) return null;
  if (row.status !== 'open') return { state: row.status, credits: row.credits, days: row.days || 0, teacherId: row.teacher_id };
  const c = await paymongo.getCheckout(checkoutId);
  if (!c.paid) return { state: 'open', credits: row.credits, days: row.days || 0, teacherId: row.teacher_id };
  const days = row.days || 0;
  // paid what was asked when the checkout started (the package price may have changed since: the checkout's own amount counts)
  const matches = Math.abs(c.amount - Number(row.amount)) < 0.005 && String(c.currency).toUpperCase() === 'PHP';
  const state = matches ? 'paid' : 'held';
  const done = await db.tx(async (t) => {
    const upd = (await t.query(`UPDATE paymongo_checkouts SET status = $2, payment_id = $3, paid_at = now() WHERE id = $1 AND status = 'open' RETURNING id`,
      [checkoutId, state, c.paymentId || null])).rows[0];
    if (!upd) return false; // finished at the same moment by the other path
    const ref = c.paymentId || checkoutId;
    await t.query(`INSERT INTO credit_requests (teacher_id, kind, credits, days, reference, message, method, amount, currency, status, handled_at)
        VALUES ($1, $8, $2, $9, $3, $4, 'paymongo', $5, 'PHP', $6, $7)`,
    [row.teacher_id, row.credits, ref, matches ? 'Paid with PayMongo' + (c.method ? ' (' + c.method + ')' : '') : 'Paid with PayMongo, but the amount (' + c.amount + ' ' + c.currency + ') did not match ' + row.amount + ' PHP. Please check.',
      Number.isFinite(c.amount) ? c.amount : row.amount, matches ? 'approved' : 'pending', matches ? new Date() : null, days ? 'access' : 'credits', days]);
    if (matches) await grantWith(t, row.teacher_id, { credits: row.credits, days }, (days ? days + '-day pass' : 'PayMongo payment') + ' (' + ref + ')');
    return true;
  });
  const now = done ? state : (await db.one('SELECT status FROM paymongo_checkouts WHERE id = $1', [checkoutId])).status;
  return { state: now, credits: row.credits, days, teacherId: row.teacher_id };
}

module.exports = { finishPaymongo };
