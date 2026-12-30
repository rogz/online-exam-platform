(async function () {
  'use strict';
  const { $, $$, esc, api, toast, dialog } = App;
  let me = await App.requireRole(['teacher', 'admin']);
  App.renderTopbar(me.user, me.site, [{ href: '/teacher', label: 'Teacher', on: true }].concat(me.user.role === 'admin' ? [{ href: '/admin', label: 'Admin' }] : []));
  const view = $('#view');
  const TYPE = { MC: 'Multiple choice', TF: 'True / False', FIB: 'Fill in the blank', ESSAY: 'Essay' };
  const TYPE_SHORT = { MC: 'MC', TF: 'T/F', FIB: 'Blank', ESSAY: 'Essay' };
  let cache = { classes: null, questions: null, folders: [] };
  TeamUI.setMe(me.user);

  // ───────── header / access ─────────
  function renderMe() {
    const u = me.user;
    $('#avatar').innerHTML = App.avatarHtml(u, 44);
    $('#meName').textContent = u.name;
    $('#adminLink').hidden = u.role !== 'admin';
    const a = u.access || {};
    $('#meAccess').textContent = u.role === 'admin' ? 'Administrator' : a.timeOk ? 'Full access until ' + App.fmtDay(a.until) : (a.credits || 0) + ' credit' + (a.credits === 1 ? '' : 's');
    const b = $('#accessBanner');
    b.hidden = a.canPublish;
    b.innerHTML = 'You can build classes, questions and exams now. To <b>publish</b> an exam to students you need an <b>access code</b> or <b>credits</b>. <a href="#account">Go to My account</a>.';
  }
  async function refreshMe() { me = await api('/auth/me'); renderMe(); }
  window.addEventListener('profile-changed', (e) => { me.user = Object.assign(me.user, e.detail); renderMe(); });
  try { const w = sessionStorage.getItem('welcome'); if (w) { toast(w); sessionStorage.removeItem('welcome'); } } catch (e) { /* ignore */ }

  // ───────── router ─────────
  async function route() {
    const [name, id, extra] = (location.hash.replace(/^#/, '') || 'home').split('/');
    $$('.sidenav a[data-view]').forEach((a) => a.classList.toggle('on', a.dataset.view === name || (name === 'exam' || name === 'results') && a.dataset.view === 'exams' || name === 'grades' && a.dataset.view === 'classes'));
    view.innerHTML = '<div class="empty">Loading…</div>';
    try {
      if (name === 'home') await viewHome();
      else if (name === 'classes') await viewClasses();
      else if (name === 'questions') {
        await viewQuestions();
        if (id === 'edit' && extra) {
          const q = (await getQuestions()).find((qq) => qq.id === extra);
          history.replaceState(null, '', '#questions');
          if (q) questionDialog(q); else toast('That question was not found.', true);
        }
      }
      else if (name === 'exams') await viewExams();
      else if (name === 'team') await TeamUI.viewTeam(view);
      else if (name === 'exam') await viewExamEditor(id);
      else if (name === 'results') await viewResults(id);
      else if (name === 'grades') await window.GradeSheet.show(view, id);
      else if (name === 'account') await viewAccount();
      else location.hash = '#home';
    } catch (e) {
      view.innerHTML = '<div class="note bad">' + esc(e.message) + '</div>';
    }
    window.scrollTo(0, 0);
  }
  window.addEventListener('hashchange', route);

  const getClasses = async (force) => {
    if (cache.classes && !force) return cache.classes;
    const r = await api('/teacher/classes');
    TeamUI.badge(r.pendingShares || 0); // exams shared with me, waiting
    return (cache.classes = r.classes);
  };
  const viewSharedExam = (x, classes) => TeamUI.viewSharedExam(view, x, classes, (u) => { if (u) { me.user = u; renderMe(); } route(); });
  const shareDialog = (x) => TeamUI.shareDialog(x).catch((e) => toast(e.message, true));
  const getQuestions = async (force) => (cache.questions && !force ? cache.questions : (cache.questions = (await api('/teacher/questions')).questions));

  // ───────── Overview (home) ─────────
  async function viewHome() {
    const r = await api('/teacher/overview');
    TeamUI.badge(r.pendingShares || 0);
    const c = r.counts, now = Date.now();
    const live = r.exams.filter((x) => !x.archived);
    const key = (x) => !x.published ? 'draft' : x.start_at && new Date(x.start_at) > now ? 'scheduled' : x.end_at && new Date(x.end_at) < now ? 'closed' : 'open';
    const open = live.filter((x) => key(x) === 'open'), soon = live.filter((x) => key(x) === 'scheduled');
    const published = live.filter((x) => x.published).length, drafts = live.filter((x) => !x.published).length;
    const review = r.exams.filter((x) => x.to_review > 0), toReview = review.reduce((s, x) => s + x.to_review, 0);
    const pl = (n, w) => n + ' ' + w + (n === 1 ? '' : 's');
    const news = [];
    if (open.length) news.push(`<b>${pl(open.length, 'exam')}</b> open now`);
    if (toReview) news.push(`<b>${toReview}</b> to review`);
    if (r.pendingShares) news.push(`<b>${pl(r.pendingShares, 'shared exam')}</b> waiting in Team`);
    const line = news.length ? news.join(' · ') : c.classes ? 'You’re all caught up.' : 'Welcome! Start by making a class.';
    const avg = c.avg30 == null ? '—' : Math.round(c.avg30) + '%';
    const stepList = [
      { done: c.classes > 0, title: 'Make a class', text: 'Students join it with its class code or join link.', href: '#classes' },
      { done: c.questions > 0, title: 'Add questions', text: 'One at a time, or many at once with <b>Import CSV</b>.', href: '#questions' },
      { done: r.exams.length > 0, title: 'Make an exam', text: 'Pick questions, time limit and integrity checks.', href: '#exam/new' },
      { done: r.exams.some((x) => x.published), title: 'Publish it', text: 'Students in the class see it when it opens.', href: '#exams' },
      { done: c.students > 0, title: 'Students join', text: 'Share the class code or join link (e.g. in Google Classroom).', href: '#classes' },
    ];
    const allDone = stepList.every((s) => s.done);
    // things to look at, most urgent first
    const attn = [];
    review.slice(0, 5).forEach((x) => attn.push({ tag: 'Grade', tone: 'warn', text: `${x.title}: ${pl(x.to_review, 'student')} with essays to grade or answers to check.`, link: '#results/' + x.id, linkText: 'Open results' }));
    if (review.length > 5) attn.push({ tag: 'Grade', tone: 'warn', text: `${review.length - 5} more exam${review.length - 5 === 1 ? '' : 's'} with answers to check.`, link: '#exams', linkText: 'Exams & results' });
    if (r.pendingShares) attn.push({ tag: 'Team', tone: 'info', text: `${pl(r.pendingShares, 'exam')} shared with you, waiting for you to accept.`, link: '#team', linkText: 'Open Team' });
    live.filter((x) => !x.published && x.start_at && new Date(x.start_at) < now && !(x.end_at && new Date(x.end_at) < now))
      .forEach((x) => attn.push({ tag: 'Draft', tone: 'warn', text: `${x.title} is not published, but its opening time has passed. Students can't see it.`, link: '#exam/' + x.id, linkText: 'Edit and publish' }));
    open.filter((x) => !x.enrolled).forEach((x) => attn.push({ tag: 'Class', tone: 'warn', text: `${x.title} is open, but no students have joined ${x.class_name} yet.`, link: '#classes', linkText: 'Class code' }));
    const acc = me.user.access || {};
    if (me.user.role !== 'admin') {
      const daysLeft = acc.timeOk && acc.until ? (new Date(acc.until) - now) / 86400000 : null;
      if (daysLeft != null && daysLeft < 7) attn.push({ tag: 'Access', tone: 'info', text: `Your full access ends on ${App.fmtDay(acc.until)}${acc.credits ? '. After that you have ' + pl(acc.credits, 'credit') : ''}.`, link: '#account', linkText: 'My account' });
      else if (!acc.canPublish && drafts) attn.push({ tag: 'Access', tone: 'warn', text: 'You need an access code or credits to publish your drafts.', link: '#account', linkText: 'My account' });
    }
    const examRow = (x, when) => `<li><a href="#results/${x.id}"><b>${esc(x.title)}</b></a><div class="small muted">${esc(x.class_name)} · ${when}</div></li>`;
    const upcoming = `<div class="panel"><div class="hd"><h3>Open now and coming up</h3><a class="small" href="#exams">All exams</a></div><div class="bd">
      ${open.length || soon.length ? `<ul class="dash-list">${open.map((x) => examRow(x, '<span class="tag ok">Open</span> ' + (x.end_at ? 'closes ' + esc(App.fmtDate(x.end_at)) : 'no closing time') + ' · ' + x.submitted_count + ' handed in')).join('')}
        ${soon.slice(0, 5).map((x) => examRow(x, '<span class="tag">Scheduled</span> opens ' + esc(App.fmtDate(x.start_at)))).join('')}</ul>`
        : '<p class="muted small" style="margin:0">No exams open or scheduled. <a href="#exam/new">Make an exam</a>.</p>'}</div></div>`;
    view.innerHTML = `<div class="dash">
      ${Dash.hero(me.user.name, line, [{ label: '+ New exam', href: '#exam/new', primary: true }, { label: 'Add questions', href: '#questions' }, { label: '+ New class', id: 'newClass' }])}
      ${Dash.stats([
        { icon: 'classes', value: c.classes, label: c.classes === 1 ? 'Class' : 'Classes', sub: `<b>${c.students}</b> student${c.students === 1 ? '' : 's'} joined`, href: '#classes' },
        { icon: 'questions', value: c.questions, label: c.questions === 1 ? 'Question' : 'Questions', sub: `<b>${c.topics}</b> topic${c.topics === 1 ? '' : 's'}`, href: '#questions' },
        { icon: 'exams', value: published, label: 'Published exams', sub: `<b>${drafts}</b> draft${drafts === 1 ? '' : 's'} · <b>${open.length}</b> open now`, href: '#exams' },
        { icon: 'students', value: c.students, label: c.students === 1 ? 'Student' : 'Students', sub: `<b>${c.week}</b> exam${c.week === 1 ? '' : 's'} handed in this week`, href: '#classes' },
        { icon: 'chart', value: avg, label: 'Average score', sub: 'Last 30 days' },
        { icon: 'flag', value: toReview, label: 'To review', sub: toReview ? 'Essays or answers to check' : 'Nothing waiting', href: review.length ? '#results/' + review[0].id : '', tone: toReview ? 'warn' : '' },
      ])}
      <div class="dash-cols"><div class="stack">
        <div class="panel"><div class="hd"><h3>Exams handed in</h3><span class="small muted">Last 14 days</span></div><div class="bd">
          ${Dash.dayChart(r.handedIn, 'No exams handed in during the last 14 days.<br>When students take exams, each day shows here.')}</div></div>
        <div class="panel"><div class="hd"><h3>Latest results</h3><a class="small" href="#exams">All results</a></div>
          ${r.latest.length ? `<div class="tablewrap"><table class="list"><tbody>${r.latest.map((a) => `<tr><td><b>${esc(a.student_name)}</b><div class="small muted">${esc(a.exam_title)}</div></td>
            <td class="nowrap">${a.voided_at ? '<span class="tag bad">Void</span>' : a.percent == null ? '—' : `<span class="tag ${a.percent >= 75 ? 'ok' : a.percent >= 50 ? '' : 'warn'}">${Math.round(a.percent)}%</span>`}${a.pending_essays ? ' <span class="small muted">' + a.pending_essays + ' essay' + (a.pending_essays === 1 ? '' : 's') + ' to grade</span>' : ''}</td>
            <td class="small muted nowrap">${esc(Dash.ago(a.submitted_at))}</td><td class="actions"><a class="btn small" href="#results/${a.exam_id}">Open</a></td></tr>`).join('')}</tbody></table></div>`
            : '<div class="bd"><p class="muted small" style="margin:0">No exams handed in yet. Students’ latest results will show here.</p></div>'}</div>
      </div><div class="stack">
        ${Dash.attention(attn, 'Nothing needs your attention. Grading is up to date.')}
        ${allDone ? '' : Dash.steps(stepList)}
        ${upcoming}
      </div></div></div>`;
    $('#newClass').onclick = () => classDialog();
  }

  // ───────── Classes ─────────
  async function viewClasses() {
    const classes = await getClasses(true);
    const active = classes.filter((c) => !c.archived), archived = classes.filter((c) => c.archived);
    const card = (c) => `<div class="classcard"><div><h3>${esc(c.name)}${c.section ? ' <span class="muted">— ' + esc(c.section) + '</span>' : ''}</h3>
        <div class="small muted">${c.student_count} student${c.student_count === 1 ? '' : 's'} · ${c.exam_count} exam${c.exam_count === 1 ? '' : 's'}${c.archived ? ' · archived' : ''}</div>
        <div class="row" style="margin-top:8px"><span class="small muted">Class code</span> <span class="code-box" style="font-size:16px;padding:4px 10px">${esc(c.join_code)}</span>
          <button type="button" class="btn small" data-copy="${esc(c.join_code)}">Copy code</button>
          <button type="button" class="btn small" data-copy="${esc(location.origin + '/join/' + c.join_code)}" title="Post this link (e.g. in Google Classroom): students who open it join this class">Copy join link</button></div></div>
      <div class="row"><button type="button" class="btn small" data-students="${c.id}">Students</button>
        <a class="btn small" href="#grades/${c.id}" title="The class record: scores, weighted points and grades">📊 Grades</a>
        <button type="button" class="btn small" data-edit="${c.id}">Edit</button>
        ${c.archived ? `<button type="button" class="btn small primary" data-carchive="${c.id}" data-to="0">Restore</button>` : `<button type="button" class="btn small ghost" data-carchive="${c.id}" data-to="1" title="Hide this class from students (e.g. at the end of the semester)">Archive</button>`}</div></div>`;
    view.innerHTML = `<div class="stack">
      <div class="panel"><div class="hd"><h2>Classes</h2><button type="button" class="btn primary" id="newClass">+ New class</button></div>
        <div>${active.length ? active.map(card).join('') : '<div class="empty">No classes yet. Create one, then give students its <b>class code</b> so they can join.</div>'}</div></div>
      ${archived.length ? '<details class="panel archivepanel"><summary class="hd"><h3>Archived <span class="muted small">(' + archived.length + ')</span></h3><span class="small muted">Hidden from students. Restore a class to use it again.</span></summary><div>' + archived.map(card).join('') + '</div></details>' : ''}
      <div class="note info">Students sign up for free, then click <b>Join a class</b> and type the class code, or simply open the class's <b>join link</b> (great for Google Classroom). All their exams then appear in one list.</div></div>`;
    $('#newClass').onclick = () => classDialog();
    $$('[data-copy]').forEach((b) => b.onclick = () => App.copyText(b.dataset.copy));
    $$('[data-edit]').forEach((b) => b.onclick = () => classDialog(classes.find((c) => c.id === b.dataset.edit)));
    $$('[data-carchive]').forEach((b) => b.onclick = async () => {
      const c = classes.find((x) => x.id === b.dataset.carchive), to = b.dataset.to === '1';
      const sn = to && c.snapshot_count ? ' Its ' + c.snapshot_count + ' camera snapshot' + (c.snapshot_count === 1 ? ' is' : 's are') + ' permanently deleted.' : '';
      if (to && !(await App.confirmBox('Archive ' + c.name + '?', 'Students will no longer see this class or its exams, and its class code stops working. Results are kept. You can restore it any time.' + sn, 'Archive'))) return;
      await api('/teacher/classes/' + c.id, { archived: to }); cache.classes = null;
      toast(to ? 'Class archived' + (sn ? '; snapshots deleted' : '') : 'Class restored'); viewClasses();
    });
    $$('[data-students]').forEach((b) => b.onclick = () => studentsDialog(classes.find((c) => c.id === b.dataset.students)));
  }

  function classDialog(c) {
    const d = dialog(c ? 'Edit class' : 'New class', `<div class="field"><label for="cName">Class name</label><input type="text" id="cName" value="${esc(c ? c.name : '')}" placeholder="e.g. EEE 150"></div>
      <div class="field"><label for="cSection">Section <span class="muted">(optional)</span></label><input type="text" id="cSection" value="${esc(c ? c.section || '' : '')}" placeholder="e.g. Section A, 1st Sem 2026"></div>
      ${c ? `<label class="check"><input type="checkbox" id="cNewCode"> Make a new class code (the old one stops working)</label>
        <label class="check"><input type="checkbox" id="cArchived"${c.archived ? ' checked' : ''}> Archived (hidden from students)</label>` : ''}`, {
      buttons: [
        ...(c ? [{ label: 'Delete class', danger: true, onClick: async () => {
          if (!(await App.confirmBox('Delete class?', 'Delete "' + c.name + '"? Students will be removed from it.', 'Delete', true))) return true;
          await api('/teacher/classes/' + c.id, { delete: true }); toast('Class deleted'); route();
        } }] : []),
        { label: 'Cancel' },
        { label: c ? 'Save' : 'Create class', primary: true, onClick: async (ov) => {
          const body = { name: $('#cName', ov).value, section: $('#cSection', ov).value };
          if (c) Object.assign(body, { newCode: $('#cNewCode', ov).checked, archived: $('#cArchived', ov).checked });
          const r = await api(c ? '/teacher/classes/' + c.id : '/teacher/classes', body);
          toast(c ? 'Saved' : 'Class created. Code: ' + r.class.join_code);
          cache.classes = null;
          if (!c && /^#?(home)?$/.test(location.hash)) location.hash = '#classes'; else route(); // a new class made from the Overview: show it
        } },
      ],
    });
    return d;
  }

  async function studentsDialog(c) {
    const r = await api('/teacher/classes/' + c.id + '/students');
    const d = dialog(c.name + ' — students', r.students.length ? `<div class="tablewrap"><table class="list"><thead><tr><th>Name</th><th>Student no.</th><th>Email</th><th>Joined</th><th></th></tr></thead><tbody>
      ${r.students.map((s) => `<tr><td><span class="person">${App.avatarHtml(s, 32)}${esc(s.name)}</span></td><td>${esc(s.student_no || '')}</td><td>${esc(s.email)}</td><td class="nowrap">${esc(App.fmtDay(s.joined_at))}</td>
        <td><button type="button" class="btn small danger" data-remove="${s.id}">Remove</button></td></tr>`).join('')}</tbody></table></div>`
      : `<div class="empty">No students yet. Give them the class code <span class="code-box">${esc(c.join_code)}</span></div>`, { wide: true });
    $$('[data-remove]', d.el).forEach((b) => b.onclick = async () => {
      if (!(await App.confirmBox('Remove student?', 'They will no longer see this class\'s exams. Their past results are kept.', 'Remove', true))) return;
      await api('/teacher/classes/' + c.id + '/students/' + b.dataset.remove + '/remove', {});
      b.closest('tr').remove(); toast('Student removed'); cache.classes = null;
    });
  }

  // ───────── Question bank (with folders) ─────────
  let currentFolder = 'all'; // 'all', 'none' or a folder id
  try { currentFolder = sessionStorage.getItem('qFolder') || 'all'; } catch (e) { /* ignore */ }
  const getFolders = async () => (cache.folders = (await api('/teacher/folders')).folders);

  /** Folders in tree order: [{ f, depth }] */
  function folderTree(folders) {
    const kids = (pid) => folders.filter((f) => (f.parent_id || null) === pid).sort((a, b) => a.name.localeCompare(b.name));
    const out = [];
    const walk = (pid, depth) => kids(pid).forEach((f) => { out.push({ f, depth }); walk(f.id, depth + 1); });
    walk(null, 0);
    return out;
  }
  /** The folder and all folders inside it */
  function folderAndBelow(folders, id) {
    const set = new Set([id]);
    let grew = true;
    while (grew) { grew = false; folders.forEach((f) => { if (f.parent_id && set.has(f.parent_id) && !set.has(f.id)) { set.add(f.id); grew = true; } }); }
    return set;
  }
  const folderPath = (folders, id) => { const out = []; let f = folders.find((x) => x.id === id); for (let n = 0; f && n < 50; n++) { out.unshift(f.name); f = folders.find((x) => x.id === f.parent_id); } return out.join(' / '); };
  /** <option>s for a folder picker, indented by depth */
  const folderOptions = (folders, selected, extra) => (extra || '') + folderTree(folders).map(({ f, depth }) =>
    `<option value="${f.id}"${f.id === selected ? ' selected' : ''}>${'   '.repeat(depth)}${esc(f.name)}</option>`).join('');
  const inFolder = (folders, q, sel) => sel === 'all' || (sel === 'none' ? !q.folderId : !!q.folderId && folderAndBelow(folders, sel).has(q.folderId));

  async function viewQuestions() {
    const [qs, folders] = await Promise.all([getQuestions(true), getFolders()]);
    if (currentFolder !== 'all' && currentFolder !== 'none' && !folders.some((f) => f.id === currentFolder)) currentFolder = 'all';
    const topics = [...new Set(qs.map((q) => q.topic).filter(Boolean))].sort();
    const selected = new Set();
    view.innerHTML = `<div class="panel"><div class="hd"><h2>Question bank <span class="muted small">(${qs.length})</span></h2>
        <div class="toolbar"><button type="button" class="btn" id="importBtn">Import CSV</button><a class="btn" href="/api/teacher/questions/export.csv">Export CSV</a>
        <button type="button" class="btn primary" id="addQ">+ Add question</button></div></div>
      <details class="csvdetails bankhelp" id="csvHelp"><summary>📄 Adding many questions at once? See the CSV format for <b>Import CSV</b> · <a href="/assets/sample-questions.csv" download="sample-questions.csv">download a sample</a></summary>${CSV_HELP}</details>
      <div class="bank"><nav class="folders" aria-label="Folders"><div class="folders-hd"><b>Folders</b><span class="row" style="gap:4px"><span id="folderFold" class="row" style="gap:2px" hidden><button type="button" class="btn small" id="foldAll" title="Fold all folders">⊟</button><button type="button" class="btn small" id="openAll" title="Open all folders">⊞</button></span><button type="button" class="btn small" id="newFolder">+ New</button></span></div>
          <div id="folderList"></div><div class="folder-actions" id="folderActions"></div></nav>
        <div class="bank-main"><div class="toolbar" style="margin-bottom:10px">
          <input type="search" id="qSearch" placeholder="Search text or ID…" aria-label="Search questions">
          <select id="qType" aria-label="Type"><option value="">All types</option>${Object.keys(TYPE).map((t) => `<option value="${t}">${TYPE[t]}</option>`).join('')}</select>
          <select id="qTopic" aria-label="Topic"><option value="">All topics</option>${topics.map((t) => `<option>${esc(t)}</option>`).join('')}</select>
          <select id="qAdded" aria-label="Date added"><option value="">Added: any time</option><option value="batch">Added: the latest batch</option><option value="today">Added: today</option>
            <option value="7">Added: last 7 days</option><option value="30">Added: last 30 days</option><option value="day">Added on a date…</option></select>
          <input type="date" id="qAddedDay" aria-label="Date added" hidden>
          <select id="qSort" aria-label="Sort"><option value="">Sort: ID (A–Z)</option><option value="new">Sort: newest first</option><option value="old">Sort: oldest first</option></select></div>
        <div class="movebar" id="moveBar" hidden><b id="moveCount"></b> <label for="moveTo" class="sr-only">Move to folder</label>
          <select id="moveTo">${folderOptions(folders, null, '<option value="">Not in a folder</option>')}</select>
          <button type="button" class="btn small primary" id="moveBtn">Move</button> <button type="button" class="linkbtn small" id="clearSel">Clear selection</button></div>
        <div class="tablewrap"><table class="list"><thead><tr><th><input type="checkbox" id="qAll" aria-label="Select all listed"></th><th>ID</th><th>Type</th><th>Question</th><th>Pts</th><th>Topic</th><th></th></tr></thead><tbody id="qRows"></tbody></table></div></div></div></div>`;

    // Folded folders (▸) are remembered on this device; the folder you are in is always shown (its parents open).
    const closed = new Set((() => { try { return JSON.parse(localStorage.getItem('qFoldersClosed') || '[]'); } catch (e) { return []; } })());
    const saveClosed = () => { try { localStorage.setItem('qFoldersClosed', JSON.stringify([...closed])); } catch (e) { /* ignore */ } };
    function drawFolders() {
      const count = (sel) => qs.filter((q) => inFolder(folders, q, sel)).length;
      const hasKids = (id) => folders.some((x) => x.parent_id === id);
      for (let f = folders.find((x) => x.id === currentFolder), n = 0; f && f.parent_id && n < 50; n++) { closed.delete(f.parent_id); f = folders.find((x) => x.id === f.parent_id); }
      const hidden = (f) => { for (let p = folders.find((x) => x.id === f.parent_id), n = 0; p && n < 50; n++) { if (closed.has(p.id)) return true; p = folders.find((x) => x.id === p.parent_id); } return false; };
      const item = (id, label, depth, n, kids) => `<button type="button" class="folder${currentFolder === id ? ' on' : ''}" data-folder="${id}" style="padding-left:${6 + depth * 16}px">
        <span class="ftog"${kids ? ` data-ftoggle="${id}" role="button" tabindex="-1" aria-label="${closed.has(id) ? 'Open' : 'Fold'} ${label}" title="${closed.has(id) ? 'Show' : 'Hide'} the folders inside"` : ' aria-hidden="true"'}>${kids ? (closed.has(id) ? '▸' : '▾') : ''}</span>
        <span class="fi" aria-hidden="true">${id === 'all' ? '▦' : id === 'none' ? '○' : kids && !closed.has(id) ? '📂' : '📁'}</span><span class="fname">${label}</span><span class="fcount">${n}</span></button>`;
      $('#folderList').innerHTML = item('all', 'All questions', 0, qs.length) +
        folderTree(folders).filter(({ f }) => !hidden(f)).map(({ f, depth }) => item(f.id, esc(f.name), depth, count(f.id), hasKids(f.id))).join('') +
        item('none', 'Not in a folder', 0, count('none'));
      const anyParent = folders.some((f) => hasKids(f.id));
      $('#folderFold').hidden = !anyParent;
      $$('[data-ftoggle]').forEach((t) => t.onclick = (e) => {
        e.stopPropagation();
        const id = t.dataset.ftoggle;
        if (closed.has(id)) closed.delete(id); else closed.add(id);
        // folding a parent of the open folder: move to the folded one, so the open folder stays in view
        if (closed.has(id) && currentFolder !== id && folderAndBelow(folders, id).has(currentFolder)) { currentFolder = id; try { sessionStorage.setItem('qFolder', id); } catch (er) { /* ignore */ } selected.clear(); draw(); }
        saveClosed(); drawFolders();
      });
      $$('[data-folder]').forEach((b) => b.onclick = () => {
        currentFolder = b.dataset.folder;
        try { sessionStorage.setItem('qFolder', currentFolder); } catch (e) { /* ignore */ }
        selected.clear(); drawFolders(); draw();
      });
      const f = folders.find((x) => x.id === currentFolder);
      $('#folderActions').innerHTML = f ? `<div class="small muted" style="margin-bottom:6px">${esc(folderPath(folders, f.id))}</div>
        <button type="button" class="btn small" id="subFolder">+ Subfolder</button> <button type="button" class="btn small" id="editFolder">Rename / move</button>
        <button type="button" class="btn small danger" id="delFolder">Delete</button>` : '';
      if (f) {
        $('#subFolder').onclick = () => folderDialog(null, f.id);
        $('#editFolder').onclick = () => folderDialog(f);
        $('#delFolder').onclick = async () => {
          const n = qs.filter((q) => q.folderId === f.id).length;
          if (!(await App.confirmBox('Delete folder?', 'Delete the folder "' + f.name + '"? Its ' + n + ' question(s) and any subfolders move up to ' +
            (f.parent_id ? '"' + folderPath(folders, f.parent_id) + '"' : '"Not in a folder"') + '. No questions are deleted.', 'Delete folder', true))) return;
          await api('/teacher/folders/' + f.id, { delete: true }); toast('Folder deleted'); currentFolder = f.parent_id || 'all'; viewQuestions();
        };
      }
    }
    function folderDialog(f, parentId) {
      const exclude = f ? folderAndBelow(folders, f.id) : new Set();
      const parentOpts = '<option value="">Top level</option>' + folderTree(folders).filter(({ f: x }) => !exclude.has(x.id)).map(({ f: x, depth }) =>
        `<option value="${x.id}"${x.id === (f ? f.parent_id : parentId) ? ' selected' : ''}>${'   '.repeat(depth)}${esc(x.name)}</option>`).join('');
      dialog(f ? 'Rename or move folder' : 'New folder', `<div class="field"><label for="fName">Folder name</label><input type="text" id="fName" value="${esc(f ? f.name : '')}" placeholder="e.g. EEE 150 — Midterm"></div>
        <div class="field"><label for="fParent">Inside</label><select id="fParent">${parentOpts}</select></div>`, {
        buttons: [{ label: 'Cancel' }, { label: f ? 'Save' : 'Create folder', primary: true, onClick: async (ov) => {
          const body = { name: $('#fName', ov).value, parentId: $('#fParent', ov).value || null };
          const r = await api(f ? '/teacher/folders/' + f.id : '/teacher/folders', body);
          toast(f ? 'Folder saved' : 'Folder created'); currentFolder = r.folder.id;
          try { sessionStorage.setItem('qFolder', currentFolder); } catch (e) { /* ignore */ }
          viewQuestions();
        } }],
      });
    }
    // Date added: "the latest batch" = questions added within 10 minutes of the newest one (one import, or one sitting)
    const addedMs = (q) => new Date(q.createdAt).getTime() || 0;
    const dayKey = (ms) => { const d = new Date(ms); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); };
    const addedOk = () => {
      const v = $('#qAdded').value;
      if (!v) return () => true;
      if (v === 'batch') { const newest = Math.max(0, ...qs.map(addedMs)); return (q) => addedMs(q) >= newest - 10 * 60000; }
      if (v === 'today') { const k = dayKey(Date.now()); return (q) => dayKey(addedMs(q)) === k; }
      if (v === 'day') { const k = $('#qAddedDay').value; return (q) => !k || dayKey(addedMs(q)) === k; }
      const since = Date.now() - Number(v) * 86400000;
      return (q) => addedMs(q) >= since;
    };
    const listed = () => {
      const s2 = $('#qSearch').value.trim().toLowerCase(), t = $('#qType').value, tp = $('#qTopic').value, added = addedOk(), sort = $('#qSort').value;
      const rows = qs.filter((q) => inFolder(folders, q, currentFolder) && (!t || q.type === t) && (!tp || q.topic === tp) && added(q) && (!s2 || q.code.toLowerCase().includes(s2) || q.text.toLowerCase().includes(s2)));
      if (sort) rows.sort((a, b) => (sort === 'new' ? addedMs(b) - addedMs(a) : addedMs(a) - addedMs(b)) || a.code.localeCompare(b.code));
      return rows;
    };
    function syncMoveBar() {
      $('#moveBar').hidden = !selected.size;
      $('#moveCount').textContent = selected.size + ' selected — move to';
      const rows = listed();
      $('#qAll').checked = rows.length > 0 && rows.every((q) => selected.has(q.id));
    }
    function draw() {
      const rows = listed();
      const showFolder = currentFolder === 'all';
      $('#qRows').innerHTML = rows.length ? rows.map((q) => `<tr><td><input type="checkbox" data-sel="${q.id}"${selected.has(q.id) ? ' checked' : ''} aria-label="Select ${esc(q.code)}"></td>
        <td class="nowrap">${esc(q.code)}${q.createdAt ? `<div class="small muted" title="Added ${esc(App.fmtDate(q.createdAt))}">${esc(new Date(q.createdAt).toLocaleDateString([], { month: 'short', day: 'numeric', year: new Date(q.createdAt).getFullYear() === new Date().getFullYear() ? undefined : 'numeric' }))}</div>` : ''}</td><td><span class="tag">${TYPE_SHORT[q.type]}</span></td>
        <td class="qtext">${q.imageId || q.imageUrl ? '🖼 ' : ''}${esc(q.text.length > 200 ? q.text.slice(0, 200) + '…' : q.text)}
          ${q.type === 'MC' ? '<div class="choices">' + q.choices.map((c, i) => String.fromCharCode(65 + i) + '. ' + esc(c)).join(' &nbsp; ') + '</div>' : ''}
          ${showFolder && q.folderId ? '<div class="small muted">📁 ' + esc(folderPath(folders, q.folderId)) + '</div>' : ''}
          ${q.problems.length ? '<div class="small" style="color:var(--bad)">⚠ ' + esc(q.problems.join('; ')) + '</div>' : ''}</td>
        <td class="num">${q.points}</td><td>${esc(q.topic)}</td>
        <td class="nowrap"><button type="button" class="btn small" data-edit="${q.id}">Edit</button></td></tr>`).join('')
        : `<tr><td colspan="7"><div class="empty">${qs.length ? (currentFolder === 'all' ? 'No questions match.' : 'No questions in this folder yet. Add one, or select questions elsewhere and move them here.') : 'No questions yet. Add one, or import your existing question bank from a CSV file.'}</div></td></tr>`;
      if (window.EWQ) EWQ.render($('#qRows'));
      $$('[data-edit]').forEach((b) => b.onclick = () => questionDialog(qs.find((q) => q.id === b.dataset.edit)));
      $$('[data-sel]').forEach((c) => c.onchange = () => { if (c.checked) selected.add(c.dataset.sel); else selected.delete(c.dataset.sel); syncMoveBar(); });
      syncMoveBar();
    }
    ['qSearch', 'qType', 'qTopic', 'qAdded', 'qAddedDay', 'qSort'].forEach((id) => $('#' + id).addEventListener('input', draw));
    $('#qAdded').addEventListener('input', () => { $('#qAddedDay').hidden = $('#qAdded').value !== 'day'; if (!$('#qAddedDay').hidden && !$('#qAddedDay').value) $('#qAddedDay').value = dayKey(Date.now()); draw(); });
    $('#qAll').onchange = (e) => { listed().forEach((q) => (e.target.checked ? selected.add(q.id) : selected.delete(q.id))); draw(); };
    $('#clearSel').onclick = () => { selected.clear(); draw(); };
    $('#moveBtn').onclick = async () => {
      const folderId = $('#moveTo').value || null;
      const r = await api('/teacher/questions/move', { ids: [...selected], folderId });
      toast(r.moved + ' question(s) moved to ' + (folderId ? folderPath(folders, folderId) : '"Not in a folder"'));
      viewQuestions();
    };
    $('#foldAll').onclick = () => { folders.forEach((f) => { if (folders.some((x) => x.parent_id === f.id)) closed.add(f.id); }); const top = folders.find((x) => x.id === currentFolder); if (top) { let t = top; for (let n = 0; t.parent_id && n < 50; n++) t = folders.find((x) => x.id === t.parent_id) || t; if (t.id !== currentFolder) { currentFolder = t.id; selected.clear(); draw(); } } saveClosed(); drawFolders(); };
    $('#openAll').onclick = () => { closed.clear(); saveClosed(); drawFolders(); };
    $('#newFolder').onclick = () => folderDialog(null, null);
    drawFolders(); draw();
    $('#addQ').onclick = () => questionDialog(null);
    $('#importBtn').onclick = importDialog;
  }

  function questionDialog(q) {
    const topics = [...new Set((cache.questions || []).map((x) => x.topic).filter(Boolean))].sort();
    const st = {
      type: q ? q.type : 'MC',
      choices: q && q.type === 'MC' ? q.choices.slice() : ['', '', '', ''],
      correct: q && q.type === 'MC' ? Math.max(0, mcIndex(q)) : 0,
      imageId: q ? q.imageId : null, imageUrl: q ? q.imageUrl || '' : '', newImage: null,
      blankPts: q && q.blankPoints ? q.blankPoints.slice() : [],
    };
    const d = dialog(q ? 'Edit question ' + q.code : 'Add question', `
      <div class="grid3"><div class="field"><label for="qeType">Type</label><select id="qeType">${Object.keys(TYPE).map((t) => `<option value="${t}"${st.type === t ? ' selected' : ''}>${TYPE[t]}</option>`).join('')}</select></div>
        <div class="field"><label for="qePoints">Points</label><input type="number" id="qePoints" min="0.5" step="0.5" value="${q ? q.points : 1}"></div>
        <div class="field"><label for="qeCode">Question ID <span class="muted">(optional)</span></label><input type="text" id="qeCode" value="${esc(q ? q.code : '')}" placeholder="auto"></div></div>
      <div class="field"><label for="qeText">Question</label><textarea id="qeText" rows="3">${esc(q ? q.text : '')}</textarea>
        <div class="hint" id="qeTextHint"></div>
        <div class="hint">Math: write it between dollar signs, e.g. <code>$V_S$</code> (small S below), <code>$10^{-3}$</code> (power), <code>$\\Omega$</code>, <code>$\\sqrt{3}$</code>, <code>$\\frac{P}{\\sqrt{3}V}$</code>. A plain dollar sign: <code>\\$</code>.</div>
        <div class="qpreview" id="qePreview" hidden></div></div>
      <div id="qeAnswer"></div>
      <div class="symbar" id="qeSyms" aria-label="Insert a symbol"><span class="small muted">Insert a symbol:</span><button type="button" class="sym" data-sym="±" title="Insert ±">±</button><button type="button" class="sym" data-sym="Ω" title="Insert Ω">Ω</button><button type="button" class="sym" data-sym="°" title="Insert °">°</button><button type="button" class="sym" data-sym="μ" title="Insert μ">μ</button><button type="button" class="sym" data-sym="π" title="Insert π">π</button><button type="button" class="sym" data-sym="√" title="Insert √">√</button><button type="button" class="sym" data-sym="×" title="Insert ×">×</button><button type="button" class="sym" data-sym="÷" title="Insert ÷">÷</button><button type="button" class="sym" data-sym="²" title="Insert ²">²</button><button type="button" class="sym" data-sym="³" title="Insert ³">³</button><button type="button" class="sym" data-sym="⁻" title="Insert ⁻">⁻</button><button type="button" class="sym" data-sym="∠" title="Insert ∠">∠</button><button type="button" class="sym" data-sym="≈" title="Insert ≈">≈</button><button type="button" class="sym" data-sym="θ" title="Insert θ">θ</button><button type="button" class="sym" data-sym="φ" title="Insert φ">φ</button><button type="button" class="sym" data-sym="Δ" title="Insert Δ">Δ</button><button type="button" class="sym" data-sym="ε" title="Insert ε">ε</button><button type="button" class="sym" data-sym="ρ" title="Insert ρ">ρ</button><button type="button" class="sym" data-sym="λ" title="Insert λ">λ</button><button type="button" class="sym" data-sym="∞" title="Insert ∞">∞</button><span class="small muted">(goes where your cursor is)</span><span class="small muted" style="margin-left:8px">Math:</span><button type="button" class="sym mathsym" data-sym="\$V_{S}\$" title="Subscript: \$V_{S}\$ shows V with a small S below">x<sub>s</sub></button><button type="button" class="sym mathsym" data-sym="\$x^{2}\$" title="Power: \$x^{2}\$, \$10^{-3}\$">x<sup>2</sup></button><button type="button" class="sym mathsym" data-sym="\$\\frac{a}{b}\$" title="Fraction: \$\\frac{a}{b}\$">a⁄b</button><button type="button" class="sym mathsym" data-sym="\$\\sqrt{x}\$" title="Square root: \$\\sqrt{3}\$">√x</button></div>
      <div class="field"><label for="qeFolder">Folder</label><select id="qeFolder">${folderOptions(cache.folders || [], q ? q.folderId : (currentFolder !== 'all' && currentFolder !== 'none' ? currentFolder : null), '<option value="">Not in a folder</option>')}</select></div>
      <div class="field"><label for="qeTopic">Topic <span class="muted">(optional, for filtering and per-topic picking)</span></label><input type="text" id="qeTopic" list="qeTopics" value="${esc(q ? q.topic : '')}">
        <datalist id="qeTopics">${topics.map((t) => `<option value="${esc(t)}">`).join('')}</datalist></div>
      <fieldset><legend>Picture (optional)</legend>
        <div><input type="file" id="qeFile" accept="image/*" aria-label="Upload a picture"></div>
        <div class="row" style="margin-top:6px"><button type="button" class="btn small danger" id="qeNoPic">Remove picture</button></div>
        <div class="field" style="margin-top:8px"><label for="qeUrl">…or a link to a picture</label><input type="text" id="qeUrl" value="${esc(st.imageUrl)}" placeholder="https:// (Dropbox, public Google Drive, or a direct image link)"></div>
        <div class="hint" id="qePicNote">Pictures over 2 MB are shrunk automatically.</div><div id="qePic"></div></fieldset>`, {
      wide: true,
      buttons: [
        ...(q ? [{ label: 'Delete', danger: true, onClick: async () => {
          if (!(await App.confirmBox('Delete question?', 'Delete question ' + q.code + '?', 'Delete', true))) return true;
          await api('/teacher/questions/' + q.id, { delete: true }); toast('Question deleted'); cache.questions = null; route();
        } }] : []),
        { label: 'Cancel' },
        { label: 'Save question', primary: true, onClick: async (ov) => {
          readAnswer(ov);
          let imageId = st.imageId;
          if (st.newImage) imageId = (await api('/teacher/images', { dataUrl: st.newImage })).image.id;
          const url = $('#qeUrl', ov).value.trim();
          const body = { type: st.type, text: $('#qeText', ov).value, points: $('#qePoints', ov).value, code: $('#qeCode', ov).value, topic: $('#qeTopic', ov).value,
            choices: st.choices, answer: st.answer, imageId: url && !st.newImage ? null : imageId, imageUrl: url && !st.newImage ? url : null,
            folderId: $('#qeFolder', ov).value || null };
          if (st.type === 'FIB' && blanksNow() > 1) {
            const bp = Array.from({ length: blanksNow() }, (_, i) => Number(st.blankPts[i]) || 0);
            if (bp.some((x) => x > 0) && !bp.every((x) => x > 0)) throw new Error('Give points to every blank, or leave all the points-per-blank boxes empty.');
            if (bp.every((x) => x > 0)) body.blankPoints = bp;
          }
          await api(q ? '/teacher/questions/' + q.id : '/teacher/questions', body);
          toast('Question saved'); cache.questions = null; route();
        } },
      ],
    });
    const ov = d.el;
    function drawAnswer() {
      const box = $('#qeAnswer', ov);
      $('#qeTextHint', ov).textContent = st.type === 'FIB' ? 'Mark each blank with ____ (3 or more underscores), e.g. "The unit of resistance is the ____." Several blanks are fine: "V = ____ V and I = ____ A".' : '';
      if (st.type === 'MC') {
        box.innerHTML = '<label>Choices <span class="muted">(select the correct one)</span></label><div id="chs"></div><button type="button" class="btn small" id="addCh">+ Add choice</button>';
        const chs = $('#chs', ov);
        chs.innerHTML = st.choices.map((c, i) => `<div class="choice-row"><input type="radio" name="correct" value="${i}"${i === st.correct ? ' checked' : ''} aria-label="Correct answer ${String.fromCharCode(65 + i)}">
          <span class="letter">${String.fromCharCode(65 + i)}.</span><input type="text" data-ch="${i}" value="${esc(c)}" aria-label="Choice ${String.fromCharCode(65 + i)}">
          <button type="button" class="btn small" data-del="${i}" aria-label="Remove choice"${st.choices.length <= 2 ? ' disabled' : ''}>✕</button></div>`).join('');
        $$('[data-ch]', chs).forEach((inp) => inp.oninput = () => { st.choices[+inp.dataset.ch] = inp.value; });
        $$('input[name=correct]', chs).forEach((r) => r.onchange = () => { st.correct = +r.value; });
        $$('[data-del]', chs).forEach((b) => b.onclick = () => { const i = +b.dataset.del; st.choices.splice(i, 1); if (st.correct >= st.choices.length) st.correct = 0; drawAnswer(); });
        $('#addCh', ov).onclick = () => { if (st.choices.length < 10) { st.choices.push(''); drawAnswer(); } };
        $('#addCh', ov).disabled = st.choices.length >= 10;
      } else if (st.type === 'TF') {
        const v = q && q.type === 'TF' ? String(q.answer).toUpperCase() : 'TRUE';
        box.innerHTML = `<label>Correct answer</label><div class="row" style="margin-bottom:12px"><label class="check"><input type="radio" name="tf" value="TRUE"${v === 'TRUE' ? ' checked' : ''}> True</label>
          <label class="check"><input type="radio" name="tf" value="FALSE"${v === 'FALSE' ? ' checked' : ''}> False</label></div>`;
      } else if (st.type === 'FIB' && blanksNow() > 1) {
        // several blanks: one box per blank (saved as "answers 1 ; answers 2 ; …")
        const n = blanksNow();
        if (st.fibParts === undefined) st.fibParts = q && q.type === 'FIB' ? String(q.answer).split(';').map((x) => x.trim()) : [];
        box.innerHTML = `<label>Accepted answers for each blank</label>${Array.from({ length: n }, (_, i) => `<div class="row fibrow" style="gap:6px;align-items:center;margin-bottom:6px">
            <label for="qeFib${i}" style="margin:0;min-width:64px">Blank ${i + 1}</label><input type="text" id="qeFib${i}" data-fibn="${i}" value="${esc(st.fibParts[i] || '')}" style="flex:1" placeholder="e.g. 120 ± 1% V   or   ohm | ohms">
            <input type="number" min="0" step="any" data-fibpts="${i}" value="${st.blankPts[i] || ''}" style="width:78px" placeholder="pts" aria-label="Points for blank ${i + 1}" title="Points for this blank (optional)"></div>`).join('')}
          <div class="hint">Within a blank: several accepted answers with |, number ranges like <b>122.5 ± 1%</b>.<br>
            <b>Points per blank</b> (optional, e.g. 2, 2 and 6): fill in every box and the question's points become their total. Empty: each blank is worth an equal share (here ${n} blanks).</div>`;
        $$('[data-fibn]', box).forEach((inp) => inp.oninput = () => { st.fibParts[+inp.dataset.fibn] = inp.value; });
        const sumPts = () => {
          const v = Array.from({ length: n }, (_, i) => Number(st.blankPts[i]) || 0);
          if (v.every((x) => x > 0)) $('#qePoints', ov).value = Math.round(v.reduce((s, x) => s + x, 0) * 100) / 100;
        };
        $$('[data-fibpts]', box).forEach((inp) => inp.oninput = () => { st.blankPts[+inp.dataset.fibpts] = inp.value; sumPts(); });
      } else if (st.type === 'FIB') {
        box.innerHTML = `<div class="field"><label for="qeFib">Accepted answers</label><input type="text" id="qeFib" value="${esc(q && q.type === 'FIB' ? q.answer : '')}" placeholder="e.g. ohm | ohms | Ω   or   122.5 ± 1% V">
          <div class="hint">Separate several accepted answers with |. Capital letters and extra spaces are ignored.<br>
          Numbers: <b>122.1-122.9 V</b> (a range), <b>122.5 ± 0.4 V</b> or <b>122.5 ± 1% V</b> (type <b>+-</b> if ± is hard to type: it works the same). Any number inside counts; the unit is optional.
          Close spellings, numbers just outside, and a different unit are flagged in Results for you to decide.</div></div>`;
      } else {
        box.innerHTML = `<div class="field"><label for="qeModel">Model answer <span class="muted">(optional, only you see it)</span></label><textarea id="qeModel" rows="3">${esc(q && q.type === 'ESSAY' ? q.answer : '')}</textarea>
          <div class="hint">Essays are graded by you in Results.</div></div>`;
      }
    }
    function readAnswer(o) {
      if (st.type === 'MC') { st.answer = String.fromCharCode(65 + st.correct); }
      else if (st.type === 'TF') { const r = $('input[name=tf]:checked', o); st.answer = r ? r.value : ''; }
      else if (st.type === 'FIB' && blanksNow() > 1) st.answer = Array.from({ length: blanksNow() }, (_, i) => (st.fibParts[i] || '').trim()).join(' ; ');
      else if (st.type === 'FIB') st.answer = $('#qeFib', o).value;
      else st.answer = $('#qeModel', o).value;
    }
    function drawPic() {
      const src = st.newImage || (st.imageId ? '/api/teacher/images/' + st.imageId : '') || ($('#qeUrl', ov).value.trim() || '');
      $('#qePic', ov).innerHTML = src ? `<img class="imgprev" alt="Question picture" src="${esc(src)}">` : '';
    }
    $('#qeType', ov).onchange = (e) => { st.type = e.target.value; drawAnswer(); drawPreview(); };
    // "How students will see it": shown when the question has math or several blanks
    function drawPreview() {
      const pv = $('#qePreview', ov), t = $('#qeText', ov).value;
      if (!window.EWQ) return;
      const multi = st.type === 'FIB' && blanksNow() > 1, mcMath = st.type === 'MC' && st.choices.some((c) => EWQ.hasMath(c));
      if (!EWQ.hasMath(t) && !multi && !mcMath) { pv.hidden = true; pv.textContent = ''; return; }
      pv.hidden = false;
      pv.innerHTML = '<div class="small muted" style="margin-bottom:6px">How students will see it:</div>';
      const bl = multi ? EWQ.blankLinesEl(t, [], null, { idPrefix: 'qp' }) : null;
      const p = document.createElement('p'); p.className = 'qp-text';
      EWQ.setText(p, bl ? bl.stem : t.replace(/_{3,}/g, '______'));
      if (!bl || bl.stem) pv.appendChild(p);
      if (bl) pv.appendChild(bl.el);
      if (st.type === 'MC') {
        const ul = document.createElement('ul'); ul.className = 'qp-choices';
        st.choices.forEach((c, i) => { const li = document.createElement('li'); li.textContent = String.fromCharCode(65 + i) + '. '; const sp = document.createElement('span'); EWQ.setText(sp, c); li.appendChild(sp); ul.appendChild(li); });
        pv.appendChild(ul);
      }
    }
    ov.addEventListener('input', (e) => { if (e.target.matches('#qeText, #chs input[type=text]')) drawPreview(); });
    // the answer boxes follow the number of blanks typed in the question
    function blanksNow() { return ($('#qeText', ov).value.match(/_{3,}/g) || []).length; }
    let lastBlanks = blanksNow();
    $('#qeText', ov).addEventListener('input', () => {
      const n = blanksNow();
      if (st.type !== 'FIB' || n === lastBlanks) return;
      if (lastBlanks <= 1 && n > 1 && $('#qeFib', ov)) st.fibParts = [$('#qeFib', ov).value.trim()];
      const keep = n <= 1 && lastBlanks > 1 ? (st.fibParts || [])[0] || '' : null;
      lastBlanks = n;
      drawAnswer();
      if (keep !== null && $('#qeFib', ov)) $('#qeFib', ov).value = keep;
    });
    // Symbol buttons insert into the text box last used (question, choices, accepted answers or model answer).
    let symTarget = null;
    ov.addEventListener('focusin', (e) => { if (e.target.matches('#qeText, #qeFib, [data-fibn], #qeModel, #chs input[type=text]')) symTarget = e.target; });
    $$('#qeSyms .sym', ov).forEach((b) => {
      b.onmousedown = (e) => e.preventDefault(); // keep the cursor in the text box
      b.onclick = () => {
        let t = symTarget && symTarget.isConnected ? symTarget : null;
        if (!t) t = $('#qeFib', ov) || $('[data-fibn]', ov) || $('#qeText', ov);
        const a = t.selectionStart ?? t.value.length, z = t.selectionEnd ?? t.value.length;
        t.setRangeText(b.dataset.sym, a, z, 'end');
        t.dispatchEvent(new Event('input', { bubbles: true }));
        t.focus(); symTarget = t;
      };
    });
    const picDrop = App.dropZone($('#qeFile', ov), { text: 'Drag a picture here', hint: 'You can also paste a screenshot here with Ctrl+V.', paste: true });
    $('#qeFile', ov).onchange = async (e) => {
      const f = e.target.files[0]; if (!f) return;
      try { const r = await App.pictureToDataUrl(f); st.newImage = r.dataUrl; $('#qePicNote', ov).textContent = r.note; $('#qeUrl', ov).value = ''; drawPic(); }
      catch (err) { toast(err.message, true); }
    };
    $('#qeUrl', ov).oninput = () => { st.newImage = null; st.imageId = null; drawPic(); };
    $('#qeNoPic', ov).onclick = () => { st.newImage = null; st.imageId = null; $('#qeUrl', ov).value = ''; picDrop.clear(); drawPic(); };
    drawAnswer(); drawPic(); drawPreview();
  }
  function mcIndex(q) {
    const a = String(q.answer).trim();
    if (/^[A-Za-z]$/.test(a)) return a.toUpperCase().charCodeAt(0) - 65;
    return q.choices.findIndex((c) => c.trim().toLowerCase() === a.toLowerCase());
  }

  /** How to write a CSV for Import (shown on the Question bank page and in the Import window). */
  const CSV_HELP = `<div class="csvhelp">
      <p>Make the questions in <b>Excel</b> or <b>Google Sheets</b>, one question per row, with these column names in the <b>first row</b>.
        Then save as CSV: Excel <b>File → Save As → CSV UTF-8</b>; Google Sheets <b>File → Download → Comma-separated values</b>.
        Easiest: <a href="/assets/sample-questions.csv" download="sample-questions.csv">download the sample</a> and replace its rows.</p>
      <div class="tablewrap"><table class="list"><thead><tr><th>Column</th><th>What to put</th><th>Example</th></tr></thead><tbody>
        <tr><td><b>Type</b> *</td><td><b>MC</b> multiple choice, <b>TF</b> true/false, <b>FIB</b> fill in the blank, <b>ESSAY</b></td><td>MC</td></tr>
        <tr><td><b>Question</b> *</td><td>The question text. For FIB, type <b>____</b> (4 underscores) where the blank goes. Several blanks are fine. Math between dollar signs: <b>\$V_S\$</b>, <b>\$10^{-3}\$</b>, <b>\$\\Omega\$</b>.</td><td>V = I × ____<br>V = ____ V and I = ____ A</td></tr>
        <tr><td><b>Choices</b></td><td>MC only: the choices separated by <b>|</b> (the key above Enter, with Shift)</td><td>Volt | Ohm | Ampere | Watt</td></tr>
        <tr><td><b>Answer</b> *</td><td>MC: the <b>letter</b> of the correct choice (A, B, C…)<br>TF: <b>TRUE</b> or <b>FALSE</b><br>FIB: accepted answers separated by <b>|</b> (capital letters don't matter); for numbers a range: <b>122.1-122.9 V</b>, <b>122.5 ± 1%</b>; several blanks: the answers for each blank in order, separated by <b>;</b> (each blank is worth an equal share of the points, unless Points gives one per blank)<br>ESSAY: optional guide answer for you</td><td>B<br>TRUE<br>R | resistance<br>120 ± 1% ; 5 ± 1%<br>(optional)</td></tr>
        <tr><td><b>Points</b></td><td>Points for the question. Empty = 1. FIB with several blanks: points per blank separated by <b>;</b></td><td>2<br>2 ; 2 ; 6</td></tr>
        <tr><td><b>Topic</b></td><td>Optional. Used for filtering and for picking random questions per topic</td><td>Circuits</td></tr>
        <tr><td><b>Folder</b></td><td>Optional. Folder path; folders are created if they don't exist</td><td>EEE 150/Midterm</td></tr>
        <tr><td><b>Image</b></td><td>Optional. A picture link starting with https:// (Google Drive links must be shared publicly). Or add pictures later in the question editor.</td><td>https://…</td></tr>
        <tr><td><b>QuestionID</b></td><td>Optional. Your own code. Importing a row with an ID you already have <b>updates</b> that question instead of adding a copy.</td><td>Q-001</td></tr>
      </tbody></table></div>
      <p class="small muted" style="margin:8px 0 0">* required. Column order doesn't matter. Commas inside a question are fine: Excel and Google Sheets handle them when saving as CSV.
        Rows with a problem are listed after importing, and the other rows are still added.</p></div>`;

  function importDialog() {
    dialog('Import questions from CSV', `<p style="margin-top:0">Choose a CSV file with columns <b>Type, Question, Choices, Answer</b> (and optionally Points, Topic, Folder, Image, QuestionID).
      <a href="/assets/sample-questions.csv" download="sample-questions.csv">Download a sample CSV</a></p>
      <details class="csvdetails"><summary>Show the CSV format</summary>${CSV_HELP}</details>
      <div class="field"><label for="csvFolder">Put imported questions in</label><select id="csvFolder">${folderOptions(cache.folders || [], currentFolder !== 'all' && currentFolder !== 'none' ? currentFolder : null, '<option value="">Not in a folder</option>')}</select></div>
      <input type="file" id="csvFile" accept=".csv,text/csv" multiple aria-label="CSV file"><div id="csvOut" style="margin-top:12px"></div>`, {
      buttons: [{ label: 'Close' }, { label: 'Import', primary: true, onClick: async (ov) => {
        const files = Array.from($('#csvFile', ov).files || []);
        if (!files.length) throw new Error('Drop a CSV file in the box (or click it to choose one) first.');
        const out = [];
        for (const f of files) {
          const r = await api('/teacher/questions/import', { csv: await f.text(), folderId: $('#csvFolder', ov).value || null });
          out.push(`<div class="note ${r.errors.length ? 'warn' : 'ok'}" style="margin-bottom:6px">${files.length > 1 ? '<b>' + esc(f.name) + ':</b> ' : ''}${r.created} added, ${r.updated} updated.${r.errors.length ? '<br>' + r.errors.map(esc).join('<br>') : ''}</div>`);
        }
        $('#csvOut', ov).innerHTML = out.join('');
        cache.questions = null;
        if (location.hash === '#questions') viewQuestions();
        return true;
      } }],
    });
    App.dropZone($('#csvFile', $$('.overlay').pop()), { text: 'Drag your CSV file(s) here', hint: 'Several files at once are fine.' });
  }

  // ───────── Exams list ─────────
  function examStatus(x) {
    const now = Date.now();
    if (!x.published) return '<span class="tag grey">Draft</span>';
    if (x.start_at && new Date(x.start_at) > now) return '<span class="tag">Scheduled</span>';
    if (x.end_at && new Date(x.end_at) < now) return '<span class="tag warn">Closed</span>';
    return '<span class="tag ok">Open</span>';
  }
  function examStatusKey(x) {
    const now = Date.now();
    if (!x.published) return 'draft';
    if (x.start_at && new Date(x.start_at) > now) return 'scheduled';
    if (x.end_at && new Date(x.end_at) < now) return 'closed';
    return 'open';
  }
  async function viewExams() {
    const r = await api('/teacher/exams');
    const active = r.exams.filter((x) => !x.archived), archived = r.exams.filter((x) => x.archived);
    const closed = active.filter((x) => x.end_at && new Date(x.end_at) < Date.now());
    // Group by course (the class name; sections of the same course share a group). Folded groups and the choice are remembered.
    const pref = (k, d) => { try { const v = localStorage.getItem(k); return v === null ? d : JSON.parse(v); } catch (e) { return d; } };
    const setPref = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { /* ignore */ } };
    const grouped = pref('examsGrouped', true), folded = new Set(pref('examsFolded', []));
    const courseKey = (x) => String(x.class_name || '').toUpperCase().replace(/[\s_-]+/g, '');
    const row = (x) => `<tr data-group="${esc(courseKey(x))}"${grouped && folded.has(courseKey(x)) ? ' hidden' : ''}>
        <td data-label="Exam"><a href="#exam/${x.id}" class="examname"><b>${esc(x.title)}</b></a>${x.paper_mode === 'true' ? ' <span class="tag" title="Printed papers; students key in their answers">📝 Paper</span>' : ''}${x.shared_by ? ' <span class="tag" title="Shared with you by ' + esc(x.shared_by) + '">👥 from ' + esc(x.shared_by) + '</span>' : x.shared_count ? ' <span class="tag" title="Accepted by other teachers">👥 shared with ' + x.shared_count + '</span>' : ''}
          <div class="small">${esc(x.class_name)}${x.class_section ? ' <span class="muted">— ' + esc(x.class_section) + '</span>' : ''}</div>
          <div class="small muted">${x.question_count} question${x.question_count === 1 ? '' : 's'}${x.time_limit_min ? ' · ' + x.time_limit_min + ' min' : ''}</div></td>
        <td data-label="When" class="small"><div class="nowrap"><span class="muted">Opens</span> ${esc(App.fmtDate(x.start_at)) || 'now'}</div>
          <div class="nowrap"><span class="muted">Closes</span> ${esc(App.fmtDate(x.end_at)) || '—'}</div></td>
        <td data-label="Status">${examStatus(x)}<div class="small" style="margin-top:4px"><b>${x.submitted_count}</b> submitted${x.attempt_count > x.submitted_count ? '<span class="muted"> · ' + (x.attempt_count - x.submitted_count) + ' not finished</span>' : ''}</div></td>
        <td class="actions"><div class="actgrid"><a class="btn small primary" href="#results/${x.id}">Results</a>${x.archived
          ? `<button type="button" class="btn small" data-restore="${x.id}" title="Move back to the active list">Restore</button><a class="btn small" href="/preview?id=${x.id}" target="_blank" rel="noopener">Preview</a><a class="btn small" href="#exam/${x.id}">Edit</a>`
          : `<a class="btn small" href="#exam/${x.id}">Edit</a><button type="button" class="btn small" data-copylink="${x.id}" title="Copy the link students open to take this exam (e.g. for Google Classroom)">Copy link</button><a class="btn small" href="/preview?id=${x.id}" target="_blank" rel="noopener">Preview</a>
             <button type="button" class="btn small ghost span2" data-archive="${x.id}" data-open="${x.published && !(x.end_at && new Date(x.end_at) < Date.now()) ? 1 : 0}" title="Move to the Archived list (nothing is deleted)">Archive</button>`}</div></td></tr>`;
    const rows = (list) => {
      if (!grouped) return list.map(row).join('');
      const groups = [];
      list.forEach((x) => { const k = courseKey(x); let g = groups.find((y) => y.key === k); if (!g) groups.push(g = { key: k, name: x.class_name, items: [] }); g.items.push(x); });
      return groups.map((g) => {
        const open = g.items.filter((x) => examStatusKey(x) === 'open').length;
        return `<tr class="grouprow" data-fold="${esc(g.key)}"><td colspan="4"><button type="button" class="groupbtn" aria-expanded="${folded.has(g.key) ? 'false' : 'true'}">
          <span class="caret">${folded.has(g.key) ? '▸' : '▾'}</span> 📚 <b>${esc(g.name)}</b> <span class="muted">· ${g.items.length} exam${g.items.length === 1 ? '' : 's'}${open ? ' · <span class="groupopen">' + open + ' open now</span>' : ''}</span></button></td></tr>` +
          g.items.map(row).join('');
      }).join('');
    };
    const table = (list, empty, id) => `<div class="tablewrap examscroll" id="${id}"><table class="list exams${grouped ? ' grouped' : ''}"><thead><tr><th>Exam</th><th>When</th><th>Status</th><th></th></tr></thead><tbody>
      ${list.length ? rows(list) : '<tr><td colspan="4"><div class="empty">' + empty + '</div></td></tr>'}</tbody></table></div>`;
    view.innerHTML = `<div class="stack"><div class="panel"><div class="hd"><h2>Exams <span class="muted small">(${active.length})</span></h2>
        <div class="toolbar"><label class="check small" style="margin:0" title="Show the exams under each course (class name)"><input type="checkbox" id="groupCourses"${grouped ? ' checked' : ''}> Group by course</label>${closed.length ? `<button type="button" class="btn" id="archiveClosed" title="Move every exam that has closed to the Archived list">Archive closed exams (${closed.length})</button>` : ''}<a class="btn primary" href="#exam/new">+ New exam</a></div></div>
      ${table(active, archived.length ? 'No active exams. Create one, or restore one from the Archived list below.' : 'No exams yet. Add questions to your bank, then create an exam.', 'activeExams')}</div>
      <details class="panel archivepanel" id="archivedPanel"${archived.length ? '' : ' hidden'}><summary class="hd"><h3>Archived <span class="muted small">(${archived.length})</span></h3><span class="small muted">Past exams you put away. Results are kept; students still see their own scores.</span></summary>
      ${table(archived, 'Nothing archived.', 'archivedExams')}</details></div>`;
    $$('[data-copylink]').forEach((btn) => { btn.onclick = () => App.copyText(location.origin + '/exam?id=' + btn.dataset.copylink); });
    $('#groupCourses').onchange = (e) => { setPref('examsGrouped', e.target.checked); viewExams(); };
    $$('.grouprow').forEach((tr) => tr.querySelector('.groupbtn').onclick = () => {
      const k = tr.dataset.fold, fold = !folded.has(k);
      if (fold) folded.add(k); else folded.delete(k);
      setPref('examsFolded', Array.from(folded));
      tr.closest('tbody').querySelectorAll('tr[data-group]').forEach((r2) => { if (r2.dataset.group === k) r2.hidden = fold; });
      tr.querySelector('.caret').textContent = fold ? '▸' : '▾';
      tr.querySelector('.groupbtn').setAttribute('aria-expanded', String(!fold));
    });
    $$('[data-archive]').forEach((btn) => { btn.onclick = async () => {
      const ex = r.exams.find((e) => e.id === btn.dataset.archive) || {}, n = ex.snapshot_count || 0;
      const sn = n ? ' Its ' + n + ' camera snapshot' + (n === 1 ? ' is' : 's are') + ' permanently deleted; results are kept.' : '';
      if (btn.dataset.open === '1' && !(await App.confirmBox('Archive an open exam?', 'This exam is still open or scheduled. Students can still take it; it only moves to your Archived list.' + sn, 'Archive'))) return;
      if (btn.dataset.open !== '1' && n && !(await App.confirmBox('Archive this exam?', 'It moves to your Archived list.' + sn, 'Archive'))) return;
      const res = await api('/teacher/exams/' + btn.dataset.archive, { archive: true });
      toast('Moved to Archived' + (res.deletedSnapshots ? '; ' + res.deletedSnapshots + ' snapshot' + (res.deletedSnapshots === 1 ? '' : 's') + ' deleted' : '')); viewExams();
    }; });
    $$('[data-restore]').forEach((btn) => { btn.onclick = async () => { await api('/teacher/exams/' + btn.dataset.restore, { archive: false }); toast('Moved back to Exams'); viewExams(); }; });
    if ($('#archiveClosed')) $('#archiveClosed').onclick = async () => {
      const n = closed.length;
      const sn = closed.reduce((s, e) => s + (e.snapshot_count || 0), 0);
      if (!(await App.confirmBox('Archive closed exams?', 'Move ' + n + ' closed exam' + (n === 1 ? '' : 's') + ' to the Archived list? Results are kept, and you can restore them any time.' +
        (sn ? ' Their ' + sn + ' camera snapshot' + (sn === 1 ? ' is' : 's are') + ' permanently deleted.' : ''), 'Archive'))) return;
      const res = await api('/teacher/exams-archive-closed', {});
      toast(res.archived + ' exam' + (res.archived === 1 ? '' : 's') + ' archived' + (res.deletedSnapshots ? '; ' + res.deletedSnapshots + ' snapshots deleted' : '')); viewExams();
    };
  }

  // ───────── Exam editor ─────────
  async function viewExamEditor(id) {
    const [classes, qs, folders, fresh] = await Promise.all([getClasses(true), getQuestions(true), getFolders(), api('/auth/me')]);
    me = fresh; renderMe(); // up-to-date credits for the cost line (the admin may have added some meanwhile)
    const x = id && id !== 'new' ? (await api('/teacher/exams/' + id)).exam : null;
    if (x && x.shared_from) return viewSharedExam(x, classes); // shared with me: only the class, times, password and publishing
    if (!classes.filter((c) => !c.archived).length && !x) {
      view.innerHTML = '<div class="note warn">Create a class first: exams are given to a class. <a href="#classes">Go to Classes</a></div>';
      return;
    }
    const o = Object.assign({ blurGraceSeconds: 0, requireMonitorCheck: true, blockCopyPaste: true, submitGraceSeconds: 60, faceGraceSeconds: 3, phoneDetection: true,
      openCountdown: true, timeWarnings: [5, 1], reconnectSeconds: 60, maxReconnects: 3 }, x ? x.options : {});
    const sel = new Set(x ? x.question_ids : []);
    const order = x ? x.question_ids.slice() : [];
    const topicPick = {}, topicType = {}; (x ? x.topic_counts : []).forEach((t) => { topicPick[t.topic] = t.count; if (t.type) topicType[t.topic] = t.type; });
    // Combine the parts of a topic ("Long Lines P1", "Long Lines P2" → "Long Lines"); same rule as topicBase() in src/exam-core.js
    const topicBase = (t) => String(t || '').replace(/(^|[\s\-–—:(,/])(?:p|part|pt)\.?\s*\d+[a-z]?\)?(?=$|[\s\-–—:),/])/gi, ' ')
      .replace(/[\s\-–—:(),/]+$/g, '').replace(/^[\s\-–—:(),/]+/g, '').replace(/\(\s*\)/g, '').replace(/\s+/g, ' ').replace(/\s+([:,])/g, '$1').trim() || String(t || '').trim();
    const storedTc = x ? x.topic_counts || [] : [];
    let combineParts = storedTc.length ? storedTc.some((t) => t.group) : true;
    const typePick = {}; ((x && x.options && x.options.typePicks) || []).forEach((t) => { typePick[t.type] = t.count; });
    const net = o.paperMode ? 'PAPER' : o.offlineMode ? 'OFFLINE' : o.keepGoingOffline === false ? 'STRICT' : 'ONLINE';
    const pr0 = (x && x.options && x.options.pointsRule) || {};
    const pr = { mode: pr0.mode || 'OFF', all: pr0.all || 1, byType: Object.assign({}, pr0.byType), byTopic: Object.assign({}, pr0.byTopic) };
    const TYPE_LONG = { MC: 'Multiple choice', TF: 'True/false', FIB: 'Fill in the blank', ESSAY: 'Essay' };
    // Parts by question type (Part I, Part II …); numbering restarts in each part
    const PARTS_DEFAULT = [{ title: 'Part I – Multiple choice and true/false', instructions: '', types: ['MC', 'TF'] },
      { title: 'Part II – Fill in the blank', instructions: '', types: ['FIB'] }, { title: 'Part III – Essay', instructions: '', types: ['ESSAY'] }];
    let parts = ((x && x.options && x.options.parts) || []).map((p) => ({ title: p.title, instructions: p.instructions || '', types: [...p.types], topics: [...(p.topics || [])], bonus: !!p.bonus }));
    const topics = [...new Set(qs.map((q) => q.topic).filter(Boolean))].sort();
    const v = (k, d) => (x && x[k] !== null && x[k] !== undefined ? x[k] : d);
    const opt = (val, cur, label) => `<option value="${val}"${val === cur ? ' selected' : ''}>${label}</option>`;

    view.innerHTML = `<div class="row" style="justify-content:space-between;margin-bottom:12px"><h1 style="margin:0">${x ? 'Edit exam' : 'New exam'}</h1>
      <div class="row">${x ? `<button type="button" class="btn primary" id="previewBtn" title="Save, then try the exam as a student would">👁 Preview</button><button type="button" class="btn" id="copyExamLink" title="Copy the link students open to take this exam (e.g. for Google Classroom)">🔗 Copy link</button><a class="btn" href="#results/${x.id}">Results</a><button type="button" class="btn" id="shareBtn" title="Send this exam to other teachers of your team (e.g. the other sections of a departmental exam)">👥 Share with teachers</button><button type="button" class="btn" id="dupBtn">Duplicate</button><button type="button" class="btn danger" id="delBtn">Delete</button>` : ''}</div></div>
      ${x ? `<div class="note ${x.published ? 'ok' : 'info'}" style="margin-bottom:12px">${x.published ? 'Published: students in the class can see this exam.' : 'Draft: students cannot see this exam until you publish it.'}</div>` : ''}
      <div class="editor"><div class="panel"><div class="bd">
        <div class="field"><label for="eClass">Class</label><select id="eClass">${classes.filter((c) => !c.archived || (x && x.class_id === c.id)).map((c) => opt(c.id, v('class_id', ''), esc(c.name + (c.section ? ' — ' + c.section : '')))).join('')}</select></div>
        <div class="field"><label for="eTitle">Title</label><input type="text" id="eTitle" value="${esc(v('title', ''))}" placeholder="e.g. EEE 150 Midterm Exam"></div>
        <div class="field"><label for="eInstr">Instructions for students</label><textarea id="eInstr" rows="3">${esc(v('instructions', ''))}</textarea></div>
        <fieldset><legend>When</legend>
          <div class="field"><label for="eStart">Opens</label><input type="datetime-local" id="eStart" value="${App.toLocalInput(v('start_at', null))}"></div>
          <div class="field"><label for="eEnd">Closes</label><input type="datetime-local" id="eEnd" value="${App.toLocalInput(v('end_at', null))}"></div>
          <div class="field" data-online><label for="eLimit">Time limit (minutes, 0 = until it closes)</label><input type="number" id="eLimit" min="0" value="${v('time_limit_min', 60)}"></div>
          <div class="field" data-online><label for="ePass">Exam password <span class="muted">(optional)</span></label><input type="text" id="ePass" value="${esc(v('password', '') || '')}" autocomplete="off">
            <div class="hint">If set, students must type it to start, e.g. announce it in the room.</div></div>
          <div class="hint" data-paper hidden>Printed papers: keying in the answers works only between these times. Set <b>Opens</b> to the start of the exam (or when you collect the papers), so no one can see the questions on the key-in page early. No time limit or password is needed: the exam is on paper, in the room.</div></fieldset>
        <fieldset><legend>Questions</legend>
          <div class="field"><label for="ePick">Questions per student (0 = all selected)</label><input type="number" id="ePick" min="0" value="${v('pick_count', 0)}">
            <div class="hint">e.g. select 50 and enter 10: each student gets a different random 10.</div></div>
          <label>Or pick per topic <span class="muted">(replaces the number above; choose a type to take only that type from the topic)</span></label><div id="topicPicks" class="fit-table small muted"></div>
          <label style="margin-top:10px">And/or pick per question type <span class="muted">(from the questions not already picked by topic, e.g. 10 of 30 multiple choice)</span></label><div id="typePicks" class="fit-table small muted"></div>
          <div class="field" style="margin-top:10px"><label class="check" style="margin:0"><input type="checkbox" id="eParts"${parts.length ? ' checked' : ''}> <b>Divide into parts</b> by question type <span class="muted">(e.g. Part I multiple choice and true/false, Part II fill in the blank, Part III essay)</span></label>
            <div id="partsBox" class="partsbox"${parts.length ? '' : ' hidden'}></div>
            <div class="hint" id="partsHint"${parts.length ? '' : ' hidden'}>Students see each part's title and instructions above its first question. Numbering restarts in each part; "Shuffle question order" shuffles inside each part only. A question type not ticked in any part goes in the last part. Results show a score per part.</div></div>
          <div class="field" style="margin-top:10px"><label for="ePtsMode">Points <span class="muted">(optional)</span></label>
            <select id="ePtsMode">${opt('OFF', pr.mode, "Use each question's points from the bank")}${opt('ALL', pr.mode, 'Same points for every question')}${opt('TYPE', pr.mode, 'Set points per question type')}${opt('TOPIC', pr.mode, 'Set points per topic')}</select>
            <div id="ptsBox" class="fit-table small"></div>
            <div class="hint">For this exam only; your question bank is not changed. Use it so every student has the same total. Results already submitted keep their points.</div></div>
          <label class="check"><input type="checkbox" id="eShufQ"${v('shuffle_q', true) ? ' checked' : ''}> Shuffle question order</label>
          <label class="check"><input type="checkbox" id="eShufC"${v('shuffle_c', true) ? ' checked' : ''}> Shuffle multiple-choice options</label>
          <label class="check"><input type="checkbox" id="eScore"${v('show_score', true) ? ' checked' : ''}> Show score to students after submitting</label>
          <label class="check" style="margin-left:24px"><input type="checkbox" id="oRank"${o.showRank !== false ? ' checked' : ''}> Also show their rank and the class statistics (e.g. Rank 3/35, mean, median)</label>
          <label class="check" style="margin-left:24px"><input type="checkbox" id="oBreakdown"${o.showBreakdown !== false ? ' checked' : ''}> Also show the points they got on each question <span class="muted">(e.g. Part II No. 1: 6 / 10; the questions and the correct answers are not shown)</span></label></fieldset>
        <fieldset data-online><legend>How questions are shown</legend>
          <select id="eMode">${opt('ALL', v('display_mode', 'ALL'), 'All on one page (scroll)')}${opt('ONE', v('display_mode', 'ALL'), 'One question at a time')}</select>
          <label class="check"><input type="checkbox" id="eBack"${v('allow_back', true) ? ' checked' : ''}> Allow going back to previous questions</label>
          <div class="field"><label for="eQsec">Time limit per question (seconds, 0 = none)</label><input type="number" id="eQsec" min="0" value="${v('question_seconds', 0)}"></div></fieldset>
        <fieldset><legend>Internet where students take the exam</legend>
          <div class="netchoice">
            <label class="netopt"><input type="radio" name="eNet" value="ONLINE"${net === 'ONLINE' ? ' checked' : ''}> <span><b>Good or unstable internet</b> <span class="muted">(recommended)</span>
              <span class="hint">Students take it online. If the internet drops, the exam keeps going and the answers are sent when it is back.</span></span></label>
            <label class="netopt"><input type="radio" name="eNet" value="OFFLINE"${net === 'OFFLINE' ? ' checked' : ''}> <span><b>No internet, or very weak</b>: offline exam
              <span class="hint">Students download it before, with internet. In the room you give the password. They hand in with a receipt code: online later, or by QR code.</span></span></label>
            <label class="netopt"><input type="radio" name="eNet" value="STRICT"${net === 'STRICT' ? ' checked' : ''}> <span><b>Must stay online</b>
              <span class="hint">Void the exam if a student is offline longer than the reconnect window (Advanced settings).</span></span></label>
            <label class="netopt"><input type="radio" name="eNet" value="PAPER"${net === 'PAPER' ? ' checked' : ''}> <span><b>📝 Printed papers</b>: pen and paper, then key in the answers
              <span class="hint">Each student gets their own printed paper with a code (Results → Papers). When done, they key in their answers on a laptop with that code: no camera checks, just a photo (and, if you like, a time limit).</span></span></label>
          </div>
          <div id="paperMore" class="offlinebox"${net === 'PAPER' ? '' : ' hidden'}>
            <div class="field"><label for="oFormat">Paper format</label><select id="oFormat">
              <option value="standard"${o.paperFormat !== 'compact' ? ' selected' : ''}>Standard: a cover page (instructions, score box), then the questions</option>
              <option value="compact"${o.paperFormat === 'compact' ? ' selected' : ''}>Compact, saves paper: no cover page, smaller print, questions start on page 1</option></select>
              <div class="hint">Compact suits short quizzes: the name, code and score are in a small box at the top of page 1, and short choices go side by side.</div></div>
            <div class="grid2">
              <div class="field"><label for="oWork">Space under each problem <span class="muted">(questions with 2+ blanks)</span></label><select id="oWork">${opt('none', o.paperWorkSpace || 'half', 'None')}${opt('quarter', o.paperWorkSpace || 'half', 'A quarter page')}${opt('half', o.paperWorkSpace || 'half', 'Half a page')}${opt('full', o.paperWorkSpace || 'half', 'A full page')}</select></div>
              <div class="field"><label for="oEssay">Lines for each essay</label><select id="oEssay">${opt('quarter', o.paperEssaySpace || 'half', 'A quarter page')}${opt('half', o.paperEssaySpace || 'half', 'Half a page')}${opt('full', o.paperEssaySpace || 'half', 'A full page')}</select></div></div>
            <div class="field"><label for="oSets">Papers</label><select id="oSets">
              <option value="0"${!o.paperSets ? ' selected' : ''}>Every student gets a different paper (from the random set and topic picks)</option>
              ${[2, 3, 4, 5, 6, 8, 10].map((n) => `<option value="${n}"${o.paperSets === n ? ' selected' : ''}>${n} sets (Set A${n > 2 ? '–' : ', '}${String.fromCharCode(64 + n)}), given out at random</option>`).join('')}</select>
              <div class="hint">With sets, every student with Set A has the same paper (questions, order and choice letters), and you get an answer key per set for checking by hand. Each student still has their own code. Students sitting side by side get different sets only by chance, so seat them by set if you like (the class list shows each student's set).</div>
              <label class="check"><input type="checkbox" id="oHideSet"${o.paperHideSet ? ' checked' : ''}> <span>Hide the set from students <span class="muted">(not printed on the papers or the class list, not shown when keying in; only you see it, in the Papers panel, the CSV class list and the answer keys)</span></span></label></div>
            <label class="check"><input type="checkbox" id="oTwoSided"${o.paperTwoSided ? ' checked' : ''}> <span>I'll print on both sides of the paper <span class="muted">(the back of the cover page is left blank, so no question shows before the start)</span></span></label>
            <label class="check"><input type="checkbox" id="oPhoto"${o.paperPhoto !== false ? ' checked' : ''}> Take a photo of each student when they key in (so no one keys in for someone else)</label>
            <label class="check"><input type="checkbox" id="oScan"${o.paperScan !== false ? ' checked' : ''}> <span>Students can scan their paper with the camera <span class="muted">(AI reads their handwritten answers and fills them in; they check each one against the paper before submitting, and the page photos are kept for you)</span></span></label>
            <div class="small" style="margin:10px 0 2px"><b>Keying in the answers</b></div>
            <label class="check"><input type="checkbox" id="oKeyLeave"${o.paperFlagLeave !== false ? ' checked' : ''}> <span>Note when a student leaves the key-in page (another tab or app) <span class="muted">(shown in Results; it never stops them)</span></span></label>
            <label class="check"><input type="checkbox" id="oKeyStation"${o.paperStationOnly ? ' checked' : ''}> <span>Key in only at the key-in station <span class="muted">(the link you open on the room laptops: Results → Papers → Key-in station link; students can't key in from their own accounts)</span></span></label>
            <label class="check"><input type="checkbox" id="oKeyEssay"${o.paperTypeEssays ? ' checked' : ''}> <span>Students also type their essays when keying in <span class="muted">(word for word from their paper; you compare them with the paper they hand in, and the typed essays are in the essay grading sheet. Give more key-in time if you set a limit)</span></span></label>
            <div class="row" style="gap:6px;align-items:center;margin:4px 0 6px"><label for="oKeyMin" style="margin:0">Time limit for keying in</label>
              <input type="number" id="oKeyMin" min="0" max="180" value="${o.paperKeyinMinutes || 0}" style="width:80px"> <span class="small">minutes</span>
              <span class="small muted">(0 = no limit; counts from "Yes, this is me"; when time is up, what was typed is sent by itself. About 1 minute per 5 questions is enough to copy answers.)</span></div>
            <div class="hint">The time window (Opens / Closes) is when keying in is allowed. The exam's time limit and the security settings are not used. With random sets, every student gets a different paper; for an exam shared with other sections, the versions are spread over all of them.</div></div>
          <div id="offlineMore" class="offlinebox"${net === 'OFFLINE' ? '' : ' hidden'}>
            <div class="small">The download is locked with the <b>exam password</b> (under When). Give it in the room when the exam starts.</div>
            <button type="button" class="btn small" id="genPass">🔑 Make a strong password</button> <span class="small" id="passShow"></span>
            ${x && x.offline_downloads ? `<div class="note warn small" style="margin-top:6px">${x.offline_downloads} student${x.offline_downloads === 1 ? ' has' : 's have'} already downloaded this exam. Changes to the questions or the password do not reach them unless they download it again.</div>` : ''}</div>
          <div class="row" id="offlineMinRow" style="gap:6px;align-items:center;margin-top:8px"${net === 'STRICT' || net === 'PAPER' ? ' hidden' : ''}><span class="small">Accept answers finished in time but sent up to</span>
            <input type="number" id="oOfflineMin" min="0" max="1440" value="${o.offlineSubmitMinutes === undefined ? 60 : o.offlineSubmitMinutes}" style="width:80px" aria-label="Minutes after the deadline">
            <span class="small">minutes after the deadline</span></div></fieldset>
        <fieldset data-online><legend>Security</legend>
          <div class="netchoice seclevels" id="secLevels">
            ${[['PRACTICE', 'Practice', 'Practice quizzes and take-home work: any device, no camera, a few tab warnings.'],
              ['STANDARD', 'Standard', 'Regular quizzes: computer or tablet, full screen, face checked at the start, 2 tab warnings.'],
              ['STRICT', 'Strict', 'Midterms and finals: Safe Exam Browser, camera on the hands the whole exam with random face checks.'],
              ['CUSTOM', 'Custom', 'Choose each setting yourself.']].map(([k, t, h]) => `<label class="netopt"><input type="radio" name="eSec" value="${k}"> <span><b>${t}</b><span class="hint">${h}</span></span></label>`).join('')}
          </div>
          <div class="secsum small" id="secSummary"></div>
          <div id="secCustom">
          <label class="check"><input type="checkbox" id="oSEB"${o.requireSEB ? ' checked' : ''}> 🔒 Require <b>Safe Exam Browser</b> (free; Windows, Mac, iPad). Blocks other apps, websites, screen sharing, remote control and a second screen.</label>
          <label class="check"><input type="checkbox" id="oFs"${o.requireFullscreen ? ' checked' : ''}> ⛶ Require <b>full screen</b>: leaving it counts like switching tabs</label>
          <div class="field"><label for="eDev">Allowed devices</label><select id="eDev">${opt('COMPUTER', v('allowed_devices', 'COMPUTER'), 'Computers only')}${opt('TABLET', v('allowed_devices', 'COMPUTER'), 'Computers and tablets')}${opt('ANY', v('allowed_devices', 'COMPUTER'), 'Any device, including phones')}</select></div>
          <div class="field"><label for="eFace">Camera / face check</label><select id="eFace">${opt('OFF', v('face_mode', 'OFF'), 'Not required')}${opt('START', v('face_mode', 'OFF'), 'Check face at the start only')}${opt('ALWAYS', v('face_mode', 'OFF'), 'Monitor during the whole exam (warnings, then void)')}</select></div>
          <div class="check camwatch">🖐 Camera watches: <label class="check inline"><input type="radio" name="eCamWatchC" value="HANDS"${o.handsCamera ? ' checked' : ''}> the <b>hands and desk</b></label>
            <label class="check inline"><input type="radio" name="eCamWatchC" value="FACE"${o.handsCamera ? '' : ' checked'}> the <b>face</b></label>
            <input type="checkbox" id="oHands"${o.handsCamera ? ' checked' : ''} hidden>
            <span class="hint" style="display:block">Hands and desk: the face is checked before starting, and typing while the hands don't move is flagged for you. Needs "Monitor during the whole exam".</span></div>
          <label class="check" style="margin-left:24px"><input type="checkbox" id="oFaceChecks"${o.faceChecks !== false ? ' checked' : ''}> Also ask for the face at random times during the exam (every 8 to 20 minutes, 20 seconds to show it)</label>
          <label class="check"><input type="checkbox" id="oVirt"${o.blockVirtualCamera ? ' checked' : ''}> Refuse camera software (OBS, ManyCam …) that can play a recorded video</label>
          <label class="check"><input type="checkbox" id="ePrev"${v('camera_preview', true) ? ' checked' : ''}> Show students their camera preview</label>
          <div class="row" style="gap:6px;align-items:center"><label class="check" style="margin:0"><input type="checkbox" id="oRandSnap"${o.randomSnapshots ? ' checked' : ''}> Take random snapshots:</label>
            <input type="number" id="oSnapHour" min="1" max="30" value="${o.snapshotsPerHour || 6}" style="width:70px" aria-label="Random snapshots per hour"> <span>per hour</span></div>
          <div class="row" style="gap:6px;align-items:center;margin-top:6px"><label class="check" style="margin:0"><input type="checkbox" id="oAudio"${o.audioClips ? ' checked' : ''}> 🎙 Record microphone clips:</label>
            <input type="number" id="oAudioMin" min="1" max="5" value="${o.audioMinutes || 2}" style="width:70px" aria-label="Minutes of sound per student"> <span>minutes in total per student (at most 5)</span></div>
          <div class="hint">20-second clips at random moments, and when the microphone hears talking or noise. Students test their microphone before starting and are told on the rules screen.
            About 0.6 MB per student for 5 minutes. Deleted 30 days after the exam closes, or when you archive the exam. Not for exams taken from a downloaded copy (offline).</div>
          <div class="hint" id="randSnapHint">Small pictures at random times, as an extra check (camera exams monitored throughout). Students are told on the rules screen. Deleted when you archive the exam or class, or 30 days after the exam closes.</div>
          <details><summary class="small" style="cursor:pointer;margin:6px 0">Advanced settings</summary>
            <div class="grid2" style="margin-top:8px">
              <div class="field"><label for="oFocusWarn">Tab/window warnings</label><input type="number" id="oFocusWarn" min="0" max="10" value="${o.focusWarnings || 0}"><div class="hint">Warnings for switching tabs or apps before the exam is voided. 0 = void at once</div></div>
              <div class="field"><label for="oBlur">Focus grace (s)</label><input type="number" id="oBlur" min="0" value="${o.blurGraceSeconds}"><div class="hint">0 = leaving the window voids at once</div></div>
              <div class="field"><label for="oRecon">Reconnect window (s)</label><input type="number" id="oRecon" min="0" value="${o.reconnectSeconds}"><div class="hint">0 = reloading voids</div></div>
              <div class="field"><label for="oMaxRe">Max reconnects</label><input type="number" id="oMaxRe" min="0" value="${o.maxReconnects}"></div>
              <div class="field"><label for="oWarn">Time warnings (min)</label><input type="text" id="oWarn" value="${esc((o.timeWarnings || []).join(', '))}"><div class="hint">e.g. 10, 5, 1; empty = none</div></div>
              <div class="field"><label for="oFace">Camera grace (s)</label><input type="number" id="oFace" min="1" value="${o.faceGraceSeconds}"></div>
              <div class="field"><label for="oCamWarn">Camera warnings</label><input type="number" id="oCamWarn" min="0" max="10" value="${o.cameraWarnings === undefined ? 1 : o.cameraWarnings}"><div class="hint">Warnings before a camera problem (e.g. a phone) voids the exam. 0 = void at once</div></div>
              <div class="field"><label for="oSubmit">Late submit grace (s)</label><input type="number" id="oSubmit" min="0" value="${o.submitGraceSeconds}"></div></div>
            <label class="check"><input type="checkbox" id="oMon"${o.requireMonitorCheck ? ' checked' : ''}> Computers must use a browser that can detect a second monitor</label>
            <label class="check"><input type="checkbox" id="oCopy"${o.blockCopyPaste ? ' checked' : ''}> Block copy, paste and right-click</label>
            <label class="check"><input type="checkbox" id="oFocusRec"${o.focusRecordOnly ? ' checked' : ''}> Allow switching tabs and apps: <b>only record it</b> (no warning, never voids; you see each time in the student's events). For practice or open-notes exams.</label>
            <label class="check"><input type="checkbox" id="oPhone"${o.phoneDetection ? ' checked' : ''}> Camera exams: watch for a phone</label>
            <label class="check"><input type="checkbox" id="oHead"${o.headDetection !== false ? ' checked' : ''}> Camera exams: accept the head when the student looks down (writing or solving), not only the face</label>
            <label class="check"><input type="checkbox" id="oSnap"${o.cameraSnapshots !== false ? ' checked' : ''}> Camera exams: save a small snapshot as proof when the camera flags something</label>
            <label class="check"><input type="checkbox" id="oCount"${o.openCountdown ? ' checked' : ''}> Show a countdown before the exam opens</label></details>
          </div></fieldset>
        <div class="row"><button type="button" class="btn" id="saveBtn">Save</button>
          ${x && x.published ? '<button type="button" class="btn" id="unpubBtn">Unpublish</button>' : '<button type="button" class="btn primary" id="pubBtn">Save &amp; publish</button>'}</div>
        <div class="hint" id="pubHint"></div>
      </div></div>
      <div class="panel"><div class="hd"><h3>Question bank — select questions for this exam</h3><a class="small" href="#questions">Manage questions</a></div><div class="bd">
        <div class="toolbar" style="margin-bottom:8px"><input type="search" id="pSearch" placeholder="Search…" aria-label="Search">
          <select id="pType" aria-label="Type"><option value="">All types</option>${Object.keys(TYPE).map((t) => `<option value="${t}">${TYPE[t]}</option>`).join('')}</select>
          <select id="pTopic" aria-label="Topic"><option value="">All topics</option>${topics.map((t) => `<option>${esc(t)}</option>`).join('')}</select>
          <select id="pFolder" aria-label="Folder">${folderOptions(folders, null, '<option value="all">All folders</option><option value="none">Not in a folder</option>')}</select></div>
        <div class="picker"><table class="list"><thead><tr><th><input type="checkbox" id="pAll" aria-label="Select all listed"></th><th>ID</th><th>Type</th><th>Question</th><th>Pts</th><th>Topic</th></tr></thead><tbody id="pRows"></tbody></table></div>
        <div class="sumbar"><b id="pSum"></b><div id="pTopics" class="small" hidden></div></div></div></div></div>`;

    const visible = () => {
      const s = $('#pSearch').value.trim().toLowerCase(), t = $('#pType').value, tp = $('#pTopic').value, pf = $('#pFolder').value;
      return qs.filter((q) => inFolder(folders, q, pf) && (!t || q.type === t) && (!tp || q.topic === tp) && (!s || q.code.toLowerCase().includes(s) || q.text.toLowerCase().includes(s)));
    };
    const toggle = (qid, on) => { if (on && !sel.has(qid)) { sel.add(qid); order.push(qid); } if (!on && sel.has(qid)) { sel.delete(qid); order.splice(order.indexOf(qid), 1); } };
    function drawPicker() {
      const rows = visible();
      $('#pRows').innerHTML = rows.length ? rows.map((q) => `<tr><td><input type="checkbox" data-q="${q.id}"${sel.has(q.id) ? ' checked' : ''}${q.problems.length ? ' disabled' : ''} aria-label="Select ${esc(q.code)}"></td>
        <td class="nowrap">${esc(q.code)}</td><td><span class="tag">${TYPE_SHORT[q.type]}</span></td><td class="qtext">${q.imageId || q.imageUrl ? '🖼 ' : ''}${esc(q.text.length > 140 ? q.text.slice(0, 140) + '…' : q.text)}
        ${q.problems.length ? '<div class="small" style="color:var(--bad)">⚠ ' + esc(q.problems.join('; ')) + '</div>' : ''}</td><td class="num">${q.points}</td><td>${esc(q.topic)}</td></tr>`).join('')
        : `<tr><td colspan="6"><div class="empty">${qs.length ? 'No questions match.' : 'Your question bank is empty. <a href="#questions">Add questions</a> first.'}</div></td></tr>`;
      if (window.EWQ) EWQ.render($('#pRows'));
      $$('[data-q]').forEach((c) => c.onchange = () => { toggle(c.dataset.q, c.checked); drawTopics(); drawSum(); drawParts(); });
      const ok = rows.filter((q) => !q.problems.length);
      $('#pAll').checked = ok.length > 0 && ok.every((q) => sel.has(q.id));
      drawTopics(); drawTypes(); drawPts(); drawSum(); drawParts();
    }
    const effPts = (q) => {
      const p = pr.mode === 'ALL' ? pr.all : pr.mode === 'TYPE' ? pr.byType[q.type] : pr.mode === 'TOPIC' ? pr.byTopic[q.topic] : 0;
      return +p > 0 ? +p : q.points;
    };
    function drawPts() {
      const picked = order.map((qid) => qs.find((y) => y.id === qid)).filter(Boolean);
      const range = (list) => { const ps = [...new Set(list.map((q) => q.points))].sort((a, b) => a - b); return ps.length > 1 ? ps[0] + '–' + ps[ps.length - 1] : String(ps[0]); };
      const table = (head, keys, label, list, attr, vals) => keys.length ? `<table class="list" style="margin-top:6px"><thead><tr><th>${head}</th><th>Points in the bank</th><th>Points in this exam</th></tr></thead><tbody>${keys.map((k) =>
        `<tr><td>${esc(label(k))}</td><td>${range(list(k))}</td><td><input type="number" min="0.25" step="0.25" style="width:80px" ${attr}="${esc(k)}" value="${vals[k] || ''}" placeholder="same"></td></tr>`).join('')}</tbody></table>`
        : '<div class="muted" style="margin-top:6px">Select questions first.</div>';
      const box = $('#ptsBox');
      if (pr.mode === 'ALL') box.innerHTML = `<div class="row" style="margin-top:6px"><label for="ePtsAll" style="margin:0">Every question is worth</label><input type="number" id="ePtsAll" min="0.25" step="0.25" style="width:80px" value="${pr.all}"> point(s)</div>`;
      else if (pr.mode === 'TYPE') box.innerHTML = table('Type', ['MC', 'TF', 'FIB', 'ESSAY'].filter((t) => picked.some((q) => q.type === t)), (t) => TYPE_LONG[t], (t) => picked.filter((q) => q.type === t), 'data-ptspt', pr.byType);
      else if (pr.mode === 'TOPIC') box.innerHTML = table('Topic', [...new Set(picked.map((q) => q.topic).filter(Boolean))].sort(), (t) => t, (t) => picked.filter((q) => q.topic === t), 'data-ptstp', pr.byTopic)
        + (picked.some((q) => !q.topic) ? '<div class="muted">Questions without a topic keep their bank points.</div>' : '');
      else box.innerHTML = '';
      if ($('#ePtsAll')) $('#ePtsAll').oninput = (e) => { pr.all = +e.target.value > 0 ? +e.target.value : 1; drawSum(); };
      const bind = (attr, obj) => $$('[' + attr + ']').forEach((i) => i.oninput = () => { const k = i.getAttribute(attr); if (+i.value > 0) obj[k] = +i.value; else delete obj[k]; drawSum(); });
      bind('data-ptspt', pr.byType); bind('data-ptstp', pr.byTopic);
    }
    function drawTypes() {
      const avail = {};
      order.forEach((qid) => { const q = qs.find((y) => y.id === qid); if (q) avail[q.type] = (avail[q.type] || 0) + 1; });
      const ts = ['MC', 'TF', 'FIB', 'ESSAY'].filter((t) => avail[t]);
      $('#typePicks').innerHTML = ts.length ? `<table class="list"><thead><tr><th>Type</th><th>Selected</th><th>Each student gets</th></tr></thead><tbody>${ts.map((t) => `<tr><td>${TYPE_LONG[t]}</td><td>${avail[t]}</td>
        <td><input type="number" min="0" max="${avail[t]}" style="width:80px" data-ptype="${t}" value="${typePick[t] || ''}" placeholder="0"></td></tr>`).join('')}</tbody></table>`
        : 'Select questions to pick a number of each type.';
      $$('[data-ptype]').forEach((i) => i.oninput = () => { const n = Math.max(0, Math.round(+i.value || 0)); if (n) typePick[i.dataset.ptype] = n; else delete typePick[i.dataset.ptype]; drawSum(); });
    }
    function drawParts() {
      const box = $('#partsBox');
      if (!box) return;
      const present = {}; order.forEach((qid) => { const q = qs.find((y) => y.id === qid); if (q) present[q.type] = (present[q.type] || 0) + 1; });
      const nt = (t) => String(t || '').trim().toLowerCase().replace(/\s+/g, ' ');
      const partOf = (q) => { let i = q.topic ? parts.findIndex((p) => p.topics.length && p.topics.some((t) => nt(t) === nt(q.topic)) && (!p.types.length || p.types.includes(q.type))) : -1;
        if (i === -1) i = parts.findIndex((p) => !p.topics.length && p.types.includes(q.type));
        if (i === -1) i = parts.findIndex((p) => !p.bonus && p.types.includes(q.type)); return i; };
      const inPart = parts.map(() => ({ n: 0, pts: 0 })); let unplaced = 0;
      order.forEach((qid) => { const q = qs.find((y) => y.id === qid); if (!q) return; const i = partOf(q); if (i === -1) unplaced++; else { inPart[i].n++; inPart[i].pts += q.points; } });
      const selTopics = [...new Set(order.map((qid) => (qs.find((y) => y.id === qid) || {}).topic).filter(Boolean))].sort();
      const missing = unplaced ? [unplaced + ' selected question' + (unplaced === 1 ? '' : 's')] : [];
      box.innerHTML = parts.map((p, i) => `<div class="partrow">
          <div class="row" style="gap:6px;align-items:center"><b class="partno">${i + 1}.</b>
            <input type="text" data-ptitle="${i}" value="${esc(p.title)}" maxlength="120" placeholder="Part ${['I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII', 'IX', 'X'][i]}" aria-label="Title of part ${i + 1}" style="flex:1;min-width:200px">
            <button type="button" class="btn small" data-pup="${i}" title="Move up"${i ? '' : ' disabled'}>↑</button><button type="button" class="btn small" data-pdown="${i}" title="Move down"${i < parts.length - 1 ? '' : ' disabled'}>↓</button>
            <button type="button" class="btn small danger" data-pdel="${i}" title="Remove this part">✕</button></div>
          <div class="row small" style="gap:12px;margin:6px 0 4px 22px">${Object.keys(TYPE_LONG).map((t) => `<label class="check inline"><input type="checkbox" data-part-type="${t}" data-pi="${i}"${p.types.includes(t) ? ' checked' : ''}> ${TYPE_LONG[t]}${present[t] ? ' <span class="muted">(' + present[t] + ')</span>' : ''}</label>`).join('')}</div>
          <div class="small" style="margin:0 0 4px 22px"><details${p.topics.length ? ' open' : ''}><summary style="cursor:pointer">Topics${p.topics.length ? ': <b>' + p.topics.map(esc).join(', ') + '</b>' : ' <span class="muted">(optional: only questions with these topics, e.g. a Bonus topic)</span>'}</summary>
            <div class="row" style="gap:10px;margin-top:4px">${selTopics.length || p.topics.length ? [...selTopics, ...p.topics.filter((t) => !selTopics.includes(t))].map((t) => `<label class="check inline"><input type="checkbox" data-ptopic="${esc(t)}" data-pi="${i}"${p.topics.includes(t) ? ' checked' : ''}> ${esc(t)}${selTopics.includes(t) ? '' : ' <span class="muted">(no selected question has this topic)</span>'}</label>`).join('') : '<span class="muted">Select questions with topics first.</span>'}</div></details>
            <label class="check inline"><input type="checkbox" data-pbonus="${i}"${p.bonus ? ' checked' : ''}> <b>Bonus</b>: its points are extra (added to the score, not to the total)</label>
            <span class="muted"> · ${inPart[i].n} question${inPart[i].n === 1 ? '' : 's'}, ${Math.round(inPart[i].pts * 100) / 100} point${inPart[i].pts === 1 ? '' : 's'}${p.topics.length ? ' (by topic' + (p.types.length ? ', only the ticked types' : '') + ')' : ''}</span></div>
          <textarea data-pinstr="${i}" rows="1" maxlength="1000" placeholder="Instructions for this part (optional), e.g. Choose the best answer. 1 point each." style="margin-left:22px;width:calc(100% - 22px)">${esc(p.instructions)}</textarea></div>`).join('') +
        `<div class="row" style="gap:6px;margin-top:6px"><button type="button" class="btn small" id="partAdd">+ Add part</button>
          <button type="button" class="btn small" id="partBonus">+ Bonus part</button>
          ${missing.length ? `<span class="small" style="color:var(--warn)">Not in any part: ${missing.join(', ')} (they go in the last part)</span>` : ''}</div>`;
      $$('[data-ptitle]', box).forEach((i) => i.oninput = () => { parts[+i.dataset.ptitle].title = i.value; });
      $$('[data-pinstr]', box).forEach((i) => i.oninput = () => { parts[+i.dataset.pinstr].instructions = i.value; });
      $$('[data-part-type]', box).forEach((c) => c.onchange = () => {
        const t = c.dataset.partType, k = +c.dataset.pi;
        if (parts[k].topics.length) { parts[k].types = parts[k].types.filter((y) => y !== t); if (c.checked) parts[k].types.push(t); drawParts(); return; }
        parts.forEach((p, j) => { if (p.topics.length) return; p.types = p.types.filter((y) => y !== t); if (j === k && c.checked) p.types.push(t); }); // a type is in one part only
        drawParts();
      });
      const move = (i, d) => { const p = parts.splice(i, 1)[0]; parts.splice(i + d, 0, p); drawParts(); };
      $$('[data-pup]', box).forEach((b) => b.onclick = () => move(+b.dataset.pup, -1));
      $$('[data-pdown]', box).forEach((b) => b.onclick = () => move(+b.dataset.pdown, 1));
      $$('[data-pdel]', box).forEach((b) => b.onclick = () => { parts.splice(+b.dataset.pdel, 1); if (!parts.length) { $('#eParts').checked = false; $('#partsBox').hidden = $('#partsHint').hidden = true; } drawParts(); });
      $('#partAdd').onclick = () => { parts.push({ title: 'Part ' + (['I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII', 'IX', 'X'][parts.length] || parts.length + 1), instructions: '', types: [], topics: [], bonus: false }); drawParts(); };
      $('#partBonus').onclick = () => { parts.push({ title: 'Bonus', instructions: 'Bonus: these points are extra.', types: [], topics: [], bonus: true }); drawParts(); };
      $$('[data-ptopic]', box).forEach((c) => c.onchange = () => {
        const p = parts[+c.dataset.pi], t = c.dataset.ptopic;
        p.topics = p.topics.filter((y) => y !== t); if (c.checked) p.topics.push(t);
        drawParts();
      });
      $$('[data-pbonus]', box).forEach((c) => c.onchange = () => { parts[+c.dataset.pbonus].bonus = c.checked; drawParts(); });
    }
    const activeTypes = () => {
      const present = new Set(order.map((qid) => (qs.find((y) => y.id === qid) || {}).type).filter(Boolean));
      return Object.keys(typePick).filter((t) => present.has(t) && typePick[t] > 0).map((t) => ({ type: t, count: typePick[t] }));
    };
    const topicKey = (t) => (combineParts ? topicBase(t) : t);
    function drawTopics() {
      const avail = {}, parts = {}, byType = {};
      order.forEach((qid) => {
        const q = qs.find((y) => y.id === qid);
        if (!q || !q.topic) return;
        const k = topicKey(q.topic);
        avail[k] = (avail[k] || 0) + 1;
        (parts[k] = parts[k] || new Set()).add(q.topic);
        byType[k] = byType[k] || {}; byType[k][q.type] = (byType[k][q.type] || 0) + 1;
      });
      const nIn = (t) => (topicType[t] ? (byType[t][topicType[t]] || 0) : avail[t]);
      const typeCell = (t) => {
        const types = ['MC', 'TF', 'FIB', 'ESSAY'].filter((y) => byType[t][y]);
        if (types.length < 2) return '<span class="muted">' + esc(TYPE_LONG[types[0]] || '') + '</span>';
        return `<select data-ttype="${esc(t)}" aria-label="Type of questions from ${esc(t)}"><option value="">Any type</option>${types.map((y) => `<option value="${y}"${topicType[t] === y ? ' selected' : ''}>${TYPE_LONG[y]} (${byType[t][y]})</option>`).join('')}</select>`;
      };
      const ts = Object.keys(avail).sort();
      const hasParts = order.some((qid) => { const q = qs.find((y) => y.id === qid); return q && q.topic && topicBase(q.topic) !== q.topic; });
      const label = (t) => esc(t) + (combineParts && parts[t].size > 1 ? ` <span class="muted small" title="${esc(Array.from(parts[t]).sort().join(', '))}">(${parts[t].size} parts)</span>` : '');
      $('#topicPicks').innerHTML = (hasParts ? `<label class="check small" style="margin:0 0 6px"><input type="checkbox" id="combineParts"${combineParts ? ' checked' : ''}> Combine parts of the same topic (P1, P2, P3…) into one</label>` : '') +
        (ts.length ? `<table class="list"><thead><tr><th>Topic</th><th>Type</th><th>Selected</th><th>Each student gets</th></tr></thead><tbody>${ts.map((t) => `<tr><td>${label(t)}</td><td>${typeCell(t)}</td><td data-tavail="${esc(t)}">${nIn(t)}</td>
        <td><input type="number" min="0" max="${nIn(t)}" style="width:80px" data-topic="${esc(t)}" value="${topicPick[t] || ''}" placeholder="0"></td></tr>`).join('')}</tbody></table>`
        : 'Select questions that have a topic to pick a number from each topic.');
      if ($('#combineParts')) $('#combineParts').onchange = (e) => { combineParts = e.target.checked; Object.keys(topicPick).forEach((k) => delete topicPick[k]); Object.keys(topicType).forEach((k) => delete topicType[k]); drawTopics(); drawSum(); };
      $$('[data-ttype]').forEach((sel) => sel.onchange = () => {
        const t = sel.dataset.ttype;
        if (sel.value) topicType[t] = sel.value; else delete topicType[t];
        const cell = $$('[data-tavail]').find((c) => c.dataset.tavail === t); if (cell) cell.textContent = nIn(t);
        const inp = $$('[data-topic]').find((c) => c.dataset.topic === t); if (inp) inp.max = nIn(t);
        drawSum();
      });
      $$('[data-topic]').forEach((i) => i.oninput = () => { const n = Math.max(0, Math.round(+i.value || 0)); if (n) topicPick[i.dataset.topic] = n; else delete topicPick[i.dataset.topic]; drawSum(); });
    }
    const activeTopics = () => {
      const present = new Set(order.map((qid) => (qs.find((y) => y.id === qid) || {}).topic).filter(Boolean).map(topicKey));
      return Object.keys(topicPick).filter((t) => present.has(t) && topicPick[t] > 0).map((t) => ({ topic: t, count: topicPick[t], group: combineParts, type: topicType[t] || null }));
    };
    function drawSum() {
      const picked = order.map((qid) => qs.find((y) => y.id === qid)).filter(Boolean);
      const pts = Math.round(picked.reduce((s, q) => s + effPts(q), 0) * 100) / 100;
      const per = picked.length ? [...new Set(picked.map(effPts))] : [];
      const tps = activeTopics(), tys = activeTypes();
      $('#ePick').disabled = tps.length > 0 || tys.length > 0;
      const pick = +$('#ePick').value || 0;
      const topicTxt = tps.map((t) => t.count + ' ' + t.topic + (t.type ? ' (' + TYPE_LONG[t.type].toLowerCase() + ')' : '')).join(', ');
      const typeTxt = tys.map((t) => t.count + ' ' + TYPE_LONG[t.type].toLowerCase()).join(', ');
      $('#pSum').textContent = picked.length + ' selected — ' + pts + ' points' +
        (tps.length || tys.length ? ' — each student gets ' + (tps.reduce((s, t) => s + t.count, 0) + tys.reduce((s, t) => s + t.count, 0)) + ' at random: ' +
            (tps.length && tys.length ? topicTxt + ', then ' + typeTxt + ' from the rest' : tps.length ? topicTxt : typeTxt)
          : pick > 0 && pick < picked.length ? ' — each student gets ' + pick + ' at random' : '') +
        (per.length > 1 && (tps.length || tys.length || (pick > 0 && pick < picked.length)) ? ' (questions have different points, so totals may differ between students; see Points)' : '');
      // the topics in the selection, with how many questions of each
      const byTopic = new Map();
      picked.forEach((q) => { const k = q.topic ? topicKey(q.topic) : ''; byTopic.set(k, (byTopic.get(k) || 0) + 1); });
      const tl = [...byTopic].sort((a, b) => (a[0] === '') - (b[0] === '') || a[0].localeCompare(b[0], undefined, { numeric: true }));
      $('#pTopics').hidden = !picked.length;
      $('#pTopics').innerHTML = picked.length ? (tl.length === 1 ? 'Topic: ' : tl.length + ' topics: ') +
        tl.map(([t, n]) => '<span class="tchip">' + (t ? esc(t) : '<i>no topic</i>') + ' <b>' + n + '</b></span>').join(' ') : '';
    }
    function syncMode() {
      const one = $('#eMode').value === 'ONE', perQ = one && +$('#eQsec').value > 0;
      $('#eBack').disabled = !one || perQ; $('#eQsec').disabled = !one;
      if (!one) $('#eBack').checked = true; if (perQ) $('#eBack').checked = false;
      $('#ePrev').disabled = $('#eFace').value !== 'ALWAYS';
      $('#oRandSnap').disabled = $('#eFace').value !== 'ALWAYS';
      $('#oRank').disabled = !$('#eScore').checked;
      const netNow = ($('input[name=eNet]:checked') || {}).value || 'ONLINE';
      $('#offlineMinRow').hidden = netNow === 'STRICT' || netNow === 'PAPER';
      $('#offlineMore').hidden = netNow !== 'OFFLINE';
      $('#paperMore').hidden = netNow !== 'PAPER';
      // printed papers: the online settings (time limit, password, display, security) don't apply, so they are hidden
      $$('[data-online]').forEach((n) => { n.hidden = netNow === 'PAPER'; });
      $$('[data-paper]').forEach((n) => { n.hidden = netNow !== 'PAPER'; });
      $('#oSnapHour').disabled = $('#eFace').value !== 'ALWAYS' || !$('#oRandSnap').checked;
    }
    ['pSearch', 'pType', 'pTopic', 'pFolder'].forEach((i) => $('#' + i).addEventListener('input', drawPicker));
    $('#pAll').onchange = (e) => { visible().filter((q) => !q.problems.length).forEach((q) => toggle(q.id, e.target.checked)); drawPicker(); };
    ['eMode', 'eQsec', 'eFace', 'oRandSnap', 'eScore'].forEach((i) => $('#' + i).addEventListener('input', syncMode));
    $('#ePick').addEventListener('input', drawSum);
    $('#ePtsMode').addEventListener('input', (e) => { pr.mode = e.target.value; drawPts(); drawSum(); });
    $('#eParts').addEventListener('change', (e) => {
      if (e.target.checked && !parts.length) parts = PARTS_DEFAULT.map((p) => ({ title: p.title, instructions: '', types: [...p.types], topics: [], bonus: false }));
      $('#partsBox').hidden = $('#partsHint').hidden = !e.target.checked;
      drawParts();
    });
    const showPass = () => { const p = $('#ePass').value.trim(); $('#passShow').innerHTML = p ? 'Password: <b style="letter-spacing:1px">' + esc(p) + '</b>' + (p.replace(/[\s-]/g, '').length < 8 ? ' <span style="color:var(--bad)">(too short for offline: 8+ letters or numbers)</span>' : '') : '<span style="color:var(--bad)">No password yet</span>'; };
    $$('input[name=eNet]').forEach((r) => r.addEventListener('change', () => {
      syncMode();
      if (r.checked && r.value === 'OFFLINE' && $('#ePass').value.replace(/[\s-]/g, '').length < 8) $('#genPass').click();
      showPass();
    }));
    $('#ePass').addEventListener('input', showPass);
    $('#genPass').onclick = async () => { $('#ePass').value = (await api('/teacher/new-offline-password')).password; showPass(); };
    showPass();
    // ── Security level: one choice fills in the settings below ──
    const SEC = {
      PRACTICE: { eDev: 'ANY', eFace: 'OFF', ePrev: true, oRandSnap: false, oFocusWarn: 3, oFocusRec: false, oCamWarn: 1, oMon: false, oCopy: false, oPhone: true, oHead: true, oSnap: true, oSEB: false, oFs: false, oHands: false, oVirt: true },
      STANDARD: { eDev: 'TABLET', eFace: 'START', ePrev: true, oRandSnap: false, oFocusWarn: 2, oFocusRec: false, oCamWarn: 2, oMon: true, oCopy: true, oPhone: true, oHead: true, oSnap: true, oSEB: false, oFs: true, oHands: false, oVirt: true },
      STRICT: { eDev: 'TABLET', eFace: 'ALWAYS', ePrev: true, oRandSnap: true, oSnapHour: 6, oFocusWarn: 0, oFocusRec: false, oCamWarn: 2, oMon: true, oCopy: true, oPhone: true, oHead: true, oSnap: true, oSEB: true, oFs: true, oHands: true, oFaceChecks: true, oVirt: true },
    };
    const SEC_SUM = {
      PRACTICE: ['Any device, including phones', 'No camera', '3 warnings for leaving the exam, then void', 'Copy and paste allowed'],
      STANDARD: ['Computers and tablets', 'Full screen on computers (leaving it counts like switching tabs)', 'Face checked by the camera before starting', '2 warnings for leaving the exam, then void', 'No second monitor; copy and paste blocked', 'Camera software (OBS, ManyCam) refused'],
      STRICT: () => ['<b>Safe Exam Browser</b> (Windows, Mac or iPad): no other apps, websites, screen sharing, remote control or second screen',
        'Camera watches: <label class="check inline"><input type="radio" name="eCamWatch" value="HANDS"' + ($('#oHands').checked ? ' checked' : '') + '> the <b>hands and desk</b></label> <label class="check inline"><input type="radio" name="eCamWatch" value="FACE"' + ($('#oHands').checked ? '' : ' checked') + '> the <b>face</b></label>',
        $('#oHands').checked ? 'Face checked before starting' + ($('#oFaceChecks').checked ? ' and at random times' : '') + '; typing while the hands don\'t move is flagged for you (remote control)'
          : 'Face visible the whole exam (looking down at paper is fine)',
        'Phone on camera: 2 warnings, then void; about 6 random pictures per hour', 'Camera software (OBS, ManyCam) refused', 'Students: test Safe Exam Browser before exam day (link on the exam page)'],
    };
    const CHOICE = { STRICT: ['oHands', 'oFaceChecks'] }; // part of the level, chosen in its summary
    const fieldVal = (id) => { const el = $('#' + id); return el.type === 'checkbox' ? el.checked : el.type === 'number' ? +el.value : el.value; };
    const matches = (k) => Object.keys(SEC[k]).every((id) => (CHOICE[k] || []).includes(id) || fieldVal(id) === SEC[k][id]);
    let secLevel = x ? (o.securityLevel && o.securityLevel !== 'CUSTOM' && SEC[o.securityLevel] && matches(o.securityLevel) ? o.securityLevel : 'CUSTOM') : 'STANDARD';
    function applySec(k, fill) {
      secLevel = k;
      $$('input[name=eSec]').forEach((r) => { r.checked = r.value === k; });
      if (fill && SEC[k]) {
        Object.keys(SEC[k]).forEach((id) => { const el = $('#' + id); if (el.type === 'checkbox') el.checked = SEC[k][id]; else el.value = SEC[k][id]; });
        if (k === 'STRICT' && ($('input[name=eNet]:checked') || {}).value === 'OFFLINE') {
          $('input[name=eNet][value=ONLINE]').checked = true; toast('Strict exams need internet (Safe Exam Browser): the exam is set to "Good or unstable internet".');
        }
      }
      $('#secCustom').hidden = k !== 'CUSTOM';
      $$('input[name=eCamWatchC]').forEach((r) => { r.checked = (r.value === 'HANDS') === $('#oHands').checked; });
      $('#oFaceChecks').disabled = !$('#oHands').checked;
      const sum = typeof SEC_SUM[k] === 'function' ? SEC_SUM[k]() : SEC_SUM[k];
      $('#secSummary').innerHTML = sum ? '<ul>' + sum.map((t) => '<li>' + t + '</li>').join('') + '</ul><button type="button" class="linkbtn" id="secEdit">Change these settings one by one</button>' : '';
      if ($('#secEdit')) $('#secEdit').onclick = () => applySec('CUSTOM', false);
      $$('input[name=eCamWatch]').forEach((r) => r.addEventListener('change', () => { $('#oHands').checked = r.value === 'HANDS'; $('#oFaceChecks').checked = true; applySec(k, false); }));
      syncMode();
    }
    $$('input[name=eSec]').forEach((r) => r.addEventListener('change', () => applySec(r.value, r.value !== 'CUSTOM')));
    applySec(secLevel, !x && secLevel !== 'CUSTOM');
    const syncFaceChecks = () => {
      $('#oFaceChecks').disabled = !$('#oHands').checked;
      $$('input[name=eCamWatchC]').forEach((r) => { r.checked = (r.value === 'HANDS') === $('#oHands').checked; });
    };
    $$('input[name=eCamWatchC]').forEach((r) => r.addEventListener('change', () => {
      $('#oHands').checked = r.value === 'HANDS';
      $('#oHands').dispatchEvent(new Event('change', { bubbles: true }));
    }));
    $('#oHands').addEventListener('change', () => { if ($('#oHands').checked && $('#eFace').value !== 'ALWAYS') { $('#eFace').value = 'ALWAYS'; syncMode(); } syncFaceChecks(); });
    syncFaceChecks();
    $('#eFace').addEventListener('change', () => { if ($('#eFace').value !== 'ALWAYS') $('#oHands').checked = false; syncFaceChecks(); });

    drawPicker(); syncMode();
    const a = me.user.access || {};
    // What publishing costs: 1 credit per 30 minutes of time limit (shown live; publishing is blocked without enough credits)
    const paintCost = () => {
      const paper = (($('input[name=eNet]:checked') || {}).value) === 'PAPER';
      const mins = Number($('#eLimit').value) || 0, per = Number(me.site.creditMinutes) || 0;
      const cost = examCost(mins, paper, per), paid = (x && x.credits_paid) || 0, need = Math.max(0, cost - paid), have = a.credits || 0;
      const pl = (n) => n + ' credit' + (n === 1 ? '' : 's');
      const why = paper ? 'paper exam' : !mins ? 'no time limit' : per ? mins + ' minutes · 1 credit per ' + per + ' minutes' : '1 credit per exam';
      const h = $('#pubHint'), pb = $('#pubBtn');
      let short = false;
      if (me.user.role === 'admin') h.innerHTML = 'Publishing is free for administrators.';
      else if (a.timeOk) h.innerHTML = '<span class="tag ok">Day pass</span> Publishing is free until ' + esc(App.fmtDate(a.until)) + '.';
      else if (x && x.published) h.innerHTML = need ? 'This longer time limit costs <b>' + pl(need) + ' more</b> when you save (' + esc(why) + '). You have ' + pl(have) + '.' : 'Paid for. Edit and save as often as you like; only a longer time limit costs more.';
      else if (!need) h.innerHTML = 'Already paid for: publishing again is free.';
      else {
        short = have < need;
        h.innerHTML = 'Publishing costs <b>' + pl(need) + '</b> (' + esc(why) + '). You have <b>' + pl(have) + '</b>.' +
          (short ? ' <span class="tag warn">Not enough credits</span> <a href="#account">Buy credits or a day pass</a>, or shorten the time limit.' : '');
      }
      h.classList.toggle('warn-text', short);
      if (pb) { pb.disabled = short; pb.title = short ? 'Not enough credits' : ''; }
    };
    paintCost();
    $('#eLimit').addEventListener('input', paintCost);
    $$('input[name=eNet]').forEach((r) => r.addEventListener('change', paintCost));

    const body = () => ({
      classId: $('#eClass').value, title: $('#eTitle').value, instructions: $('#eInstr').value, questionIds: order.slice(),
      startAt: App.fromLocalInput($('#eStart').value), endAt: App.fromLocalInput($('#eEnd').value), timeLimitMinutes: $('#eLimit').value, password: $('#ePass').value,
      pickCount: $('#ePick').value, topicCounts: activeTopics(), shuffleQuestions: $('#eShufQ').checked, shuffleChoices: $('#eShufC').checked, showScore: $('#eScore').checked,
      displayMode: $('#eMode').value, allowBack: $('#eBack').checked, questionSeconds: $('#eQsec').value,
      allowedDevices: $('#eDev').value, faceMode: $('#eFace').value, cameraPreview: $('#ePrev').checked,
      options: { focusWarnings: $('#oFocusWarn').value, focusRecordOnly: $('#oFocusRec').checked, blurGraceSeconds: $('#oBlur').value, reconnectSeconds: $('#oRecon').value, maxReconnects: $('#oMaxRe').value, timeWarnings: $('#oWarn').value,
        faceGraceSeconds: $('#oFace').value, cameraWarnings: $('#oCamWarn').value, submitGraceSeconds: $('#oSubmit').value, requireMonitorCheck: $('#oMon').checked, blockCopyPaste: $('#oCopy').checked,
        typePicks: activeTypes(), phoneDetection: $('#oPhone').checked, headDetection: $('#oHead').checked, cameraSnapshots: $('#oSnap').checked, openCountdown: $('#oCount').checked,
        randomSnapshots: $('#oRandSnap').checked && $('#eFace').value === 'ALWAYS', snapshotsPerHour: $('#oSnapHour').value,
        keepGoingOffline: ($('input[name=eNet]:checked') || {}).value !== 'STRICT', offlineSubmitMinutes: $('#oOfflineMin').value, showRank: $('#oRank').checked, showBreakdown: $('#oBreakdown').checked,
        offlineMode: ($('input[name=eNet]:checked') || {}).value === 'OFFLINE',
        paperMode: ($('input[name=eNet]:checked') || {}).value === 'PAPER', paperWorkSpace: $('#oWork').value, paperEssaySpace: $('#oEssay').value, paperPhoto: $('#oPhoto').checked, paperScan: $('#oScan').checked, paperTwoSided: $('#oTwoSided').checked, paperFormat: $('#oFormat').value, paperSets: Number($('#oSets').value) || 0, paperHideSet: $('#oHideSet').checked,
        paperFlagLeave: $('#oKeyLeave').checked, paperStationOnly: $('#oKeyStation').checked, paperKeyinMinutes: Number($('#oKeyMin').value) || 0, paperTypeEssays: $('#oKeyEssay').checked,
        securityLevel: secLevel, requireSEB: $('#oSEB').checked, requireFullscreen: $('#oFs').checked,
        handsCamera: $('#oHands').checked && $('#eFace').value === 'ALWAYS', faceChecks: $('#oFaceChecks').checked, blockVirtualCamera: $('#oVirt').checked,
        audioClips: $('#oAudio').checked, audioMinutes: $('#oAudioMin').value,
        parts: $('#eParts').checked ? parts.filter((p) => p.types.length || p.topics.length) : [],
        pointsRule: { mode: pr.mode, all: pr.all, byType: pr.byType, byTopic: pr.byTopic } },
    });
    let lastCharged = 0;
    async function save() {
      const r = await api(x ? '/teacher/exams/' + x.id : '/teacher/exams', body());
      lastCharged = r.charged || 0;
      if (r.user) { me.user = r.user; renderMe(); }
      return r.exam;
    }
    if ($('#copyExamLink')) $('#copyExamLink').onclick = () => App.copyText(location.origin + '/exam?id=' + x.id);
    if ($('#previewBtn')) $('#previewBtn').onclick = async () => {
      const w = window.open('about:blank', '_blank');
      try {
        await save();
        if (w) w.location.href = '/preview?id=' + encodeURIComponent(x.id); else location.href = '/preview?id=' + encodeURIComponent(x.id);
      } catch (err) { if (w) w.close(); toast(err.message, true); }
    };
    $('#saveBtn').onclick = async () => {
      try { const e = await save(); toast(lastCharged ? 'Saved. ' + lastCharged + ' more credit' + (lastCharged === 1 ? '' : 's') + ' used for the longer time limit.' : 'Saved'); if (!x) location.hash = '#exam/' + e.id; else route(); } catch (err) { toast(err.message, true); }
    };
    const pub = $('#pubBtn');
    if (pub) pub.onclick = async () => {
      try {
        const e = await save();
        const r = await api('/teacher/exams/' + e.id, { publish: true });
        toast(r.charged ? 'Published. ' + r.charged + ' credit' + (r.charged === 1 ? '' : 's') + ' used.' : 'Published. Students in the class can now see it.');
        me.user = r.user; renderMe();
        location.hash = '#exam/' + e.id; route();
      } catch (err) { toast(err.message, true); if (err.code === 'NO_CREDITS') setTimeout(() => { location.hash = '#account'; }, 1500); }
    };
    const unpub = $('#unpubBtn');
    if (unpub) unpub.onclick = async () => { await api('/teacher/exams/' + x.id, { publish: false }); toast('Unpublished: students no longer see it.'); route(); };
    if (x) {
      $('#shareBtn').onclick = async () => { try { await save(); } catch (err) { toast(err.message, true); return; } shareDialog(x); };
      $('#dupBtn').onclick = async () => { const r = await api('/teacher/exams/' + x.id, { duplicate: true }); toast('Copy created as a draft'); location.hash = '#exam/' + r.exam.id; };
      $('#delBtn').onclick = async () => {
        if (!(await App.confirmBox('Delete exam?', 'Delete "' + x.title + '"? All of its results are deleted too. This cannot be undone.', 'Delete exam', true))) return;
        await api('/teacher/exams/' + x.id, { delete: true, confirmDeleteResults: true }); toast('Exam deleted'); location.hash = '#exams';
      };
    }
  }

  // ───────── Results ─────────
  const STATUS_TAG = { SUBMITTED: '<span class="tag ok">Submitted</span>', VOIDED: '<span class="tag bad">Voided</span>', IN_PROGRESS: '<span class="tag">In progress</span>', EXPIRED: '<span class="tag grey" title="The time ran out and nothing was submitted. Open Answers to help the student.">Time ran out (not submitted)</span>' };
  async function viewResults(id) {
    const r = await api('/teacher/exams/' + id + '/results');
    const sub = r.attempts.filter((a) => a.status === 'SUBMITTED');
    const avg = sub.length ? Math.round(sub.reduce((s, a) => s + (a.percent || 0), 0) / sub.length * 10) / 10 : null;
    view.innerHTML = `<div class="row" style="justify-content:space-between;margin-bottom:12px"><h1 style="margin:0">${esc(r.exam.title)} — results</h1>
      <div class="row"><a class="btn" href="#exam/${id}">Edit exam</a><a class="btn" href="/api/teacher/exams/${id}/export.csv">Download results (CSV)</a>
      <a class="btn" href="/api/teacher/exams/${id}/export.csv?perq=1" title="One row per student: the points of each question, the parts and the total">Download scores per question (CSV)</a>
      <a class="btn" href="/api/teacher/exams/${id}/export.csv?detail=1">Download all answers (CSV)</a>${r.attempts.some((a) => a.pictures || a.clips)
        ? `<a class="btn" id="evidenceAll" href="/api/teacher/exams/${id}/evidence.zip" title="Camera pictures and sound clips, one folder per student (a .zip file)">⬇ Pictures &amp; sound (.zip)</a>` : ''}</div></div>
      <div class="note ${r.exam.showScore ? 'ok' : 'warn'} row" id="scoreRelease" style="justify-content:space-between;align-items:center;margin-bottom:12px">
        <span>${r.exam.showScore ? '<b>Scores are released:</b> students see their score on their page' + (sub.some((a) => a.pending_essays) ? ' (essays not yet graded show as "to be graded")' : '') + '.'
          : '<b>Scores are hidden</b> from students. Release them when you are done checking' + (sub.some((a) => a.pending_essays) ? ' (essays still to grade: ' + sub.reduce((s, a) => s + (a.pending_essays || 0), 0) + ')' : '') + '.'}</span>
        <button type="button" class="btn${r.exam.showScore ? '' : ' primary'}" id="releaseBtn">${r.exam.showScore ? 'Hide scores' : 'Release scores to students'}</button></div>
      ${r.exam.essays ? `<div class="panel" style="margin-bottom:16px"><div class="hd"><h3>Essays <span class="muted small">(${r.exam.essays} answer${r.exam.essays === 1 ? '' : 's'})</span></h3></div>
        <p class="small" style="margin:0 0 8px">Grade the essays outside Exam Wizard (by hand, or with an AI such as Claude or ChatGPT and your rubric), then upload the points.
          The sheet has a <b>code</b> per answer instead of names, so no student names go to an AI.</p>
        <div class="row"><a class="btn" id="essaySheet" href="/api/teacher/exams/${id}/essays.csv">⬇ Essay grading sheet (CSV)</a>
          <label class="btn" style="margin:0">⬆ Upload essay scores<input type="file" id="essayUpload" accept=".csv,text/csv" hidden></label></div></div>` : ''}
      <div class="statgrid" style="margin-bottom:16px">
        <div class="stat"><b>${sub.length}</b><span>Submitted</span></div>
        <div class="stat"><b>${avg === null ? '—' : avg + '%'}</b><span>Average</span></div>
        <div class="stat"><b>${r.attempts.filter((a) => a.status === 'IN_PROGRESS').length}</b><span>In progress</span></div>
        <div class="stat"><b>${r.attempts.filter((a) => a.status === 'VOIDED').length}</b><span>Voided</span></div>
        <div class="stat"><b>${r.notStarted.length}</b><span>Not started</span></div>
        <div class="stat"><b>${sub.reduce((s, a) => s + (a.pending_essays || 0), 0)}</b><span>Essays to grade</span></div>${sub.some((a) => a.to_check) ? `<div class="stat"><b>${sub.reduce((s, a) => s + (a.to_check || 0), 0)}</b><span>Answers to check</span></div>` : ''}</div>
      ${r.offline ? offlinePanel(r.offline, id) : ''}
      ${r.exam.paperMode ? '<div class="panel" id="papersPanel" style="margin-bottom:16px"><div class="bd">Loading papers…</div></div>' : ''}
      <div class="panel"><div class="hd"><h3>Attempts <span class="muted small">(${r.attempts.length})</span></h3>
        ${r.attempts.length > 1 ? `<div class="toolbar">${r.attempts.length > 5 ? `<input type="search" id="aFind" placeholder="Find a student…" aria-label="Find a student" style="width:200px">
          <select id="aStatus" aria-label="Show"><option value="">All</option><option value="SUBMITTED">Submitted</option><option value="VOIDED">Voided</option><option value="IN_PROGRESS">In progress</option><option value="EXPIRED">Not submitted</option></select>` : ''}
          <select id="aSort" aria-label="Sort by"><option value="name">Sort: Name (A–Z)</option><option value="name-desc">Name (Z–A)</option><option value="start">Started: earliest first</option><option value="start-desc">Started: latest first</option>
            <option value="end">Finished: earliest first</option><option value="end-desc">Finished: latest first</option><option value="dur">Time taken: shortest first</option><option value="dur-desc">Time taken: longest first</option>
            <option value="score-desc">Score: highest first</option><option value="score">Score: lowest first</option></select></div>` : ''}</div>
      <div class="tablewrap"><table class="list results"><thead><tr><th class="sortable" data-sort="name" title="Sort by name">Student</th><th class="sortable" data-sort="score-desc" title="Sort by score">Result</th><th class="sortable" data-sort="start" title="Sort by start time (click again: finish time)">Time</th><th>Notes</th><th></th></tr></thead><tbody id="aRows">
      ${r.attempts.length ? r.attempts.map((a) => {
        const reason = String(a.void_reason || '');
        const shortReason = reason.replace(/\s*\([^)]*\)\s*/g, ' ').trim();
        const mins = a.submitted_at ? Math.max(1, Math.round((new Date(a.submitted_at) - new Date(a.started_at)) / 60000)) : null;
        const sameDay = a.submitted_at && new Date(a.submitted_at).toDateString() === new Date(a.started_at).toDateString();
        const endText = a.submitted_at ? (sameDay ? new Date(a.submitted_at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : App.fmtDate(a.submitted_at)) : '';
        const startMs = new Date(a.started_at).getTime(), endMs = a.submitted_at ? new Date(a.submitted_at).getTime() : '';
        return `<tr data-status="${esc(a.status)}" data-name="${esc(a.student_name.toLowerCase())}" data-start="${startMs}" data-end="${endMs}" data-dur="${endMs ? endMs - startMs : ''}" data-score="${a.percent === null || a.percent === undefined ? '' : a.percent}" data-find="${esc((a.student_name + ' ' + (a.student_no || '') + ' ' + (a.student_email || '')).toLowerCase())}">
        <td data-label="Student"><span class="person">${App.avatarHtml({ name: a.student_name, avatarUrl: a.avatarUrl }, 32)}<span><b>${esc(a.student_name)}</b><div class="small muted">${esc(a.student_no || a.student_email)}</div></span></span></td>
        <td data-label="Result">${STATUS_TAG[a.status] || esc(a.status)}${a.offline ? ' <span class="tag grey" title="Taken without internet from the downloaded copy">Offline</span>' : ''}${a.paper_code ? ' <span class="tag grey" title="Keyed in from the printed paper with this code">📝 ' + esc(a.paper_code) + '</span>' : ''}${a.no_photo ? ' <span class="tag warn" title="No photo was taken when keying in (camera not available)">No photo</span>' : ''}${a.is_retake ? ' <span class="tag grey">Retake</span>' : ''}${a.late ? ' <span class="tag warn">Late</span>' : ''}
          ${a.score !== null ? '<div class="score">' + a.score + ' / ' + a.max_score + ' <span class="muted">(' + a.percent + '%)</span></div>' : ''}${a.score !== null && a.part_scores ? '<div class="small muted partscores">' + a.part_scores.filter((p) => p.max > 0).map((p) => `<span title="${esc(p.title)}">${esc(partShort(p.title))}: ${p.bonus ? '+' + p.score + ' bonus' : p.score + '/' + p.max}${p.toGrade ? '*' : ''}</span>`).join(' · ') + '</div>' : ''}${a.pending_essays ? '<div class="small" style="color:var(--warn)">' + a.pending_essays + ' to grade</div>' : ''}${a.to_check ? '<div class="small" style="color:var(--warn)" title="Close spelling, a number just outside the range, or a different unit: open Answers to decide">⚠ ' + a.to_check + ' to check</div>' : ''}</td>
        <td data-label="Time" class="small"><div class="nowrap">${esc(App.fmtDate(a.started_at))}</div>${a.submitted_at ? '<div class="muted nowrap">→ ' + esc(endText) + ' · ' + mins + ' min</div>' : ''}</td>
        <td data-label="Notes" class="small">${shortReason ? '<div class="bad-text" title="' + esc(reason) + '">' + esc(shortReason) + '</div>' : ''}${a.focus_warnings ? '<div>' + a.focus_warnings + ' tab warning' + (a.focus_warnings === 1 ? '' : 's') + '</div>' : ''}${a.left_count ? '<div class="leftcount" title="' + (a.paper_code ? 'Left the key-in page (another tab or app) while keying in. Compare the paper with what was keyed in.' : 'Switching tabs or apps was allowed in this exam.') + ' See Answers → Events for each time.">↗ Left the ' + (a.paper_code ? 'key-in' : 'exam') + ' page ' + a.left_count + '×</div>' : ''}${a.warnings ? '<div>' + a.warnings + ' camera warning' + (a.warnings === 1 ? '' : 's') + '</div>' : ''}${a.hand_checks ? '<div class="bad-text" title="Keys or clicks while no hands were moving on camera: someone else may have been controlling the computer. See Answers → Events.">🖐 ' + a.hand_checks + ' to check (typing, hands not moving)</div>' : ''}${a.seb_note ? '<div title="' + esc(a.seb_note) + '">🔒 ' + (a.seb_note.includes('verified (') ? 'Safe Exam Browser ✓' : 'Safe Exam Browser (not verified)') + '</div>' : ''}${a.reconnects ? '<div>' + a.reconnects + ' reconnect' + (a.reconnects === 1 ? '' : 's') + '</div>' : ''}${Number(a.offline_ms) >= 60000 ? '<div title="The internet was down; the exam page stayed open and kept checking">📶 Offline ' + Math.round(a.offline_ms / 60000) + ' min</div>' : ''}${Array.isArray(a.review) && a.review.length ? '<div style="color:var(--bad)" title="' + esc(a.review.join('\n')) + '">⚠ Check: ' + esc(a.review[0]) + (a.review.length > 1 ? ' (+' + (a.review.length - 1) + ' more)' : '') + '</div>' : ''}${a.receipt ? '<div class="muted">Receipt ' + esc(a.receipt) + '</div>' : ''}${a.page_errors ? '<div style="color:var(--warn)" title="The exam page had an unexpected problem; see Answers → Events (PAGE_ERROR)">⚠ Page problem (' + a.page_errors + ')</div>' : ''}${a.sent_late ? '<div style="color:var(--warn)" title="Finished while offline; the answers were sent when the internet came back. See Answers → Events.">⏳ Sent after the internet came back</div>' : ''}<div class="muted">${esc(a.device || '')}</div></td>
        <td class="actions"><button type="button" class="btn small" data-answers="${a.id}">Answers</button>${a.pictures || a.clips
          ? `<div class="small muted" title="Saved camera pictures and sound clips">${a.pictures ? '📷 ' + a.pictures : ''}${a.pictures && a.clips ? ' · ' : ''}${a.clips ? '🎙 ' + a.clips : ''}</div>` : ''}
          ${a.status !== 'IN_PROGRESS' ? `<label class="check small" title="Let this student take the exam again"><input type="checkbox" data-retake="${a.id}"${a.allow_retake ? ' checked' : ''}> Allow retake</label>` : ''}</td></tr>`;
      }).join('')
      : '<tr><td colspan="5"><div class="empty">Nobody has started this exam yet.</div></td></tr>'}
      <tr id="aNone" hidden><td colspan="5"><div class="empty">No students match.</div></td></tr></tbody></table></div></div>
      ${r.notStarted.length ? `<div class="panel" style="margin-top:16px"><div class="hd"><h3>Not started (${r.notStarted.length})</h3></div><div class="tablewrap"><table class="list notstarted"><thead><tr><th class="num">#</th><th>Student</th><th>Student no.</th><th>Email</th></tr></thead><tbody>
        ${r.notStarted.map((s, i) => `<tr><td class="num muted">${i + 1}</td><td><span class="person">${App.avatarHtml(s, 32)}${esc(s.name)}</span></td><td class="nowrap">${esc(s.student_no || '—')}</td><td class="small">${esc(s.email)}</td></tr>`).join('')}
        </tbody></table></div></div>` : ''}`;
    $$('[data-retake]').forEach((c) => c.onchange = async () => {
      await api('/teacher/exams/' + id + '/attempts/' + c.dataset.retake, { allowRetake: c.checked });
      toast(c.checked ? 'Retake allowed: the student can open the exam again.' : 'Retake turned off');
    });
    $$('[data-answers]').forEach((b) => b.onclick = () => attemptDialog(id, b.dataset.answers));
    $('#releaseBtn').onclick = async () => {
      const on = !r.exam.showScore;
      const go = async () => {
        await api('/teacher/exams/' + id, { showScore: on });
        toast(on ? 'Scores released: students now see their scores.' : 'Scores hidden from students.');
        viewResults(id);
      };
      const left = sub.reduce((s, a) => s + (a.pending_essays || 0), 0);
      if (!on || !left) return go();
      dialog('Release scores now?', `<p style="margin-top:0">${left} essay${left === 1 ? ' is' : 's are'} not graded yet. Until you grade ${left === 1 ? 'it' : 'them'}, those students see a score without the essay points, marked "to be graded".</p>`,
        { buttons: [{ label: 'Cancel' }, { label: 'Release now', primary: true, onClick: go }] });
    };
    if ($('#papersPanel')) TeamUI.papersPanel($('#papersPanel'), id).catch((e) => { $('#papersPanel').innerHTML = '<div class="bd note bad">' + esc(e.message) + '</div>'; });
    if ($('#essayUpload')) $('#essayUpload').onchange = async (e) => {
      const f = e.target.files[0]; e.target.value = ''; if (!f) return;
      essayUploadDialog(id, await f.text());
    };
    if ($('#helperLinks')) $('#helperLinks').onclick = () => helperLinksDialog(id);
    if ($('#examDaySheet')) $('#examDaySheet').onclick = () => examDaySheet(id, r.offline);
    const off = $('[data-offfile]');
    if (off) off.onchange = async () => {
      const f = off.files[0]; if (!f) return;
      let file;
      try { file = JSON.parse(await f.text()); } catch (err) { toast('That is not an answer file from Exam Wizard.', true); off.value = ''; return; }
      try {
        const res = await api('/teacher/exams/' + id + '/offline-answers', { file });
        toast((file.student && file.student.name ? file.student.name + ': ' : '') + (res.result.status === 'VOIDED' ? 'received (voided)' : 'received' + (res.result.score !== undefined ? ', score ' + res.result.score + ' / ' + res.result.maxScore : '')));
        viewResults(id);
      } catch (err) { toast(err.message, true); off.value = ''; }
    };
    const filterRows = () => {
      const q = ($('#aFind').value || '').trim().toLowerCase(), st = $('#aStatus').value;
      let shown = 0;
      $$('#aRows tr[data-status]').forEach((tr) => { const ok = (!q || tr.dataset.find.includes(q)) && (!st || tr.dataset.status === st); tr.hidden = !ok; if (ok) shown++; });
      $('#aNone').hidden = shown > 0;
    };
    if ($('#aFind')) { $('#aFind').oninput = filterRows; $('#aStatus').onchange = filterRows; }
    // Sorting: the menu, or click a column title. Rows without a value (e.g. not finished) go last.
    const sortRows = (how) => {
      const desc = how.endsWith('-desc'), key = how.replace('-desc', '');
      const rows = $$('#aRows tr[data-status]');
      const val = (tr) => key === 'name' ? tr.dataset.name : (tr.dataset[key] === '' ? null : Number(tr.dataset[key]));
      rows.sort((x, y) => {
        const a = val(x), b = val(y);
        if (a === null && b === null) return x.dataset.name.localeCompare(y.dataset.name);
        if (a === null) return 1;
        if (b === null) return -1;
        const c = key === 'name' ? a.localeCompare(b) : a - b;
        return (desc ? -c : c) || x.dataset.name.localeCompare(y.dataset.name);
      });
      const tbody = $('#aRows'), none = $('#aNone');
      rows.forEach((tr) => tbody.insertBefore(tr, none));
      $$('th.sortable').forEach((th) => th.classList.toggle('on', th.dataset.sort.replace('-desc', '') === key || (th.dataset.sort === 'start' && key === 'end')));
      if ($('#aSort')) $('#aSort').value = how;
    };
    if ($('#aSort')) $('#aSort').onchange = () => sortRows($('#aSort').value);
    const nextSort = { name: 'name', 'score-desc': 'score', score: 'score-desc', start: 'start-desc', 'start-desc': 'end', end: 'end-desc', 'end-desc': 'start' };
    $$('th.sortable').forEach((th) => { th.onclick = () => {
      const cur = $('#aSort') ? $('#aSort').value : 'name';
      const group = th.dataset.sort.replace('-desc', '');
      const inGroup = group === 'start' ? ['start', 'start-desc', 'end', 'end-desc'].includes(cur) : cur.replace('-desc', '') === group;
      sortRows(inGroup ? (group === 'name' ? (cur === 'name' ? 'name-desc' : 'name') : nextSort[cur]) : th.dataset.sort);
    }; });
  }

  /** Offline exam: who has downloaded their copy, who has sent their answers, who still needs to. */
  function offlinePanel(o, examId) {
    const names = (list) => list.map((s) => esc(s.name) + (s.studentNo ? ' <span class="muted">(' + esc(s.studentNo) + ')</span>' : '')).join(', ');
    return `<div class="panel" style="margin-bottom:16px"><div class="hd"><h3>📥 Offline copies</h3>
      <div class="toolbar"><a class="btn small primary" href="/collect?exam=${examId}" target="_blank" rel="noopener" title="Open the scanner on your phone: scan the QR code on each student's screen">📷 Scan answers (QR)</a>
        <button type="button" class="btn small" id="helperLinks" title="A link for student assistants: they can only scan answers for this exam">👥 Helper links</button>
        <button type="button" class="btn small" id="examDaySheet" title="Print: the password, the steps for the room, and an attendance sheet with a column for receipt codes">🖨 Exam-day sheet</button></div></div><div class="bd">
      <div class="statgrid" style="margin-bottom:8px"><div class="stat"><b>${o.downloaded} / ${o.enrolled}</b><span>Downloaded</span></div>
        <div class="stat"><b>${o.sent}</b><span>Answers received</span></div><div class="stat"><b>${o.waiting.length}</b><span>Downloaded, not sent yet</span></div></div>
      ${o.notDownloaded.length ? `<details><summary class="small" style="cursor:pointer"><b>Not downloaded yet (${o.notDownloaded.length})</b>: remind them to open the exam link with internet and click <i>Download for offline</i></summary><p class="small">${names(o.notDownloaded)}</p></details>` : '<p class="small" style="color:var(--ok)">✓ Every student in the class has downloaded it.</p>'}
      ${o.outdated.length ? `<div class="note warn small" style="margin-top:6px">${o.outdated.length} student${o.outdated.length === 1 ? '' : 's'} downloaded it before you changed the password and must download it again: ${names(o.outdated)}</div>` : ''}
      ${o.waiting.length ? `<details style="margin-top:6px"><summary class="small" style="cursor:pointer"><b>Downloaded, answers not received yet (${o.waiting.length})</b></summary><p class="small">${names(o.waiting)}</p></details>` : ''}
      <div class="row" style="gap:6px;align-items:center;margin-top:8px"><label class="btn small" style="margin:0">Upload an answer file<input type="file" accept=".json,application/json" data-offfile hidden></label>
        <span class="small muted">for a student who finished offline and cannot get internet (their "Save a copy of my answers" file)</span></div>
    </div></div>`;
  }

  /** A printable page for the exam room: password, steps, and the attendance sheet with receipt codes. */
  async function examDaySheet(examId, off) {
    const w = window.open('', '_blank');
    if (!w) { toast('Allow pop-ups for this site to open the sheet.', true); return; }
    const x = (await api('/teacher/exams/' + examId)).exam;
    const cls = (await api('/teacher/classes')).classes.find((c) => c.id === x.class_id) || {};
    const when = (x.start_at ? App.fmtDate(x.start_at) : '') + (x.end_at ? ' – ' + App.fmtDate(x.end_at) : '');
    const rows = (off.students || []).map((s, i) => `<tr><td>${i + 1}</td><td>${esc(s.name)}</td><td>${esc(s.studentNo || '')}</td><td class="c">${s.downloaded ? '✓' : '—'}</td><td></td><td></td></tr>`).join('');
    w.document.write(`<!DOCTYPE html><html><head><meta charset="utf-8"><title>Exam-day sheet: ${esc(x.title)}</title><style>
      body { font: 13px/1.45 Arial, sans-serif; color: #111; margin: 18mm 14mm; } h1 { font-size: 20px; margin: 0 0 2px; } h2 { font-size: 15px; margin: 16px 0 6px; }
      .pw { border: 2px dashed #23558c; padding: 8px 12px; display: inline-block; margin: 8px 0; } .pw b { font-size: 26px; letter-spacing: 4px; color: #23558c; }
      ol { margin: 4px 0 0 18px; padding: 0; } li { margin: 3px 0; } table { border-collapse: collapse; width: 100%; margin-top: 6px; }
      th, td { border: 1px solid #999; padding: 5px 6px; text-align: left; } th { background: #eee; } td.c { text-align: center; } td:nth-child(5) { width: 24%; } td:nth-child(6) { width: 18%; }
      .muted { color: #555; } @media print { .noprint { display: none; } h2 { break-after: avoid; } tr { break-inside: avoid; } }
    </style></head><body>
      <p class="noprint"><button onclick="print()">🖨 Print</button></p>
      <h1>${esc(x.title)}</h1><div class="muted">${esc(cls.name || '')}${cls.section ? ' — ' + esc(cls.section) : ''} · ${esc(when)} · ${x.time_limit_min ? x.time_limit_min + ' minutes' : 'no time limit'}</div>
      <div class="pw">Password (say it only when everyone is ready): <b>${esc(x.password || '(none set)')}</b></div>
      <div class="muted">Downloaded so far: ${off.downloaded} of ${off.enrolled} students.${off.notDownloaded.length ? ' Not yet: ' + off.notDownloaded.map((s) => esc(s.name)).join(', ') + '.' : ''}</div>
      <h2>In the room</h2>
      <ol>
        <li>Students open the exam on the device they downloaded it on, in the same browser: their bookmark, the exam link, or <b>${esc(location.host)}/offline</b>. No internet is needed.</li>
        <li>When everyone is seated and ready, say the password. They type it, tick the rules box and click <b>Start exam</b>.</li>
        <li>When a student finishes, the screen shows a <b>receipt code</b> (like 4F7-K2A). Write it in the table below.</li>
        <li>Hand-in: the answers are sent by themselves when the device is online. Without internet, scan the student's <b>QR code</b>: Results → Offline copies → <b>Scan answers</b> (or a helper link).</li>
        <li>If a device fails: let the student continue on paper or a spare device; afterwards use <b>Help this student</b> in Results (more time, continue, or upload their answer file).</li>
        <li>After the exam: open Results. Check <b>Offline copies</b> (who has not sent yet) and the <b>⚠ Check</b> notes. Compare receipt codes with this sheet.</li>
      </ol>
      <h2>Attendance and receipt codes</h2>
      <table><thead><tr><th>#</th><th>Student</th><th>Student no.</th><th>Downloaded</th><th>Receipt code</th><th>Signature</th></tr></thead><tbody>${rows || '<tr><td colspan="6">No students in this class yet.</td></tr>'}</tbody></table>
      <p class="muted" style="margin-top:10px">Printed ${esc(new Date().toLocaleString())} from Exam Wizard. Keep this sheet: the receipt codes prove which answers each student handed in.</p>
    </body></html>`);
    w.document.close();
  }

  /** Collector links: helpers scan the answer QR codes for this exam only, without an account, until the chosen time. */
  async function helperLinksDialog(examId) {
    const r = await api('/teacher/exams/' + examId + '/collectors');
    const live = r.links.filter((l) => !l.revoked && new Date(l.expires_at) > new Date());
    const d = dialog('Helper links (scan answers)', `<p class="small">Send a helper link to a student assistant. It opens only the QR scanner for <b>this exam</b>: no scores, no other exams. It stops working at the time you choose, or when you turn it off.</p>
      <div class="row" style="gap:6px;align-items:end;flex-wrap:wrap"><div class="field" style="margin:0"><label for="hlName">Helper's name <span class="muted">(optional)</span></label><input type="text" id="hlName" placeholder="e.g. Ana (assistant)"></div>
        <div class="field" style="margin:0"><label for="hlHours">Valid for</label><select id="hlHours"><option value="4">4 hours</option><option value="8" selected>8 hours</option><option value="24">1 day</option><option value="72">3 days</option></select></div>
        <button type="button" class="btn primary" id="hlMake">Make a link</button></div>
      <div id="hlNew" style="margin-top:10px"></div>
      <h3 style="margin-top:14px">Links</h3>
      ${r.links.length ? '<table class="list"><tbody>' + r.links.map((l) => {
        const on = !l.revoked && new Date(l.expires_at) > new Date();
        return `<tr><td>${esc(l.label || 'Helper')}<div class="small muted">${on ? 'until ' + esc(App.fmtDate(l.expires_at)) : l.revoked ? 'turned off' : 'expired'} · ${l.scans} scanned</div></td>
          <td class="actions">${on ? `<button type="button" class="btn small danger" data-hloff="${l.id}">Turn off</button>` : ''}</td></tr>`;
      }).join('') + '</tbody></table>' : '<p class="small muted">No links yet.</p>'}
      ${live.length ? '<p class="small muted">The link itself is shown only once, when you make it.</p>' : ''}`, { wide: true, buttons: [{ label: 'Close' }] });
    $('#hlMake', d.el).onclick = async () => {
      try {
        const x = await api('/teacher/exams/' + examId + '/collectors', { label: $('#hlName', d.el).value, hours: $('#hlHours', d.el).value });
        const url = location.origin + x.link;
        $('#hlNew', d.el).innerHTML = `<div class="note ok small"><b>New link</b> (valid ${x.hours} hours). Copy it and send it to your helper:<div class="row" style="gap:6px;margin-top:6px">
          <input type="text" readonly value="${esc(url)}" id="hlUrl" style="flex:1"><button type="button" class="btn small" id="hlCopy">Copy</button></div></div>`;
        $('#hlCopy', d.el).onclick = () => App.copyText(url);
      } catch (e) { toast(e.message, true); }
    };
    $$('[data-hloff]', d.el).forEach((b) => b.onclick = async () => {
      await api('/teacher/exams/' + examId + '/collectors', { revoke: b.dataset.hloff }); toast('Link turned off'); d.close(); helperLinksDialog(examId);
    });
  }

  /** "Help this student": extra time / let them continue, submit saved answers, upload an answer file, count as on time. */
  function helpPanel(a) {
    if (a.status === 'SUBMITTED') {
      return a.late ? '<div class="note warn small" style="margin-bottom:10px">Marked <b>Late</b>. <button type="button" class="btn small" data-help="ontime">Count as on time</button></div>' : '';
    }
    const draft = a.draft_answers ? Object.values(a.draft_answers).filter((v) => String(v === null || v === undefined ? '' : v).trim() !== '').length : 0;
    const going = a.status === 'IN_PROGRESS';
    return `<div class="helpbox"><b>Help this student</b> <span class="small muted">(e.g. the device crashed or the internet failed)</span>
      <div class="row" style="gap:6px;align-items:center;margin-top:8px"><label for="helpMin" class="small" style="margin:0">${going ? 'Give extra time:' : 'Let them continue, with'}</label>
        <input type="number" id="helpMin" min="0" max="600" value="${going ? 10 : 15}" style="width:80px"> <span class="small">minutes</span>
        <button type="button" class="btn small primary" data-help="continue">${going ? 'Add time' : 'Let them continue'}</button></div>
      ${going ? '' : '<div class="hint">Same questions; the answers saved so far are kept' + (a.status === 'VOIDED' ? ', and the camera and tab-switch warnings start again from zero' : '') + '. The student opens the exam link again within 30 minutes.</div>'}
      <div class="row" style="gap:6px;align-items:center;margin-top:8px">${draft ? `<span class="small">${draft} answer${draft === 1 ? '' : 's'} saved on the server (${esc(App.fmtDate(a.draft_at))}).</span>
        <button type="button" class="btn small" data-help="draft">Submit these answers</button>` : '<span class="small muted">No answers saved on the server yet.</span>'}</div>
      <div class="row" style="gap:6px;align-items:center;margin-top:8px"><label class="btn small" style="margin:0">Upload an answer file<input type="file" accept=".json,application/json" data-help="file" hidden></label>
        <span class="small muted">the file from the student's "Save a copy of my answers"</span></div></div>`;
  }

  // Parts in Results and the answers window: "Part II" from "Part II – Fill in the blank"
  const ROMAN_P = ['I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII', 'IX', 'X'];
  function partShort(title) { const m = /^\s*((?:part|section|test|set)\s+[A-Za-z0-9]{1,5})\b/i.exec(title || ''); return m ? m[1] : title; }
  const partOfType = (parts, type) => { let i = parts.findIndex((p) => !(p.topics || []).length && p.types.includes(type));
    if (i === -1) i = parts.findIndex((p) => !p.bonus && p.types.includes(type)); return i === -1 ? parts.length - 1 : i; };
  const partOfResp = (parts, x) => (x.part !== null && x.part !== undefined && x.part < parts.length ? x.part : partOfType(parts, x.type));
  /** The part heading before answer i (when a new part starts there), with that part's score. */
  function respPart(r, i) {
    const parts = r.parts || [];
    if (!parts.length) return '';
    const k = partOfResp(parts, r.responses[i]);
    if (i > 0 && partOfResp(parts, r.responses[i - 1]) === k) return '';
    const mine = r.responses.filter((x) => partOfResp(parts, x) === k);
    const got = Math.round(mine.reduce((s, x) => s + (Number(x.points_earned) || 0), 0) * 100) / 100, max = Math.round(mine.reduce((s, x) => s + Number(x.max_points), 0) * 100) / 100;
    return `<h3 class="resp-part">${esc(parts[k].title)} <span class="muted small">${parts[k].bonus ? '+' + got + ' bonus (of ' + max + ')' : got + ' / ' + max}${mine.some((x) => x.points_earned === null) ? ' (essays to grade)' : ''}</span></h3>`;
  }
  /** Numbering restarts in each part. */
  function respNo(r, i) {
    const parts = r.parts || [];
    if (!parts.length) return i + 1;
    const k = partOfResp(parts, r.responses[i]);
    let n = 0; for (let j = i; j >= 0 && partOfResp(parts, r.responses[j]) === k; j--) n++;
    return n;
  }

  /** Upload of the essay grading sheet: a preview first, saved only with "Save". */
  async function essayUploadDialog(examId, csv) {
    let p;
    try { p = await api('/teacher/exams/' + examId + '/essay-scores', { csv }); } catch (err) { toast(err.message, true); return; }
    const fmt = (v) => (v === null ? '<span class="muted">not graded</span>' : v);
    dialog('Upload essay scores: check before saving', `
      <p style="margin-top:0"><b>${p.changes.length}</b> essay score${p.changes.length === 1 ? '' : 's'} will be saved${p.same ? ', ' + p.same + ' unchanged' : ''}${p.blank ? ', ' + p.blank + ' row' + (p.blank === 1 ? '' : 's') + ' without points (left as they are)' : ''}${p.notInFile ? ', ' + p.notInFile + ' essay' + (p.notInFile === 1 ? '' : 's') + ' not in the file' : ''}.</p>
      ${p.problems.length ? '<div class="note bad small" style="margin-bottom:10px"><b>Not saved (' + p.problems.length + '):</b><br>' + p.problems.map(esc).join('<br>') + '</div>' : ''}
      ${p.changes.length ? `<div class="tablewrap" style="max-height:50vh;overflow:auto"><table class="list" id="essayPreview"><thead><tr><th>Student</th><th>Question</th><th class="num">Before</th><th class="num">New</th><th>Comment</th></tr></thead><tbody>
        ${p.changes.map((c) => `<tr><td class="nowrap">${esc(c.name)}</td><td class="small">${esc(c.question)}</td><td class="num">${fmt(c.before)}</td><td class="num"><b>${c.points}</b> / ${c.max}</td><td class="small">${esc(c.comment || '')}</td></tr>`).join('')}
        </tbody></table></div>
        <p class="small muted">Tip: look over the highest and lowest scores before saving. You can still change any score later in the student's Answers window.</p>` : ''}`, {
      buttons: [{ label: 'Cancel' }].concat(p.changes.length ? [{ label: 'Save ' + p.changes.length + ' score' + (p.changes.length === 1 ? '' : 's'), primary: true, onClick: async () => {
        const s = await api('/teacher/exams/' + examId + '/essay-scores', { csv, save: true });
        toast('Saved ' + s.saved + ' essay score' + (s.saved === 1 ? '' : 's') + ' for ' + s.students + ' student' + (s.students === 1 ? '' : 's') + '.');
        viewResults(examId);
      } }] : []),
    });
  }

  async function attemptDialog(examId, attemptId) {
    const r = await api('/teacher/exams/' + examId + '/attempts/' + attemptId);
    const a = r.attempt;
    const d = dialog(a.student_name + ' — answers', `<div class="row small" style="margin-bottom:10px">${STATUS_TAG[a.status] || ''} ${a.score !== null ? '<b>' + a.score + ' / ' + a.max_score + ' (' + a.percent + '%)</b>' : ''}
        <span class="muted">Started ${esc(App.fmtDate(a.started_at))}${a.submitted_at ? ' · submitted ' + esc(App.fmtDate(a.submitted_at)) : ''}</span></div>
      ${a.void_reason ? '<div class="note bad" style="margin-bottom:10px">Voided: ' + esc(a.void_reason) + '</div>' : ''}
      ${Array.isArray(a.review) && a.review.length ? '<div class="note bad small" style="margin-bottom:10px"><b>Please check (offline exam):</b><ul style="margin:4px 0 0 18px">' + a.review.map((t) => '<li>' + esc(t) + '</li>').join('') + '</ul></div>' : ''}
      ${a.receipt ? '<div class="small" style="margin-bottom:8px">Receipt code shown to the student: <b style="letter-spacing:1px">' + esc(a.receipt) + '</b> (compare with your attendance sheet)</div>' : ''}
      ${helpPanel(a)}
      ${r.responses.length ? r.responses.map((x, i) => `${respPart(r, i)}<div class="resp"><div class="row" style="justify-content:space-between"><b>Question ${respNo(r, i)}</b><span class="tag">${TYPE_SHORT[x.type]}</span></div>
        <div class="q">${esc(x.question_text)}</div>
        <div class="small muted">Answer</div><div class="a">${esc(x.student_answer) || '<span class="muted">(no answer)</span>'}</div>
        ${x.type !== 'ESSAY' ? `<div class="small" style="margin-top:6px">Correct answer: ${esc(x.correct_answer)} — ${x.is_correct ? '<span class="tag ok">Correct</span>' : '<span class="tag bad">Wrong</span>'}</div>`
          : (x.correct_answer ? '<div class="small muted" style="margin-top:6px">Model answer: ' + esc(x.correct_answer) + '</div>' : '')}
        ${x.feedback ? '<div class="small" style="margin-top:6px"><b>Comment (grading sheet):</b> ' + esc(x.feedback) + '</div>' : ''}
        ${x.note ? `<div class="note warn small" style="margin-top:6px">⚠ ${esc(x.note)} <button type="button" class="btn small" data-give="${i}" data-max="${x.max_points}">Give full points</button></div>` : ''}
        <div class="row" style="margin-top:8px"><label for="pts${i}" style="margin:0">Points</label><input type="number" id="pts${i}" data-pts="${x.question_id}" min="0" max="${x.max_points}" step="0.5"
          value="${x.points_earned === null ? '' : x.points_earned}" style="width:90px"${x.type === 'ESSAY' && x.points_earned === null ? ' placeholder="grade"' : ''}> <span class="muted">/ ${x.max_points}</span></div></div>`).join('')
        : '<div class="empty">No answers recorded (the exam was not submitted).</div>'}
      <h3 style="margin-top:14px">Events</h3>${r.events.length ? '<table class="list"><tbody>' + r.events.map((e) => `<tr><td class="nowrap small">${esc(App.fmtDate(e.at))}</td><td><b>${esc(e.event)}</b><div class="small muted">${esc(e.detail)}</div></td></tr>`).join('') + '</tbody></table>' : '<p class="muted small">No events.</p>'}
      ${(r.snapshots || []).length ? `<div class="row" style="margin-top:14px"><a class="btn small" href="/api/teacher/exams/${examId}/attempts/${attemptId}/evidence.zip" id="evidenceOne">⬇ Download this student's pictures &amp; sound (.zip)</a></div>` : ''}
      ${(r.snapshots || []).some((sn) => sn.kind === 'audio') ? '<h3 style="margin-top:14px">Sound clips</h3><div class="clips">' + r.snapshots.filter((sn) => sn.kind === 'audio').map((sn) => {
        const u = '/api/teacher/exams/' + examId + '/attempts/' + attemptId + '/snapshots/' + sn.id;
        return `<div class="clip"><audio controls preload="none" src="${u}"></audio><span class="small"><b>${sn.event === 'SOUND' ? 'Talking or noise heard' : 'Random clip'}</b> · ${esc(App.fmtDate(sn.at))}${sn.secs ? ' · ' + Math.round(sn.secs) + ' s' : ''}</span></div>`;
      }).join('') + '</div>' : ''}
      ${(r.snapshots || []).some((sn) => sn.kind === 'page') ? '<h3 style="margin-top:14px">Photos of the paper <span class="small muted">(read by AI when keying in; compare them with the answers above)</span></h3><div class="snaps">' + r.snapshots.filter((sn) => sn.kind === 'page').map((sn, k) => {
        const u = '/api/teacher/exams/' + examId + '/attempts/' + attemptId + '/snapshots/' + sn.id;
        return `<a href="${u}" target="_blank" rel="noopener" class="snap"><img src="${u}" alt="Photo of page ${k + 1} of the paper" loading="lazy"><span><b>Page photo ${k + 1}</b><br>${esc(App.fmtDate(sn.at))}</span></a>`;
      }).join('') + '</div>' : ''}
      ${(r.snapshots || []).some((sn) => sn.kind !== 'audio' && sn.kind !== 'page') ? '<h3 style="margin-top:14px">Camera snapshots</h3><div class="snaps">' + r.snapshots.filter((sn) => sn.kind !== 'audio' && sn.kind !== 'page').map((sn) => {
        const u = '/api/teacher/exams/' + examId + '/attempts/' + attemptId + '/snapshots/' + sn.id;
        return `<a href="${u}" target="_blank" rel="noopener" class="snap${sn.kind === 'random' ? ' random' : ''}"><img src="${u}" alt="Camera snapshot" loading="lazy"><span><b>${sn.kind === 'random' ? 'Random check' : esc(sn.event)}</b><br>${esc(App.fmtDate(sn.at))}</span></a>`;
      }).join('') + '</div>' : ''}`, {
      wide: true,
      buttons: r.responses.length ? [{ label: 'Close' }, { label: 'Save points', primary: true, onClick: async (ov) => {
        const grade = {};
        $$('[data-pts]', ov).forEach((i) => { grade[i.dataset.pts] = i.value === '' ? null : i.value; });
        const res = await api('/teacher/exams/' + examId + '/attempts/' + attemptId, { grade });
        toast('Saved. Score: ' + res.attempt.score + ' / ' + res.attempt.max_score);
        viewResults(examId);
      } }] : [{ label: 'Close' }],
    });
    const helpAct = async (body, okText) => {
      try { const res = await api('/teacher/exams/' + examId + '/attempts/' + attemptId, body); toast(okText(res)); d.close(); viewResults(examId); }
      catch (err) { toast(err.message, true); }
    };
    if (window.EWQ) d.el.querySelectorAll('.resp .q').forEach((x) => EWQ.render(x));
    const hb = $('[data-help="continue"]', d.el);
    if (hb) hb.onclick = () => helpAct({ continueMinutes: $('#helpMin', d.el).value }, () => a.status === 'IN_PROGRESS' ? 'Extra time added. The student\'s timer updates within a minute.' : 'Done: the student can open the exam link again within 30 minutes and continue.');
    const hd = $('[data-help="draft"]', d.el);
    if (hd) hd.onclick = async () => {
      if (!(await App.confirmBox('Submit these answers?', 'The answers saved on the server will be graded and submitted for ' + a.student_name + '. The student cannot change them after this.', 'Submit'))) return;
      helpAct({ submitDraft: true }, (res) => 'Submitted. Score: ' + res.attempt.score + ' / ' + res.attempt.max_score);
    };
    const hf = $('[data-help="file"]', d.el);
    if (hf) hf.onchange = async () => {
      const f = hf.files[0]; if (!f) return;
      let file;
      try { file = JSON.parse(await f.text()); } catch (err) { toast('That is not an answer file from Exam Wizard.', true); hf.value = ''; return; }
      const n = file && file.answers ? Object.keys(file.answers).length : 0;
      if (!(await App.confirmBox('Use this answer file?', (file.student && file.student.name ? file.student.name + ': ' : '') + n + ' answers, finished ' + (file.finishedAt ? App.fmtDate(file.finishedAt) : '?') + '. They will be graded and submitted.', 'Submit'))) { hf.value = ''; return; }
      helpAct({ answerFile: file }, (res) => 'Submitted from the file. Score: ' + res.attempt.score + ' / ' + res.attempt.max_score);
    };
    const ht = $('[data-help="ontime"]', d.el);
    if (ht) ht.onclick = () => helpAct({ markOnTime: true }, () => 'Counted as on time');
    $$('[data-give]').forEach((b) => b.onclick = () => { $('#pts' + b.dataset.give).value = b.dataset.max; toast('Click "Save points" to keep it'); });
    return d;
  }

  // ───────── Account ─────────
  /** Credits to publish an exam (same rule as core.examCost on the server). */
  function examCost(limitMin, paper, perMin) {
    const m = Number(limitMin) || 0, p = Number(perMin) || 0;
    if (paper || m <= 0 || p <= 0) return 1;
    return Math.max(1, Math.ceil(m / p - 1e-9));
  }
  const costRule = (per) => (per ? '1 credit = ' + per + ' minutes of exam time (a ' + per * 2 + '-minute exam uses 2 credits; no time limit or paper exam: 1 credit). Editing later is free unless you make it longer.'
    : '1 credit = publish 1 exam. Editing and re-publishing it later is free.');
  const money = (n, cur) => { try { return new Intl.NumberFormat('en-PH', { style: 'currency', currency: cur || 'PHP' }).format(n); } catch (e) { return (cur || '') + ' ' + n; } };
  const methodName = (m) => ({ bank: 'Bank transfer', paypal: 'PayPal', paymongo: 'PayMongo (GCash, Maya or card)', other: 'GCash / other' })[m] || '';
  let paypalSdk = null;
  /** Loads PayPal's checkout script once. */
  function loadPayPal(clientId, currency) {
    if (window.paypal && window.paypal.Buttons) return Promise.resolve(window.paypal);
    if (!paypalSdk) paypalSdk = new Promise((resolve, reject) => {
      const sc = document.createElement('script');
      sc.src = 'https://www.paypal.com/sdk/js?client-id=' + encodeURIComponent(clientId) + '&currency=' + encodeURIComponent(currency) + '&intent=capture&components=buttons';
      sc.onload = () => (window.paypal ? resolve(window.paypal) : reject(new Error('PayPal not loaded')));
      sc.onerror = () => { paypalSdk = null; reject(new Error('PayPal not loaded')); };
      document.head.appendChild(sc);
    });
    return paypalSdk;
  }

  /** Back from PayMongo's page: add the credits (PayMongo may need a few seconds to mark the payment as paid). */
  async function confirmPaymongo(tries = 0) {
    if (tries === 0) history.replaceState(null, '', location.pathname + location.hash);
    try {
      const x = await api('/teacher/paymongo/confirm', {});
      if (x.added || x.days) { me.user = x.user; toast('Payment complete: ' + [x.added ? x.added + ' credits added' : '', x.days ? 'your ' + x.days + '-day pass is on' : ''].filter(Boolean).join(' and ') + '. Thank you!'); return viewAccount(); }
      if (x.held) { toast('Payment received, but the amount did not match the package. The administrator will check it and add your credits.', true); return viewAccount(); }
      if (x.waiting && tries < 4) return setTimeout(() => confirmPaymongo(tries + 1), 3000);
      if (x.waiting) toast('PayMongo has not confirmed the payment yet. Your credits will be added automatically once it does; check again in a few minutes.', true);
    } catch (e) { toast(e.message, true); }
  }

  async function viewAccount() {
    const r = await api('/teacher/account');
    me.user = r.user; renderMe();
    const a = r.user.access || {};
    view.innerHTML = `<div class="stack">
      <div class="panel"><div class="hd"><h2>My access</h2></div><div class="bd access">
        <div>${r.user.role === 'admin' ? '<b>Administrator</b>: you can publish without credits.' :
          a.timeOk ? '<span class="tag ok">Full access</span> until <b>' + esc(App.fmtDate(a.until)) + '</b>. Publishing is free during this time.' :
          '<span class="tag ' + (a.credits ? 'ok' : 'warn') + '">' + (a.credits || 0) + ' credit' + (a.credits === 1 ? '' : 's') + '</span> ' + esc(costRule(r.creditMinutes)) + ' Without enough credits an exam cannot be published.'}</div></div></div>
      <div class="grid2">
        <div class="panel"><div class="hd"><h3>Redeem an access code</h3></div><div class="bd">
          <div class="field"><label for="code">Access code</label><input type="text" id="code" autocomplete="off" placeholder="e.g. TABC-DEFG" style="text-transform:uppercase"></div>
          <button type="button" class="btn primary" id="redeem">Redeem</button><div class="hint">Access codes are given by the site administrator. They add days of full access or credits.</div></div></div>
        ${!r.paymentsEnabled ? `<div class="panel" id="askPanel"><div class="hd"><h3>Request an access code</h3></div><div class="bd">
          <div class="field"><label>I need</label><div class="methods">
            <label class="method"><input type="radio" name="askKind" value="access" checked>Days of full access</label>
            <label class="method"><input type="radio" name="askKind" value="credits">Credits <span class="muted small">(1 credit = 30 minutes of exam time)</span></label></div></div>
          <div class="field"><label for="askAmount" id="askAmountLabel">How many days?</label><input type="number" id="askAmount" min="1" value="30" style="max-width:140px"></div>
          <div class="field"><label for="askMsg">Message to the administrator</label><textarea id="askMsg" rows="3" placeholder="e.g. school, subject, number of classes and students"></textarea></div>
          <button type="button" class="btn primary" id="askSend">Send request</button>
          <div class="hint">When the administrator approves it, the access is added to your account automatically. You don't need to type a code.${r.supportContact ? ' Questions? ' + esc(r.supportContact) : ''}</div></div></div></div>` : ''}
        <div class="panel" id="buyPanel"${r.paymentsEnabled ? '' : ' hidden'}><div class="hd"><h3>Buy credits or a day pass</h3></div><div class="bd">
          <div class="field"><label>1. Choose a package</label>${r.packages.length ? `<div class="packs">${r.packages.map((p, i) => `<label class="pack"><input type="radio" name="pack" value="${p.credits}"${i === 0 ? ' checked' : ''}>
            <b>${p.credits} credit${p.credits === 1 ? '' : 's'}</b><span>${esc(money(p.price, r.currency))}</span><small>${esc(money(p.price / p.credits, r.currency))} per credit</small></label>`).join('')}</div>`
            : '<input type="number" id="rqCredits" min="1" value="10">'}<div class="hint">${esc(costRule(r.creditMinutes))}</div>
            ${r.passes.length ? `<div class="pass-h"><b>Or a day pass:</b> publish as many exams as you like while it lasts.</div><div class="packs">${r.passes.map((p) => `<label class="pack"><input type="radio" name="pack" value="d${p.days}">
            <b>${p.days === 1 ? '1-day pass' : p.days + '-day pass'}</b><span>${esc(money(p.price, r.currency))}</span><small>unlimited exams for ${p.days === 1 ? '24 hours' : p.days + ' days'}</small></label>`).join('')}</div>
            <div class="hint">A day pass starts when it is added (or when your current pass ends). Exams published during the pass stay published after it ends.</div>` : ''}</div>
          <div class="field"><label>2. Choose how to pay</label>${r.methods.length ? `<div class="methods">${r.methods.map((m, i) => `<label class="method"><input type="radio" name="method" value="${m.id}"${i === 0 ? ' checked' : ''}>${esc(m.label)}</label>`).join('')}</div>`
            : '<div class="note warn small">Payment methods are not set up yet. Send a request and the administrator will contact you.</div>'}</div>
          <div id="payBox"></div>
          <div class="hint">One-time purchase, no subscription. By paying you agree to the <a href="/terms" target="_blank">Terms</a> and the <a href="/refunds" target="_blank">Refund policy</a>. See also <a href="/pricing" target="_blank">Pricing</a>.</div>
          <div class="hint" style="margin-top:12px">Need free access instead (e.g. a school trial)? <a href="#account" id="askAccess">Request free access</a>${r.supportContact ? ' · Questions? ' + esc(r.supportContact) : ''}</div></div></div></div>
      <div class="grid2">
        <div class="panel"><div class="hd"><h3>My requests</h3></div><div class="tablewrap"><table class="list"><tbody>${r.requests.length ? r.requests.map((q) => `<tr><td class="small nowrap">${esc(App.fmtDate(q.created_at))}</td>
          <td>${q.kind === 'access' ? (q.amount || q.method ? q.days + '-day pass' : 'Access') : q.credits + ' credits'}${q.amount ? ' · ' + esc(money(q.amount, q.currency || r.currency)) : ''}<div class="small muted">${esc(methodName(q.method))}${q.reference ? ' · Ref ' + esc(q.reference) : ''}</div></td>
          <td><span class="tag ${q.status === 'approved' ? 'ok' : q.status === 'rejected' ? 'bad' : 'warn'}">${esc(q.status)}</span></td></tr>`).join('') : '<tr><td><div class="empty">No requests yet.</div></td></tr>'}</tbody></table></div></div>
        <div class="panel"><div class="hd"><h3>History</h3></div><div class="tablewrap"><table class="list"><tbody>${r.ledger.length ? r.ledger.map((l) => `<tr><td class="small nowrap">${esc(App.fmtDate(l.at))}</td><td>${esc(l.reason)}</td>
          <td class="num nowrap">${l.credits ? (l.credits > 0 ? '+' : '') + l.credits + ' cr' : ''}${l.days ? ' ' + (l.days > 0 ? '+' : '') + l.days + ' days' : ''}</td></tr>`).join('') : '<tr><td><div class="empty">Nothing yet.</div></td></tr>'}</tbody></table></div></div></div>
      <div class="panel"><div class="hd"><h3>Profile</h3></div><div class="bd"><div class="person">${App.avatarHtml(r.user, 56)}<div><b>${esc(r.user.name)}</b>
        <div class="small muted">${esc(r.user.email)}${r.user.school ? ' · ' + esc(r.user.school) : ''}</div></div></div>
        <button type="button" class="btn" id="editProfile" style="margin-top:10px">Edit profile, picture or password</button></div></div></div>`;
    $('#redeem').onclick = async () => {
      try { const x = await api('/teacher/redeem', { code: $('#code').value }); toast(x.message); me.user = x.user; viewAccount(); } catch (e) { toast(e.message, true); }
    };
    const credits = () => Number((($('input[name=pack]:checked') || {}).value) || ($('#rqCredits') || {}).value || 0) || 0;
    const pack = () => {
      const v = String(($('input[name=pack]:checked') || {}).value || '');
      if (v[0] === 'd') { const d = r.passes.find((p) => 'd' + p.days === v); return d && { credits: 0, days: d.days, price: d.price }; }
      const p = r.packages.find((q) => q.credits === credits()); return p && { credits: p.credits, days: 0, price: p.price };
    };
    const what = (p) => (p.days ? (p.days === 1 ? 'a 1-day pass' : 'a ' + p.days + '-day pass') : p.credits + ' credit' + (p.credits === 1 ? '' : 's'));
    const method = () => r.methods.find((m) => m.id === (($('input[name=method]:checked') || {}).value));
    let proofId = null;
    const manualForm = (m) => `<div class="field"><label for="rqRef">3. Payment reference number</label><input type="text" id="rqRef" autocomplete="off" placeholder="${m && m.id === 'bank' ? 'e.g. transfer reference' : m && m.id === 'paypal' ? 'PayPal transaction ID' : 'e.g. GCash reference no.'}"></div>
      <div class="field"><label for="rqProof">Picture of your receipt <span class="muted">(optional)</span></label><input type="file" id="rqProof" accept="image/*"><div class="hint" id="rqProofNote"></div></div>
      <div class="field"><label for="rqMsg">Message <span class="muted">(optional)</span></label><textarea id="rqMsg" rows="2"></textarea></div>
      <button type="button" class="btn primary" id="request">Send payment details</button><div class="hint">Credits are added once the administrator confirms your payment.</div>`;
    const renderPayPal = (co, p) => {
      loadPayPal(co.clientId, r.currency).then((paypal) => {
        const box = $('#ppButtons'); if (!box) return;
        box.innerHTML = '';
        paypal.Buttons({
          style: { layout: 'vertical', shape: 'rect', label: 'pay' },
          createOrder: async () => (await api('/teacher/paypal/order', { credits: p.credits, days: p.days })).id,
          onApprove: async (data) => {
            try {
              const x = await api('/teacher/paypal/capture', { orderId: data.orderID });
              me.user = x.user; toast(x.days ? 'Payment complete: your ' + x.days + '-day pass is on. Thank you!' : 'Payment complete: ' + x.credits + ' credits added. Thank you!'); viewAccount();
            } catch (e) { toast(e.message, true); }
          },
          onError: (err) => toast('PayPal error: ' + ((err && err.message) || 'please try again'), true),
        }).render(box);
      }).catch(() => { const box = $('#ppButtons'); if (box) box.innerHTML = '<div class="note warn small">PayPal could not be loaded. Check your internet connection or ad blocker, then reload the page.</div>'; });
    };
    const paintPay = () => {
      const m = method(), p = pack(), amt = p ? money(p.price, r.currency) : '';
      const due = p ? `<div class="due">Amount to pay: <b>${esc(amt)}</b> for ${esc(what(p))}</div>` : '';
      let h = '';
      if (m && m.id === 'paymongo' && p) {
        h = `${due}<button type="button" class="btn primary" id="pmPay">Pay ${esc(amt)} with GCash, Maya or card</button>
          <div class="hint">You will pay on PayMongo's secure page, then come back here. Your ${p.days ? 'day pass starts' : 'credits are added'} right away.${m.test ? ' <b>(Test mode: no real money.)</b>' : ''}</div>`;
      } else if (m && m.id === 'paymongo') {
        h = '<div class="note warn small">Choose a package first.</div>';
      } else if (m && m.id === 'paypal' && m.checkout && p) {
        h = `${due}<div id="ppButtons" class="pp-buttons"><div class="muted small">Loading PayPal…</div></div>
          <div class="hint">Pay with your PayPal account or a debit/credit card. Your credits are added right away.${m.checkout.sandbox ? ' <b>(Test mode: no real money.)</b>' : ''}</div>`;
      } else if (m && m.id === 'paypal') {
        const link = /^https:\/\/(www\.)?paypal\.me\//i.test(m.link) && p ? m.link.replace(/\/+$/, '') + '/' + p.price + r.currency : m.link;
        h = `${due}<div class="note info small paydetails">Send the amount by PayPal to ${/^https:/i.test(m.link) ? `<a href="${esc(link)}" target="_blank" rel="noopener">${esc(m.link)}</a>` : '<b>' + esc(m.link) + '</b>'}, then enter the transaction ID below.</div>${manualForm(m)}`;
      } else if (m) {
        const qr = m.qr ? '/api/teacher/payment-qr/' + m.id + '?v=' + encodeURIComponent(m.qr) : '';
        h = `${due}${qr ? `<div class="qrbox"><img src="${qr}" alt="QR code to pay"><div><b>Scan to pay</b> with GCash, Maya or your bank app${p ? ' and enter <b>' + esc(amt) + '</b>' : ''}.
          <div class="small muted" style="margin-top:6px">On your phone? <a href="${qr}" download="payment-qr">Save the QR picture</a>, then in your app tap <i>Scan QR → Upload QR</i> and choose it.</div></div></div>` : ''}
          ${m.details ? `<div class="note info small paydetails">${esc(m.details)}</div>` : ''}${manualForm(m)}`;
      } else h = due + manualForm(null);
      $('#payBox').innerHTML = h;
      proofId = null;
      if ($('#ppButtons')) renderPayPal(m.checkout, p);
      if ($('#pmPay')) $('#pmPay').onclick = async () => {
        const b = $('#pmPay'); b.disabled = true; b.textContent = 'Opening PayMongo…';
        try { location.href = (await api('/teacher/paymongo/checkout', p.days ? { days: p.days } : { credits: p.credits })).url; } catch (e) { toast(e.message, true); paintPay(); }
      };
      if ($('#rqProof')) $('#rqProof').onchange = async () => {
        const f = $('#rqProof').files[0]; proofId = null; if (!f) return;
        try {
          $('#rqProofNote').textContent = 'Uploading…';
          const pic = await App.pictureToDataUrl(f);
          proofId = (await api('/teacher/images', { dataUrl: pic.dataUrl })).image.id;
          $('#rqProofNote').textContent = '✓ Receipt attached';
        } catch (e) { $('#rqProofNote').textContent = ''; $('#rqProof').value = ''; toast(e.message, true); }
      };
      if ($('#request')) $('#request').onclick = async () => {
        try {
          const p = pack(), base = { method: m ? m.id : '', reference: $('#rqRef').value, proofImageId: proofId, message: $('#rqMsg').value };
          await api('/teacher/requests', p && p.days ? { ...base, kind: 'access', pass: true, days: p.days } : { ...base, kind: 'credits', credits: credits() });
          toast('Request sent to the administrator'); viewAccount();
        } catch (e) { toast(e.message, true); }
      };
    };
    $$('input[name=pack], input[name=method]').forEach((i) => { i.onchange = paintPay; });
    if (r.paymentsEnabled) paintPay();
    if (/[?&]paid=1/.test(location.search)) confirmPaymongo();
    if ($('#askSend')) {
      $$('input[name=askKind]').forEach((i) => { i.onchange = () => {
        const days = $('input[name=askKind]:checked').value === 'access';
        $('#askAmountLabel').textContent = days ? 'How many days?' : 'How many credits?';
        $('#askAmount').value = days ? 30 : 10;
      }; });
      $('#askSend').onclick = async () => {
        const kind = $('input[name=askKind]:checked').value, n = $('#askAmount').value;
        try {
          await api('/teacher/requests', kind === 'access' ? { kind, days: n, message: $('#askMsg').value } : { kind, credits: n, message: $('#askMsg').value });
          toast('Request sent to the administrator'); viewAccount();
        } catch (e) { toast(e.message, true); }
      };
    }
    $('#askAccess').onclick = (ev) => {
      ev.preventDefault();
      dialog('Request free access', `<p style="margin-top:0">Tell the administrator about your school and classes. If approved, you get days of full access.</p>
        <div class="field"><label for="faMsg">Message</label><textarea id="faMsg" rows="3" placeholder="e.g. school, subject, number of classes"></textarea></div>`, {
        buttons: [{ label: 'Cancel' }, { label: 'Send request', primary: true, onClick: async (ov) => {
          await api('/teacher/requests', { kind: 'access', message: $('#faMsg', ov).value }); toast('Request sent to the administrator'); viewAccount();
        } }],
      });
    };
    $('#editProfile').onclick = () => App.openProfile(me.user);
  }

  function passwordDialog() {
    dialog('Change password', `<div class="field"><label for="pwOld">Current password</label><input type="password" id="pwOld" autocomplete="current-password"></div>
      <div class="field"><label for="pwNew">New password</label><input type="password" id="pwNew" autocomplete="new-password"><div class="hint">At least 8 characters.</div></div>`, {
      buttons: [{ label: 'Cancel' }, { label: 'Change password', primary: true, onClick: async (ov) => {
        await api('/auth/password', { current: $('#pwOld', ov).value, next: $('#pwNew', ov).value }); toast('Password changed');
      } }],
    });
  }

  renderMe();
  route();
})();
