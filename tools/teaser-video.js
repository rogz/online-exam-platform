// Records the home page's teaser videos from the real site with made-up demo data:
//   public/assets/teaser-team.mp4    teaching teams and printed-paper exams
//   public/assets/teaser-grades.mp4  the grade sheet
// Run with: node tools/teaser-video.js   (needs ffmpeg; uses a throw-away in-memory database)
// Re-record when those screens change. Every name and school in the videos is made up.
process.env.ADMIN_EMAIL = 'admin@demo.local';
process.env.ADMIN_PASSWORD = 'admin-demo-pass-1';
const os = require('os'), path = require('path'), fs = require('fs'), { execFileSync } = require('child_process');
process.env.SNAPSHOT_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'teaser-snap-'));
process.env.BACKUP_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'teaser-bak-'));
const { chromium, request } = require('playwright');
const db = require('../src/db');
const auth = require('../src/auth');
const { toCsv } = require('../src/util');
const { createApp, ensureAdmin } = require('../server');

const OUT = path.join(__dirname, '..', 'public', 'assets');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'teaser-'));
const W = 1280, H = 720;
const PASS = 'demo-pass-2027';

// caption bar and a visible mouse pointer, on every page of the recording
function overlay() {
  const add = () => {
    if (document.getElementById('__cur')) return;
    const k = Math.max(1, innerWidth / 1280);
    const c = document.createElement('div'); c.id = '__cur';
    c.style.cssText = 'position:fixed;left:-60px;top:-60px;width:' + 26 * k + 'px;height:' + 26 * k + 'px;border-radius:50%;background:rgba(255,196,0,.45);border:2px solid rgba(214,140,0,.95);pointer-events:none;z-index:2147483647;transform:translate(-50%,-50%);transition:transform .12s';
    document.body.appendChild(c);
    addEventListener('mousemove', (e) => { c.style.left = e.clientX + 'px'; c.style.top = e.clientY + 'px'; }, true);
    addEventListener('mousedown', () => { c.style.transform = 'translate(-50%,-50%) scale(.6)'; }, true);
    addEventListener('mouseup', () => { c.style.transform = 'translate(-50%,-50%)'; }, true);
    const cap = document.createElement('div'); cap.id = '__cap';
    cap.style.cssText = 'position:fixed;left:50%;bottom:26px;transform:translateX(-50%);max-width:86%;background:rgba(14,30,54,.92);color:#fff;font:600 ' + 23 * k + 'px/1.3 Inter,system-ui,Segoe UI,Arial,sans-serif;padding:' + 13 * k + 'px ' + 26 * k + 'px;border-radius:12px;box-shadow:0 8px 30px rgba(0,0,0,.3);text-align:center;z-index:2147483646;opacity:0;transition:opacity .35s;pointer-events:none';
    document.body.appendChild(cap);
    // a speck that changes every frame, so the recorder keeps writing frames while the page is still
    const tick = document.createElement('div'); tick.style.cssText = 'position:fixed;right:0;bottom:0;width:2px;height:2px;z-index:2147483647;pointer-events:none';
    document.body.appendChild(tick); let n = 0; const loop = () => { tick.style.background = (n++ % 2) ? 'rgba(128,128,128,.02)' : 'rgba(128,128,128,.03)'; requestAnimationFrame(loop); }; loop();
    window.__caption = (t) => { cap.textContent = t || ''; cap.style.opacity = t ? '1' : '0'; };
  };
  if (document.readyState === 'loading') addEventListener('DOMContentLoaded', add); else add();
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  await db.connect({ databaseUrl: '', dataDir: null });
  await ensureAdmin();
  const server = createApp().listen(0);
  const BASE = 'http://localhost:' + server.address().port;
  Object.assign(process.env, { SMTP_HOST: 'test', PUBLIC_URL: BASE }); // emails go to an in-memory outbox
  const browser = await chromium.launch();

  // ── made-up people ──
  const hash = await auth.hashPassword(PASS);
  const mkUser = async (email, name, role, no) => (await db.one(
    `INSERT INTO users (email, password_hash, name, role, student_no, school, teacher_until) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
    [email, hash, name, role, no || null, role === 'teacher' ? 'Mindanao Demo College' : null, role === 'teacher' ? new Date(Date.now() + 90 * 864e5) : null])).id;
  await mkUser('maria@demo.school', 'Maria Santos', 'teacher');
  await mkUser('ana@demo.school', 'Ana Reyes', 'teacher');
  const namesA = ['Andrea Bautista', 'Carlo Mendoza', 'Bea Villanueva', 'Daniel Ramos', 'Ella Navarro', 'Franco Aquino', 'Gia Castillo', 'Hans Domingo'];
  const namesB = ['Isabel Cruz', 'Jomar Flores', 'Katrina Lopez', 'Leo Garcia', 'Mika Torres', 'Nico Pascual', 'Olivia Santiago', 'Paolo Rivera'];
  const studentsA = [], studentsB = [];
  for (const [i, n] of namesA.entries()) studentsA.push(await mkUser('a' + i + '@demo.student', n, 'student', '2024-0' + (311 + i * 7)));
  for (const [i, n] of namesB.entries()) studentsB.push(await mkUser('b' + i + '@demo.student', n, 'student', '2024-0' + (512 + i * 9)));

  // signed-in API clients (their cookies are reused by the recorded browser windows)
  const client = async (email) => {
    const r = await request.newContext({ baseURL: BASE, extraHTTPHeaders: { 'X-Requested-With': 'fetch' } });
    const res = await (await r.post('/api/auth/login', { data: { email, password: PASS } })).json();
    if (!res.ok) throw new Error('login ' + email + ': ' + JSON.stringify(res));
    return { state: await r.storageState(), post: async (u, b) => (await r.post(u, { data: b || {} })).json(), get: async (u) => (await r.get(u)).json() };
  };
  const maria = await client('maria@demo.school');
  const ana = await client('ana@demo.school');

  // ── classes, team, questions, the paper exam ──
  const clsA = (await maria.post('/api/teacher/classes', { name: 'EEE 130', section: 'A' })).class;
  const clsB = (await ana.post('/api/teacher/classes', { name: 'EEE 130', section: 'B' })).class;
  for (const s of studentsA) await db.query('INSERT INTO enrollments (class_id, student_id) VALUES ($1,$2)', [clsA.id, s]);
  for (const s of studentsB) await db.query('INSERT INTO enrollments (class_id, student_id) VALUES ($1,$2)', [clsB.id, s]);
  const team = (await maria.post('/api/teacher/teams', { name: 'EEE 130 — 1st semester' })).team;
  await maria.post('/api/teacher/teams/' + team.id, { addEmail: 'ana@demo.school' });

  const rows = [['QuestionID', 'Type', 'Question', 'Answer', 'Points', 'Topic', 'Folder']];
  for (let v = 1; v <= 6; v++) {
    const R = 10 * v, tau = 200 / R;
    rows.push(['EEE130-RL' + v, 'FIB', 'A series RL circuit with $R = ' + R + '\\ \\Omega$ and $L = 0.2$ H has 100 V applied at t = 0. Find (a) the time constant $\\tau$ = ____ ms; (b) the final current I = ____ A; (c) the energy stored W = ____ J.',
      tau.toFixed(3) + ' ± 1% ; ' + (100 / R).toFixed(3) + ' ± 1% ; ' + (0.1 * (100 / R) ** 2).toFixed(4) + ' ± 1%', '2 ; 2 ; 6', 'RL circuits', 'EEE 130 Exam 2']);
  }
  const tf = [['An inductor opposes a sudden change in current.', 'TRUE'], ['A capacitor blocks DC in steady state.', 'TRUE'], ['The time constant of an RC circuit is R/C.', 'FALSE'],
    ['After five time constants a transient is practically over.', 'TRUE'], ['The energy stored in an inductor is $\\frac{1}{2} L I^2$.', 'TRUE'], ['Inductors in series combine like capacitors in series.', 'FALSE']];
  tf.forEach(([t, a], i) => rows.push(['EEE130-TF' + (i + 1), 'TF', t, a, '1', 'Concepts', 'EEE 130 Exam 2']));
  const imp = await maria.post('/api/teacher/questions/import', { csv: toCsv(rows) });
  if (imp.created !== 12) throw new Error('import: ' + JSON.stringify(imp));
  const qids = (await db.many(`SELECT id FROM questions WHERE code LIKE 'EEE130-%' ORDER BY code`)).map((r) => r.id);
  const exam = (await maria.post('/api/teacher/exams', { classId: clsA.id, title: 'EEE 130 Exam 2', questionIds: qids,
    instructions: '- Use black or blue ink.\n- Box your final answers.\n- Show your solution in the space given.',
    topicCounts: [{ topic: 'Concepts', count: 4 }, { topic: 'RL circuits', count: 1 }], shuffleQuestions: true, shuffleChoices: true, showScore: true,
    startAt: new Date(Date.now() - 3600e3).toISOString(), endAt: new Date(Date.now() + 2 * 864e5).toISOString(),
    options: { paperMode: true, paperSets: 3, paperPhoto: false, paperWorkSpace: 'quarter',
      parts: [{ title: 'Part I – True or false', types: ['TF'] }, { title: 'Part II – Problem solving', types: ['FIB'] }] } })).exam;
  if (!exam) throw new Error('exam not made');
  await maria.post('/api/teacher/exams/' + exam.id, { publish: true });

  // ── recording helpers ──
  const segments = { team: [], grades: [] };
  // vw × vh: the browser window (a wider one is scaled down to the video size, e.g. for the wide grade sheet)
  async function segment(video, state, fn, vw = W, vh = H) {
    const ctx = await browser.newContext({ viewport: { width: vw, height: vh }, storageState: state, recordVideo: { dir: TMP, size: { width: W, height: H } } });
    await ctx.addInitScript(overlay);
    const page = await ctx.newPage();
    const t0 = Date.now();
    page.on('dialog', (d) => d.accept());
    let mark = 0;
    const api = {
      page,
      ready: async (caption) => { await page.evaluate(overlay); await page.evaluate(() => window.scrollTo(0, window.scrollY)); await page.waitForTimeout(150); if (caption) await page.evaluate((c) => window.__caption(c), caption); mark = Date.now(); },
      caption: (c) => page.evaluate((t) => window.__caption(t), c),
      click: async (sel, after = 700) => {
        const el = page.locator(sel).first(); await el.waitFor({ state: 'visible' });
        await el.evaluate((e) => { const r = e.getBoundingClientRect(); if (r.top < 60 || r.bottom > innerHeight - 90) e.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'smooth' }); });
        let b = await el.boundingBox();
        for (let i = 0; i < 40; i++) { await page.waitForTimeout(80); const b2 = await el.boundingBox(); if (b2 && b && Math.abs(b2.y - b.y) < 0.5 && Math.abs(b2.x - b.x) < 0.5) break; b = b2; }
        await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2, { steps: 22 }); await page.waitForTimeout(220);
        await page.mouse.down(); await page.waitForTimeout(90); await page.mouse.up();
        await page.waitForTimeout(after);
      },
      type: async (sel, text, delay = 85) => { await api.click(sel, 150); await page.keyboard.type(text, { delay }); },
      scrollTo: async (sel, block = 'start') => { await page.locator(sel).first().evaluate((e, b) => e.scrollIntoView({ block: b, inline: 'nearest', behavior: 'smooth' }), block); await page.waitForTimeout(900); },
      scrollBy: async (y) => { await page.evaluate((d) => window.scrollBy({ top: d, behavior: 'smooth' }), y); await page.waitForTimeout(900); },
      wait: (ms) => page.waitForTimeout(ms),
    };
    try { await fn(api); } catch (e) { await page.screenshot({ path: path.join(TMP, 'failed.png') }); console.error('screenshot: ' + path.join(TMP, 'failed.png')); throw e; }
    await page.waitForTimeout(300);
    const v = page.video();
    const tEnd = Date.now();
    await ctx.close();
    // the recording may start a little after the window opens, so the cut is measured back from the end
    const file = await v.path();
    const dur = Number(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', file]).toString().trim());
    segments[video].push({ file, ss: Math.max(0, dur - (tEnd - mark) / 1000 + 0.05) });
  }
  const card = (video, big, small, ms = 2800) => segment(video, undefined, async (s) => {
    await s.page.setContent(`<!doctype html><html><body style="margin:0;height:100vh;display:grid;place-items:center;background:linear-gradient(135deg,#123a6b,#1f5fa8 60%,#2e7bd1);font-family:Inter,system-ui,Segoe UI,Arial,sans-serif;color:#fff">
      <div style="text-align:center;padding:0 60px"><div style="font-size:22px;letter-spacing:3px;text-transform:uppercase;opacity:.85;margin-bottom:18px">Exam Wizard</div>
      <div style="font-size:54px;font-weight:800;line-height:1.15">${big}</div><div style="font-size:26px;opacity:.9;margin-top:18px">${small}</div></div></body></html>`);
    await s.ready(); await s.wait(ms);
  });

  // ═════════ Video 1: teaching teams and printed papers ═════════
  await card('team', 'One exam for every section', 'Teaching teams · printed papers · key-in');

  // Maria made the exam: printed papers, 3 sets; she shares it with her team
  await segment('team', maria.state, async (s) => {
    await s.page.goto(BASE + '/teacher#exam/' + exam.id); await s.page.waitForSelector('#paperMore:not([hidden])');
    await s.page.evaluate(() => document.querySelector('input[name=eNet][value=PAPER]').closest('fieldset').scrollIntoView({ block: 'start' }));
    await s.ready('One teacher makes the exam: printed papers, in 3 sets');
    await s.wait(1200);
    await s.page.locator('#oSets').evaluate((e) => { e.style.outline = '3px solid #f5b400'; e.style.outlineOffset = '2px'; });
    await s.wait(1800);
    await s.caption('…and shares it with the team');
    await s.click('#shareBtn', 1200);
    await s.type('#shMsg', 'Exam 2 for all sections, Dec 12, 9 AM.', 45);
    await s.click('.dialog button:has-text("Send")', 1600);
  });

  // Ana accepts it into her class and publishes it
  let anaX = null;
  await segment('team', ana.state, async (s) => {
    await s.page.goto(BASE + '/teacher#team'); await s.page.waitForSelector('[data-accept]');
    await s.ready('Each teacher accepts it into their own class');
    await s.wait(1500);
    await s.click('[data-accept]', 1100);
    await s.click('.dialog button:has-text("Accept")', 1500);
    await s.page.waitForSelector('#pubBtn');
    anaX = s.page.url().split('#exam/')[1];
    await s.caption('Same questions in every section. Set the date, publish.');
    await s.wait(1600);
    await s.click('#pubBtn', 1700);
  });
  if (!anaX) throw new Error('no copy for Ana');

  // Ana makes the papers: one per student, sets given out at random
  await segment('team', ana.state, async (s) => {
    await s.page.goto(BASE + '/teacher#results/' + anaX); await s.page.waitForSelector('#mkPapers');
    await s.page.evaluate(() => document.querySelector('#papersPanel').scrollIntoView({ block: 'start' }));
    await s.ready('One click: a paper with a code for every student');
    await s.wait(900);
    await s.click('#mkPapers', 1600);
    await s.page.waitForSelector('#zipPapers:not([disabled])');
    await s.page.evaluate(() => document.querySelector('#papersPanel').scrollIntoView({ block: 'start' }));
    await s.click('#papersPanel details summary', 900);
    await s.caption('Set A, B and C, given out at random and evenly');
    await s.scrollBy(260);
    await s.wait(2200);
  });

  // the papers (8.5 × 13 in), as downloaded
  await segment('team', ana.state, async (s) => {
    await s.page.goto(BASE + '/teacher#results/' + anaX); await s.page.waitForSelector('#zipPapers:not([disabled])');
    await s.page.evaluate(() => document.querySelector('#papersPanel').scrollIntoView({ block: 'start' }));
    await s.ready('Download all papers: one PDF per student, on long bond paper');
    await s.wait(600);
    const dl = s.page.waitForEvent('download', { timeout: 120000 });
    await s.click('#zipPapers', 300);
    await dl; await s.wait(1200);
    const c = await s.page.evaluate(async (id) => (await fetch('/api/teacher/exams/' + id + '/papers/content')).json(), anaX);
    await s.page.evaluate((content) => {
      const host = document.createElement('div'); host.id = '__papers';
      host.style.cssText = 'position:fixed;inset:0;z-index:2147483000;background:#5d6773;overflow:hidden';
      document.body.appendChild(host);
      const strip = document.createElement('div'); strip.style.cssText = 'position:absolute;left:0;top:0;display:flex;gap:34px;padding:34px;transform-origin:0 0;transform:scale(.47);transition:transform 6s ease-in-out';
      host.appendChild(strip);
      const pgs = EWPaper.layout(content, content.papers[0], strip);
      pgs.forEach((p) => { p.style.boxShadow = '0 10px 40px rgba(0,0,0,.45)'; strip.appendChild(p); });
      window.__strip = strip;
    }, c);
    await s.caption('Each paper: 8.5 × 13 in, with the student\'s name and code');
    await s.wait(2800);
    await s.caption('The cover shows no questions. The code is on every page.');
    await s.page.evaluate(() => { window.__strip.style.transform = 'scale(.47) translateX(-520px)'; });
    await s.wait(3600);
  });

  // a key-in station: the student types the code on their paper and keys in the answers
  const link = (await ana.post('/api/teacher/exams/' + anaX + '/keyin-links', { hours: 8, label: 'Room 301' })).link;
  const paper = await db.one(`SELECT p.*, u.name FROM papers p JOIN users u ON u.id = p.student_id WHERE p.exam_id = $1 ORDER BY lower(u.name) LIMIT 1`, [anaX]);
  const keys = new Map((await db.many('SELECT id, type, answer FROM questions WHERE id = ANY($1::uuid[])', [paper.question_ids])).map((k) => [k.id, k]));
  await segment('team', undefined, async (s) => {
    await s.page.goto(BASE + link); await s.page.waitForSelector('#code');
    await s.ready('After the exam, students key in their answers');
    await s.wait(700);
    await s.type('#code', paper.code, 120);
    await s.click('#codeForm button', 1200);
    await s.page.waitForSelector('.who');
    await s.caption('They see their own name before they start');
    await s.wait(1400);
    await s.click('#yes', 1200);
    await s.page.waitForSelector('.kq');
    await s.caption('No timer: they copy what they wrote on paper');
    const kqs = await s.page.$$('.kq');
    for (const el of kqs) {
      const k = keys.get(await el.getAttribute('data-id'));
      if (k.type === 'TF') {
        await s.click(`.kq[data-id="${k.id}"] label:has(input[value="${k.answer}"])`, 250);
      } else {
        const parts = k.answer.split(';').map((x) => x.trim().split('±')[0].trim());
        const ins = await el.$$('input.blank');
        for (let i = 0; i < ins.length; i++) {
          const sel = `.kq[data-id="${k.id}"] input.blank >> nth=${i}`;
          await s.type(sel, parts[i], 70);
        }
      }
    }
    await s.wait(500);
    await s.click('#review', 1300);
    await s.caption('Graded at once, with a receipt code for the paper');
    await s.click('#send', 900);
    await s.page.waitForSelector('.receipt');
    await s.wait(2600);
  });
  await card('team', 'Departmental exams, made simple', 'quiz.abnjworks.com', 3000);

  // ═════════ Video 2: the grade sheet ═════════
  // an online quiz with submitted results in section A (for a linked column), and the class record set up
  const quiz = (await maria.post('/api/teacher/exams', { classId: clsA.id, title: 'Quiz 2: RL circuits', questionIds: qids.slice(6, 9),
    startAt: new Date(Date.now() - 864e5).toISOString(), endAt: new Date(Date.now() - 3600e3).toISOString() })).exam;
  const quizScores = [3, 2, 3, 3, 1, 2, 3, 2];
  for (const [i, sid] of studentsA.entries()) {
    await db.query(`INSERT INTO attempts (exam_id, student_id, status, started_at, submitted_at, score, max_score) VALUES ($1,$2,'SUBMITTED', now() - interval '2 hours', now() - interval '100 minutes', $3, 3)`, [quiz.id, sid, quizScores[i]]);
  }
  const cfg = { categories: [
    { id: 'cq', name: 'Quizzes', weight: 20, items: [{ id: 'q1', code: 'Q1', co: 'CO1', ilo: 'ILO1', max: 10 }, { id: 'q2', code: 'Q2', co: 'CO2', ilo: 'ILO2', max: 10, examId: quiz.id }] },
    { id: 'cp', name: 'Problem Sets', weight: 20, items: [{ id: 'p1', code: 'PS1', co: 'CO1', ilo: 'ILO1-2', max: 20 }] },
    { id: 'ce', name: 'Major Exams', weight: 60, items: [{ id: 'e1', code: 'Midterm', co: 'CO1', ilo: 'ILO1-3', max: 100 }, { id: 'e2', code: 'Final', co: 'CO2', ilo: 'ILO4-6', max: 100 }] }] };
  const saved = await maria.post('/api/teacher/classes/' + clsA.id + '/grades/config', { config: cfg });
  if (!saved.ok) throw new Error('grade config: ' + JSON.stringify(saved));
  const typed = { q1: [9, 7, 8, 10, 6, 8, 9, 7], p1: [18, 15, 17, 19, 12, 16, 18, 14], e1: [88, 74, 81, 93, 66, 79, 90, 72] };
  for (const [item, list] of Object.entries(typed)) {
    for (const [i, sid] of studentsA.entries()) await db.query('INSERT INTO grade_entries (class_id, student_id, item_id, score) VALUES ($1,$2,$3,$4)', [clsA.id, sid, item, list[i]]);
  }
  const finals = [91, 78, 84, 95, 69, 82, 92, 75];

  await card('grades', 'Your class record, filled in', 'The grade sheet in Exam Wizard');
  await segment('grades', maria.state, async (s) => {
    await s.page.goto(BASE + '/teacher#grades/' + clsA.id); await s.page.waitForSelector('table.gs');
    // the whole class record in view: no side menu, full width
    await s.page.addStyleTag({ content: '.sidenav{display:none!important}.cols{grid-template-columns:minmax(0,1fr)!important}.wrap{max-width:none!important}.gs-wrap{max-height:none!important}' });
    await s.wait(300);
    console.log('grade sheet: table ' + await s.page.evaluate(() => document.querySelector('table.gs').scrollWidth) + ' px, box ' + await s.page.evaluate(() => document.querySelector('.gs-wrap').clientWidth) + ' px, window ' + await s.page.evaluate(() => innerWidth));
    await s.page.evaluate(() => window.scrollTo(0, document.querySelector('table.gs').getBoundingClientRect().top + scrollY - 70));
    await s.ready('Your format: categories, weights, CO and ILO codes');
    await s.wait(2300);
    await s.page.evaluate(() => document.querySelectorAll('td.gs-exam').forEach((td) => { td.style.transition = 'box-shadow .4s'; td.style.boxShadow = 'inset 0 0 0 3px #f5b400'; }));
    await s.caption('Scores from Exam Wizard exams come in by themselves');
    await s.wait(2600);
    await s.page.evaluate(() => document.querySelectorAll('td.gs-exam').forEach((td) => { td.style.boxShadow = ''; }));
    await s.caption('Type a score: the grade is worked out at once');
    for (const [i, sid] of studentsA.entries()) {
      const sel = `tr[data-sid="${sid}"] input[data-item="e2"]`;
      await s.click(sel, 120);
      await s.page.locator(sel).fill('');
      await s.page.keyboard.type(String(finals[i]), { delay: i < 3 ? 110 : 60 });
      await s.page.locator(sel).blur();
      await s.wait(i < 3 ? 700 : 380);
    }
    await s.page.waitForFunction(() => document.querySelector('#gsSave').textContent.includes('Saved'));
    await s.wait(1200);
    // the table is wider than the window: slide it to show the totals and grades
    await s.page.evaluate(() => { let w = document.querySelector('table.gs').parentElement; while (w && w.scrollWidth <= w.clientWidth) w = w.parentElement; if (w && w !== document.body && w !== document.documentElement) w.scrollTo({ left: w.scrollWidth, behavior: 'smooth' }); else window.scrollTo({ left: document.documentElement.scrollWidth, behavior: 'smooth' }); });
    await s.wait(1000);
    await s.caption('Weighted points, equivalent grade, PASSED or FAILED');
    await s.page.locator('.gs-grade').first().evaluate((e) => e.closest('table').querySelectorAll('.gs-grade, .gs-total').forEach((td) => { td.style.boxShadow = 'inset 0 0 0 3px #f5b400'; }));
    await s.wait(2800);
    await s.scrollBy(520);
    await s.caption('Course outcome attainment and grade distribution');
    await s.wait(2800);
    await s.page.evaluate(() => { let w = document.querySelector('table.gs').parentElement; while (w && w.scrollWidth <= w.clientWidth) w = w.parentElement; if (w) w.scrollTo({ left: 0, behavior: 'smooth' }); window.scrollTo({ top: 0, left: 0, behavior: 'smooth' }); });
    await s.wait(900);
    await s.caption('Download to Excel, formulas included');
    const dl = s.page.locator('a:has-text("Download Excel"), button:has-text("Download Excel")').first();
    const b = await dl.boundingBox();
    await s.page.mouse.move(b.x + b.width / 2, b.y + b.height / 2, { steps: 25 });
    await dl.evaluate((e) => { e.style.outline = '3px solid #f5b400'; e.style.outlineOffset = '2px'; });
    await s.wait(2400);
  }, 1600, 900);
  await card('grades', 'No more copying scores', 'quiz.abnjworks.com', 3000);

  // ── put the pieces together (H.264, short fades) ──
  for (const [name, list] of Object.entries(segments)) {
    const parts = [];
    for (const [i, sg] of list.entries()) {
      const dur = Number(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', sg.file]).toString().trim()) - sg.ss;
      const out = path.join(TMP, name + '-' + i + '.mp4');
      execFileSync('ffmpeg', ['-y', '-v', 'error', '-ss', String(sg.ss), '-i', sg.file, '-vf',
        `fps=25,scale=${W}:${H},format=yuv420p,fade=t=in:st=0:d=0.3,fade=t=out:st=${Math.max(0, dur - 0.35).toFixed(2)}:d=0.3`,
        '-c:v', 'libx264', '-preset', 'slow', '-crf', '26', '-an', out]);
      parts.push(out);
    }
    const listFile = path.join(TMP, name + '.txt');
    fs.writeFileSync(listFile, parts.map((p) => "file '" + p + "'").join('\n'));
    const mp4 = path.join(OUT, 'teaser-' + name + '.mp4');
    execFileSync('ffmpeg', ['-y', '-v', 'error', '-f', 'concat', '-safe', '0', '-i', listFile, '-c', 'copy', '-movflags', '+faststart', mp4]);
    execFileSync('ffmpeg', ['-y', '-v', 'error', '-ss', '6', '-i', mp4, '-frames:v', '1', '-q:v', '80', path.join(OUT, 'teaser-' + name + '.webp')]);
    const secs = Number(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', mp4]).toString().trim());
    console.log(name + ': ' + mp4 + ' (' + secs.toFixed(1) + ' s, ' + Math.round(fs.statSync(mp4).size / 1024) + ' KB)');
  }
  await browser.close(); server.close(); await db.close?.();
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
