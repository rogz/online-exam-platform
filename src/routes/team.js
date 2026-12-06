// Teaching teams and shared exams (departmental exams: one subject, several sections and teachers).
// A team member shares an exam; each other teacher accepts it into one or more of their own classes (a linked copy that
// uses the author's questions and settings; the teacher sets the class, times, password and publishing) or declines it.
// Mounted inside the teacher router (/api/teacher/...).
const express = require('express');
const db = require('../db');
const core = require('../exam-core');
const mailer = require('../mailer');
const { fail, str, isUuid } = require('../util');

const router = express.Router();

/** The exam's content: what a linked copy takes from the author's exam (not the class, times, password or publishing). */
const CONTENT = ['title', 'instructions', 'question_ids', 'time_limit_min', 'shuffle_q', 'shuffle_c', 'display_mode', 'allow_back',
  'question_seconds', 'pick_count', 'topic_counts', 'face_mode', 'camera_preview', 'allowed_devices', 'options'];
const contentKey = (x) => JSON.stringify(CONTENT.map((k) => x[k]));

/** Teachers who share a team with this teacher (not the teacher). */
const teammates = (teacherId) => db.many(
  `SELECT DISTINCT u.id, u.name, u.email FROM team_members m1 JOIN team_members m2 ON m2.team_id = m1.team_id JOIN users u ON u.id = m2.teacher_id
    WHERE m1.teacher_id = $1 AND m2.teacher_id <> $1 AND NOT u.disabled ORDER BY u.name`, [teacherId]);

async function myTeam(id, teacherId) {
  if (!isUuid(id)) throw fail(404, 'NOT_FOUND', 'Team not found.');
  const t = await db.one('SELECT t.* FROM teams t JOIN team_members m ON m.team_id = t.id WHERE t.id = $1 AND m.teacher_id = $2', [id, teacherId]);
  if (!t) throw fail(404, 'NOT_FOUND', 'Team not found.');
  return t;
}

/** Everything on the Team page: my teams, exams shared with me, exams I shared, and updates waiting in my linked copies. */
router.get('/team', async (req, res) => {
  const me = req.user.id;
  const teams = await db.many(`SELECT t.id, t.name, t.owner_id FROM teams t JOIN team_members m ON m.team_id = t.id WHERE m.teacher_id = $1 ORDER BY t.created_at`, [me]);
  for (const t of teams) {
    t.members = await db.many(`SELECT u.id, u.name, u.email, m.added_at FROM team_members m JOIN users u ON u.id = m.teacher_id WHERE m.team_id = $1 ORDER BY u.name`, [t.id]);
  }
  const inbox = await db.many(
    `SELECT s.id, s.message, s.created_at, s.source_exam_id, u.name AS from_name, u.email AS from_email, x.title, x.start_at, x.end_at, x.time_limit_min,
            jsonb_array_length(x.question_ids) AS question_count, x.pick_count, x.topic_counts, x.options,
            (SELECT count(*) FROM exams c WHERE c.shared_from = s.source_exam_id AND c.teacher_id = $1)::int AS copies
       FROM exam_shares s JOIN users u ON u.id = s.from_teacher JOIN exams x ON x.id = s.source_exam_id
      WHERE s.to_teacher = $1 AND s.status = 'pending' ORDER BY s.created_at DESC`, [me]);
  inbox.forEach((s) => { s.paper = core.examOptions(s.options).paperMode; delete s.options; });
  const sent = await db.many(
    `SELECT s.id, s.status, s.created_at, s.handled_at, s.source_exam_id, x.title, u.name AS to_name, u.email AS to_email,
            c.id AS copy_id, cl.name AS class_name, cl.section AS class_section, c.published AS copy_published,
            (SELECT count(*) FROM enrollments e WHERE e.class_id = c.class_id)::int AS students,
            (SELECT count(*) FROM attempts a WHERE a.exam_id = c.id AND a.status = 'SUBMITTED')::int AS submitted,
            (SELECT round(avg(a.percent)::numeric, 1) FROM attempts a WHERE a.exam_id = c.id AND a.status = 'SUBMITTED') AS avg_percent
       FROM exam_shares s JOIN exams x ON x.id = s.source_exam_id JOIN users u ON u.id = s.to_teacher
       LEFT JOIN exams c ON c.shared_from = s.source_exam_id AND c.teacher_id = s.to_teacher
       LEFT JOIN classes cl ON cl.id = c.class_id
      WHERE s.from_teacher = $1 ORDER BY s.created_at DESC, u.name LIMIT 300`, [me]);
  res.json({ ok: true, teams, inbox, sent, teammates: await teammates(me) });
});

router.post('/teams', async (req, res) => {
  const name = str(req.body && req.body.name, 120);
  if (!name) throw fail(400, 'BAD_INPUT', 'Give the team a name, e.g. EEE 130 — 1st semester.');
  const t = await db.tx(async (x) => {
    const row = (await x.query('INSERT INTO teams (name, owner_id) VALUES ($1, $2) RETURNING *', [name, req.user.id])).rows[0];
    await x.query('INSERT INTO team_members (team_id, teacher_id, added_by) VALUES ($1, $2, $2)', [row.id, req.user.id]);
    return row;
  });
  res.json({ ok: true, team: t });
});

router.post('/teams/:id', async (req, res) => {
  const t = await myTeam(req.params.id, req.user.id);
  const b = req.body || {};
  const owner = t.owner_id === req.user.id;
  if (b.addEmail) {
    const email = str(b.addEmail, 200).toLowerCase();
    const u = await db.one(`SELECT id, name, role, disabled FROM users WHERE email = $1`, [email]);
    if (!u || u.disabled || !['teacher', 'admin'].includes(u.role)) throw fail(404, 'NOT_FOUND', 'No teacher account uses ' + email + '. Ask them to sign up as a teacher first, with that email.');
    await db.query('INSERT INTO team_members (team_id, teacher_id, added_by) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING', [t.id, u.id, req.user.id]);
    if (mailer.enabled()) {
      mailer.send({ to: email, subject: req.user.name + ' added you to the teaching team "' + t.name + '"',
        text: req.user.name + ' added you to the teaching team "' + t.name + '" on Exam Wizard. Team members can share exams with each other; ' +
          'you choose whether to accept each one.\n\nOpen your Team page: ' + mailer.config().publicUrl + '/teacher#team\n' }).catch((e) => console.error('Team email not sent:', e.message));
    }
    return res.json({ ok: true, added: u.name });
  }
  if (b.remove) {
    if (!owner && b.remove !== req.user.id) throw fail(403, 'FORBIDDEN', 'Only the person who made the team can remove other members.');
    if (b.remove === t.owner_id) throw fail(400, 'BAD_INPUT', 'The person who made the team can\'t be removed. Delete the team instead.');
    await db.query('DELETE FROM team_members WHERE team_id = $1 AND teacher_id = $2', [t.id, String(b.remove)]);
    return res.json({ ok: true });
  }
  if (b.delete) {
    if (!owner) throw fail(403, 'FORBIDDEN', 'Only the person who made the team can delete it.');
    await db.query('DELETE FROM teams WHERE id = $1', [t.id]); // shared exams already accepted stay
    return res.json({ ok: true, deleted: true });
  }
  if (b.name) {
    await db.query('UPDATE teams SET name = $1 WHERE id = $2', [str(b.name, 120), t.id]);
    return res.json({ ok: true });
  }
  throw fail(400, 'BAD_INPUT', 'Nothing to change.');
});

/** Who an exam was shared with (for the Share dialog). */
router.get('/exams/:id/shares', async (req, res) => {
  const x = await db.one('SELECT id, shared_from FROM exams WHERE id = $1 AND teacher_id = $2', [isUuid(req.params.id) ? req.params.id : null, req.user.id]);
  if (!x) throw fail(404, 'NOT_FOUND', 'Exam not found.');
  res.json({ ok: true, teammates: await teammates(req.user.id),
    shares: await db.many(`SELECT s.to_teacher, s.status, s.created_at, u.name FROM exam_shares s JOIN users u ON u.id = s.to_teacher WHERE s.source_exam_id = $1 ORDER BY s.created_at DESC`, [x.id]) });
});

/** Share (push) an exam with team members. Each of them accepts or declines it. */
router.post('/exams/:id/share', async (req, res) => {
  const x = await db.one('SELECT * FROM exams WHERE id = $1 AND teacher_id = $2', [isUuid(req.params.id) ? req.params.id : null, req.user.id]);
  if (!x) throw fail(404, 'NOT_FOUND', 'Exam not found.');
  if (x.shared_from) throw fail(400, 'BAD_INPUT', 'This exam was shared with you. Only its author can share it further.');
  if (!(x.question_ids || []).length) throw fail(400, 'BAD_INPUT', 'Select the questions first: the exam has none yet.');
  const mates = new Map((await teammates(req.user.id)).map((u) => [u.id, u]));
  const to = (Array.isArray(req.body && req.body.to) ? req.body.to : []).filter((id) => mates.has(id)).slice(0, 50);
  if (!to.length) throw fail(400, 'BAD_INPUT', 'Tick at least one teacher from your teams.');
  const message = str(req.body.message, 1000);
  let sent = 0;
  for (const id of to) {
    // one waiting share per teacher and exam
    const open = await db.one(`SELECT id FROM exam_shares WHERE source_exam_id = $1 AND to_teacher = $2 AND status = 'pending'`, [x.id, id]);
    if (open) await db.query('UPDATE exam_shares SET message = $1, created_at = now() WHERE id = $2', [message, open.id]);
    else await db.query('INSERT INTO exam_shares (source_exam_id, from_teacher, to_teacher, message) VALUES ($1, $2, $3, $4)', [x.id, req.user.id, id, message]);
    sent++;
    if (mailer.enabled()) {
      mailer.send({ to: mates.get(id).email, subject: req.user.name + ' shared the exam "' + x.title + '" with you',
        text: req.user.name + ' shared the exam "' + x.title + '" with you on Exam Wizard.' + (message ? '\n\nMessage: ' + message : '') +
          '\n\nAccept it into your class, or decline it, on your Team page: ' + mailer.config().publicUrl + '/teacher#team\n' }).catch((e) => console.error('Share email not sent:', e.message));
    }
  }
  res.json({ ok: true, sent });
});

/** Make a linked copy of the author's exam in one of my classes (unpublished). */
async function makeCopy(q, src, teacherId, classId) {
  const cols = CONTENT.join(', ');
  return (await q(`INSERT INTO exams (teacher_id, class_id, start_at, end_at, password, show_score, shared_from, bank_owner, shared_version, ${cols})
      SELECT $1, $2, start_at, end_at, password, show_score, id, COALESCE(bank_owner, teacher_id), updated_at, ${cols} FROM exams WHERE id = $3 RETURNING *`,
  [teacherId, classId, src.id])).rows[0];
}

/** Accept (into one or more of my classes) or decline an exam shared with me. */
router.post('/shares/:id', async (req, res) => {
  const s = isUuid(req.params.id) && await db.one(`SELECT * FROM exam_shares WHERE id = $1 AND to_teacher = $2`, [req.params.id, req.user.id]);
  if (!s) throw fail(404, 'NOT_FOUND', 'This shared exam was not found.');
  const b = req.body || {};
  if (b.decline) {
    await db.query(`UPDATE exam_shares SET status = 'declined', handled_at = now() WHERE id = $1`, [s.id]);
    return res.json({ ok: true, declined: true });
  }
  if (s.status !== 'pending') throw fail(409, 'DONE', 'This shared exam was already ' + s.status + '.');
  const src = await db.one('SELECT * FROM exams WHERE id = $1', [s.source_exam_id]);
  if (!src) throw fail(404, 'NOT_FOUND', 'The author deleted this exam.');
  const classIds = (Array.isArray(b.classIds) ? b.classIds : [b.classId]).filter(isUuid).slice(0, 20);
  if (!classIds.length) throw fail(400, 'BAD_INPUT', 'Choose the class (or classes) for this exam.');
  const made = [];
  await db.tx(async (t) => {
    for (const cid of classIds) {
      const c = (await t.query('SELECT id FROM classes WHERE id = $1 AND teacher_id = $2 AND NOT archived', [cid, req.user.id])).rows[0];
      if (!c) throw fail(400, 'BAD_INPUT', 'Choose one of your own classes.');
      const have = (await t.query('SELECT id FROM exams WHERE shared_from = $1 AND class_id = $2', [src.id, cid])).rows[0];
      if (have) { // already in this class: take the author's latest version
        await takeUpdate(t.query, have.id, src);
        made.push(have.id);
      } else made.push((await makeCopy(t.query, src, req.user.id, cid)).id);
    }
    await t.query(`UPDATE exam_shares SET status = 'accepted', handled_at = now(), copy_exam_id = $2 WHERE id = $1`, [s.id, made[0]]);
  });
  res.json({ ok: true, examIds: made });
});

async function takeUpdate(q, copyId, src) {
  await q(`UPDATE exams c SET ${CONTENT.map((k) => k + ' = s.' + k).join(', ')}, shared_version = s.updated_at, updated_at = now()
      FROM exams s WHERE c.id = $1 AND s.id = $2`, [copyId, src.id]);
}

/** A linked copy: is the author's exam different now? (questions or settings changed) */
async function updateInfo(copy) {
  if (!copy.shared_from) return null;
  const src = await db.one(`SELECT x.*, u.name AS author FROM exams x JOIN users u ON u.id = x.teacher_id WHERE x.id = $1`, [copy.shared_from]);
  if (!src) return { author: null, gone: true };
  return { author: src.author, sourceTitle: src.title, changed: contentKey(src) !== contentKey(copy), changedAt: src.updated_at };
}

/** Take the author's latest questions and settings into my linked copy (my class, times, password and publishing stay). */
router.post('/exams/:id/take-update', async (req, res) => {
  const x = isUuid(req.params.id) && await db.one('SELECT * FROM exams WHERE id = $1 AND teacher_id = $2', [req.params.id, req.user.id]);
  if (!x || !x.shared_from) throw fail(404, 'NOT_FOUND', 'Shared exam not found.');
  const src = await db.one('SELECT * FROM exams WHERE id = $1', [x.shared_from]);
  if (!src) throw fail(404, 'NOT_FOUND', 'The author deleted their exam; there is nothing to update from.');
  await takeUpdate((sql, p) => db.query(sql, p), x.id, src);
  res.json({ ok: true, exam: await db.one('SELECT * FROM exams WHERE id = $1', [x.id]) });
});

/** Can this teacher look at (preview) this exam? Their own, or one shared with them. */
async function canView(examId, teacherId) {
  if (!isUuid(examId)) return null;
  return db.one(`SELECT x.* FROM exams x WHERE x.id = $1 AND (x.teacher_id = $2 OR EXISTS (
      SELECT 1 FROM exam_shares s WHERE s.source_exam_id = x.id AND s.to_teacher = $2 AND s.status <> 'declined'))`, [examId, teacherId]);
}

/** Pending shares, for the menu badge. */
const pendingCount = async (teacherId) => (await db.one(`SELECT count(*)::int AS n FROM exam_shares WHERE to_teacher = $1 AND status = 'pending'`, [teacherId])).n;

module.exports = router;
module.exports.updateInfo = updateInfo;
module.exports.canView = canView;
module.exports.pendingCount = pendingCount;
module.exports.CONTENT = CONTENT;
