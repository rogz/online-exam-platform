// PayMongo Checkout (GCash, Maya, cards, QR Ph …). Turned on by setting PAYMONGO_SECRET_KEY on the server
// (sk_test_… for test payments, sk_live_… for real ones) and PAYMONGO_WEBHOOK_SECRET (whsk_…, from the webhook made
// in PayMongo for https://YOUR-SITE/api/paymongo/webhook, event checkout_session.payment.paid).
// The teacher pays on PayMongo's own page; card numbers and wallet logins never reach this site.
const crypto = require('crypto');
const { fail } = require('./util');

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
async function createCheckout({ credits, price, siteName, reference, methods, successUrl, cancelUrl, name, email }) {
  const label = credits + ' ' + (siteName || 'Exam Wizard') + ' credit' + (credits === 1 ? '' : 's');
  const r = await call('POST', '/v1/checkout_sessions', { data: { attributes: {
    line_items: [{ name: label, description: '1 credit = publish 1 exam', amount: Math.round(price * 100), currency: 'PHP', quantity: 1 }],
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

/** Checks the Paymongo-Signature header ("t=…,te=…,li=…") of a webhook call against its raw body. */
function verifySignature(header, rawBody) {
  const c = config();
  if (!c || !c.webhookSecret) return false;
  const parts = Object.fromEntries(String(header || '').split(',').map((kv) => { const i = kv.indexOf('='); return [kv.slice(0, i).trim(), kv.slice(i + 1).trim()]; }));
  if (!parts.t) return false;
  const want = crypto.createHmac('sha256', c.webhookSecret).update(parts.t + '.' + rawBody).digest('hex');
  const got = c.test ? parts.te : parts.li;
  if (!got || got.length !== want.length) return false;
  if (Math.abs(Date.now() / 1000 - Number(parts.t)) > 3600) return false; // an old call sent again
  return crypto.timingSafeEqual(Buffer.from(got), Buffer.from(want));
}

module.exports = { config, createCheckout, getCheckout, verifySignature };
