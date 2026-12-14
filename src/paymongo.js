// PayMongo Checkout (GCash, Maya, cards, QR Ph …). Turned on by setting PAYMONGO_SECRET_KEY on the server
// (sk_test_… for test payments, sk_live_… for real ones). The webhook (https://YOUR-SITE/api/paymongo/webhook, event
// checkout_session.payment.paid) is made from Admin → Site settings ("Connect payment notifications"), because PayMongo's
// dashboard has no page for it; its signing secret (whsk_…) is then kept in the settings table, one per mode (test/live).
// PAYMONGO_WEBHOOK_SECRET in .env, if set, is used instead.
// The teacher pays on PayMongo's own page; card numbers and wallet logins never reach this site.
const crypto = require('crypto');
const { fail } = require('./util');
const db = require('./db');

function config() {
  const key = process.env.PAYMONGO_SECRET_KEY || '';
  if (!key) return null;
  return { key, test: key.startsWith('sk_test_'), webhookSecret: process.env.PAYMONGO_WEBHOOK_SECRET || '', base: process.env.PAYMONGO_API_BASE || 'https://api.paymongo.com' };
}

async function call(method, path, body) {
  const c = config();
  if (!c) throw fail(400, 'PAYMONGO_OFF', 'PayMongo is not set up on this site.');
  let r;
  try {
    r = await fetch(c.base + path, {
      method,
      headers: { Authorization: 'Basic ' + Buffer.from(c.key + ':').toString('base64'), 'Content-Type': 'application/json', Accept: 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch (e) { throw fail(502, 'PAYMONGO_ERROR', 'PayMongo could not be reached. Try again in a minute.'); }
  const j = await r.json().catch(() => ({}));
  return { ok: r.ok, status: r.status, body: j };
}

const errText = (b) => ((b && b.errors) || []).map((e) => e.detail).filter(Boolean).join(' ');

/**
 * Starts a PayMongo checkout for one credit package. Returns { id, url }.
 * methods: PayMongo payment method types (e.g. gcash, paymaya, card, qrph, grab_pay); only ones active on the account work.
 */
async function createCheckout({ credits, days, price, siteName, reference, methods, successUrl, cancelUrl, name, email }) {
  const label = days ? (siteName || 'Exam Wizard') + ' ' + days + '-day pass' : credits + ' ' + (siteName || 'Exam Wizard') + ' credit' + (credits === 1 ? '' : 's');
  const r = await call('POST', '/v1/checkout_sessions', { data: { attributes: {
    line_items: [{ name: label, description: days ? 'Unlimited exam publishing for ' + days + ' day' + (days === 1 ? '' : 's') : '1 credit = 30 minutes of exam time', amount: Math.round(price * 100), currency: 'PHP', quantity: 1 }],
    payment_method_types: methods,
    description: label,
    reference_number: reference,
    success_url: successUrl,
    cancel_url: cancelUrl,
    send_email_receipt: true,
    show_description: true,
    show_line_items: true,
    billing: email ? { name: String(name || '').slice(0, 100), email } : undefined,
    metadata: { reference },
  } } });
  const d = r.body && r.body.data;
  if (!r.ok || !d || !d.id || !d.attributes || !d.attributes.checkout_url) {
    throw fail(502, 'PAYMONGO_ERROR', 'PayMongo did not start the payment' + (errText(r.body) ? ': ' + errText(r.body) : '.') + ' Nothing was charged.');
  }
  return { id: d.id, url: d.attributes.checkout_url };
}

/** The checkout as PayMongo has it: { paid, paymentId, amount (pesos), currency, method }. */
async function getCheckout(id) {
  const r = await call('GET', '/v1/checkout_sessions/' + encodeURIComponent(id));
  const a = r.body && r.body.data && r.body.data.attributes;
  if (!r.ok || !a) throw fail(502, 'PAYMONGO_ERROR', 'Could not check the payment with PayMongo. Try again in a minute.');
  const pay = (a.payments || []).find((p) => p && p.attributes && p.attributes.status === 'paid');
  const pi = a.payment_intent && a.payment_intent.attributes;
  return {
    paid: !!pay || !!(pi && pi.status === 'succeeded'),
    paymentId: pay ? pay.id : '',
    amount: pay ? Number(pay.attributes.amount) / 100 : pi ? Number(pi.amount) / 100 : NaN,
    currency: pay ? pay.attributes.currency : pi ? pi.currency : '',
    method: pay && pay.attributes.source ? pay.attributes.source.type || '' : '',
  };
}

const hookKey = (c) => 'paymongoWebhook_' + (c.test ? 'test' : 'live');
let hookCache = null; // { key, secret } (a webhook call must not wake the database each time)

/** The webhook signing secret for the current key's mode ('' when notifications are not connected yet). */
async function webhookSecret() {
  const c = config();
  if (!c) return '';
  if (c.webhookSecret) return c.webhookSecret;
  const key = hookKey(c);
  if (!hookCache || hookCache.key !== key) {
    const row = await db.one('SELECT value FROM settings WHERE key = $1', [key]);
    const v = row ? (typeof row.value === 'string' ? JSON.parse(row.value) : row.value) : null;
    hookCache = { key, secret: (v && v.secret) || '' };
  }
  return hookCache.secret;
}

/**
 * Makes (or turns back on) PayMongo's webhook for this site and keeps its signing secret. Returns { created }.
 * PayMongo allows one webhook per address, so an existing one is reused.
 */
async function setupWebhook(url) {
  const c = config();
  if (!c) throw fail(400, 'PAYMONGO_OFF', 'Add PAYMONGO_SECRET_KEY to the server first.');
  const events = ['checkout_session.payment.paid'];
  const list = await call('GET', '/v1/webhooks');
  if (!list.ok) throw fail(502, 'PAYMONGO_ERROR', 'PayMongo refused: ' + (errText(list.body) || 'status ' + list.status) + '. Check the secret key.');
  let hook = ((list.body && list.body.data) || []).find((w) => w && w.attributes && w.attributes.url === url);
  let created = false;
  if (hook) {
    const a = hook.attributes;
    if (!(a.events || []).includes(events[0])) {
      const r = await call('PUT', '/v1/webhooks/' + hook.id, { data: { attributes: { url, events: [...new Set([...(a.events || []), ...events])] } } });
      if (!r.ok) throw fail(502, 'PAYMONGO_ERROR', 'PayMongo did not update the webhook: ' + (errText(r.body) || 'status ' + r.status));
      hook = r.body.data;
    }
    if (hook.attributes.status === 'disabled') {
      const r = await call('POST', '/v1/webhooks/' + hook.id + '/enable');
      if (r.ok && r.body.data) hook = r.body.data;
    }
  } else {
    const r = await call('POST', '/v1/webhooks', { data: { attributes: { url, events } } });
    if (!r.ok || !r.body.data) throw fail(502, 'PAYMONGO_ERROR', 'PayMongo did not make the webhook: ' + (errText(r.body) || 'status ' + r.status));
    hook = r.body.data; created = true;
  }
  const secret = hook.attributes && hook.attributes.secret_key;
  if (!secret) throw fail(502, 'PAYMONGO_ERROR', 'PayMongo did not give the webhook\'s secret. Try again in a minute.');
  await db.query('INSERT INTO settings (key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value',
    [hookKey(c), JSON.stringify({ id: hook.id, url, secret })]);
  hookCache = null;
  return { created };
}

/** Checks the Paymongo-Signature header ("t=…,te=…,li=…") of a webhook call against its raw body. */
async function verifySignature(header, rawBody) {
  const c = config();
  const secret = c && await webhookSecret();
  if (!secret) return false;
  const parts = Object.fromEntries(String(header || '').split(',').map((kv) => { const i = kv.indexOf('='); return [kv.slice(0, i).trim(), kv.slice(i + 1).trim()]; }));
  if (!parts.t) return false;
  const want = crypto.createHmac('sha256', secret).update(parts.t + '.' + rawBody).digest('hex');
  const got = c.test ? parts.te : parts.li;
  if (!got || got.length !== want.length) return false;
  if (Math.abs(Date.now() / 1000 - Number(parts.t)) > 3600) return false; // an old call sent again
  return crypto.timingSafeEqual(Buffer.from(got), Buffer.from(want));
}

module.exports = { config, createCheckout, getCheckout, verifySignature, webhookSecret, setupWebhook };
