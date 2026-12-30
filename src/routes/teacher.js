// Teacher: account & credits, classes, question bank, pictures, exams, results.
const express = require('express');
const db = require('../db');
const auth = require('../auth');
const snapshots = require('../snapshots');
const core = require('../exam-core');
const { getSettings, parsePackages } = require('../settings');
const paypal = require('../paypal');
const paymongo = require('../paymongo');
const { finishPaymongo } = require('../payments');
const { fail, str, int, bool, isUuid, randomCode, toCsv, parseCsv } = require('../util');
const { redeemCode, grantWith } = require('./codes');

const router = express.Router();
router.use(auth.requireRole('teacher', 'admin'));
const team = require('./team');
router.use(team); // teaching teams and shared exams
router.use(require('./papers').teacher); // paper exams: papers, codes, class list, key-in stations

const mine = async (table, id, teacherId, what) => {
  if (!isUuid(id)) throw fail(404, 'NOT_FOUND', what + ' not found.');
  const row = await db.one(`SELECT * FROM ${table} WHERE id = $1 AND teacher_id = $2`, [id, teacherId]);
  if (!row) throw fail(404, 'NOT_FOUND', what + ' not found.');
  return row;
};

// ───────── Account, codes, credits ─────────

/** Payment text without empty "Label:" lines; empty when nothing is filled in (then only the QR code is shown). */
function shownText(text) {
  return String(text || '').split(/\r?\n/).filter((l) => !/^[^:]{1,40}:\s*$/.test(l)).join('\n').trim();
}

/** The payment methods the admin turned on, with what teachers need to see for each. */
function paymentMethods(s) {
  if (!s.paymentsEnabled) return [];
  const pp = paypal.config();
  const m = [];
  if (s.paymongoEnabled && paymongo.config()) m.push({ id: 'paymongo', label: 'GCash, Maya or card', test: paymongo.config().test });
  if (s.bankEnabled) m.push({ id: 'bank', label: 'Bank transfer', details: shownText(s.bankDetails), qr: s.bankQr || null });
  if (s.paypalEnabled && (pp || s.paypalLink)) {
    m.push({ id: 'paypal', label: 'PayPal', link: s.paypalLink || '', checkout: pp ? { clientId: pp.clientId, sandbox: pp.sandbox } : null });
  }
  if (s.otherEnabled) m.push({ id: 'other', label: 'GCash / other', details: shownText(s.paymentInstructions), qr: s.otherQr || null });
  return m;
}

router.get('/account', async (req, res) => {
  const s = await getSettings();
  res.json({
    ok: true,
    user: auth.publicUser(req.user),
    ledger: await db.many('SELECT * FROM credit_ledger WHERE teacher_id = $1 ORDER BY at DESC LIMIT 50', [req.user.id]),
    requests: await db.many(`SELECT id, kind, credits, days, reference, message, status, method, amount, currency, proof_image_id, created_at, handled_at
      FROM credit_requests WHERE teacher_id = $1 ORDER BY created_at DESC LIMIT 50`, [req.user.id]),
    paymentsEnabled: !!s.paymentsEnabled,
    packages: parsePackages(s.creditPackages),
    passes: parsePackages(s.passPackages).map((p) => ({ days: p.credits, price: p.price })),
    creditMinutes: Number(s.creditMinutes) || 0,
    currency: s.currency,
    methods: paymentMethods(s),
    supportContact: s.supportContact,
  });
});

router.post('/redeem', async (req, res) => {
  const message = await redeemCode(req.user.id, req.body && req.body.code);
  res.json({ ok: true, message, user: auth.publicUser(await auth.userById(req.user.id)) });
});

router.post('/requests', async (req, res) => {
  const b = req.body || {};
  const s = await getSettings();
  const kind = b.kind === 'access' ? 'access' : 'credits';
  const credits = kind === 'credits' ? int(b.credits, 0, 1, 10000) : 0;
  if (kind === 'credits' && !credits) throw fail(400, 'BAD_INPUT', 'Enter how many credits you need.');
  const days = kind === 'access' ? int(b.days, 0, 0, 3650) : 0;
  const paid = kind === 'credits' || b.pass === true; // paid for (credits or a day pass), not a free-access request
  let method = null, amount = null;
  if (paid) {
    const methods = paymentMethods(s).map((x) => x.id);
    method = methods.includes(b.method) ? b.method : null;
    if (methods.length && !method) throw fail(400, 'BAD_INPUT', 'Choose how you paid.');
    const pack = kind === 'credits' ? parsePackages(s.creditPackages).find((p) => p.credits === credits) : parsePackages(s.passPackages).find((p) => p.credits === days);
    if (kind === 'access' && !pack) throw fail(400, 'BAD_INPUT', 'Choose one of the day passes.');
    amount = pack ? pack.price : null;
  }
  const reference = str(b.reference, 120) || null;
  if (paid && s.paymentsEnabled && !reference && !isUuid(b.proofImageId)) throw fail(400, 'BAD_INPUT', 'Enter the payment reference number, or attach a picture of your receipt.');
  let proof = null;
  if (isUuid(b.proofImageId)) proof = (await mine('images', b.proofImageId, req.user.id, 'Receipt picture')).id;
  const pending = await db.one(`SELECT count(*)::int AS n FROM credit_requests WHERE teacher_id = $1 AND status = 'pending'`, [req.user.id]);
  if (pending.n >= 5) throw fail(429, 'TOO_MANY', 'You already have 5 requests waiting. Please wait for the administrator.');
  await db.query(`INSERT INTO credit_requests (teacher_id, kind, credits, days, reference, message, method, amount, currency, proof_image_id)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
  [req.user.id, kind, credits, days, reference, ((days ? (paid ? 'Day pass: ' : 'Requested ') + days + ' day' + (days === 1 ? '' : 's') + '. ' : '') + str(b.message, 1000)).trim() || null, method, amount, amount === null ? null : s.currency, proof]);
  res.json({ ok: true });
});

// The QR code a teacher scans to pay (only signed-in teachers can see it).
router.get('/payment-qr/:method', async (req, res) => {
  const s = await getSettings();
  const id = req.params.method === 'bank' ? (s.bankEnabled && s.bankQr) : req.params.method === 'other' ? (s.otherEnabled && s.otherQr) : null;
  const img = isUuid(id) ? await db.one('SELECT mime, data FROM images WHERE id = $1', [id]) : null;
  if (!img) throw fail(404, 'NOT_FOUND', 'No QR code.');
  res.set('Content-Type', img.mime).set('Cache-Control', 'private, max-age=86400').send(Buffer.from(img.data));
});

// PayPal checkout: the teacher pays in a PayPal window and the credits are added at once.
async function paypalPackage(credits, days) {
  const s = await getSettings();
  if (!s.paymentsEnabled || !s.paypalEnabled || !paypal.config()) throw fail(400, 'PAYPAL_OFF', 'PayPal checkout is not available on this site.');
  days = Number(days) || 0;
  const found = days ? parsePackages(s.passPackages).find((p) => p.credits === days) : parsePackages(s.creditPackages).find((p) => p.credits === Number(credits));
  if (!found) throw fail(400, 'BAD_INPUT', days ? 'Choose one of the day passes.' : 'Choose one of the credit packages.');
  return { s, pack: days ? { credits: 0, days, price: found.price } : { credits: found.credits, days: 0, price: found.price } };
}

router.post('/paypal/order', async (req, res) => {
  const { s, pack } = await paypalPackage(req.body && req.body.credits, req.body && req.body.days);
  const id = await paypal.createOrder({ teacherId: req.user.id, credits: pack.credits, days: pack.days, price: pack.price, currency: s.currency, siteName: s.siteName });
  res.json({ ok: true, id });
});

router.post('/paypal/capture', async (req, res) => {
  const orderId = str(req.body && req.body.orderId, 64);
  if (!/^[A-Z0-9-]{5,64}$/i.test(orderId)) throw fail(400, 'BAD_INPUT', 'Unknown PayPal order.');
  const done = await db.one('SELECT teacher_id, credits, days FROM credit_requests WHERE paypal_order_id = $1', [orderId]);
  if (done) {
    if (done.teacher_id !== req.user.id) throw fail(404, 'NOT_FOUND', 'Unknown PayPal order.');
    return res.json({ ok: true, credits: done.credits, days: done.days, already: true, user: auth.publicUser(await auth.userById(req.user.id)) });
  }
  const c = await paypal.captureOrder(orderId);
  const [teacherId, creditsText] = String(c.customId).split(':');
  if (teacherId !== req.user.id) throw fail(404, 'NOT_FOUND', 'This PayPal payment belongs to another account.');
  if (c.status !== 'COMPLETED') {
    throw fail(402, 'PAYMENT_PENDING', c.status === 'PENDING'
      ? 'PayPal is still checking this payment. Your credits will be added by the administrator once it clears (PayPal order ' + orderId + ').'
      : 'PayPal did not complete the payment (' + (c.status || 'unknown') + '). No credits were added.');
  }
  const s = await getSettings();
  const days = /^d\d+$/.test(creditsText) ? Number(creditsText.slice(1)) : 0;
  const credits = days ? 0 : Number(creditsText);
  const pack = days ? parsePackages(s.passPackages).find((p) => p.credits === days) : parsePackages(s.creditPackages).find((p) => p.credits === credits);
  // The price is checked against the package at the time of payment; a mismatch goes to the admin instead.
  const matches = pack && c.currency === s.currency && Math.abs(c.amount - pack.price) < 0.005;
  const added = await db.tx(async (t) => {
    const row = (await t.query(`INSERT INTO credit_requests (teacher_id, kind, credits, reference, message, method, amount, currency, paypal_order_id, status, handled_at, days)
      VALUES ($1, $11, $2, $3, $4, 'paypal', $5, $6, $7, $8, $9, $10) ON CONFLICT (paypal_order_id) DO NOTHING RETURNING id`,
    [req.user.id, credits, c.captureId || orderId, matches ? 'Paid with PayPal checkout' : 'Paid with PayPal, but the amount did not match the package. Please check.',
      c.amount || null, c.currency || null, orderId, matches ? 'approved' : 'pending', matches ? new Date() : null, days, days ? 'access' : 'credits'])).rows[0];
    if (row && matches) await grantWith(t, req.user.id, { credits, days }, (days ? days + '-day pass, PayPal' : 'PayPal payment') + ' (' + (c.captureId || orderId) + ')');
    return row ? (matches ? 1 : 0) : null;
  });
  if (added === 0) throw fail(409, 'CHECK_NEEDED', 'Payment received, but the amount did not match the package. The administrator will check it and add your credits.');
  res.json({ ok: true, credits, days, already: added === null, user: auth.publicUser(await auth.userById(req.user.id)) });
});

// PayMongo checkout: the teacher pays on PayMongo's page (GCash, Maya, card …), comes back, and the credits are added.
// The webhook (server.js) adds them too, in case the teacher closes the page before coming back.
router.post('/paymongo/checkout', async (req, res) => {
  const s = await getSettings();
  if (!s.paymentsEnabled || !s.paymongoEnabled || !paymongo.config()) throw fail(400, 'PAYMONGO_OFF', 'Online payment is not available on this site.');
  if (String(s.currency).toUpperCase() !== 'PHP') throw fail(400, 'PAYMONGO_OFF', 'Online payment works with prices in PHP only. The administrator needs to set the currency to PHP.');
  const b = req.body || {};
  const days = Number(b.days) || 0;
  const pass = days ? parsePackages(s.passPackages).find((p) => p.credits === days) : null;
  const pack = days ? (pass && { credits: 0, days, price: pass.price }) : parsePackages(s.creditPackages).find((p) => p.credits === Number(b.credits));
  if (!pack) throw fail(400, 'BAD_INPUT', days ? 'Choose one of the day passes.' : 'Choose one of the credit packages.');
  if (pack.price < 20) throw fail(400, 'BAD_INPUT', 'PayMongo payments must be at least 20 PHP.');
  const base = req.protocol + '://' + req.get('host');
  const reference = 'EW-' + randomCode(8);
  const c = await paymongo.createCheckout({
    credits: pack.credits, days: pack.days || 0, price: pack.price, siteName: s.siteName, reference,
    methods: String(s.paymongoMethods || 'gcash, paymaya, card').split(/[\s,]+/).filter(Boolean),
    successUrl: base + '/teacher?paid=1#account', cancelUrl: base + '/teacher#account',
    name: req.user.name, email: req.user.email,
  });
  await db.query('INSERT INTO paymongo_checkouts (id, teacher_id, credits, days, amount, currency) VALUES ($1, $2, $3, $4, $5, $6)',
    [c.id, req.user.id, pack.credits, pack.days || 0, pack.price, 'PHP']);
  res.json({ ok: true, url: c.url });
});

/** After returning from PayMongo: finish this teacher's open checkouts of the last two days. */
router.post('/paymongo/confirm', async (req, res) => {
  const open = await db.many(`SELECT id FROM paymongo_checkouts WHERE teacher_id = $1 AND status = 'open' AND created_at > now() - interval '2 days'
    ORDER BY created_at DESC LIMIT 5`, [req.user.id]);
  let added = 0, days = 0, held = 0, waiting = 0;
  for (const o of open) {
    const r = await finishPaymongo(o.id);
    if (!r) continue;
    if (r.state === 'paid') { added += r.credits; days += r.days; } else if (r.state === 'held') held++; else waiting++;
  }
  res.json({ ok: true, added, days, held, waiting, user: auth.publicUser(await auth.userById(req.user.id)) });
});

// ───────── Overview (the teacher's home page) ─────────

router.get('/overview', async (req, res) => {
  const id = req.user.id;
  const counts = await db.one(`SELECT
      (SELECT count(*) FROM classes WHERE teacher_id = $1 AND NOT archived)::int AS classes,
      (SELECT count(DISTINCT e.student_id) FROM enrollments e JOIN classes c ON c.id = e.class_id WHERE c.teacher_id = $1 AND NOT c.archived)::int AS students,
      (SELECT count(*) FROM questions WHERE teacher_id = $1)::int AS questions,
      (SELECT count(DISTINCT topic) FROM questions WHERE teacher_id = $1 AND topic <> '')::int AS topics,
      (SELECT avg(a.percent) FROM attempts a JOIN exams x ON x.id = a.exam_id
        WHERE x.teacher_id = $1 AND a.status = 'SUBMITTED' AND a.voided_at IS NULL AND a.submitted_at > now() - interval '30 days')::float AS avg30,
      (SELECT count(*) FROM attempts a JOIN exams x ON x.id = a.exam_id
        WHERE x.teacher_id = $1 AND a.status = 'SUBMITTED' AND a.submitted_at > now() - interval '7 days')::int AS week`, [id]);
  const exams = await db.many(
    `SELECT x.id, x.title, x.published, x.archived, x.start_at, x.end_at, c.name AS class_name,
            (SELECT count(*) FROM enrollments e WHERE e.class_id = x.class_id)::int AS enrolled,
            (SELECT count(*) FROM attempts a WHERE a.exam_id = x.id AND a.status = 'SUBMITTED')::int AS submitted_count,
            (SELECT count(*) FROM attempts a WHERE a.exam_id = x.id AND a.status = 'SUBMITTED' AND a.voided_at IS NULL
               AND (coalesce(a.pending_essays, 0) > 0 OR EXISTS (SELECT 1 FROM responses r WHERE r.attempt_id = a.id AND r.note <> '' AND NOT r.note_checked)))::int AS to_review
       FROM exams x JOIN classes c ON c.id = x.class_id WHERE x.teacher_id = $1 ORDER BY x.created_at DESC`, [id]);
  // hand-in times of the last 15 days; the page groups them by the teacher's own calendar day
  const handedIn = (await db.many(
    `SELECT a.submitted_at FROM attempts a JOIN exams x ON x.id = a.exam_id
      WHERE x.teacher_id = $1 AND a.status = 'SUBMITTED' AND a.submitted_at > now() - interval '15 days' ORDER BY a.submitted_at DESC LIMIT 5000`, [id])).map((r) => r.submitted_at);
  const latest = await db.many(
    `SELECT a.id, a.exam_id, a.percent, a.pending_essays, a.submitted_at, a.late, a.voided_at, u.name AS student_name, x.title AS exam_title
       FROM attempts a JOIN exams x ON x.id = a.exam_id JOIN users u ON u.id = a.student_id
      WHERE x.teacher_id = $1 AND a.status = 'SUBMITTED' ORDER BY a.submitted_at DESC LIMIT 6`, [id]);
  res.json({ ok: true, counts, exams, handedIn, latest, pendingShares: await team.pendingCount(id) });
});

// ───────── Classes ─────────

async function newJoinCode() {
  for (let i = 0; i < 20; i++) {
    const code = randomCode(6);
    if (!(await db.one('SELECT 1 FROM classes WHERE join_code = $1', [code]))) return code;
  }
  throw fail(500, 'SERVER_ERROR', 'Could not create a class code. Try again.');
}

router.get('/classes', async (req, res) => {
  res.json({ ok: true, pendingShares: await team.pendingCount(req.user.id), classes: await db.many(
    `SELECT c.*, (SELECT count(*) FROM enrollments e WHERE e.class_id = c.id)::int AS student_count,
            (SELECT count(*) FROM exams x WHERE x.class_id = c.id)::int AS exam_count,
            (SELECT count(*) FROM attempt_snapshots s JOIN attempts a ON a.id = s.attempt_id JOIN exams x ON x.id = a.exam_id WHERE x.class_id = c.id)::int AS snapshot_count
       FROM classes c WHERE c.teacher_id = $1 ORDER BY c.archived, c.created_at DESC`, [req.user.id]) });
});

router.post('/classes', async (req, res) => {
  const name = str(req.body && req.body.name, 120);
  if (!name) throw fail(400, 'BAD_INPUT', 'Enter a class name, e.g. EEE 150.');
  const row = await db.one('INSERT INTO classes (teacher_id, name, section, join_code) VALUES ($1,$2,$3,$4) RETURNING *',
    [req.user.id, name, str(req.body.section, 120) || null, await newJoinCode()]);
  res.json({ ok: true, class: row });
});

router.post('/classes/:id', async (req, res) => {
  const c = await mine('classes', req.params.id, req.user.id, 'Class');
  const b = req.body || {};
  if (b.delete) {
    const n = await db.one('SELECT count(*)::int AS n FROM exams WHERE class_id = $1', [c.id]);
    if (n.n) throw fail(409, 'IN_USE', 'This class has exams. Archive it instead, or delete its exams first.');
    await db.query('DELETE FROM classes WHERE id = $1', [c.id]);
    return res.json({ ok: true, deleted: true });
  }
  if (b.archived === true && !c.archived) {
    await snapshots.purgeExams((await db.many('SELECT id FROM exams WHERE class_id = $1', [c.id])).map((x) => x.id));
  }
  await db.query('UPDATE classes SET name = $1, section = $2, archived = $3, join_code = $4 WHERE id = $5',
    [str(b.name, 120) || c.name, b.section === undefined ? c.section : str(b.section, 120) || null,
      b.archived === undefined ? c.archived : !!b.archived, b.newCode ? await newJoinCode() : c.join_code, c.id]);
  res.json({ ok: true, class: await db.one('SELECT * FROM classes WHERE id = $1', [c.id]) });
});

// ───────── Grade sheet (class record) ─────────
const gradesLib = require('../grades');

/** Everything the grade sheet needs: setup, students, linked exams, scores (typed + from exams) and the results. */
async function gradeSheet(c) {
  const cfg = c.grade_config ? gradesLib.normalizeConfig(c.grade_config) : gradesLib.defaultConfig();
  const students = await db.many(
    `SELECT u.id, u.name, u.student_no, u.email FROM enrollments e JOIN users u ON u.id = e.student_id WHERE e.class_id = $1 ORDER BY u.name`, [c.id]);
  const exams = await db.many(`SELECT id, title FROM exams WHERE class_id = $1 AND NOT archived ORDER BY created_at`, [c.id]);
  const scores = {}, fromExam = {}, examScores = {};
  students.forEach((s) => { scores[s.id] = {}; fromExam[s.id] = {}; examScores[s.id] = {}; });
  (await db.many('SELECT student_id, item_id, score FROM grade_entries WHERE class_id = $1', [c.id])).forEach((e) => {
    if (scores[e.student_id] && e.score !== null) scores[e.student_id][e.item_id] = Number(e.score);
  });
  // linked exams: the student's best submitted attempt, scaled to the item's number of items; a voided attempt counts 0.
  // A score the teacher typed in a linked column (e.g. a special exam for a student who missed it) wins over the exam's.
  const linked = cfg.categories.flatMap((cat) => cat.items.filter((it) => it.examId));
  if (linked.length) {
    const atts = await db.many(`SELECT exam_id, student_id, status, score, max_score FROM attempts WHERE exam_id = ANY($1::uuid[]) AND status IN ('SUBMITTED', 'VOIDED')`,
      [[...new Set(linked.map((it) => it.examId))]]);
    linked.forEach((it) => {
      students.forEach((s) => {
        const mine2 = atts.filter((a) => a.exam_id === it.examId && a.student_id === s.id);
        if (!mine2.length) return;
        const best = Math.max(...mine2.map((a) => (a.status === 'VOIDED' || !(Number(a.max_score) > 0) ? 0 : Number(a.score || 0) / Number(a.max_score))));
        examScores[s.id][it.id] = Math.round(best * it.max * 100) / 100;
        if (typeof scores[s.id][it.id] === 'number') return; // typed by the teacher
        scores[s.id][it.id] = examScores[s.id][it.id];
        fromExam[s.id][it.id] = mine2.every((a) => a.status === 'VOIDED') ? 'voided' : 'exam';
      });
      students.forEach((s) => { if (typeof scores[s.id][it.id] === 'number' && !fromExam[s.id][it.id]) fromExam[s.id][it.id] = 'typed'; });
    });
  }
  const result = gradesLib.compute(cfg, students, scores);
  return { config: cfg, students, exams, scores, fromExam, examScores, result };
}

router.get('/classes/:id/grades', async (req, res) => {
  const c = await mine('classes', req.params.id, req.user.id, 'Class');
  const sheet = await gradeSheet(c);
  const others = await db.many('SELECT id, name, section FROM classes WHERE teacher_id = $1 AND id <> $2 AND NOT archived ORDER BY name, section', [req.user.id, c.id]);
  res.json(Object.assign({ ok: true, class: { id: c.id, name: c.name, section: c.section, configured: !!c.grade_config }, otherClasses: others }, sheet));
});

router.post('/classes/:id/grades/config', async (req, res) => {
  const c = await mine('classes', req.params.id, req.user.id, 'Class');
  const cfg = gradesLib.normalizeConfig(req.body && req.body.config);
  const own = new Set((await db.many('SELECT id FROM exams WHERE class_id = $1', [c.id])).map((x) => x.id));
  cfg.categories.forEach((cat) => cat.items.forEach((it) => { if (it.examId && !own.has(it.examId)) it.examId = null; })); // only this class's exams
  await db.query('UPDATE classes SET grade_config = $1 WHERE id = $2', [JSON.stringify(cfg), c.id]);
  // copy to other sections: only the grade table (equivalent grades, INC, failing grade, CQI passing score; their columns
  // and scores stay), or everything (exam links are per class, so they are not copied)
  const to = Array.isArray(req.body.copyTo) ? req.body.copyTo.filter(isUuid).slice(0, 30) : [];
  const tableOnly = req.body.copyWhat !== 'all';
  let copied = 0;
  for (const id of to) {
    const o = await db.one('SELECT id, grade_config FROM classes WHERE id = $1 AND teacher_id = $2', [id, req.user.id]);
    if (!o) continue;
    let copy;
    if (tableOnly) {
      copy = o.grade_config ? gradesLib.normalizeConfig(o.grade_config) : gradesLib.defaultConfig();
      Object.assign(copy, { scale: JSON.parse(JSON.stringify(cfg.scale)), incMin: cfg.incMin, failGrade: cfg.failGrade, passingPct: cfg.passingPct });
    } else {
      copy = JSON.parse(JSON.stringify(cfg));
      copy.categories.forEach((cat) => cat.items.forEach((it) => { it.examId = null; }));
    }
    await db.query('UPDATE classes SET grade_config = $1 WHERE id = $2', [JSON.stringify(copy), o.id]);
    copied++;
  }
  res.json(Object.assign({ ok: true, copied }, await gradeSheet(await db.one('SELECT * FROM classes WHERE id = $1', [c.id]))));
});

router.post('/classes/:id/grades/scores', async (req, res) => {
  const c = await mine('classes', req.params.id, req.user.id, 'Class');
  const changes = Array.isArray(req.body && req.body.changes) ? req.body.changes.slice(0, 2000) : [];
  const enrolled = new Set((await db.many('SELECT student_id FROM enrollments WHERE class_id = $1', [c.id])).map((r) => r.student_id));
  await db.tx(async (t) => {
    for (const ch of changes) {
      if (!ch || !enrolled.has(ch.studentId) || typeof ch.itemId !== 'string' || !/^[\w-]{1,40}$/.test(ch.itemId)) continue;
      const v = ch.score === null || ch.score === '' || ch.score === undefined ? null : Number(ch.score);
      if (v !== null && !Number.isFinite(v)) continue;
      if (v === null) await t.query('DELETE FROM grade_entries WHERE class_id = $1 AND student_id = $2 AND item_id = $3', [c.id, ch.studentId, ch.itemId]);
      else await t.query(`INSERT INTO grade_entries (class_id, student_id, item_id, score) VALUES ($1,$2,$3,$4)
          ON CONFLICT (class_id, student_id, item_id) DO UPDATE SET score = EXCLUDED.score, updated_at = now()`, [c.id, ch.studentId, ch.itemId, v]);
    }
  });
  const sheet = await gradeSheet(c);
  res.json({ ok: true, result: sheet.result, scores: sheet.scores, fromExam: sheet.fromExam, examScores: sheet.examScores });
});

router.get('/classes/:id/grades.xlsx', async (req, res) => {
  const c = await mine('classes', req.params.id, req.user.id, 'Class');
  const sheet = await gradeSheet(c);
  const buf = require('../xlsx').gradeWorkbook(c, sheet);
  const name = (c.name + (c.section ? ' ' + c.section : '') + ' grades').replace(/[^\w\- ]+/g, '').trim().replace(/\s+/g, '-') || 'grades';
  res.set('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet').set('Content-Disposition', 'attachment; filename="' + name + '.xlsx"').send(buf);
});

router.get('/classes/:id/students', async (req, res) => {
  const c = await mine('classes', req.params.id, req.user.id, 'Class');
  res.json({ ok: true, students: (await db.many(
    `SELECT u.id, u.name, u.email, u.student_no, e.joined_at, (SELECT updated_at FROM avatars a WHERE a.user_id = u.id) AS avatar_updated
       FROM enrollments e JOIN users u ON u.id = e.student_id
      WHERE e.class_id = $1 ORDER BY u.name`, [c.id])).map((s) => Object.assign(s, { avatarUrl: auth.avatarUrl(s.id, s.avatar_updated) })) });
});

router.post('/classes/:id/students/:sid/remove', async (req, res) => {
  const c = await mine('classes', req.params.id, req.user.id, 'Class');
  if (!isUuid(req.params.sid)) throw fail(404, 'NOT_FOUND', 'Student not found.');
  await db.query('DELETE FROM enrollments WHERE class_id = $1 AND student_id = $2', [c.id, req.params.sid]);
  res.json({ ok: true });
});

// ───────── Pictures ─────────

router.post('/images', express.json({ limit: '4mb' }), async (req, res) => {
  const m = String((req.body && req.body.dataUrl) || '').match(/^data:(image\/(?:jpeg|png|gif|webp));base64,([A-Za-z0-9+/=]+)$/);
  if (!m) throw fail(400, 'BAD_INPUT', 'That file is not a JPEG, PNG, GIF or WebP picture.');
  const bytes = Buffer.from(m[2], 'base64');
  if (bytes.length > core.MAX_IMAGE_BYTES) throw fail(413, 'TOO_LARGE', 'The picture is larger than 2 MB.');
  const row = await db.one('INSERT INTO images (teacher_id, mime, bytes, data) VALUES ($1,$2,$3,$4) RETURNING id, bytes', [req.user.id, m[1], bytes.length, bytes]);
  res.json({ ok: true, image: row });
});

router.get('/images/:id', async (req, res) => {
  if (!isUuid(req.params.id)) throw fail(404, 'NOT_FOUND', 'Picture not found.');
  const img = await db.one(`SELECT mime, data FROM images WHERE id = $1 AND (teacher_id = $2 OR teacher_id IN (
      SELECT m2.teacher_id FROM team_members m1 JOIN team_members m2 ON m2.team_id = m1.team_id WHERE m1.teacher_id = $2))`, [req.params.id, req.user.id]);
  if (!img) throw fail(404, 'NOT_FOUND', 'Picture not found.');
  res.set('Content-Type', img.mime).set('Cache-Control', 'private, max-age=3600').send(Buffer.from(img.data));
});

// ───────── Question bank ─────────

function questionInput(b) {
  const type = core.normType(b.type) || str(b.type, 10).toUpperCase();
  const choices = type === 'MC'
    ? (Array.isArray(b.choices) ? b.choices : String(b.choices || '').split('|')).map((c) => str(c, 1000)).filter(Boolean).slice(0, 10)
    : [];
  const imageUrl = str(b.imageUrl, 2000) || null;
  if (imageUrl && !core.externalImageUrl(imageUrl)) throw fail(400, 'BAD_INPUT', 'The picture link must start with https://');
  // points per blank: a list, or "2 ; 2 ; 6" in the Points box / CSV column; the question's points are then their sum
  let blankPoints = null;
  const bpRaw = Array.isArray(b.blankPoints) ? b.blankPoints : /[;]/.test(String(b.points || '')) ? String(b.points).split(';') : null;
  if (type === 'FIB' && bpRaw) {
    const nums = bpRaw.map((x) => Number(String(x).trim().replace(',', '.')));
    if (nums.length > 1 && nums.some((x) => !(x > 0))) throw fail(400, 'BAD_INPUT', 'Points per blank must be numbers above 0, e.g. 2 ; 2 ; 6');
    if (nums.length > 1) blankPoints = nums.map((x) => Math.min(1000, Math.round(x * 100) / 100));
  }
  const pts = blankPoints ? Math.round(blankPoints.reduce((s, x) => s + x, 0) * 100) / 100 : Number(b.points);
  return {
    code: str(b.code, 60),
    type,
    text: str(b.text, 10000),
    choices,
    answer: type === 'TF' ? (core.parseTF(b.answer) === null ? str(b.answer, 10) : (core.parseTF(b.answer) ? 'TRUE' : 'FALSE')) : str(b.answer, 4000),
    points: pts > 0 ? Math.min(1000, pts) : 1,
    blankPoints,
    topic: str(b.topic, 120),
    imageId: isUuid(b.imageId) ? b.imageId : null,
    imageUrl: b.imageId ? null : imageUrl,
    folderId: isUuid(b.folderId) ? b.folderId : null,
  };
}

async function nextQuestionCode(teacherId) {
  const rows = await db.many(`SELECT code FROM questions WHERE teacher_id = $1 AND code ~ '^Q[0-9]+$'`, [teacherId]);
  const max = rows.reduce((m, r) => Math.max(m, Number(r.code.slice(1))), 0);
  return 'Q' + String(max + 1).padStart(3, '0');
}

async function saveQuestion(teacherId, q, id) {
  const problems = core.validateQuestion(q);
  if (problems.length) throw fail(400, 'BAD_INPUT', 'Please fix: ' + problems.join('; ') + '.');
  if (q.imageId && !(await db.one('SELECT 1 FROM images WHERE id = $1 AND teacher_id = $2', [q.imageId, teacherId]))) {
    throw fail(400, 'BAD_INPUT', 'That picture was not found. Upload it again.');
  }
  if (q.folderId && !(await db.one('SELECT 1 FROM question_folders WHERE id = $1 AND teacher_id = $2', [q.folderId, teacherId]))) {
    throw fail(400, 'BAD_INPUT', 'That folder was not found.');
  }
  if (!q.code) q.code = await nextQuestionCode(teacherId);
  const clash = await db.one('SELECT id FROM questions WHERE teacher_id = $1 AND code = $2', [teacherId, q.code]);
  if (clash && clash.id !== id) throw fail(409, 'DUPLICATE', 'You already have a question with ID "' + q.code + '".');
  const vals = [q.code, q.type, q.text, JSON.stringify(q.choices), q.answer, q.points, q.topic, q.imageId, q.imageUrl, q.folderId, q.blankPoints ? JSON.stringify(q.blankPoints) : null];
  if (id) {
    return db.one(`UPDATE questions SET code=$1, type=$2, text=$3, choices=$4, answer=$5, points=$6, topic=$7, image_id=$8, image_url=$9, folder_id=$10, blank_points=$11, updated_at=now()
                    WHERE id = $12 AND teacher_id = $13 RETURNING *`, [...vals, id, teacherId]);
  }
  return db.one(`INSERT INTO questions (code, type, text, choices, answer, points, topic, image_id, image_url, folder_id, blank_points, teacher_id)
                 VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING *`, [...vals, teacherId]);
}

const questionOut = (r) => Object.assign(core.questionFromRow(r), { problems: core.validateQuestion(core.questionFromRow(r)), updatedAt: r.updated_at, createdAt: r.created_at, folderId: r.folder_id || null });

// ───────── Question folders ─────────

router.get('/folders', async (req, res) => {
  res.json({ ok: true, folders: await db.many(
    `SELECT f.id, f.name, f.parent_id, (SELECT count(*) FROM questions q WHERE q.folder_id = f.id)::int AS question_count
       FROM question_folders f WHERE f.teacher_id = $1 ORDER BY lower(f.name)`, [req.user.id]) });
});

async function folderNameCheck(teacherId, parentId, name, exceptId) {
  if (!name) throw fail(400, 'BAD_INPUT', 'Enter a folder name.');
  const clash = await db.one(`SELECT 1 FROM question_folders WHERE teacher_id = $1 AND parent_id IS NOT DISTINCT FROM $2 AND lower(name) = lower($3) AND id IS DISTINCT FROM $4`,
    [teacherId, parentId, name, exceptId || null]);
  if (clash) throw fail(409, 'DUPLICATE', 'There is already a folder named "' + name + '" here.');
}

router.post('/folders', async (req, res) => {
  const name = str(req.body && req.body.name, 100);
  const parentId = isUuid(req.body && req.body.parentId) ? req.body.parentId : null;
  if (parentId) await mine('question_folders', parentId, req.user.id, 'Folder');
  await folderNameCheck(req.user.id, parentId, name);
  res.json({ ok: true, folder: await db.one('INSERT INTO question_folders (teacher_id, parent_id, name) VALUES ($1, $2, $3) RETURNING *', [req.user.id, parentId, name]) });
});

router.post('/folders/:id', async (req, res) => {
  const f = await mine('question_folders', req.params.id, req.user.id, 'Folder');
  const b = req.body || {};
  if (b.delete) {
    // Nothing is lost: questions and subfolders move up to the parent folder
    await db.tx(async (t) => {
      await t.query('UPDATE questions SET folder_id = $1 WHERE folder_id = $2', [f.parent_id, f.id]);
      await t.query('UPDATE question_folders SET parent_id = $1 WHERE parent_id = $2', [f.parent_id, f.id]);
      await t.query('DELETE FROM question_folders WHERE id = $1', [f.id]);
    });
    return res.json({ ok: true, deleted: true });
  }
  let parentId = f.parent_id;
  if (b.parentId !== undefined) {
    parentId = isUuid(b.parentId) ? b.parentId : null;
    if (parentId) {
      await mine('question_folders', parentId, req.user.id, 'Folder');
      // A folder cannot go inside itself or one of its own subfolders
      for (let cur = parentId; cur;) {
        if (cur === f.id) throw fail(400, 'BAD_INPUT', 'A folder cannot be moved into itself or one of its subfolders.');
        cur = (await db.one('SELECT parent_id FROM question_folders WHERE id = $1', [cur]) || {}).parent_id;
      }
    }
  }
  const name = b.name === undefined ? f.name : str(b.name, 100);
  await folderNameCheck(req.user.id, parentId, name, f.id);
  res.json({ ok: true, folder: await db.one('UPDATE question_folders SET name = $1, parent_id = $2 WHERE id = $3 RETURNING *', [name, parentId, f.id]) });
});

/** Moves several questions into a folder (or out of all folders with folderId null). */
router.post('/questions/move', async (req, res) => {
  const ids = (Array.isArray(req.body && req.body.ids) ? req.body.ids : []).filter(isUuid).slice(0, 5000);
  const folderId = isUuid(req.body && req.body.folderId) ? req.body.folderId : null;
  if (!ids.length) throw fail(400, 'BAD_INPUT', 'Select questions to move.');
  if (folderId) await mine('question_folders', folderId, req.user.id, 'Folder');
  const r = await db.query('UPDATE questions SET folder_id = $1, updated_at = now() WHERE teacher_id = $2 AND id = ANY($3::uuid[])', [folderId, req.user.id, ids]);
  res.json({ ok: true, moved: r.rowCount !== undefined ? r.rowCount : r.affectedRows });
});

/** Finds or creates folders from a path like "EEE 150/Midterm". Returns the last folder's id. */
async function folderFromPath(teacherId, path, cache) {
  const parts = String(path || '').split('/').map((p) => str(p, 100)).filter(Boolean);
  let parent = null;
  for (let i = 0; i < parts.length; i++) {
    const key = parts.slice(0, i + 1).join('/').toLowerCase();
    if (cache.has(key)) { parent = cache.get(key); continue; }
    const found = await db.one(`SELECT id FROM question_folders WHERE teacher_id = $1 AND parent_id IS NOT DISTINCT FROM $2 AND lower(name) = lower($3)`, [teacherId, parent, parts[i]]);
    parent = found ? found.id : (await db.one('INSERT INTO question_folders (teacher_id, parent_id, name) VALUES ($1, $2, $3) RETURNING id', [teacherId, parent, parts[i]])).id;
    cache.set(key, parent);
  }
  return parent;
}

async function folderPaths(teacherId) {
  const fs = await db.many('SELECT id, name, parent_id FROM question_folders WHERE teacher_id = $1', [teacherId]);
  const byId = new Map(fs.map((f) => [f.id, f]));
  const path = (id) => { const out = []; for (let f = byId.get(id), n = 0; f && n < 50; f = byId.get(f.parent_id), n++) out.unshift(f.name); return out.join('/'); };
  return path;
}

router.get('/questions', async (req, res) => {
  const rows = await db.many('SELECT * FROM questions WHERE teacher_id = $1 ORDER BY code', [req.user.id]);
  res.json({ ok: true, questions: rows.map(questionOut) });
});

router.post('/questions', async (req, res) => {
  res.json({ ok: true, question: questionOut(await saveQuestion(req.user.id, questionInput(req.body || {}))) });
});

/** Import from CSV with the same columns as the Google Sheet: QuestionID, Type, Question, Choices, Answer, Points, Topic, Image. */
router.post('/questions/import', express.json({ limit: '5mb' }), async (req, res) => {
  const rows = parseCsv(req.body && req.body.csv);
  if (rows.length < 2) throw fail(400, 'BAD_INPUT', 'The file has no questions. The first row must be the column names.');
  const head = rows[0].map((h) => String(h).trim().toLowerCase().replace(/[^a-z]/g, ''));
  const col = (...names) => head.findIndex((h) => names.includes(h));
  const ix = { code: col('questionid', 'id', 'code'), type: col('type'), text: col('question', 'text'), choices: col('choices', 'options'),
    answer: col('answer', 'correctanswer'), points: col('points', 'score'), topic: col('topic'), image: col('image', 'imageurl', 'picture'), folder: col('folder') };
  const targetFolder = isUuid(req.body && req.body.folderId) ? req.body.folderId : null;
  if (targetFolder) await mine('question_folders', targetFolder, req.user.id, 'Folder');
  const folderCache = new Map();
  if (ix.type < 0 || ix.text < 0) throw fail(400, 'BAD_INPUT', 'The first row must include at least "Type" and "Question" columns.');
  let created = 0, updated = 0;
  const errors = [];
  for (let i = 1; i < rows.length; i++) {
    const r = rows[i];
    const get = (k) => (ix[k] >= 0 ? r[ix[k]] : '');
    try {
      const q = questionInput({ code: get('code'), type: get('type'), text: get('text'), choices: get('choices'), answer: get('answer'),
        points: get('points'), topic: get('topic'), imageUrl: /^https?:\/\//i.test(String(get('image')).trim()) ? get('image') : '' });
      q.folderId = String(get('folder')).trim() ? await folderFromPath(req.user.id, get('folder'), folderCache) : targetFolder;
      const existing = q.code ? await db.one('SELECT id FROM questions WHERE teacher_id = $1 AND code = $2', [req.user.id, q.code]) : null;
      await saveQuestion(req.user.id, q, existing && existing.id);
      if (existing) updated++; else created++;
    } catch (e) {
      errors.push('Row ' + (i + 1) + ': ' + e.message);
    }
  }
  res.json({ ok: true, created, updated, errors });
});

router.post('/questions/:id', async (req, res) => {
  const q = await mine('questions', req.params.id, req.user.id, 'Question');
  if (req.body && req.body.delete) {
    const used = await db.many(`SELECT title FROM exams WHERE (teacher_id = $1 OR bank_owner = $1) AND question_ids @> $2::jsonb`, [req.user.id, JSON.stringify([q.id])]);
    if (used.length) throw fail(409, 'IN_USE', 'This question is used in: ' + used.map((e) => e.title).join(', ') + '. Remove it from those exams first.');
    await db.query('DELETE FROM questions WHERE id = $1', [q.id]);
    return res.json({ ok: true, deleted: true });
  }
  res.json({ ok: true, question: questionOut(await saveQuestion(req.user.id, questionInput(req.body || {}), q.id)) });
});

router.get('/questions/export.csv', async (req, res) => {
  const rows = await db.many('SELECT * FROM questions WHERE teacher_id = $1 ORDER BY code', [req.user.id]);
  const path = await folderPaths(req.user.id);
  const out = [['QuestionID', 'Type', 'Question', 'Choices', 'Answer', 'Points', 'Topic', 'Image', 'Folder']].concat(
    rows.map((r) => [r.code, r.type, r.text, (r.choices || []).join(' | '), r.answer, core.blankPointsOf(r.blank_points) ? core.blankPointsOf(r.blank_points).join(' ; ') : r.points, r.topic, r.image_url || (r.image_id ? '(uploaded picture)' : ''), r.folder_id ? path(r.folder_id) : '']));
  res.set('Content-Type', 'text/csv; charset=utf-8').set('Content-Disposition', 'attachment; filename="question-bank.csv"').send(toCsv(out));
});

// ───────── Exams ─────────

function examInput(b) {
  const date = (v) => { if (!v) return null; const d = new Date(v); if (isNaN(d)) throw fail(400, 'BAD_INPUT', 'A date is not valid.'); return d; };
  const displayMode = b.displayMode === 'ONE' ? 'ONE' : 'ALL';
  const questionSeconds = displayMode === 'ONE' ? int(b.questionSeconds, 0, 0, 36000) : 0;
  const topicCounts = (Array.isArray(b.topicCounts) ? b.topicCounts : [])
    .map((t) => ({ topic: str(t.topic, 120), count: int(t.count, 0, 0, 10000), group: t.group === true, type: ['MC', 'TF', 'FIB', 'ESSAY'].includes(t.type) ? t.type : null })).filter((t) => t.topic && t.count > 0);
  return {
    classId: b.classId,
    title: str(b.title, 200),
    instructions: str(b.instructions, 5000),
    questionIds: (Array.isArray(b.questionIds) ? b.questionIds : []).filter(isUuid).filter((v, i, a) => a.indexOf(v) === i),
    start: date(b.startAt),
    end: date(b.endAt),
    limitMin: Math.max(0, Math.min(10000, Number(b.timeLimitMinutes) || 0)),
    shuffleQ: bool(b.shuffleQuestions, true),
    shuffleC: bool(b.shuffleChoices, true),
    showScore: bool(b.showScore, true),
    displayMode,
    allowBack: displayMode === 'ONE' ? bool(b.allowBack, true) && !(questionSeconds > 0) : true,
    questionSeconds,
    pickCount: topicCounts.length || (b.options && Array.isArray(b.options.typePicks) && b.options.typePicks.some((t) => +t.count > 0)) ? 0 : int(b.pickCount, 0, 0, 10000),
    topicCounts,
    faceMode: ['START', 'ALWAYS'].includes(b.faceMode) ? b.faceMode : 'OFF',
    cameraPreview: bool(b.cameraPreview, true),
    allowedDevices: ['TABLET', 'ANY'].includes(b.allowedDevices) ? b.allowedDevices : 'COMPUTER',
    password: str(b.password, 60) || null,
    options: core.examOptions(b.options),
  };
}

/** Problems that stop an exam from being saved or published. */
async function examProblems(teacherId, e, forPublish, bankOwner) {
  const p = [];
  if (!e.title) p.push('enter a title');
  if (!isUuid(e.classId) || !(await db.one('SELECT 1 FROM classes WHERE id = $1 AND teacher_id = $2', [e.classId, teacherId]))) p.push('choose a class');
  if (e.start && e.end && e.end <= e.start) p.push('the closing time must be after the opening time');
  if (e.options.offlineMode && e.options.securityLevel === 'STRICT') p.push('a Strict exam can\'t be an offline exam (Safe Exam Browser needs internet): choose "Good or unstable internet"');
  if (e.options.handsCamera && e.faceMode !== 'ALWAYS') p.push('watching the hands needs "Monitor during the whole exam" under Camera');
  if (e.options.offlineMode && require('../offline').normPassword(e.password).length < 8) {
    p.push('an offline exam needs an exam password of at least 8 letters or numbers (click "Make a strong password")');
  }
  const qs = e.questionIds.length ? await db.many('SELECT * FROM questions WHERE teacher_id = $1 AND id = ANY($2::uuid[])', [bankOwner || teacherId, e.questionIds]) : [];
  if (qs.length !== e.questionIds.length) p.push('some selected questions no longer exist');
  if (forPublish) {
    if (!qs.length) p.push('select at least one question');
    qs.map(core.questionFromRow).forEach((q) => { const pr = core.validateQuestion(q); if (pr.length) p.push('question ' + q.code + ': ' + pr.join(', ')); });
  }
  if (e.pickCount > qs.length && qs.length) p.push('"questions per student" (' + e.pickCount + ') is more than the ' + qs.length + ' selected');
  e.topicCounts.forEach((tc) => {
    const n = qs.filter((q) => core.topicMatches(tc, q.topic) && (!tc.type || q.type === tc.type)).length;
    if (tc.count > n) p.push('topic "' + tc.topic + '"' + (tc.type ? ' (' + ({ MC: 'multiple choice', TF: 'true/false', FIB: 'fill in the blank', ESSAY: 'essay' })[tc.type] + ')' : '') + ': ' + tc.count + ' requested but only ' + n + ' selected');
  });
  const TYPE_NAME = { MC: 'multiple choice', TF: 'true/false', FIB: 'fill in the blank', ESSAY: 'essay' };
  (e.options.typePicks || []).forEach((tp) => {
    const n = qs.filter((q) => q.type === tp.type).length;
    if (tp.count > n) p.push(TYPE_NAME[tp.type] + ': ' + tp.count + ' requested but only ' + n + ' selected');
  });
  return p;
}

/** Credits this exam costs to publish (1 per 30 minutes of time limit by default; see core.examCost). */
async function costOf(e) {
  const s = await getSettings();
  return core.examCost(e.limitMin, e.options && e.options.paperMode, s.creditMinutes);
}

/**
 * Pays for publishing (or for a longer time limit): takes the credits this exam has not paid yet.
 * Admins and teachers with a day pass / full access pay nothing (the exam then counts as paid for).
 * Returns the number of credits taken. Not enough credits → 402 NO_CREDITS, nothing changes.
 */
async function payFor(t, userId, examId, title, cost, why) {
  const u = (await t.query('SELECT * FROM users WHERE id = $1 FOR UPDATE', [userId])).rows[0];
  const ex = (await t.query('SELECT credits_paid FROM exams WHERE id = $1 FOR UPDATE', [examId])).rows[0];
  const a = auth.teacherAccess(u);
  const need = cost - (ex.credits_paid || 0);
  if (need <= 0) return 0;
  if (a.isAdmin || a.timeOk) { await t.query('UPDATE exams SET credits_paid = $2 WHERE id = $1', [examId, cost]); return 0; }
  const pl = (n) => n + ' credit' + (n === 1 ? '' : 's');
  if (a.credits < need) {
    throw fail(402, 'NO_CREDITS', (why === 'longer' ? 'Making this exam longer needs ' + pl(need) + ' more' : 'Publishing this exam needs ' + pl(need)) +
      ' (1 credit per 30 minutes of time limit), but you have ' + pl(a.credits) + '. Buy credits or a day pass in My account, or shorten the time limit.');
  }
  await t.query('UPDATE users SET credits = credits - $2 WHERE id = $1', [userId, need]);
  await t.query('INSERT INTO credit_ledger (teacher_id, credits, reason) VALUES ($1, $2, $3)', [userId, -need,
    (why === 'longer' ? 'Longer time limit for "' : 'Published "') + title + '"']);
  await t.query('UPDATE exams SET credits_paid = $2 WHERE id = $1', [examId, cost]);
  return need;
}

const examCols = (e) => [e.classId, e.title, e.instructions, JSON.stringify(e.questionIds), e.start, e.end, e.limitMin, e.shuffleQ, e.shuffleC, e.showScore,
  e.displayMode, e.allowBack, e.questionSeconds, e.pickCount, JSON.stringify(e.topicCounts), e.faceMode, e.cameraPreview, e.allowedDevices, e.password, JSON.stringify(e.options)];

router.get('/exams', async (req, res) => {
  res.json({ ok: true, exams: await db.many(
    `SELECT x.id, x.title, x.class_id, c.name AS class_name, c.section AS class_section, x.start_at, x.end_at, x.time_limit_min,
            jsonb_array_length(x.question_ids) AS question_count, x.pick_count, x.topic_counts, x.published, x.face_mode, x.display_mode,
            x.allowed_devices, x.updated_at, x.archived, x.shared_from, x.options->>'paperMode' AS paper_mode,
            (SELECT u2.name FROM exams s2 JOIN users u2 ON u2.id = s2.teacher_id WHERE s2.id = x.shared_from) AS shared_by,
            (SELECT count(*) FROM exam_shares sh WHERE sh.source_exam_id = x.id AND sh.status = 'accepted')::int AS shared_count,
            (SELECT count(*) FROM attempts a WHERE a.exam_id = x.id)::int AS attempt_count,
            (SELECT count(*) FROM attempts a WHERE a.exam_id = x.id AND a.status = 'SUBMITTED')::int AS submitted_count,
            (SELECT count(*) FROM attempt_snapshots s JOIN attempts a ON a.id = s.attempt_id WHERE a.exam_id = x.id)::int AS snapshot_count
       FROM exams x JOIN classes c ON c.id = x.class_id WHERE x.teacher_id = $1 ORDER BY x.created_at DESC`, [req.user.id]),
  pendingShares: await team.pendingCount(req.user.id) });
  snapshots.maybeCleanup();
});

router.get('/exams/:id', async (req, res) => {
  const x = await mine('exams', req.params.id, req.user.id, 'Exam');
  const d = await db.one('SELECT count(*)::int AS n FROM offline_packages WHERE exam_id = $1 AND synced_at IS NULL', [x.id]);
  res.json({ ok: true, exam: Object.assign(x, { offline_downloads: d.n, shared: await team.updateInfo(x) }) });
});
router.post('/exams/:id/offline-answers', async (req, res) => {
  const x = await mine('exams', req.params.id, req.user.id, 'Exam');
  const f = (req.body && req.body.file) || {};
  if (f.kind !== 'exam-wizard-answers' || !isUuid(f.attemptId) || !f.answers || typeof f.answers !== 'object') {
    throw fail(400, 'BAD_FILE', 'That is not an answer file from Exam Wizard.');
  }
  const r = await require('./attempt').receiveOffline({ packageId: f.attemptId, answers: f.answers, finishedAt: f.finishedMs || Date.parse(f.finishedAt),
    startedAt: f.startedMs || null, receipt: f.receipt || '', events: [], voided: null }, { examId: x.id, source: 'an answer file uploaded by the teacher' });
  res.json({ ok: true, result: r });
});
// Collector links for helpers who scan the answer QR codes (no account needed; only this exam; until the time chosen)
router.get('/exams/:id/collectors', async (req, res) => {
  const x = await mine('exams', req.params.id, req.user.id, 'Exam');
  res.json({ ok: true, links: await db.many('SELECT id, label, created_at, expires_at, revoked, scans FROM collector_links WHERE exam_id = $1 ORDER BY created_at DESC', [x.id]) });
});
router.post('/exams/:id/collectors', async (req, res) => {
  const x = await mine('exams', req.params.id, req.user.id, 'Exam');
  const b = req.body || {};
  if (b.revoke) {
    await db.query('UPDATE collector_links SET revoked = true WHERE id = $1 AND exam_id = $2', [String(b.revoke), x.id]);
    return res.json({ ok: true });
  }
  const hours = int(b.hours, 8, 1, 72);
  const token = require('crypto').randomBytes(18).toString('base64url');
  await db.query(`INSERT INTO collector_links (exam_id, token_hash, label, created_by, expires_at) VALUES ($1, $2, $3, $4, now() + make_interval(hours => $5::int))`,
    [x.id, require('./collect').hashToken(token), str(b.label, 60) || null, req.user.id, hours]);
  res.json({ ok: true, link: '/collect?t=' + token, hours });
});
router.get('/new-offline-password', async (req, res) => res.json({ ok: true, password: require('../offline').newPassword() }));

router.post('/exams', async (req, res) => {
  const e = examInput(req.body || {});
  const p = await examProblems(req.user.id, e, false);
  if (p.length) throw fail(400, 'BAD_INPUT', 'Please fix: ' + p.join('; ') + '.');
  const row = await db.one(`INSERT INTO exams (class_id, title, instructions, question_ids, start_at, end_at, time_limit_min, shuffle_q, shuffle_c, show_score,
      display_mode, allow_back, question_seconds, pick_count, topic_counts, face_mode, camera_preview, allowed_devices, password, options, teacher_id)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21) RETURNING *`, [...examCols(e), req.user.id]);
  res.json({ ok: true, exam: row });
});

// Archive every exam that has closed (end time passed), in one click.
router.post('/exams-archive-closed', async (req, res) => {
  const r = await db.many('UPDATE exams SET archived = true WHERE teacher_id = $1 AND NOT archived AND end_at IS NOT NULL AND end_at < now() RETURNING id', [req.user.id]);
  const deletedSnapshots = await snapshots.purgeExams(r.map((x) => x.id));
  res.json({ ok: true, archived: r.length, deletedSnapshots });
});

router.post('/exams/:id', async (req, res) => {
  const x = await mine('exams', req.params.id, req.user.id, 'Exam');
  const b = req.body || {};
  if (typeof b.archive === 'boolean' && Object.keys(b).length === 1) {
    await db.query('UPDATE exams SET archived = $1 WHERE id = $2', [b.archive, x.id]);
    const deletedSnapshots = b.archive ? await snapshots.purgeExams([x.id]) : 0;
    return res.json({ ok: true, archived: b.archive, deletedSnapshots });
  }
  if (typeof b.showScore === 'boolean' && Object.keys(b).length === 1) {
    // "Release scores" on the Results page: students see their score (and rank, if on) on their page
    await db.query('UPDATE exams SET show_score = $1, updated_at = now() WHERE id = $2', [b.showScore, x.id]);
    return res.json({ ok: true, showScore: b.showScore });
  }
  if (b.delete) {
    const n = await db.one('SELECT count(*)::int AS n FROM attempts WHERE exam_id = $1', [x.id]);
    if (n.n && !b.confirmDeleteResults) throw fail(409, 'HAS_RESULTS', 'This exam has ' + n.n + ' attempt(s). Deleting it also deletes those results.');
    await db.query('DELETE FROM exams WHERE id = $1', [x.id]);
    return res.json({ ok: true, deleted: true });
  }
  if (b.duplicate) {
    const copy = await db.one(`INSERT INTO exams (teacher_id, class_id, title, instructions, question_ids, start_at, end_at, time_limit_min, shuffle_q, shuffle_c, show_score,
        display_mode, allow_back, question_seconds, pick_count, topic_counts, face_mode, camera_preview, allowed_devices, password, options, shared_from, bank_owner, shared_version)
      SELECT teacher_id, class_id, title || ' (copy)', instructions, question_ids, start_at, end_at, time_limit_min, shuffle_q, shuffle_c, show_score,
        display_mode, allow_back, question_seconds, pick_count, topic_counts, face_mode, camera_preview, allowed_devices, password, options, shared_from, bank_owner, shared_version
      FROM exams WHERE id = $1 RETURNING *`, [x.id]);
    return res.json({ ok: true, exam: copy });
  }
  if (b.publish !== undefined) {
    if (!b.publish) {
      await db.query('UPDATE exams SET published = false, updated_at = now() WHERE id = $1', [x.id]);
      return res.json({ ok: true, exam: await db.one('SELECT * FROM exams WHERE id = $1', [x.id]) });
    }
    const e = examInput({
      classId: x.class_id, title: x.title, instructions: x.instructions, questionIds: x.question_ids, startAt: x.start_at, endAt: x.end_at,
      timeLimitMinutes: x.time_limit_min, displayMode: x.display_mode, allowBack: x.allow_back, questionSeconds: x.question_seconds,
      pickCount: x.pick_count, topicCounts: x.topic_counts, options: x.options, password: x.password,
      faceMode: x.face_mode, cameraPreview: x.camera_preview, allowedDevices: x.allowed_devices,
    });
    const p = await examProblems(req.user.id, e, true, x.bank_owner);
    if (p.length) throw fail(400, 'BAD_INPUT', 'Before publishing, please fix: ' + p.join('; ') + '.');
    const cost = await costOf(e);
    const charged = await db.tx(async (t) => {
      const charge = await payFor(t, req.user.id, x.id, x.title, cost, 'publish');
      await t.query('UPDATE exams SET published = true, published_at = COALESCE(published_at, now()), credit_spent = true, updated_at = now() WHERE id = $1', [x.id]);
      return charge;
    });
    return res.json({ ok: true, charged, exam: await db.one('SELECT * FROM exams WHERE id = $1', [x.id]), user: auth.publicUser(await auth.userById(req.user.id)) });
  }
  if (x.shared_from) {
    // a shared exam: its questions and settings come from the author's exam ("Use the update" takes new ones);
    // this teacher sets the class, the opening/closing time, the password and the score release
    Object.assign(b, { title: x.title, instructions: x.instructions, questionIds: x.question_ids, timeLimitMinutes: x.time_limit_min,
      shuffleQuestions: x.shuffle_q, shuffleChoices: x.shuffle_c, displayMode: x.display_mode, allowBack: x.allow_back, questionSeconds: x.question_seconds,
      pickCount: x.pick_count, topicCounts: x.topic_counts, faceMode: x.face_mode, cameraPreview: x.camera_preview, allowedDevices: x.allowed_devices, options: x.options });
  }
  const e = examInput(b);
  const p = await examProblems(req.user.id, e, x.published, x.bank_owner);
  if (p.length) throw fail(400, 'BAD_INPUT', 'Please fix: ' + p.join('; ') + '.');
  // a published exam made longer: pay the difference first (nothing when it is already paid for)
  let charged = 0;
  if (x.published) {
    const cost = await costOf(e);
    if (cost > (x.credits_paid || 0)) charged = await db.tx((t) => payFor(t, req.user.id, x.id, e.title || x.title, cost, 'longer'));
  }
  const row = await db.one(`UPDATE exams SET class_id=$1, title=$2, instructions=$3, question_ids=$4, start_at=$5, end_at=$6, time_limit_min=$7, shuffle_q=$8,
      shuffle_c=$9, show_score=$10, display_mode=$11, allow_back=$12, question_seconds=$13, pick_count=$14, topic_counts=$15, face_mode=$16,
      camera_preview=$17, allowed_devices=$18, password=$19, options=$20, updated_at=now() WHERE id = $21 RETURNING *`, [...examCols(e), x.id]);
  res.json({ ok: true, exam: row, charged, user: charged ? auth.publicUser(await auth.userById(req.user.id)) : undefined });
});

// ───────── Results ─────────

router.get('/exams/:id/results', async (req, res) => {
  const x = await mine('exams', req.params.id, req.user.id, 'Exam');
  const attempts = await db.many(
    `SELECT a.*, u.name AS student_name, u.email AS student_email, u.student_no,
            (SELECT count(*) FROM violations v WHERE v.attempt_id = a.id)::int AS event_count,
            (SELECT count(*) FROM violations v WHERE v.attempt_id = a.id AND v.event IN ('INPUT_NO_HANDS', 'INPUT_HANDS_STILL'))::int AS hand_checks,
            (SELECT detail FROM violations v WHERE v.attempt_id = a.id AND v.event = 'SEB' LIMIT 1) AS seb_note,
            (SELECT count(*) FROM responses r WHERE r.attempt_id = a.id AND r.note <> '' AND NOT r.note_checked)::int AS to_check,
            (SELECT count(*) FROM attempt_snapshots s WHERE s.attempt_id = a.id AND s.kind <> 'audio')::int AS pictures,
            (SELECT count(*) FROM violations v WHERE v.attempt_id = a.id AND v.event IN ('TAB_SWITCH', 'LEFT_WINDOW', 'FULLSCREEN_EXIT') AND v.detail LIKE 'Recorded%')::int AS left_count,
            (SELECT count(*) FROM attempt_snapshots s WHERE s.attempt_id = a.id AND s.kind = 'audio')::int AS clips,
            (SELECT updated_at FROM avatars av WHERE av.user_id = u.id) AS avatar_updated,
            (SELECT code FROM papers p WHERE p.id = a.paper_id) AS paper_code,
            (SELECT count(*) FROM violations v WHERE v.attempt_id = a.id AND v.event = 'NO_PHOTO')::int AS no_photo
       FROM attempts a JOIN users u ON u.id = a.student_id WHERE a.exam_id = $1 ORDER BY u.name, a.started_at`, [x.id]);
  attempts.forEach((a) => { a.avatarUrl = auth.avatarUrl(a.student_id, a.avatar_updated); });
  const xo = core.examOptions(x.options);
  if (xo.parts.length) {
    const ps = await partScores(x, xo);
    attempts.forEach((a) => { a.part_scores = ps.get(a.id) || null; });
  }
  const overdueMs = xo.submitGraceSeconds * 1000 + (xo.keepGoingOffline ? xo.offlineSubmitMinutes * 60000 : 0) + 120000;
  attempts.forEach((a) => {
    // time ran out (and the late-sending window too) without a submit: the student closed the page or lost the device
    if (a.status === 'IN_PROGRESS' && a.deadline && Date.now() > new Date(a.deadline).getTime() + overdueMs) a.status = 'EXPIRED';
  });
  const notStarted = await db.many(
    `SELECT u.id, u.name, u.email, u.student_no, (SELECT updated_at FROM avatars av WHERE av.user_id = u.id) AS avatar_updated
       FROM enrollments e JOIN users u ON u.id = e.student_id
      WHERE e.class_id = $1 AND NOT EXISTS (SELECT 1 FROM attempts a WHERE a.exam_id = $2 AND a.student_id = u.id) ORDER BY lower(u.name)`, [x.class_id, x.id]);
  notStarted.forEach((s) => { s.avatarUrl = auth.avatarUrl(s.id, s.avatar_updated); });
  let offlineInfo = null;
  if (core.examOptions(x.options).offlineMode) {
    const fp = require('../offline').fingerprint(x.password);
    const pk = await db.many(`SELECT p.student_id, p.downloaded_at, p.synced_at, p.downloads, p.pw_fp, u.name, u.email, u.student_no
        FROM offline_packages p JOIN users u ON u.id = p.student_id WHERE p.exam_id = $1 ORDER BY lower(u.name)`, [x.id]);
    const enrolled = await db.many(`SELECT u.id, u.name, u.email, u.student_no FROM enrollments e JOIN users u ON u.id = e.student_id WHERE e.class_id = $1 ORDER BY lower(u.name)`, [x.class_id]);
    const got = new Set(pk.map((p) => p.student_id));
    offlineInfo = {
      enrolled: enrolled.length, downloaded: pk.length, sent: pk.filter((p) => p.synced_at).length,
      outdated: pk.filter((p) => !p.synced_at && p.pw_fp !== fp).map((p) => ({ name: p.name, email: p.email })),
      waiting: pk.filter((p) => !p.synced_at).map((p) => ({ name: p.name, email: p.email, studentNo: p.student_no, downloadedAt: p.downloaded_at })),
      notDownloaded: enrolled.filter((u) => !got.has(u.id)).map((u) => ({ name: u.name, email: u.email, studentNo: u.student_no })),
      students: enrolled.map((u) => { const p = pk.find((k) => k.student_id === u.id); return { name: u.name, studentNo: u.student_no, downloaded: !!p, sent: !!(p && p.synced_at) }; }),
    };
  }
  const essays = (await db.one(`SELECT count(*)::int AS n FROM responses r JOIN attempts a ON a.id = r.attempt_id WHERE a.exam_id = $1 AND r.type = 'ESSAY' AND a.status = 'SUBMITTED'`, [x.id])).n;
  res.json({ ok: true, exam: { id: x.id, title: x.title, published: x.published, showScore: x.show_score, essays, paperMode: xo.paperMode }, attempts, notStarted, offline: offlineInfo });
});

// ───────── Preview: the teacher tries the exam as a student would. Nothing is saved. ─────────

async function previewPool(req) {
  const x = await team.canView(req.params.id, req.user.id); // own exam, or one shared with this teacher
  if (!x) throw fail(404, 'NOT_FOUND', 'Exam not found.');
  const exam = core.examConfig(x);
  const rows = exam.questionIds.length ? await db.many('SELECT * FROM questions WHERE teacher_id = $1 AND id = ANY($2::uuid[])', [exam.bankOwner, exam.questionIds]) : [];
  const byId = new Map(rows.map((r) => [r.id, core.questionFromRow(r)]));
  return { x, exam, pool: core.applyPoints(exam, exam.questionIds.map((id) => byId.get(id)).filter(Boolean)) };
}

router.get('/exams/:id/preview', async (req, res) => {
  const { x, exam, pool } = await previewPool(req);
  const asStudent = req.query.mode === 'student';
  const seed = 'preview:' + str(req.query.seed, 40);
  const qs = asStudent ? core.attemptQuestions(exam, pool, seed) : core.byParts(exam, pool, null);
  const cls = await db.one('SELECT name, section FROM classes WHERE id = $1', [x.class_id]);
  res.json({
    ok: true,
    exam: {
      id: x.id, title: exam.title, instructions: exam.instructions, published: x.published,
      className: cls ? cls.name + (cls.section ? ' — ' + cls.section : '') : '',
      timeLimitMinutes: exam.limitMin, displayMode: exam.displayMode, allowBack: exam.allowBack, faceMode: exam.faceMode,
      hasPassword: !!exam.password, poolSize: pool.length, summary: core.setSummary(exam, pool), parts: exam.options.parts,
    },
    questions: qs.map((q) => {
      const p = core.publicQuestion(q, asStudent ? exam : Object.assign({}, exam, { shuffleChoices: false }), seed);
      if (q.imageId) p.image = { src: '/api/teacher/images/' + q.imageId };
      return Object.assign(p, { code: q.code, topic: q.topic, problems: core.validateQuestion(q) });
    }),
  });
});

router.post('/exams/:id/preview/check', async (req, res) => {
  const { pool } = await previewPool(req);
  const answers = (req.body && typeof req.body.answers === 'object' && req.body.answers) || {};
  const ids = Array.isArray(req.body && req.body.questionIds) ? req.body.questionIds.map(String) : pool.map((q) => q.id);
  const results = {};
  let score = 0, max = 0, pending = 0;
  pool.filter((q) => ids.includes(q.id)).forEach((q) => {
    const g = core.gradeQuestion(q, answers[q.id]);
    results[q.id] = { correct: g.correct, pending: g.pending, points: g.points, max: q.points, yourAnswer: g.studentText, correctAnswer: g.correctText, note: g.note };
    score += g.points; max += q.points; if (g.pending) pending++;
  });
  res.json({ ok: true, results, score, max, pending });
});

router.get('/exams/:id/attempts/:aid', async (req, res) => {
  const x = await mine('exams', req.params.id, req.user.id, 'Exam');
  if (!isUuid(req.params.aid)) throw fail(404, 'NOT_FOUND', 'Attempt not found.');
  const a = await db.one(`SELECT a.*, u.name AS student_name, u.email AS student_email, u.student_no FROM attempts a JOIN users u ON u.id = a.student_id
                           WHERE a.id = $1 AND a.exam_id = $2`, [req.params.aid, x.id]);
  if (!a) throw fail(404, 'NOT_FOUND', 'Attempt not found.');
  res.json({
    ok: true, attempt: a, parts: core.examOptions(x.options).parts,
    responses: await db.many('SELECT * FROM responses WHERE attempt_id = $1 ORDER BY position', [a.id]),
    events: await db.many('SELECT * FROM violations WHERE attempt_id = $1 ORDER BY at', [a.id]),
    snapshots: await db.many('SELECT id, event, kind, mime, bytes, secs, at FROM attempt_snapshots WHERE attempt_id = $1 ORDER BY at', [a.id]),
  });
});

router.get('/exams/:id/attempts/:aid/snapshots/:sid', async (req, res) => {
  const x = await mine('exams', req.params.id, req.user.id, 'Exam');
  if (!isUuid(req.params.aid) || !isUuid(req.params.sid)) throw fail(404, 'NOT_FOUND', 'Picture not found.');
  const img = await db.one(`SELECT s.mime, s.data, s.file FROM attempt_snapshots s JOIN attempts a ON a.id = s.attempt_id
                             WHERE s.id = $1 AND a.id = $2 AND a.exam_id = $3`, [req.params.sid, req.params.aid, x.id]);
  // sound clips are streamed from the file, so the player can skip back and forth
  if (img && img.file && img.mime.startsWith('audio/')) {
    return res.sendFile(snapshots.pathOf(img), { headers: { 'Content-Type': img.mime, 'Cache-Control': 'private, max-age=86400' } }, (e) => {
      if (e && !res.headersSent) res.status(404).json({ ok: false, error: 'Sound clip not found.' });
    });
  }
  const bytes = img && await snapshots.read(img);
  if (!bytes) throw fail(404, 'NOT_FOUND', 'Picture not found.');
  res.set('Content-Type', img.mime).set('Cache-Control', 'private, max-age=86400').send(bytes);
});

/** Pictures and sound clips with a page that shows them: one student, or every student of the exam (a folder each). */
const sendZip = (res, z) => res.set('Content-Type', 'application/zip')
  .set('Content-Disposition', `attachment; filename="${z.name.replace(/[^\w\- ().]+/g, '_')}.zip"; filename*=UTF-8''${encodeURIComponent(z.name + '.zip')}`).send(z.buffer);
router.get('/exams/:id/attempts/:aid/evidence.zip', async (req, res) => {
  const x = await mine('exams', req.params.id, req.user.id, 'Exam');
  if (!isUuid(req.params.aid)) throw fail(404, 'NOT_FOUND', 'Attempt not found.');
  const z = await require('../evidence').forAttempt(x, req.params.aid);
  if (!z) throw fail(404, 'NOT_FOUND', 'Attempt not found.');
  sendZip(res, z);
});
router.get('/exams/:id/evidence.zip', async (req, res) => {
  const x = await mine('exams', req.params.id, req.user.id, 'Exam');
  sendZip(res, await require('../evidence').forExam(x));
});

router.post('/exams/:id/attempts/:aid', async (req, res) => {
  const x = await mine('exams', req.params.id, req.user.id, 'Exam');
  if (!isUuid(req.params.aid)) throw fail(404, 'NOT_FOUND', 'Attempt not found.');
  const a = await db.one('SELECT * FROM attempts WHERE id = $1 AND exam_id = $2', [req.params.aid, x.id]);
  if (!a) throw fail(404, 'NOT_FOUND', 'Attempt not found.');
  const b = req.body || {};
  if (b.allowRetake !== undefined) {
    await db.query('UPDATE attempts SET allow_retake = $1 WHERE id = $2', [!!b.allowRetake, a.id]);
  }
  // ── Helping one student (device crashed, internet problem, a bug) ──
  const attemptLib = require('./attempt');
  const log = (event, detail) => attemptLib.logEvent((sql, p) => db.query(sql, p), a.id, event, detail);
  if (b.continueMinutes !== undefined) {
    // Extra time; for an attempt that was voided or ran out, also "let them continue" with the same questions and saved answers
    if (a.status === 'SUBMITTED') throw fail(409, 'ALREADY_SUBMITTED', 'This student already submitted. Use Allow retake for a new attempt.');
    const n = int(b.continueMinutes, 0, 0, 600);
    const wasVoided = a.status === 'VOIDED';
    await db.query(`UPDATE attempts SET status = 'IN_PROGRESS', void_reason = NULL, voided_at = NULL,
        warnings = CASE WHEN status = 'VOIDED' THEN 0 ELSE warnings END, focus_warnings = CASE WHEN status = 'VOIDED' THEN 0 ELSE focus_warnings END,
        deadline = CASE WHEN deadline IS NULL THEN NULL ELSE GREATEST(deadline, now()) + make_interval(mins => $1::int) END,
        resume_until = now() + make_interval(mins => GREATEST(30, $1::int)) WHERE id = $2`, [n, a.id]);
    await log('TEACHER_HELP', a.status === 'IN_PROGRESS' ? 'Teacher added ' + n + ' minutes' : 'Teacher let the student continue (was ' + a.status + '), +' + n + ' minutes' + (wasVoided ? '; warnings start again from zero' : ''));
  }
  if (b.submitDraft || b.answerFile) {
    if (a.status === 'SUBMITTED') throw fail(409, 'ALREADY_SUBMITTED', 'This student already submitted; their answers were not changed.');
    let answers, how;
    if (b.answerFile) {
      const f = b.answerFile;
      if (!f || f.kind !== 'exam-wizard-answers' || f.attemptId !== a.id || !f.answers || typeof f.answers !== 'object') {
        throw fail(400, 'BAD_FILE', 'This answer file is not for this student\'s attempt. Check that you chose the right file.');
      }
      answers = f.answers; how = 'the student\'s answer file (saved ' + str(f.savedAt, 40) + ')';
    } else {
      if (!a.draft_answers) throw fail(409, 'NO_DRAFT', 'No answers were saved on the server for this student.');
      answers = a.draft_answers; how = 'the answers saved on the server at ' + (a.draft_at ? new Date(a.draft_at).toISOString() : '?');
    }
    await db.tx(async (t) => {
      const row = (await t.query('SELECT * FROM attempts WHERE id = $1 FOR UPDATE', [a.id])).rows[0];
      if (row.status === 'SUBMITTED') throw fail(409, 'ALREADY_SUBMITTED', 'This student already submitted.');
      const exam = await attemptLib.examOfAttempt(t.query, row);
      const r = await attemptLib.gradeAttempt(t.query, row, exam, answers, { now: new Date(), late: false });
      await attemptLib.logEvent(t.query, a.id, 'TEACHER_SUBMITTED', 'Submitted by the teacher with ' + how + ': ' + r.score + ' / ' + r.max);
    });
  }
  if (b.markOnTime) {
    await db.query('UPDATE attempts SET late = false WHERE id = $1', [a.id]);
    await log('TEACHER_HELP', 'Teacher counted this attempt as on time');
  }
  if (b.grade) {
    // b.grade = { questionId: points or null }
    for (const [qid, pts] of Object.entries(b.grade)) {
      if (!isUuid(qid)) continue;
      const r = await db.one('SELECT max_points FROM responses WHERE attempt_id = $1 AND question_id = $2', [a.id, qid]);
      if (!r) continue;
      const v = pts === null || pts === '' ? null : Math.max(0, Math.min(Number(r.max_points), Number(pts)));
      if (v !== null && !Number.isFinite(v)) throw fail(400, 'BAD_INPUT', 'Points must be a number.');
      await db.query('UPDATE responses SET points_earned = $1, is_correct = CASE WHEN $1::float8 IS NULL THEN is_correct ELSE $1::float8 >= max_points END WHERE attempt_id = $2 AND question_id = $3', [v, a.id, qid]);
    }
    await db.query(`UPDATE responses SET note_checked = true WHERE attempt_id = $1 AND note <> ''`, [a.id]);
    await recalcAttempt((sql, p) => db.query(sql, p), a.id);
  }
  res.json({ ok: true, attempt: await db.one('SELECT * FROM attempts WHERE id = $1', [a.id]) });
});

/** Score, total (without bonus), essays to grade and percent of an attempt, from its saved answers. */
async function recalcAttempt(query, attemptId) {
  await query(`UPDATE attempts SET
      score = (SELECT COALESCE(sum(points_earned), 0) FROM responses WHERE attempt_id = $1),
      max_score = (SELECT COALESCE(sum(max_points), 0) FROM responses WHERE attempt_id = $1 AND NOT bonus),
      pending_essays = (SELECT count(*) FROM responses WHERE attempt_id = $1 AND points_earned IS NULL),
      percent = CASE WHEN (SELECT sum(max_points) FROM responses WHERE attempt_id = $1 AND NOT bonus) > 0
                     THEN round(((SELECT COALESCE(sum(points_earned), 0) FROM responses WHERE attempt_id = $1)
                           / (SELECT sum(max_points) FROM responses WHERE attempt_id = $1 AND NOT bonus) * 100)::numeric, 2)::float8 ELSE 0 END
    WHERE id = $1`, [attemptId]);
}

// ───────── Essay grading sheet: download the essays (no names) for grading elsewhere (by hand or an AI), upload the points ─────────

/** The code of one essay answer in the sheet: not personal (parts of random ids), so the sheet can be given to an AI. */
const essayRef = (attemptId, questionId) => 'E' + attemptId.replace(/-/g, '').slice(0, 8) + '.' + questionId.replace(/-/g, '').slice(0, 8);
async function essayRows(x) {
  return db.many(`SELECT r.attempt_id, r.question_id, r.position, r.part, r.question_text, r.correct_answer, r.student_answer, r.points_earned, r.max_points, r.feedback,
        u.name, u.student_no FROM responses r JOIN attempts a ON a.id = r.attempt_id JOIN users u ON u.id = a.student_id
      WHERE a.exam_id = $1 AND r.type = 'ESSAY' AND a.status = 'SUBMITTED' ORDER BY a.id, r.position`, [x.id]);
}
const ESSAY_HEAD = ['Code', 'Student', 'Question No.', 'Question', 'Model answer / rubric', 'Student answer', 'Max points', 'Points', 'Comment'];

router.get('/exams/:id/essays.csv', async (req, res) => {
  const x = await mine('exams', req.params.id, req.user.id, 'Exam');
  const rows = await essayRows(x);
  const nums = new Map(); // Student 1, Student 2 … (the order of random ids, not names)
  rows.forEach((r) => { if (!nums.has(r.attempt_id)) nums.set(r.attempt_id, nums.size + 1); });
  const qnos = new Map();
  [...rows].sort((a, b) => a.position - b.position).forEach((r) => { if (!qnos.has(r.question_id)) qnos.set(r.question_id, qnos.size + 1); });
  const out = [ESSAY_HEAD].concat(rows.map((r) => [essayRef(r.attempt_id, r.question_id), 'Student ' + nums.get(r.attempt_id), 'Essay ' + qnos.get(r.question_id),
    r.question_text, r.correct_answer, r.student_answer, r.max_points, r.points_earned === null ? '' : r.points_earned, r.feedback]));
  const name = x.title.replace(/[^\w\- ]+/g, '').trim().replace(/\s+/g, '-') || 'exam';
  res.set('Content-Type', 'text/csv; charset=utf-8').set('Content-Disposition', `attachment; filename="${name}-essays.csv"`).send(toCsv(out));
});

/**
 * Upload the filled-in essay sheet. Without save: a preview (what would change, rows with a problem). With save: the
 * points (and comments) are saved and the scores recalculated, the same as grading in the answers window.
 */
router.post('/exams/:id/essay-scores', async (req, res) => {
  const x = await mine('exams', req.params.id, req.user.id, 'Exam');
  const b = req.body || {};
  const csv = parseCsv(str(b.csv, 5000000));
  if (!csv.length) throw fail(400, 'BAD_FILE', 'The file is empty.');
  const head = csv[0].map((h) => String(h).trim().toLowerCase());
  const col = (n) => head.indexOf(n);
  const cCode = col('code'), cPts = col('points'), cCom = col('comment');
  if (cCode === -1 || cPts === -1) throw fail(400, 'BAD_FILE', 'This is not an essay grading sheet: it needs the columns Code and Points (download the sheet from the Results page).');
  const byRef = new Map((await essayRows(x)).map((r) => [essayRef(r.attempt_id, r.question_id), r]));
  const changes = [], problems = []; let same = 0, blank = 0;
  const seen = new Set();
  csv.slice(1).forEach((row, i) => {
    const line = i + 2;
    const ref = String(row[cCode] || '').trim().replace(/^'/, '');
    if (!ref) return;
    const r = byRef.get(ref);
    if (!r) { problems.push('Row ' + line + ': code ' + ref + ' is not an essay answer of this exam.'); return; }
    if (seen.has(ref)) { problems.push('Row ' + line + ': code ' + ref + ' appears twice; only the first row is used.'); return; }
    seen.add(ref);
    const raw = String(row[cPts] || '').trim().replace(/^'/, '');
    const comment = cCom === -1 ? null : String(row[cCom] || '').trim().slice(0, 2000);
    if (!raw) { blank++; return; }
    const m = raw.match(/^-?\d+(?:[.,]\d+)?/); // "4", "4.5", "4,5", "4/5", "4 pts"
    const pts = m ? Number(m[0].replace(',', '.')) : NaN;
    const max = Number(r.max_points);
    if (!Number.isFinite(pts)) { problems.push('Row ' + line + ' (' + r.name + '): "' + raw.slice(0, 30) + '" is not a number.'); return; }
    if (pts < 0 || pts > max) { problems.push('Row ' + line + ' (' + r.name + '): ' + pts + ' points is outside 0 to ' + max + '; not saved.'); return; }
    const before = r.points_earned === null ? null : Number(r.points_earned);
    if (before === pts && (comment === null || comment === r.feedback)) { same++; return; }
    changes.push({ ref, attemptId: r.attempt_id, questionId: r.question_id, name: r.name, studentNo: r.student_no, question: r.question_text.slice(0, 120),
      before, points: pts, max, comment });
  });
  const notInFile = [...byRef.keys()].filter((k) => !seen.has(k)).length;
  if (!b.save) return res.json({ ok: true, preview: true, changes, problems, same, blank, notInFile });
  await db.tx(async (t) => {
    for (const c of changes) {
      await t.query(`UPDATE responses SET points_earned = $1, is_correct = $1::float8 >= max_points, feedback = COALESCE($4, feedback)
          WHERE attempt_id = $2 AND question_id = $3`, [c.points, c.attemptId, c.questionId, c.comment]);
    }
    for (const aid of new Set(changes.map((c) => c.attemptId))) await recalcAttempt(t.query, aid);
  });
  res.json({ ok: true, saved: changes.length, students: new Set(changes.map((c) => c.attemptId)).size, problems });
});

/** Score per part for each attempt of the exam: Map attemptId → [{ title, score, max, toGrade }]. */
async function partScores(x, xo) {
  const rows = await db.many(`SELECT r.attempt_id, r.type, r.part, COALESCE(sum(r.points_earned), 0) AS score, sum(r.max_points) AS max,
      count(*) FILTER (WHERE r.points_earned IS NULL)::int AS to_grade
      FROM responses r JOIN attempts a ON a.id = r.attempt_id WHERE a.exam_id = $1 GROUP BY r.attempt_id, r.type, r.part`, [x.id]);
  const out = new Map();
  const ex = { options: xo };
  rows.forEach((r) => {
    if (!out.has(r.attempt_id)) out.set(r.attempt_id, xo.parts.map((p) => ({ title: p.title, score: 0, max: 0, toGrade: 0, bonus: p.bonus })));
    const ps = out.get(r.attempt_id);
    const p = ps[r.part !== null && r.part !== undefined && r.part < ps.length ? r.part : core.partIndex(ex, r.type)];
    p.score = Math.round((p.score + Number(r.score)) * 100) / 100; p.max = Math.round((p.max + Number(r.max)) * 100) / 100; p.toGrade += r.to_grade;
  });
  return out;
}

router.get('/exams/:id/export.csv', async (req, res) => {
  const x = await mine('exams', req.params.id, req.user.id, 'Exam');
  const xo = core.examOptions(x.options);
  let out;
  if (req.query.perq) {
    // one row per student, one column per question (its points), then the parts and the total; a "Max points" row first
    const rows = await db.many(`SELECT u.name, u.student_no, u.email, a.id, a.status, a.score, a.max_score, a.percent, a.pending_essays
        FROM attempts a JOIN users u ON u.id = a.student_id WHERE a.exam_id = $1 ORDER BY lower(u.name), a.started_at`, [x.id]);
    const resp = await db.many(`SELECT r.attempt_id, r.question_id, r.type, r.part, r.points_earned, r.max_points FROM responses r JOIN attempts a ON a.id = r.attempt_id WHERE a.exam_id = $1`, [x.id]);
    const order = (Array.isArray(x.question_ids) ? x.question_ids : []);
    const qmap = new Map();
    resp.forEach((r) => { if (!qmap.has(r.question_id)) qmap.set(r.question_id, { id: r.question_id, type: r.type, part: r.part, max: Number(r.max_points) }); });
    const ex = { options: xo };
    const cols = [...qmap.values()].map((q) => Object.assign(q, { part: q.part !== null && q.part !== undefined && q.part < xo.parts.length ? q.part : xo.parts.length ? core.partIndex(ex, q.type) : undefined,
      at: order.indexOf(q.id) === -1 ? 1e9 : order.indexOf(q.id) }));
    cols.sort((a, b) => ((a.part || 0) - (b.part || 0)) || (a.at - b.at));
    const codes = new Map((await db.many('SELECT id, code FROM questions WHERE id = ANY($1::uuid[])', [cols.map((c) => c.id)])).map((q) => [q.id, q.code]));
    const labels = require('../paper-reader').labels(cols, xo.parts);
    const ps = xo.parts.length ? await partScores(x, xo) : new Map();
    const pts = new Map(resp.map((r) => [r.attempt_id + ':' + r.question_id, r.points_earned]));
    const head = ['Student', 'Student No.', 'Email', 'Status'].concat(cols.map((c, i) => labels[i] + (codes.get(c.id) ? ' (' + codes.get(c.id) + ')' : '')),
      xo.parts.map((p) => p.title), ['Total score', 'Max', 'Percent', 'Essays to grade']);
    const maxRow = ['Max points', '', '', ''].concat(cols.map((c) => c.max), xo.parts.map(() => ''), ['', '', '', '']);
    out = [head, maxRow].concat(rows.map((r) => {
      const s = ps.get(r.id);
      return [r.name, r.student_no, r.email, r.status].concat(cols.map((c) => { const k = r.id + ':' + c.id; return !pts.has(k) ? '' : pts.get(k) === null ? 'to grade' : Number(pts.get(k)); }),
        xo.parts.map((p, i) => (s ? s[i].score : '')), [r.score, r.max_score, r.percent, r.pending_essays]);
    }));
  } else if (req.query.detail) {
    const rows = await db.many(`SELECT u.name, u.student_no, u.email, a.status, r.position, r.type, r.question_text, r.student_answer, r.correct_answer, r.is_correct, r.points_earned, r.max_points, r.note
        FROM responses r JOIN attempts a ON a.id = r.attempt_id JOIN users u ON u.id = a.student_id WHERE a.exam_id = $1 ORDER BY u.name, a.started_at, r.position`, [x.id]);
    out = [['Student', 'Student No.', 'Email', 'Status', 'No.', 'Type', 'Question', 'Answer', 'Correct answer', 'Correct?', 'Points', 'Max points', 'Note']]
      .concat(rows.map((r) => [r.name, r.student_no, r.email, r.status, r.position + 1, r.type, r.question_text, r.student_answer, r.correct_answer,
        r.is_correct === null ? '' : r.is_correct ? 'Yes' : 'No', r.points_earned === null ? 'to grade' : r.points_earned, r.max_points, r.note]));
  } else {
    const rows = await db.many(`SELECT u.name, u.student_no, u.email, a.* FROM attempts a JOIN users u ON u.id = a.student_id WHERE a.exam_id = $1 ORDER BY u.name, a.started_at`, [x.id]);
    out = [['Student', 'Student No.', 'Email', 'Status', 'Score', 'Max', 'Percent', 'Essays to grade', 'Started', 'Submitted', 'Late', 'Void reason', 'Warnings', 'Reconnects', 'Device', 'Retake', 'Offline (min)', 'Sent after the internet came back']]
      .concat(rows.map((r) => [r.name, r.student_no, r.email, r.status, r.score, r.max_score, r.percent, r.pending_essays, r.started_at, r.submitted_at,
        r.late ? 'Yes' : '', r.void_reason, r.warnings, r.reconnects, r.device, r.is_retake ? 'Yes' : '', Math.round(Number(r.offline_ms || 0) / 60000), r.sent_late ? 'Yes' : '']));
    if (xo.parts.length) {
      // a score column per part (and its maximum) after "Percent"
      const ps = await partScores(x, xo);
      const at = out[0].indexOf('Percent') + 1;
      out[0].splice(at, 0, ...xo.parts.flatMap((p) => [p.title, p.title + ' (max)']));
      rows.forEach((r, i) => {
        const s = ps.get(r.id);
        out[i + 1].splice(at, 0, ...xo.parts.flatMap((p, k) => (s ? [s[k].score, s[k].max] : ['', ''])));
      });
    }
  }
  const name = x.title.replace(/[^\w\- ]+/g, '').trim().replace(/\s+/g, '-') || 'exam';
  res.set('Content-Type', 'text/csv; charset=utf-8').set('Content-Disposition', `attachment; filename="${name}${req.query.perq ? '-scores-per-question' : req.query.detail ? '-answers' : '-results'}.csv"`).send(toCsv(out));
});

module.exports = router;
