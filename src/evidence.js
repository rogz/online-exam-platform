'use strict';
/**
 * "Download pictures and sound": one .zip with a folder per student holding their camera snapshots, microphone clips
 * and a page (index.html) that shows them in order with the exam's events. Opens on any computer without internet.
 */
const db = require('./db');
const snapshots = require('./snapshots');
const { zip } = require('./xlsx');
const { getSettings, fmtDate } = require('./settings');

const EXT = { 'image/jpeg': 'jpg', 'audio/webm': 'webm', 'audio/ogg': 'ogg', 'audio/mp4': 'm4a' };
const esc = (s) => String(s === null || s === undefined ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const safeName = (s) => String(s || '').replace(/[\\/:*?"<>|\u0000-\u001f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80) || 'student';

/** hh-mm-ss in the site's time zone (for file names). */
function clock(d, tz) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: tz, hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false })
    .formatToParts(new Date(d)).map((x) => [x.type, x.value]));
  return (p.hour === '24' ? '00' : p.hour) + '-' + p.minute + '-' + p.second;
}

const label = (r) => r.kind === 'audio' ? (r.event === 'SOUND' ? 'Sound clip (talking or noise)' : 'Sound clip (random)')
  : r.kind === 'random' ? 'Random check' : 'Camera: ' + r.event;

const PAGE_CSS = 'body{font:15px/1.45 system-ui,Segoe UI,Arial,sans-serif;margin:24px;color:#1d2733}h1{font-size:22px;margin:0 0 4px}'
  + '.muted{color:#5f6b78}table{border-collapse:collapse;margin:10px 0 20px}td,th{border:1px solid #d6dde4;padding:5px 9px;text-align:left;vertical-align:top}'
  + '.item{display:inline-block;margin:0 12px 14px 0;vertical-align:top;border:1px solid #d6dde4;border-radius:6px;padding:8px;width:340px}'
  + '.item img{width:100%;display:block;border-radius:4px}.item audio{width:100%}.item b{display:block;margin-top:4px}';

/** Files for one attempt, placed under `dir` ('' or 'Folder/'). Returns { files, pictures, clips }. */
async function attemptFiles(exam, a, dir, tz) {
  const rows = await db.many('SELECT * FROM attempt_snapshots WHERE attempt_id = $1 ORDER BY at', [a.id]);
  const events = await db.many('SELECT event, detail, at FROM violations WHERE attempt_id = $1 ORDER BY at', [a.id]);
  const files = [], items = [];
  let n = 0;
  for (const r of rows) {
    const bytes = await snapshots.read(r);
    if (!bytes) continue;
    n++;
    const name = String(n).padStart(2, '0') + ' ' + clock(r.at, tz) + ' ' + (r.kind === 'audio' ? 'sound-' + (r.event === 'SOUND' ? 'noise' : 'random') : r.kind === 'random' ? 'random-check' : r.event.toLowerCase().replace(/_/g, '-'))
      + '.' + (EXT[r.mime] || 'bin');
    files.push({ name: dir + name, data: bytes });
    items.push({ name, r });
  }
  const pictures = items.filter((i) => i.r.kind !== 'audio').length, clips = items.length - pictures;
  const page = `<!doctype html><html><head><meta charset="utf-8"><title>${esc(a.student_name)} — ${esc(exam.title)}</title><style>${PAGE_CSS}</style></head><body>
<h1>${esc(a.student_name)}</h1><div class="muted">${esc(a.student_no || a.student_email || '')} · ${esc(exam.title)}</div>
<table><tr><th>Status</th><td>${esc(a.status)}${a.void_reason ? ': ' + esc(a.void_reason) : ''}</td></tr>
<tr><th>Score</th><td>${a.score === null || a.score === undefined ? '—' : esc(a.score) + ' / ' + esc(a.max_score) + ' (' + esc(a.percent) + '%)'}</td></tr>
<tr><th>Started</th><td>${esc(fmtDate(a.started_at, tz))}</td></tr><tr><th>Submitted</th><td>${a.submitted_at ? esc(fmtDate(a.submitted_at, tz)) : '—'}</td></tr>
<tr><th>Saved</th><td>${pictures} picture${pictures === 1 ? '' : 's'}, ${clips} sound clip${clips === 1 ? '' : 's'}</td></tr></table>
${items.length ? '<h2>Pictures and sound</h2>' + items.map((i) => `<div class="item">${i.r.kind === 'audio'
    ? `<audio controls preload="none" src="${esc(encodeURI(i.name))}"></audio>` : `<a href="${esc(encodeURI(i.name))}"><img src="${esc(encodeURI(i.name))}" alt=""></a>`}
<b>${esc(label(i.r))}</b><span class="muted">${esc(fmtDate(i.r.at, tz))}${i.r.secs ? ' · ' + Math.round(i.r.secs) + ' s' : ''}</span></div>`).join('\n') : '<p class="muted">No pictures or sound were saved.</p>'}
<h2>Events</h2>${events.length ? '<table><tr><th>Time</th><th>Event</th><th>Details</th></tr>' + events.map((e) => `<tr><td>${esc(fmtDate(e.at, tz))}</td><td>${esc(e.event)}</td><td>${esc(e.detail)}</td></tr>`).join('') + '</table>' : '<p class="muted">No events.</p>'}
<p class="muted">From Exam Wizard. Pictures and sound clips are deleted from the site 30 days after the exam closes; keep this file safe and private (Data Privacy Act).</p>
</body></html>`;
  files.unshift({ name: dir + 'index.html', data: page });
  return { files, pictures, clips };
}

const ATTEMPT_SQL = `SELECT a.*, u.name AS student_name, u.student_no, u.email AS student_email FROM attempts a JOIN users u ON u.id = a.student_id`;

/** One student's attempt. */
async function forAttempt(exam, attemptId) {
  const a = await db.one(ATTEMPT_SQL + ' WHERE a.id = $1 AND a.exam_id = $2', [attemptId, exam.id]);
  if (!a) return null;
  const tz = (await getSettings()).timeZone;
  const { files } = await attemptFiles(exam, a, '', tz);
  return { buffer: zip(files), name: safeName(a.student_name) + ' - ' + safeName(exam.title) };
}

/** Every student of the exam who has pictures or sound, one folder each, plus a list. */
async function forExam(exam) {
  const tz = (await getSettings()).timeZone;
  const list = await db.many(ATTEMPT_SQL + ` WHERE a.exam_id = $1 AND EXISTS (SELECT 1 FROM attempt_snapshots s WHERE s.attempt_id = a.id)
      ORDER BY u.name, a.started_at`, [exam.id]);
  const files = [], rows = [], used = new Set();
  for (const a of list) {
    let folder = safeName(a.student_name + (a.student_no ? ' ' + a.student_no : ''));
    for (let k = 2; used.has(folder.toLowerCase()); k++) folder = safeName(a.student_name) + ' (' + k + ')';
    used.add(folder.toLowerCase());
    const r = await attemptFiles(exam, a, folder + '/', tz);
    files.push(...r.files);
    rows.push(`<tr><td><a href="${esc(encodeURI(folder))}/index.html">${esc(a.student_name)}</a></td><td>${esc(a.student_no || a.student_email || '')}</td><td>${esc(a.status)}</td><td>${r.pictures}</td><td>${r.clips}</td></tr>`);
  }
  files.unshift({ name: 'index.html', data: `<!doctype html><html><head><meta charset="utf-8"><title>${esc(exam.title)}</title><style>${PAGE_CSS}</style></head><body>
<h1>${esc(exam.title)}</h1><div class="muted">Camera pictures and sound clips, one folder per student. Click a name to open it.</div>
${rows.length ? '<table><tr><th>Student</th><th>ID</th><th>Status</th><th>Pictures</th><th>Sound clips</th></tr>' + rows.join('') + '</table>' : '<p>No pictures or sound were saved for this exam.</p>'}
<p class="muted">From Exam Wizard. Keep this file safe and private (Data Privacy Act).</p></body></html>` });
  return { buffer: zip(files), name: safeName(exam.title) + ' - pictures and sound' };
}

module.exports = { forAttempt, forExam };
