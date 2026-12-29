// Site-wide settings the admin can change (stored in the settings table).
const db = require('./db');

const DEFAULTS = {
  siteName: process.env.SITE_NAME || 'Exam Wizard',
  timeZone: process.env.TIME_ZONE || 'Asia/Manila',
  teacherSignup: true,                 // anyone may register as a teacher (then needs a code or credits to publish)
  teacherApproval: false,              // with teacherSignup: a new teacher needs an access code, or the admin's approval
  signupCredits: 5,                    // free credits for each new teacher account (0 = none)
  studentSignup: true,
  // Credit packages, one per line: "credits = price" (e.g. "10 = 100"). Lines like "10 credits — ₱100" also work.
  paymentsEnabled: false,              // show "Buy credits" to teachers; when off they see "Request an access code"
  creditPackages: '10 = 100\n30 = 250\n100 = 750',
  creditMinutes: 30,                   // publishing costs 1 credit per this many minutes of time limit (0 = 1 credit per exam)
  // Day passes, one per line: "days = price" (e.g. "1 = 49"): unlimited publishing for that many days. Empty = none sold.
  passPackages: '1 = 49\n7 = 199\n30 = 499',
  currency: 'PHP',
  // Payment methods teachers can choose. Each one shows its own details.
  bankEnabled: false,
  bankDetails: 'Bank: \nAccount name: \nAccount number: ',
  paypalEnabled: false,
  paypalLink: '',                      // e.g. https://paypal.me/yourname (used when PayPal checkout keys are not set)
  otherEnabled: true,
  bankQr: '',                          // picture ids of the QR codes teachers scan to pay (uploaded in Site settings)
  otherQr: '',
  paymentInstructions: 'To buy credits, send payment by GCash to 09XX XXX XXXX (ABNJ Works), then submit a request with the reference number. Credits are added once the payment is confirmed.',
  supportContact: '',
  updatesPaused: false,                // exam week: site updates wait until this is turned off (see deploy/remote-deploy.sh)
  sebStrict: false,                    // Strict exams: accept Safe Exam Browser only when its Config Key matches (see src/seb.js)
  paperReadModel: '',                  // Gemini model that reads paper photos (src/paper-reader.js); empty = its default, changed by itself when retired
  dbLimitMb: 512,                      // the database plan's size limit, for the storage monitor (Neon free plan: 512 MB)
  // PayMongo checkout (GCash, Maya, cards, QR Ph); also needs PAYMONGO_SECRET_KEY on the server (see src/paymongo.js)
  paymongoEnabled: false,
  paymongoMethods: 'gcash, paymaya, card, qrph',
  // Business details shown on the policy pages (/about, /pricing, /terms, /privacy, /refunds)
  businessName: 'ABNJ Works',
  businessAddress: '',
  businessEmail: '',
  businessPhone: '',
  refundDays: 7,                       // unused credits can be refunded within this many days of buying them
};

// Settings are kept in memory for a few minutes, so visitors who only look at pages (and search engine
// bots) don't wake the database. Saving settings clears the copy at once.
const CACHE_MS = 10 * 60 * 1000;
let cache = null, cacheAt = 0;

async function getSettings() {
  if (!cache || Date.now() - cacheAt > CACHE_MS) {
    const rows = await db.many('SELECT key, value FROM settings');
    const s = Object.assign({}, DEFAULTS);
    rows.forEach((r) => { if (r.key in DEFAULTS) s[r.key] = r.value; });
    cache = s; cacheAt = Date.now();
  }
  return Object.assign({}, cache);
}

/** Forget the in-memory copy (after a change, or when switching databases in tests). */
function clearSettingsCache() { cache = null; }

async function saveSettings(patch) {
  if (patch.timeZone !== undefined) {
    try { new Intl.DateTimeFormat('en-US', { timeZone: String(patch.timeZone) }); } catch (e) {
      const { fail } = require('./util');
      throw fail(400, 'BAD_INPUT', 'Unknown time zone "' + patch.timeZone + '". Use a name like Asia/Manila.');
    }
  }
  cache = null;
  for (const key of Object.keys(DEFAULTS)) {
    if (patch[key] === undefined) continue;
    let v = patch[key];
    if (typeof DEFAULTS[key] === 'boolean') v = v === true || v === 'true';
    else if (typeof DEFAULTS[key] === 'number') { v = Math.round(Number(v)); const max = key === 'dbLimitMb' ? 1000000 : 1000; if (!Number.isFinite(v) || v < 0 || v > max || (key === 'dbLimitMb' && v < 1)) { const { fail } = require('./util'); throw fail(400, 'BAD_INPUT', key === 'dbLimitMb' ? 'Enter the database size limit in MB, e.g. 512.' : 'Enter a number from 0 to 1000.'); } }
    else v = String(v).slice(0, 4000);
    if ((key === 'bankQr' || key === 'otherQr') && v && !/^[0-9a-f-]{36}$/i.test(v)) continue;
    if (key === 'currency') {
      v = v.trim().toUpperCase();
      if (!/^[A-Z]{3}$/.test(v)) { const { fail } = require('./util'); throw fail(400, 'BAD_INPUT', 'The currency must be a 3-letter code such as PHP or USD.'); }
    }
    if (key === 'paymongoMethods') {
      const ok = ['gcash', 'paymaya', 'card', 'qrph', 'grab_pay', 'shopee_pay', 'billease', 'dob', 'brankas_bdo', 'brankas_landbank', 'brankas_metrobank'];
      const list = v.toLowerCase().split(/[\s,]+/).filter(Boolean).map((x) => (x === 'maya' ? 'paymaya' : x));
      const bad = list.filter((x) => !ok.includes(x));
      if (bad.length || !list.length) { const { fail } = require('./util'); throw fail(400, 'BAD_INPUT', 'PayMongo methods: use names from this list, separated by commas: ' + ok.join(', ') + '.'); }
      v = [...new Set(list)].join(', ');
    }
    if (key === 'businessEmail' && v.trim() && !/^\S+@\S+\.\S+$/.test(v.trim())) { const { fail } = require('./util'); throw fail(400, 'BAD_INPUT', 'Enter a valid business email address.'); }
    if (key === 'paypalLink' && v.trim() && !/^https:\/\/\S+$/i.test(v.trim()) && !/^\S+@\S+\.\S+$/.test(v.trim())) {
      const { fail } = require('./util'); throw fail(400, 'BAD_INPUT', 'The PayPal link must start with https:// (e.g. https://paypal.me/yourname) or be an email address.');
    }
    await db.query('INSERT INTO settings (key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value', [key, JSON.stringify(v)]);
  }
  cache = null; // read back fresh, including anything saved at the same moment
  return getSettings();
}

/** "10 = 100" lines → [{ credits: 10, price: 100 }], sorted by credits. Lines that don't fit are ignored. */
function parsePackages(text) {
  const out = [];
  String(text || '').split(/\r?\n/).forEach((line) => {
    const m = line.match(/^\s*(\d+)\s*(?:credits?)?\s*(?:=|:|—|–|-|for)\s*\D{0,6}?([\d,]+(?:\.\d{1,2})?)\s*\S{0,6}\s*$/i);
    if (!m) return;
    const credits = Number(m[1]), price = Number(m[2].replace(/,/g, ''));
    if (credits >= 1 && credits <= 10000 && price > 0 && price <= 1000000 && !out.some((p) => p.credits === credits)) out.push({ credits, price });
  });
  return out.sort((a, b) => a.credits - b.credits);
}

/** "Nov 10, 2026, 8:00 AM" in the site's time zone. */
function fmtDate(d, tz) {
  if (!d) return '';
  return new Intl.DateTimeFormat('en-US', { timeZone: tz, dateStyle: 'medium', timeStyle: 'short' }).format(new Date(d)) + ' (' + tz + ')';
}

module.exports = { getSettings, saveSettings, clearSettingsCache, fmtDate, parsePackages, DEFAULTS };
