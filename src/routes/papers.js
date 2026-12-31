// Paper exams: a printed paper per student (with a unique code), answered with pen and paper; afterwards the student
// keys in the answers on a laptop (their own, signed in, or a key-in station of the teacher: /keyin?t=TOKEN). No timer.
// Papers are dealt across every section of a shared exam (group = the author's exam): see core.dealPaper.
const express = require('express');
const crypto = require('crypto');
const db = require('../db');
const auth = require('../auth');
const core = require('../exam-core');
const snapshots = require('../snapshots');
const reader = require('../paper-reader');
const { fail, str, int, isUuid, cleanCode, toCsv } = require('../util');
const { getSettings, fmtDate } = require('../settings');

const teacher = express.Router(); // mounted in the teacher router (/api/teacher/...)
const keyin = express.Router();   // /api/keyin (no account needed with a station link)

const CODE_ABC = 'ACDEFGHJKMNPQRTUVWXY3479'; // no look-alikes (0/O, 1/I/L, 2/Z, 5/S, 8/B, 6/G)
const newCode = () => { const b = crypto.randomBytes(8); let s = ''; for (let i = 0; i < 8; i++) s += CODE_ABC[b[i] % CODE_ABC.length]; return s.slice(0, 4) + '-' + s.slice(4); };
/** A typed code → XXXX-XXXX (spaces, dashes, lower case, look-alike letters from phone keyboards are fine). */
const normCode = (raw) => { const s = cleanCode(raw, 40).replace(/[^A-Z0-9]/g, '').replace(/O/g, '0'); return s.length === 8 ? s.slice(0, 4) + '-' + s.slice(4) : s; };
const hashToken = (t) => crypto.createHash('sha256').update('ew-keyin:' + String(t)).digest('hex');

async function ownExam(id, teacherId) {
  if (!isUuid(id)) throw fail(404, 'NOT_FOUND', 'Exam not found.');
  const x = await db.one(`SELECT x.*, c.name AS class_name, c.section AS class_section, u.name AS teacher_name
      FROM exams x JOIN classes c ON c.id = x.class_id JOIN users u ON u.id = x.teacher_id WHERE x.id = $1 AND x.teacher_id = $2`, [id, teacherId]);
  if (!x) throw fail(404, 'NOT_FOUND', 'Exam not found.');
  return x;
}

async function poolOf(q, exam) {
  if (!exam.questionIds.length) return [];
  const rows = (await q('SELECT * FROM questions WHERE teacher_id = $1 AND id = ANY($2::uuid[])', [exam.bankOwner, exam.questionIds])).rows;
  const byId = new Map(rows.map((r) => [r.id, core.questionFromRow(r)]));
  return core.applyPoints(exam, exam.questionIds.map((id) => byId.get(id)).filter(Boolean));
}

/** One paper's questions as the student sees them (same order and choice letters on the paper and at key-in). */
function paperItems(exam, byId, paper, imageSrc) {
  return (paper.question_ids || []).map((id) => byId.get(id)).filter(Boolean).map((q) => {
    const p = core.publicQuestion(q, exam, paper.seed || paper.id); // a set's papers share its seed (same order and letters)
    if (q.imageId || q.imageUrl) p.image = { src: imageSrc(q) };
    return p;
  });
}

/** The exam's question setup (questions, picks, parts, order): papers dealt with another setup are out of date. */
const dealFp = (exam) => crypto.createHash('sha256').update(JSON.stringify([exam.questionIds, exam.pickCount, exam.topicCounts, exam.options.typePicks || [],
  exam.options.parts || [], exam.shuffleQuestions, exam.options.paperSets])).digest('hex').slice(0, 20);
/** Is this paper (or set) dealt from an older version of the exam's questions? */
function outdatedFn(exam, pool) {
  const fp = dealFp(exam), ids = new Set(pool.map((q) => q.id));
  const n = pool.length ? core.dealPaper(exam, pool, new Map(), new Set(), 'count').questions.length : 0;
  const allSame = !exam.pickCount && !exam.topicCounts.length && !(exam.options.typePicks || []).length;
  return (p) => {
    if (p.deal_fp) return p.deal_fp !== fp;
    const q = p.question_ids || []; // papers made before the fingerprint: compare the questions
    return q.some((id) => !ids.has(id)) || q.length !== n || (allSame && q.length !== ids.size);
  };
}

// ───────── Teacher: papers, class list, key-in stations ─────────

/** The papers panel: every student of the class with their paper (code) and whether they keyed in. */
teacher.get('/exams/:id/papers', async (req, res) => {
  const x = await ownExam(req.params.id, req.user.id);
  const exam = core.examConfig(x);
  const pool = await poolOf((s, p) => db.query(s, p), exam);
  const students = await db.many(
    `SELECT u.id, u.name, u.email, u.student_no, p.id AS paper_id, p.code, p.set_label, p.created_at, p.keyed_at,
            (SELECT a.status FROM attempts a WHERE a.paper_id = p.id ORDER BY a.started_at DESC LIMIT 1) AS attempt_status,
            (SELECT a.id FROM attempts a WHERE a.paper_id = p.id ORDER BY a.started_at DESC LIMIT 1) AS attempt_id, p.question_ids, p.deal_fp
       FROM enrollments e JOIN users u ON u.id = e.student_id
       LEFT JOIN papers p ON p.exam_id = $2 AND p.student_id = u.id AND NOT p.replaced
      WHERE e.class_id = $1 ORDER BY lower(u.name)`, [x.class_id, x.id]);
  const g = await db.one(`SELECT count(*)::int AS papers, count(DISTINCT exam_id)::int AS sections FROM papers WHERE group_id = $1 AND NOT replaced`, [exam.groupId]);
  const old = outdatedFn(exam, pool);
  students.forEach((st) => { st.outdated = !!st.code && !st.keyed_at && !st.attempt_id && old(st); delete st.question_ids; delete st.deal_fp; });
  const cap = core.paperCapacity(exam, pool);
  const setCounts = await db.many(`SELECT set_label AS label, count(*)::int AS n, count(*) FILTER (WHERE exam_id = $2)::int AS mine
      FROM papers WHERE group_id = $1 AND NOT replaced AND set_label IS NOT NULL GROUP BY set_label ORDER BY set_label`, [exam.groupId, x.id]);
  res.json({ ok: true, exam: { id: x.id, title: x.title, paperMode: exam.options.paperMode, published: x.published, scoredRelease: x.scored_release || '', className: x.class_name, section: x.class_section },
    students, group: { papers: g.papers, sections: g.sections, capacity: Number.isFinite(cap) ? cap : null, shared: !!exam.sharedFrom || g.sections > 1, sets: exam.options.paperSets, hideSet: exam.options.paperHideSet, setCounts },
    links: await db.many('SELECT id, label, created_at, expires_at, revoked, uses FROM keyin_links WHERE exam_id = $1 ORDER BY created_at DESC', [x.id]) });
});

/** Make the papers (codes and question sets) for the students who don't have one, or a new paper for one student. */
teacher.post('/exams/:id/papers', async (req, res) => {
  const x = await ownExam(req.params.id, req.user.id);
  const exam = core.examConfig(x);
  if (!exam.options.paperMode) throw fail(400, 'BAD_INPUT', 'Turn on "Printed papers" in the exam settings first.');
  const b = req.body || {};
  const out = await db.tx(async (t) => {
    const q = t.query;
    await q('SELECT id FROM exams WHERE id = $1 FOR UPDATE', [exam.groupId]); // one section at a time per group
    const pool = await poolOf(q, exam);
    if (!pool.length) throw fail(400, 'BAD_INPUT', 'This exam has no questions yet.');
    if (b.remakeAll) return remakeAll(q, x, exam, pool);
    if (b.remake) {
      if (!isUuid(b.remake)) throw fail(400, 'BAD_INPUT', 'Student not found.');
      const old = (await q('SELECT * FROM papers WHERE exam_id = $1 AND student_id = $2 AND NOT replaced', [x.id, b.remake])).rows[0];
      if (old && old.keyed_at) throw fail(409, 'KEYED', 'This student already keyed in the answers of their paper.');
      if (old) await q('UPDATE papers SET replaced = true WHERE id = $1', [old.id]);
    }
    const all = (await q('SELECT question_ids, set_key FROM papers WHERE group_id = $1', [exam.groupId])).rows;
    const usage = new Map(), seen = new Set();
    all.forEach((p) => { (p.question_ids || []).forEach((id) => usage.set(id, (usage.get(id) || 0) + 1)); seen.add(p.set_key); });
    const need = (await q(`SELECT u.id FROM enrollments e JOIN users u ON u.id = e.student_id
        WHERE e.class_id = $1 AND NOT EXISTS (SELECT 1 FROM papers p WHERE p.exam_id = $2 AND p.student_id = u.id AND NOT p.replaced)
        ${b.remake ? 'AND u.id = $3' : ''} ORDER BY lower(u.name)`, b.remake ? [x.class_id, x.id, b.remake] : [x.class_id, x.id])).rows;
    // fixed sets (Set A, B, C…): made once for the whole group; each student gets the set given out least so far (random among ties)
    const nSets = exam.options.paperSets;
    let sets = null;
    if (nSets) {
      sets = (await q('SELECT * FROM paper_sets WHERE group_id = $1 ORDER BY label', [exam.groupId])).rows;
      const sUsage = new Map(), sSeen = new Set();
      sets.forEach((st) => (st.question_ids || []).forEach((id) => sUsage.set(id, (sUsage.get(id) || 0) + 1)));
      for (let i = 0; i < nSets; i++) {
        const label = String.fromCharCode(65 + i);
        if (sets.some((st) => st.label === label)) continue;
        const seed = exam.groupId + ':set:' + label;
        const d = core.dealPaper(exam, pool, sUsage, sSeen, seed);
        const row = { label, seed, question_ids: d.questions.map((qq) => qq.id), deal_fp: dealFp(exam) };
        await q('INSERT INTO paper_sets (group_id, label, question_ids, seed, deal_fp) VALUES ($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING', [exam.groupId, label, JSON.stringify(row.question_ids), seed, row.deal_fp]);
        sets.push(row);
      }
      sets = sets.filter((st) => st.label.charCodeAt(0) - 65 < nSets).sort((a, b) => a.label.localeCompare(b.label));
      const given = (await q('SELECT set_label, count(*)::int AS n FROM papers WHERE group_id = $1 AND NOT replaced AND set_label IS NOT NULL GROUP BY set_label', [exam.groupId])).rows;
      sets.forEach((st) => { st.n = (given.find((g) => g.set_label === st.label) || {}).n || 0; });
    }
    // students in a random order, so who gets which set is not by name
    if (nSets) need.forEach((s) => { s.r = crypto.randomBytes(4).readUInt32BE(0); }), need.sort((a, b) => a.r - b.r);
    let made = 0;
    for (const s of need) {
      const id = crypto.randomUUID();
      let d, st = null;
      if (sets) {
        const least = Math.min(...sets.map((x) => x.n));
        const ties = sets.filter((x) => x.n === least);
        st = ties[crypto.randomInt(ties.length)];
        d = { questions: st.question_ids.map((qid) => ({ id: qid })), key: 'set:' + st.label };
      } else d = core.dealPaper(exam, pool, usage, seen, id);
      for (let i = 0; i < 5; i++) { // codes are unique across the whole site
        const code = newCode();
        if ((await q('SELECT 1 FROM papers WHERE code = $1', [code])).rows.length) continue;
        await q('INSERT INTO papers (id, code, group_id, exam_id, student_id, question_ids, set_key, set_label, seed, deal_fp) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)',
          [id, code, exam.groupId, x.id, s.id, JSON.stringify(d.questions.map((qq) => qq.id)), d.key, st ? st.label : null, st ? st.seed : null, st ? st.deal_fp || null : dealFp(exam)]);
        if (st) st.n++;
        made++;
        break;
      }
    }
    return { made };
  });
  res.json(Object.assign({ ok: true }, out));
});

/** Remake every paper nobody has started keying in, from the exam as it is now. The codes stay the same. */
async function remakeAll(q, x, exam, pool) {
  const fp = dealFp(exam);
  const mine = (await q(`SELECT p.* FROM papers p WHERE p.exam_id = $1 AND NOT p.replaced`, [x.id])).rows;
  const started = new Set((await q(`SELECT DISTINCT paper_id FROM attempts WHERE paper_id = ANY($1::uuid[])`, [mine.map((p) => p.id)])).rows.map((r) => r.paper_id));
  const todo = mine.filter((p) => !p.keyed_at && !started.has(p.id)), kept = mine.length - todo.length;
  if (!todo.length) return { remade: 0, kept };
  const nSets = exam.options.paperSets;
  if (nSets) {
    // the sets belong to every section of the exam: they can be made again only while this is the only section and no one keyed in
    const others = (await q(`SELECT count(*)::int AS n FROM papers WHERE group_id = $1 AND NOT replaced AND (exam_id <> $2 OR keyed_at IS NOT NULL)`, [exam.groupId, x.id])).rows[0].n;
    if (others || kept) throw fail(409, 'SETS_IN_USE', 'The sets are already used by other sections or by papers that were keyed in, so they can\'t be made again. Use "New paper" for single students, or Duplicate the exam for a fresh start.');
    await q('DELETE FROM paper_sets WHERE group_id = $1', [exam.groupId]);
    const sUsage = new Map(), sSeen = new Set(), sets = [];
    for (let i = 0; i < nSets; i++) {
      const label = String.fromCharCode(65 + i), seed = exam.groupId + ':set:' + label + ':' + crypto.randomBytes(3).toString('hex');
      const d = core.dealPaper(exam, pool, sUsage, sSeen, seed);
      const ids = d.questions.map((qq) => qq.id);
      await q('INSERT INTO paper_sets (group_id, label, question_ids, seed, deal_fp) VALUES ($1,$2,$3,$4,$5)', [exam.groupId, label, JSON.stringify(ids), seed, fp]);
      sets.push({ label, seed, ids, n: 0 });
    }
    // each paper keeps its set letter when that set still exists; the others get the set given out least
    for (const p of todo.sort((a, b) => (a.set_label ? 0 : 1) - (b.set_label ? 0 : 1))) {
      let st = sets.find((z) => z.label === p.set_label);
      if (!st) { const least = Math.min(...sets.map((z) => z.n)); const ties = sets.filter((z) => z.n === least); st = ties[crypto.randomInt(ties.length)]; }
      st.n++;
      await q('UPDATE papers SET question_ids = $2, set_key = $3, set_label = $4, seed = $5, deal_fp = $6 WHERE id = $1', [p.id, JSON.stringify(st.ids), 'set:' + st.label, st.label, st.seed, fp]);
    }
    return { remade: todo.length, kept };
  }
  // different papers: deal again, avoiding the versions the other papers of the exam (all sections) already have
  const todoIds = new Set(todo.map((p) => p.id));
  const rest = (await q('SELECT id, question_ids, set_key FROM papers WHERE group_id = $1 AND NOT replaced', [exam.groupId])).rows.filter((p) => !todoIds.has(p.id));
  const usage = new Map(), seen = new Set();
  rest.forEach((p) => { (p.question_ids || []).forEach((id) => usage.set(id, (usage.get(id) || 0) + 1)); seen.add(p.set_key); });
  for (const p of todo) {
    const d = core.dealPaper(exam, pool, usage, seen, p.id);
    await q('UPDATE papers SET question_ids = $2, set_key = $3, deal_fp = $4 WHERE id = $1', [p.id, JSON.stringify(d.questions.map((qq) => qq.id)), d.key, fp]);
  }
  return { remade: todo.length, kept };
}

/** Everything needed to draw the papers in the browser (print, or one PDF per student). */
teacher.get('/exams/:id/papers/content', async (req, res) => {
  const x = await ownExam(req.params.id, req.user.id);
  const only = isUuid(req.query.student) ? req.query.student : null;
  if (req.query.scored) return res.json(await scoredContent(x, only, (q) => '/api/teacher/exams/' + x.id + '/qimage/' + q.id, req.query.scored === 'summary'));
  const exam = core.examConfig(x);
  const papers = await db.many(`SELECT p.*, u.name, u.student_no FROM papers p JOIN users u ON u.id = p.student_id
      WHERE p.exam_id = $1 AND NOT p.replaced ${only ? 'AND p.student_id = $2' : ''} ORDER BY lower(u.name)`, only ? [x.id, only] : [x.id]);
  res.json(await contentOf(x, exam, papers, (q) => '/api/teacher/exams/' + x.id + '/qimage/' + q.id));
});

/** The papers' questions (each paper with its order and choice letters), for drawing them in the browser. */
async function contentOf(x, exam, papers, img, withPaper) {
  const pool = await poolOf((s, p) => db.query(s, p), exam);
  const byId = new Map(pool.map((q) => [q.id, q]));
  const questions = {};
  const list = papers.map((p) => {
    const items = paperItems(exam, byId, p, img);
    return Object.assign({
      code: p.code, name: p.name, studentNo: p.student_no || '', set: exam.options.paperHideSet ? '' : p.set_label || '',
      items: items.map((it) => {
        if (!questions[it.id]) questions[it.id] = Object.assign({}, it, { choices: undefined, part: undefined, bonus: undefined });
        return { id: it.id, part: it.part, bonus: it.bonus, choices: it.choices ? it.choices.map((c) => c.key) : undefined };
      }),
    }, withPaper ? withPaper(p, items) : {});
  });
  // choices in the bank's order (each paper lists its own order of keys)
  pool.forEach((q) => { if (questions[q.id] && q.type === 'MC') questions[q.id].choices = q.choices.map((t, i) => ({ key: String(i), text: t })); });
  return { ok: true,
    exam: { id: x.id, title: x.title, instructions: x.instructions, className: x.class_name, section: x.class_section || '', teacher: x.teacher_name,
      date: x.start_at, parts: exam.options.parts, workSpace: exam.options.paperWorkSpace, essaySpace: exam.options.paperEssaySpace, twoSided: exam.options.paperTwoSided, format: exam.options.paperFormat },
    questions, papers: list };
}

/** Each question's marks on a scored paper: the answer as written on that paper (its own choice letters), ✓/✗ and the points. */
function marksOf(items, responses) {
  const byQ = new Map(responses.map((r) => [r.question_id, r]));
  const out = {};
  items.forEach((it) => {
    const r = byQ.get(it.id);
    if (!r) return;
    const max = Number(r.max_points), pts = r.points_earned === null ? null : Number(r.points_earned);
    const m = { pts, max, ok: pts === null ? null : pts >= max ? true : pts <= 0 ? false : 'part', ans: '' };
    const sa = String(r.student_answer || '');
    if (r.type === 'MC') {
      const k = /^([A-Z])\. /.exec(sa); // "B. …": the letter in the bank's order
      if (k) { const i = (it.choices || []).findIndex((c) => c.key === String(k[1].charCodeAt(0) - 65)); m.ans = i < 0 ? k[1] : String.fromCharCode(65 + i); }
    } else if (r.type === 'FIB' && core.blankCount(r.question_text) > 1) {
      m.blanks = Array.from({ length: core.blankCount(r.question_text) }, () => ({ v: '', ok: false }));
      const re = /\((\d+)\) ([\s\S]*?) ([✓✗])(?=\s{3}\(\d+\) |$)/g; // "(1) 202 ✓   (2) — ✗"
      let k;
      while ((k = re.exec(sa))) { const i = Number(k[1]) - 1; if (m.blanks[i]) m.blanks[i] = { v: k[2] === '—' ? '' : k[2], ok: k[3] === '✓' }; }
    } else m.ans = sa;
    out[it.id] = m;
  });
  return out;
}

/** Scored papers: the papers that were keyed in (last submitted attempt of each student), with each answer marked. */
async function scoredContent(x, only, img, summary) {
  const exam = core.examConfig(x);
  const rows = (await db.many(`SELECT DISTINCT ON (a.student_id) p.*, u.name, u.student_no, a.id AS attempt_id, a.score, a.max_score, a.percent, a.pending_essays
      FROM attempts a JOIN papers p ON p.id = a.paper_id JOIN users u ON u.id = a.student_id
      WHERE a.exam_id = $1 AND a.status = 'SUBMITTED' ${only ? 'AND a.student_id = $2' : ''} ORDER BY a.student_id, a.submitted_at DESC`, only ? [x.id, only] : [x.id]))
    .sort((a, b) => a.name.toLowerCase().localeCompare(b.name.toLowerCase()));
  const resp = rows.length ? await db.many('SELECT attempt_id, question_id, type, question_text, student_answer, points_earned, max_points FROM responses WHERE attempt_id = ANY($1::uuid[])', [rows.map((r) => r.attempt_id)]) : [];
  const out = await contentOf(x, exam, rows, img, (p, items) => ({
    marks: marksOf(items, resp.filter((r) => r.attempt_id === p.attempt_id)),
    score: { score: Number(p.score), max: Number(p.max_score), percent: Number(p.percent), pending: p.pending_essays },
  }));
  out.scored = summary ? 'summary' : 'paper';
  if (summary) { // the summary page: no question text, choices or pictures
    Object.keys(out.questions).forEach((id) => { const q = out.questions[id]; out.questions[id] = { id, type: q.type, points: q.points, blanks: q.type === 'FIB' ? core.blankCount(q.text) : 0, text: '' }; });
    out.papers.forEach((p) => p.items.forEach((it) => { delete it.choices; }));
  }
  return out;
}

/** Release the scored papers to the students: '' (no), 'summary' (the answers with ✓/✗ and points) or 'paper' (the whole paper too). */
teacher.post('/exams/:id/papers/release', async (req, res) => {
  const x = await ownExam(req.params.id, req.user.id);
  const mode = ['summary', 'paper'].includes(req.body && req.body.mode) ? req.body.mode : '';
  await db.query('UPDATE exams SET scored_release = $2 WHERE id = $1', [x.id, mode]);
  res.json({ ok: true, mode });
});

// ───────── Student: their scored paper, once released ─────────
const student = express.Router(); // mounted in the student router (/api/student/...)
async function releasedExam(req) {
  if (!isUuid(req.params.id)) throw fail(404, 'NOT_FOUND', 'Exam not found.');
  const x = await db.one(`SELECT x.*, c.name AS class_name, c.section AS class_section, u.name AS teacher_name
      FROM exams x JOIN classes c ON c.id = x.class_id JOIN users u ON u.id = x.teacher_id JOIN enrollments e ON e.class_id = x.class_id AND e.student_id = $2
      WHERE x.id = $1 AND x.published`, [req.params.id, req.user.id]);
  if (!x || !x.scored_release) throw fail(404, 'NOT_RELEASED', 'Your teacher has not released the scored papers yet.');
  return x;
}
student.get('/exams/:id/scored', async (req, res) => {
  const x = await releasedExam(req);
  const summary = x.scored_release !== 'paper' || req.query.mode === 'summary';
  const out = await scoredContent(x, req.user.id, (q) => '/api/student/exams/' + x.id + '/qimage/' + q.id, summary);
  if (!out.papers.length) throw fail(404, 'NOT_FOUND', 'No keyed-in paper of yours was found for this exam.');
  res.json(out);
});
student.get('/exams/:id/qimage/:qid', async (req, res) => {
  const x = await releasedExam(req);
  const p = x.scored_release === 'paper' && await db.one(`SELECT p.question_ids FROM attempts a JOIN papers p ON p.id = a.paper_id
      WHERE a.exam_id = $1 AND a.student_id = $2 AND a.status = 'SUBMITTED' ORDER BY a.submitted_at DESC LIMIT 1`, [x.id, req.user.id]);
  if (!p || !(p.question_ids || []).includes(req.params.qid)) throw fail(404, 'NOT_FOUND', 'Picture not found.');
  await sendQImage(res, core.examConfig(x), req.params.qid);
});

/** A question's picture for the papers (uploaded, or fetched from its link so it can go into a PDF). */
teacher.get('/exams/:id/qimage/:qid', async (req, res) => {
  const x = await ownExam(req.params.id, req.user.id);
  await sendQImage(res, core.examConfig(x), req.params.qid);
});
async function sendQImage(res, exam, qid) {
  if (!isUuid(qid) || !exam.questionIds.includes(qid)) throw fail(404, 'NOT_FOUND', 'Picture not found.');
  const q = await db.one('SELECT image_id, image_url FROM questions WHERE id = $1 AND teacher_id = $2', [qid, exam.bankOwner]);
  if (q && q.image_id) {
    const im = await db.one('SELECT mime, data FROM images WHERE id = $1', [q.image_id]);
    if (im) return res.set('Content-Type', im.mime).set('Cache-Control', 'private, max-age=3600').send(Buffer.from(im.data));
  }
  const url = q && q.image_url && core.externalImageUrl(q.image_url);
  if (!url) throw fail(404, 'NOT_FOUND', 'Picture not found.');
  const r = await fetch(url, { redirect: 'follow', signal: AbortSignal.timeout(15000) }).catch(() => null);
  const type = r && r.ok ? String(r.headers.get('content-type') || '') : '';
  if (!/^image\/(jpeg|png|gif|webp|svg\+xml)/.test(type)) throw fail(502, 'NO_PICTURE', 'The picture link could not be loaded.');
  const buf = Buffer.from(await r.arrayBuffer());
  if (buf.length > 5 * 1024 * 1024) throw fail(413, 'TOO_LARGE', 'The picture is too large.');
  res.set('Content-Type', type.split(';')[0]).set('Cache-Control', 'private, max-age=3600').send(buf);
}

/** Answer keys of the sets (Set A, B, C…), in the order and with the choice letters of each set's papers, for checking by hand. */
teacher.get('/exams/:id/papers/keys', async (req, res) => {
  const x = await ownExam(req.params.id, req.user.id);
  const exam = core.examConfig(x);
  const pool = await poolOf((s, p) => db.query(s, p), exam);
  const byId = new Map(pool.map((q) => [q.id, q]));
  const sets = await db.many(`SELECT s.*, (SELECT count(*)::int FROM papers p WHERE p.group_id = s.group_id AND p.set_label = s.label AND p.exam_id = $2 AND NOT p.replaced) AS mine
      FROM paper_sets s WHERE s.group_id = $1 ORDER BY s.label`, [exam.groupId, x.id]);
  const keyOf = (q, p) => {
    if (q.type === 'MC') { const ci = String(core.mcCorrectIndex(q)); const i = p.choices.findIndex((c) => c.key === ci); return i < 0 ? '?' : String.fromCharCode(65 + i) + '. ' + p.choices[i].text; }
    if (q.type === 'TF') return core.parseTF(q.answer) ? 'TRUE' : 'FALSE';
    if (q.type === 'FIB') { const n = core.blankCount(q.text); const k = core.blankKeysOf(q.answer, n); return n > 1 ? k.map((a, i) => String.fromCharCode(97 + i) + ') ' + a).join('   ') : k[0]; }
    return '(essay: check on the paper)';
  };
  res.json({ ok: true, exam: { title: x.title, className: x.class_name, section: x.class_section || '', parts: exam.options.parts },
    sets: sets.filter((st) => st.label.charCodeAt(0) - 65 < (exam.options.paperSets || 0) || st.mine > 0).map((st) => ({ label: st.label, papers: st.mine,
      items: (st.question_ids || []).map((id) => byId.get(id)).filter(Boolean).map((q) => {
        const p = core.publicQuestion(q, exam, st.seed);
        return { id: q.id, type: q.type, text: q.text, points: q.points, part: p.part, bonus: p.bonus, blankPoints: p.blankPoints, answer: keyOf(q, p) };
      }) })) });
});

/** The class list with each student's code (to check the papers on exam day). */
teacher.get('/exams/:id/papers.csv', async (req, res) => {
  const x = await ownExam(req.params.id, req.user.id);
  const rows = await db.many(`SELECT u.name, u.student_no, u.email, p.code, p.set_label, p.keyed_at FROM papers p JOIN users u ON u.id = p.student_id
      WHERE p.exam_id = $1 AND NOT p.replaced ORDER BY lower(u.name)`, [x.id]);
  const out = [['No.', 'Name', 'ID number', 'Email', 'Paper code', 'Set', 'Keyed in', 'Signature']].concat(
    rows.map((r, i) => [i + 1, r.name, r.student_no || '', r.email, r.code, r.set_label || '', r.keyed_at ? new Date(r.keyed_at).toISOString() : '', '']));
  const safe = (x.title + ' ' + (x.class_section || x.class_name)).replace(/[^\w.-]+/g, '_').slice(0, 80);
  res.set('Content-Type', 'text/csv; charset=utf-8').set('Content-Disposition', 'attachment; filename="' + safe + '_class_list.csv"').send(toCsv(out));
});

/**
 * A CSV for typing the answers of every paper (the teacher keys them in from it on the key-in page): one row per paper,
 * one column per number as printed on the papers ("Part I No. 1"); MC = the letter on that student's paper, T/F, the
 * answer of a blank, several blanks separated by " ; ".
 */
teacher.get('/exams/:id/papers/answers.csv', async (req, res) => {
  const x = await ownExam(req.params.id, req.user.id);
  const exam = core.examConfig(x);
  const pool = await poolOf((s2, p2) => db.query(s2, p2), exam);
  const byId = new Map(pool.map((q) => [q.id, q]));
  const papers = await db.many(`SELECT p.*, u.name FROM papers p JOIN users u ON u.id = p.student_id WHERE p.exam_id = $1 AND NOT p.replaced ORDER BY lower(u.name)`, [x.id]);
  const cols = [], seen = new Set();
  const rows = papers.map((p) => {
    const items = paperItems(exam, byId, p, () => '');
    const lab = reader.labels(items, exam.options.parts);
    lab.forEach((l, i) => { if (items[i].type === 'ESSAY' && !exam.options.paperTypeEssays) return; if (!seen.has(l)) { seen.add(l); cols.push(l); } });
    return p;
  });
  const out = [['Paper code', 'Name'].concat(cols)].concat(rows.map((p) => [p.code, p.name].concat(cols.map(() => ''))));
  const safe = (x.title + ' ' + (x.class_section || x.class_name)).replace(/[^\w.-]+/g, '_').slice(0, 80);
  res.set('Content-Type', 'text/csv; charset=utf-8').set('Content-Disposition', 'attachment; filename="' + safe + '_answers.csv"').send(toCsv(out));
});

/** Key-in station links: open on the laptops in the room (no sign-in); only this exam; until the time chosen. */
teacher.post('/exams/:id/keyin-links', async (req, res) => {
  const x = await ownExam(req.params.id, req.user.id);
  const b = req.body || {};
  if (b.revoke) {
    await db.query('UPDATE keyin_links SET revoked = true WHERE id = $1 AND exam_id = $2', [String(b.revoke), x.id]);
    return res.json({ ok: true });
  }
  const hours = int(b.hours, 8, 1, 72);
  const token = crypto.randomBytes(18).toString('base64url');
  await db.query(`INSERT INTO keyin_links (exam_id, token_hash, label, created_by, expires_at) VALUES ($1, $2, $3, $4, now() + make_interval(hours => $5::int))`,
    [x.id, hashToken(token), str(b.label, 60) || null, req.user.id, hours]);
  res.json({ ok: true, link: '/keyin?t=' + token, hours });
});

// ───────── Key-in (students) ─────────

// wrong codes: at most 20 per 10 minutes from one place (a station or a student), so codes can't be guessed
const misses = new Map();
function checkMisses(key) {
  const now = Date.now(), m = misses.get(key);
  if (m && now - m.since < 600000 && m.n >= 20) throw fail(429, 'TOO_MANY', 'Too many wrong codes. Wait 10 minutes, or ask your teacher.');
}
function addMiss(key) {
  const now = Date.now(), m = misses.get(key);
  if (!m || now - m.since >= 600000) misses.set(key, { since: now, n: 1 }); else m.n++;
  if (misses.size > 5000) misses.clear();
}

/** Who is keying in: a station link (any student of that exam) or a signed-in student (only their own paper). */
async function keyinScope(req) {
  const b = req.body || {};
  if (b.exam && req.user && (req.user.role === 'teacher' || req.user.role === 'admin')) {
    // the teacher keys in papers themselves (Results → Papers → Key in from photos): no photo of them, no time limits
    const x = await ownExam(b.exam, req.user.id);
    return { examId: x.id, title: x.title, station: true, teacher: true, teacherName: req.user.name, label: '', key: 'teacher:' + req.user.id };
  }
  if (b.t) {
    const l = await db.one(`SELECT l.*, x.title FROM keyin_links l JOIN exams x ON x.id = l.exam_id WHERE l.token_hash = $1`, [hashToken(b.t)]);
    if (!l || l.revoked) throw fail(403, 'LINK_OFF', 'This key-in station was turned off by the teacher.');
    if (new Date(l.expires_at) < new Date()) throw fail(403, 'LINK_EXPIRED', 'This key-in station link has expired. Ask your teacher for a new one.');
    return { examId: l.exam_id, title: l.title, station: true, linkId: l.id, label: l.label, key: 'link:' + l.id };
  }
  if (!req.user || req.user.role !== 'student') throw fail(401, 'SIGNED_OUT', 'Please sign in with your student account, or use the key-in station in the room.');
  return { studentId: req.user.id, station: false, key: 'user:' + req.user.id };
}

/** The paper for a typed code (within the scope), with its exam. Checks the exam is open for keying in. */
async function paperFor(sc, rawCode) {
  checkMisses(sc.key);
  const code = normCode(rawCode);
  const p = /^[A-Z0-9]{4}-[A-Z0-9]{4}$/.test(code) && await db.one(`SELECT p.*, u.name, u.student_no FROM papers p JOIN users u ON u.id = p.student_id WHERE p.code = $1`, [code]);
  const ok = p && !p.replaced && (sc.station ? p.exam_id === sc.examId : p.student_id === sc.studentId);
  if (!ok) {
    addMiss(sc.key);
    if (p && p.replaced) throw fail(404, 'OLD_CODE', 'This paper was replaced by a new one. Use the code on your new paper.');
    if (p && sc.station) throw fail(404, 'OTHER_SECTION', 'This code is for another class or exam. Use the key-in station of your own class.');
    if (p) throw fail(404, 'NOT_YOURS', 'This code belongs to another student\'s paper. Check that the paper in front of you is yours, and type the code on its first page.');
    throw fail(404, 'NO_CODE', 'This code was not found. Type it exactly as it is on the first page of your paper (8 letters and numbers, e.g. K7MQ-3XPD).');
  }
  const x = await db.one(`SELECT x.*, c.name AS class_name, c.section AS class_section, c.archived AS class_archived FROM exams x JOIN classes c ON c.id = x.class_id WHERE x.id = $1`, [p.exam_id]);
  const exam = core.examConfig(x);
  if (sc.teacher) return { p, x, exam }; // the teacher can key in any time
  if (!x.published || x.class_archived) throw fail(403, 'NOT_OPEN', 'This exam is not open for keying in yet. Ask your teacher.');
  const now = new Date();
  if (exam.start && now < exam.start) throw fail(403, 'NOT_OPEN', 'Keying in opens on ' + fmtDate(exam.start, (await getSettings()).timeZone) + '.');
  if (exam.end && now > exam.end) throw fail(403, 'CLOSED', 'Keying in for this exam has closed. Ask your teacher.');
  if (!sc.station && exam.options.paperStationOnly) {
    throw fail(403, 'STATION_ONLY', 'For this exam, answers are keyed in only at the key-in laptop in the room, not from your own account. Ask your teacher.');
  }
  if (!sc.station) {
    const enrolled = await db.one('SELECT 1 FROM enrollments WHERE class_id = $1 AND student_id = $2', [x.class_id, p.student_id]);
    if (!enrolled) throw fail(403, 'NOT_ENROLLED', 'You are no longer in this class.');
  }
  return { p, x, exam };
}

const done = (p) => db.one(`SELECT * FROM attempts WHERE paper_id = $1 AND status = 'SUBMITTED' AND NOT allow_retake ORDER BY submitted_at DESC LIMIT 1`, [p.id]);

keyin.use(express.json({ limit: '30mb' })); // photos of the pages (action 'read'); everything else is small

/** Photos sent by the page: JPEG data URLs, at most `max` of them, each at most 4 MB. */
function pagePhotos(list, max) {
  const out = (Array.isArray(list) ? list : []).slice(0, max).filter((u) => typeof u === 'string' && /^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/.test(u) && u.length < 5.5e6);
  if (!out.length) throw fail(400, 'BAD_INPUT', 'Add a photo of each page first.');
  return out;
}
keyin.post('/', async (req, res) => {
  if (req.get('X-Requested-With') !== 'fetch') throw fail(403, 'BAD_ORIGIN', 'This request was blocked. Reload the page and try again.');
  const b = req.body || {};
  const sc = await keyinScope(req);
  if (b.action === 'hello') {
    // the station's first screen: which exam this station is for
    if (sc.teacher) return res.json({ ok: true, station: true, teacher: true, title: sc.title, name: sc.teacherName, scan: reader.configured() });
    if (sc.station) return res.json({ ok: true, station: true, title: sc.title, label: sc.label });
    const list = await db.many(`SELECT x.title, p.code, p.keyed_at FROM papers p JOIN exams x ON x.id = p.exam_id
        WHERE p.student_id = $1 AND NOT p.replaced AND x.published ORDER BY p.created_at DESC LIMIT 20`, [sc.studentId]);
    return res.json({ ok: true, station: false, name: req.user.name, papers: list.map((r) => ({ title: r.title, keyed: !!r.keyed_at })) });
  }
  if (b.action === 'findcode') {
    // the teacher's stack of scans: which paper is this page from? (the code printed on every page)
    if (!sc.teacher) throw fail(403, 'FORBIDDEN', 'Only the teacher can do this.');
    const got = await readOrFail(() => reader.readCode(pagePhotos([b.image], 1)[0]));
    const code = got.code.length === 8 ? normCode(got.code) : '';
    const p = code && await db.one(`SELECT p.code, p.keyed_at, p.replaced, p.exam_id, u.name FROM papers p JOIN users u ON u.id = p.student_id WHERE p.code = $1`, [code]);
    if (!p || p.exam_id !== sc.examId || p.replaced) return res.json({ ok: true, found: false, code, nameSeen: got.name });
    return res.json({ ok: true, found: true, code: p.code, name: p.name, keyed: !!p.keyed_at });
  }
  const { p, x, exam } = await paperFor(sc, b.code);
  const prior = await done(p);
  if (b.action === 'lookup') {
    // the name on the paper, so the student can confirm it is theirs
    return res.json({ ok: true, name: p.name, studentNo: p.student_no || '', title: x.title, className: x.class_name + (x.class_section ? ' — ' + x.class_section : ''),
      code: p.code, set: exam.options.paperHideSet ? '' : p.set_label || '', done: prior ? { at: prior.submitted_at } : null, photo: exam.options.paperPhoto && !sc.teacher,
      minutes: sc.teacher ? 0 : exam.options.paperKeyinMinutes, flagLeave: exam.options.paperFlagLeave && !sc.teacher, teacher: !!sc.teacher });
  }
  const again = !!(sc.teacher && b.again && prior); // the teacher keys in an already keyed-in paper again (replaces its answers)
  if (prior && !again) throw fail(409, 'DONE', 'The answers of this paper were already keyed in (' + fmtDate(prior.submitted_at, (await getSettings()).timeZone) + '). If this is wrong, ask your teacher.');
  if (b.action === 'open') {
    // "Yes, this is me": an attempt is opened (or reopened) with the student's photo; the questions of the paper come back
    const env = b.env || {};
    let a = again ? prior : await db.one(`SELECT * FROM attempts WHERE paper_id = $1 AND status = 'IN_PROGRESS' ORDER BY started_at DESC LIMIT 1`, [p.id]);
    if (again) {
      // the saved answers stay as they are until the new ones are submitted
    } else if (!a) {
      // with a key-in time limit, the clock starts now (opening the paper again later does not restart it)
      const mins = sc.teacher ? 0 : exam.options.paperKeyinMinutes;
      a = await db.one(`INSERT INTO attempts (exam_id, student_id, status, user_agent, device, last_seen, paper_id, fixed_question_ids, deadline)
          VALUES ($1, $2, 'IN_PROGRESS', $3, $4, now(), $5, $6, CASE WHEN $7::int > 0 THEN now() + make_interval(mins => $7::int) END) RETURNING *`,
      [x.id, p.student_id, str(env.userAgent || req.get('user-agent'), 300), str(env.device, 20) || null, p.id, JSON.stringify(p.question_ids), mins]);
    } else if (a.deadline && !sc.teacher && Date.now() > new Date(a.deadline).getTime() + 60000) {
      throw fail(403, 'TIME_UP', 'The time for keying in this paper is up. Ask your teacher: they can give you more time (Results → this student → Help).');
    }
    const where = sc.teacher ? 'the teacher\'s account (' + sc.teacherName + ')' : sc.station ? 'a key-in station' + (sc.label ? ' (' + sc.label + ')' : '') : 'the student\'s own account';
    await db.query('INSERT INTO violations (attempt_id, event, detail) VALUES ($1, $2, $3)', [a.id, 'KEYIN', (again ? 'Opened the paper ' + p.code + ' again to replace its keyed-in answers (score then ' + a.score + ' / ' + a.max_score + '), at ' : 'Opened the paper ' + p.code + ' for keying in, at ') + where + '.']);
    const m = String(b.photo || '').match(/^data:image\/jpeg;base64,([A-Za-z0-9+/=]+)$/);
    if (m) {
      const bytes = Buffer.from(m[1], 'base64');
      if (bytes.length <= 200 * 1024) await snapshots.save(a.id, 'KEYIN', 'keyin', bytes);
    } else if (exam.options.paperPhoto && !sc.teacher) {
      await db.query('INSERT INTO violations (attempt_id, event, detail) VALUES ($1, $2, $3)', [a.id, 'NO_PHOTO', 'CHECK: no photo was taken (' + str(b.noPhoto, 200) + ').']);
    }
    if (sc.station && !sc.teacher) await db.query('UPDATE keyin_links SET uses = uses + 1 WHERE id = $1', [sc.linkId]);
    const pool = await poolOf((s2, p2) => db.query(s2, p2), exam);
    const byId = new Map(pool.map((q) => [q.id, q]));
    const items = paperItems(exam, byId, p, (q) => '/api/keyin/image?a=' + a.id + '&q=' + q.id);
    return res.json({ ok: true, attemptId: a.id, title: x.title, name: p.name, code: p.code, parts: exam.options.parts, questions: items,
      deadline: sc.teacher ? null : a.deadline || null, serverNow: new Date(), flagLeave: exam.options.paperFlagLeave && !sc.teacher, typeEssays: exam.options.paperTypeEssays,
      scan: reader.configured() && (exam.options.paperScan || !!sc.teacher), teacher: !!sc.teacher, again });
  }
  if (b.action === 'table') {
    // one row of the teacher's CSV of answers ({ "Part I No. 1": "B", … }) → answers, for the teacher to check before saving
    if (!sc.teacher) throw fail(403, 'FORBIDDEN', 'Only the teacher can do this.');
    if (!isUuid(b.attemptId)) throw fail(400, 'BAD_INPUT', 'Open the paper again.');
    const a = await db.one(`SELECT * FROM attempts WHERE id = $1 AND paper_id = $2`, [b.attemptId, p.id]);
    if (!a || (a.status !== 'IN_PROGRESS' && !(again && a.id === prior.id))) throw fail(409, 'DONE', 'These answers were already keyed in.');
    const row = b.row && typeof b.row === 'object' && !Array.isArray(b.row) ? b.row : {};
    const norm = (k) => String(k).toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
    const byLabel = new Map(Object.keys(row).map((k) => [norm(k), row[k]]));
    const pool = await poolOf((s2, p2) => db.query(s2, p2), exam);
    const items = paperItems(exam, new Map(pool.map((q) => [q.id, q])), p, () => '');
    const lab = reader.labels(items, exam.options.parts);
    const got = reader.toAnswers(items, (q, i) => byLabel.get(norm(lab[i])), { essays: exam.options.paperTypeEssays });
    await db.query('INSERT INTO violations (attempt_id, event, detail) VALUES ($1, $2, $3)', [a.id, 'KEYIN',
      'The teacher filled in ' + got.read + ' of ' + got.total + ' answers from a CSV file, to be checked before saving.']);
    return res.json({ ok: true, answers: got.answers, read: got.read, total: got.total });
  }
  if (b.action === 'read') {
    // photos of the paper's pages → the answers written on them (AI); the person keying in checks them before submitting
    if (!sc.teacher && !exam.options.paperScan) throw fail(403, 'FORBIDDEN', 'Scanning the paper is turned off for this exam. Type your answers instead.');
    if (!isUuid(b.attemptId)) throw fail(400, 'BAD_INPUT', 'Open your paper again.');
    const a = await db.one(`SELECT * FROM attempts WHERE id = $1 AND paper_id = $2`, [b.attemptId, p.id]);
    if (!a || (a.status !== 'IN_PROGRESS' && !(again && a.id === prior.id))) throw fail(409, 'DONE', 'These answers were already keyed in.');
    const n = (await db.one(`SELECT count(*)::int AS n FROM violations WHERE attempt_id = $1 AND event = 'PAGE_READ'`, [a.id])).n;
    if (n >= (sc.teacher ? 20 : 5)) throw fail(429, 'TOO_MANY', 'The paper was already read ' + n + ' times. Type the remaining answers instead.');
    const images = pagePhotos(b.images, 12);
    const pool = await poolOf((s2, p2) => db.query(s2, p2), exam);
    const items = paperItems(exam, new Map(pool.map((q) => [q.id, q])), p, () => '');
    const got = await readOrFail(() => reader.readAnswers(items, exam.options.parts, images, { essays: exam.options.paperTypeEssays }));
    for (const im of images) await snapshots.save(a.id, 'PAGE', 'page', Buffer.from(im.slice(im.indexOf(',') + 1), 'base64')).catch((e) => console.error('Page photo not saved:', e.message));
    await db.query('INSERT INTO violations (attempt_id, event, detail) VALUES ($1, $2, $3)', [a.id, 'PAGE_READ', (sc.teacher ? 'The teacher' : 'The student') + ' scanned ' + images.length
      + ' page' + (images.length === 1 ? '' : 's') + ' of the paper; the AI read ' + got.read + ' of ' + got.total + ' answers, to be checked before submitting. The photos are below (PAGE).']);
    return res.json({ ok: true, answers: got.answers, read: got.read, total: got.total });
  }
  if (b.action === 'left') {
    // the student left the key-in page (another tab or app) and came back: noted for the teacher, never stops them
    if (!exam.options.paperFlagLeave || !isUuid(b.attemptId)) return res.json({ ok: true });
    const a = await db.one(`SELECT id, status FROM attempts WHERE id = $1 AND paper_id = $2`, [b.attemptId, p.id]);
    if (!a || a.status !== 'IN_PROGRESS') return res.json({ ok: true });
    const n = (await db.one(`SELECT count(*)::int AS n FROM violations WHERE attempt_id = $1 AND event = 'LEFT_WINDOW'`, [a.id])).n;
    if (n < 100) {
      const secs = Math.max(0, Math.min(86400, Math.round(Number(b.seconds) || 0)));
      await db.query('INSERT INTO violations (attempt_id, event, detail) VALUES ($1, $2, $3)', [a.id, 'LEFT_WINDOW',
        'Recorded: left the key-in page (another tab or app) for ' + (secs >= 60 ? Math.floor(secs / 60) + ' min ' + (secs % 60) + ' s' : secs + ' s') + '.']);
    }
    return res.json({ ok: true });
  }
  if (b.action === 'submit') {
    if (!isUuid(b.attemptId)) throw fail(400, 'BAD_INPUT', 'Open your paper again.');
    const out = await db.tx(async (t) => {
      const a = (await t.query('SELECT * FROM attempts WHERE id = $1 AND paper_id = $2 FOR UPDATE', [b.attemptId, p.id])).rows[0];
      if (!a) throw fail(404, 'NO_ATTEMPT', 'Open your paper again.');
      const rekey = again && a.id === prior.id && a.status === 'SUBMITTED';
      if (a.status !== 'IN_PROGRESS' && !rekey) throw fail(409, 'DONE', 'These answers were already keyed in.');
      const before = rekey ? a.score + ' / ' + a.max_score : '';
      // keying in again: the old answers go, except essays the teacher already graded (they keep their points)
      if (rekey) await t.query(`DELETE FROM responses WHERE attempt_id = $1 AND NOT (type = 'ESSAY' AND points_earned IS NOT NULL)`, [a.id]);
      const answers = b.answers && typeof b.answers === 'object' && !Array.isArray(b.answers) ? b.answers : {};
      if (!exam.options.paperTypeEssays) {
        const essays = await t.query(`SELECT id FROM questions WHERE id = ANY($1::uuid[]) AND type = 'ESSAY'`, [p.question_ids]);
        essays.rows.forEach((r) => { delete answers[r.id]; });
      }
      // past the key-in time limit (2 minutes of grace for a slow connection): still graded, but marked Late for the teacher
      const late = !sc.teacher && !!a.deadline && Date.now() > new Date(a.deadline).getTime() + 120000;
      const r = await require('./attempt').gradeAttempt(t.query, a, exam, answers, { now: rekey ? a.submitted_at : new Date(), late: rekey ? !!a.late : late });
      if (rekey) {
        await recalc(t.query, a.id);
        Object.assign(r, (await t.query('SELECT score, max_score AS max, percent, pending_essays AS pending FROM attempts WHERE id = $1', [a.id])).rows[0]);
      }
      r.receipt = crypto.createHash('sha256').update(p.id + ':' + a.id + ':' + JSON.stringify(answers)).digest('hex').slice(0, 6).toUpperCase();
      await t.query('UPDATE attempts SET receipt = $1 WHERE id = $2', [r.receipt, a.id]);
      await t.query('UPDATE papers SET keyed_at = now() WHERE id = $1', [p.id]);
      await t.query('INSERT INTO violations (attempt_id, event, detail) VALUES ($1, $2, $3)', [a.id, 'KEYIN', (rekey ? 'Answers keyed in again by the teacher (score was ' + before + ', now ' + r.score + ' / ' + r.max + '; graded essays kept)' : 'Answers keyed in' + (sc.teacher ? ' by the teacher' : '')) + ' (' + Object.keys(answers).length + ' answered)' +
        (late ? '; CHECK: sent ' + Math.round((Date.now() - new Date(a.deadline).getTime()) / 60000) + ' min after the key-in time limit' : b.timeUp ? '; sent by itself when the key-in time was up' : '') + '.']);
      return r;
    });
    return res.json({ ok: true, received: true, receipt: out.receipt, result: exam.showScore && !sc.station ? { score: out.score, max: out.max, percent: out.percent, pending: out.pending } : null });
  }
  throw fail(400, 'BAD_ACTION', 'Unknown action.');
});

/** Score, total (without bonus), essays to grade and percent of an attempt from its saved answers (as in teacher.js). */
async function recalc(query, attemptId) {
  await query(`UPDATE attempts SET
      score = (SELECT COALESCE(sum(points_earned), 0) FROM responses WHERE attempt_id = $1),
      max_score = (SELECT COALESCE(sum(max_points), 0) FROM responses WHERE attempt_id = $1 AND NOT bonus),
      pending_essays = (SELECT count(*) FROM responses WHERE attempt_id = $1 AND points_earned IS NULL),
      percent = CASE WHEN (SELECT sum(max_points) FROM responses WHERE attempt_id = $1 AND NOT bonus) > 0
                     THEN round(((SELECT COALESCE(sum(points_earned), 0) FROM responses WHERE attempt_id = $1)
                           / (SELECT sum(max_points) FROM responses WHERE attempt_id = $1 AND NOT bonus) * 100)::numeric, 2)::float8 ELSE 0 END
    WHERE id = $1`, [attemptId]);
}

/** Runs a reader call; its problems become friendly errors for the page. */
async function readOrFail(fn) {
  try { return await fn(); } catch (e) {
    if (e instanceof reader.ReadError) throw fail(e.limit ? 429 : 503, e.limit === 'day' ? 'READ_LIMIT_DAY' : e.limit ? 'READ_LIMIT' : 'READ_FAILED', e.message);
    throw e;
  }
}

/** A question's picture during key-in (only while that attempt is open). */
keyin.get('/image', async (req, res) => {
  const a = isUuid(req.query.a) && await db.one(`SELECT a.*, p.question_ids AS pq FROM attempts a JOIN papers p ON p.id = a.paper_id WHERE a.id = $1`, [req.query.a]);
  if (!a || a.status !== 'IN_PROGRESS' || !isUuid(req.query.q) || !(a.pq || []).includes(req.query.q)) throw fail(404, 'NOT_FOUND', 'Picture not available.');
  const q = await db.one('SELECT image_id, image_url FROM questions WHERE id = $1', [req.query.q]);
  if (q && q.image_id) {
    const im = await db.one('SELECT mime, data FROM images WHERE id = $1', [q.image_id]);
    if (im) return res.set('Content-Type', im.mime).set('Cache-Control', 'private, no-store').send(Buffer.from(im.data));
  }
  const url = q && q.image_url && core.externalImageUrl(q.image_url);
  if (url) return res.redirect(url);
  throw fail(404, 'NOT_FOUND', 'Picture not available.');
});

module.exports = { teacher, keyin, student, normCode, hashToken };
