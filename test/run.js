// End-to-end test of the whole site in a real browser (Playwright + Chromium),
// with a throw-away in-memory database. Run with: npm test
process.env.ADMIN_EMAIL = 'admin@test.local';
process.env.ADMIN_PASSWORD = 'admin-pass-1';
const os = require('os'), path = require('path'), fs = require('fs');
process.env.SNAPSHOT_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'snapshots-')); // camera snapshots go here during the test
process.env.BACKUP_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'backups-'));
const { chromium } = require('playwright');
const db = require('../src/db');
const { parseCsv, toCsv } = require('../src/util');
const { createApp, ensureAdmin } = require('../server');

let failures = 0;
const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) failures++; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const SHOTS = process.env.SHOTS_DIR || path.join(os.tmpdir(), 'platform-shots');
fs.mkdirSync(SHOTS, { recursive: true });

(async () => {
  // TEST_DATABASE_URL=postgres://... runs the test against a real PostgreSQL server (it must be an empty database)
  await db.connect(process.env.TEST_DATABASE_URL ? { databaseUrl: process.env.TEST_DATABASE_URL } : { databaseUrl: '', dataDir: null });
  await ensureAdmin();
  const server = createApp().listen(0);
  const BASE = 'http://localhost:' + server.address().port;
  Object.assign(process.env, { SMTP_HOST: 'test', PUBLIC_URL: BASE }); // emails go to an in-memory outbox
  const { outbox } = require('../src/mailer');
  const browser = await chromium.launch();
  const errors = [];
  const newUser = async (opts) => {
    const ctx = await browser.newContext(Object.assign({ viewport: { width: 1280, height: 860 } }, opts || {}));
    await ctx.addInitScript(() => { Object.defineProperty(Screen.prototype, 'isExtended', { configurable: true, get() { return !!window.__ext; } }); });
    const p = await ctx.newPage();
    p.on('pageerror', (e) => errors.push(e.message));
    p.on('dialog', (d) => d.accept());
    return p;
  };
  const shot = (p, name) => p.screenshot({ path: path.join(SHOTS, name + '.png'), fullPage: true });
  /** Waits until a message containing `text` is shown. */
  const toastSays = async (p, text) => { try { await p.waitForFunction((t) => { const e = document.querySelector('#toast'); return e && !e.hidden && e.textContent.includes(t); }, text, { timeout: 10000 }); return true; } catch (e) { return false; } };
  const dbOne = (sql, params) => db.one(sql, params);
  /** Exam editor: Custom security with the settings these tests were written for (computer, no camera, no warnings, no full screen). */
  const classicSecurity = async (p) => {
    await p.check('input[name=eSec][value=CUSTOM]');
    await p.evaluate(() => {
      const set = (id, v) => { const el = document.getElementById(id); if (el.type === 'checkbox') el.checked = v; else el.value = v; el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })); };
      set('eDev', 'COMPUTER'); set('eFace', 'OFF'); set('oFocusWarn', 0); set('oFs', false); set('oSEB', false); set('oHands', false); set('oCopy', true); set('oMon', true);
    });
  };

  // ── Admin creates an access code ──
  const admin = await newUser();
  await admin.goto(BASE + '/');
  await shot(admin, '01-home');
  await admin.fill('#inEmail', 'admin@test.local'); await admin.fill('#inPass', 'admin-pass-1'); await admin.press('#inPass', 'Enter');
  await admin.waitForURL(/\/admin/);
  ok(true, 'admin signs in (pressing Enter) and lands on the admin console');
  await admin.waitForSelector('a.brand');
  ok((await admin.getAttribute('a.brand', 'href')) === '/admin', 'logo goes to your own page when signed in');
  const homeRes = await admin.evaluate(async () => { const r = await fetch('/', { redirect: 'manual' }); return r.type === 'opaqueredirect' || r.redirected || r.status === 302; });
  ok(homeRes, 'home page sends signed-in users straight to their page');
  await admin.click('a[href="#codes"]');
  await admin.fill('#cAmount', '30'); await admin.fill('#cNote', 'Free trial');
  await admin.click('#cCreate');
  await admin.waitForSelector('#cOut .code-box');
  const code = (await admin.textContent('#cOut .code-box')).trim();
  ok(/^T[A-Z0-9]{3}-[A-Z0-9]{4}$/.test(code), 'access code created: ' + code);

  // ── Teacher signs up with the code ──
  const teacher = await newUser();
  await teacher.goto(BASE + '/#signup');
  await teacher.check('input[value=teacher]');
  await teacher.fill('#upName', 'Maria Santos'); await teacher.fill('#upEmail', 'maria@school.edu'); await teacher.fill('#upPass', 'teacher-pass-1');
  await teacher.fill('#upSchool', 'MSU-IIT'); await teacher.fill('#upCode', code);
  await teacher.click('#signUp button[type=submit]');
  await teacher.waitForURL(/\/teacher/);
  ok(await toastSays(teacher, '30 days'), 'teacher gets 30 days from the code');
  const maria = await dbOne(`SELECT credits FROM users WHERE email = 'maria@school.edu'`);
  ok(maria.credits === 5 && await toastSays(teacher, '5 free credits'), 'new teacher also gets 5 free credits');
  ok(await teacher.isHidden('#accessBanner'), 'no "need access" banner with access');
  await teacher.waitForSelector('.dash-steps');
  ok((await teacher.textContent('.dash-steps .hd')).includes('0 of 5 done') && (await teacher.textContent('.dash-hero h1')).includes('Maria'), 'new teacher lands on the Overview with the getting-started steps');

  // class
  await teacher.click('#newClass');
  await teacher.fill('#cName', 'EEE 150'); await teacher.fill('#cSection', 'Section A');
  await teacher.click('.dialog .btn.primary');
  await teacher.waitForSelector('.classcard .code-box');
  const joinCode = (await teacher.textContent('.classcard .code-box')).trim();
  ok(/^[A-Z0-9]{6}$/.test(joinCode), 'class created with join code ' + joinCode);
  await shot(teacher, '02-teacher-classes');

  // questions: MC with picture, TF, FIB, essay
  await teacher.click('a[href="#questions"]');
  await teacher.click('#addQ');
  await teacher.fill('#qeText', 'What is the unit of electrical resistance?');
  const chs = await teacher.$$('[data-ch]');
  const vals = ['Volt', 'Ohm', 'Ampere', 'Watt'];
  for (let i = 0; i < 4; i++) await chs[i].fill(vals[i]);
  await teacher.check('input[name=correct][value="1"]');
  await teacher.fill('#qeTopic', 'Easy');
  const pic = await teacher.evaluate(() => { const c = document.createElement('canvas'); c.width = 300; c.height = 120; const g = c.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, 300, 120); g.strokeRect(20, 20, 260, 80); return c.toDataURL('image/png'); });
  const picFile = path.join(os.tmpdir(), 'circuit.png'); fs.writeFileSync(picFile, Buffer.from(pic.split(',')[1], 'base64'));
  await teacher.setInputFiles('#qeFile', picFile);
  await teacher.waitForSelector('#qePic img');
  await shot(teacher, '03-question-editor');
  await teacher.click('.dialog .btn.primary');
  await teacher.waitForSelector('#qRows tr td:has-text("Q001")');
  ok(true, 'MC question with picture saved as Q001');
  const addSimple = async (type, text, fill) => {
    await teacher.click('#addQ'); await teacher.selectOption('#qeType', type); await teacher.fill('#qeText', text); await fill(); await teacher.click('.dialog .btn.primary');
    await teacher.waitForSelector(`#qRows td.qtext:has-text("${text.slice(0, 20)}")`);
  };
  await addSimple('TF', 'Current is measured in amperes.', async () => { await teacher.check('input[name=tf][value=TRUE]'); await teacher.fill('#qeTopic', 'Easy'); });
  await addSimple('FIB', 'V = I × ____', async () => { await teacher.fill('#qeFib', 'R | resistance'); await teacher.fill('#qeTopic', 'Hard'); });
  await addSimple('ESSAY', 'Explain Ohm\'s law in your own words.', async () => { await teacher.fill('#qePoints', '5'); });
  // CSV import
  await teacher.click('#importBtn');
  const csv = path.join(os.tmpdir(), 'bank.csv');
  fs.writeFileSync(csv, 'QuestionID,Type,Question,Choices,Answer,Points,Topic\nH-1,MC,1 kΩ equals,10 Ω | 100 Ω | 1000 Ω,C,1,Hard\nH-2,TF,"Power = V × I",,TRUE,1,Hard\n');
  ok(await teacher.isVisible('.dialog .dropzone'), 'the import window has a box to drop the CSV file on');
  // drop a file onto the window (as when dragging it from the Downloads folder)
  await teacher.evaluate((text) => {
    const dt = new DataTransfer(); dt.items.add(new File([text], 'dropped.csv', { type: 'text/csv' }));
    const ov = document.querySelector('.overlay:last-of-type');
    for (const t of ['dragenter', 'dragover', 'drop']) ov.querySelector('.dz-text').dispatchEvent(new DragEvent(t, { dataTransfer: dt, bubbles: true, cancelable: true }));
  }, 'QuestionID,Type,Question,Choices,Answer,Points,Topic\nH-1,MC,1 kΩ equals,10 Ω | 100 Ω | 1000 Ω,C,1,Hard\n');
  ok((await teacher.textContent('.dialog .dz-file')).includes('dropped.csv'), 'a dropped file is picked up and its name shown');
  await shot(teacher, '06b-import-drop');
  await teacher.setInputFiles('#csvFile', csv);
  await teacher.click('.dialog .btn.primary');
  await teacher.waitForSelector('#csvOut .note');
  ok((await teacher.textContent('#csvOut')).includes('2 added'), 'CSV import adds 2 questions');
  await teacher.click('.dialog .x');
  await teacher.waitForFunction(() => document.querySelectorAll('#qRows tr').length === 6);
  // folders
  const folderOf = async (code) => (await dbOne(`SELECT f.name FROM questions q LEFT JOIN question_folders f ON f.id = q.folder_id WHERE q.code = $1`, [code])).name;
  await teacher.click('#newFolder'); await teacher.fill('#fName', 'Circuits'); await teacher.click('.dialog .btn.primary');
  await teacher.waitForSelector('.folder.on:has-text("Circuits")');
  ok((await teacher.textContent('#qRows')).includes('No questions in this folder'), 'new folder opens empty');
  await teacher.click('[data-folder="all"]');
  await teacher.waitForSelector('#qRows [data-sel]');
  for (const code of ['H-1', 'H-2']) await teacher.check(`#qRows tr:has-text("${code}") [data-sel]`);
  ok((await teacher.textContent('#moveCount')).startsWith('2 selected'), 'move bar shows 2 selected');
  const circuitsId = (await dbOne(`SELECT id FROM question_folders WHERE name = 'Circuits'`)).id;
  await teacher.selectOption('#moveTo', circuitsId); await teacher.click('#moveBtn');
  ok(await toastSays(teacher, '2 question(s) moved'), 'questions moved into the folder');
  ok((await folderOf('H-1')) === 'Circuits' && (await folderOf('H-2')) === 'Circuits', 'saved in the folder');
  await teacher.click('.folder:has-text("Circuits")'); await teacher.click('#subFolder');
  await teacher.fill('#fName', 'Units'); await teacher.click('.dialog .btn.primary');
  await teacher.waitForSelector('.folder.on:has-text("Units")');
  await teacher.click('[data-folder="all"]'); await teacher.waitForSelector('#qRows tr:has-text("Q004") [data-edit]');
  await teacher.click('#qRows tr:has-text("Q004") [data-edit]');
  const unitsId = (await dbOne(`SELECT id FROM question_folders WHERE name = 'Units'`)).id;
  await teacher.selectOption('#qeFolder', unitsId); await teacher.click('.dialog .btn.primary');
  await teacher.waitForSelector('#qRows tr:has-text("Q004")');
  ok((await folderOf('Q004')) === 'Units', 'question editor puts a question in a subfolder');
  await teacher.click('.folder:has-text("Circuits")');
  await teacher.waitForFunction(() => document.querySelectorAll('#qRows [data-sel]').length === 3);
  ok(true, 'a folder lists its subfolders\' questions too (3)');
  ok((await teacher.textContent('.folder:has-text("Not in a folder")')).includes('3'), '"Not in a folder" counts the rest');
  // folders fold like a tree: ▾ hides the subfolders, ▸ shows them again; remembered after a reload
  await teacher.click('[data-folder="all"]');
  ok(await teacher.isVisible('.folder:has-text("Units")') && await teacher.isVisible('#foldAll'), 'subfolders show under their folder, with fold buttons');
  await teacher.click(`[data-ftoggle="${circuitsId}"]`);
  await teacher.waitForSelector('.folder:has-text("Units")', { state: 'detached' });
  ok((await teacher.textContent(`[data-ftoggle="${circuitsId}"]`)).includes('▸') && await teacher.isVisible('.folder.on[data-folder="all"]'), 'folding a folder hides its subfolders (without opening it)');
  await teacher.reload(); await teacher.waitForSelector(`[data-ftoggle="${circuitsId}"]`);
  ok(!(await teacher.isVisible('.folder:has-text("Units")')), 'a folded folder stays folded after a reload');
  await teacher.click('#openAll'); await teacher.waitForSelector('.folder:has-text("Units")');
  ok(true, 'Open all shows every folder again');
  // date added: the latest batch, today, last 7 days; newest first; the date shows under the ID
  await db.query(`UPDATE questions SET created_at = now() - interval '3 days' WHERE code NOT IN ('H-1', 'H-2')`);
  await teacher.reload(); await teacher.waitForSelector('#qAdded');
  const qCount = () => teacher.evaluate(() => document.querySelectorAll('#qRows [data-sel]').length);
  await teacher.selectOption('#qAdded', 'batch');
  ok(await qCount() === 2 && (await teacher.textContent('#qRows')).includes('H-1'), 'filter "Added: the latest batch" shows only the questions just added (2)');
  await teacher.selectOption('#qAdded', 'today'); const qToday = await qCount();
  await teacher.selectOption('#qAdded', '7'); const qWeek = await qCount();
  ok(qToday === 2 && qWeek === 6, 'filters "today" and "last 7 days" (' + qToday + ', ' + qWeek + ')');
  await teacher.selectOption('#qAdded', 'day'); await teacher.fill('#qAddedDay', new Date(Date.now() - 3 * 86400000).toLocaleDateString('en-CA'));
  ok(await qCount() === 4, 'filter "Added on a date" (' + await qCount() + ')');
  await teacher.selectOption('#qAdded', ''); await teacher.selectOption('#qSort', 'new');
  ok((await teacher.textContent('#qRows tr:first-child td:nth-child(2)')).startsWith('H-'), 'sort: newest first, with the date added under each ID');
  await teacher.selectOption('#qSort', '');
  await shot(teacher, '04-question-bank');

  // exam
  await teacher.click('a[href="#exams"]');
  await teacher.click('a[href="#exam/new"]');
  await teacher.waitForSelector('#pRows [data-q]');
  // a new exam starts on the Standard security level; Custom shows each setting (here: the old defaults, no camera)
  ok(await teacher.isChecked('input[name=eSec][value=STANDARD]') && await teacher.isHidden('#secCustom') && (await teacher.textContent('#secSummary')).includes('Full screen'),
    'a new exam starts on the Standard security level, shown as a short list');
  await teacher.check('input[name=eSec][value=STRICT]');
  ok((await teacher.textContent('#secSummary')).includes('Safe Exam Browser') && await teacher.evaluate(() => document.querySelector('#oSEB').checked && document.querySelector('#oHands').checked && document.querySelector('#eFace').value === 'ALWAYS'),
    'choosing Strict turns on Safe Exam Browser, the hands camera and camera monitoring');
  await shot(teacher, '05b-security-levels');
  await teacher.check('input[name=eCamWatch][value=FACE]');
  ok(await teacher.isChecked('input[name=eSec][value=STRICT]') && !(await teacher.evaluate(() => document.querySelector('#oHands').checked)) && (await teacher.textContent('#secSummary')).includes('Face visible the whole exam'),
    'Strict can watch the face only: the level stays Strict, the hands camera turns off');
  await teacher.check('input[name=eCamWatch][value=HANDS]');
  ok(await teacher.evaluate(() => document.querySelector('#oHands').checked && document.querySelector('#oFaceChecks').checked), 'and back to hands and desk, with random face checks');
  await teacher.click('#secEdit');
  ok(await teacher.isChecked('input[name=eSec][value=CUSTOM]') && await teacher.isChecked('input[name=eCamWatchC][value=HANDS]'), 'Custom shows the same "Camera watches" choice, filled in from Strict');
  await teacher.check('input[name=eCamWatchC][value=FACE]');
  await teacher.evaluate(() => document.querySelector('.camwatch').scrollIntoView({ block: 'center' })); await teacher.locator('.camwatch').screenshot({ path: path.join(SHOTS, '05c-custom-camera.png') });
  ok(!(await teacher.evaluate(() => document.querySelector('#oHands').checked)) && await teacher.isDisabled('#oFaceChecks'), 'choosing "the face" in Custom turns the hands camera off (random face checks then don\'t apply)');
  await classicSecurity(teacher);
  await teacher.fill('#eTitle', 'EEE 150 Quiz 1');
  await teacher.fill('#eLimit', '20');
  await teacher.fill('#ePass', 'ohm');
  await teacher.selectOption('#pFolder', unitsId);
  await teacher.waitForFunction(() => document.querySelectorAll('#pRows [data-q]').length === 1);
  ok(true, 'exam editor filters the bank by folder');
  await teacher.selectOption('#pFolder', 'all');
  await teacher.check('#pAll');
  await teacher.waitForFunction(() => document.querySelector('#pSum').textContent.startsWith('6 selected'));
  { const tp = await teacher.evaluate(() => { const e = document.querySelector('#pTopics'); return { hidden: e.hidden, chips: e.querySelectorAll('.tchip').length, text: e.textContent }; });
    ok(!tp.hidden && tp.chips >= 1 && /topic/i.test(tp.text), 'exam editor lists the topics of the selected questions with counts: ' + tp.text); }
  await teacher.locator('.sumbar').first().screenshot({ path: path.join(SHOTS, '05b-topics.png') });
  await shot(teacher, '05-exam-editor');
  await teacher.click('#pubBtn');
  ok(await toastSays(teacher, 'Published'), 'exam published');

  // ── Teacher previews the exam (nothing is saved) ──
  const quiz1 = await dbOne(`SELECT id FROM exams WHERE title = 'EEE 150 Quiz 1'`);
  ok(await teacher.waitForSelector('#previewBtn', { timeout: 10000 }).then(() => true, () => false), 'exam editor has a Preview button');
  const pv = await teacher.context().newPage(); pv.on('pageerror', (e) => errors.push(e.message));
  await pv.goto(BASE + '/preview?id=' + quiz1.id);
  await pv.waitForSelector('#questions .question');
  ok((await pv.$$('#questions .question')).length === 6, 'preview shows all 6 questions');
  ok(await pv.evaluate(async () => { const i = document.querySelector('.q-image img'); if (!i) return false; await i.decode(); return i.naturalWidth > 0; }), 'preview shows the question picture');
  await pv.click('.question:has-text("unit of electrical resistance") .choice:has-text("Ohm")');
  await pv.click('.question:has-text("measured in amperes") .choice:has-text("False")');
  await pv.fill('.question:has-text("V = I") input.blank', 'r');
  await pv.click('#checkBtn');
  await pv.waitForSelector('.pv-result');
  ok(await pv.isVisible('.question:has-text("unit of electrical resistance") .pv-result.ok'), 'preview: right answer is marked correct');
  ok(await pv.isVisible('.question:has-text("measured in amperes") .pv-result.bad:has-text("Answer key: True")'), 'preview: wrong answer shows the answer key');
  ok(await pv.isVisible('.question:has-text("V = I") .pv-result.ok'), 'preview: fill-in-the-blank accepts "r" for R');
  const pvScore = await pv.textContent('#pvScore');
  ok(pvScore.startsWith('Score: 2 / 10') && pvScore.includes('1 essay'), 'preview score: ' + pvScore);
  await shot(pv, '06-teacher-preview');
  await pv.click('#modeStudent'); await pv.waitForSelector('#newSet:not([hidden])');
  ok((await pv.$$('#questions .question')).length === 6, 'preview "as a student sees it" mode works');
  const editHref = await pv.getAttribute('.question .pv-edit', 'href');
  await pv.goto(BASE + editHref);
  await pv.waitForSelector('.dialog #qeText');
  ok((await pv.inputValue('.dialog #qeText')).length > 0, 'preview "Edit" link opens the question editor');
  await pv.close();
  ok((await dbOne('SELECT count(*)::int AS n FROM attempts WHERE exam_id = $1', [quiz1.id])).n === 0, 'preview saves no attempt');
  const anonPreview = (await fetch(BASE + '/api/teacher/exams/' + quiz1.id + '/preview')).status;
  ok(anonPreview === 401 || anonPreview === 403, 'preview needs the teacher to be signed in');

  // ── Student signs up, joins, takes the exam ──
  const student = await newUser();
  await student.goto(BASE + '/#signup');
  await student.fill('#upName', 'Juan Dela Cruz'); await student.fill('#upEmail', 'juan@student.edu'); await student.fill('#upPass', 'student-pass-1'); await student.fill('#upStudentNo', '2024-0001');
  await student.click('#humanBox .hc-input');
  await student.waitForSelector('#humanBox[data-state="done"]');
  ok((await student.textContent('#humanBox')).includes('Verified'), 'ticking "I\'m not a robot" checks in a moment and turns green');
  await shot(student, '02b-not-a-robot');
  await student.click('#signUp button[type=submit]');
  await student.waitForURL(/\/student/);
  await student.waitForSelector('#joinBig2');
  ok(true, 'new student sees "Join a class"');
  // a phone keyboard in full-width mode types ５ＭＦＷＤＧ: it looks the same and must still work
  const oddMsgs = await student.evaluate(async () => {
    const post = async (code) => (await (await fetch('/api/student/join', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' }, body: JSON.stringify({ code }) })).json()).error;
    return { odd: await post('5MFW✓G'), short: await post('5MFWD'), o: await post('5MFWD0') };
  });
  ok(oddMsgs.odd.includes('Switch your keyboard to English') && oddMsgs.short.includes('you typed 5') && oddMsgs.o.includes('never use'),
    'a wrong class code gets a message that says what looks wrong (odd character, too short, O/0/I/1/L)');
  const wide = Array.from(joinCode.toLowerCase()).map((c) => String.fromCodePoint(c.codePointAt(0) + 0xFEE0)).join('');
  await student.click('#joinBtn'); await student.fill('#joinCode', wide);
  ok((await student.inputValue('#joinCode')) === joinCode && await student.isHidden('#joinOdd'), 'full-width letters typed by a phone keyboard become plain letters in the box (' + wide + ' → ' + joinCode + ')');
  await student.click('.dialog .btn.primary');
  await student.waitForSelector('.item:has-text("EEE 150 Quiz 1")');
  ok((await student.textContent('#list')).includes('Open now'), 'exam listed under "Open now"');
  await student.waitForSelector('#startbox a.btn.primary');
  ok((await student.textContent('.tiles')).includes('Password'), 'detail pane shows settings tiles');
  // profile picture
  const face = await student.evaluate(() => { const c = document.createElement('canvas'); c.width = 900; c.height = 600; const g = c.getContext('2d');
    g.fillStyle = '#7fa8d8'; g.fillRect(0, 0, 900, 600); g.fillStyle = '#f2c9a0'; g.beginPath(); g.arc(450, 300, 180, 0, 7); g.fill(); return c.toDataURL('image/jpeg', 0.9); });
  const faceFile = path.join(os.tmpdir(), 'face.jpg'); fs.writeFileSync(faceFile, Buffer.from(face.split(',')[1], 'base64'));
  await student.click('#profileBtn');
  await student.waitForSelector('.dialog #pfFile', { state: 'attached' });
  await student.setInputFiles('#pfFile', faceFile);
  await student.waitForSelector('#pfPic img.avatar-img');
  await student.waitForSelector('#profileBtn img.avatar-img');
  ok(true, 'student adds a profile picture; it shows in the top bar');
  const av = await dbOne(`SELECT octet_length(data) AS n, mime FROM avatars a JOIN users u ON u.id = a.user_id WHERE u.email = 'juan@student.edu'`);
  ok(av && av.mime === 'image/jpeg' && av.n < 60000, 'picture cropped and shrunk (' + (av && Math.round(av.n / 1024)) + ' KB)');
  await student.fill('#pfNo', '2024-0001A');
  await shot(student, '06b-profile');
  await student.click('.dialog .btn.primary');
  ok(await toastSays(student, 'Profile saved'), 'student edits their profile');
  const avUrl = await student.getAttribute('#profileBtn img', 'src');
  const avStatus = await teacher.evaluate(async (u) => { const r = await fetch(u); return r.status + ' ' + r.headers.get('content-type'); }, avUrl);
  ok(avStatus === '200 image/jpeg', 'teacher can load the student picture');
  ok((await fetch(BASE + avUrl)).status === 401, 'pictures need sign-in');
  await shot(student, '06-student-dashboard');
  await student.click('#startbox a.btn.primary');
  await student.waitForSelector('#screen-rules:not([hidden])');
  ok((await student.textContent('#whoName')) === 'Juan Dela Cruz', 'exam page knows the signed-in student');
  await student.check('#agree');
  await student.fill('#examPassword', 'wrong');
  await student.click('#startBtn');
  await student.waitForSelector('#startError:not([hidden])');
  ok((await student.textContent('#startError')).includes('password is incorrect'), 'wrong exam password refused');
  await student.fill('#examPassword', 'OHM');
  await student.click('#startBtn');
  await student.waitForSelector('#screen-exam:not([hidden])');
  ok((await student.$$('.question')).length === 6, '6 questions shown');
  await student.waitForFunction(() => { const i = document.querySelector('.q-image img'); return i && i.complete && i.naturalWidth > 0; });
  ok(true, 'uploaded picture loads for the student');
  // answer everything correctly
  const qs = await student.$$eval('.question', (els) => els.map((e) => ({ id: e.dataset.id, text: e.querySelector('.q-text').textContent })));
  for (const q of qs) {
    const li = `.question[data-id="${q.id}"]`;
    if (q.text.includes('resistance')) await student.click(`${li} .choice:has-text("Ohm")`);
    else if (q.text.includes('amperes') || q.text.includes('Power')) await student.check(`${li} input[value=TRUE]`);
    else if (q.text.includes('1 kΩ')) await student.click(`${li} .choice:has-text("1000")`);
    else if (q.text.includes('V = I')) await student.fill(`${li} input.blank`, 'r');
    else await student.fill(`${li} textarea`, 'Voltage equals current times resistance.');
  }
  await shot(student, '07-exam-screen');
  await student.click('#submitBtn'); await student.click('#confirmYes');
  await student.waitForSelector('#screen-result:not([hidden])');
  ok((await student.textContent('#resultScore')).includes('5 / 10'), 'auto-graded 5 of 10 (essay pending): ' + await student.textContent('#resultScore'));
  await student.click('#resultBack');
  await student.waitForSelector('.item:has-text("EEE 150 Quiz 1")');
  ok((await student.textContent('#list')).includes('Completed'), 'dashboard moves the exam to Completed');
  await student.waitForSelector('#startbox .scorebox');
  await shot(student, '08-student-completed');

  // ── Teacher grades the essay and allows a retake ──
  await teacher.goto(BASE + '/teacher#exams');
  await teacher.click('a[href^="#results/"]');
  await teacher.waitForSelector('[data-answers]');
  ok((await teacher.textContent('.statgrid')).includes('Essays to grade'), 'results page shows stats');
  { const ov = await teacher.evaluate(async () => (await fetch('/api/teacher/overview')).json());
    ok(ov.ok && ov.counts.classes >= 1 && ov.handedIn.length >= 1 && ov.latest.length >= 1 && ov.exams.some((x) => x.to_review >= 1), 'overview counts hand-ins, latest results and exams to review'); }
  const backT = teacher.url(), backA = admin.url();
  { const m = await admin.evaluate(async () => (await fetch('/api/admin/monitor')).json());
    const g = m.storage && m.storage.database;
    ok(m.ok && g.bytes > 0 && g.limit === 512 * 1048576 && g.groups.some((x) => x.id === 'answers' && x.bytes > 0) && m.storage.disk && m.storage.disk.total > 0, 'admin storage monitor: database size, parts and server disk');
    ok(!m.items.some((i) => i.tag === 'Storage'), 'no storage warning when there is room');
    const post = (b) => admin.evaluate(async (body) => (await fetch('/api/admin/settings', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' }, body: JSON.stringify(body) })).json(), b);
    await post({ dbLimitMb: 1 });
    const m2 = await admin.evaluate(async () => (await fetch('/api/admin/monitor')).json());
    ok(m2.items.some((i) => i.tag === 'Storage' && i.tone === 'bad'), 'database over its limit shows in Needs your attention');
    await post({ dbLimitMb: 512 });
    await admin.goto(BASE + '/admin#overview'); await admin.waitForSelector('.dash-storage');
    ok((await admin.textContent('.dash-storage')).includes('of 512 MB') && await admin.isVisible('.dash-attn'), 'admin Overview shows Storage and Needs your attention'); }
  await teacher.goto(BASE + '/teacher#home'); await teacher.waitForSelector('.dash-attn');
  ok((await teacher.textContent('.dash-attn')).includes('Open results'), 'teacher Overview lists exams with answers to check');
  await admin.goto(backA); await teacher.goto(backT); await teacher.waitForSelector('[data-answers]');
  ok(await teacher.isVisible('tr:has-text("Juan Dela Cruz") img.avatar-img'), 'results show the student picture');
  await teacher.click('[data-answers]');
  await teacher.waitForSelector('.dialog [data-pts]');
  const essayInput = await teacher.$('.dialog .resp:has-text("Explain Ohm") [data-pts]');
  await essayInput.fill('4');
  await shot(teacher, '09-grading');
  await teacher.click('.dialog .btn.primary');
  ok(await toastSays(teacher, '9 / 10'), 'essay graded: score 9 / 10');
  await teacher.check('[data-retake]');
  await sleep(300);
  const att = await dbOne(`SELECT * FROM attempts ORDER BY started_at LIMIT 1`);
  ok(att.allow_retake === true && att.score === 9 && att.pending_essays === 0, 'retake allowed and score saved in the database');

  // ── Essay grading sheet: download (codes, no names), fill in, upload with a preview, save ──
  const essSheet = await teacher.evaluate(async () => (await fetch('/api/teacher/exams/' + location.hash.split('/')[1] + '/essays.csv')).text());
  const sheetRows = parseCsv(essSheet);
  ok(sheetRows[0].join() === 'Code,Student,Question No.,Question,Model answer / rubric,Student answer,Max points,Points,Comment' && sheetRows.length === 2
    && sheetRows[1][1] === 'Student 1' && sheetRows[1][7] === '4' && !essSheet.includes('Juan') && !essSheet.includes('@'), 'the essay sheet has one row per essay, a code and no names or emails');
  sheetRows[1][7] = '3/5'; sheetRows[1][8] = 'Explains V = IR but no example.';
  const badRow = ['E00000000.00000000', 'Student 9', '', '', '', '', '5', '2', ''];
  await teacher.setInputFiles('#essayUpload', { name: 'essays.csv', mimeType: 'text/csv', buffer: Buffer.from(toCsv([sheetRows[0], sheetRows[1], badRow])) });
  await teacher.waitForSelector('#essayPreview');
  const essPv = await teacher.textContent('.dialog');
  ok(essPv.includes('Juan Dela Cruz') && essPv.includes('3') && essPv.includes('not an essay answer of this exam') && essPv.includes('Save 1 score'), 'the upload shows a preview (before 4, new 3) and the row with a wrong code');
  await shot(teacher, '30-essay-upload');
  ok((await dbOne('SELECT score FROM attempts WHERE id = $1', [att.id])).score === 9, 'nothing is saved before clicking Save');
  await teacher.click('.dialog .btn.primary:has-text("Save")');
  ok(await toastSays(teacher, 'Saved 1 essay score'), 'essay scores saved');
  const essEg = await dbOne(`SELECT a.score, a.percent, r.feedback FROM attempts a JOIN responses r ON r.attempt_id = a.id AND r.type = 'ESSAY' WHERE a.id = $1`, [att.id]);
  ok(essEg.score === 8 && Number(essEg.percent) === 80 && essEg.feedback === 'Explains V = IR but no example.', 'the uploaded points recalculate the score (8 / 10) and keep the comment');
  sheetRows[1][7] = '4'; // back to 4 (later tests expect 9 / 10)
  await teacher.setInputFiles('#essayUpload', { name: 'essays.csv', mimeType: 'text/csv', buffer: Buffer.from(toCsv(sheetRows)) });
  await teacher.waitForSelector('#essayPreview'); await teacher.click('.dialog .btn.primary:has-text("Save")'); await teacher.waitForSelector('#essayPreview', { state: 'detached' });
  ok((await dbOne('SELECT score FROM attempts WHERE id = $1', [att.id])).score === 9, 'a second upload changes the score back (9 / 10)');

  // ── Release scores: hide them, then release them from the Results page ──
  await teacher.waitForSelector('#releaseBtn:has-text("Hide scores")'); await teacher.click('#releaseBtn');
  await teacher.waitForSelector('#releaseBtn:has-text("Release scores")');
  const relHidden = await student.evaluate(async () => (await (await fetch('/api/student/dashboard')).json()).exams.find((x) => x.title === 'EEE 150 Quiz 1').attempt);
  ok(relHidden.score === null, 'with scores hidden, the student does not get the score');
  await teacher.click('#releaseBtn'); await teacher.waitForSelector('#releaseBtn:has-text("Hide scores")');
  const relShown = await student.evaluate(async () => (await (await fetch('/api/student/dashboard')).json()).exams.find((x) => x.title === 'EEE 150 Quiz 1').attempt);
  ok(Number(relShown.score) === 9, 'after "Release scores to students", the student sees the score (' + relShown.score + ')');

  // ── Student retakes, switches tab → voided ──
  await student.goto(BASE + '/student');
  await student.waitForSelector('#startbox a.btn.primary');
  ok((await student.textContent('#startbox')).includes('take this exam again'), 'student sees the retake');
  await student.click('#startbox a.btn.primary');
  await student.waitForSelector('#screen-rules:not([hidden])');
  await student.check('#agree'); await student.fill('#examPassword', 'ohm'); await student.click('#startBtn');
  await student.waitForSelector('#screen-exam:not([hidden])');
  await student.evaluate(() => { Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' }); document.dispatchEvent(new Event('visibilitychange')); });
  await student.waitForSelector('#voidModal:not([hidden])', { timeout: 5000 });
  await sleep(500);
  const voided = await dbOne(`SELECT status, void_reason FROM attempts WHERE is_retake ORDER BY started_at DESC LIMIT 1`);
  ok(voided.status === 'VOIDED' && /tab/.test(voided.void_reason), 'tab switch voids the retake on the server');
  await student.evaluate(() => { delete document.visibilityState; });
  await student.click('#voidBack');
  await student.waitForSelector('#startbox .tag.bad');
  ok(true, 'dashboard shows Voided');

  // ── Credits: a teacher without access must request credits ──
  // (no free credits for this teacher, to test buying/requesting them)
  ok((await admin.evaluate(async () => (await (await fetch('/api/admin/settings', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' }, body: JSON.stringify({ signupCredits: 0 }) })).json()).settings.signupCredits)) === 0, 'admin sets free credits for new teachers to 0');
  const t2 = await newUser();
  await t2.goto(BASE + '/#signup');
  await t2.check('input[value=teacher]');
  await t2.fill('#upName', 'Pedro Reyes'); await t2.fill('#upEmail', 'pedro@school.edu'); await t2.fill('#upPass', 'teacher-pass-2');
  await t2.click('#signUp button[type=submit]');
  await t2.waitForURL(/\/teacher/);
  await t2.waitForSelector('#accessBanner:not([hidden])');
  ok(true, 'teacher without access sees the access banner');
  await t2.click('#newClass'); await t2.fill('#cName', 'Physics'); await t2.click('.dialog .btn.primary'); await t2.waitForSelector('.classcard');
  await t2.click('a[href="#questions"]'); await t2.click('#addQ'); await t2.selectOption('#qeType', 'TF'); await t2.fill('#qeText', 'g ≈ 9.8 m/s²'); await t2.check('input[name=tf][value=TRUE]');
  await t2.click('.dialog .btn.primary'); await t2.waitForSelector('#qRows td:has-text("Q001")');
  await t2.click('a[href="#exams"]'); await t2.click('a[href="#exam/new"]'); await t2.waitForSelector('#pRows [data-q]');
  await classicSecurity(t2);
  await t2.fill('#eTitle', 'Physics quiz'); await t2.check('#pAll');
  await t2.fill('#eLimit', '60'); await t2.dispatchEvent('#eLimit', 'input');
  ok(await t2.isDisabled('#pubBtn') && await t2.isVisible('#pubHint:has-text("Publishing costs 2 credits")') && await t2.isVisible('#pubHint:has-text("Not enough credits")'),
    'the editor shows the cost (60 minutes = 2 credits) and Publish is off without enough credits');
  await t2.fill('#eLimit', '25'); await t2.dispatchEvent('#eLimit', 'input');
  ok(await t2.isVisible('#pubHint:has-text("Publishing costs 1 credit")'), 'a 25-minute quiz costs 1 credit');
  await t2.fill('#eLimit', '60'); await t2.dispatchEvent('#eLimit', 'input');
  await t2.click('#saveBtn'); await toastSays(t2, 'Saved'); await t2.waitForURL(/#exam\/[0-9a-f-]{36}/);
  const noCred = await t2.evaluate(async () => { const id = location.hash.split('/')[1];
    return (await (await fetch('/api/teacher/exams/' + id, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' }, body: JSON.stringify({ publish: true }) })).json()); });
  ok(!noCred.ok && noCred.code === 'NO_CREDITS' && /needs 2 credits/.test(noCred.error), 'the server refuses to publish without enough credits');
  await t2.waitForSelector('#pubHint a[href="#account"]'); await t2.click('#pubHint a[href="#account"]');
  await t2.waitForURL(/#account/);
  await t2.waitForSelector('#askSend');
  ok(await t2.isVisible('#askPanel') && await t2.isHidden('#buyPanel'), 'payments hidden: teacher sees "Request an access code"');
  await t2.check('input[name=askKind][value=credits]'); await t2.fill('#askAmount', '10'); await t2.fill('#askMsg', 'Physics, 2 classes');
  await t2.click('#askSend');
  ok(await toastSays(t2, 'Request sent'), 'access request sent');
  await shot(t2, '10-teacher-account');
  await admin.goto(BASE + '/admin#requests');
  await admin.waitForSelector('[data-approve]');
  await admin.waitForFunction(() => document.querySelector('#reqBadge').textContent === '1');
  ok(true, 'admin sees 1 waiting request');
  await shot(admin, '11-admin-requests');
  await admin.click('[data-approve]'); await admin.click('.dialog .btn.primary');
  await admin.waitForSelector('.tag.ok');
  await t2.goto(BASE + '/teacher#exams'); await t2.waitForSelector('a[href^="#exam/"]:has-text("Edit")');
  await t2.click('a[href^="#exam/"]:has-text("Edit")');
  await t2.waitForSelector('#pubBtn');
  await t2.click('#pubBtn');
  ok(await toastSays(t2, '2 credits used'), 'publishing a 60-minute exam uses 2 credits');
  const pedro = await dbOne(`SELECT credits FROM users WHERE email = 'pedro@school.edu'`);
  ok(pedro.credits === 8, 'teacher has 8 credits left');
  await t2.waitForSelector('#pubHint:has-text("Paid for")');
  await t2.fill('#eLimit', '90'); await t2.dispatchEvent('#eLimit', 'input');
  ok(await t2.isVisible('#pubHint:has-text("1 credit more")'), 'making the published exam longer shows the extra cost');
  await t2.click('#saveBtn');
  ok(await toastSays(t2, '1 more credit used'), 'saving it 90 minutes long uses 1 more credit');
  ok((await dbOne(`SELECT credits FROM users WHERE email = 'pedro@school.edu'`)).credits === 7, 'teacher has 7 credits left');
  await t2.waitForSelector('#pubHint:has-text("Paid for")');
  await t2.fill('#eLimit', '60'); await t2.dispatchEvent('#eLimit', 'input'); await t2.click('#saveBtn'); await toastSays(t2, 'Saved');
  ok((await dbOne(`SELECT credits FROM users WHERE email = 'pedro@school.edu'`)).credits === 7, 'a shorter time limit costs nothing (and gives nothing back)');

  // ── Payment methods: bank transfer with a receipt picture ──
  await admin.goto(BASE + '/admin#settings');
  await admin.waitForSelector('#sBankOn');
  await admin.check('#sPayOn'); await admin.check('#sBankOn'); await admin.fill('#sBank', 'Bank: BDO\nAccount name: ABNJ Works\nAccount number: 0012 3456 7890');
  await admin.check('#sPpOn'); await admin.fill('#sPpLink', 'https://paypal.me/abnjworks');
  await admin.click('#sSave');
  ok(await toastSays(admin, 'Settings saved'), 'admin turns on payments: bank transfer and PayPal');
  await shot(admin, '13-admin-payment-settings');
  await t2.goto(BASE + '/teacher#account'); await t2.waitForSelector('.methods');
  await t2.click('.pack:has-text("30 credits")'); await t2.click('.method:has-text("Bank transfer")');
  ok(await t2.isVisible('.paydetails:has-text("0012 3456 7890")') && await t2.isVisible('.due:has-text("₱250.00")'), 'teacher sees the bank details and the amount');
  await t2.click('.method:has-text("PayPal")');
  ok((await t2.getAttribute('.paydetails a', 'href')) === 'https://paypal.me/abnjworks/250PHP', 'PayPal.me link includes the amount');
  await t2.click('.method:has-text("Bank transfer")');
  await t2.click('#request');
  ok(await toastSays(t2, 'reference number'), 'a payment needs a reference number or a receipt');
  const receipt = await t2.evaluate(() => { const c = document.createElement('canvas'); c.width = 200; c.height = 100; const g = c.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, 200, 100); g.fillText('RECEIPT', 60, 50); return c.toDataURL('image/png'); });
  await t2.setInputFiles('#rqProof', { name: 'receipt.png', mimeType: 'image/png', buffer: Buffer.from(receipt.split(',')[1], 'base64') });
  await t2.waitForSelector('#rqProofNote:has-text("attached")');
  await t2.click('#request');
  ok(await toastSays(t2, 'Request sent'), 'bank transfer sent with only a receipt picture');
  await shot(t2, '12-teacher-buy-credits');
  await admin.goto(BASE + '/admin#requests');
  await admin.waitForSelector('a:has-text("View receipt picture")');
  const proofHref = await admin.getAttribute('a:has-text("View receipt picture")', 'href');
  const proofType = await admin.evaluate(async (u) => (await fetch(u)).headers.get('content-type'), proofHref);
  ok(proofType === 'image/png' && await admin.isVisible('td:has-text("₱250.00")') && await admin.isVisible('td:has-text("Bank transfer")'), 'admin sees method, amount and the receipt');
  const proofOther = await t2.evaluate(async (u) => (await fetch(u)).status, proofHref);
  ok(proofOther === 403, 'teachers cannot open the admin receipt link');

  // ── QR code instead of account details ──
  await admin.goto(BASE + '/admin#settings'); await admin.waitForSelector('[data-qr=bank]');
  const qrPng = await admin.evaluate(() => { const c = document.createElement('canvas'); c.width = 120; c.height = 120; const g = c.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, 120, 120); g.fillStyle = '#000'; for (let i = 0; i < 12; i++) for (let j = 0; j < 12; j++) if ((i * 7 + j * 3) % 5 < 2) g.fillRect(i * 10, j * 10, 10, 10); return c.toDataURL('image/png'); });
  await admin.setInputFiles('[data-qr=bank]', { name: 'qr.png', mimeType: 'image/png', buffer: Buffer.from(qrPng.split(',')[1], 'base64') });
  ok(await toastSays(admin, 'QR code saved'), 'admin uploads a bank QR code');
  await admin.waitForSelector('img.qrthumb');
  await admin.fill('#sBank', ''); await admin.click('#sSave'); await toastSays(admin, 'Settings saved');
  await t2.goto(BASE + '/teacher#classes'); await t2.goto(BASE + '/teacher#account'); await t2.reload(); await t2.waitForSelector('.methods');
  await t2.click('.method:has-text("Bank transfer")');
  await t2.waitForSelector('.qrbox img');
  const qrShown = await t2.evaluate(async () => { const i = document.querySelector('.qrbox img'); await i.decode(); return i.naturalWidth; });
  ok(qrShown === 120 && !(await t2.isVisible('.paydetails')), 'teacher sees only the QR code, no account number');
  await shot(t2, '14-teacher-pay-qr');
  const qrStudent = await student.evaluate(async () => (await fetch('/api/teacher/payment-qr/bank')).status);
  ok(qrStudent === 403, 'students cannot see the payment QR code');

  // ── PayPal checkout (against a pretend PayPal server) ──
  const http = require('http');
  const orders = {};
  const pp = http.createServer((rq, rs) => {
    let body = ''; rq.on('data', (c) => { body += c; }); rq.on('end', () => {
      const send = (code, j) => { rs.writeHead(code, { 'Content-Type': 'application/json' }); rs.end(JSON.stringify(j)); };
      if (rq.url === '/v1/oauth2/token') return send(200, { access_token: 'tok', expires_in: 3600 });
      if (rq.headers.authorization !== 'Bearer tok') return send(401, {});
      if (rq.url === '/v2/checkout/orders' && rq.method === 'POST') {
        const id = 'ORDER' + (Object.keys(orders).length + 1); const u = JSON.parse(body).purchase_units[0];
        orders[id] = { custom_id: u.custom_id, amount: u.amount, captured: false };
        return send(201, { id, status: 'CREATED' });
      }
      const m = rq.url.match(/^\/v2\/checkout\/orders\/([^/]+)(\/capture)?$/); const o = m && orders[m[1]];
      if (!o) return send(404, { name: 'RESOURCE_NOT_FOUND' });
      const out = () => ({ id: m[1], status: 'COMPLETED', purchase_units: [{ payments: { captures: [{ id: 'CAP-' + m[1], status: 'COMPLETED', custom_id: o.custom_id, amount: o.paidAmount || o.amount }] } }] });
      if (m[2]) { if (o.captured) return send(422, { details: [{ issue: 'ORDER_ALREADY_CAPTURED' }] }); o.captured = true; return send(201, out()); }
      return send(200, out());
    });
  }).listen(0);
  Object.assign(process.env, { PAYPAL_CLIENT_ID: 'test-client', PAYPAL_CLIENT_SECRET: 'test-secret', PAYPAL_ENV: 'sandbox', PAYPAL_API_BASE: 'http://localhost:' + pp.address().port });
  await t2.goto(BASE + '/teacher#classes'); await t2.goto(BASE + '/teacher#account'); await t2.reload(); await t2.waitForSelector('.methods');
  await t2.click('.method:has-text("PayPal")');
  ok(await t2.isVisible('#ppButtons') && await t2.isVisible('text=Test mode'), 'PayPal checkout buttons area is shown (test mode)');
  const tapi = (u, b) => t2.evaluate(async ([u, b]) => (await fetch(u, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' }, body: JSON.stringify(b) })).json(), [u, b]);
  const ppBefore = (await dbOne(`SELECT credits FROM users WHERE email = 'pedro@school.edu'`)).credits;
  const bad = await tapi('/api/teacher/paypal/order', { credits: 7 });
  ok(!bad.ok, 'PayPal order for a non-package amount is refused');
  const ord = await tapi('/api/teacher/paypal/order', { credits: 30 });
  ok(ord.ok && orders[ord.id] && orders[ord.id].amount.value === '250.00' && orders[ord.id].amount.currency_code === 'PHP', 'PayPal order created for ₱250.00');
  const cap = await tapi('/api/teacher/paypal/capture', { orderId: ord.id });
  const ppAfter = (await dbOne(`SELECT credits FROM users WHERE email = 'pedro@school.edu'`)).credits;
  ok(cap.ok && cap.credits === 30 && ppAfter === ppBefore + 30, 'PayPal payment adds 30 credits at once');
  const cap2 = await tapi('/api/teacher/paypal/capture', { orderId: ord.id });
  ok(cap2.ok && (await dbOne(`SELECT credits FROM users WHERE email = 'pedro@school.edu'`)).credits === ppAfter, 'capturing the same order twice adds nothing more');
  const other = await teacher.evaluate(async (id) => (await (await fetch('/api/teacher/paypal/capture', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' }, body: JSON.stringify({ orderId: id }) })).json()).ok, ord.id);
  ok(other === false, "another teacher cannot claim someone else's PayPal payment");
  const ord2 = await tapi('/api/teacher/paypal/order', { credits: 10 });
  orders[ord2.id].paidAmount = { currency_code: 'PHP', value: '1.00' };
  const cap3 = await tapi('/api/teacher/paypal/capture', { orderId: ord2.id });
  const held = await dbOne(`SELECT status FROM credit_requests WHERE paypal_order_id = $1`, [ord2.id]);
  ok(!cap3.ok && held && held.status === 'pending', 'a PayPal amount that does not match is held for the admin');
  pp.close();
  ['PAYPAL_CLIENT_ID', 'PAYPAL_CLIENT_SECRET', 'PAYPAL_ENV', 'PAYPAL_API_BASE'].forEach((k) => delete process.env[k]);

  // ── PayMongo checkout (against a pretend PayMongo server) ──
  const sessions = {}, hooks = [];
  const pm = http.createServer((rq, rs) => {
    let body = ''; rq.on('data', (c) => { body += c; }); rq.on('end', () => {
      const send = (code, j) => { rs.writeHead(code, { 'Content-Type': 'application/json' }); rs.end(JSON.stringify(j)); };
      const pay = rq.url.match(/^\/pay\/(cs_\w+)$/);
      if (pay && sessions[pay[1]]) { sessions[pay[1]].paid = true; rs.writeHead(302, { Location: sessions[pay[1]].success_url }); return rs.end(); }
      if (rq.headers.authorization !== 'Basic ' + Buffer.from('sk_test_fake:').toString('base64')) return send(401, { errors: [{ detail: 'bad key' }] });
      if (rq.url === '/v1/checkout_sessions' && rq.method === 'POST') {
        const at = JSON.parse(body).data.attributes; const id = 'cs_test' + (Object.keys(sessions).length + 1) + 'abcdef';
        sessions[id] = { ...at, paid: false };
        return send(200, { data: { id, attributes: { checkout_url: 'http://localhost:' + pm.address().port + '/pay/' + id } } });
      }
      if (rq.url === '/v1/webhooks' && rq.method === 'GET') return send(200, { data: hooks });
      if (rq.url === '/v1/webhooks' && rq.method === 'POST') {
        const at = JSON.parse(body).data.attributes;
        if (hooks.some((h) => h.attributes.url === at.url)) return send(400, { errors: [{ detail: 'url already exists' }] });
        hooks.push({ id: 'hook_' + (hooks.length + 1), attributes: { ...at, status: 'enabled', secret_key: 'whsk_fake' } });
        return send(200, { data: hooks[hooks.length - 1] });
      }
      const m = rq.url.match(/^\/v1\/checkout_sessions\/(cs_\w+)$/); const c = m && sessions[m[1]];
      if (!c) return send(404, { errors: [{ detail: 'not found' }] });
      const amt = c.paidAmount || c.line_items[0].amount;
      return send(200, { data: { id: m[1], attributes: { payments: c.paid ? [{ id: 'pay_' + m[1], attributes: { status: 'paid', amount: amt, currency: 'PHP', source: { type: 'gcash' } } }] : [] } } });
    });
  }).listen(0);
  Object.assign(process.env, { PAYMONGO_SECRET_KEY: 'sk_test_fake', PAYMONGO_API_BASE: 'http://localhost:' + pm.address().port });
  const credOf = async () => (await dbOne(`SELECT credits FROM users WHERE email = 'pedro@school.edu'`)).credits;
  ok(!(await tapi('/api/teacher/paymongo/checkout', { credits: 30 })).ok, 'PayMongo checkout is refused while the admin has not turned it on');
  await admin.goto(BASE + '/admin#settings'); await admin.reload(); await admin.waitForSelector('#sPmOn');
  await admin.waitForSelector('#sPmStatus:has-text("PayMongo is connected")');
  ok(await admin.isVisible('#sPmStatus:has-text("test mode")') && await admin.isVisible('#sPmHook'), 'admin sees PayMongo connected (test mode) and the button to connect payment notifications');
  await admin.click('#sPmHook');
  ok(await toastSays(admin, 'Payment notifications are on'), 'admin connects payment notifications (PayMongo webhook made from the site)');
  await admin.waitForSelector('#sPmStatus:has-text("Payment notifications are on")');
  ok(hooks.length === 1 && /\/api\/paymongo\/webhook$/.test(hooks[0].attributes.url) && hooks[0].attributes.events[0] === 'checkout_session.payment.paid' && !(await admin.isVisible('#sPmHook')),
    'the webhook points at /api/paymongo/webhook for paid checkouts');
  const hookAgain = await admin.evaluate(async () => (await (await fetch('/api/admin/paymongo/webhook', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' }, body: '{}' })).json()));
  ok(hookAgain.ok && hookAgain.created === false && hooks.length === 1, 'connecting again reuses the same PayMongo webhook');
  await admin.fill('#sPmMethods', 'gcash, venmo'); await admin.check('#sPmOn'); await admin.click('#sSave');
  ok(await toastSays(admin, 'PayMongo methods'), 'an unknown PayMongo method name is refused');
  await admin.fill('#sPmMethods', 'gcash, maya, card, qrph'); await admin.fill('#sBizEmail', 'hello@example.com'); await admin.fill('#sBizAddr', 'Quezon City, Philippines');
  await admin.click('#sSave'); await toastSays(admin, 'Settings saved');
  await t2.goto(BASE + '/teacher#classes'); await t2.goto(BASE + '/teacher#account'); await t2.reload(); await t2.waitForSelector('.methods');
  await t2.click('label.pack:has(input[value="30"])');
  await t2.click('.method:has-text("GCash, Maya or card")');
  ok(await t2.isVisible('#pmPay:has-text("₱250")') && await t2.isVisible('#payBox >> text=Test mode'), 'teacher sees the PayMongo pay button for ₱250 (test mode)');
  const pmBefore = await credOf();
  await t2.click('#pmPay');
  ok(await toastSays(t2, '30 credits added'), 'after paying on PayMongo the teacher comes back and 30 credits are added');
  ok(await credOf() === pmBefore + 30 && !/paid=1/.test(t2.url()), 'credits are in the account and the address is cleaned up');
  const first = Object.values(sessions)[0];
  ok(first.line_items[0].amount === 25000 && first.payment_method_types.join(',') === 'gcash,paymaya,card,qrph' && /\/teacher\?paid=1#account$/.test(first.success_url),
    'PayMongo was asked for ₱250.00 with GCash, Maya, card and QR Ph');
  const again = await tapi('/api/teacher/paymongo/confirm', {});
  ok(again.ok && again.added === 0 && await credOf() === pmBefore + 30, 'confirming again adds nothing more');
  // the webhook adds the credits when the teacher never comes back
  const co2 = await tapi('/api/teacher/paymongo/checkout', { credits: 10 });
  const id2 = Object.keys(sessions)[1]; sessions[id2].paid = true;
  const hook = async (id, secret) => {
    const raw = JSON.stringify({ data: { attributes: { type: 'checkout_session.payment.paid', data: { id } } } });
    const t = Math.floor(Date.now() / 1000); const sig = require('crypto').createHmac('sha256', secret).update(t + '.' + raw).digest('hex');
    return (await fetch(BASE + '/api/paymongo/webhook', { method: 'POST', headers: { 'Content-Type': 'application/json', 'Paymongo-Signature': 't=' + t + ',te=' + sig + ',li=' }, body: raw })).status;
  };
  ok(co2.ok && await hook(id2, 'whsk_wrong') === 401 && await credOf() === pmBefore + 30, 'a webhook with a wrong signature is refused');
  ok(await hook(id2, 'whsk_fake') === 200 && await credOf() === pmBefore + 40, 'the signed PayMongo webhook adds the credits');
  ok(await hook(id2, 'whsk_fake') === 200 && await credOf() === pmBefore + 40, 'the same webhook sent twice adds nothing more');
  // an amount that does not match is held for the admin
  await tapi('/api/teacher/paymongo/checkout', { credits: 10 });
  const id3 = Object.keys(sessions)[2]; Object.assign(sessions[id3], { paid: true, paidAmount: 100 });
  const c3 = await tapi('/api/teacher/paymongo/confirm', {});
  const held3 = await dbOne(`SELECT status FROM credit_requests WHERE reference = $1`, ['pay_' + id3]);
  ok(c3.held === 1 && held3 && held3.status === 'pending' && await credOf() === pmBefore + 40, 'a PayMongo amount that does not match is held for the admin');
  // a day pass: unlimited publishing for 24 hours
  await t2.goto(BASE + '/teacher#classes'); await t2.goto(BASE + '/teacher#account'); await t2.reload(); await t2.waitForSelector('.methods');
  await t2.click('label.pack:has(input[value="d1"])');
  await t2.click('.method:has-text("GCash, Maya or card")');
  ok(await t2.isVisible('#pmPay:has-text("₱49")') && await t2.isVisible('.due:has-text("1-day pass")'), 'teacher can buy a 1-day pass for ₱49');
  await t2.click('#pmPay');
  ok(await toastSays(t2, '1-day pass is on'), 'after paying, the day pass is on');
  const passLast = Object.values(sessions).pop();
  const until = (await dbOne(`SELECT teacher_until FROM users WHERE email = 'pedro@school.edu'`)).teacher_until;
  ok(passLast.line_items[0].amount === 4900 && /1-day pass/.test(passLast.line_items[0].name) && until && new Date(until) - Date.now() > 23.9 * 3600000,
    'PayMongo was asked for ₱49.00 for a 1-day pass, which lasts 24 hours');
  await t2.goto(BASE + '/teacher#exam/new'); await t2.waitForSelector('#pubHint:has-text("Day pass")');
  ok(!(await t2.isDisabled('#pubBtn')), 'with a day pass the editor says publishing is free');
  await dbOne(`UPDATE users SET teacher_until = NULL WHERE email = 'pedro@school.edu' RETURNING id`);
  pm.close();
  ['PAYMONGO_SECRET_KEY', 'PAYMONGO_API_BASE'].forEach((k) => delete process.env[k]);

  // ── Policy pages (asked for by payment providers) ──
  const pol = await student.evaluate(async () => Promise.all(['/about', '/pricing', '/terms', '/privacy', '/refunds'].map(async (u) => { const r = await fetch(u); return r.status + ' ' + (await r.text()); })));
  ok(pol[1].includes('1-day pass') && pol[1].includes('30 minutes of exam time'), 'Pricing shows the day passes and 1 credit per 30 minutes');
  ok(pol.every((x) => x.startsWith('200 ')) && pol[1].includes('₱250') && pol[1].includes('Free') && pol[4].includes('recurring payments') && pol[3].includes('10173') && pol[0].includes('hello@example.com'),
    'About, Pricing (in PHP), Terms, Privacy and Refunds pages are public');
  await student.goto(BASE + '/pricing'); await shot(student, '14b-pricing');

  // ── Random sets: students don't see the bank size ──
  const randExam = await teacher.evaluate(async () => {
    const post = async (u, b) => (await fetch(u, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' }, body: JSON.stringify(b) })).json();
    const cls = (await (await fetch('/api/teacher/classes')).json()).classes[0];
    const ids = (await (await fetch('/api/teacher/questions')).json()).questions.filter((q) => q.type !== 'ESSAY').map((q) => q.id);
    const x = (await post('/api/teacher/exams', { classId: cls.id, title: 'Random quiz', questionIds: ids, pickCount: 3, timeLimitMinutes: 10,
      startAt: new Date(Date.now() - 60000).toISOString(), endAt: new Date(Date.now() + 3600000).toISOString() })).exam;
    await post('/api/teacher/exams/' + x.id, { publish: true });
    return { id: x.id, pool: ids.length };
  });
  await student.goto(BASE + '/exam?id=' + randExam.id);
  await student.waitForSelector('#screen-rules:not([hidden])');
  const factQ = (await student.textContent('#factQuestions')).trim();
  const examInfo = await student.evaluate(async (id) => (await fetch('/api/attempt', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' }, body: JSON.stringify({ action: 'getExam', examId: id }) })).json(), randExam.id);
  ok(factQ === '3' && examInfo.exam.poolSize === undefined && !JSON.stringify(examInfo).replace(/randomSnapshots/g, '').includes('random'), 'random set: student sees "' + factQ + '" questions, not the bank size (' + randExam.pool + ')');

  // ── Pick per question type (1 multiple choice + 1 true/false per student) ──
  const typeExam = await teacher.evaluate(async () => {
    const post = async (u, b) => (await fetch(u, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' }, body: JSON.stringify(b) })).json();
    const cls = (await (await fetch('/api/teacher/classes')).json()).classes[0];
    const ids = (await (await fetch('/api/teacher/questions')).json()).questions.filter((q) => q.type === 'MC' || q.type === 'TF').map((q) => q.id);
    const x = (await post('/api/teacher/exams', { classId: cls.id, title: 'Type quiz', questionIds: ids, timeLimitMinutes: 10, options: { typePicks: [{ type: 'MC', count: 1 }, { type: 'TF', count: 1 }] },
      startAt: new Date(Date.now() - 60000).toISOString(), endAt: new Date(Date.now() + 3600000).toISOString() })).exam;
    await post('/api/teacher/exams/' + x.id, { publish: true });
    return x.id;
  });
  await teacher.goto(BASE + '/teacher#exam/' + typeExam); await teacher.waitForSelector('#typePicks [data-ptype="MC"]');
  ok((await teacher.inputValue('#typePicks [data-ptype="MC"]')) === '1' && (await teacher.textContent('#pSum')).includes('1 multiple choice, 1 true/false'), 'exam editor shows the per-type picks');
  const typeInfo = await student.evaluate(async (id) => {
    const post = async (b) => (await fetch('/api/attempt', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' }, body: JSON.stringify(b) })).json();
    const g = await post({ action: 'getExam', examId: id });
    const st = await post({ action: 'start', examId: id, env: { monitorCheck: 'supported', userAgent: navigator.userAgent } });
    return { count: g.exam.questionCount, types: st.questions.map((q) => q.type).sort().join(',') };
  }, typeExam);
  ok(typeInfo.count === 2 && typeInfo.types === 'MC,TF', 'student gets 1 multiple choice + 1 true/false (' + typeInfo.types + ')');

  // ── Points override: every question worth 2 in this exam (the bank is not changed) ──
  const ptsExam = await teacher.evaluate(async () => {
    const post = async (u, b) => (await fetch(u, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' }, body: JSON.stringify(b) })).json();
    const cls = (await (await fetch('/api/teacher/classes')).json()).classes[0];
    const qs = (await (await fetch('/api/teacher/questions')).json()).questions.filter((q) => q.type === 'MC' || q.type === 'TF');
    const x = (await post('/api/teacher/exams', { classId: cls.id, title: 'Points quiz', questionIds: qs.map((q) => q.id), timeLimitMinutes: 10,
      options: { typePicks: [{ type: 'MC', count: 1 }, { type: 'TF', count: 1 }], pointsRule: { mode: 'TYPE', byType: { MC: 2, TF: 3 } } },
      startAt: new Date(Date.now() - 60000).toISOString(), endAt: new Date(Date.now() + 3600000).toISOString() })).exam;
    await post('/api/teacher/exams/' + x.id, { publish: true });
    return x.id;
  });
  await teacher.goto(BASE + '/teacher#exam/' + ptsExam); await teacher.waitForSelector('#ptsBox [data-ptspt="TF"]');
  ok((await teacher.inputValue('#ePtsMode')) === 'TYPE' && (await teacher.inputValue('#ptsBox [data-ptspt="TF"]')) === '3', 'exam editor shows points per question type');
  await teacher.selectOption('#ePtsMode', 'ALL'); await teacher.fill('#ePtsAll', '2');
  ok(/— \d+ points/.test(await teacher.textContent('#pSum')), 'exam editor totals use the exam points');
  await teacher.selectOption('#ePtsMode', 'TYPE');
  const ptsInfo = await student.evaluate(async (id) => {
    const post = async (b) => (await fetch('/api/attempt', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' }, body: JSON.stringify(b) })).json();
    const st = await post({ action: 'start', examId: id, env: { monitorCheck: 'supported', userAgent: navigator.userAgent } });
    const sub = await post({ action: 'submit', attemptId: st.attemptId, answers: {} });
    return { points: st.questions.map((q) => q.type + q.points).sort().join(','), max: sub.maxScore, err: sub.error || st.error };
  }, ptsExam);
  ok(ptsInfo.points === 'MC2,TF3' && ptsInfo.max === 5, 'points per type: every student out of 5 (' + JSON.stringify(ptsInfo) + ')');

  // ── Symbol buttons in the question editor ──
  await teacher.goto(BASE + '/teacher#questions'); await teacher.waitForSelector('#addQ');
  await teacher.click('#addQ'); await teacher.waitForSelector('.dialog #qeType');
  await teacher.selectOption('#qeType', 'FIB'); await teacher.waitForSelector('#qeFib');
  await teacher.fill('#qeFib', '122.5  1% V'); await teacher.focus('#qeFib');
  await teacher.evaluate(() => { const i = document.querySelector('#qeFib'); i.setSelectionRange(6, 6); });
  await teacher.click('#qeSyms [data-sym="±"]');
  await teacher.click('#qeText'); await teacher.click('#qeSyms [data-sym="Ω"]');
  ok((await teacher.inputValue('#qeFib')) === '122.5 ± 1% V' && (await teacher.inputValue('#qeText')) === 'Ω', 'symbol buttons insert ± and Ω where the cursor is');
  await teacher.keyboard.press('Escape');

  // ── Fill in the blank: number ranges, units, close numbers and close spellings ──
  const fibExam = await teacher.evaluate(async () => {
    const post = async (u, b) => (await fetch(u, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' }, body: JSON.stringify(b) })).json();
    const cls = (await (await fetch('/api/teacher/classes')).json()).classes[0];
    const mk = async (code, text, answer) => (await post('/api/teacher/questions', { type: 'FIB', code, text, answer, points: 1 })).question.id;
    const ids = [await mk('FIB-R1', 'Receiving-end voltage is ____ V.', '122.1-122.9 V'), await mk('FIB-R2', 'Sending-end voltage is ____ V.', '122.5 ± 1% V'),
      await mk('FIB-R3', 'Line current is ____ A.', '50.0 ± 0.2'), await mk('FIB-S1', 'The voltage rise at a light load is the ____ effect.', 'Ferranti')];
    const x = (await post('/api/teacher/exams', { classId: cls.id, title: 'Range quiz', questionIds: ids, timeLimitMinutes: 10, shuffleQuestions: false,
      startAt: new Date(Date.now() - 60000).toISOString(), endAt: new Date(Date.now() + 3600000).toISOString() })).exam;
    await post('/api/teacher/exams/' + x.id, { publish: true });
    return { id: x.id, ids };
  });
  const fibRes = await student.evaluate(async ({ id, ids }) => {
    const post = async (b) => (await fetch('/api/attempt', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' }, body: JSON.stringify(b) })).json();
    const st = await post({ action: 'start', examId: id, env: { monitorCheck: 'supported', userAgent: navigator.userAgent } });
    const answers = { [ids[0]]: '122.48 V', [ids[1]]: '123.6 kV', [ids[2]]: '50.3', [ids[3]]: 'Feranti' };
    return post({ action: 'submit', attemptId: st.attemptId, answers });
  }, fibExam);
  ok(fibRes.score === 2 && fibRes.maxScore === 4, 'number ranges: 122.48 V and 123.6 kV count, 50.3 and "Feranti" do not (' + fibRes.score + ' / ' + fibRes.maxScore + ')');
  await teacher.goto(BASE + '/teacher#results/' + fibExam.id); await teacher.waitForSelector('[data-answers]');
  ok((await teacher.textContent('#aRows')).includes('3 to check'), 'results flag 3 answers to check');
  await teacher.click('[data-answers]'); await teacher.waitForSelector('.dialog [data-give]');
  const notes = await teacher.textContent('.dialog');
  ok(notes.includes('Different unit') && notes.includes('Close number') && notes.includes('Close spelling'), 'answers show the unit, close number and spelling notes');
  await teacher.click('.dialog .resp:has-text("Ferranti") [data-give]');
  await teacher.click('.dialog .btn.primary');
  ok(await toastSays(teacher, '3 / 4'), 'one click gives the points for the close spelling: 3 / 4');
  await teacher.waitForSelector('[data-answers]');
  ok(!(await teacher.textContent('#aRows')).includes('to check'), 'saving clears "to check"');

  // ── Fill in the blank with several blanks: one box per blank, partial points ──
  await teacher.goto(BASE + '/teacher#questions'); await teacher.waitForSelector('#addQ');
  await teacher.click('#addQ'); await teacher.waitForSelector('.dialog #qeType');
  await teacher.selectOption('#qeType', 'FIB');
  await teacher.fill('#qeText', 'The load draws $V_S$ = ____ V and $I_S$ = ____ A.');
  await teacher.waitForSelector('[data-fibn="1"]');
  await teacher.waitForSelector('#qePreview:not([hidden]) .katex');
  ok((await teacher.locator('#qePreview .blank-line').count()) === 2 && (await teacher.locator('#qePreview .katex').count()) === 2,
    'the editor shows how students will see it: the math drawn and one answer line per blank');
  await teacher.fill('[data-fibn="0"]', '120 ± 1% V'); await teacher.fill('[data-fibn="1"]', '5 ± 1% A | five');
  await teacher.fill('#qePoints', '2'); await teacher.fill('#qeCode', 'FIB-2B');
  await teacher.click('.dialog .ft .btn.primary'); await toastSays(teacher, 'Question saved');
  const twoB = await dbOne(`SELECT id, answer FROM questions WHERE code = 'FIB-2B'`);
  ok(twoB && twoB.answer === '120 ± 1% V ; 5 ± 1% A | five', 'the editor shows one answer box per blank and saves them in order (' + (twoB && twoB.answer) + ')');
  const twoExam = await teacher.evaluate(async (qid) => {
    const post = async (u, b) => (await fetch(u, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' }, body: JSON.stringify(b) })).json();
    const cls = (await (await fetch('/api/teacher/classes')).json()).classes[0];
    const x = (await post('/api/teacher/exams', { classId: cls.id, title: 'Two blanks quiz', questionIds: [qid], timeLimitMinutes: 10,
      startAt: new Date(Date.now() - 60000).toISOString(), endAt: new Date(Date.now() + 3600000).toISOString() })).exam;
    await post('/api/teacher/exams/' + x.id, { publish: true });
    return x.id;
  }, twoB.id);
  await student.goto(BASE + '/exam?id=' + twoExam);
  await student.waitForSelector('#screen-rules:not([hidden])'); await student.check('#agree'); await student.click('#startBtn');
  await student.waitForSelector('#screen-exam:not([hidden])');
  const lines = await student.$$eval('#questions .blank-line', (ls) => ls.map((l) => [l.querySelector('.bl-tag').textContent, l.querySelector('.bl-label').textContent.replace(/\s+/g, ''), (l.querySelector('.bl-unit') || {}).textContent]));
  ok(lines.length === 2 && lines[0][0] === 'a)' && lines[1][0] === 'b)' && lines[0][2] === 'V' && lines[1][2] === 'A' && (await student.locator('#questions .blank-line .katex').count()) === 2,
    'students see one answer line per blank: a) V_S = [box] V, b) I_S = [box] A, with the math drawn (' + JSON.stringify(lines) + ')');
  ok((await student.textContent('#questions .q-text')).includes('The load draws'), 'the explanation stays on top');
  const auto = await student.evaluate(() => {
    const b = EWQ.blankLines('For a 10-kVA unit with V_R = 1.360% and V_X = 1.179%, the full-load regulation is ____% at unity pf and ____% at 0.85 pf lagging.');
    const box = EWQ.blankLinesEl('a) V_R = ____ % b) ____ %', [], null).el;
    return { text: EWQ.autoMath('V_R = 1.7%, I_{sc}, 10^-3, file_name, ____'), b, cells: Array.from(box.querySelectorAll('.blank-line')).map((r) => r.children.length) };
  });
  ok(auto.text === '$V_{R}$ = 1.7%, $I_{sc}$, $10^{-3}$, file_name, ____', 'V_R, I_{sc} and 10^-3 typed without dollar signs are shown as subscripts and powers (' + auto.text + ')');
  ok(auto.b.lines[0].label === 'the full-load regulation is' && auto.b.lines[0].unit === '% at unity pf' && auto.b.lines[1].label === '' && auto.b.lines[1].unit === '% at 0.85 pf lagging',
    '"… is ____% at unity pf and ____% at 0.85 pf" splits into two clean lines');
  ok(auto.cells.every((n) => n === 4), 'every answer line has the same parts, so the boxes stay lined up');
  const gen = await student.evaluate(() => EWQ.blankLines('Neglect armature reaction. a) The voltage to which it will excite on open circuit is ____ V. b) The critical resistance of the shunt circuit is ____ Ω. For a load resistance of 21 Ω: c) the terminal voltage is Vt = ____ V d) the load current is IL = ____ A.'));
  ok(gen.stem === 'Neglect armature reaction.' && gen.lines.map((l) => l.tag + l.unit).join() === 'a)V,b)Ω,c)V,d)A' && gen.lines[2].lead === 'For a load resistance of 21 Ω:' && gen.lines[2].label === 'the terminal voltage is Vt =',
    'text between two parts ("For a load resistance of 21 Ω:") gets its own line above the next answer; units stay short (' + JSON.stringify(gen.lines.map((l) => [l.tag, l.lead, l.unit])) + ')');
  const dcg = await student.evaluate(() => EWQ.blankLines('A 1200-r/min separately excited dc generator. (a) By adjusting R_adj: minimum no-load terminal voltage = ____ V; maximum no-load terminal voltage = ____ V. (b) R_adj that gives a no-load terminal voltage of 210 V = ____ Ω. (c) With R_adj from (b), the generator delivers I_A = 60 A. Terminal voltage neglecting armature reaction = ____ V. (d) Terminal voltage including armature reaction = ____ V. (e) For the condition in (d): voltage regulation = ____ %; output power = ____ kW. (f) For the condition in (d): induced torque = ____ N·m.'));
  ok(dcg.lines.map((l) => l.tag).join() === 'a),,b),c),d),e),,f)' && dcg.lines[3].lead === 'With R_adj from (b), the generator delivers I_A = 60 A.' && dcg.lines[5].lead === 'For the condition in (d):',
    '"from (b)" / "in (d)" are not new parts, and a second blank stays under its part (' + JSON.stringify(dcg.lines.map((l) => [l.tag, l.lead])) + ')');
  const escEnd = await student.evaluate(() => { const d = document.createElement('div'); EWQ.setText(d, 'Regulation is $\\frac{a}{b} \\times 100\\%$. Done'); return !!d.querySelector('.katex') && !d.textContent.includes('\\frac'); });
  ok(escEnd, 'math that ends with an escaped symbol ($… 100\\%$) is drawn too');
  await student.locator('#questions .blank-lines input.blank').nth(0).fill('120.4 V');
  ok((await student.textContent('#progress')).startsWith('0 /'), 'with one blank still empty, the question does not count as answered yet');
  await student.locator('#questions .blank-lines input.blank').nth(1).fill('7');
  await shot(student, '24-two-blanks');
  // light / dark switch: Auto → Light → Dark, remembered on this device
  const themeOf = () => student.evaluate(() => [document.documentElement.dataset.theme, document.documentElement.dataset.themePref]);
  await student.click('.topbar .theme-btn');
  ok((await themeOf()).join() === 'light,light', 'the colours switch to Light');
  await student.click('.topbar .theme-btn');
  ok((await themeOf()).join() === 'dark,dark', 'then to Dark');
  ok((await student.evaluate(() => getComputedStyle(document.body).backgroundColor)) === 'rgb(18, 21, 27)', 'the page turns dark');
  await shot(student, '24b-two-blanks-dark');
  await student.click('.topbar .theme-btn');
  ok((await themeOf())[1] === 'auto', 'and back to Auto (follows the device)');
  await student.click('#submitBtn'); await student.click('#confirmYes');
  await student.waitForSelector('#screen-result:not([hidden])');
  const twoRes = await dbOne(`SELECT r.points_earned, r.max_points, r.student_answer FROM responses r JOIN attempts a ON a.id = r.attempt_id WHERE a.exam_id = $1`, [twoExam]);
  ok(twoRes.points_earned === 1 && twoRes.max_points === 2 && twoRes.student_answer.includes('(1) 120.4 V ✓') && twoRes.student_answer.includes('(2) 7 ✗'),
    'each blank is graded on its own: 1 of 2 right gives 1 / 2 points (' + twoRes.student_answer + ')');
  const badQ = await teacher.evaluate(async () => (await (await fetch('/api/teacher/questions', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' },
    body: JSON.stringify({ type: 'FIB', text: 'a ____ b ____', answer: 'only one', code: 'FIB-BAD' }) })).json()));
  ok(badQ && !badQ.ok && String(badQ.error).includes('2 blanks: give the accepted answers for each blank'), 'a question with 2 blanks but answers for only 1 cannot be saved, with a clear message');

  // ── Pick per topic, combining the parts of a topic (Long Lines P1, P2 … → Long Lines) ──
  const partsExam = await teacher.evaluate(async () => {
    const post = async (u, b) => (await fetch(u, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' }, body: JSON.stringify(b) })).json();
    const rows = ['QuestionID,Type,Question,Choices,Answer,Points,Topic,Folder'];
    [['LL1a', 'Long Lines P1'], ['LL1b', 'Long Lines P1'], ['LL2a', 'Long Lines P2'], ['LL2b', 'Long Lines (Part 3)'], ['ML1a', 'Medium Lines P1'], ['ML2a', 'P2 - Medium Lines']]
      .forEach(([id, topic]) => rows.push(`PT-${id},TF,Statement ${id},,TRUE,1,${topic},Parts`));
    await post('/api/teacher/questions/import', { csv: rows.join('\n') });
    const ids = (await (await fetch('/api/teacher/questions')).json()).questions.filter((q) => q.code.startsWith('PT-')).map((q) => q.id);
    const cls = (await (await fetch('/api/teacher/classes')).json()).classes[0];
    const x = (await post('/api/teacher/exams', { classId: cls.id, title: 'Topic parts quiz', questionIds: ids, timeLimitMinutes: 10,
      startAt: new Date(Date.now() - 60000).toISOString(), endAt: new Date(Date.now() + 3600000).toISOString() })).exam;
    return x.id;
  });
  await teacher.goto(BASE + '/teacher#exam/' + partsExam); await teacher.waitForSelector('#combineParts');
  const ptRows = await teacher.$$eval('#topicPicks tbody tr td:first-child', (td) => td.map((x) => x.textContent.trim()));
  ok(await teacher.isChecked('#combineParts') && ptRows.length === 2 && ptRows[0].startsWith('Long Lines') && ptRows[0].includes('3 parts') && ptRows[1].startsWith('Medium Lines'),
    'pick per topic combines the parts of a topic: ' + ptRows.join(' | '));
  await teacher.fill('#topicPicks [data-topic="Long Lines"]', '3'); await teacher.fill('#topicPicks [data-topic="Medium Lines"]', '1');
  await teacher.click('#saveBtn'); await toastSays(teacher, 'Saved');
  let ptSaved = null;
  for (let i = 0; i < 50; i++) { ptSaved = await dbOne('SELECT topic_counts FROM exams WHERE id = $1', [partsExam]); if (ptSaved.topic_counts.length) break; await new Promise((r) => setTimeout(r, 200)); }
  ok(ptSaved.topic_counts.length === 2 && ptSaved.topic_counts.every((t) => t.group === true), 'saved as combined topics');
  await teacher.evaluate(async (id) => { await fetch('/api/teacher/exams/' + id, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' }, body: JSON.stringify({ publish: true }) }); }, partsExam);
  const ptSet = await student.evaluate(async (examId) => {
    const post = async (b) => (await fetch('/api/attempt', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' }, body: JSON.stringify(b) })).json();
    const st = await post({ action: 'start', examId, env: { monitorCheck: 'supported', userAgent: navigator.userAgent } });
    return st.questions.map((q) => q.text);
  }, partsExam);
  ok(ptSet.length === 4 && ptSet.filter((x) => /LL/.test(x)).length === 3 && ptSet.filter((x) => /ML/.test(x)).length === 1, 'each student gets 3 from all the Long Lines parts and 1 from Medium Lines');
  await teacher.goto(BASE + '/teacher#exams'); await teacher.goto(BASE + '/teacher#exam/' + partsExam); await teacher.waitForSelector('#combineParts');
  await teacher.uncheck('#combineParts');
  ok((await teacher.$$eval('#topicPicks tbody tr', (r) => r.length)) === 5, 'unticking shows each part as its own topic again');

  // ── Per topic (with a type) and per type together: 3 fill-in-the-blank from Long Lines, then 4 multiple choice from the rest ──
  const mixExam = await teacher.evaluate(async () => {
    const post = async (u, b) => (await fetch(u, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' }, body: JSON.stringify(b) })).json();
    const rows = ['QuestionID,Type,Question,Choices,Answer,Points,Topic,Folder'];
    for (let i = 1; i <= 4; i++) rows.push(`MX-F${i},FIB,Long line value ${i} is ____,,${i},1,Long Lines P${i % 2 + 1},Mix`);
    for (let i = 1; i <= 2; i++) rows.push(`MX-L${i},MC,Long line choice ${i},A | B | C | D,A,1,Long Lines P${i},Mix`);
    for (let i = 1; i <= 6; i++) rows.push(`MX-M${i},MC,Other choice ${i},A | B | C | D,B,1,Misc,Mix`);
    await post('/api/teacher/questions/import', { csv: rows.join('\n') });
    const ids = (await (await fetch('/api/teacher/questions')).json()).questions.filter((q) => q.code.startsWith('MX-')).map((q) => q.id);
    const cls = (await (await fetch('/api/teacher/classes')).json()).classes[0];
    return (await post('/api/teacher/exams', { classId: cls.id, title: 'Topic and type quiz', questionIds: ids, timeLimitMinutes: 10,
      startAt: new Date(Date.now() - 60000).toISOString(), endAt: new Date(Date.now() + 3600000).toISOString() })).exam.id;
  });
  await teacher.goto(BASE + '/teacher#exams'); await teacher.goto(BASE + '/teacher#exam/' + mixExam); await teacher.waitForSelector('[data-ttype="Long Lines"]');
  await teacher.selectOption('[data-ttype="Long Lines"]', 'FIB');
  await teacher.fill('#topicPicks [data-topic="Long Lines"]', '3');
  await teacher.fill('#typePicks [data-ptype="MC"]', '4');
  const mixSum = await teacher.textContent('#pSum');
  ok(mixSum.includes('each student gets 7') && mixSum.includes('3 Long Lines (fill in the blank), then 4 multiple choice from the rest'), 'per topic and per type work together: ' + mixSum.split('—').pop().trim());
  await teacher.click('#saveBtn'); await toastSays(teacher, 'Saved');
  let mixRow = null; // an earlier "Saved" message can still be showing: wait for this save to reach the database
  for (let i = 0; i < 50; i++) { mixRow = await dbOne('SELECT topic_counts, options FROM exams WHERE id = $1', [mixExam]); if (mixRow.topic_counts.length && (mixRow.options.typePicks || []).length) break; await new Promise((r) => setTimeout(r, 200)); }
  ok(mixRow.topic_counts[0].type === 'FIB' && mixRow.options.typePicks[0].type === 'MC' && mixRow.options.typePicks[0].count === 4, 'both are saved');
  await teacher.evaluate(async (id) => { await fetch('/api/teacher/exams/' + id, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' }, body: JSON.stringify({ publish: true }) }); }, mixExam);
  const mixSet = await student.evaluate(async (examId) => {
    const post = async (b) => (await fetch('/api/attempt', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' }, body: JSON.stringify(b) })).json();
    const g = await post({ action: 'getExam', examId });
    const st = await post({ action: 'start', examId, env: { monitorCheck: 'supported', userAgent: navigator.userAgent } });
    return { told: g.exam.questionCount, types: g.exam.typeCounts, qs: st.questions.map((q) => q.type + ':' + q.text) };
  }, mixExam);
  const fibs = mixSet.qs.filter((q) => q.startsWith('FIB:Long line value')).length, mcs = mixSet.qs.filter((q) => q.startsWith('MC:')).length;
  ok(mixSet.qs.length === 7 && fibs === 3 && mcs === 4 && mixSet.told === 7 && mixSet.types.FIB === 3 && mixSet.types.MC === 4,
    'each student gets 3 fill-in-the-blank from Long Lines and 4 multiple choice; the rules screen says 7 (3 FIB, 4 MC)');

  // ── Strict security: Safe Exam Browser, full screen, camera software, hands camera ──
  const sebLib = require('../src/seb');
  const mkStrict = async (title, faceMode, options) => teacher.evaluate(async ([title, faceMode, options]) => {
    const post = async (u, b) => (await fetch(u, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' }, body: JSON.stringify(b) })).json();
    const cls = (await (await fetch('/api/teacher/classes')).json()).classes[0];
    const q = (await (await fetch('/api/teacher/questions')).json()).questions.find((x) => x.type === 'TF');
    const r = await post('/api/teacher/exams', { classId: cls.id, title, questionIds: [q.id], timeLimitMinutes: 10, faceMode, allowedDevices: 'TABLET', options,
      startAt: new Date(Date.now() - 60000).toISOString(), endAt: new Date(Date.now() + 3600000).toISOString() });
    await post('/api/teacher/exams/' + r.exam.id, { publish: true });
    return r.exam.id;
  }, [title, faceMode, options]);
  const sebExam = await mkStrict('SEB quiz', 'OFF', { securityLevel: 'CUSTOM', requireSEB: true });
  // the settings file for Safe Exam Browser
  const sebFile = await (await fetch(BASE + '/seb/' + sebExam + '.seb')).text();
  ok(sebFile.includes('<key>startURL</key>') && sebFile.includes('/exam?id=' + sebExam) && sebFile.includes('<key>allowVideoCapture</key>\n  <true/>'),
    'the site makes a Safe Exam Browser settings file for the exam (start page, camera allowed)');
  // in a normal browser: the exam page explains how to open it in Safe Exam Browser; starting is refused
  await student.goto(BASE + '/exam?id=' + sebExam); await student.waitForSelector('#screen-rules:not([hidden])');
  ok(await student.isVisible('#sebPanel') && await student.isHidden('#startForm') && (await student.getAttribute('#sebOpen', 'href')).startsWith('seb://localhost'),
    'in a normal browser, a Strict exam shows "Open in Safe Exam Browser" instead of the Start button');
  await shot(student, '25-seb-required');
  const sebNo = await student.evaluate(async (examId) => (await (await fetch('/api/attempt', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' },
    body: JSON.stringify({ action: 'start', examId, env: { monitorCheck: 'supported', userAgent: navigator.userAgent } }) })).json()).code, sebExam);
  ok(sebNo === 'SEB_REQUIRED', 'starting it from a normal browser is refused');
  // opened by Safe Exam Browser: its headers prove the settings; the exam can start
  const sebCtx = await browser.newContext({ viewport: { width: 1280, height: 860 }, userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36 SEB/3.7.1' });
  const sebPage = await sebCtx.newPage(); sebPage.on('pageerror', (e) => errors.push(e.message));
  await sebPage.route('**/*', (route) => {
    const u = route.request().url();
    const key = sebLib.configKey(sebLib.settings(BASE, u.includes('/seb-check') ? 'check' : sebExam));
    route.continue({ headers: Object.assign({}, route.request().headers(), { 'x-safeexambrowser-configkeyhash': sebLib.sha256(u.split('#')[0] + key) }) });
  });
  await sebPage.goto(BASE + '/'); await sebPage.fill('#inEmail', 'juan@student.edu'); await sebPage.fill('#inPass', 'student-pass-1'); await sebPage.click('#signIn button[type=submit]');
  await sebPage.waitForURL(/\/student/);
  await sebPage.goto(BASE + '/exam?id=' + sebExam); await sebPage.waitForSelector('#screen-rules:not([hidden])');
  ok(await sebPage.isHidden('#sebPanel') && await sebPage.isVisible('#startBtn') && await sebPage.isVisible('#ruleSeb'), 'opened in Safe Exam Browser, the Start button appears');
  await sebPage.check('#agree'); await sebPage.click('#startBtn'); await sebPage.waitForSelector('#screen-exam:not([hidden])');
  // inside Safe Exam Browser a focus loss is SEB's own pop-up (it blocks other apps): recorded, no warning, no void
  for (let i = 0; i < 3; i++) {
    await sebPage.evaluate(() => window.dispatchEvent(new Event('blur'))); await sebPage.waitForTimeout(1300);
    await sebPage.evaluate(() => window.dispatchEvent(new Event('focus'))); await sebPage.waitForTimeout(1000);
  }
  const sebFocus = await dbOne(`SELECT a.status, (SELECT count(*) FROM violations v WHERE v.attempt_id = a.id AND v.detail LIKE 'Recorded (inside Safe Exam Browser%')::int AS n FROM attempts a WHERE a.exam_id = $1`, [sebExam]);
  ok(sebFocus.status === 'IN_PROGRESS' && sebFocus.n === 3 && await sebPage.isHidden('#voidModal') && await sebPage.isHidden('#focusWarnModal'),
    'inside Safe Exam Browser, a pop-up taking the focus 3 times does not void the exam; each time is recorded (' + sebFocus.n + ')');
  const sebEv = await dbOne(`SELECT v.detail FROM violations v JOIN attempts a ON a.id = v.attempt_id WHERE a.exam_id = $1 AND v.event = 'SEB'`, [sebExam]);
  ok(sebEv && sebEv.detail.includes('verified'), 'the exam starts, and Results records "Safe Exam Browser: verified"');
  await sebPage.click('#submitBtn'); await sebPage.click('#confirmYes'); await sebPage.waitForSelector('#screen-result:not([hidden])');
  ok(await sebPage.isVisible('#sebQuit') && (await sebPage.getAttribute('#sebQuit', 'href')) === '/seb-quit', 'after submitting, a "Quit Safe Exam Browser" button is shown');
  await sebPage.goto(BASE + '/seb-check'); await sebPage.waitForSelector('#cSeb.ok');
  ok((await sebPage.textContent('#cSeb')).includes('settings verified'), 'the Safe Exam Browser test page confirms it works');
  await sebCtx.close();
  // SEB for Mac with the modern engine (the camera needs it; "classic WebView" is deprecated): no header, but its JavaScript API
  ok(sebFile.includes('<key>browserWindowWebView</key>\n  <integer>3</integer>') && sebFile.includes('<key>browserMediaCaptureCamera</key>\n  <true/>'),
    'the settings file asks SEB for Mac for the modern browser engine and allows its camera');
  const macCtx = await browser.newContext({ viewport: { width: 1280, height: 860 }, userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15 SEB/3.7.1' });
  const macPage = await macCtx.newPage(); macPage.on('pageerror', (e) => errors.push(e.message));
  await macPage.addInitScript((key) => {
    window.SafeExamBrowser = { security: { configKey: '', updateKeys(cb) {
      const data = new TextEncoder().encode(location.href.split('#')[0] + key);
      crypto.subtle.digest('SHA-256', data).then((h) => { this.configKey = [...new Uint8Array(h)].map((b) => b.toString(16).padStart(2, '0')).join(''); cb(); });
    } } };
  }, sebLib.configKey(sebLib.settings(BASE, 'check')));
  await macPage.goto(BASE + '/seb-check'); await macPage.waitForSelector('#cSeb.ok');
  ok((await macPage.textContent('#cSeb')).includes('settings verified') && (await macPage.textContent('#tech')).includes('JavaScript API: yes'),
    'SEB for Mac (modern engine, no header): its JavaScript API verifies the settings on the test page');
  const wrongKey = await macPage.evaluate(async (examId) => (await (await fetch('/api/seb-key', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' },
    body: JSON.stringify({ examId, url: location.origin + '/exam?id=' + examId, configKey: 'ab'.repeat(32) }) })).json()).level, sebExam);
  ok(wrongKey === 'detected', 'a wrong key from the JavaScript API is not "verified"');
  await macCtx.close();
  // full screen: leaving it counts like leaving the exam (a warning, then void)
  const fsExam = await mkStrict('Full screen quiz', 'OFF', { securityLevel: 'CUSTOM', requireFullscreen: true, focusWarnings: 2 });
  await student.goto(BASE + '/exam?id=' + fsExam); await student.waitForSelector('#screen-rules:not([hidden])');
  ok(await student.isVisible('#ruleFullscreen'), 'the rules say the exam runs in full screen');
  await student.check('#agree'); await student.click('#startBtn'); await student.waitForSelector('#screen-exam:not([hidden])');
  const fsOn = await student.evaluate(() => !!document.fullscreenElement);
  if (fsOn) {
    await student.evaluate(() => document.exitFullscreen());
    await student.waitForSelector('#focusWarnModal:not([hidden])');
    const fsRow = await dbOne(`SELECT focus_warnings FROM attempts WHERE exam_id = $1`, [fsExam]);
    ok(fsRow.focus_warnings === 1 && (await student.textContent('#focusWarnReason')).includes('full screen') && await student.isVisible('#fsModal'),
      'leaving full screen gives a tab/window warning and a "Return to full screen" button');
  } else ok(true, 'full screen is not available in this test browser (skipped)');
  await student.goto(BASE + '/student');
  // camera software is refused; typing without hands is noted for the teacher
  const handsExam = await mkStrict('Hands quiz', 'ALWAYS', { securityLevel: 'CUSTOM', handsCamera: true, blockVirtualCamera: true, cameraWarnings: 2, phoneDetection: true });
  const virt = await student.evaluate(async (examId) => (await (await fetch('/api/attempt', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' },
    body: JSON.stringify({ action: 'start', examId, env: { monitorCheck: 'supported', camera: 'ok', cameraName: 'OBS Virtual Camera', userAgent: navigator.userAgent } }) })).json()), handsExam);
  ok(virt.code === 'VIRTUAL_CAMERA' && virt.error.includes('OBS Virtual Camera'), 'camera software (OBS Virtual Camera) is refused');
  // a pretend camera, to walk through the hands camera steps
  const fakeCam = `window.ExamCamera = (function () {
    let on = null, mode = 'face', timer = null;
    const st = () => { const c = window.__cam; if (!timer) return 'OFF'; if (c.phone) return 'PHONE_DETECTED'; return mode === 'hands' ? (c.hands ? 'OK' : 'NO_HANDS') : (c.face ? 'OK' : 'NO_FACE'); };
    let last = null, since = Date.now();
    const tick = () => { const s = st(); if (s !== last) { last = s; since = Date.now(); } if (on) on(s, Date.now() - since); };
    return { files: [], handFiles: [],
      async start(v, o) { on = o.onStatus; timer = setInterval(tick, 200); tick(); },
      async restart() {}, stop() { clearInterval(timer); timer = null; }, mirrorTo() {}, resume() {}, snapshot() { return null; }, allowHead() {},
      setMode(m) { mode = m; tick(); }, mode: () => mode, status: st, statusAge: () => Date.now() - since,
      handInfo: () => ({ count: window.__cam.hands ? 2 : 0, motion: 0, at: Date.now() }),
      cameraName: () => window.__cam.name, isVirtual: (n) => /virtual|obs/i.test(n === undefined ? window.__cam.name : n),
      async listCameras() { return [{ deviceId: 'a', label: window.__cam.name }, { deviceId: 'b', label: 'HD WebCam' }]; }, currentDeviceId: () => 'a',
      async useCamera(id) { window.__cam.name = id === 'b' ? 'HD WebCam' : window.__cam.name; } };
  })();`;
  await student.route('**/exam/camera.js', (route) => route.fulfill({ contentType: 'application/javascript', body: fakeCam }));
  await student.addInitScript(() => { window.__cam = { face: true, hands: false, phone: false, name: 'OBS Virtual Camera' }; });
  await student.goto(BASE + '/exam?id=' + handsExam); await student.waitForSelector('#screen-rules:not([hidden])');
  ok((await student.textContent('#ruleCamera')).includes('hands and desk'), 'the rules explain the hands camera and the face checks');
  await student.click('#camBtn');
  await student.waitForFunction(() => document.querySelector('#checkCamera').textContent.includes('camera software'));
  ok(await student.isVisible('#camPickWrap'), 'camera software is refused on the exam page too, with a list to choose the real camera');
  await student.selectOption('#camPick', 'b');
  await student.waitForFunction(() => document.querySelector('#checkCamera').textContent.includes('Step 2'));
  ok((await student.textContent('#camHelp')).includes('Face checked'), 'with the real camera: the face is checked first, then the student shows their hands');
  await student.evaluate(() => { window.__cam.hands = true; });
  await student.waitForFunction(() => document.querySelector('#checkCamera').textContent.includes('Hands visible'));
  await shot(student, '26-hands-camera');
  await student.check('#agree'); await student.click('#startBtn'); await student.waitForSelector('#screen-exam:not([hidden])');
  const handsAttempt = (await dbOne('SELECT id FROM attempts WHERE exam_id = $1', [handsExam])).id;
  await student.evaluate(() => { window.__cam.hands = false; });
  await student.waitForTimeout(3500); // no hands on camera for a few seconds, then keys are pressed
  for (let i = 0; i < 8; i++) await student.keyboard.press('Shift');
  await student.waitForSelector('#faceWarnModal:not([hidden])', { timeout: 15000 });
  const handRows = await dbOne(`SELECT a.warnings, (SELECT count(*) FROM violations v WHERE v.attempt_id = a.id AND v.event = 'INPUT_NO_HANDS')::int AS n FROM attempts a WHERE a.id = $1`, [handsAttempt]);
  ok((await student.textContent('#faceWarnReason')).includes('hands') && handRows.warnings === 1, 'hands out of view for a while: a camera warning');
  ok(handRows.n === 1, 'typing while no hands are on camera is noted for the teacher (no warning for that)');
  await teacher.goto(BASE + '/teacher#exams'); await teacher.goto(BASE + '/teacher#results/' + handsExam); await teacher.waitForSelector('[data-answers]');
  ok((await teacher.textContent('#aRows')).includes('to check (typing, hands not moving)'), 'Results shows it as something to check');
  await student.unroute('**/exam/camera.js');
  await student.goto(BASE + '/student');

  // ── Grade sheet (class record): columns, typed scores, an exam column, grades, CQI, Excel ──
  const gsRow = await dbOne(`SELECT x.id AS exam_id, x.class_id, a.student_id, a.score, a.max_score FROM attempts a JOIN exams x ON x.id = a.exam_id
     WHERE a.status = 'SUBMITTED' AND a.max_score > 0 ORDER BY a.submitted_at LIMIT 1`);
  const gsClass = gsRow.class_id, gsStudent = gsRow.student_id;
  await teacher.goto(BASE + '/teacher#classes'); await teacher.waitForSelector(`a[href="#grades/${gsClass}"]`);
  await teacher.click(`a[href="#grades/${gsClass}"]`); await teacher.waitForSelector('#gsSetup');
  ok((await teacher.textContent('.panel')).includes('Set up columns'), 'each class has a grade sheet; a new one asks to set up its columns');
  // set up like the class record: Quizzes 5% (Q1 typed, Q2 from an exam), Major Exams 95% (E1 typed)
  const gsCfg = { categories: [
    { id: 'cq', name: 'Quizzes', weight: 5, items: [{ id: 'q1', code: 'QILO1', co: 'CO1', ilo: 'ILO1', max: 10 }, { id: 'q2', code: 'QILO2', co: 'CO2', ilo: 'ILO2', max: 10, examId: gsRow.exam_id }] },
    { id: 'ce', name: 'Major Exams', weight: 95, items: [{ id: 'e1', code: 'E1', co: 'CO1', ilo: 'ILO1-6', max: 100 }] }] };
  const gsTmpClass = await teacher.evaluate(async () => (await (await fetch('/api/teacher/classes', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' },
    body: JSON.stringify({ name: 'GS copy test', section: 'Z' }) })).json()).class.id); // another section to copy to (deleted below)
  const gsOthers = await teacher.evaluate(async (id) => (await (await fetch('/api/teacher/classes/' + id + '/grades')).json()).otherClasses, gsClass);
  const gsSaved = await teacher.evaluate(async ([id, cfg, to]) => (await (await fetch('/api/teacher/classes/' + id + '/grades/config', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' },
    body: JSON.stringify({ config: cfg, copyTo: to, copyWhat: 'all' }) })).json()), [gsClass, gsCfg, gsOthers.slice(0, 1).map((o) => o.id)]);
  ok(gsSaved.ok && gsSaved.copied === (gsOthers.length ? 1 : 0), 'the setup is saved (and can be copied to other sections)');
  if (gsOthers.length) {
    const gsCp = await dbOne('SELECT grade_config FROM classes WHERE id = $1', [gsOthers[0].id]);
    ok(gsCp.grade_config && gsCp.grade_config.categories.length === 2 && gsCp.grade_config.categories[0].items[1].examId === null, 'a copied setup keeps the columns, without the exam link (exams are per class)');
    // only the grade table: the other class keeps its columns
    const gsTbl = await teacher.evaluate(async ([id, cfg, to]) => (await (await fetch('/api/teacher/classes/' + id + '/grades/config', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' },
      body: JSON.stringify({ config: Object.assign({}, cfg, { scale: [{ min: 95, grade: '1.0' }, { min: 75, grade: '3.0' }], incMin: 60, failGrade: '5.00' }), copyTo: to }) })).json()), [gsClass, gsCfg, [gsOthers[0].id]]);
    const gsCp2 = (await dbOne('SELECT grade_config FROM classes WHERE id = $1', [gsOthers[0].id])).grade_config;
    ok(gsTbl.copied === 1 && gsCp2.scale.length === 2 && gsCp2.scale[1].min === 75 && gsCp2.incMin === 60 && gsCp2.failGrade === '5.00' && gsCp2.categories.length === 2,
      'copying only the grade table changes the other class\'s grade table, not its columns');
    await teacher.evaluate(async ([id, cfg]) => fetch('/api/teacher/classes/' + id + '/grades/config', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' },
      body: JSON.stringify({ config: cfg }) }), [gsClass, gsCfg]); // back to the default table for the next checks
  }
  await teacher.evaluate(async (id) => fetch('/api/teacher/classes/' + id, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' }, body: JSON.stringify({ delete: true }) }), gsTmpClass);
  await teacher.goto(BASE + '/teacher#classes'); await teacher.goto(BASE + '/teacher#grades/' + gsClass); await teacher.waitForSelector('table.gs');
  const gsExamCell = await teacher.inputValue(`tr[data-sid="${gsStudent}"] td.gs-exam input`);
  const gsExpected = Math.round(Number(gsRow.score) / Number(gsRow.max_score) * 10 * 100) / 100;
  ok(Number(gsExamCell) === gsExpected, 'the exam column fills in by itself from the student\'s submitted attempt, scaled to the number of items (' + gsExamCell + ')');
  // type Q1 = 8 and E1 = 90 for that student; Enter moves down; the computed columns update
  await teacher.fill(`tr[data-sid="${gsStudent}"] input[data-item="q1"]`, '8');
  await teacher.fill(`tr[data-sid="${gsStudent}"] input[data-item="e1"]`, '90');
  await teacher.waitForFunction(() => document.querySelector('#gsSave').textContent.includes('Saved'));
  const gsWant = Math.round(((8 + gsExpected) / 20 * 100 * 0.05 + 90 / 100 * 100 * 0.95) * 100) / 100;
  const gsShown = await teacher.textContent(`tr[data-sid="${gsStudent}"] .gs-total`);
  ok(Number(gsShown) === gsWant, 'typed scores are saved and the total weighted points are worked out like the Excel record (' + gsShown + ')');
  const gsGrade = await teacher.textContent(`tr[data-sid="${gsStudent}"] .gs-grade`);
  const gl = [[96.72, '1.0'], [93.38, '1.25'], [90.04, '1.5'], [86.7, '1.75'], [83.36, '2.0'], [80.02, '2.25'], [76.68, '2.5'], [73.34, '2.75'], [70, '3.0']].find(([m]) => gsWant >= m);
  ok(gsGrade === (gl ? gl[1] : gsWant >= 65 ? 'INC' : '5.0'), 'the equivalent grade uses the class record\'s table (' + gsGrade + ')');
  ok(Number((await dbOne(`SELECT score FROM grade_entries WHERE class_id = $1 AND student_id = $2 AND item_id = 'q1'`, [gsClass, gsStudent])).score) === 8, 'the typed score is stored');
  await teacher.fill(`tr[data-sid="${gsStudent}"] input[data-item="q1"]`, '15');
  ok((await teacher.textContent('#gsSave')).includes('from 0 to 10') && await teacher.evaluate((sid) => document.querySelector(`tr[data-sid="${sid}"] input[data-item="q1"]`).classList.contains('bad'), gsStudent),
    'a score above the number of items is refused');
  await teacher.fill(`tr[data-sid="${gsStudent}"] input[data-item="q1"]`, '8');
  // a linked exam column can be typed over (e.g. a special exam): the typed score wins; clearing it brings the exam score back
  await teacher.waitForFunction(() => document.querySelector('#gsSave').textContent.includes('Saved'));
  const gsQ2 = `tr[data-sid="${gsStudent}"] input[data-item="q2"]`;
  await teacher.fill(gsQ2, '7'); await teacher.locator(gsQ2).blur();
  await teacher.waitForFunction(() => document.querySelector('#gsSave').textContent.includes('Saved'));
  await teacher.waitForSelector(`tr[data-sid="${gsStudent}"] td.gs-exam.gs-typed`, { timeout: 5000 });
  const gsOver = Math.round(((8 + 7) / 20 * 100 * 0.05 + 90 / 100 * 100 * 0.95) * 100) / 100;
  ok(Number(await teacher.textContent(`tr[data-sid="${gsStudent}"] .gs-total`)) === gsOver && (await teacher.getAttribute(`tr[data-sid="${gsStudent}"] td.gs-exam`, 'title')).includes('the exam'),
    'a score typed over a linked exam column replaces the exam score (marked yellow; the tip shows what the exam gave)');
  await teacher.fill(gsQ2, ''); await teacher.locator(gsQ2).blur();
  await teacher.waitForFunction(() => document.querySelector('#gsSave').textContent.includes('Saved'));
  await teacher.waitForFunction((sel) => !document.querySelector(sel + ' td.gs-exam.gs-typed') && document.querySelector(sel + ' td.gs-exam input').value !== '', `tr[data-sid="${gsStudent}"]`, { timeout: 5000 });
  ok(Number(await teacher.inputValue(gsQ2)) === gsExpected && Number(await teacher.textContent(`tr[data-sid="${gsStudent}"] .gs-total`)) === gsWant,
    'clearing the typed score brings the exam score back');
  await shot(teacher, '27-grade-sheet');
  await teacher.click('#gsSetup'); await teacher.waitForSelector('.gs-catbox');
  ok((await teacher.$$eval('.gs-catbox', (b) => b.length)) === 2 && await teacher.isVisible('select[data-f="exam"]'), 'the setup window lists the categories and their items, each with CO, ILO, number of items and where the scores come from');
  await shot(teacher, '27b-grade-setup');
  await teacher.locator('.overlay').last().locator('.ft .btn').first().click();
  // CQI and Excel
  const gsData = await teacher.evaluate(async (id) => (await (await fetch('/api/teacher/classes/' + id + '/grades')).json()).result.cqi, gsClass);
  ok(gsData.items.e1.passingScore === 70 && gsData.items.e1.passed >= 1 && gsData.coAttainment.some((c) => c.co === 'CO1'), 'the CQI block: passing score, students passed, CO attainment');
  const gsXl = await teacher.evaluate(async (id) => { const r = await fetch('/api/teacher/classes/' + id + '/grades.xlsx'); const b = new Uint8Array(await r.arrayBuffer());
    return { status: r.status, type: r.headers.get('content-type'), pk: b[0] === 0x50 && b[1] === 0x4b, sheet: new TextDecoder('latin1').decode(b).includes('xl/worksheets/sheet1.xml') }; }, gsClass);
  ok(gsXl.status === 200 && gsXl.pk && gsXl.sheet && gsXl.type.includes('spreadsheetml'), 'Download Excel gives a real .xlsx file');

  // ── Tab/window warnings: 2 allowed, the 3rd time away voids; staying away over 1 minute voids ──
  const mkExam = async (title, options) => teacher.evaluate(async ([title, options]) => {
    const post = async (u, b) => (await fetch(u, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' }, body: JSON.stringify(b) })).json();
    const cls = (await (await fetch('/api/teacher/classes')).json()).classes[0];
    const q = (await (await fetch('/api/teacher/questions')).json()).questions.find((x) => x.type === 'TF');
    const x = (await post('/api/teacher/exams', { classId: cls.id, title, questionIds: [q.id], timeLimitMinutes: 10, options,
      startAt: new Date(Date.now() - 60000).toISOString(), endAt: new Date(Date.now() + 3600000).toISOString() })).exam;
    await post('/api/teacher/exams/' + x.id, { publish: true });
    return x.id;
  }, [title, options]);
  const focusExam = await mkExam('Focus quiz', { focusWarnings: 2 });
  await student.goto(BASE + '/exam?id=' + focusExam);
  await student.waitForSelector('#screen-rules:not([hidden])');
  ok((await student.textContent('#ruleFocus')).includes('2 warnings'), 'rules screen tells students they get 2 tab warnings');
  await student.check('#agree'); await student.click('#startBtn');
  await student.waitForSelector('#screen-exam:not([hidden])');
  const leave = async () => { await student.evaluate(() => window.dispatchEvent(new Event('blur'))); await student.waitForTimeout(900); };
  await leave();
  await student.waitForSelector('#focusWarnModal:not([hidden])');
  const w1 = await student.textContent('#focusWarnTitle');
  await student.click('#focusWarnOk'); await student.waitForTimeout(1200);
  await leave();
  await student.waitForSelector('#focusWarnModal:not([hidden])');
  const w2 = (await student.textContent('#focusWarnTitle')) + ' / ' + (await student.textContent('#focusWarnNext'));
  await student.click('#focusWarnOk'); await student.waitForTimeout(1200);
  const mid = (await dbOne('SELECT status, focus_warnings FROM attempts WHERE exam_id = $1', [focusExam]));
  await leave();
  await student.waitForSelector('#voidModal:not([hidden])');
  const fin = await dbOne('SELECT status FROM attempts WHERE exam_id = $1', [focusExam]);
  ok(w1.includes('warning 1 of 2') && w2.includes('warning 2 of 2') && w2.includes('last warning') && mid.status === 'IN_PROGRESS' && mid.focus_warnings === 2 && fin.status === 'VOIDED',
    'tab warnings: 1 of 2, 2 of 2 (last), then the 3rd time away voids');
  await shot(student, '17-focus-warning-void');
  const awayExam = await mkExam('Away quiz', { focusWarnings: 3 });
  await student.goto(BASE + '/exam?id=' + awayExam);
  await student.waitForSelector('#screen-rules:not([hidden])'); await student.check('#agree'); await student.click('#startBtn');
  await student.waitForSelector('#screen-exam:not([hidden])');
  await student.evaluate(() => { document.hasFocus = () => false; window.dispatchEvent(new Event('blur')); });
  await student.waitForSelector('#focusWarnModal:not([hidden])');
  await student.evaluate(() => { const real = Date.now; Date.now = () => real() + 61000; });
  await student.waitForSelector('#voidModal:not([hidden])', { timeout: 5000 }).catch(() => {});
  const away = await dbOne('SELECT status FROM attempts WHERE exam_id = $1', [awayExam]);
  ok(away.status === 'VOIDED', 'staying away from the exam for more than 1 minute voids it, even with warnings left');

  // "Only record it": switching tabs is allowed, recorded for the teacher, no warning, never voids
  const recExam = await mkExam('Open notes quiz', { focusRecordOnly: true, focusWarnings: 0 });
  await student.goto(BASE + '/exam?id=' + recExam);
  await student.waitForSelector('#screen-rules:not([hidden])');
  ok((await student.textContent('#ruleFocus')).includes('You may switch tabs') && !(await student.textContent('#agreeText')).includes('switching tabs'), 'the rules screen says switching tabs is allowed but seen by the teacher');
  await student.check('#agree'); await student.click('#startBtn');
  await student.waitForSelector('#screen-exam:not([hidden])');
  for (let i = 0; i < 3; i++) {
    await student.evaluate(() => window.dispatchEvent(new Event('blur'))); await student.waitForTimeout(1300);
    await student.evaluate(() => window.dispatchEvent(new Event('focus'))); await student.waitForTimeout(1000);
  }
  await student.evaluate(() => { const real = Date.now; document.hasFocus = () => false; window.dispatchEvent(new Event('blur')); setTimeout(() => { Date.now = () => real() + 61000; }, 1500); });
  await student.waitForTimeout(3500);
  const rec = await dbOne(`SELECT a.status, a.focus_warnings, (SELECT count(*) FROM violations v WHERE v.attempt_id = a.id AND v.detail LIKE 'Recorded%')::int AS n FROM attempts a WHERE a.exam_id = $1`, [recExam]);
  ok(rec.status === 'IN_PROGRESS' && rec.n === 4 && !rec.focus_warnings && await student.isHidden('#focusWarnModal') && await student.isHidden('#voidModal'),
    'with "only record it", leaving 4 times (once for over a minute) gives no warning and no void; each time is recorded (' + rec.n + ')');
  const recRes = await teacher.evaluate(async (id) => (await (await fetch('/api/teacher/exams/' + id + '/results')).json()).attempts[0].left_count, recExam);
  ok(recRes === 4, 'Results show "Left the exam page 4×"');

  // iPad: the on-screen keyboard is not "leaving". Full screen is not asked on tablets (Safari leaves it when the keyboard
  // opens), and typing on the page while it reports "no focus" (keyboard, dictation, Scribble) gives no warning
  const padExam = await teacher.evaluate(async () => {
    const post = async (u, b) => (await fetch(u, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' }, body: JSON.stringify(b) })).json();
    const cls = (await (await fetch('/api/teacher/classes')).json()).classes[0];
    const q = (await (await fetch('/api/teacher/questions')).json()).questions.find((x) => x.type === 'ESSAY');
    const x = (await post('/api/teacher/exams', { classId: cls.id, title: 'iPad quiz', questionIds: [q.id], timeLimitMinutes: 10, allowedDevices: 'TABLET', faceMode: 'OFF',
      options: { securityLevel: 'CUSTOM', requireFullscreen: true, focusWarnings: 2, requireMonitorCheck: false },
      startAt: new Date(Date.now() - 60000).toISOString(), endAt: new Date(Date.now() + 3600000).toISOString() })).exam;
    await post('/api/teacher/exams/' + x.id, { publish: true });
    return x.id;
  });
  const padCtx = await browser.newContext(Object.assign({}, require('playwright').devices['iPad (gen 7)']));
  const pad = await padCtx.newPage(); pad.on('pageerror', (e) => errors.push(e.message));
  await pad.goto(BASE + '/'); await pad.fill('#inEmail', 'juan@student.edu'); await pad.fill('#inPass', 'student-pass-1'); await pad.click('#signIn button[type=submit]');
  await pad.waitForURL(/\/student/);
  await pad.goto(BASE + '/exam?id=' + padExam); await pad.waitForSelector('#screen-rules:not([hidden])');
  ok((await pad.textContent('#checkDevice, #sysChecks').catch(() => '')) !== null && await pad.isHidden('#ruleFullscreen'), 'on an iPad, the exam does not ask for full screen');
  await pad.check('#agree'); await pad.click('#startBtn'); await pad.waitForSelector('#screen-exam:not([hidden])');
  await pad.click('#questions textarea');
  // the keyboard is up: the page says it has no focus, but the student keeps typing for 8 seconds
  await pad.evaluate(() => { document.hasFocus = () => false; window.dispatchEvent(new Event('blur')); });
  for (let i = 0; i < 8; i++) { await pad.keyboard.type('Ohm '); await pad.waitForTimeout(1000); }
  const padMid = await dbOne('SELECT status, focus_warnings FROM attempts WHERE exam_id = $1', [padExam]);
  ok(padMid.status === 'IN_PROGRESS' && !padMid.focus_warnings && await pad.isHidden('#focusWarnModal') && await pad.isHidden('#fsModal'),
    'on an iPad, typing an answer while the page reports "no focus" gives no warning');
  // really away (no typing, the text box closed) for longer than that still counts
  await pad.evaluate(() => { document.activeElement.blur(); window.dispatchEvent(new Event('blur')); });
  await pad.waitForSelector('#focusWarnModal:not([hidden])', { timeout: 12000 });
  ok(true, 'on an iPad, really leaving the exam (nothing typed or tapped) still gives a warning');
  await padCtx.close();

  // ── Unstable internet: the exam keeps going offline, answers are sent when the internet is back ──
  const netExam = await mkExam('Unstable internet quiz', {});
  await student.goto(BASE + '/exam?id=' + netExam);
  await student.waitForSelector('#screen-rules:not([hidden])');
  ok((await student.textContent('#ruleReload')).includes('If the internet drops, keep this page open'), 'rules screen explains what to do when the internet drops');
  await student.check('#agree'); await student.click('#startBtn');
  await student.waitForSelector('#screen-exam:not([hidden])');
  await student.click('#questions .question label:has-text("True")');
  await student.context().setOffline(true);
  await student.waitForSelector('#connBanner.offline:not([hidden])', { timeout: 10000 });
  await shot(student, '18-offline-banner');
  const offBanner = await student.textContent('#connBanner'), offSave = await student.textContent('#saveState');
  // pretend the internet was gone for 5 minutes (longer than the 60 s reconnect window)
  await db.query(`UPDATE attempts SET last_seen = now() - interval '5 minutes' WHERE exam_id = $1`, [netExam]);
  await student.click('#submitBtn'); await student.click('#confirmYes');
  await student.waitForSelector('#screen-pending:not([hidden])', { timeout: 20000 });
  await shot(student, '19-offline-finished');
  const [dl] = await Promise.all([student.waitForEvent('download'), student.click('#pendingFile')]);
  const fileJson = JSON.parse(fs.readFileSync(await dl.path(), 'utf8'));
  ok(fileJson.kind === 'exam-wizard-answers' && Object.keys(fileJson.answers).length === 1 && /^answers-.+\.json$/.test(dl.suggestedFilename()),
    'offline, the student can save a copy of the answers as a file (' + dl.suggestedFilename() + ')');
  ok(offBanner.includes('No internet') && offSave.includes('Saved on this device'), 'offline: "No internet… keep answering" banner and "Saved on this device"');
  const stillOpen = await dbOne('SELECT status FROM attempts WHERE exam_id = $1', [netExam]);
  ok(stillOpen.status === 'IN_PROGRESS', 'finishing offline shows "Your exam is finished… keep this page open" and nothing is voided');
  // the answers waited 2 minutes on the device
  await student.evaluate((id) => { const k = 'exam-pending:' + id; const p = JSON.parse(localStorage.getItem(k)); p.finishedAt -= 120000; localStorage.setItem(k, JSON.stringify(p)); }, netExam);
  // let a try that is already on its way fail first, so the next one carries the changed answers
  const pendBefore = await student.textContent('#pendingStatus');
  await student.waitForFunction((b) => { const t = document.querySelector('#pendingStatus').textContent; return t !== b && t.includes('Still no internet'); }, pendBefore, { timeout: 20000 });
  await student.context().setOffline(false); // the page notices and sends by itself
  await student.waitForSelector('#screen-result:not([hidden])', { timeout: 15000 });
  const netRow = await dbOne('SELECT status, score, sent_late, late, offline_ms FROM attempts WHERE exam_id = $1', [netExam]);
  const netEv = (await db.many(`SELECT event FROM violations v JOIN attempts a ON a.id = v.attempt_id WHERE a.exam_id = $1`, [netExam])).map((r) => r.event).join();
  ok(netRow.status === 'SUBMITTED' && netRow.sent_late === true && netRow.late === false && Number(netRow.offline_ms) > 200000 && netEv.includes('OFFLINE') && netEv.includes('SENT_LATE'),
    'back online: answers sent, not voided, logged as offline and "sent after the internet came back" (' + netEv + ' ' + JSON.stringify(netRow) + ')');
  await teacher.goto(BASE + '/teacher#results/' + netExam); await teacher.waitForSelector('[data-answers]');
  const netNotes = await teacher.textContent('#aRows');
  ok(netNotes.includes('Offline 5 min') && netNotes.includes('Sent after the internet came back'), 'results show "Offline 5 min" and "Sent after the internet came back"');
  // the same exam with "void after the reconnect window" keeps the old rule
  const strictExam = await mkExam('Strict internet quiz', { keepGoingOffline: false });
  await student.goto(BASE + '/exam?id=' + strictExam);
  await student.waitForSelector('#screen-rules:not([hidden])'); await student.check('#agree'); await student.click('#startBtn');
  await student.waitForSelector('#screen-exam:not([hidden])');
  await db.query(`UPDATE attempts SET last_seen = now() - interval '5 minutes' WHERE exam_id = $1`, [strictExam]);
  await student.click('#submitBtn'); await student.click('#confirmYes');
  await student.waitForSelector('#voidModal:not([hidden])', { timeout: 15000 });
  ok((await dbOne('SELECT status FROM attempts WHERE exam_id = $1', [strictExam])).status === 'VOIDED', '"void after the reconnect window" still voids a long gap');
  // answers are kept on the server while the exam runs (draft)
  const draftExam = await mkExam('Draft quiz', {});
  await student.goto(BASE + '/exam?id=' + draftExam);
  await student.waitForSelector('#screen-rules:not([hidden])'); await student.check('#agree'); await student.click('#startBtn');
  await student.waitForSelector('#screen-exam:not([hidden])');
  await student.click('#questions .question label:has-text("False")');
  await student.evaluate(() => window.dispatchEvent(new Event('online')));
  await student.waitForSelector('#saveState.ok', { timeout: 10000 });
  const draft = await dbOne('SELECT draft_answers FROM attempts WHERE exam_id = $1', [draftExam]);
  ok(draft.draft_answers && Object.values(draft.draft_answers).length === 1, 'answers so far are saved on the server too ("✓ Saved")');
  await student.click('#submitBtn'); await student.click('#confirmYes');
  await student.waitForSelector('#screen-result:not([hidden])');

  // A phone in "desktop site" mode is still a phone (touch-only, small screen)
  const deskPhoneCtx = await browser.newContext({ viewport: { width: 980, height: 1800 }, screen: { width: 412, height: 915 }, hasTouch: true, isMobile: true,
    userAgent: 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36' });
  await deskPhoneCtx.addCookies((await student.context().cookies()).filter((c) => c.name === 'sid'));
  const deskPhone = await deskPhoneCtx.newPage();
  await deskPhone.goto(BASE + '/exam?id=' + randExam.id);
  await deskPhone.waitForSelector('#screen-rules:not([hidden])');
  const devText = await deskPhone.textContent('#checkDevice');
  const deskStart = await deskPhone.evaluate(async (id) => (await (await fetch('/api/attempt', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' },
    body: JSON.stringify({ action: 'start', examId: id, env: { userAgent: navigator.userAgent, device: 'phone', monitorCheck: 'supported' } }) })).json()).code, randExam.id);
  ok(/Phone/.test(devText) && deskStart === 'DEVICE_NOT_ALLOWED', 'a phone in "desktop site" mode is detected as a phone and refused (' + devText.trim().slice(0, 40) + ')');
  await deskPhoneCtx.close();

  await teacher.goto(BASE + '/teacher#results/' + randExam.id);
  await teacher.waitForSelector('table.notstarted');
  ok(await teacher.isVisible('table.notstarted tr:has-text("Juan Dela Cruz"):has-text("2024-0001")'), '"Not started" is a list with name and student number');
  await shot(teacher, '16-not-started');

  // ── Camera snapshot as proof ──
  const camExam = await teacher.evaluate(async () => {
    const post = async (u, b) => (await fetch(u, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' }, body: JSON.stringify(b) })).json();
    const cls = (await (await fetch('/api/teacher/classes')).json()).classes[0];
    const q = (await (await fetch('/api/teacher/questions')).json()).questions.find((x) => x.type === 'TF');
    const x = (await post('/api/teacher/exams', { classId: cls.id, title: 'Camera quiz', questionIds: [q.id], faceMode: 'ALWAYS', options: { cameraWarnings: 2 }, timeLimitMinutes: 10,
      startAt: new Date(Date.now() - 60000).toISOString(), endAt: new Date(Date.now() + 3600000).toISOString() })).exam;
    await post('/api/teacher/exams/' + x.id, { publish: true });
    return x.id;
  });
  const snap = await student.evaluate(async (examId) => {
    const post = async (b) => (await fetch('/api/attempt', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' }, body: JSON.stringify(b) })).json();
    const st = await post({ action: 'start', examId, env: { monitorCheck: 'supported', camera: 'ok', userAgent: navigator.userAgent } });
    const c = document.createElement('canvas'); c.width = 320; c.height = 240; const g = c.getContext('2d'); g.fillStyle = '#556'; g.fillRect(0, 0, 320, 240); g.fillStyle = '#fff'; g.fillText('Phone detected', 10, 230);
    const dataUrl = c.toDataURL('image/jpeg', 0.4);
    const r = await post({ action: 'snapshot', attemptId: st.attemptId, event: 'PHONE_DETECTED', dataUrl });
    return { saved: r.saved, attemptId: st.attemptId, kb: Math.round(dataUrl.length * 3 / 4 / 1024) };
  }, camExam);
  ok(snap.saved === true && snap.kb <= 15, 'student\'s browser saves a small camera snapshot (' + snap.kb + ' KB)');
  const seen = await teacher.evaluate(async ([examId, aid]) => {
    const r = await (await fetch('/api/teacher/exams/' + examId + '/attempts/' + aid)).json();
    const sn = r.snapshots[0];
    const img = sn && await fetch('/api/teacher/exams/' + examId + '/attempts/' + aid + '/snapshots/' + sn.id);
    return { n: r.snapshots.length, event: sn && sn.event, type: img && img.headers.get('content-type') };
  }, [camExam, snap.attemptId]);
  ok(seen.n === 1 && seen.event === 'PHONE_DETECTED' && seen.type === 'image/jpeg', 'teacher sees the snapshot in the attempt details');
  await teacher.goto(BASE + '/teacher#results/' + camExam); await teacher.waitForSelector('[data-answers]');
  await teacher.click('[data-answers]');
  await teacher.waitForSelector('.snap img');
  ok(await teacher.evaluate(async () => { const i = document.querySelector('.snap img'); await i.decode(); return i.naturalWidth === 320; }), 'snapshot shows under "Camera snapshots"');
  await shot(teacher, '15-teacher-snapshot');
  await teacher.keyboard.press('Escape');
  ok(fs.readdirSync(process.env.SNAPSHOT_DIR).length === 1, 'the snapshot is a file on the server disk, not in the database');

  // ── Random snapshots (6 per hour): told on the rules screen, limited per hour, deleted on archive and after 30 days ──
  const randExamId = await teacher.evaluate(async () => {
    const post = async (u, b) => (await fetch(u, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' }, body: JSON.stringify(b) })).json();
    const cls = (await (await fetch('/api/teacher/classes')).json()).classes[0];
    const q = (await (await fetch('/api/teacher/questions')).json()).questions.find((x) => x.type === 'TF');
    const x = (await post('/api/teacher/exams', { classId: cls.id, title: 'Random snapshot quiz', questionIds: [q.id], faceMode: 'ALWAYS', options: { randomSnapshots: true, snapshotsPerHour: 6 },
      timeLimitMinutes: 10, startAt: new Date(Date.now() - 60000).toISOString(), endAt: new Date(Date.now() + 3600000).toISOString() })).exam;
    await post('/api/teacher/exams/' + x.id, { publish: true });
    return x.id;
  });
  await teacher.goto(BASE + '/teacher#exam/' + randExamId); await teacher.waitForSelector('#oRandSnap');
  ok((await teacher.isChecked('#oRandSnap')) && (await teacher.inputValue('#oSnapHour')) === '6', 'exam editor shows random snapshots: 6 per hour');
  await student.goto(BASE + '/exam?id=' + randExamId); await student.waitForSelector('#screen-rules:not([hidden])');
  ok((await student.textContent('#ruleCamera')).includes('6 small pictures per hour at random times'), 'students are told about random snapshots on the rules screen');
  const rnd = await student.evaluate(async (examId) => {
    const post = async (b) => (await fetch('/api/attempt', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' }, body: JSON.stringify(b) })).json();
    const st = await post({ action: 'start', examId, env: { monitorCheck: 'supported', camera: 'ok', userAgent: navigator.userAgent } });
    const c = document.createElement('canvas'); c.width = 240; c.height = 180; const g = c.getContext('2d'); g.fillStyle = '#777'; g.fillRect(0, 0, 240, 180);
    const dataUrl = c.toDataURL('image/jpeg', 0.35);
    const a = await post({ action: 'snapshot', attemptId: st.attemptId, event: 'RANDOM', dataUrl });
    const b = await post({ action: 'snapshot', attemptId: st.attemptId, event: 'RANDOM', dataUrl });
    return { first: a.saved, second: b.saved, attemptId: st.attemptId };
  }, randExamId);
  ok(rnd.first === true && rnd.second === false, 'random snapshot saved; a second one right away is refused (limit per hour)');
  const rndSeen = await teacher.evaluate(async ([examId, aid]) => (await (await fetch('/api/teacher/exams/' + examId + '/attempts/' + aid)).json()).snapshots.map((s) => s.kind + ':' + s.event).join(), [randExamId, rnd.attemptId]);
  ok(rndSeen === 'random:RANDOM', 'teacher sees the random snapshot (' + rndSeen + ')');
  await teacher.goto(BASE + '/teacher#exams'); await teacher.waitForSelector(`[data-archive="${randExamId}"]`);
  await teacher.click(`[data-archive="${randExamId}"]`);
  ok((await teacher.textContent('.dialog')).includes('1 camera snapshot is permanently deleted'), 'archiving warns that the snapshots are deleted');
  await teacher.click('.dialog .btn.primary');
  ok(await toastSays(teacher, '1 snapshot deleted'), 'archiving deletes the exam\'s snapshots');
  const snapLeft = await dbOne(`SELECT count(*)::int AS n FROM attempt_snapshots s JOIN attempts a ON a.id = s.attempt_id WHERE a.exam_id = $1`, [randExamId]);
  ok(snapLeft.n === 0 && fs.readdirSync(process.env.SNAPSHOT_DIR).length === 1, 'the snapshot row and file are gone; other exams keep theirs');
  await db.query(`UPDATE exams SET end_at = now() - interval '31 days' WHERE id = $1`, [camExam]);
  await require('../src/snapshots').cleanup();
  const left2 = await dbOne(`SELECT count(*)::int AS n FROM attempt_snapshots`);
  ok(left2.n === 0 && fs.readdirSync(process.env.SNAPSHOT_DIR).length === 0, 'snapshots are deleted 30 days after the exam closes');
  await db.query(`UPDATE exams SET end_at = now() + interval '1 hour' WHERE id = $1`, [camExam]);
  const strikes = await student.evaluate(async (aid) => {
    const out = [];
    for (let i = 0; i < 3; i++) out.push(await (await fetch('/api/attempt', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' },
      body: JSON.stringify({ action: 'violation', attemptId: aid, event: 'PHONE_DETECTED', detail: 'Phone detected for 3 s.' }) })).json());
    return out.map((r) => r.status + (r.warned ? '/warned' : ''));
  }, snap.attemptId);
  ok(strikes.join(',') === 'IN_PROGRESS/warned,IN_PROGRESS/warned,VOIDED', 'with 2 camera warnings set, the 3rd phone detection voids (' + strikes.join(', ') + ')');

  // ── Microphone clips: check before starting, clips saved up to the exam's minutes, played and downloaded by the teacher, deleted after 30 days ──
  const micExam = await teacher.evaluate(async () => {
    const post = async (u, b) => (await fetch(u, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' }, body: JSON.stringify(b) })).json();
    const cls = (await (await fetch('/api/teacher/classes')).json()).classes[0];
    const q = (await (await fetch('/api/teacher/questions')).json()).questions.find((x) => x.type === 'TF');
    const x = (await post('/api/teacher/exams', { classId: cls.id, title: 'Sound clip quiz', questionIds: [q.id], faceMode: 'OFF', options: { audioClips: true, audioMinutes: 2, securityLevel: 'CUSTOM', focusWarnings: 3 },
      timeLimitMinutes: 10, startAt: new Date(Date.now() - 60000).toISOString(), endAt: new Date(Date.now() + 3600000).toISOString() })).exam;
    await post('/api/teacher/exams/' + x.id, { publish: true });
    return x.id;
  });
  await teacher.goto(BASE + '/teacher#exam/' + micExam); await teacher.waitForSelector('#oAudio');
  ok((await teacher.isChecked('#oAudio')) && (await teacher.inputValue('#oAudioMin')) === '2', 'exam editor shows "Record microphone clips: 2 minutes"');
  const micBrowser = await chromium.launch({ args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--autoplay-policy=no-user-gesture-required'] });
  const micCtx = await micBrowser.newContext({ viewport: { width: 1280, height: 860 }, permissions: ['microphone'], storageState: await student.context().storageState() });
  await micCtx.addInitScript(() => { Object.defineProperty(Screen.prototype, 'isExtended', { configurable: true, get() { return false; } }); });
  const mic = await micCtx.newPage();
  mic.on('pageerror', (e) => errors.push('mic page: ' + e.message));
  await mic.goto(BASE + '/exam?id=' + micExam); await mic.waitForSelector('#screen-rules:not([hidden])');
  ok((await mic.textContent('#ruleMic')).includes('about 2 minutes in total') && await mic.isVisible('#micPanel'), 'students are told about the sound clips and asked to test the microphone');
  await mic.check('#agree');
  ok(await mic.isDisabled('#startBtn'), 'the exam can\'t start before the microphone works');
  await mic.click('#micBtn');
  await mic.waitForSelector('#checkMic.ok', { timeout: 15000 });
  await mic.waitForFunction(() => !document.querySelector('#startBtn').disabled);
  ok(await mic.isVisible('#micTestBtn'), 'the microphone check passes when the sound bar moves; a play-back test is offered');
  await shot(mic, '28-mic-check');
  await mic.click('#startBtn'); await mic.waitForSelector('#screen-exam:not([hidden])');
  const micAid = (await dbOne('SELECT id FROM attempts WHERE exam_id = $1', [micExam])).id;
  const clip = await mic.evaluate(async (aid) => {
    const r = await window.ExamMic.record(2);
    const dataUrl = await new Promise((res) => { const f = new FileReader(); f.onload = () => res(f.result); f.readAsDataURL(r.blob); });
    const post = async (b) => (await fetch('/api/attempt', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' }, body: JSON.stringify(b) })).json();
    const first = await post({ action: 'audioClip', attemptId: aid, reason: 'SOUND', secs: r.secs, dataUrl });
    const more = [];
    for (let i = 0; i < 6; i++) more.push((await post({ action: 'audioClip', attemptId: aid, reason: 'RANDOM', secs: 25, dataUrl })).saved);
    return { first: first.saved, more, type: r.blob.type, kb: Math.round(r.blob.size / 1024) };
  }, micAid);
  ok(clip.first === true && clip.type.startsWith('audio/'), 'the browser records a sound clip and the server saves it (' + clip.type + ', ' + clip.kb + ' KB for 2 s)');
  ok(clip.more.join() === 'true,true,true,true,false,false', 'no more than the exam\'s 2 minutes of sound are kept per student (' + clip.more.join() + ')');
  await mic.close(); await micBrowser.close();
  await teacher.goto(BASE + '/teacher#results/' + micExam); await teacher.waitForSelector('#evidenceAll');
  ok((await teacher.textContent(`tr:has([data-answers="${micAid}"])`)).includes('🎙 5'), 'Results show how many sound clips each student has');
  await teacher.click(`[data-answers="${micAid}"]`); await teacher.waitForSelector('.clip audio');
  ok((await teacher.$$('.clip audio')).length === 5 && (await teacher.textContent('.dialog')).includes('Talking or noise heard') && await teacher.isVisible('#evidenceOne'), 'the teacher can play each clip in the answers window');
  const micDl = await teacher.evaluate(async ([examId, aid]) => {
    const r = await (await fetch('/api/teacher/exams/' + examId + '/attempts/' + aid)).json();
    const u = '/api/teacher/exams/' + examId + '/attempts/' + aid + '/snapshots/' + r.snapshots[0].id;
    const part = await fetch(u, { headers: { Range: 'bytes=0-99' } });
    const z1 = await fetch('/api/teacher/exams/' + examId + '/attempts/' + aid + '/evidence.zip'), b1 = new Uint8Array(await z1.arrayBuffer());
    const z2 = await fetch('/api/teacher/exams/' + examId + '/evidence.zip'), b2 = new Uint8Array(await z2.arrayBuffer());
    const txt = (b) => new TextDecoder('latin1').decode(b);
    return { range: part.status, type: part.headers.get('content-type'), one: z1.headers.get('content-type') + ' ' + (b1[0] === 0x50 && b1[1] === 0x4b),
      oneHas: txt(b1).includes('index.html') && (txt(b1).match(/sound-(noise|random)\.(webm|ogg|m4a)/g) || []).length, allHas: /\/index\.html/.test(txt(b2)) && /\/\d\d [\d-]+ sound-/.test(txt(b2)) && txt(b2).includes('index.html') };
  }, [micExam, micAid]);
  await teacher.click('.dialog .btn:has-text("Close")');
  ok(micDl.range === 206 && micDl.type.startsWith('audio/'), 'clips are streamed (the player can skip back and forth)');
  ok(micDl.one === 'application/zip true' && micDl.oneHas >= 10, 'Download gives a .zip with the student\'s clips and a page that shows them');
  ok(micDl.allHas, 'Download all gives a .zip with a folder per student and a list');
  ok(fs.readdirSync(process.env.SNAPSHOT_DIR).filter((n) => /\.(webm|ogg|m4a)$/.test(n)).length === 5, 'the clips are files on the server disk, not in the database');
  await db.query(`UPDATE exams SET end_at = now() - interval '31 days' WHERE id = $1`, [micExam]);
  await require('../src/snapshots').cleanup();
  ok((await dbOne(`SELECT count(*)::int AS n FROM attempt_snapshots WHERE kind = 'audio'`)).n === 0 && fs.readdirSync(process.env.SNAPSHOT_DIR).filter((n) => /\.(webm|ogg|m4a)$/.test(n)).length === 0,
    'sound clips are deleted 30 days after the exam closes');

  // ── Parts: Part I (MC + T/F), Part II (blanks), Part III (essay); shuffled inside each part; numbering restarts; score per part ──
  const pxExam = await teacher.evaluate(async () => {
    const post = async (u, b) => (await fetch(u, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' }, body: JSON.stringify(b) })).json();
    const cls = (await (await fetch('/api/teacher/classes')).json()).classes[0];
    const qs = (await (await fetch('/api/teacher/questions')).json()).questions.filter((x) => !x.problems.length);
    const pick = ['ESSAY', 'FIB', 'MC', 'TF', 'MC', 'TF'].map((t) => qs.find((x) => x.type === t && !x.__u && (x.__u = 1))).filter(Boolean);
    const x = (await post('/api/teacher/exams', { classId: cls.id, title: 'Parts quiz', questionIds: pick.map((q) => q.id), shuffleQuestions: true,
      options: { securityLevel: 'CUSTOM', focusWarnings: 3, parts: [
        { title: 'Part I – Multiple choice and true/false', instructions: 'Choose the best answer.', types: ['MC', 'TF'] },
        { title: 'Part II – Fill in the blank', types: ['FIB'] }, { title: 'Part III – Essay', types: ['ESSAY', 'MC'] }] },
      timeLimitMinutes: 20, startAt: new Date(Date.now() - 60000).toISOString(), endAt: new Date(Date.now() + 3600000).toISOString() })).exam;
    await post('/api/teacher/exams/' + x.id, { publish: true });
    return { id: x.id, types: pick.map((q) => q.type) };
  });
  const pxOpt = (await dbOne('SELECT options FROM exams WHERE id = $1', [pxExam.id])).options.parts;
  ok(pxOpt.length === 3 && pxOpt[2].types.join() === 'ESSAY', 'parts are saved; a type is in one part only (' + JSON.stringify(pxOpt.map((x) => x.types)) + ')');
  await teacher.goto(BASE + '/teacher#exam/' + pxExam.id); await teacher.waitForSelector('#partsBox .partrow');
  ok(await teacher.isChecked('#eParts') && (await teacher.$$('#partsBox .partrow')).length === 3 && (await teacher.inputValue('[data-ptitle="1"]')) === 'Part II – Fill in the blank',
    'the exam editor shows "Divide into parts" with the 3 parts');
  await student.goto(BASE + '/exam?id=' + pxExam.id); await student.waitForSelector('#screen-rules:not([hidden])');
  await student.check('#agree'); await student.waitForFunction(() => !document.querySelector('#startBtn').disabled); await student.click('#startBtn');
  await student.waitForSelector('#screen-exam:not([hidden])');
  const pxv = await student.evaluate(() => Array.from(document.querySelectorAll('#questions .question')).map((li) => ({
    head: (li.querySelector('.part-head h2') || {}).textContent || '', num: li.querySelector('.q-num').textContent.replace(/\s*✓$/, ''), type: li.querySelector('.q-meta').textContent.split(' ·')[0] })));
  const nMcTf = pxExam.types.filter((t) => t === 'MC' || t === 'TF').length;
  ok(pxv.slice(0, nMcTf).every((q) => /Multiple|True/.test(q.type)) && pxv[nMcTf].type === 'Fill in the blank' && pxv[nMcTf + 1].type === 'Essay',
    'questions come part by part (MC and T/F first, then blanks, then the essay), shuffled only inside a part');
  ok(pxv.filter((q) => q.head).map((q) => q.head).join('|') === 'Part I – Multiple choice and true/false|Part II – Fill in the blank|Part III – Essay' && pxv[0].head && pxv[nMcTf].head,
    'each part\'s title is shown above its first question');
  ok(pxv.map((q) => q.num).join() === Array.from({ length: nMcTf }, (_, i) => 'Question ' + (i + 1)).concat(['Question 1', 'Question 1']).join(), 'numbering restarts in each part (' + pxv.map((q) => q.num.replace('Question ', '')).join(',') + ')');
  ok((await student.textContent('.part-head')).includes('Choose the best answer.') && (await student.textContent('.part-head')).includes(nMcTf + ' questions'), 'a part shows its instructions and its number of questions and points');
  await shot(student, '29-exam-parts');
  await student.click('#submitBtn');
  ok((await student.textContent('#confirmModal')).includes('Part I #1'), 'unanswered questions are named by part ("Part I #1 …")');
  await student.click('#confirmYes'); await student.waitForSelector('#screen-result:not([hidden])');
  const pxr = await teacher.evaluate(async (id) => {
    const r = await (await fetch('/api/teacher/exams/' + id + '/results')).json();
    const csv = await (await fetch('/api/teacher/exams/' + id + '/export.csv')).text();
    return { ps: r.attempts[0].part_scores, head: csv.split('\n')[0] };
  }, pxExam.id);
  ok(pxr.ps && pxr.ps.length === 3 && pxr.ps[0].max === nMcTf && pxr.ps[2].toGrade === 1, 'Results give a score per part (' + JSON.stringify(pxr.ps) + ')');
  ok(pxr.head.includes('Part I – Multiple choice and true/false') && pxr.head.includes('Part III – Essay (max)'), 'the results CSV has a column per part');
  const pq = parseCsv((await teacher.evaluate(async (id) => (await fetch('/api/teacher/exams/' + id + '/export.csv?perq=1')).text(), pxExam.id)).replace(/^\uFEFF/, ''));
  const nq = nMcTf + 2;
  ok(pq[0][4].startsWith('Part I No. 1') && pq[0][4 + nMcTf].startsWith('Part II No. 1') && pq[0][4 + nq + 1].startsWith('Part II') && pq[0].slice(-4).join('|') === 'Total score|Max|Percent|Essays to grade'
    && pq[1][0] === 'Max points' && pq.length === 3 && pq[2][4 + nq - 1] === 'to grade' && pq[2].slice(4, 4 + nMcTf).every((v) => v === '0'),
    'scores per question CSV: a column per question numbered as in the exam (' + pq[0].slice(4, 7).join(', ') + ' …), a Max points row, the parts and the total');
  await teacher.goto(BASE + '/teacher#results/' + pxExam.id); await teacher.waitForSelector('.partscores');
  ok((await teacher.textContent('.partscores')).includes('Part I: 0/' + nMcTf), 'the Results list shows the part scores under the total');
  await teacher.click('[data-answers]'); await teacher.waitForSelector('.resp-part');
  ok((await teacher.$$('.resp-part')).length === 3, 'the answers window groups the answers by part');
  await teacher.click('.dialog .btn:has-text("Close")');

  // a Bonus part chosen by topic: a blank with topic "Bonus" goes there, not to Part II; its points are extra (not in the total)
  const bx = await teacher.evaluate(async () => {
    const post = async (u, b) => (await fetch(u, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' }, body: JSON.stringify(b) })).json();
    const cls = (await (await fetch('/api/teacher/classes')).json()).classes[0];
    const bq = (await post('/api/teacher/questions', { code: 'BONUS-1', type: 'FIB', text: '2 + 2 = ____', answer: '4', points: 2, topic: 'Bonus' })).question;
    const qs = (await (await fetch('/api/teacher/questions')).json()).questions.filter((x) => !x.problems.length && x.id !== bq.id);
    const fib = qs.find((x) => x.type === 'FIB'), tf = qs.find((x) => x.type === 'TF');
    const x = (await post('/api/teacher/exams', { classId: cls.id, title: 'Bonus quiz', questionIds: [bq.id, fib.id, tf.id], shuffleQuestions: false,
      options: { securityLevel: 'CUSTOM', focusWarnings: 3, parts: [{ title: 'Part I – True/false', types: ['TF'] }, { title: 'Part II – Fill in the blank', types: ['FIB'] },
        { title: 'Bonus', topics: ['Bonus'], bonus: true }] },
      timeLimitMinutes: 20, startAt: new Date(Date.now() - 60000).toISOString(), endAt: new Date(Date.now() + 3600000).toISOString() })).exam;
    await post('/api/teacher/exams/' + x.id, { publish: true });
    return { id: x.id, tfPts: tf.points, fibPts: fib.points };
  });
  await teacher.goto(BASE + '/teacher#exam/' + bx.id); await teacher.waitForSelector('#partsBox .partrow');
  ok((await teacher.textContent('#partsBox .partrow:nth-child(3)')).includes('Topics: Bonus') && await teacher.isChecked('[data-pbonus="2"]')
    && (await teacher.textContent('#partsBox .partrow:nth-child(3)')).includes('1 question, 2 points'), 'the exam editor shows the Bonus part: by topic, bonus, 1 question');
  { // a part that ticks a type but also has a topic the questions don't have (e.g. an old topic): its type still goes there, not to the last part
    const core = require('../src/exam-core');
    const ex = { options: { parts: core.normParts([{ title: 'Part I', types: ['MC'], topics: ['Old topic'] }, { title: 'Part II', types: ['FIB'] }, { title: 'Part III', types: ['ESSAY'] },
      { title: 'Bonus', types: ['TF'], topics: ['Bonus'], bonus: true }]) } };
    ok(core.partIndex(ex, { type: 'MC', topic: 'Motors' }) === 0 && core.partIndex(ex, { type: 'MC', topic: '' }) === 0 && core.partIndex(ex, { type: 'ESSAY', topic: 'Motors' }) === 2
      && core.partIndex(ex, { type: 'FIB', topic: 'Motors' }) === 1 && core.partIndex(ex, { type: 'TF', topic: 'Bonus' }) === 3,
      'MC questions go to the part that ticks MC even when it also has a topic they lack (not to the last part)');
  }
  await student.goto(BASE + '/exam?id=' + bx.id); await student.waitForSelector('#screen-rules:not([hidden])');
  ok((await student.textContent('#factPoints')).trim() === String(bx.tfPts + bx.fibPts), 'the total points shown to students leave out the bonus');
  await student.check('#agree'); await student.waitForFunction(() => !document.querySelector('#startBtn').disabled); await student.click('#startBtn');
  await student.waitForSelector('#screen-exam:not([hidden])');
  const bheads = await student.$$eval('.part-head', (h) => h.map((x) => x.textContent));
  ok(bheads.length === 3 && bheads[2].startsWith('Bonus') && bheads[2].includes('bonus points') && (await student.textContent('.question:last-child .q-text')).includes('2 + 2'),
    'the blank with topic "Bonus" is in the Bonus part, not in Part II, marked as extra points');
  await student.fill('.question:last-child input.blank', '4');
  await student.click('#submitBtn'); await student.click('#confirmYes'); await student.waitForSelector('#screen-result:not([hidden])');
  const ba = await dbOne('SELECT a.score, a.max_score, a.percent FROM attempts a WHERE a.exam_id = $1', [bx.id]);
  ok(Number(ba.max_score) === bx.tfPts + bx.fibPts && Number(ba.score) === 2 && Math.abs(Number(ba.percent) - Math.round(200 / (bx.tfPts + bx.fibPts) * 100) / 100) < 0.01,
    'bonus points add to the score, not to the total (' + ba.score + ' / ' + ba.max_score + ')');
  const bps = await teacher.evaluate(async (id) => (await (await fetch('/api/teacher/exams/' + id + '/results')).json()).attempts[0].part_scores, bx.id);
  ok(bps[2].bonus && bps[2].score === 2 && bps[1].max === bx.fibPts, 'Results show the bonus part as "+2 bonus"');

  // ── Passwords: admin reset (forgiving temporary code), forced new password, forgot-password email ──
  const pwUser = await newUser();
  // the page may move to the sign-in page by itself at the same moment (after signing out): that is fine
  const goHome = async () => { try { await pwUser.goto(BASE + '/'); } catch (e) { if (!/ERR_ABORTED|interrupted/.test(e.message)) throw e; await pwUser.waitForLoadState(); } };
  await pwUser.goto(BASE + '/#signup');
  await pwUser.fill('#upName', 'Lea Cruz'); await pwUser.fill('#upEmail', 'lea@student.edu'); await pwUser.fill('#upPass', 'student-pass-9');
  await pwUser.click('#signUp button[type=submit]'); await pwUser.waitForURL(/\/student/);
  await pwUser.evaluate(() => fetch('/api/auth/logout', { method: 'POST', headers: { 'X-Requested-With': 'fetch' } }));
  await goHome(); await pwUser.waitForSelector('#signIn');
  for (let i = 0; i < 10; i++) await pwUser.evaluate((i) => fetch('/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' }, body: JSON.stringify({ email: 'lea@student.edu', password: 'guess-' + i }) }), i);
  const leaId = (await dbOne(`SELECT id FROM users WHERE email = 'lea@student.edu'`)).id;
  const leaTemp = await admin.evaluate(async (id) => (await (await fetch('/api/admin/users/' + id + '/reset-password', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' }, body: '{}' })).json()).tempPassword, leaId);
  await goHome();
  await pwUser.fill('#inEmail', 'lea@student.edu'); await pwUser.fill('#inPass', leaTemp.toLowerCase() + ' '); await pwUser.press('#inPass', 'Enter');
  await pwUser.waitForURL(/\/student/);
  ok(true, 'temporary password works in small letters with a space, even after 10 earlier wrong tries');
  await pwUser.waitForSelector('.dialog:has-text("Choose your own password")');
  ok(!(await pwUser.isVisible('.dialog .x')), 'after a temporary password, choosing a new one is required (no close button)');
  await pwUser.fill('#cnNew', 'my-new-pass-1'); await pwUser.fill('#cnAgain', 'my-new-pass-1'); await pwUser.click('.dialog .btn.primary');
  ok(await toastSays(pwUser, 'Password saved'), 'student saves a new password');
  ok((await dbOne(`SELECT must_change_password FROM users WHERE id = $1`, [leaId])).must_change_password === false, 'the "must change password" flag is cleared');
  // Forgot password by email
  await pwUser.evaluate(() => fetch('/api/auth/logout', { method: 'POST', headers: { 'X-Requested-With': 'fetch' } }));
  await goHome();
  await pwUser.fill('#inEmail', 'lea@student.edu');
  await pwUser.click('#forgotLink');
  await pwUser.waitForSelector('#fpEmail');
  ok((await pwUser.inputValue('#fpEmail')) === 'lea@student.edu', 'forgot-password box is filled with the typed email');
  const before = outbox.length;
  await pwUser.click('.dialog .btn.primary');
  await pwUser.waitForSelector('#fpMsg .note.ok');
  const mail = outbox[outbox.length - 1];
  ok(outbox.length === before + 1 && mail.to === 'lea@student.edu' && /\/reset\?token=[0-9a-f]{64}/.test(mail.text), 'a reset link is emailed');
  const nobody = await pwUser.evaluate(async () => (await (await fetch('/api/auth/forgot', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' }, body: JSON.stringify({ email: 'nobody@student.edu' }) })).json()));
  ok(nobody.ok && outbox.length === before + 1, 'an unknown email gets the same answer and no email (no account guessing)');
  const link = mail.text.match(/https?:\/\/\S+\/reset\?token=[0-9a-f]{64}/)[0];
  await pwUser.goto(link);
  await pwUser.waitForSelector('#rpNew');
  ok(!pwUser.url().includes('token='), 'the secret link is removed from the address bar');
  await pwUser.fill('#rpNew', 'from-email-1'); await pwUser.fill('#rpAgain', 'from-email-1'); await pwUser.click('#rpSave');
  await pwUser.waitForURL(/\/student/);
  ok(true, 'new password set from the email link, and signed in');
  const reuse = await pwUser.evaluate(async (t) => (await (await fetch('/api/auth/reset', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' }, body: JSON.stringify({ token: t, password: 'again-pass-1' }) })).json()).code, link.split('token=')[1]);
  ok(reuse === 'BAD_LINK', 'a reset link works only once');
  const testMail = await admin.evaluate(async () => (await (await fetch('/api/admin/test-email', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' }, body: '{}' })).json()));
  ok(testMail.ok && outbox[outbox.length - 1].to === 'admin@test.local', 'admin can send a test email');

  // ── Offline exam not open yet: a countdown instead of the Start button, even without internet; a new opening time is picked up online ──
  const lateOff = await teacher.evaluate(async () => {
    const post = async (u, b) => (await fetch(u, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' }, body: JSON.stringify(b) })).json();
    const cls = (await (await fetch('/api/teacher/classes')).json()).classes[0];
    const ids = (await (await fetch('/api/teacher/questions')).json()).questions.filter((q) => q.type === 'TF').slice(0, 2).map((q) => q.id);
    const body = { classId: cls.id, title: 'Offline later', questionIds: ids, timeLimitMinutes: 10, password: 'LATE-OPEN-77', options: { offlineMode: true },
      startAt: new Date(Date.now() + 2 * 3600000).toISOString(), endAt: new Date(Date.now() + 4 * 3600000).toISOString() };
    const x = (await post('/api/teacher/exams', body)).exam;
    await post('/api/teacher/exams/' + x.id, { publish: true });
    return { id: x.id, body };
  });
  await student.goto(BASE + '/exam?id=' + lateOff.id + '&download=1');
  await student.waitForFunction(() => /Ready offline|could not/.test(document.querySelector('#dlStatus') ? document.querySelector('#dlStatus').textContent : ''), null, { timeout: 60000 });
  await student.context().setOffline(true);
  await student.goto(BASE + '/exam?id=' + lateOff.id);
  await student.waitForSelector('#screen-rules:not([hidden]) #offlineCard:not([hidden])', { timeout: 20000 });
  await student.check('#agree');
  ok(await student.isVisible('#openWait') && /opens in/.test(await student.textContent('#openWait')) && /[12]:\d\d:\d\d/.test(await student.textContent("#openWait"))
    && !(await student.isVisible('#startBtn')) && !(await student.isVisible('#examPassword')), 'offline, before the opening time: a countdown in place of the Start button and the password box');
  await shot(student, '31-offline-countdown');
  await student.context().setOffline(false);
  await teacher.evaluate(async (l) => fetch('/api/teacher/exams/' + l.id, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' },
    body: JSON.stringify(Object.assign({}, l.body, { startAt: new Date(Date.now() - 60000).toISOString() })) }), lateOff);
  await student.goto(BASE + '/exam?id=' + lateOff.id);
  await student.waitForSelector('#screen-rules:not([hidden]) #offlineCard:not([hidden])', { timeout: 20000 });
  await student.waitForSelector('#startBtn', { state: 'visible', timeout: 10000 });
  ok(await student.isVisible('#examPassword') && !(await student.isVisible('#openWait')), 'with internet, the downloaded exam picks up the new opening time: the Start button is back');

  // ── Offline exam: download, take it without internet, receipt code, send when back online ──
  const offExam = await teacher.evaluate(async () => {
    const post = async (u, b) => (await fetch(u, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' }, body: JSON.stringify(b) })).json();
    const cls = (await (await fetch('/api/teacher/classes')).json()).classes[0];
    const ids = (await (await fetch('/api/teacher/questions')).json()).questions.filter((q) => q.type === 'TF').slice(0, 2).map((q) => q.id);
    const weak = await post('/api/teacher/exams', { classId: cls.id, title: 'Offline weak', questionIds: ids, password: 'abc', options: { offlineMode: true } });
    const x = (await post('/api/teacher/exams', { classId: cls.id, title: 'Offline quiz', questionIds: ids, timeLimitMinutes: 10, password: 'K7M-Q2X-9PD', shuffleQuestions: false,
      options: { offlineMode: true }, startAt: new Date(Date.now() - 60000).toISOString(), endAt: new Date(Date.now() + 3600000).toISOString() })).exam;
    const pub = await post('/api/teacher/exams/' + x.id, { publish: true });
    return { id: x.id, weak: weak.error || '', pub: pub.ok ? '' : pub.error };
  });
  ok(offExam.weak.includes('at least 8'), 'an offline exam needs a strong password');
  await teacher.goto(BASE + '/teacher#exam/' + offExam.id); await teacher.waitForSelector('input[name=eNet][value=OFFLINE]');
  ok((await teacher.isChecked('input[name=eNet][value=OFFLINE]')) && (await teacher.textContent('#passShow')).includes('K7M-Q2X-9PD'), 'exam editor shows "Offline exam" and the password to announce');
  await student.goto(BASE + '/exam?id=' + offExam.id);
  await student.waitForSelector('#screen-rules:not([hidden]), #screen-error:not([hidden])', { timeout: 15000 }).catch(() => {});
  await student.waitForTimeout(1500);
  await student.waitForSelector('#offlineCard:not([hidden]) #dlBtn');
  await student.click('#dlBtn');
  await student.waitForFunction(() => /Ready offline|could not/.test(document.querySelector('#dlStatus') ? document.querySelector('#dlStatus').textContent : ''), null, { timeout: 60000 });
  ok((await student.textContent('#dlStatus')).includes('Ready offline') && (await student.textContent('#offlineCard')).includes('Downloaded on this device'), 'student downloads the exam for offline: "Ready offline"');
  ok(await student.isVisible('#examPassword') && !(await dbOne('SELECT 1 AS x FROM attempts WHERE exam_id = $1', [offExam.id])),
    'after downloading, this device uses the downloaded copy (password needed), even with internet: no online attempt can start');
  await teacher.goto(BASE + '/teacher#results/' + offExam.id); await teacher.waitForSelector('.panel h3:has-text("Offline copies")');
  ok((await teacher.locator('.panel', { hasText: 'Offline copies' }).locator('.statgrid').textContent()).includes('1 / '), 'Results show who has downloaded the offline copy');
  const [sheet] = await Promise.all([teacher.waitForEvent('popup'), teacher.click('#examDaySheet')]);
  await sheet.waitForSelector('table tbody tr');
  const sheetText = await sheet.textContent('body');
  ok(sheetText.includes('K7M-Q2X-9PD') && sheetText.includes('Juan Dela Cruz') && sheetText.includes('Receipt code'), 'the exam-day sheet has the password, the steps and the attendance list');
  await sheet.close();
  await student.context().setOffline(true);
  await student.goto(BASE + '/exam?id=' + offExam.id);
  await student.waitForSelector('#screen-rules:not([hidden]) #offlineCard:not([hidden])', { timeout: 20000 });
  ok((await student.textContent('#offlineCard')).includes('No internet is needed'), 'without internet, the downloaded exam still opens');
  await student.check('#agree');
  await student.fill('#examPassword', 'WRONG-PASS-1'); await student.click('#startBtn');
  await student.waitForSelector('#startError:not([hidden])');
  ok((await student.textContent('#startError')).includes('not right'), 'a wrong password does not unlock it');
  await student.fill('#examPassword', 'k7m q2x 9pd'); await student.click('#startBtn');
  await student.waitForSelector('#screen-exam:not([hidden])', { timeout: 20000 });
  await student.click('#questions .question:nth-child(1) label:has-text("True")');
  ok((await student.textContent('#saveState')).includes('Offline exam'), 'the right password (any letter case) unlocks it; "Offline exam · saved on this device"');
  await student.reload();
  await student.waitForSelector('#screen-rules:not([hidden])', { timeout: 20000 });
  ok((await student.textContent('#startBtn')).includes('Continue exam'), 'after a reload, the offline exam can be continued');
  await student.check('#agree'); await student.click('#startBtn');
  await student.waitForSelector('#screen-exam:not([hidden])');
  ok(await student.isChecked('#questions .question:nth-child(1) input[value="TRUE"], #questions .question:nth-child(1) input:checked'), 'the answer given before the reload is still there');
  await student.click('#questions .question:nth-child(2) label:has-text("False")');
  await student.click('#submitBtn'); await student.click('#confirmYes');
  await student.waitForSelector('#pendingReceipt:not([hidden])');
  const offReceipt = (await student.textContent('#pendingReceipt b')).trim();
  await shot(student, '20-offline-receipt');
  ok(/^[A-Z2-9]{3}-[A-Z2-9]{3}$/.test(offReceipt), 'finishing offline shows a receipt code (' + offReceipt + ')');
  await student.context().setOffline(false);
  await student.waitForSelector('#screen-result:not([hidden])', { timeout: 30000 });
  const offRow = await dbOne(`SELECT id, status, offline, receipt, review, score, max_score FROM attempts WHERE exam_id = $1`, [offExam.id]);
  ok(offRow && offRow.status === 'SUBMITTED' && offRow.offline && offRow.receipt === offReceipt && !offRow.review && offRow.max_score === 2,
    'back online: the answers are sent, graded and the receipt matches (' + JSON.stringify(offRow) + ')');
  await teacher.goto(BASE + '/teacher#exams'); await teacher.goto(BASE + '/teacher#results/' + offExam.id); await teacher.waitForSelector('[data-answers]');
  const offNotes = await teacher.textContent('#aRows');
  ok(offNotes.includes('Offline') && offNotes.includes('Receipt ' + offReceipt), 'Results show "Offline" and the receipt code');
  // changed answers don't match the receipt; an answer file can be uploaded by the teacher
  const off2 = await teacher.evaluate(async () => {
    const post = async (u, b) => (await fetch(u, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' }, body: JSON.stringify(b) })).json();
    const cls = (await (await fetch('/api/teacher/classes')).json()).classes[0];
    const ids = (await (await fetch('/api/teacher/questions')).json()).questions.filter((q) => q.type === 'TF').slice(0, 1).map((q) => q.id);
    const mk = async (title) => { const x = (await post('/api/teacher/exams', { classId: cls.id, title, questionIds: ids, timeLimitMinutes: 10, password: 'AAAA-BBBB-CC', options: { offlineMode: true },
      startAt: new Date(Date.now() - 60000).toISOString(), endAt: new Date(Date.now() + 3600000).toISOString() })).exam; await post('/api/teacher/exams/' + x.id, { publish: true }); return x.id; };
    return { a: await mk('Offline tamper'), b: await mk('Offline file') };
  });
  const tamper = await student.evaluate(async (examId) => {
    const post = async (b) => (await fetch('/api/attempt', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' }, body: JSON.stringify(b) })).json();
    const d = await post({ action: 'download', examId });
    return post({ action: 'offlineSubmit', packageId: d.packageId, answers: { x: 'TRUE' }, startedAt: Date.now() - 60000, finishedAt: Date.now() - 1000, receipt: 'AAA-AAA', events: [], deviceNow: Date.now() + 2 * 3600000 });
  }, off2.a);
  const tRow = await dbOne(`SELECT review FROM attempts WHERE exam_id = $1`, [off2.a]);
  ok(tamper.submitted && tRow.review && tRow.review.join(' ').includes('does not match'), 'answers changed after the receipt are flagged "Please check"');
  ok(tRow.review.join(' ').includes('2 hours ahead of the real time') && tRow.review.join(' ').includes('started before the exam opened'), 'a device clock moved forward (to start early) is flagged "Please check"');
  const pkgB = await student.evaluate(async (examId) => (await (await fetch('/api/attempt', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' }, body: JSON.stringify({ action: 'download', examId }) })).json()).packageId, off2.b);
  await teacher.goto(BASE + '/teacher#exams'); await teacher.goto(BASE + '/teacher#results/' + off2.b); await teacher.waitForSelector('[data-offfile]', { state: 'attached' });
  await teacher.setInputFiles('[data-offfile]', { name: 'answers.json', mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify({ kind: 'exam-wizard-answers', attemptId: pkgB, answers: {}, finishedMs: Date.now() - 5000, student: { name: 'Juan Dela Cruz' } })) });
  ok(await toastSays(teacher, 'Juan Dela Cruz: received'), 'teacher uploads the answer file of a student who finished offline');
  const fRow = await dbOne(`SELECT status, offline FROM attempts WHERE exam_id = $1`, [off2.b]);
  ok(fRow && fRow.status === 'SUBMITTED' && fRow.offline, 'the uploaded offline answers are graded');

  // ── QR hand-in: the student's device never gets internet; a qrHelper scans the QR codes ──
  const qrExam = await teacher.evaluate(async () => {
    const post = async (u, b) => (await fetch(u, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' }, body: JSON.stringify(b) })).json();
    const cls = (await (await fetch('/api/teacher/classes')).json()).classes[0];
    const qs = (await (await fetch('/api/teacher/questions')).json()).questions;
    const ids = [qs.find((q) => q.type === 'TF').id, qs.find((q) => q.type === 'ESSAY').id];
    const x = (await post('/api/teacher/exams', { classId: cls.id, title: 'QR quiz', questionIds: ids, timeLimitMinutes: 10, password: 'QRQR-1234-XY', shuffleQuestions: false,
      options: { offlineMode: true }, startAt: new Date(Date.now() - 60000).toISOString(), endAt: new Date(Date.now() + 3600000).toISOString() })).exam;
    await post('/api/teacher/exams/' + x.id, { publish: true });
    const link = (await post('/api/teacher/exams/' + x.id + '/collectors', { label: 'Ana (assistant)', hours: 4 })).link;
    const link2 = (await post('/api/teacher/exams/' + x.id + '/collectors', { label: 'Old link', hours: 4 })).link;
    const links = (await (await fetch('/api/teacher/exams/' + x.id + '/collectors')).json()).links;
    await post('/api/teacher/exams/' + x.id + '/collectors', { revoke: links.find((l) => l.label === 'Old link').id });
    return { id: x.id, link, link2 };
  });
  await student.goto(BASE + '/exam?id=' + qrExam.id);
  await student.waitForSelector('#offlineCard:not([hidden]) #dlBtn'); await student.click('#dlBtn');
  await student.waitForFunction(() => /Ready offline|could not/.test((document.querySelector('#dlStatus') || {}).textContent || ''), null, { timeout: 60000 });
  await student.context().setOffline(true);
  await student.goto(BASE + '/exam?id=' + qrExam.id);
  await student.waitForSelector('#screen-rules:not([hidden]) #offlineCard:not([hidden])', { timeout: 20000 });
  await student.check('#agree'); await student.fill('#examPassword', 'QRQR-1234-XY'); await student.click('#startBtn');
  await student.waitForSelector('#screen-exam:not([hidden])', { timeout: 20000 });
  await student.click('#questions .question:nth-child(1) label:has-text("True")');
  const essay = 'Ohm\'s law: V = I × R, so R = V / I = 10 Ω. '.repeat(40);
  await student.fill('#questions .question:nth-child(2) textarea', essay);
  await student.click('#submitBtn'); await student.click('#confirmYes');
  await student.waitForSelector('#qrBox:not([hidden]) #qrShow');
  await student.click('#qrShow');
  await student.addScriptTag({ content: fs.readFileSync(path.join(__dirname, '..', 'public', 'vendor', 'jsqr.js'), 'utf8') });
  const qrTexts = [];
  for (let k = 0; k < 10; k++) {
    const t = await student.evaluate(async () => {
      const img = document.querySelector('#qrImg'); await img.decode();
      const c = document.createElement('canvas'); c.width = img.naturalWidth; c.height = img.naturalHeight;
      const g = c.getContext('2d'); g.drawImage(img, 0, 0);
      const r = window.jsQR(g.getImageData(0, 0, c.width, c.height).data, c.width, c.height);
      return r ? new TextDecoder('utf-8').decode(new Uint8Array(r.binaryData)) : null;
    });
    if (t && !qrTexts.includes(t)) qrTexts.push(t);
    const total = t ? Number(t.split('|')[2]) : 0;
    if (total && qrTexts.length >= total) break;
    if (await student.isVisible('#qrNext')) await student.click('#qrNext'); else break;
  }
  await shot(student, '21-offline-qr');
  ok(qrTexts.length >= 2 && qrTexts.every((t) => t.startsWith('EWQ|')), 'a long answer becomes ' + qrTexts.length + ' QR codes that a phone can read');
  // the qrHelper opens the collector link (no account) and scans
  const helperCtx = await browser.newContext({ viewport: { width: 400, height: 800 } });
  const qrHelper = await helperCtx.newPage();
  qrHelper.on('pageerror', (e) => errors.push('helper: ' + e.message));
  await qrHelper.goto(BASE + qrExam.link2);
  await qrHelper.waitForSelector('#err:not([hidden])');
  ok((await qrHelper.textContent('#err')).includes('turned off'), 'a helper link that was turned off does not work');
  await qrHelper.goto(BASE + qrExam.link);
  await qrHelper.waitForFunction(() => document.querySelector('#title').textContent.includes('QR quiz'));
  ok((await qrHelper.textContent('#sub')).includes('Ana (assistant)'), 'the helper link opens the scanner for this exam only');
  for (const t of qrTexts.slice().reverse()) await qrHelper.evaluate((x) => window.EWCollect.handleText(x), t); // any order
  await qrHelper.waitForSelector('#list li .ok', { timeout: 15000 });
  const hl = await qrHelper.textContent('#list');
  const qrRow = await dbOne(`SELECT a.status, a.offline, a.review, a.score, (SELECT student_answer FROM responses r WHERE r.attempt_id = a.id AND r.type = 'ESSAY') AS essay
      FROM attempts a WHERE a.exam_id = $1`, [qrExam.id]);
  ok(hl.includes('Juan Dela Cruz') && hl.includes('Received') && !/\d+ \/ \d+/.test(hl), 'helper sees "Juan Dela Cruz ✓ Received" (no score)');
  ok(qrRow && qrRow.status === 'SUBMITTED' && qrRow.offline && !qrRow.review && qrRow.essay === essay, 'the scanned answers are graded; the long essay (with Ω and ×) arrived complete');
  // the teacher's own scanner: the same codes again are recognised as already received
  await teacher.goto(BASE + '/collect?exam=' + qrExam.id);
  await teacher.waitForFunction(() => document.querySelector('#title').textContent.includes('QR quiz'));
  for (const t of qrTexts) await teacher.evaluate((x) => window.EWCollect.handleText(x), t);
  await teacher.waitForSelector('#list li .ok', { timeout: 15000 });
  ok((await teacher.textContent('#list')).includes('Already received'), 'scanning the same student twice: "Already received", nothing changes');
  // the student's device later gets internet: nothing is sent twice
  await student.context().setOffline(false);
  await student.waitForSelector('#screen-result:not([hidden])', { timeout: 30000 });
  ok((await dbOne('SELECT count(*)::int AS n FROM attempts WHERE exam_id = $1', [qrExam.id])).n === 1, 'when the student\'s device gets internet later, the same answers are not counted twice');
  await helperCtx.close();

  // ── Offline fixes: a voided offline exam, My Exams without internet, a void made while offline, old unfinished attempts ──
  const voidOff = await teacher.evaluate(async () => {
    const post = async (u, b) => (await fetch(u, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' }, body: JSON.stringify(b) })).json();
    const cls = (await (await fetch('/api/teacher/classes')).json()).classes[0];
    const ids = (await (await fetch('/api/teacher/questions')).json()).questions.filter((q) => q.type === 'TF').slice(0, 1).map((q) => q.id);
    const x = (await post('/api/teacher/exams', { classId: cls.id, title: 'Offline void quiz', questionIds: ids, timeLimitMinutes: 10, password: 'VOID-TEST-99',
      options: { offlineMode: true }, startAt: new Date(Date.now() - 60000).toISOString(), endAt: new Date(Date.now() + 3600000).toISOString() })).exam;
    await post('/api/teacher/exams/' + x.id, { publish: true });
    return x.id;
  });
  await student.goto(BASE + '/exam?id=' + voidOff);
  await student.waitForSelector('#offlineCard:not([hidden]) #dlBtn'); await student.click('#dlBtn');
  await student.waitForFunction(() => /Ready offline|could not/.test((document.querySelector('#dlStatus') || {}).textContent || ''), null, { timeout: 60000 });
  await student.context().setOffline(true);
  await student.goto(BASE + '/exam?id=' + voidOff);
  await student.waitForSelector('#screen-rules:not([hidden]) #examPassword', { timeout: 20000 });
  await student.check('#agree'); await student.fill('#examPassword', 'VOID-TEST-99'); await student.click('#startBtn');
  await student.waitForSelector('#screen-exam:not([hidden])', { timeout: 20000 });
  await student.evaluate(() => { document.hasFocus = () => false; window.dispatchEvent(new Event('blur')); });
  await student.waitForSelector('#voidModal:not([hidden])', { timeout: 10000 });
  await student.goto(BASE + '/student'); // My Exams without internet → the downloaded exams
  await student.waitForSelector('.off-item', { timeout: 20000 });
  const offList = await student.textContent('#list');
  ok(offList.includes('Offline void quiz') && offList.includes('Voided · not sent yet'), 'My Exams without internet shows the downloaded exams; a voided one says "Voided · not sent yet"');
  await shot(student, '22-offline-list');
  await student.context().setOffline(false);
  await student.goto(BASE + '/exam?id=' + voidOff);
  await student.waitForFunction(() => (document.querySelector('#voidOffline') || {}).textContent.includes('Sent to your teacher') || (document.querySelector('#voidOffline') || {}).textContent.includes('sent to your teacher.'), null, { timeout: 20000 });
  const vRow = await dbOne('SELECT status, review FROM attempts WHERE exam_id = $1', [voidOff]);
  ok(vRow && vRow.status === 'VOIDED' && !vRow.review, 'the offline void arrives as Voided, shows "✓ sent to your teacher", and no false receipt warning');
  await student.goto(BASE + '/offline'); await student.waitForSelector('.off-item');
  ok((await student.textContent('#list')).includes('Voided · sent ✓'), 'the downloaded-exams page then says "Voided · sent ✓"');
  // an online exam voided while the internet was off: the void is sent the next time the page opens
  const lostExam = await mkExam('Lost void quiz', {});
  await student.goto(BASE + '/exam?id=' + lostExam);
  await student.waitForSelector('#screen-rules:not([hidden])'); await student.check('#agree'); await student.click('#startBtn');
  await student.waitForSelector('#screen-exam:not([hidden])');
  await student.context().setOffline(true);
  await student.evaluate(() => { document.hasFocus = () => false; window.dispatchEvent(new Event('blur')); });
  await student.waitForSelector('#voidModal:not([hidden])', { timeout: 10000 });
  await student.waitForTimeout(500);
  const stillIn = (await dbOne('SELECT status FROM attempts WHERE exam_id = $1', [lostExam])).status;
  await student.goto('about:blank');
  await student.context().setOffline(false);
  await student.goto(BASE + '/exam?id=' + lostExam);
  await student.waitForSelector('#screen-error:not([hidden]), #screen-rules:not([hidden])', { timeout: 20000 });
  ok(stillIn === 'IN_PROGRESS' && (await dbOne('SELECT status FROM attempts WHERE exam_id = $1', [lostExam])).status === 'VOIDED',
    'a void that happened without internet is sent the next time the exam page opens');
  // Results: an attempt whose time ran out long ago is "Time ran out (not submitted)", not "In progress"
  const oldExam = await mkExam('Old attempt quiz', {});
  await student.evaluate(async (examId) => {
    const post = async (b) => (await fetch('/api/attempt', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' }, body: JSON.stringify(b) })).json();
    await post({ action: 'start', examId, env: { monitorCheck: 'supported', userAgent: navigator.userAgent } });
  }, oldExam);
  await db.query(`UPDATE attempts SET started_at = now() - interval '5 hours', deadline = now() - interval '4 hours' WHERE exam_id = $1`, [oldExam]);
  await teacher.goto(BASE + '/teacher#exams'); await teacher.goto(BASE + '/teacher#results/' + oldExam); await teacher.waitForSelector('[data-answers]');
  ok((await teacher.textContent('#aRows')).includes('Time ran out'), 'Results: an old unfinished attempt shows "Time ran out (not submitted)"');

  // ── My Exams: offline exams are labelled and can be downloaded from there; students see their current rank ──
  const dashOff = await teacher.evaluate(async () => {
    const post = async (u, b) => (await fetch(u, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' }, body: JSON.stringify(b) })).json();
    const cls = (await (await fetch('/api/teacher/classes')).json()).classes[0];
    const ids = (await (await fetch('/api/teacher/questions')).json()).questions.filter((q) => q.type === 'TF').slice(0, 1).map((q) => q.id);
    const x = (await post('/api/teacher/exams', { classId: cls.id, title: 'Dashboard offline quiz', questionIds: ids, timeLimitMinutes: 10, password: 'DASH-OFF-123',
      options: { offlineMode: true }, startAt: new Date(Date.now() - 60000).toISOString(), endAt: new Date(Date.now() + 3600000).toISOString() })).exam;
    await post('/api/teacher/exams/' + x.id, { publish: true });
    return x.id;
  });
  await student.goto(BASE + '/student'); await student.waitForSelector('.item');
  await student.click(`.item[data-id="${dashOff}"]`); await student.waitForSelector('#offbox a.btn');
  ok((await student.textContent(`.item[data-id="${dashOff}"]`)).includes('Offline exam') && (await student.textContent('#offbox')).includes('weak or no internet') &&
    (await student.textContent('.tiles')).includes('Offline exam'), 'My Exams shows "📥 Offline exam" before starting, with a Download for offline button');
  await shot(student, '23-dashboard-offline');
  await student.click('#offbox a.btn');
  await student.waitForFunction(() => /Ready offline|could not/.test((document.querySelector('#dlStatus') || {}).textContent || ''), null, { timeout: 60000 });
  ok((await student.textContent('#dlStatus')).includes('Ready offline'), 'the button on My Exams downloads it straight away');
  await student.goto(BASE + '/student'); await student.waitForSelector('.item');
  await student.click(`.item[data-id="${dashOff}"]`); await student.waitForSelector('#offbox.ready');
  ok((await student.textContent('#offbox')).includes('Downloaded on this device'), 'My Exams then says "✓ Downloaded on this device"');
  // rank: one other student scored higher
  const rankExam = await mkExam('Rank quiz', {});
  const teacherId = (await dbOne(`SELECT teacher_id FROM exams WHERE id = $1`, [rankExam])).teacher_id;
  await db.query(`INSERT INTO attempts (id, exam_id, student_id, status, started_at, submitted_at, score, max_score, percent, pending_essays)
      VALUES (gen_random_uuid(), $1, $2, 'SUBMITTED', now(), now(), 1, 1, 100, 0)`, [rankExam, teacherId]);
  await student.goto(BASE + '/exam?id=' + rankExam);
  await student.waitForSelector('#screen-rules:not([hidden])'); await student.check('#agree'); await student.click('#startBtn');
  await student.waitForSelector('#screen-exam:not([hidden])');
  await student.click('#questions .question label:has-text("False")');
  await student.click('#submitBtn'); await student.click('#confirmYes');
  await student.waitForSelector('#resultRank:not([hidden])');
  const rText = await student.textContent('#resultRank');
  ok(rText.includes('Rank = 2/2') && rText.includes('Percentile rank = 25') && rText.includes('Mean = 50'), 'after submitting, the student sees the rank and class statistics (' + rText.trim().slice(0, 60) + ')');
  await student.goto(BASE + '/student'); await student.waitForSelector('.item');
  await student.click(`.item[data-id="${rankExam}"]`); await student.waitForSelector('#startbox .scorebox');
  const rep = await student.textContent('#startbox');
  ok(rep.includes('0.00%') && rep.includes('Rank = 2/2') && rep.includes('Median = 50'), 'My Exams shows the results report: score, rank 2/2, mean, median, percentile');
  await student.waitForSelector('#breakdown .bd-q');
  ok((await student.textContent('#breakdown')).includes('Points per question') && (await student.$eval('#breakdown .bd-q', (e) => e.children[0].textContent + '|' + e.children[1].textContent)) === 'No. 1|0 / 1' && await student.isVisible('#breakdown .bd-q.none'),
    'below the score: the points of each question (No. 1: 0 / 1), without the question or the answer: ' + (await student.textContent('#breakdown')).replace(/\s+/g, ' ').slice(0, 120));
  const [rpop] = await Promise.all([student.waitForEvent('popup'), student.click('#printResult')]);
  await rpop.waitForSelector('.box');
  ok((await rpop.textContent('body')).includes('Points per question'), 'the printed result has the points per question too');
  ok((await rpop.textContent('body')).includes('Rank = 2/2') && (await rpop.textContent('.box')).includes('0.00%'), 'a printable result report opens');
  await rpop.close();
  await teacher.evaluate(async (id) => {
    const x = (await (await fetch('/api/teacher/exams/' + id)).json()).exam;
    await fetch('/api/teacher/exams/' + id, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' },
      body: JSON.stringify({ classId: x.class_id, title: x.title, questionIds: x.question_ids, startAt: x.start_at, endAt: x.end_at, timeLimitMinutes: x.time_limit_min, showScore: true, options: Object.assign({}, x.options, { showRank: false }) }) });
  }, rankExam);
  await student.goto(BASE + '/student'); await student.waitForSelector('.item');
  await student.click(`.item[data-id="${rankExam}"]`); await student.waitForSelector('#startbox .scorebox');
  ok(!(await student.textContent('#startbox')).includes('Rank'), 'with "show rank" turned off, no rank or statistics are shown');
  await teacher.evaluate(async (id) => {
    const x = (await (await fetch('/api/teacher/exams/' + id)).json()).exam;
    await fetch('/api/teacher/exams/' + id, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' },
      body: JSON.stringify({ classId: x.class_id, title: x.title, questionIds: x.question_ids, startAt: x.start_at, endAt: x.end_at, timeLimitMinutes: x.time_limit_min, showScore: true, options: Object.assign({}, x.options, { showBreakdown: false }) }) });
  }, rankExam);
  ok((await student.evaluate(async (id) => (await (await fetch('/api/student/exams/' + id + '/breakdown')).json()).items, rankExam)) === null, 'with "points per question" turned off, they are not sent to the student');
  await db.query('DELETE FROM attempts WHERE exam_id = $1 AND student_id = $2', [rankExam, teacherId]);

  // ── New teacher accounts: need an access code or the admin's approval ──
  await admin.goto(BASE + '/admin#settings'); await admin.waitForSelector('#sTeachMode');
  await admin.selectOption('#sTeachMode', 'approval'); await admin.click('#sSave'); await toastSays(admin, 'Settings saved');
  const appl = await newUser();
  await appl.goto(BASE + '/#signup'); await appl.waitForSelector('#signUp:not([hidden])');
  await appl.check('input[name=role][value=teacher]');
  ok(await appl.isVisible('#approvalNote') && await appl.isVisible('#upNote'), 'the sign-up form explains: an access code, or a request for approval');
  await appl.fill('#upName', 'Rosa Reyes'); await appl.fill('#upEmail', 'rosa@school.edu'); await appl.fill('#upPass', 'teacher-pass-7');
  await appl.fill('#upSchool', 'MSU-IIT'); await appl.fill('#upNote', 'EE instructor, EEE 152');
  await appl.click('#signUp button[type=submit]'); await appl.waitForSelector('#pendingMsg');
  ok((await appl.textContent('#pendingMsg')).includes('Request sent'), 'without a code, the teacher\'s sign-up becomes a request');
  const reqMail = outbox[outbox.length - 1];
  ok(reqMail && reqMail.to === 'admin@test.local' && reqMail.text.includes('Rosa Reyes') && reqMail.text.includes('/admin#signups'), 'the site owner gets an email about the request');
  const pendLogin = await appl.evaluate(async () => (await (await fetch('/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' }, body: JSON.stringify({ email: 'rosa@school.edu', password: 'teacher-pass-7' }) })).json()));
  ok(pendLogin.code === 'PENDING' && pendLogin.error.includes('waiting for the administrator'), 'the teacher cannot sign in before approval (clear message)');
  await admin.goto(BASE + '/admin#signups'); await admin.waitForSelector('[data-approve]');
  ok((await admin.textContent('#signBadge')) === '1' && (await admin.textContent('#view')).includes('EE instructor, EEE 152'), 'Admin → Teacher sign-ups lists the request with their note');
  await shot(admin, '26-teacher-signups');
  await admin.click('[data-approve]'); await toastSays(admin, 'Approved');
  const okMail = outbox[outbox.length - 1];
  ok(okMail.to === 'rosa@school.edu' && okMail.subject.includes('is ready'), 'approving emails the teacher that the account is ready');
  const afterLogin = await appl.evaluate(async () => (await (await fetch('/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' }, body: JSON.stringify({ email: 'rosa@school.edu', password: 'teacher-pass-7' }) })).json()));
  ok(afterLogin.ok && afterLogin.user.role === 'teacher', 'after approval the teacher signs in');
  // with an access code: at once; a wrong code is refused; a declined request is deleted
  const goodCode = await admin.evaluate(async () => (await (await fetch('/api/admin/codes', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' }, body: JSON.stringify({ kind: 'days', amount: 30 }) })).json()).codes[0]);
  const reg = async (email, extra) => appl.evaluate(async ([email, extra]) => {
    const human = await EWHuman.attach(document.createElement('div')).proof();
    return (await (await fetch('/api/auth/register', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' },
      body: JSON.stringify(Object.assign({ role: 'teacher', name: 'T ' + email, email, password: 'teacher-pass-8', human }, extra)) })).json());
  }, [email, extra]);
  // spam checks: no tick, a reused tick, a made-up answer, or the hidden field filled in are all refused (and no account is made)
  const spam = await appl.evaluate(async () => {
    const post = async (b) => (await fetch('/api/auth/register', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' }, body: JSON.stringify(b) })).json();
    const base = (email) => ({ role: 'student', name: 'Bot', email, password: 'robot-pass-1' });
    const none = await post(base('bot1@spam.test'));
    const human = await EWHuman.attach(document.createElement('div')).proof();
    const fake = await post(Object.assign(base('bot2@spam.test'), { human: Object.assign({}, human, { number: (human.number + 1) % 60000 }) }));
    const trap = await post(Object.assign(base('bot3@spam.test'), { human, website: 'http://spam.test' }));
    const first = await post(Object.assign(base('real@student.edu'), { human }));
    const again = await post(Object.assign(base('bot4@spam.test'), { human }));
    return { none, fake, trap, first, again };
  });
  ok(!spam.none.ok && spam.none.error.includes("I'm not a robot") && !spam.fake.ok && !spam.trap.ok && spam.first.ok && !spam.again.ok
    && !(await dbOne(`SELECT 1 AS x FROM users WHERE email LIKE '%@spam.test'`)),
    'sign-up needs the "I\'m not a robot" check: no tick, a wrong answer, the hidden robot field, or reusing one tick are refused');
  await appl.evaluate(async () => { await fetch('/api/auth/logout', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' }, body: '{}' }); });
  const withCode = await reg('coded@school.edu', { accessCode: goodCode });
  const wrongCode = await reg('wrong@school.edu', { accessCode: 'NOPE-NOPE' });
  ok(withCode.ok && !withCode.pending && withCode.user && withCode.user.role === 'teacher', 'with a valid access code, the teacher account works at once');
  ok(!wrongCode.ok && wrongCode.error.includes('not valid') && !(await dbOne(`SELECT 1 AS x FROM users WHERE email = 'wrong@school.edu'`)), 'a wrong access code is refused (no account made)');
  const toDecline = await reg('nope@school.edu', {});
  await admin.goto(BASE + '/admin#overview'); await admin.goto(BASE + '/admin#signups'); await admin.waitForSelector('[data-decline]');
  await admin.click('[data-decline]'); await admin.locator('.overlay').last().locator('.ft .btn.danger, .ft .btn.primary').last().click();
  await toastSays(admin, 'Declined');
  ok(toDecline.pending && !(await dbOne(`SELECT 1 AS x FROM users WHERE email = 'nope@school.edu'`)), 'declining deletes the request');
  await admin.goto(BASE + '/admin#settings'); await admin.waitForSelector('#sTeachMode');
  await admin.selectOption('#sTeachMode', 'open'); await admin.click('#sSave'); await toastSays(admin, 'Settings saved');
  await appl.context().close();

  // ── Safeguards: backups, pausing updates, helping one student ──
  const backupLib = require('../src/backup');
  const bk = await backupLib.backupNow();
  const { PGlite } = require('@electric-sql/pglite');
  const copy = new PGlite();
  const schemaSql = fs.readFileSync(path.join(__dirname, '..', 'src', 'schema.sql'), 'utf8').split(/;\s*\n/).map((x) => x.replace(/^\s*--.*$/gm, '').trim()).filter(Boolean);
  for (const st of schemaSql) await copy.query(st);
  const rest = await backupLib.restore(path.join(process.env.BACKUP_DIR, bk.file), (sql, p) => copy.query(sql, p));
  const countsHere = await dbOne(`SELECT (SELECT count(*) FROM users)::int AS u, (SELECT count(*) FROM responses)::int AS r, (SELECT count(*) FROM question_folders)::int AS f`);
  const countsCopy = (await copy.query(`SELECT (SELECT count(*) FROM users)::int AS u, (SELECT count(*) FROM responses)::int AS r, (SELECT count(*) FROM question_folders)::int AS f`)).rows[0];
  ok(bk.rows > 50 && rest.failedCount === 0 && countsCopy.u === countsHere.u && countsCopy.r === countsHere.r && countsCopy.f === countsHere.f,
    'a backup restores into an empty database with every row (' + bk.rows + ' rows, ' + Math.round(bk.bytes / 1024) + ' KB)');
  await copy.close();
  const check1 = await (await fetch(BASE + '/deploy-check')).json();
  const outside = await fetch(BASE + '/deploy-check', { headers: { 'X-Forwarded-For': '1.2.3.4' } });
  await admin.goto(BASE + '/admin#settings'); await admin.waitForSelector('#sPause');
  await admin.waitForSelector('#sBackupNow');
  ok((await admin.textContent('#sBackups')).includes('Download'), 'Site settings list the backups with Download buttons');
  await admin.check('#sPause'); await admin.click('#sSave'); await toastSays(admin, 'Settings saved');
  let check2 = {};
  for (let i = 0; i < 50 && !check2.paused; i++) { check2 = await (await fetch(BASE + '/deploy-check')).json(); if (!check2.paused) await sleep(100); }
  ok(check1.ok && check1.paused === false && outside.status === 404 && check2.paused === true, 'the deploy check sees "Pause site updates" and is not reachable from outside');
  await admin.uncheck('#sPause'); await admin.click('#sSave'); await toastSays(admin, 'Settings saved');

  // a student's device "crashes": answers saved on the server are submitted by the teacher
  const helpExam = await mkExam('Help quiz', {});
  const helpSt = await student.evaluate(async (examId) => {
    const post = async (b) => (await fetch('/api/attempt', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' }, body: JSON.stringify(b) })).json();
    const st = await post({ action: 'start', examId, pageToken: '11111111-2222-4333-8444-555555555555', env: { monitorCheck: 'supported', userAgent: navigator.userAgent } });
    await post({ action: 'ping', attemptId: st.attemptId, pageToken: '11111111-2222-4333-8444-555555555555', answers: { [st.questions[0].id]: 'TRUE' } });
    await post({ action: 'clientError', attemptId: st.attemptId, message: 'TypeError: x is undefined', where: 'app.js:10' });
    return { attemptId: st.attemptId, deadlineMs: st.deadlineMs };
  }, helpExam);
  await teacher.goto(BASE + '/teacher#results/' + helpExam); await teacher.waitForSelector('[data-answers]');
  ok((await teacher.textContent('#aRows')).includes('Page problem (1)'), 'a problem on the student\'s exam page shows in Results');
  await teacher.click('[data-answers]'); await teacher.waitForSelector('.dialog [data-help="continue"]');
  await teacher.fill('#helpMin', '10'); await teacher.click('.dialog [data-help="continue"]');
  await toastSays(teacher, 'Extra time added');
  const afterTime = await dbOne('SELECT deadline FROM attempts WHERE id = $1', [helpSt.attemptId]);
  ok(new Date(afterTime.deadline).getTime() - helpSt.deadlineMs >= 9.9 * 60000, 'teacher gives 10 minutes extra time');
  await teacher.waitForSelector('[data-answers]'); await teacher.click('[data-answers]'); await teacher.waitForSelector('.dialog [data-help="draft"]');
  ok((await teacher.textContent('.dialog .helpbox')).includes('1 answer saved on the server'), 'the Answers window shows the answers saved on the server');
  await teacher.click('.dialog [data-help="draft"]'); await teacher.locator('.overlay').last().locator('.ft .btn.primary').click();
  ok(await toastSays(teacher, 'Submitted. Score: 1 / 1'), 'teacher submits the saved answers for the student: 1 / 1');
  const helpRow = await dbOne(`SELECT a.status, (SELECT count(*) FROM violations v WHERE v.attempt_id = a.id AND v.event = 'TEACHER_SUBMITTED')::int AS n FROM attempts a WHERE a.id = $1`, [helpSt.attemptId]);
  ok(helpRow.status === 'SUBMITTED' && helpRow.n === 1, 'it is recorded in the student\'s events');

  // a voided student is allowed to continue with the same questions and saved answers
  const contExam = await mkExam('Continue quiz', {});
  const cont1 = await student.evaluate(async (examId) => {
    const post = async (b) => (await fetch('/api/attempt', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' }, body: JSON.stringify(b) })).json();
    const st = await post({ action: 'start', examId, env: { monitorCheck: 'supported', userAgent: navigator.userAgent } });
    await post({ action: 'ping', attemptId: st.attemptId, answers: { [st.questions[0].id]: 'FALSE' } });
    await post({ action: 'violation', attemptId: st.attemptId, event: 'TAB_SWITCH', detail: 'test', final: true });
    const again = await post({ action: 'start', examId, env: { monitorCheck: 'supported', userAgent: navigator.userAgent } });
    return { attemptId: st.attemptId, blocked: again.code };
  }, contExam);
  await teacher.goto(BASE + '/teacher#results/' + contExam); await teacher.waitForSelector('[data-answers]');
  await teacher.click('[data-answers]'); await teacher.waitForSelector('.dialog [data-help="continue"]');
  ok((await teacher.textContent('.dialog [data-help="continue"]')).includes('Let them continue'), 'a voided attempt offers "Let them continue"');
  await teacher.click('.dialog [data-help="continue"]'); await toastSays(teacher, 'can open the exam link again');
  const cont2 = await student.evaluate(async (examId) => {
    const post = async (b) => (await fetch('/api/attempt', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' }, body: JSON.stringify(b) })).json();
    const st = await post({ action: 'start', examId, env: { monitorCheck: 'supported', userAgent: navigator.userAgent } });
    return { attemptId: st.attemptId, resumed: st.resumed, draft: st.draftAnswers };
  }, contExam);
  ok(cont1.blocked === 'VOIDED' && cont2.attemptId === cont1.attemptId && cont2.resumed && cont2.draft && Object.values(cont2.draft)[0] === 'FALSE',
    'after "Let them continue" the student reopens the same attempt with the saved answers');
  // the student's browser still had its copy of the void and sends it again when the exam page opens: it must be ignored
  await db.query('UPDATE attempts SET warnings = 3, focus_warnings = 2 WHERE id = $1', [cont1.attemptId]);
  await teacher.goto(BASE + '/teacher#exams'); await teacher.goto(BASE + '/teacher#results/' + contExam); await teacher.waitForSelector('[data-answers]');
  await db.query(`UPDATE attempts SET status = 'VOIDED', void_reason = 'A mobile phone was seen on camera.' WHERE id = $1`, [cont1.attemptId]);
  await teacher.click('[data-answers]'); await teacher.waitForSelector('.dialog [data-help="continue"]');
  await teacher.click('.dialog [data-help="continue"]'); await toastSays(teacher, 'can open the exam link again');
  await student.goto(BASE + '/student'); await student.waitForSelector('.item');
  await student.evaluate(([examId, attemptId]) => localStorage.setItem('exam-void:' + examId, JSON.stringify({ attemptId, event: 'PHONE_DETECTED', detail: 'test', final: true, resend: true })), [contExam, cont1.attemptId]);
  await student.goto(BASE + '/exam?id=' + contExam);
  await student.waitForFunction(() => !document.querySelector('#screen-loading') || document.querySelector('#screen-loading').hidden);
  await student.waitForFunction((k) => localStorage.getItem(k) === null, 'exam-void:' + contExam);
  const contRow = await dbOne('SELECT status, warnings, focus_warnings FROM attempts WHERE id = $1', [cont1.attemptId]);
  ok(contRow.status === 'IN_PROGRESS' && !(await student.isVisible('#voidReason')),
    'an old void kept on the student\'s computer does not void the exam again after "Let them continue"');
  ok(contRow.warnings === 0 && contRow.focus_warnings === 0, 'after a void, "Let them continue" also gives the camera and tab warnings again');

  // an answer file from a student whose device had no internet
  const fileExam = await mkExam('File quiz', {});
  const fileSt = await student.evaluate(async (examId) => {
    const post = async (b) => (await fetch('/api/attempt', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' }, body: JSON.stringify(b) })).json();
    const st = await post({ action: 'start', examId, env: { monitorCheck: 'supported', userAgent: navigator.userAgent } });
    return { attemptId: st.attemptId, qid: st.questions[0].id };
  }, fileExam);
  await teacher.goto(BASE + '/teacher#results/' + fileExam); await teacher.waitForSelector('[data-answers]');
  await teacher.click('[data-answers]'); await teacher.waitForSelector('.dialog [data-help="file"]', { state: 'attached' });
  const wrongFile = { kind: 'exam-wizard-answers', attemptId: '00000000-0000-4000-8000-000000000000', answers: { a: 1 }, student: { name: 'Juan' }, finishedAt: new Date().toISOString() };
  await teacher.setInputFiles('.dialog [data-help="file"]', { name: 'answers.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(wrongFile)) });
  await teacher.locator('.overlay').last().locator('.ft .btn.primary').click();
  ok(await toastSays(teacher, 'not for this student'), 'an answer file for another attempt is refused');
  await teacher.keyboard.press('Escape');
  await teacher.goto(BASE + '/teacher#results/' + fileExam); await teacher.waitForSelector('[data-answers]');
  await teacher.click('[data-answers]'); await teacher.waitForSelector('.dialog [data-help="file"]', { state: 'attached' });
  const goodFile = Object.assign({}, wrongFile, { attemptId: fileSt.attemptId, answers: { [fileSt.qid]: 'TRUE' } });
  await teacher.setInputFiles('.dialog [data-help="file"]', { name: 'answers.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(goodFile)) });
  await teacher.locator('.overlay').last().locator('.ft .btn.primary').click();
  ok(await toastSays(teacher, 'Submitted from the file. Score: 1 / 1'), 'teacher uploads the student\'s answer file: graded 1 / 1');
  await db.query('UPDATE attempts SET late = true WHERE id = $1', [fileSt.attemptId]);
  await teacher.goto(BASE + '/teacher#results/' + fileExam); await teacher.waitForSelector('[data-answers]');
  await teacher.click('[data-answers]'); await teacher.waitForSelector('.dialog [data-help="ontime"]');
  await teacher.click('.dialog [data-help="ontime"]'); await toastSays(teacher, 'Counted as on time');
  ok((await dbOne('SELECT late FROM attempts WHERE id = $1', [fileSt.attemptId])).late === false, '"Count as on time" removes the Late mark');

  // ── Exams list grouped by course ──
  const groupCls = await teacher.evaluate(async () => {
    const post = async (u, b) => (await fetch(u, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' }, body: JSON.stringify(b) })).json();
    const c = (await post('/api/teacher/classes', { name: 'EEE 146', section: 'W89' })).class;
    const qid = (await (await fetch('/api/teacher/questions')).json()).questions.find((q) => q.type === 'TF').id;
    await post('/api/teacher/exams', { classId: c.id, title: 'Magnetic circuits quiz', questionIds: [qid] });
    return c.id;
  });
  await teacher.goto(BASE + '/teacher#classes'); await teacher.goto(BASE + '/teacher#exams'); await teacher.waitForSelector('#activeExams .grouprow');
  await teacher.waitForFunction(() => Array.from(document.querySelectorAll('#activeExams .grouprow b')).some((b) => b.textContent === 'EEE 146'), null, { timeout: 15000 }).catch(() => {});
  const groupNames = await teacher.$$eval('#activeExams .grouprow b', (b) => b.map((x) => x.textContent));
  ok(groupNames.includes('EEE 146') && groupNames.length >= 2, 'the Exams list is grouped by course (' + groupNames.join(', ') + ')');
  await teacher.click('#activeExams .grouprow:has-text("EEE 146") .groupbtn');
  ok(!(await teacher.isVisible('#activeExams tr[data-group="EEE146"]')), 'clicking a course folds its exams away');
  await teacher.goto(BASE + '/teacher#classes'); await teacher.goto(BASE + '/teacher#exams'); await teacher.waitForSelector('#activeExams .grouprow');
  ok(!(await teacher.isVisible('#activeExams tr[data-group="EEE146"]')), 'the folded course stays folded next time');
  await teacher.click('#activeExams .grouprow:has-text("EEE 146") .groupbtn');
  await teacher.uncheck('#groupCourses'); await teacher.waitForFunction(() => !document.querySelector('#activeExams .grouprow'));
  ok(true, '"Group by course" can be turned off for one plain list');
  await teacher.check('#groupCourses'); await teacher.waitForSelector('#activeExams .grouprow');
  await shot(teacher, '25-exams-grouped');
  await teacher.evaluate(async (id) => {
    const xs = (await (await fetch('/api/teacher/exams')).json()).exams.filter((x) => x.class_id === id);
    for (const x of xs) await fetch('/api/teacher/exams/' + x.id, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' }, body: JSON.stringify({ delete: true, confirmDeleteResults: true }) });
    await fetch('/api/teacher/classes/' + id, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' }, body: JSON.stringify({ delete: true }) });
  }, groupCls);
  await teacher.goto(BASE + '/teacher#classes'); await teacher.waitForSelector('.classcard');

  // ── Archive: exams (teacher's list only) and classes (hidden from students) ──
  await teacher.goto(BASE + '/teacher#exams'); await teacher.waitForSelector('#activeExams [data-archive]');
  const activeBefore = await teacher.$$eval('#activeExams tbody tr[data-group]', (r) => r.length);
  const archivedBefore = await teacher.$$eval('#archivedExams tbody tr[data-group]', (r) => r.length);
  await teacher.click('#activeExams [data-archive]');
  if (await teacher.isVisible('.dialog .btn.primary').catch(() => false)) await teacher.click('.dialog .btn.primary');
  ok(await toastSays(teacher, 'Moved to Archived'), 'an exam can be archived');
  await teacher.waitForSelector('#archivedPanel:not([hidden])');
  ok((await teacher.$$eval('#activeExams tbody tr[data-group]', (r) => r.length)) === activeBefore - 1 && (await teacher.$$eval('#archivedExams tbody tr[data-group]', (r) => r.length)) === archivedBefore + 1, 'archived exam moves to the Archived list');
  await teacher.click('#archivedPanel > summary'); await teacher.click('#archivedExams [data-restore]');
  ok(await toastSays(teacher, 'Moved back to Exams'), 'an archived exam can be restored');
  await teacher.waitForFunction((n) => document.querySelectorAll('#activeExams tbody tr[data-group]').length === n, activeBefore);
  await teacher.goto(BASE + '/teacher#classes'); await teacher.waitForSelector('[data-carchive][data-to="1"]');
  await teacher.click('[data-carchive][data-to="1"]'); await teacher.click('.dialog .btn.primary');
  ok(await toastSays(teacher, 'Class archived'), 'a class can be archived');
  const hidden = await student.evaluate(async () => (await (await fetch('/api/student/dashboard')).json()).exams.length);
  await teacher.click('.archivepanel > summary'); await teacher.click('[data-carchive][data-to="0"]');
  ok(await toastSays(teacher, 'Class restored'), 'an archived class can be restored');
  const shown = await student.evaluate(async () => (await (await fetch('/api/student/dashboard')).json()).exams.length);
  ok(hidden === 0 && shown > 0, 'students don\'t see an archived class\'s exams, and see them again after restoring (' + hidden + ' → ' + shown + ')');

  // ── Teacher's manual ──
  await teacher.goto(BASE + '/teacher#classes'); await teacher.waitForSelector('#manualLink');
  const man = await teacher.context().newPage(); man.on('pageerror', (e) => errors.push(e.message));
  await man.goto(BASE + '/manual', { waitUntil: 'networkidle' });
  const manInfo = await man.evaluate(() => ({ title: document.title, imgs: document.images.length, broken: [...document.images].filter((i) => !i.naturalWidth).length,
    badLinks: [...document.querySelectorAll('a[href^="#"]')].filter((a) => !document.getElementById(a.getAttribute('href').slice(1))).length }));
  ok(/manual/i.test(manInfo.title) && !manInfo.title.includes('{site}') && manInfo.imgs > 20 && manInfo.broken === 0 && manInfo.badLinks === 0, "teacher's manual opens from the menu with all its pictures (" + manInfo.imgs + ')');
  await man.close();

  // ── Links for Google Classroom: class join link and exam link ──
  await teacher.goto(BASE + '/teacher#classes'); await teacher.waitForSelector('.classcard');
  const joinLink = await teacher.getAttribute('.classcard [data-copy*="/join/"]', 'data-copy');
  ok(/\/join\/[A-Z0-9]{6}$/.test(joinLink), 'class card has a "Copy join link" button (' + joinLink.replace(BASE, '') + ')');
  await teacher.goto(BASE + '/teacher#exams'); await teacher.waitForSelector('[data-copylink]');
  ok(await teacher.isVisible('[data-copylink]'), 'exam list has a "Copy link" button');
  const newbie = await newUser();
  await newbie.goto(joinLink);
  await newbie.waitForURL(/\?next=/);
  ok(await newbie.isVisible('.note:has-text("Joining a class?")'), 'join link asks a signed-out student to sign in or create an account');
  await newbie.click('#tabUp');
  await newbie.fill('#upName', 'Nina Reyes'); await newbie.fill('#upEmail', 'nina@student.edu'); await newbie.fill('#upPass', 'student-pass-7');
  await newbie.click('#signUp button[type=submit]');
  await newbie.waitForURL(/\/student/);
  ok(await toastSays(newbie, 'You joined'), 'after signing up, the student is in the class (from the join link)');
  const ninaIn = await dbOne(`SELECT count(*)::int AS n FROM enrollments e JOIN users u ON u.id = e.student_id WHERE u.email = 'nina@student.edu'`);
  ok(ninaIn.n === 1, 'enrollment saved');

  // ── Security checks ──
  const r1 = await student.evaluate(async () => (await fetch('/api/teacher/questions')).status);
  ok(r1 === 403, 'students cannot reach teacher pages (403)');
  const r2 = await t2.evaluate(async () => (await fetch('/api/admin/overview')).status);
  ok(r2 === 403, 'teachers cannot reach admin pages (403)');
  const r3 = await student.evaluate(async () => (await fetch('/api/student/join', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"code":"X"}' })).status);
  ok(r3 === 403, 'requests without the site header are blocked (CSRF)');
  const r4 = await t2.evaluate(async (id) => (await fetch('/api/teacher/exams/' + id + '/results')).status, (await dbOne(`SELECT id FROM exams WHERE title = 'EEE 150 Quiz 1'`)).id);
  ok(r4 === 404, "a teacher cannot see another teacher's results");
  const dash = await student.evaluate(async () => (await fetch('/api/student/dashboard')).text());
  ok(!dash.includes('"answer"') && !dash.includes('resistance |'), 'no answer keys sent to students');

  // ── Phone layout ──
  const phone = await newUser({ viewport: { width: 390, height: 800 }, isMobile: true, hasTouch: true });
  await phone.goto(BASE + '/');
  await phone.waitForSelector('#signIn');
  ok(await phone.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), 'home page fits a phone screen');
  await shot(phone, '01b-home-phone');
  await phone.fill('#inEmail', 'juan@student.edu'); await phone.fill('#inPass', 'student-pass-1'); await phone.click('#signIn button[type=submit]');
  await phone.waitForSelector('.item');
  ok(await phone.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), 'student dashboard fits a phone screen');
  await shot(phone, '12-phone-dashboard');

  // ── Deleting a folder never deletes questions ──
  await teacher.goto(BASE + '/teacher#questions');
  await teacher.waitForSelector('.folder:has-text("Circuits")');
  const qBefore = (await dbOne(`SELECT count(*)::int AS n FROM questions WHERE teacher_id = (SELECT id FROM users WHERE email = 'maria@school.edu')`)).n;
  await teacher.click('.folder:has-text("Circuits")'); await teacher.click('#delFolder'); await teacher.click('.dialog .btn.danger');
  ok(await toastSays(teacher, 'Folder deleted'), 'folder deleted');
  const after = await dbOne(`SELECT (SELECT count(*) FROM questions WHERE teacher_id = (SELECT id FROM users WHERE email = 'maria@school.edu'))::int AS q,
    (SELECT parent_id FROM question_folders WHERE name = 'Units') AS parent`);
  ok(after.q === qBefore && after.parent === null && (await folderOf('Q004')) === 'Units' && (await folderOf('H-1')) === null, 'questions kept; subfolder moved up');

  // ── Admins: promote a teacher, create a new admin, owner protection ──
  await admin.goto(BASE + '/admin#admins');
  await admin.waitForSelector('#addAdmin');
  ok((await admin.textContent('#view')).includes('Site owner'), 'owner is marked on the Admins page');
  await admin.click('#addAdmin');
  await admin.fill('#adEmail', 'maria@school.edu');
  await admin.click('.dialog .btn.primary');
  ok(await toastSays(admin, 'Maria Santos is now an admin'), 'existing teacher promoted to admin');
  ok((await dbOne(`SELECT role FROM users WHERE email = 'maria@school.edu'`)).role === 'admin', 'role saved');
  ok((await dbOne(`SELECT count(*)::int AS n FROM exams WHERE title = 'EEE 150 Quiz 1'`)).n === 1, "promoted teacher keeps their exams");
  await admin.click('#addAdmin');
  await admin.fill('#adEmail', 'helper@test.local'); await admin.fill('#adName', 'Helper Admin');
  await admin.click('.dialog .btn.primary');
  await admin.waitForSelector('.dialog .code-box');
  const temp = (await admin.textContent('.dialog .code-box')).trim();
  ok(/^[A-Z0-9]{4}-[A-Z0-9]{4}$/.test(temp), 'new admin created with a temporary password');
  await shot(admin, '12c-admins');
  await admin.click('.dialog .btn.primary');
  const helper = await newUser();
  await helper.goto(BASE + '/');
  await helper.fill('#inEmail', 'helper@test.local'); await helper.fill('#inPass', temp); await helper.click('#signIn button[type=submit]');
  await helper.waitForURL(/\/admin/);
  ok(true, 'new admin signs in to the admin console');
  const ownerId = (await dbOne(`SELECT id FROM users WHERE email = 'admin@test.local'`)).id;
  const post = (path, body) => helper.evaluate(async ([pth, b]) => (await (await fetch(pth, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' }, body: JSON.stringify(b) })).json()).code, [path, body]);
  ok(await post('/api/admin/admins/' + ownerId + '/remove', {}) === 'OWNER', "another admin cannot remove the owner's rights");
  ok(await post('/api/admin/users/' + ownerId, { disabled: true }) === 'OWNER', 'another admin cannot disable the owner');
  ok(await post('/api/admin/users/' + ownerId + '/reset-password', {}) === 'OWNER_ONLY', "another admin cannot reset the owner's password");
  const helperId = (await dbOne(`SELECT id FROM users WHERE email = 'helper@test.local'`)).id;
  ok(await post('/api/admin/admins/' + helperId + '/remove', {}) === 'BAD_INPUT', 'an admin cannot remove their own rights');
  await admin.goto(BASE + '/admin#admins');
  await admin.waitForSelector('tr:has-text("maria@school.edu") [data-demote]');
  await admin.click('tr:has-text("maria@school.edu") [data-demote]');
  await admin.click('.dialog .btn.danger');
  ok(await toastSays(admin, 'no longer an admin'), 'owner removes admin rights');
  ok((await dbOne(`SELECT role FROM users WHERE email = 'maria@school.edu'`)).role === 'teacher', 'back to teacher');

  // ── Admin deletes users ──
  // ── Teaching teams, shared exams, paper exams (printed papers + key-in), points per blank ──
  {
    const post = (p, u, b) => p.evaluate(async ([u, b]) => (await fetch(u, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' }, body: JSON.stringify(b) })).json(), [u, b]);
    const get = (p, u) => p.evaluate(async (u) => (await fetch(u)).json(), u);
    // a second teacher (another section) and her student
    const ana = await newUser();
    await ana.goto(BASE + '/#signup'); await ana.check('input[value=teacher]');
    await ana.fill('#upName', 'Ana Reyes'); await ana.fill('#upEmail', 'ana@school.edu'); await ana.fill('#upPass', 'teacher-pass-3');
    await ana.click('#signUp button[type=submit]'); await ana.waitForURL(/\/teacher/);
    await db.query(`UPDATE users SET teacher_until = now() + interval '30 days' WHERE email = 'ana@school.edu'`);
    const anaCls = (await post(ana, '/api/teacher/classes', { name: 'EEE 130', section: 'B' })).class;
    const mariaCls = (await post(teacher, '/api/teacher/classes', { name: 'EEE 130', section: 'A' })).class;
    const rosa = await newUser();
    await rosa.goto(BASE + '/#signup');
    await rosa.fill('#upName', 'Rosa Lim'); await rosa.fill('#upEmail', 'rosa@student.edu'); await rosa.fill('#upPass', 'student-pass-4'); await rosa.fill('#upStudentNo', '2024-0777');
    await rosa.click('#signUp button[type=submit]'); await rosa.waitForURL(/\/student/);
    ok(!(await post(rosa, '/api/student/join', { code: anaCls.join_code })).error && !(await post(student, '/api/student/join', { code: mariaCls.join_code })).error, 'students join the two sections');

    // a team: Maria adds Ana
    const team = (await post(teacher, '/api/teacher/teams', { name: 'EEE 130 — 1st sem' })).team;
    ok((await post(teacher, '/api/teacher/teams/' + team.id, { addEmail: 'nobody@school.edu' })).error.includes('No teacher account'), 'adding an unknown email to a team is refused');
    ok((await post(teacher, '/api/teacher/teams/' + team.id, { addEmail: 'ANA@school.edu' })).added === 'Ana Reyes', 'Maria adds Ana to the team');
    ok(outbox.some((m) => m.to === 'ana@school.edu' && /teaching team/.test(m.subject)), 'Ana is emailed that she was added');

    // questions: 6 versions of a 3-blank problem with points 2 ; 2 ; 6, and 3 true/false
    const rows = [['QuestionID', 'Type', 'Question', 'Answer', 'Points', 'Topic', 'Folder']];
    for (let v = 1; v <= 6; v++) {
      const R = 10 * v, tau = 200 / R; // L = 0.2 H, V = 100 V
      rows.push(['RL-' + v, 'FIB', 'A series RL circuit with $R = ' + R + '\\ \\Omega$ and $L = 0.2$ H has 100 V applied at t = 0. Find (a) the time constant $\\tau$ = ____ ms; (b) the final current I = ____ A; (c) the energy stored W = ____ J.',
        tau.toFixed(3) + ' ± 1% ; ' + (100 / R).toFixed(3) + ' ± 1% ; ' + (0.1 * (100 / R) ** 2).toFixed(4) + ' ± 1%', '2 ; 2 ; 6', 'Problem 1', 'Paper test']);
    }
    ['An inductor opposes a change in current.', 'A capacitor blocks DC in steady state.', 'The time constant of an RC circuit is R/C.'].forEach((t, i) => rows.push(['OBJ-' + (i + 1), 'TF', t, i < 2 ? 'TRUE' : 'FALSE', '1', 'Objective', 'Paper test']));
    const imp = await post(teacher, '/api/teacher/questions/import', { csv: toCsv(rows) });
    ok(imp.created === 9 && !imp.errors.length, 'CSV import with "2 ; 2 ; 6" in Points: ' + JSON.stringify(imp.errors));
    const rl1 = await dbOne(`SELECT id, points, blank_points FROM questions WHERE code = 'RL-1'`);
    ok(rl1.points === 10 && JSON.stringify(rl1.blank_points) === '[2,2,6]', 'points per blank are saved and the question is worth their total (10)');
    const csvOut = await teacher.evaluate(async () => (await fetch('/api/teacher/questions/export.csv')).text());
    ok(csvOut.includes('2 ; 2 ; 6'), 'the exported CSV keeps the points per blank');
    const qids = (await db.many(`SELECT id FROM questions WHERE code LIKE 'RL-%' OR code LIKE 'OBJ-%' ORDER BY code`)).map((r) => r.id);
    const px = (await post(teacher, '/api/teacher/exams', { classId: mariaCls.id, title: 'EEE 130 Exam 2', questionIds: qids, instructions: '- Use black or blue ink.\n- Box your final answers.',
      topicCounts: [{ topic: 'Objective', count: 3 }, { topic: 'Problem 1', count: 1 }], shuffleQuestions: true, shuffleChoices: true, showScore: true,
      startAt: new Date(Date.now() - 3600e3).toISOString(), endAt: new Date(Date.now() + 86400e3).toISOString(),
      options: { paperMode: true, paperWorkSpace: 'quarter', parts: [{ title: 'Part I – Objective', types: ['TF'] }, { title: 'Part II – Problem solving', types: ['FIB'] }] } })).exam;
    ok(px && px.options.paperMode, 'a paper exam is created');
    await teacher.goto(BASE + '/teacher#exam/' + px.id); await teacher.waitForSelector('#paperMore:not([hidden])');
    const hiddenOnline = await teacher.evaluate(() => ({ sec: document.querySelector('[data-online] #secLevels').closest('fieldset').hidden, limit: document.getElementById('eLimit').closest('.field').hidden,
      pass: document.getElementById('ePass').closest('.field').hidden, hint: !document.querySelector('[data-paper]').hidden }));
    const keyDefaults = await teacher.evaluate(() => document.getElementById('oKeyLeave').checked && !document.getElementById('oKeyStation').checked && document.getElementById('oKeyMin').value === '0');
    await teacher.check('#oKeyStation'); await teacher.fill('#oKeyMin', '15');
    await teacher.click('#saveBtn'); await toastSays(teacher, 'Saved');
    const keyOpts = (await dbOne('SELECT options FROM exams WHERE id = $1', [px.id])).options;
    ok(keyDefaults && keyOpts.paperStationOnly === true && keyOpts.paperKeyinMinutes === 15 && keyOpts.paperFlagLeave === true && keyOpts.paperMode === true,
      'key-in settings in the editor (leaving the page noted by default; station only and a time limit saved when chosen)');
    await db.query(`UPDATE exams SET options = options || '{"paperStationOnly": false, "paperKeyinMinutes": 0}'::jsonb WHERE id = $1`, [px.id]);
    await teacher.goto(BASE + '/teacher#exam/' + px.id); await teacher.waitForSelector('#paperMore:not([hidden])');
    await teacher.click('input[name=eNet][value=ONLINE]');
    const shownOnline = await teacher.evaluate(() => !document.getElementById('eLimit').closest('.field').hidden && !document.querySelector('[data-online] #secLevels').closest('fieldset').hidden);
    ok(hiddenOnline.sec && hiddenOnline.limit && hiddenOnline.pass && hiddenOnline.hint && shownOnline, 'for printed papers the editor hides the time limit, password and security settings (they come back for an online exam)');
    ok((await post(teacher, '/api/teacher/exams/' + px.id, { publish: true })).exam.published, 'and published');

    // Maria shares it; Ana sees it waiting and accepts it into her class
    const shared = await post(teacher, '/api/teacher/exams/' + px.id + '/share', { to: [(await dbOne(`SELECT id FROM users WHERE email = 'ana@school.edu'`)).id], message: 'Exam 2 for all sections' });
    ok(shared.sent === 1 && outbox.some((m) => m.to === 'ana@school.edu' && /shared the exam/.test(m.subject)), 'Maria shares the exam with Ana (Ana is emailed)');
    await ana.goto(BASE + '/teacher#team'); await ana.waitForSelector('[data-accept]');
    ok((await ana.textContent('.sidenav a[data-view=team] .navbadge')) === '1', 'Ana\'s menu shows 1 shared exam waiting');
    await shot(ana, '60-team-inbox');
    await ana.click('[data-accept]'); await ana.waitForSelector('.dialog [data-cls]');
    await ana.click('.dialog .btn.primary'); await ana.waitForURL(/#exam\//);
    await ana.waitForSelector('#pubBtn');
    ok((await ana.textContent('.note.info')).includes('Shared by Maria Santos'), 'the accepted exam opens as "Shared by Maria", as a draft');
    const anaX = ana.url().split('#exam/')[1];
    const copyRow = await dbOne('SELECT * FROM exams WHERE id = $1', [anaX]);
    ok(copyRow.shared_from === px.id && copyRow.class_id === anaCls.id && !copyRow.published && copyRow.title === 'EEE 130 Exam 2', 'a linked copy in Ana\'s class (unpublished)');
    await shot(ana, '61-shared-exam');
    await ana.click('#pubBtn'); await ana.waitForSelector('#unpubBtn');
    ok((await dbOne('SELECT published FROM exams WHERE id = $1', [anaX])).published, 'Ana publishes it in her class');
    const forged = await post(ana, '/api/teacher/exams/' + anaX, { classId: anaCls.id, title: 'Changed', questionIds: [], startAt: null, endAt: null, options: {} });
    ok(forged.exam && forged.exam.title === 'EEE 130 Exam 2' && forged.exam.question_ids.length === qids.length, 'Ana can\'t change the questions or title of the shared exam (only class, times, password)');
    const sentList = (await get(teacher, '/api/teacher/team')).sent;
    ok(sentList.length === 1 && sentList[0].status === 'accepted' && sentList[0].class_section === 'B', 'Maria sees that Ana accepted it, in section B');

    // papers: dealt across both sections, so no student shares a problem version
    const mk1 = await post(teacher, '/api/teacher/exams/' + px.id + '/papers', { make: true });
    const mk2 = await post(ana, '/api/teacher/exams/' + anaX + '/papers', { make: true });
    ok(mk1.made >= 1 && mk2.made === 1, 'papers made in both sections (' + mk1.made + ' + ' + mk2.made + ')');
    const papers = await db.many(`SELECT p.*, u.email FROM papers p JOIN users u ON u.id = p.student_id WHERE p.group_id = $1`, [px.id]);
    const probs = papers.map((p) => p.question_ids.find((id) => qids.slice(3).includes(id)));
    ok(papers.length >= 2 && new Set(probs).size === probs.length && papers.every((p) => /^[A-Z0-9]{4}-[A-Z0-9]{4}$/.test(p.code)), 'every student in both sections got a different version of the problem, and a code like ' + papers[0].code);
    ok((await post(ana, '/api/teacher/exams/' + anaX + '/papers', { make: true })).made === 0, 'making papers again only adds the missing ones');
    const pInfo = await get(ana, '/api/teacher/exams/' + anaX + '/papers');
    ok(pInfo.group.capacity === 6 && pInfo.group.shared, 'the papers panel says how many papers can be made without repeats (6)');

    // Ana downloads the papers (one student: one PDF named with the name and code)
    await ana.goto(BASE + '/teacher#results/' + anaX); await ana.waitForSelector('#zipPapers:not([disabled])');
    await shot(ana, '62-papers-panel');
    const [dl] = await Promise.all([ana.waitForEvent('download', { timeout: 60000 }), ana.click('#zipPapers')]);
    const rosaPaper = papers.find((p) => p.email === 'rosa@student.edu');
    const pdfPath = path.join(SHOTS, 'paper.pdf'); await dl.saveAs(pdfPath);
    const pdf = fs.readFileSync(pdfPath);
    ok(dl.suggestedFilename() === 'Rosa Lim - ' + rosaPaper.code + '.pdf' && pdf.slice(0, 5).toString() === '%PDF-' && pdf.length > 50000, 'one PDF per student, named "Rosa Lim - ' + rosaPaper.code + '.pdf" (' + Math.round(pdf.length / 1024) + ' KB)');
    const pages = (pdf.toString('latin1').match(/\/Type \/Page\b/g) || []).length;
    ok(pages >= 2 && /\/MediaBox \[0 0 612 936\]/.test(pdf.toString('latin1')), 'the PDF has the cover page and the questions, on long bond paper 8.5 × 13 in (' + pages + ' pages)');
    // a look at the pages (as printed)
    const look = await ana.evaluate(async (id) => {
      const c = await (await fetch('/api/teacher/exams/' + id + '/papers/content')).json();
      const host = document.createElement('div'); host.id = 'paperLook'; host.style.cssText = 'position:absolute;left:0;top:0;z-index:9999;background:#777;padding:10px;display:grid;gap:10px';
      document.body.appendChild(host);
      const pgs = EWPaper.layout(c, c.papers[0], host); pgs.forEach((p) => host.appendChild(p));
      return { pages: pgs.length, cover: pgs[0].textContent, page2: pgs.slice(1).map((p) => p.textContent).join(' '), each: pgs.slice(1).every((p) => p.textContent.includes(c.papers[0].code)), katex: host.querySelectorAll('.katex').length, lines: host.querySelectorAll('.pp-bl .pp-box').length,
        two: (() => { const h2 = document.createElement('div'); document.body.appendChild(h2); const t = EWPaper.layout(Object.assign({}, c, { exam: Object.assign({}, c.exam, { twoSided: true }) }), c.papers[0], h2); h2.remove(); return { n: t.length, back: t[1].textContent }; })() };
    }, anaX);
    await (await ana.$('#paperLook')).screenshot({ path: path.join(SHOTS, '63-paper-pages.png') });
    ok(look.cover.includes('ROSA LIM') && look.cover.includes('2024-0777') && look.cover.includes(rosaPaper.code) && look.cover.includes('Use black or blue ink'), 'cover page: name in capitals, ID number, code, instructions');
    ok(look.each && look.page2.includes('ROSA LIM') && look.katex > 0 && look.lines === 3 && /\(6 pts\)/.test(look.page2), 'question pages: name and code on each page, math drawn, an answer line per blank with its points');
    ok(!/inductor|RL circuit/.test(look.cover) && look.cover.includes('Do not turn this page'), 'the cover page shows no question, only "Do not turn this page until your teacher says to start"');
    ok(look.two.n === look.pages + 1 && /left blank/.test(look.two.back) && !/inductor|RL circuit/.test(look.two.back), 'printing on both sides: the back of the cover is left blank, the questions start on the next sheet');
    // a big picture that has not loaded yet when the pages are measured must not push the answer lines over the footer
    const fits = await ana.evaluate(async (id) => {
      const c = await (await fetch('/api/teacher/exams/' + id + '/papers/content')).json();
      const cv = document.createElement('canvas'); cv.width = 900; cv.height = 700; cv.getContext('2d').fillRect(0, 0, 900, 700);
      const src = cv.toDataURL('image/png');
      Object.values(c.questions).forEach((q) => { q.image = { src, w: 900, h: 700 }; });
      c.exam.workSpace = 'quarter';
      const host = document.createElement('div'); host.style.cssText = 'position:absolute;left:-20000px;top:0'; document.body.appendChild(host);
      const pgs = EWPaper.layout(c, c.papers[0], host); pgs.forEach((p) => host.appendChild(p));
      await Promise.all(Array.from(host.querySelectorAll('img')).map((im) => im.decode().catch(() => {})));
      const over = pgs.slice(1).map((p) => { const bd = p.querySelector('.pp-bd'), f = p.querySelector('.pp-pf'); return bd && bd.lastElementChild ? bd.lastElementChild.getBoundingClientRect().bottom - f.getBoundingClientRect().top : -1; });
      host.remove();
      // the same problem six times: one that doesn't fit is split, its answer lines / solution continue on the next page
      const pr = c.papers[0].items.find((it) => (String(c.questions[it.id].text).match(/_{3,}/g) || []).length > 1);
      const c2 = Object.assign({}, c, { papers: [Object.assign({}, c.papers[0], { items: Array(6).fill(pr) })] });
      const h2 = document.createElement('div'); h2.style.cssText = 'position:absolute;left:-20000px;top:0'; document.body.appendChild(h2);
      const p2 = EWPaper.layout(c2, c2.papers[0], h2); p2.forEach((p) => h2.appendChild(p));
      const over2 = p2.slice(1).map((p) => { const bd = p.querySelector('.pp-bd'), f = p.querySelector('.pp-pf'); return bd.lastElementChild.getBoundingClientRect().bottom - f.getBoundingClientRect().top; });
      const cont = p2.filter((p) => /\(continued\)/.test(p.textContent)).length;
      h2.remove();
      return { pages: pgs.length, worst: Math.max(...over, ...over2), cont, pages2: p2.length };
    }, anaX);
    const cmp = await ana.evaluate(async (id) => {
      const c = await (await fetch('/api/teacher/exams/' + id + '/papers/content')).json();
      const h = document.createElement('div'); h.style.cssText = 'position:absolute;left:-20000px;top:0'; document.body.appendChild(h);
      const std = EWPaper.layout(c, c.papers[0], h).length;
      const pgs = EWPaper.layout(Object.assign({}, c, { exam: Object.assign({}, c.exam, { format: 'compact' }) }), c.papers[0], h); pgs.forEach((p) => h.appendChild(p));
      const r = { std, n: pgs.length, head: !!pgs[0].querySelector('.pp-chead'), first: pgs[0].textContent, code: pgs.every((p) => p.textContent.includes(c.papers[0].code)),
        over: Math.max(...pgs.map((p) => p.querySelector('.pp-bd').lastElementChild.getBoundingClientRect().bottom - p.querySelector('.pp-pf').getBoundingClientRect().top)) };
      h.remove(); return r;
    }, anaX);
    ok(cmp.head && cmp.n < cmp.std && !/Do not turn/.test(cmp.first) && /Score:/.test(cmp.first) && cmp.code && cmp.over <= 0, 'compact paper format: no cover page, short header with score box on page 1, fewer pages (' + cmp.n + ' instead of ' + cmp.std + ')');
    ok(fits.cont > 0, 'a problem that does not fit at the bottom of a page continues on the next page (' + fits.cont + ' continued, ' + fits.pages2 + ' pages)');
    ok(fits.worst <= 0, 'paper pages with large pictures: nothing runs over the page footer (' + fits.pages + ' pages, closest ' + Math.round(fits.worst) + ' px)');
    await ana.evaluate(() => document.getElementById('paperLook').remove());

    // key-in station: code → name → (no camera here) → answers → submit
    const link = (await post(ana, '/api/teacher/exams/' + anaX + '/keyin-links', { hours: 4, label: 'Room 301' })).link;
    const kiosk = await newUser();
    await kiosk.goto(BASE + link); await kiosk.waitForSelector('#code');
    ok((await kiosk.textContent('#screen')).includes('EEE 130 Exam 2'), 'the station shows the exam, no sign-in needed');
    await kiosk.fill('#code', 'AAAA-AAAA'); await kiosk.click('#codeForm button');
    await kiosk.waitForSelector('#kerr:not([hidden])');
    ok((await kiosk.textContent('#kerr')).includes('not found'), 'a wrong code is refused');
    const juanPaper = papers.find((p) => p.email === 'juan@student.edu');
    if (juanPaper) {
      await kiosk.fill('#code', juanPaper.code); await kiosk.click('#codeForm button'); await kiosk.waitForSelector('#kerr:not([hidden])');
      ok((await kiosk.textContent('#kerr')).includes('another class'), 'a code from another section is refused at this station');
    }
    await kiosk.fill('#code', rosaPaper.code.toLowerCase().replace('-', ' ')); await kiosk.click('#codeForm button');
    await kiosk.waitForSelector('.who');
    ok((await kiosk.textContent('.who')) === 'Rosa Lim', 'the code shows the student\'s name to confirm (typed in small letters with a space)');
    await shot(kiosk, '64-keyin-confirm');
    const keys = await db.many('SELECT id, type, answer FROM questions WHERE id = ANY($1::uuid[])', [rosaPaper.question_ids]);
    const byId = new Map(keys.map((k) => [k.id, k]));
    // "Scan my paper": a stand-in for the AI reader answers like a student who got (b) of the problem wrong and left one T/F blank
    const reader = require('../src/paper-reader');
    let readCalls = 0, skipTf = null;
    reader.setMock(async (kind, { items, images, refs }) => {
      if (kind === 'code') return { code: rosaPaper.code, name: 'ROSA LIM' };
      readCalls++;
      ok(images.length === 2 && images.every((u) => u.startsWith('data:image/jpeg;base64,')) && refs.length === items.length, 'the reader gets both pages (a photo and a PDF page, as JPEG) and every question');
      const answers = {};
      items.forEach((q, i) => {
        const k = byId.get(q.id);
        if (k.type === 'TF') { if (!skipTf) { skipTf = q.id; answers['q' + (i + 1)] = null; } else answers['q' + (i + 1)] = k.answer === 'TRUE' ? 'T' : 'F'; }
        else { const parts = k.answer.split(';').map((x) => x.trim().split('±')[0].trim()); answers['q' + (i + 1)] = [parts[0], '999', parts[2]]; }
      });
      return { answers };
    });
    await kiosk.click('#yes'); await kiosk.waitForSelector('.kq');
    ok(await kiosk.isVisible('#scanbox'), 'the answer screen offers "Scan your paper"');
    const photo = await kiosk.screenshot();
    const pdfPage = await newUser(); await pdfPage.setContent('<h1>Page 2</h1><p>RS7T-…</p>'); const scanPdf = await pdfPage.pdf({ width: '8.5in', height: '13in' }); await pdfPage.close();
    await kiosk.setInputFiles('#scanFiles', [{ name: 'page1.png', mimeType: 'image/png', buffer: photo }, { name: 'scan.pdf', mimeType: 'application/pdf', buffer: scanPdf }]);
    await kiosk.waitForSelector('#scanRead');
    ok((await kiosk.$$('.thumb img')).length === 2, 'a photo and a one-page PDF scan give 2 pages');
    await kiosk.click('#scanRead'); await kiosk.waitForSelector('.kq.ai');
    ok(readCalls === 1 && (await kiosk.textContent('#scanMsg')).includes('of 4 answers were read'), 'the answers are read from the photos: ' + (await kiosk.textContent('#scanMsg')).slice(0, 60));
    ok((await kiosk.$$('.kq.ai')).length === 3 && await kiosk.isVisible('.kq.ai .aitag'), 'answers read from the photo are marked "check it"');
    const blankTf = await kiosk.$('.kq[data-id="' + skipTf + '"]');
    await (await blankTf.$('input[value=' + byId.get(skipTf).answer + ']')).check(); // the one the reader could not read is typed by hand
    await shot(kiosk, '65-keyin-answers');
    ok((await kiosk.textContent('.kq .bl-pts')).includes('2 pts'), 'the answer lines show the points per blank');
    await kiosk.click('#review'); await kiosk.waitForSelector('.review');
    await kiosk.click('#send'); await kiosk.waitForSelector('.receipt');
    const att = await dbOne(`SELECT * FROM attempts WHERE paper_id = $1`, [rosaPaper.id]);
    ok(att.status === 'SUBMITTED' && att.score === 11 && att.max_score === 13 && att.receipt === (await kiosk.textContent('.receipt')).trim(), 'answers keyed in and graded: 3/3 objective + 8/10 on the problem (blank b wrong) = 11/13; receipt shown');
    ok((await dbOne(`SELECT count(*)::int AS n FROM violations WHERE attempt_id = $1 AND event = 'NO_PHOTO'`, [att.id])).n === 1, 'no camera on this laptop: keyed in anyway, flagged "No photo" for the teacher');
    ok((await dbOne(`SELECT count(*)::int AS n FROM attempt_snapshots WHERE attempt_id = $1 AND kind = 'page'`, [att.id])).n === 2
      && (await dbOne(`SELECT detail FROM violations WHERE attempt_id = $1 AND event = 'PAGE_READ'`, [att.id])).detail.includes('read 3 of 4 answers'), 'the page photos are kept for the teacher, with a note of what the AI read');
    await kiosk.click('#next'); await kiosk.waitForSelector('#code');
    await kiosk.fill('#code', rosaPaper.code); await kiosk.click('#codeForm button'); await kiosk.waitForSelector('#back');
    ok((await kiosk.textContent('#screen')).includes('Already keyed in'), 'the same code can\'t key in twice');
    // the teacher's stack of scans: Results → Papers → Key in from photos or scans (signed in, no station link)
    ok((await post(kiosk, '/api/keyin', { action: 'findcode', t: link.split('t=')[1], image: 'data:image/jpeg;base64,AAAA' })).code === 'FORBIDDEN', 'a key-in station cannot sort a stack of scans (teacher only)');
    ok((await post(teacher, '/api/keyin', { action: 'hello', exam: anaX })).code === 'NOT_FOUND', 'another teacher cannot key in Ana\'s papers');
    const fc = await post(ana, '/api/keyin', { action: 'findcode', exam: anaX, image: 'data:image/jpeg;base64,AAAA' });
    ok(fc.found && fc.code === rosaPaper.code && fc.name === 'Rosa Lim' && fc.keyed, 'a page is matched to its paper by the code on it (already keyed in)');
    await ana.goto(BASE + '/keyin?exam=' + anaX); await ana.waitForSelector('#batchFiles', { state: 'attached' });
    await ana.setInputFiles('#batchFiles', [{ name: 'stack.png', mimeType: 'image/png', buffer: photo }]);
    await ana.waitForSelector('table.review');
    ok((await ana.textContent('table.review')).includes('Rosa Lim') && (await ana.textContent('table.review')).includes('keyed in ✓') && (await ana.textContent('#batchMsg')).includes('1 page sorted (1 new paper)'),
      'the teacher uploads scans: the page is sorted to Rosa\'s paper, shown as already keyed in');
    await shot(ana, '65b-keyin-from-scans');
    // Google's free daily limit: the pages not read wait in the list with "Try them again"; nothing is lost
    reader.setMock(async () => { const e = new reader.ReadError('Google\'s free daily limit for reading papers has been reached.'); e.limit = 'day'; throw e; });
    await ana.setInputFiles('#batchFiles', [{ name: 'more1.png', mimeType: 'image/png', buffer: photo }, { name: 'more2.png', mimeType: 'image/png', buffer: photo }]);
    await ana.waitForSelector('#retryPages');
    ok((await ana.textContent('#batchMsg')).includes('daily limit') && (await ana.textContent('#retryPages')).includes('2 not read yet') && (await ana.textContent('table.review')).includes('Rosa Lim'),
      'at the daily limit the upload stops politely: 2 pages wait with "Try them again"; the list so far stays');
    reader.setMock(async (kind) => ({ code: rosaPaper.code, name: 'ROSA LIM' }));
    await ana.click('#retryPages'); await ana.waitForFunction(() => !document.querySelector('#retryPages') && /2 pages sorted/.test(document.querySelector('#batchMsg').textContent));
    ok((await ana.textContent('table.review')).match(/Rosa Lim\s*\S+\s*3/) !== null || (await ana.$$eval('table.review tbody tr td:nth-child(3)', (t) => t[0].textContent.trim())).startsWith('3'), 'later, "Try them again" sorts the waiting pages into the same list (Rosa now has 3 pages)');
    reader.setMock(null);
    // a CSV of answers typed by the teacher: template with every paper and the numbers as printed
    const tpl = await ana.evaluate(async (u) => (await fetch(u)).text(), '/api/teacher/exams/' + anaX + '/papers/answers.csv');
    const tplRows = parseCsv(tpl.replace(/^\uFEFF/, ''));
    ok(tplRows[0].join('|').startsWith('Paper code|Name|Part I No. 1|Part I No. 2|Part I No. 3|Part II No. 1') && tplRows.some((r) => r[0] === rosaPaper.code && r[1] === 'Rosa Lim'),
      'the CSV template lists each paper with the numbers as printed (' + tplRows[0].slice(2).join(', ') + ')');
    const csvItems = [{ id: 'm', type: 'MC', text: 'x', choices: [{ key: 'k0' }, { key: 'k1' }, { key: 'k2' }], part: 0 }, { id: 't', type: 'TF', text: 'y', part: 0 },
      { id: 'p', type: 'FIB', text: 'a ___ b ___ c ___', part: 1 }, { id: 'e', type: 'ESSAY', text: 'z', part: 1 }];
    const csvLab = reader.labels(csvItems, [{ title: 'Part I – Objective' }, { title: 'Part II – Problems' }]);
    const row = { 'Part I No. 1': 'c', 'Part I No. 2': 'F', 'Part II No. 1': '4 A ; ; 0.5', 'Part II No. 2': 'essay text' };
    const ta = reader.toAnswers(csvItems, (q, i) => row[csvLab[i]]);
    ok(ta.answers.m === 'k2' && ta.answers.t === 'FALSE' && ta.answers.p === JSON.stringify(['4 A', '', '0.5']) && !('e' in ta.answers) && ta.read === 3 && ta.total === 3,
      'a CSV row becomes answers: letter → that paper\'s choice, T/F, blanks split at ";", essays left on the paper');
    await ana.setInputFiles('#csvFile', [{ name: 'answers.csv', mimeType: 'text/csv', buffer: Buffer.from(tpl) }]);
    await ana.waitForFunction(() => /loaded from the CSV/.test(document.querySelector('#batchMsg').textContent));
    ok((await ana.textContent('table.review')).includes('CSV') && (await ana.textContent('#batchMsg')).includes('1 paper loaded from the CSV'), 'the filled-in CSV is uploaded on the key-in page; each paper is listed to check and save');
    // a mistake in the keyed-in answers: correct the CSV (answers written "a) …; b) …; c) …") and key the paper in again
    const order = await db.many(`SELECT r.question_id, q.type, q.answer FROM responses r JOIN questions q ON q.id = r.question_id WHERE r.attempt_id = $1 ORDER BY r.position`, [att.id]);
    const fixed = order.filter((o) => o.type === 'TF').map((o) => (o.answer === 'TRUE' ? 'T' : 'F'));
    const prob = order.find((o) => o.type === 'FIB').answer.split(';').map((x) => x.trim().split('±')[0].trim());
    const csv2 = 'Paper code,Name,Part I No. 1,Part I No. 2,Part I No. 3,Part II No. 1\n' + rosaPaper.code + ',Rosa Lim,' + fixed.join(',') + ',"a) ' + prob[0] + '; b) ' + prob[1] + '; c) ' + prob[2] + '"\n';
    await ana.setInputFiles('#csvFile', [{ name: 'answers-fixed.csv', mimeType: 'text/csv', buffer: Buffer.from(csv2) }]);
    await ana.waitForSelector('[data-bagain]'); await ana.click('[data-bagain]'); await ana.waitForSelector('.kq');
    ok((await ana.textContent('#screen')).includes('Keying in again') && (await ana.$$('.kq.ai')).length === 4, 'Key in again: the corrected CSV fills all 4 answers, with a note that they replace the old ones');
    ok(await ana.$$eval('.kq input.blank', (ins) => ins.map((i) => i.value)).then((v) => v.join('|') === prob.join('|')), 'the labels "a)", "b)", "c)" are taken off the answers');
    await ana.click('#review'); await ana.waitForSelector('.review'); await ana.click('#send'); await ana.waitForSelector('#next');
    const att2 = await dbOne(`SELECT * FROM attempts WHERE id = $1`, [att.id]);
    ok(att2.status === 'SUBMITTED' && att2.score === 13 && att2.max_score === 13 && (await dbOne(`SELECT count(*)::int AS n FROM attempts WHERE paper_id = $1`, [rosaPaper.id])).n === 1
      && (await dbOne(`SELECT detail FROM violations WHERE attempt_id = $1 AND detail LIKE 'Answers keyed in again%'`, [att.id])).detail.includes('score was 11 / 13, now 13 / 13'),
      'keyed in again: the same result is regraded (11/13 → 13/13), noted in the events');
    ok((await post(kiosk, '/api/keyin', { action: 'open', t: link.split('t=')[1], code: rosaPaper.code, again: true, env: {} })).code === 'DONE', 'a key-in station cannot key a paper in again (teacher only)');
    const res = await get(ana, '/api/teacher/exams/' + anaX + '/results');
    ok(res.attempts.length === 1 && res.attempts[0].paper_code === rosaPaper.code, 'Ana\'s Results show the keyed-in paper; Maria\'s results are separate');
    ok(!(await get(teacher, '/api/teacher/exams/' + px.id + '/results')).attempts.some((a) => a.paper_id === rosaPaper.id), 'Maria does not see Ana\'s students');

    // scored papers: answers in red with ✓/✗ and the points; the teacher downloads them or releases them to the students
    const scd = await get(ana, '/api/teacher/exams/' + anaX + '/papers/content?scored=paper');
    const scp = scd.papers[0], scm = Object.values(scp.marks);
    ok(scd.scored === 'paper' && scd.papers.length === 1 && scp.code === rosaPaper.code && scp.score.score === 13 && scm.length === 4 && scm.every((m) => m.ok === true)
      && scm.some((m) => m.blanks && m.blanks.length === 3 && m.blanks.every((v) => v.ok && v.v)) && Object.values(scd.questions).every((q) => q.text),
      'scored papers: each keyed-in paper with its answers marked ✓ and its points (13 / 13)');
    const sm = await get(ana, '/api/teacher/exams/' + anaX + '/papers/content?scored=summary');
    ok(sm.scored === 'summary' && Object.values(sm.questions).every((q) => !q.text && !q.choices && !q.image), 'the answer summary has no questions, choices or pictures');
    ok((await get(rosa, '/api/student/exams/' + anaX + '/scored')).code === 'NOT_RELEASED' && (await get(rosa, '/api/student/dashboard')).exams.find((e) => e.id === anaX).scored === '',
      'not released yet: the student can\'t get it');
    await post(ana, '/api/teacher/exams/' + anaX + '/papers/release', { mode: 'summary' });
    const rs = await get(rosa, '/api/student/exams/' + anaX + '/scored?mode=paper');
    ok(rs.scored === 'summary' && Object.values(rs.questions).every((q) => !q.text), 'released as "summary only": the student gets the summary, not the questions, even if they ask for the paper');
    await post(ana, '/api/teacher/exams/' + anaX + '/papers/release', { mode: 'paper' });
    await rosa.goto(BASE + '/student'); await rosa.waitForSelector('.item'); await rosa.click(`.item[data-id="${anaX}"]`); await rosa.waitForSelector('#dlScored');
    const [dlS] = await Promise.all([rosa.waitForEvent('download'), rosa.click('#dlScored')]);
    const [dlA] = await Promise.all([rosa.waitForEvent('download'), rosa.click('#dlSummary')]);
    ok(/scored paper\.pdf$/.test(dlS.suggestedFilename()) && /scored answers\.pdf$/.test(dlA.suggestedFilename()), 'released: on My Exams the student downloads their scored paper and their scored answers (' + dlS.suggestedFilename() + ')');
    const drawn = await rosa.evaluate(async (id) => {
      const c = await (await fetch('/api/student/exams/' + id + '/scored?mode=paper')).json();
      const host = document.createElement('div'); host.style.cssText = 'position:fixed;left:-20000px;top:0;width:816px'; document.body.appendChild(host);
      const pages = EWPaper.layout(c, c.papers[0], host); pages.forEach((p) => host.appendChild(p));
      const out = { pages: pages.length, ticks: [...host.querySelectorAll('.pp-mk')].filter((e) => e.textContent === '✓').length, scores: [...host.querySelectorAll('.pp-sc')].map((e) => e.textContent), stamp: !!host.querySelector('.pp-stamp'),
        red: getComputedStyle(host.querySelector('.pp-ans .pp-mk')).color, black: getComputedStyle(host.querySelector('.pp-ans .pp-a')).color };
      host.innerHTML = '';
      const sp = EWPaper.summaryPages(Object.assign({}, c, { scored: 'summary' }), c.papers[0], host); sp.forEach((p) => host.appendChild(p));
      out.sum = host.textContent.replace(/\s+/g, ' '); host.remove(); return out;
    }, anaX);
    ok(drawn.ticks >= 5 && drawn.scores.length === 4 && drawn.scores.every((t) => / \/ /.test(t)) && drawn.stamp && drawn.red === 'rgb(212, 0, 0)' && drawn.black === 'rgb(17, 17, 17)',
      'the scored paper: the answers in black, ✓ and points in red (' + drawn.ticks + '), each question\'s points (' + drawn.scores.join(', ') + '), "SCORED" on the first page');
    ok(drawn.sum.includes('Score: 13 / 13') && drawn.sum.includes('Part I No. 1') && drawn.sum.includes('✓'), 'the summary page: numbers as on the paper, the answers with ✓, the points and the score');
    for (const mode of ['paper', 'summary']) {
      await rosa.evaluate(async ([id, mode]) => {
        const c = await (await fetch('/api/student/exams/' + id + '/scored?mode=' + mode)).json();
        const host = document.createElement('div'); host.style.cssText = 'position:fixed;left:-20000px;top:0;width:816px'; document.body.appendChild(host);
        const pages = mode === 'summary' ? EWPaper.summaryPages(c, c.papers[0], host) : EWPaper.layout(c, c.papers[0], host);
        document.body.innerHTML = ''; document.body.style.background = '#888';
        pages.slice(0, 2).forEach((p) => { p.style.margin = '0 auto 10px'; document.body.appendChild(p); });
      }, [anaX, mode]);
      await shot(rosa, '72-scored-' + mode);
    }
    await post(ana, '/api/teacher/exams/' + anaX + '/papers/release', { mode: '' });
    ok((await get(rosa, '/api/student/exams/' + anaX + '/scored')).code === 'NOT_RELEASED', 'released again as "nothing": hidden from the student');

    // a student signed in: only their own paper; no online start for a paper exam
    const dash = (await get(student, '/api/student/dashboard')).exams.find((e) => e.id === px.id);
    ok(dash && dash.paper, 'My Exams marks it as a paper exam');
    const st = await post(student, '/api/attempt', { action: 'start', examId: px.id, env: {} });
    ok(st.code === 'PAPER_EXAM', 'a paper exam can\'t be started online');
    const own = await post(student, '/api/keyin', { action: 'lookup', code: rosaPaper.code });
    ok(own.code === 'NOT_YOURS', 'a signed-in student can\'t use another student\'s code');
    if (juanPaper) ok((await post(student, '/api/keyin', { action: 'lookup', code: juanPaper.code })).name === 'Juan Dela Cruz', 'a signed-in student finds their own paper');

    // key-in settings: only at the station, a time limit, leaving the page noted
    if (juanPaper) {
      const setOpt = (o) => db.query(`UPDATE exams SET options = options || $1::jsonb WHERE id = $2`, [JSON.stringify(o), px.id]);
      await setOpt({ paperStationOnly: true });
      ok((await post(student, '/api/keyin', { action: 'lookup', code: juanPaper.code })).code === 'STATION_ONLY', '"key in only at the key-in station": a student can\'t key in from their own account');
      const dash2 = (await get(student, '/api/student/dashboard')).exams.find((e) => e.id === px.id);
      ok(dash2.paperStationOnly === true, 'My Exams says to key in at the laptop in the room');
      await setOpt({ paperStationOnly: false, paperKeyinMinutes: 2, paperFlagLeave: true });
      // the clock starts at "Yes, this is me"; opening again after the time is up is refused until the teacher gives more time
      const op = await post(student, '/api/keyin', { action: 'open', code: juanPaper.code, env: {} });
      const lim = new Date(op.deadline) - new Date(op.serverNow);
      ok(op.attemptId && lim > 110000 && lim <= 120000, 'key-in time limit: 2 minutes from "Yes, this is me"');
      await db.query(`UPDATE attempts SET deadline = now() - interval '3 minutes' WHERE id = $1`, [op.attemptId]);
      ok((await post(student, '/api/keyin', { action: 'open', code: juanPaper.code, env: {} })).code === 'TIME_UP', 'opening the paper again after the key-in time is up is refused');
      const help = await post(teacher, '/api/teacher/exams/' + px.id + '/attempts/' + op.attemptId, { continueMinutes: 5 });
      ok(help.ok, 'the teacher gives more time (Help)');
      // in the browser: the countdown, leaving the page noted, and what was typed sent by itself at zero
      await student.goto(BASE + '/keyin'); await student.waitForSelector('#code');
      await student.fill('#code', juanPaper.code); await student.click('#codeForm button'); await student.waitForSelector('.who');
      ok((await student.textContent('#screen')).includes('2 minutes'), 'the confirm screen says how long they have to key in');
      await student.click('#yes'); await student.waitForSelector('.kq');
      ok(/⏱ [45]:\d\d left/.test(await student.textContent('#ktime')), 'the countdown shows the time left (with the teacher\'s extra minutes)');
      ok((await student.textContent('#screen')).includes('Stay on this page'), 'the student is told that leaving the page is noted');
      await student.evaluate(() => window.dispatchEvent(new Event('blur')));
      await student.waitForTimeout(1300);
      await student.evaluate(() => window.dispatchEvent(new Event('focus')));
      await student.waitForSelector('#kleft:not([hidden])');
      ok((await student.textContent('#kleft')).includes('left this page 1 time'), 'leaving the key-in page: the student sees it was noted');
      let left = 0; for (let i = 0; i < 20 && !left; i++) { left = (await dbOne(`SELECT count(*)::int AS n FROM violations WHERE attempt_id = $1 AND event = 'LEFT_WINDOW'`, [op.attemptId])).n; if (!left) await student.waitForTimeout(150); }
      ok(left === 1, 'leaving the key-in page is recorded for the teacher');
      await db.query(`UPDATE attempts SET deadline = now() + interval '2 seconds' WHERE id = $1`, [op.attemptId]);
      await student.reload(); await student.waitForSelector('#code');
      await student.fill('#code', juanPaper.code); await student.click('#codeForm button'); await student.waitForSelector('#yes');
      await student.click('#yes'); await student.waitForSelector('.kq');
      const one = await student.$('.kq input[type=radio]'); if (one) await one.check();
      await student.waitForSelector('.receipt', { timeout: 15000 });
      ok((await student.textContent('#screen')).includes('time for keying in was up'), 'when the key-in time is up, what was typed is sent by itself');
      const ja = await dbOne(`SELECT a.*, (SELECT string_agg(detail, ' | ') FROM violations v WHERE v.attempt_id = a.id) AS ev FROM attempts a WHERE a.id = $1`, [op.attemptId]);
      ok(ja.status === 'SUBMITTED' && !ja.late && /sent by itself/.test(ja.ev), 'sent at the time limit: graded, not late, the teacher sees it was sent by itself');
      const jr = (await get(teacher, '/api/teacher/exams/' + px.id + '/results')).attempts.find((x) => x.id === op.attemptId);
      ok(jr && jr.left_count === 1, 'Results show "Left the key-in page 1×"');
      await setOpt({ paperKeyinMinutes: 0 });
    }

    // essays typed at key-in (option): saved for the teacher to compare with the paper; without the option they are not taken
    {
      const ess = await post(teacher, '/api/teacher/questions/import', { csv: toCsv([['QuestionID', 'Type', 'Question', 'Answer', 'Points', 'Topic', 'Folder'],
        ['ESS-1', 'ESSAY', 'Explain why a long line is modelled with distributed parameters.', '', '10', 'Essay', 'EEE 130 Exam 2'],
        ['ESS-TF', 'TF', 'Corona loss increases in wet weather.', 'TRUE', '1', 'Essay', 'EEE 130 Exam 2']]) });
      ok(ess.created === 2, 'an essay question for a paper exam');
      const eids = (await db.many(`SELECT id FROM questions WHERE code IN ('ESS-1', 'ESS-TF') ORDER BY code`)).map((r) => r.id);
      const ex = (await post(teacher, '/api/teacher/exams', { classId: mariaCls.id, title: 'EEE 130 Essay Quiz', questionIds: eids,
        startAt: new Date(Date.now() - 3600e3).toISOString(), endAt: new Date(Date.now() + 864e5).toISOString(),
        options: { paperMode: true, paperPhoto: false, paperTypeEssays: true } })).exam;
      await post(teacher, '/api/teacher/exams/' + ex.id, { publish: true });
      await post(teacher, '/api/teacher/exams/' + ex.id + '/papers', { make: true });
      const jp = await dbOne(`SELECT p.* FROM papers p JOIN users u ON u.id = p.student_id WHERE p.exam_id = $1 AND u.email = 'juan@student.edu'`, [ex.id]);
      await student.goto(BASE + '/keyin'); await student.waitForSelector('#code');
      await student.fill('#code', jp.code); await student.click('#codeForm button'); await student.waitForSelector('#yes');
      await student.click('#yes'); await student.waitForSelector('.kq');
      ok(await student.$('textarea.kessay') !== null, 'with "students also type their essays", the key-in page has a box for each essay');
      const essayText = 'The line is long compared with the wavelength, so R, L, G and C are spread along it.';
      await student.fill('textarea.kessay', essayText);
      await (await student.$('.kq input[value=TRUE]')).check();
      await student.click('#review'); await student.waitForSelector('.review');
      ok((await student.textContent('.review')).includes('spread along it') && (await student.textContent('.review')).includes('words'), 'the check screen shows the typed essay with its word count');
      await student.click('#send'); await student.waitForSelector('.receipt');
      const er = await dbOne(`SELECT r.student_answer, r.points_earned, a.pending_essays FROM responses r JOIN attempts a ON a.id = r.attempt_id WHERE a.paper_id = $1 AND r.type = 'ESSAY'`, [jp.id]);
      ok(er && er.student_answer === essayText && er.points_earned === null && er.pending_essays === 1, 'the typed essay is saved for the teacher, to be graded');
      // the option off: an essay sent anyway is not taken (it stays on the paper)
      const ex2 = (await post(teacher, '/api/teacher/exams', { classId: mariaCls.id, title: 'EEE 130 Essay Quiz B', questionIds: eids,
        startAt: new Date(Date.now() - 3600e3).toISOString(), endAt: new Date(Date.now() + 864e5).toISOString(),
        options: { paperMode: true, paperPhoto: false } })).exam;
      await post(teacher, '/api/teacher/exams/' + ex2.id, { publish: true });
      await post(teacher, '/api/teacher/exams/' + ex2.id + '/papers', { make: true });
      const jp2 = await dbOne(`SELECT p.* FROM papers p JOIN users u ON u.id = p.student_id WHERE p.exam_id = $1 AND u.email = 'juan@student.edu'`, [ex2.id]);
      const op2 = await post(student, '/api/keyin', { action: 'open', code: jp2.code, env: {} });
      ok(op2.typeEssays === false, 'without the option the key-in page says essays stay on the paper');
      await post(student, '/api/keyin', { action: 'submit', code: jp2.code, attemptId: op2.attemptId, answers: { [eids[0]]: 'typed anyway' } });
      const r2 = await dbOne(`SELECT r.student_answer FROM responses r JOIN attempts a ON a.id = r.attempt_id WHERE a.paper_id = $1 AND r.type = 'ESSAY'`, [jp2.id]);
      ok(r2 && !r2.student_answer, 'without the option an essay sent anyway is not taken');
      // the exam's questions change after the papers were made: the papers show as out of date; Remake papers keeps the codes
      const ex3 = (await post(teacher, '/api/teacher/exams', { classId: mariaCls.id, title: 'EEE 130 Essay Quiz C', questionIds: eids,
        startAt: new Date(Date.now() - 3600e3).toISOString(), endAt: new Date(Date.now() + 864e5).toISOString(), options: { paperMode: true, paperPhoto: false } })).exam;
      await post(teacher, '/api/teacher/exams/' + ex3.id + '/papers', { make: true });
      const before = await db.many('SELECT id, code FROM papers WHERE exam_id = $1 AND NOT replaced', [ex3.id]);
      ok(before.length >= 1 && (await get(teacher, '/api/teacher/exams/' + ex3.id + '/papers')).students.every((x) => !x.outdated), 'papers made from the exam as it is are not out of date');
      const change = async (x, ids) => { const row = await dbOne('SELECT * FROM exams WHERE id = $1', [x.id]);
        return post(teacher, '/api/teacher/exams/' + x.id, { classId: row.class_id, title: row.title, questionIds: ids, startAt: row.start_at, endAt: row.end_at, options: row.options }); };
      await change(ex3, [eids[1]]);
      const nOut = (await get(teacher, '/api/teacher/exams/' + ex3.id + '/papers')).students.filter((x) => x.outdated).length;
      ok(nOut === before.length, 'after the questions change, the papers show as out of date (' + nOut + ')');
      await teacher.goto(BASE + '/teacher#results/' + ex3.id); await teacher.waitForSelector('#remakePapers');
      ok(await teacher.isVisible('#remakePapers.primary') && (await teacher.textContent('body')).includes('out of date'), 'the Papers panel warns and has a Remake papers button');
      const rm = await post(teacher, '/api/teacher/exams/' + ex3.id + '/papers', { remakeAll: true });
      const after = await db.many('SELECT id, code, question_ids FROM papers WHERE exam_id = $1 AND NOT replaced', [ex3.id]);
      ok(rm.remade === before.length && after.length === before.length && after.every((p) => before.some((b) => b.id === p.id && b.code === p.code) && p.question_ids.length === 1 && p.question_ids[0] === eids[1])
        && (await get(teacher, '/api/teacher/exams/' + ex3.id + '/papers')).students.every((x) => !x.outdated), 'Remake papers: same codes, the exam\'s new questions, no longer out of date');
      // a paper already keyed in is never changed
      await change(ex2, [eids[1]]);
      const rk = await post(teacher, '/api/teacher/exams/' + ex2.id + '/papers', { remakeAll: true });
      ok(rk.remade === 0 && rk.kept === 1 && (await dbOne('SELECT question_ids FROM papers WHERE id = $1', [jp2.id])).question_ids.length === 2, 'Remake papers leaves a paper already keyed in as it is');
    }

    // the author changes the exam: Ana sees the update and takes it
    const pxRow = await dbOne('SELECT * FROM exams WHERE id = $1', [px.id]);
    await post(teacher, '/api/teacher/exams/' + px.id, { classId: pxRow.class_id, title: 'EEE 130 Exam 2 (final)', questionIds: pxRow.question_ids, topicCounts: pxRow.topic_counts, instructions: pxRow.instructions,
      startAt: pxRow.start_at, endAt: pxRow.end_at, shuffleQuestions: true, showScore: true, options: pxRow.options });
    ok((await get(ana, '/api/teacher/exams/' + anaX)).exam.shared.changed, 'Ana sees "Updated by the author"');
    await post(ana, '/api/teacher/exams/' + anaX + '/take-update', {});
    ok((await dbOne('SELECT title FROM exams WHERE id = $1', [anaX])).title === 'EEE 130 Exam 2 (final)', 'Ana takes the update');
    ok((await post(teacher, '/api/teacher/questions/' + rl1.id, { delete: true })).error, 'a question used in a shared exam can\'t be deleted');

    // a lost paper: a new paper with a new code; the old code stops working
    const rosaId = (await dbOne(`SELECT id FROM users WHERE email = 'rosa@student.edu'`)).id;
    ok((await post(ana, '/api/teacher/exams/' + anaX + '/papers', { remake: rosaId })).code === 'KEYED', 'a keyed-in paper can\'t be replaced');
    // fixed sets: Set A, B, C given out at random and evenly; each set the same for everyone who has it
    const extra = [];
    for (let i = 1; i <= 7; i++) extra.push((await dbOne(`INSERT INTO users (email, password_hash, name, role, student_no) VALUES ($1, 'x', $2, 'student', $3) RETURNING id`, ['setkid' + i + '@student.edu', 'Set Kid ' + i, '2024-10' + i])).id);
    for (const id of extra) await db.query('INSERT INTO enrollments (class_id, student_id) VALUES ($1, $2)', [mariaCls.id, id]);
    const sx = (await post(teacher, '/api/teacher/exams', { classId: mariaCls.id, title: 'EEE 130 Quiz 3 (sets)', questionIds: qids,
      topicCounts: [{ topic: 'Objective', count: 3 }, { topic: 'Problem 1', count: 1 }], shuffleQuestions: true, shuffleChoices: true,
      options: { paperMode: true, paperSets: 3, parts: [{ title: 'Part I – Objective', types: ['TF'] }, { title: 'Part II – Problem solving', types: ['FIB'] }] } })).exam;
    ok(sx && sx.options.paperSets === 3, 'a paper exam with 3 fixed sets');
    const smk = await post(teacher, '/api/teacher/exams/' + sx.id + '/papers', { make: true });
    const sp = await db.many('SELECT * FROM papers WHERE exam_id = $1', [sx.id]);
    const bySet = {}; sp.forEach((p) => { (bySet[p.set_label] = bySet[p.set_label] || []).push(p); });
    const sizes = Object.values(bySet).map((l) => l.length);
    ok(smk.made === sp.length && sp.length >= 8 && Object.keys(bySet).sort().join('') === 'ABC' && Math.max(...sizes) - Math.min(...sizes) <= 1,
      'papers are dealt over Set A, B and C evenly (' + Object.keys(bySet).sort().map((k) => k + ': ' + bySet[k].length).join(', ') + ')');
    ok(Object.values(bySet).every((l) => l.every((p) => JSON.stringify(p.question_ids) === JSON.stringify(l[0].question_ids) && p.seed === l[0].seed)) && new Set(sp.map((p) => p.code)).size === sp.length,
      'everyone with the same set has the same questions in the same order, and still their own code');
    const sc = await get(teacher, '/api/teacher/exams/' + sx.id + '/papers/content');
    const sameLetters = Object.keys(bySet).every((l) => { const ps = sc.papers.filter((p) => p.set === l); return ps.every((p) => JSON.stringify(p.items) === JSON.stringify(ps[0].items)); });
    ok(sameLetters && sc.papers.every((p) => /^[ABC]$/.test(p.set)), 'the papers of one set have the same order and choice letters');
    const setKeysR = await get(teacher, '/api/teacher/exams/' + sx.id + '/papers/keys');
    const ka = setKeysR.sets && setKeysR.sets.find((x) => x.label === 'A');
    ok(setKeysR.sets.length === 3 && ka.items.length === 4 && ka.items.every((it) => it.answer) && ka.items.some((it) => /^(TRUE|FALSE)$/.test(it.answer)) && ka.items.some((it) => /a\) .*b\) /.test(it.answer)),
      'an answer key for each set (Set A: ' + ka.items.map((it) => it.answer).join(' / ') + ')');
    ok(JSON.stringify(ka.items.map((it) => it.id)) === JSON.stringify(sc.papers.find((p) => p.set === 'A').items.map((it) => it.id)), 'the answer key follows the order of the set\'s papers');
    const setCsv = await teacher.evaluate(async (id) => (await fetch('/api/teacher/exams/' + id + '/papers.csv')).text(), sx.id);
    ok(/Paper code,Set,/.test(setCsv) && /,[ABC],/.test(setCsv), 'the class list (CSV) shows each student\'s set');
    const setLook = await teacher.evaluate(async (c) => {
      const host = document.createElement('div'); document.body.appendChild(host);
      const pgs = EWPaper.layout(c, c.papers[0], host); host.remove();
      return { cover: pgs[0].textContent, page2: pgs[1].textContent, set: c.papers[0].set };
    }, sc);
    ok(setLook.cover.includes('SET ' + setLook.set) && setLook.page2.includes('Set ' + setLook.set), 'the paper shows its set on the cover and on every page');
    const sinfo = await get(teacher, '/api/teacher/exams/' + sx.id + '/papers');
    ok(sinfo.group.sets === 3 && sinfo.group.setCounts.reduce((a, c) => a + c.mine, 0) === sp.length && sinfo.students.every((x) => /^[ABC]$/.test(x.set_label)), 'the papers panel shows how many of each set');
    // hide the set from students: not on the papers or the printed class list; the teacher still sees it
    await db.query(`UPDATE exams SET options = options || '{"paperHideSet": true}'::jsonb WHERE id = $1`, [sx.id]);
    const hc = await get(teacher, '/api/teacher/exams/' + sx.id + '/papers/content');
    const hLook = await teacher.evaluate(async (c) => { const host = document.createElement('div'); document.body.appendChild(host); const pgs = EWPaper.layout(c, c.papers[0], host); host.remove(); return pgs.map((p) => p.textContent).join(' '); }, hc);
    const hInfo = await get(teacher, '/api/teacher/exams/' + sx.id + '/papers');
    ok(hc.papers.every((p) => !p.set) && !/\bSET [ABC]\b|Set [ABC]\b/.test(hLook) && hInfo.group.hideSet && hInfo.students.every((x) => /^[ABC]$/.test(x.set_label)) && /Paper code,Set,/.test(await teacher.evaluate(async (id) => (await fetch('/api/teacher/exams/' + id + '/papers.csv')).text(), sx.id)),
      '"Hide the set": no set on the papers or printed class list; the teacher still sees it in the panel and the CSV');
    await teacher.goto(BASE + '/teacher#results/' + sx.id); await teacher.waitForSelector('#setKeys');
    await shot(teacher, '64-papers-sets');
    await db.query('DELETE FROM exams WHERE id = $1', [sx.id]);
    await db.query('DELETE FROM users WHERE id = ANY($1::uuid[])', [extra]);

    // clean up so later checks (teacher delete counts) are not affected
    await db.query('DELETE FROM exams WHERE id = ANY($1::uuid[])', [[px.id, anaX]]);
    await db.query('DELETE FROM questions WHERE id = ANY($1::uuid[])', [qids]);
    await db.query('DELETE FROM classes WHERE id = ANY($1::uuid[])', [[mariaCls.id, anaCls.id]]);
    await db.query('DELETE FROM teams WHERE id = $1', [team.id]);
    await kiosk.close(); await rosa.close(); await ana.close();
  }

  await admin.goto(BASE + '/admin#teachers');
  await admin.waitForSelector('tr:has-text("pedro@school.edu") [data-delete]');
  await shot(admin, '12b-admin-teachers');
  await admin.click('tr:has-text("pedro@school.edu") [data-delete]');
  await admin.waitForSelector('.dialog #delEmail');
  const impact = await admin.textContent('.dialog .note.bad');
  ok(impact.includes('1 class') && impact.includes('1 exam') && impact.includes('1 question'), 'delete shows what will be removed: ' + impact.replace(/\s+/g, ' ').trim());
  await shot(admin, '13-delete-user');
  await admin.fill('#delEmail', 'wrong@school.edu');
  await admin.click('.dialog .btn.danger');
  ok(await toastSays(admin, 'Type the user'), 'wrong email does not delete');
  await admin.fill('#delEmail', 'pedro@school.edu');
  await admin.click('.dialog .btn.danger');
  ok(await toastSays(admin, 'was deleted'), 'teacher deleted');
  const left = await dbOne(`SELECT (SELECT count(*) FROM users WHERE email = 'pedro@school.edu')::int AS u,
    (SELECT count(*) FROM exams WHERE title = 'Physics quiz')::int AS x, (SELECT count(*) FROM classes WHERE name = 'Physics')::int AS c`);
  ok(left.u === 0 && left.x === 0 && left.c === 0, 'teacher, their class and exam are gone');
  await admin.goto(BASE + '/admin#students');
  await admin.waitForSelector('tr:has-text("juan@student.edu") [data-delete]');
  await admin.click('tr:has-text("juan@student.edu") [data-delete]');
  await admin.waitForSelector('.dialog #delEmail');
  const juanAttempts = Number((await dbOne(`SELECT count(*)::int AS n FROM attempts a JOIN users u ON u.id = a.student_id WHERE u.email = 'juan@student.edu'`)).n);
  ok((await admin.textContent('.dialog .note.bad')).includes(juanAttempts + ' exam attempts'), 'student delete lists their attempts (' + juanAttempts + ')');
  await admin.fill('#delEmail', 'JUAN@student.edu');
  await admin.click('.dialog .btn.danger');
  ok(await toastSays(admin, 'was deleted'), 'student deleted');
  for (let i = 0; i < 50 && (await dbOne(`SELECT count(*)::int AS n FROM users WHERE email = 'juan@student.edu'`)).n; i++) await sleep(100);
  ok((await dbOne(`SELECT count(*)::int AS n FROM attempts`)).n === 0, "student's attempts removed");
  const selfDel = await admin.evaluate(async () => {
    const me = (await (await fetch('/api/auth/me')).json()).user;
    return (await (await fetch('/api/admin/users/' + me.id + '/delete', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' }, body: JSON.stringify({ confirmEmail: me.email }) })).json()).error;
  });
  ok(/own account/.test(selfDel || ''), 'admin cannot delete their own account');
  ok((await phone.evaluate(async () => (await fetch('/api/student/dashboard')).status)) === 401, "deleted student's session no longer works");

  ok(errors.length === 0, 'no browser errors ' + errors.join(' | '));
  await browser.close(); server.close(); await db.close();
  console.log('Screenshots: ' + SHOTS);
  console.log(failures ? failures + ' FAILURE(S)' : 'ALL PASSED');
  process.exit(failures ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
