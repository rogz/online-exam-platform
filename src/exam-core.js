// Exam rules shared by the whole site: grading, random question sets, devices,
// integrity events. Ported from the Google Sheets version (apps-script/Code.gs).

const STATUS = { IN_PROGRESS: 'IN_PROGRESS', SUBMITTED: 'SUBMITTED', VOIDED: 'VOIDED', EXPIRED: 'EXPIRED' };

const VIOLATION_LABELS = {
  TAB_SWITCH: 'Switched to another tab or minimized the exam window',
  LEFT_WINDOW: 'Left the exam window (for example Alt+Tab to another application)',
  SECOND_MONITOR: 'A second monitor was connected during the exam',
  PAGE_CLOSED: 'Closed or reloaded the exam page',
  NO_FACE: 'Face was not visible to the camera',
  CAMERA_BLOCKED: 'The camera was covered or blocked',
  MULTIPLE_FACES: 'More than one person was in front of the camera',
  PHONE_DETECTED: 'A mobile phone was seen on camera',
  NO_HANDS: 'Hands were not visible to the camera',
  FACE_CHECK: 'Did not show the face when the camera asked',
  FULLSCREEN_EXIT: 'Left full screen during the exam',
  CAMERA_OFF: 'The camera was turned off or disconnected',
  CONNECTION_LOST: 'Was disconnected for longer than allowed',
  TOO_MANY_RECONNECTS: 'Reconnected more times than allowed',
};
/** Camera events give warnings first (cameraWarnings, default 1); the next one voids the exam. */
const WARNABLE_EVENTS = ['NO_FACE', 'CAMERA_BLOCKED', 'MULTIPLE_FACES', 'PHONE_DETECTED', 'CAMERA_OFF', 'NO_HANDS', 'FACE_CHECK'];
/** Leaving the exam: tab/window warnings (focusWarnings) first. */
const FOCUS_EVENTS = ['TAB_SWITCH', 'LEFT_WINDOW', 'FULLSCREEN_EXIT'];
const PING_SLACK_MS = 30000;
const MAX_IMAGE_BYTES = 2 * 1024 * 1024;

/** Integrity options each exam can override (Advanced settings in the exam editor). */
const DEFAULT_OPTIONS = {
  blurGraceSeconds: 0,
  requireMonitorCheck: true,
  blockCopyPaste: true,
  submitGraceSeconds: 60,
  faceGraceSeconds: 3,
  cameraWarnings: 1,
  focusWarnings: 0,
  focusRecordOnly: false,  // switching tabs/windows is only recorded for the teacher: no warning, never voids (practice, open notes)
  pointsRule: { mode: 'OFF', all: 1, byType: {}, byTopic: {} }, // optional: override the bank's points for this exam
  typePicks: [],           // random picks per question type, e.g. [{ type: 'MC', count: 10 }, { type: 'TF', count: 5 }]        // tab/window switches allowed (each shows a warning) before the next one voids the exam       // camera problems allowed (each shows a warning) before the next one voids the exam
  phoneDetection: true,
  headDetection: true,     // a lowered head (writing, solving) counts as present, not 'no face'
  cameraSnapshots: true,   // save a small still picture when the camera flags something
  randomSnapshots: false,  // also take small pictures at random times (camera exams monitored throughout)
  snapshotsPerHour: 6,     // how many random pictures per hour (one at a random moment in each part of the hour)
  openCountdown: true,
  timeWarnings: [5, 1],
  reconnectSeconds: 60,
  maxReconnects: 3,
  showBreakdown: true,     // with "show score": also show the points of each question (no answers or correct answers)
  showRank: true,          // with "show score": also show the student's rank (e.g. 3rd of 25)
  offlineMode: false,      // students may download the exam before and take it without internet (needs a strong password)
  keepGoingOffline: true,  // internet drops while the exam page stays open: keep going, send the answers when it's back
  offlineSubmitMinutes: 60, // answers finished in time but sent this many minutes after the deadline are still accepted
  securityLevel: 'CUSTOM', // PRACTICE | STANDARD | STRICT | CUSTOM: a preset the exam editor fills the settings from
  requireSEB: false,       // the exam opens only in Safe Exam Browser
  requireFullscreen: false, // leaving full screen counts like switching tabs (not needed inside Safe Exam Browser)
  handsCamera: false,      // camera exams: watch the hands and desk (the face is checked before starting)
  faceChecks: true,        // with handsCamera: also ask for the face at random times during the exam
  blockVirtualCamera: false, // refuse camera software (OBS, ManyCam …) that can play a recorded video
  audioClips: false,       // record short microphone clips (20 s) at random moments and when there is talking or noise
  audioMinutes: 2,         // total length of the clips per student (1 to 5 minutes)
  paperMode: false,        // printed papers (one per student, with a code); students key in their answers afterwards, no timer
  paperWorkSpace: 'half',  // paper: space under a problem with several blanks or a picture: none | quarter | half | full (page)
  paperEssaySpace: 'half', // paper: lined space for an essay answer: quarter | half | full (page)
  paperSets: 0,            // paper: 0 = every student gets a different paper; 2–10 = fixed sets (Set A, B, C…) dealt at random
  paperHideSet: false,     // paper sets: don't show the set on the papers, printed class list or key-in screen (only the teacher sees it)
  paperTwoSided: false,    // paper: printed on both sides, so the back of the cover page is left blank
  paperFormat: 'standard', // paper: standard (cover page, then the questions) | compact (no cover: a short header, smaller print, saves paper)
  paperPhoto: true,        // key-in: take a photo of the student before they key in
  paperFlagLeave: true,    // key-in: note each time the student leaves the key-in page (another tab or app); never stops them
  paperStationOnly: false, // key-in only at a key-in station link (not from the students' own accounts)
  paperKeyinMinutes: 0,    // key-in time limit in minutes, counted from "Yes, this is me" (0 = none)
  paperScan: true,         // key-in: students can scan their paper with the camera; AI fills in the answers, they check them (needs GEMINI_API_KEY)
  paperTypeEssays: false,  // key-in: students also type their essays (copied from the paper; the teacher checks them against it)
  parts: [],               // optional parts: [{ title, instructions, types: ['MC', 'TF'], topics: ['bonus'], bonus }, …]; numbering restarts in each part
};

const ROMAN = ['I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII', 'IX', 'X'];
/**
 * Parts of an exam. A part takes questions by type (each type in one such part only), or by topic (e.g. a "Bonus" part
 * takes the questions whose topic is Bonus; its ticked types, if any, narrow it down). Parts with neither are dropped.
 * bonus: the part's points are extra (added to the score, not to the total).
 */
function normParts(raw) {
  if (!Array.isArray(raw)) return [];
  const used = new Set();
  return raw.slice(0, 10).map((p) => {
    const topics = [...new Set((Array.isArray(p && p.topics) ? p.topics : []).map((t) => String(t).replace(/\s+/g, ' ').trim().slice(0, 120)).filter(Boolean))].slice(0, 50);
    const types = (Array.isArray(p && p.types) ? p.types : []).map((t) => String(t).toUpperCase())
      .filter((t) => ['MC', 'TF', 'FIB', 'ESSAY'].includes(t) && (topics.length || (!used.has(t) && used.add(t))));
    return { title: String((p && p.title) || '').replace(/\s+/g, ' ').trim().slice(0, 120), instructions: String((p && p.instructions) || '').trim().slice(0, 1000),
      types: [...new Set(types)], topics, bonus: !!(p && p.bonus) };
  }).filter((p) => p.types.length || p.topics.length).map((p, i) => Object.assign(p, { title: p.title || 'Part ' + ROMAN[i] }));
}
/**
 * The part of a question (q: a question, or just its type): a part chosen by its topic first, then by its type
 * (a part with no topics first, then any part that ticks the type and is not a bonus part); otherwise the last part. -1 when the exam has no parts.
 */
function partIndex(exam, q) {
  const parts = (exam.options && exam.options.parts) || [];
  if (!parts.length) return -1;
  const type = typeof q === 'string' ? q : q.type, topic = typeof q === 'string' ? '' : normTopic(q.topic);
  let i = topic ? parts.findIndex((p) => p.topics.length && p.topics.some((t) => normTopic(t) === topic) && (!p.types.length || p.types.includes(type))) : -1;
  if (i === -1) i = parts.findIndex((p) => !p.topics.length && p.types.includes(type));
  // a part that ticks this type but also has topics the question doesn't have (not a bonus part): still better than the last part
  if (i === -1) i = parts.findIndex((p) => !p.bonus && p.types.includes(type));
  return i === -1 ? parts.length - 1 : i;
}
/** Bonus question: in a bonus part (its points are extra, not in the total). */
function isBonus(exam, q) {
  const i = partIndex(exam, q);
  return i >= 0 && !!exam.options.parts[i].bonus;
}
/** The total points of these questions, without bonus questions. */
const totalOf = (exam, qs) => qs.reduce((s, q) => s + (isBonus(exam, q) ? 0 : q.points), 0);
/** Questions in part order (Part I first …), keeping their order inside each part. */
function byParts(exam, qs, shuffleSeed) {
  const parts = (exam.options && exam.options.parts) || [];
  if (!parts.length) return shuffleSeed ? seededShuffle(qs, shuffleSeed) : qs;
  const groups = parts.map(() => []);
  qs.forEach((q) => groups[partIndex(exam, q)].push(q));
  return [].concat(...groups.map((g, i) => (shuffleSeed ? seededShuffle(g, shuffleSeed + ':part' + i) : g)));
}

/** Camera software that can show a recorded video instead of the real camera (OBS Virtual Camera, ManyCam …). */
const VIRTUAL_CAMERA = /\b(obs|virtual|manycam|xsplit|snap camera|splitcam|youcam|e2esoft|vcam|webcamoid|fake|dummy|mmhmm|camtwist|nvidia broadcast|chromacam)\b/i;
const isVirtualCamera = (name) => VIRTUAL_CAMERA.test(String(name || ''));

function examOptions(raw) {
  const o = Object.assign({}, DEFAULT_OPTIONS, raw || {});
  const num = (v, d, min) => { const n = Number(v); return Number.isFinite(n) ? Math.max(min, n) : d; };
  return {
    blurGraceSeconds: num(o.blurGraceSeconds, 0, 0),
    requireMonitorCheck: o.requireMonitorCheck !== false,
    blockCopyPaste: o.blockCopyPaste !== false,
    submitGraceSeconds: num(o.submitGraceSeconds, 60, 0),
    faceGraceSeconds: num(o.faceGraceSeconds, 3, 1),
    cameraWarnings: Math.min(10, Math.round(num(o.cameraWarnings, 1, 0))),
    focusWarnings: Math.min(10, Math.round(num(o.focusWarnings, 0, 0))),
    focusRecordOnly: o.focusRecordOnly === true,
    typePicks: (Array.isArray(o.typePicks) ? o.typePicks : [])
      .map((t) => ({ type: String((t && t.type) || '').toUpperCase(), count: Math.round(Number(t && t.count) || 0) }))
      .filter((t, i, a) => ['MC', 'TF', 'FIB', 'ESSAY'].includes(t.type) && t.count > 0 && a.findIndex((u) => u.type === t.type) === i),
    pointsRule: pointsRule(o.pointsRule),
    phoneDetection: o.phoneDetection !== false,
    headDetection: o.headDetection !== false,
    cameraSnapshots: o.cameraSnapshots !== false,
    randomSnapshots: o.randomSnapshots === true,
    snapshotsPerHour: Math.min(30, Math.max(1, Math.round(num(o.snapshotsPerHour, 6, 1)))),
    openCountdown: o.openCountdown !== false,
    timeWarnings: (Array.isArray(o.timeWarnings) ? o.timeWarnings : String(o.timeWarnings || '').split(/[,;\s]+/))
      .map(Number).filter((n) => n > 0).sort((a, b) => b - a),
    reconnectSeconds: Math.round(num(o.reconnectSeconds, 60, 0)),
    maxReconnects: Math.round(num(o.maxReconnects, 3, 0)),
    showRank: o.showRank !== false,
    showBreakdown: o.showBreakdown !== false,
    offlineMode: o.offlineMode === true,
    keepGoingOffline: o.keepGoingOffline !== false,
    offlineSubmitMinutes: Math.min(24 * 60, Math.round(num(o.offlineSubmitMinutes, 60, 0))),
    securityLevel: ['PRACTICE', 'STANDARD', 'STRICT'].includes(o.securityLevel) ? o.securityLevel : 'CUSTOM',
    requireSEB: o.requireSEB === true && o.offlineMode !== true, // an offline exam can't be checked for Safe Exam Browser
    requireFullscreen: o.requireFullscreen === true,
    handsCamera: o.handsCamera === true,
    faceChecks: o.faceChecks !== false,
    blockVirtualCamera: o.blockVirtualCamera === true,
    audioClips: o.audioClips === true && o.offlineMode !== true, // not for exams taken from a downloaded copy
    audioMinutes: Math.min(5, Math.max(1, Math.round(num(o.audioMinutes, 2, 1)))),
    paperMode: o.paperMode === true,
    paperWorkSpace: ['none', 'quarter', 'half', 'full'].includes(o.paperWorkSpace) ? o.paperWorkSpace : 'half',
    paperEssaySpace: ['quarter', 'half', 'full'].includes(o.paperEssaySpace) ? o.paperEssaySpace : 'half',
    paperSets: (() => { const n = Math.round(Number(o.paperSets) || 0); return n >= 2 ? Math.min(10, n) : 0; })(),
    paperHideSet: o.paperHideSet === true,
    paperTwoSided: o.paperTwoSided === true,
    paperFormat: o.paperFormat === 'compact' ? 'compact' : 'standard',
    paperPhoto: o.paperPhoto !== false,
    paperFlagLeave: o.paperFlagLeave !== false,
    paperStationOnly: o.paperStationOnly === true,
    paperKeyinMinutes: Math.max(0, Math.min(180, Math.round(Number(o.paperKeyinMinutes) || 0))),
    paperTypeEssays: o.paperTypeEssays === true,
    paperScan: o.paperScan !== false,
    parts: normParts(o.parts),
  };
}

const ptsVal = (v) => { const n = Math.round(Number(v) * 100) / 100; return Number.isFinite(n) && n > 0 ? Math.min(1000, n) : null; };

/** Optional points override: OFF (bank points), ALL (same for every question), TYPE or TOPIC (per type/topic; blank = bank points). */
function pointsRule(raw) {
  const r = raw && typeof raw === 'object' ? raw : {};
  const mode = ['ALL', 'TYPE', 'TOPIC'].includes(String(r.mode).toUpperCase()) ? String(r.mode).toUpperCase() : 'OFF';
  const byType = {}, byTopic = {};
  Object.entries(r.byType && typeof r.byType === 'object' ? r.byType : {}).forEach(([k, v]) => {
    const t = String(k).toUpperCase(), n = ptsVal(v);
    if (['MC', 'TF', 'FIB', 'ESSAY'].includes(t) && n) byType[t] = n;
  });
  Object.entries(r.byTopic && typeof r.byTopic === 'object' ? r.byTopic : {}).slice(0, 300).forEach(([k, v]) => {
    const t = String(k).trim().slice(0, 200), n = ptsVal(v);
    if (t && n) byTopic[t] = n;
  });
  return { mode, all: ptsVal(r.all) || 1, byType, byTopic };
}

/** The exam's questions with the exam's points override applied (the bank is not changed). */
function applyPoints(exam, pool) {
  const r = exam.options && exam.options.pointsRule;
  if (!r || r.mode === 'OFF') return pool;
  const topics = new Map(Object.entries(r.byTopic).map(([k, v]) => [normTopic(k), v]));
  return pool.map((q) => {
    const p = r.mode === 'ALL' ? r.all : r.mode === 'TYPE' ? r.byType[q.type] : topics.get(normTopic(q.topic));
    return p ? Object.assign({}, q, { points: p }) : q;
  });
}

/**
 * The student's rank among everyone who submitted this exam (each student's latest submitted attempt, by percent;
 * equal percents share a rank). q(sql, params) runs a query. Returns null when the student has no submitted attempt.
 */
async function rankOf(q, examId, studentId) {
  const r = (await q(`WITH last AS (
      SELECT DISTINCT ON (student_id) student_id, percent FROM attempts
       WHERE exam_id = $1 AND status = 'SUBMITTED' ORDER BY student_id, submitted_at DESC)
    SELECT (SELECT percent FROM last WHERE student_id = $2) AS mine, (SELECT count(*)::int FROM last) AS total,
           (SELECT count(*)::int FROM last WHERE percent > (SELECT percent FROM last WHERE student_id = $2)) AS above,
           (SELECT count(*)::int FROM last WHERE percent = (SELECT percent FROM last WHERE student_id = $2)) AS same,
           (SELECT count(*)::int FROM attempts WHERE exam_id = $1 AND (status = 'IN_PROGRESS' OR (status = 'SUBMITTED' AND pending_essays > 0))) AS open_count`,
    [examId, studentId])).rows[0];
  if (!r || r.mine === null || r.mine === undefined) return null;
  const all = (await q(`SELECT DISTINCT ON (student_id) percent FROM attempts WHERE exam_id = $1 AND status = 'SUBMITTED' ORDER BY student_id, submitted_at DESC`, [examId])).rows
    .map((x) => Number(x.percent) || 0).sort((a, b) => a - b);
  const n = all.length, mean = all.reduce((t, v) => t + v, 0) / n;
  const median = n % 2 ? all[(n - 1) / 2] : (all[n / 2 - 1] + all[n / 2]) / 2;
  const sd = Math.sqrt(all.reduce((t, v) => t + (v - mean) * (v - mean), 0) / n);
  const below = all.filter((v) => v < Number(r.mine)).length;
  const r2 = (v) => Math.round(v * 100) / 100;
  return { rank: r.above + 1, total: r.total, tied: r.same > 1, pending: r.open_count > 0,
    mean: r2(mean), median: r2(median), sd: r2(sd), percentile: r2((below + 0.5 * r.same) / n * 100) };
}

/** Exam row from the database → the settings the rules below use. */
function examConfig(row) {
  const displayMode = row.display_mode === 'ONE' ? 'ONE' : 'ALL';
  let questionSeconds = displayMode === 'ONE' ? Math.max(0, Number(row.question_seconds) || 0) : 0;
  let allowBack = displayMode === 'ONE' ? row.allow_back !== false : true;
  if (questionSeconds > 0) allowBack = false;
  return {
    id: row.id,
    teacherId: row.teacher_id,
    bankOwner: row.bank_owner || row.teacher_id, // a shared (linked) copy uses the author's question bank
    sharedFrom: row.shared_from || null,
    groupId: row.shared_from || row.id,          // the author's exam: papers are dealt across all its sections
    classId: row.class_id,
    title: row.title,
    instructions: row.instructions || '',
    questionIds: Array.isArray(row.question_ids) ? row.question_ids : [],
    start: row.start_at ? new Date(row.start_at) : null,
    end: row.end_at ? new Date(row.end_at) : null,
    limitMin: Math.max(0, Number(row.time_limit_min) || 0),
    shuffleQuestions: !!row.shuffle_q,
    shuffleChoices: !!row.shuffle_c,
    showScore: row.show_score !== false,
    displayMode,
    allowBack,
    questionSeconds,
    pickCount: Math.max(0, Number(row.pick_count) || 0),
    topicCounts: (Array.isArray(row.topic_counts) ? row.topic_counts : [])
      .map((t) => ({ topic: String(t.topic || '').trim(), count: Math.round(Number(t.count) || 0), group: t.group === true, type: ['MC', 'TF', 'FIB', 'ESSAY'].includes(t.type) ? t.type : null }))
      .filter((t) => t.topic && t.count > 0),
    faceMode: ['START', 'ALWAYS'].includes(row.face_mode) ? row.face_mode : 'OFF',
    cameraPreview: row.camera_preview !== false,
    allowedDevices: ['TABLET', 'ANY'].includes(row.allowed_devices) ? row.allowed_devices : 'COMPUTER',
    password: row.password || '',
    options: examOptions(row.options),
    get typePicks() { return this.options.typePicks; }, // used together with topicCounts: per topic first, then per type from the rest
    published: !!row.published,
  };
}

/** Question row from the database → plain object. */
function questionFromRow(r) {
  return {
    id: r.id,
    code: r.code,
    type: r.type,
    text: r.text,
    choices: Array.isArray(r.choices) ? r.choices.map(String) : [],
    answer: r.answer == null ? '' : String(r.answer),
    points: Number(r.points) > 0 ? Number(r.points) : 1,
    topic: r.topic || '',
    imageId: r.image_id || null,
    imageUrl: r.image_url || null,
    blankPoints: blankPointsOf(r.blank_points),
  };
}
/** Points per blank as stored (a list of positive numbers), or null. */
function blankPointsOf(v) {
  if (!Array.isArray(v) || v.length < 2) return null;
  const a = v.map(Number);
  return a.every((n) => Number.isFinite(n) && n > 0) ? a.map((n) => Math.round(n * 100) / 100) : null;
}
/**
 * The weight of each blank of a question with n blanks: its own points per blank when they match the number of blanks,
 * else an equal share. Scaled so they add up to the question's points (the exam's points override may change those).
 */
function blankWeights(q, n) {
  const bp = blankPointsOf(q.blankPoints);
  if (!bp || bp.length !== n) return Array(n).fill(q.points / n);
  const sum = bp.reduce((s, x) => s + x, 0);
  return bp.map((x) => q.points * x / sum);
}

function windowStatus(exam, now) {
  if (exam.start && now < exam.start) return 'NOT_YET_OPEN';
  if (exam.end && now > exam.end) return 'CLOSED';
  return 'OPEN';
}

// ───────── Validation & grading ─────────

function normText(v) {
  return String(v === undefined || v === null ? '' : v).trim().toLowerCase().replace(/\s+/g, ' ').replace(/[.!?]+$/, '');
}

function parseTF(v) {
  if (v === true || v === false) return v;
  const s = String(v).trim().toLowerCase();
  if (['true', 't', 'yes', 'y', '1'].includes(s)) return true;
  if (['false', 'f', 'no', 'n', '0'].includes(s)) return false;
  return null;
}

function letter(i) { return String.fromCharCode(65 + i); }

function mcCorrectIndex(q) {
  const ans = String(q.answer).trim();
  if (/^[A-Za-z]$/.test(ans)) { const i = ans.toUpperCase().charCodeAt(0) - 65; return i < q.choices.length ? i : -1; }
  const n = normText(ans);
  return q.choices.findIndex((c) => normText(c) === n);
}

function normType(t) {
  const s = String(t || '').toUpperCase().replace(/[^A-Z]/g, '');
  if (['MC', 'MCQ', 'MULTIPLECHOICE'].includes(s)) return 'MC';
  if (['TF', 'TRUEFALSE', 'TRUEORFALSE'].includes(s)) return 'TF';
  if (['FIB', 'FILLINTHEBLANK', 'FILLINTHEBLANKS', 'BLANK', 'IDENTIFICATION'].includes(s)) return 'FIB';
  if (['ESSAY', 'SHORTESSAY'].includes(s)) return 'ESSAY';
  return '';
}

function validateQuestion(q) {
  const p = [];
  if (!['MC', 'TF', 'FIB', 'ESSAY'].includes(q.type)) p.push('choose a question type');
  if (!String(q.text || '').trim()) p.push('the question text is empty');
  if (q.type === 'MC') {
    if ((q.choices || []).filter((c) => String(c).trim()).length < 2) p.push('add at least 2 choices');
    else if (mcCorrectIndex(q) < 0) p.push('mark the correct choice');
  }
  if (q.type === 'TF' && parseTF(q.answer) === null) p.push('the answer must be True or False');
  if (q.type === 'FIB' && !String(q.answer || '').trim()) p.push('enter at least one accepted answer');
  else if (q.type === 'FIB' && blankCount(q.text) > 1) {
    const n = blankCount(q.text), keys = blankKeys(q.answer, n);
    if (keys.length !== n || keys.some((k) => !k)) p.push('the question has ' + n + ' blanks: give the accepted answers for each blank, in order, separated by ; (e.g. 120 ± 1% ; 5 ± 1%)');
    const bp = blankPointsOf(q.blankPoints);
    if (bp && bp.length !== n) p.push('the points per blank (' + bp.join(' ; ') + ') must have one number for each of the ' + n + ' blanks');
  }
  return p;
}

// ───────── Fill in the blank with several blanks ─────────
// The question text has several ____ ; the answer key has one entry per blank, separated by ";" (each entry may have
// alternatives with "|", number ranges, etc.). The student's answer is a JSON list, one value per blank.
// Each correct blank earns an equal share of the points.

/** How many blanks (3 or more underscores) the question text has. */
const blankCount = (text) => (String(text || '').match(/_{3,}/g) || []).length;
/** The answer key per blank (only split when the question has several blanks, so a ";" in a one-blank answer stays). */
const blankKeys = (answer, n) => (n > 1 ? String(answer || '').split(';').map((s) => s.trim()) : [String(answer || '')]);
/** The student's values per blank. */
function blankValues(raw, n) {
  if (n < 2) return [raw];
  try { const a = JSON.parse(raw); if (Array.isArray(a)) return Array.from({ length: n }, (_, i) => (a[i] === undefined || a[i] === null ? '' : String(a[i]))); } catch (e) { /* not a list */ }
  return [String(raw || '')].concat(Array(n - 1).fill(''));
}

// ───────── Fill in the blank: number ranges, units, close spellings ─────────

const NUM = '[+-]?(?:\\d+(?:\\.\\d*)?|\\.\\d+)(?:[eE][+-]?\\d+)?';
const cleanNum = (s) => String(s).trim().replace(/[−–—]/g, (c) => (c === '−' ? '-' : c)).replace(/(\d),(?=\d{3}(?!\d))/g, '$1');
const cleanUnit = (u) => String(u || '').trim().replace(/\.$/, '').replace(/\s+/g, '');

/** "122.5 V" → { value: 122.5, unit: 'V' }; null when the text doesn't start with a number. */
function parseNumber(s) {
  const m = new RegExp('^(' + NUM + ')\\s*(.*)$').exec(cleanNum(s));
  if (!m) return null;
  const value = Number(m[1]);
  return Number.isFinite(value) ? { value, unit: cleanUnit(m[2]) } : null;
}

/**
 * A numeric accepted answer: "122.1..122.9 V", "122.1-122.9", "122.1 to 122.9", "122.5 ± 0.4", "122.5 +- 0.5%", or a plain
 * number "0.7788" (exact value, so ".7788" and "0.77880" also count). null when the entry is text.
 */
function numericSpec(entry) {
  const t = cleanNum(entry);
  let m = new RegExp('^(' + NUM + ')\\s*(?:\\.\\.|to|–|—|-)\\s*(' + NUM + ')\\s*([^\\d\\s].*)?$', 'i').exec(t);
  if (m && Number(m[1]) <= Number(m[2])) return { lo: Number(m[1]), hi: Number(m[2]), unit: cleanUnit(m[3]) };
  m = new RegExp('^(' + NUM + ')\\s*(?:±|\\+-|\\+/-)\\s*(' + NUM + ')\\s*(%)?\\s*(.*)$').exec(t);
  if (m) {
    const c = Number(m[1]), d = Math.abs(Number(m[2])) * (m[3] ? Math.abs(c) / 100 : 1);
    return { lo: c - d, hi: c + d, unit: cleanUnit(m[4]) };
  }
  const n = parseNumber(t);
  if (n && /^[^\d]*$/.test(n.unit) && !/^[-–—]/.test(n.unit)) return { lo: n.value, hi: n.value, unit: n.unit };
  return null;
}

const inRange = (v, sp) => { const eps = 1e-9 * Math.max(1, Math.abs(sp.lo), Math.abs(sp.hi)); return v >= sp.lo - eps && v <= sp.hi + eps; };

/** Edit distance with swapped neighbours counting as one (Damerau, optimal string alignment). */
function editDistance(a, b) {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i].concat(Array(b.length).fill(0)));
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
    }
  }
  return d[a.length][b.length];
}

/** True when `given` looks like a misspelling of `expected` (1 letter off; 2 for 8+ letters). Not for short words or numbers. */
function closeSpelling(given, expected) {
  const a = normText(given), b = normText(expected);
  if (a === b || b.length < 4 || /\d/.test(b) || /\d/.test(a) || Math.abs(a.length - b.length) > 2) return false;
  return editDistance(a, b) <= (b.length >= 8 ? 2 : 1);
}

/** Grades a fill-in-the-blank answer. Returns { correct, note } where note is for the teacher only. */
function gradeFib(answerKey, value) {
  const entries = String(answerKey).split('|').map((s) => s.trim()).filter(Boolean);
  const given = String(value).trim();
  if (!given) return { correct: false, note: '' };
  if (entries.some((e) => normText(e) === normText(given))) return { correct: true, note: '' };
  const n = parseNumber(given);
  if (n) {
    for (const e of entries) {
      const sp = numericSpec(e);
      if (!sp || !inRange(n.value, sp)) continue;
      const diff = sp.unit && n.unit && sp.unit.toLowerCase() !== n.unit.toLowerCase();
      return { correct: true, note: diff ? 'Different unit: the student wrote "' + n.unit + '", the answer key uses "' + sp.unit + '".' : '' };
    }
  }
  if (n) {
    // just outside: within one more range width (a plain number: within 1%) → flag for the teacher
    for (const e of entries) {
      const sp = numericSpec(e);
      if (!sp) continue;
      const w = sp.hi > sp.lo ? (sp.hi - sp.lo) / 2 : Math.abs(sp.lo) * 0.01;
      if (w > 0 && n.value >= sp.lo - w && n.value <= sp.hi + w) {
        return { correct: false, note: 'Close number: ' + given + ' is just outside the answer key (' + e + '). Give the points if you accept it.' };
      }
    }
  }
  const near = entries.find((e) => !numericSpec(e) && closeSpelling(given, e));
  return { correct: false, note: near ? 'Close spelling: "' + given + '" is close to "' + near + '". Give the points if you accept it.' : '' };
}

function gradeQuestion(q, raw) {
  const value = raw === undefined || raw === null ? '' : String(raw).slice(0, 20000);
  const out = { correct: false, points: 0, pending: false, studentText: value, correctText: '', note: '' };
  if (q.type === 'MC') {
    const ci = mcCorrectIndex(q);
    out.correctText = ci >= 0 ? letter(ci) + '. ' + q.choices[ci] : String(q.answer);
    if (value !== '' && /^\d+$/.test(value) && q.choices[Number(value)] !== undefined) {
      const idx = Number(value);
      out.studentText = letter(idx) + '. ' + q.choices[idx];
      out.correct = idx === ci;
    } else out.studentText = '';
  } else if (q.type === 'TF') {
    const expected = parseTF(q.answer), given = parseTF(value);
    out.correctText = expected === null ? String(q.answer) : (expected ? 'True' : 'False');
    out.studentText = given === null ? '' : (given ? 'True' : 'False');
    out.correct = given !== null && given === expected;
  } else if (q.type === 'FIB' && blankCount(q.text) > 1) {
    const n = blankCount(q.text), keys = blankKeys(q.answer, n), vals = blankValues(value, n);
    const res = keys.slice(0, n).concat(Array(Math.max(0, n - keys.length)).fill('')).map((k, i) => gradeFib(k, vals[i]));
    const right = res.filter((r) => r.correct).length, w = blankWeights(q, n);
    out.correct = right === n;
    out.points = Math.round(res.reduce((s, r, i) => s + (r.correct ? w[i] : 0), 0) * 100) / 100;
    out.studentText = vals.every((v) => !String(v).trim()) ? '' : vals.map((v, i) => '(' + (i + 1) + ') ' + (String(v).trim() || '—') + (res[i].correct ? ' ✓' : ' ✗')).join('   ');
    out.correctText = keys.map((k, i) => '(' + (i + 1) + ') ' + k.split('|').map((s) => s.trim()).filter(Boolean).join(' / ')).join('   ');
    out.note = res.map((r, i) => (r.note ? 'Blank ' + (i + 1) + ': ' + r.note : '')).filter(Boolean).join(' ');
  } else if (q.type === 'FIB') {
    out.correctText = String(q.answer).split('|').map((s) => s.trim()).filter(Boolean).join(' / ');
    Object.assign(out, gradeFib(q.answer, value));
  } else {
    out.pending = true;
    out.correctText = String(q.answer || '');
  }
  if (out.correct) out.points = q.points;
  return out;
}

// ───────── Random sets & shuffling ─────────

function seededShuffle(arr, seedStr) {
  seedStr = String(seedStr);
  let h = 1779033703 ^ seedStr.length;
  for (let i = 0; i < seedStr.length; i++) { h = Math.imul(h ^ seedStr.charCodeAt(i), 3432918353); h = (h << 13) | (h >>> 19); }
  let a = h >>> 0;
  const rand = () => {
    a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const out = arr.slice();
  for (let i = out.length - 1; i > 0; i--) { const j = Math.floor(rand() * (i + 1)); const tmp = out[i]; out[i] = out[j]; out[j] = tmp; }
  return out;
}

const normTopic = (t) => String(t || '').trim().toLowerCase().replace(/\s+/g, ' ');

/**
 * A topic without its part label: "Long Transmission Lines P1", "P2 - Medium Lines", "Long Lines (Part 3)" →
 * "Long Transmission Lines", "Medium Lines", "Long Lines". Used when the teacher combines the parts of a topic.
 * The same function is in public/assets/teacher.js (keep them alike).
 */
function topicBase(t) {
  return String(t || '').replace(/(^|[\s\-–—:(,/])(?:p|part|pt)\.?\s*\d+[a-z]?\)?(?=$|[\s\-–—:),/])/gi, ' ')
    .replace(/[\s\-–—:(),/]+$/g, '').replace(/^[\s\-–—:(),/]+/g, '').replace(/\(\s*\)/g, '').replace(/\s+/g, ' ').replace(/\s+([:,])/g, '$1').trim() || String(t || '').trim();
}
/** Does a question's topic belong to this per-topic pick? (group: all parts of the topic together) */
const topicMatches = (tc, topic) => (tc.group ? normTopic(topicBase(topic)) === normTopic(topicBase(tc.topic)) : normTopic(topic) === normTopic(tc.topic));

/**
 * The questions of one set, in bank order. order(list, key) puts each pick's candidates in the order they are taken
 * (a seeded shuffle for an attempt; least-used first for paper exams).
 */
function pickSet(exam, pool, order) {
  if (exam.topicCounts.length || (exam.typePicks && exam.typePicks.length)) {
    const picked = new Set();
    exam.topicCounts.forEach((tc) => {
      const inTopic = pool.filter((q) => topicMatches(tc, q.topic) && (!tc.type || q.type === tc.type) && !picked.has(q.id));
      order(inTopic, ':pick:' + normTopic(tc.topic) + (tc.type ? ':' + tc.type : '')).slice(0, tc.count).forEach((q) => picked.add(q.id));
    });
    (exam.typePicks || []).forEach((tp) => {
      const rest = pool.filter((q) => q.type === tp.type && !picked.has(q.id));
      order(rest, ':pick:' + tp.type).slice(0, tp.count).forEach((q) => picked.add(q.id));
    });
    return pool.filter((q) => picked.has(q.id));
  }
  if (exam.pickCount > 0 && exam.pickCount < pool.length) {
    const picked = new Set(order(pool, ':pick').slice(0, exam.pickCount).map((q) => q.id));
    return pool.filter((q) => picked.has(q.id));
  }
  return pool;
}

/** The questions one attempt gets (random set per student if configured), fixed per attempt. */
function attemptQuestions(exam, pool, attemptId) {
  const qs = pickSet(exam, pool, (list, key) => seededShuffle(list, attemptId + key));
  return byParts(exam, qs, exam.shuffleQuestions ? String(attemptId) : null);
}

/**
 * Paper exams: the question set of a new paper. Like dealing cards across every section of the exam: each pick takes the
 * question versions given least often so far (usage: Map id → papers that have it, over the whole group), ties broken at
 * random, so no two students get the same version until the versions run out. A set already given (seen: Set of set
 * keys) is avoided when possible. Returns { questions (paper order), key }.
 */
function dealPaper(exam, pool, usage, seen, paperId) {
  let best = null;
  for (let tryNo = 0; tryNo < 12; tryNo++) {
    const qs = pickSet(exam, pool, (list, key) => seededShuffle(list, paperId + ':' + tryNo + key)
      .map((q, i) => [q, i]).sort((a, b) => ((usage.get(a[0].id) || 0) - (usage.get(b[0].id) || 0)) || a[1] - b[1]).map((x) => x[0]));
    const key = qs.map((q) => q.id).sort().join(',');
    best = { qs, key };
    if (!seen.has(key)) break;
  }
  best.qs.forEach((q) => usage.set(q.id, (usage.get(q.id) || 0) + 1));
  seen.add(best.key);
  return { questions: byParts(exam, best.qs, exam.shuffleQuestions ? String(paperId) : null), key: require('crypto').createHash('sha256').update(best.key).digest('hex').slice(0, 16) };
}

/**
 * How many papers can be made before a question version is repeated: the smallest of (versions ÷ count) over the
 * picks. Infinity when every paper has the same questions (no random set).
 */
function paperCapacity(exam, pool) {
  const caps = [];
  exam.topicCounts.forEach((tc) => {
    const n = pool.filter((q) => topicMatches(tc, q.topic) && (!tc.type || q.type === tc.type)).length;
    if (tc.count > 0 && tc.count < n) caps.push(Math.floor(n / tc.count));
  });
  (exam.typePicks || []).forEach((tp) => {
    const n = pool.filter((q) => q.type === tp.type).length;
    if (tp.count > 0 && tp.count < n) caps.push(Math.floor(n / tp.count));
  });
  if (!exam.topicCounts.length && !(exam.typePicks || []).length && exam.pickCount > 0 && exam.pickCount < pool.length) caps.push(Math.floor(pool.length / exam.pickCount));
  return caps.length ? Math.min(...caps) : Infinity;
}

/** What students are told about the question set. */
function setSummary(exam, pool) {
  const sum = (a) => a.reduce((x, y) => x + y, 0);
  const samePoints = (qs) => qs.length > 0 && qs.every((q) => q.points === qs[0].points);
  if (exam.topicCounts.length || (exam.typePicks && exam.typePicks.length)) {
    const sample = attemptQuestions(Object.assign({}, exam, { shuffleQuestions: false }), pool, 'summary');
    // points are the same for every student when each rule picks from questions of equal points (or takes them all)
    const rules = exam.topicCounts.map((tc) => pool.filter((q) => topicMatches(tc, q.topic) && (!tc.type || q.type === tc.type)))
      .concat((exam.typePicks || []).map((tp) => pool.filter((q) => q.type === tp.type)));
    const fixed = rules.every((c) => samePoints(c) || c.length === 0);
    // the mix of types is the same for every student unless a topic pick takes "any type" from a topic with several types
    const typesFixed = exam.topicCounts.every((tc) => tc.type || new Set(pool.filter((q) => topicMatches(tc, q.topic)).map((q) => q.type)).size <= 1);
    const typeCounts = {};
    if (typesFixed) sample.forEach((q) => { typeCounts[q.type] = (typeCounts[q.type] || 0) + 1; });
    const breakdown = exam.topicCounts.map((tc) => {
      const inTopic = pool.filter((q) => topicMatches(tc, q.topic) && (!tc.type || q.type === tc.type));
      return { topic: tc.topic, type: tc.type || null, count: Math.min(tc.count, inTopic.length), available: inTopic.length };
    });
    return { count: sample.length, poolSize: pool.length, totalPoints: fixed ? totalOf(exam, sample) : null,
      typeCounts: typesFixed ? typeCounts : null, topicBreakdown: breakdown.length ? breakdown : null };
  }
  if (exam.pickCount > 0 && exam.pickCount < pool.length) {
    return { count: exam.pickCount, poolSize: pool.length, totalPoints: samePoints(pool) ? exam.pickCount * pool[0].points : null, typeCounts: null, topicBreakdown: null };
  }
  const typeCounts = {};
  pool.forEach((q) => { typeCounts[q.type] = (typeCounts[q.type] || 0) + 1; });
  return { count: pool.length, poolSize: null, totalPoints: totalOf(exam, pool), typeCounts, topicBreakdown: null };
}

/** Question as sent to a student: no answers. */
function publicQuestion(q, exam, attemptId) {
  const out = { id: q.id, type: q.type, text: q.text, points: q.points };
  if (q.type === 'FIB' && blankPointsOf(q.blankPoints) && blankCount(q.text) > 1) {
    const w = blankWeights(q, blankCount(q.text));
    if (w.some((x) => Math.abs(x - w[0]) > 1e-9)) out.blankPoints = w.map((x) => Math.round(x * 100) / 100);
  }
  const part = partIndex(exam, q);
  if (part >= 0) { out.part = part; if (exam.options.parts[part].bonus) out.bonus = true; }
  if (q.type === 'MC') {
    let choices = q.choices.map((t, i) => ({ key: String(i), text: t }));
    if (exam.shuffleChoices) choices = seededShuffle(choices, attemptId + ':' + q.id);
    out.choices = choices;
  }
  if (q.imageId) out.image = { src: '/api/attempt/' + attemptId + '/image/' + q.id };
  else if (q.imageUrl) out.image = { src: externalImageUrl(q.imageUrl) };
  return out;
}

// ───────── Pictures ─────────

function driveFileId(v) {
  const s = String(v || '').trim();
  const m = s.match(/drive\.google\.com\/(?:file\/d\/|open\?(?:[^#]*&)?id=|uc\?(?:[^#]*&)?id=|thumbnail\?(?:[^#]*&)?id=)([\w-]{20,})/) ||
    s.match(/googleusercontent\.com\/d\/([\w-]{20,})/);
  return m ? m[1] : null;
}

/** A link students' browsers can load. Drive (shared publicly) and Dropbox links are converted. */
function externalImageUrl(v) {
  const s = String(v || '').trim();
  if (!/^https?:\/\/[^\s]+$/i.test(s)) return null;
  const drive = driveFileId(s);
  if (drive) return 'https://drive.google.com/thumbnail?id=' + drive + '&sz=w2000';
  if (/^https?:\/\/([\w-]+\.)*dropbox\.com\//i.test(s)) {
    let u = s.replace(/([?&])dl=[01]/, '$1raw=1');
    if (!/[?&]raw=1/.test(u)) u += (u.includes('?') ? '&' : '?') + 'raw=1';
    return u;
  }
  return s;
}

// ───────── Devices ─────────

function deviceOf(env) {
  const ua = String((env && env.userAgent) || '');
  const d = String((env && env.device) || '');
  // The exam page checks the hardware (touch-only screen and its size), which "desktop site" mode can't hide.
  if (d === 'phone') return 'phone';
  if (/iPhone|iPod|Windows Phone/i.test(ua) || (/Android/i.test(ua) && /Mobile/i.test(ua))) return 'phone';
  if (d === 'tablet') return d;
  if (/iPad|Tablet/i.test(ua) || /Android/i.test(ua)) return 'tablet';
  return 'computer';
}

function deviceAllowed(allowed, device) {
  if (allowed === 'ANY') return true;
  if (allowed === 'TABLET') return device === 'computer' || device === 'tablet';
  return device === 'computer';
}

/**
 * Credits to publish an exam: 1 for every `perMin` minutes of time limit, rounded up (at least 1).
 * Exams without a time limit and paper exams cost 1. perMin 0 = always 1 credit per exam.
 * Mirrored in public/assets/teacher.js (examCost).
 */
function examCost(limitMin, paper, perMin) {
  const m = Number(limitMin) || 0, p = Number(perMin) || 0;
  if (paper || m <= 0 || p <= 0) return 1;
  return Math.max(1, Math.ceil(m / p - 1e-9));
}

module.exports = {
  examCost,
  FOCUS_EVENTS, isVirtualCamera,
  STATUS, VIOLATION_LABELS, WARNABLE_EVENTS, PING_SLACK_MS, MAX_IMAGE_BYTES, DEFAULT_OPTIONS,
  examOptions, examConfig, questionFromRow, windowStatus,
  normText, parseTF, mcCorrectIndex, normType, validateQuestion, gradeQuestion,
  blankPointsOf, blankWeights, seededShuffle, attemptQuestions, pickSet, dealPaper, blankKeysOf: blankKeys, paperCapacity, partIndex, byParts, normParts, isBonus, totalOf, setSummary, rankOf, blankCount, blankKeys, gradeFib, numericSpec, parseNumber, closeSpelling, applyPoints, pointsRule, publicQuestion, normTopic, topicBase, topicMatches,
  driveFileId, externalImageUrl, deviceOf, deviceAllowed,
};
