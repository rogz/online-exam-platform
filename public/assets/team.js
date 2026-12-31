/* Teacher pages for teaching teams (shared exams) and paper exams:
 *  - TeamUI.viewTeam(view)                 #team: exams shared with me, my teams, exams I shared
 *  - TeamUI.shareDialog(exam)              send an exam to team members
 *  - TeamUI.viewSharedExam(view, x, classes, done)   a shared exam: class, times, password, publishing only
 *  - TeamUI.papersPanel(el, examId)        Results of a paper exam: make papers, download/print, class list, key-in stations */
(function () {
  'use strict';
  const { $, $$, esc, api, toast, dialog } = App;
  const fmt = (d) => (d ? App.fmtDate(d) : '—');
  const s = (n, one, many) => n + ' ' + (n === 1 ? one : many || one + 's');

  // ───────── Team page ─────────
  async function viewTeam(view) {
    const r = await api('/teacher/team');
    badge(r.inbox.length);
    const classes = (await api('/teacher/classes')).classes.filter((c) => !c.archived);
    view.innerHTML = `<h1 style="margin:0 0 4px">👥 Team</h1>
      <p class="muted" style="margin-top:0">Teachers of the same subject (e.g. a departmental exam) share exams here. One teacher makes the exam and shares it;
        each of the others accepts it into their own class (or declines it), sets the date and publishes it. Results stay with each teacher.</p>
      <div class="stack">
      <div class="panel"><div class="hd"><h2>Shared with you ${r.inbox.length ? '<span class="tag warn">' + r.inbox.length + ' waiting</span>' : ''}</h2></div><div class="bd">
        ${r.inbox.length ? r.inbox.map((x) => `<div class="sharecard" style="border:1px solid var(--line);border-radius:6px;padding:10px 12px;margin-bottom:10px">
          <div class="row" style="justify-content:space-between;align-items:flex-start;gap:10px"><div><b style="font-size:16px">${esc(x.title)}</b>${x.paper ? ' <span class="tag">📝 Paper exam</span>' : ''}
            <div class="small muted">From <b>${esc(x.from_name)}</b> · ${fmt(x.created_at)} · ${s(x.question_count, 'question')} in the set${x.time_limit_min ? ' · ' + x.time_limit_min + ' min' : ''}
            ${x.start_at ? ' · opens ' + esc(fmt(x.start_at)) : ''}${x.copies ? ' · <b>you already have it in ' + s(x.copies, 'class', 'classes') + '</b> (accepting updates it)' : ''}</div>
            ${x.message ? '<div style="margin-top:6px;white-space:pre-wrap">💬 ' + esc(x.message) + '</div>' : ''}</div>
            <div class="row" style="gap:6px"><a class="btn small" href="/preview?id=${x.source_exam_id}" target="_blank" rel="noopener">👁 Preview</a>
              <button type="button" class="btn small primary" data-accept="${x.id}">Accept…</button><button type="button" class="btn small" data-decline="${x.id}">Decline</button></div></div></div>`).join('')
          : '<div class="empty">Nothing waiting. Exams other teachers share with you appear here.</div>'}</div></div>
      <div class="panel"><div class="hd"><h2>My teams</h2><button type="button" class="btn primary" id="newTeam">+ New team</button></div><div class="bd">
        ${r.teams.length ? r.teams.map((t) => `<div style="border:1px solid var(--line);border-radius:6px;padding:10px 12px;margin-bottom:10px" data-team="${t.id}">
          <div class="row" style="justify-content:space-between"><b style="font-size:16px">${esc(t.name)}</b>
            ${t.owner_id === me().id ? `<button type="button" class="btn small danger" data-delteam="${t.id}">Delete team</button>` : `<button type="button" class="btn small" data-leave="${t.id}">Leave</button>`}</div>
          <table class="list" style="margin:8px 0"><tbody>${t.members.map((m) => `<tr><td>${esc(m.name)}${m.id === t.owner_id ? ' <span class="tag">made the team</span>' : ''}${m.id === me().id ? ' <span class="muted">(you)</span>' : ''}</td>
            <td class="muted small">${esc(m.email)}</td><td class="actions">${t.owner_id === me().id && m.id !== t.owner_id ? `<button type="button" class="btn small" data-remove="${t.id}|${m.id}">Remove</button>` : ''}</td></tr>`).join('')}</tbody></table>
          <form class="row" data-add="${t.id}" style="gap:6px"><input type="email" placeholder="Another teacher's email (their Exam Wizard account)" required style="max-width:340px" aria-label="Teacher's email">
            <button class="btn small" type="submit">Add teacher</button></form></div>`).join('')
          : '<div class="empty">No team yet. Make one (e.g. "EEE 130 — 1st semester") and add the other teachers of the subject by their email.</div>'}</div></div>
      <div class="panel"><div class="hd"><h2>Exams you shared</h2></div><div class="bd">
        ${r.sent.length ? `<div class="tablewrap"><table class="list"><thead><tr><th>Exam</th><th>Teacher</th><th>Status</th><th>Their class</th><th>Students</th><th>Submitted</th><th>Average</th></tr></thead><tbody>
          ${r.sent.map((x) => `<tr><td>${esc(x.title)}</td><td>${esc(x.to_name)}</td><td>${x.status === 'accepted' ? '<span class="tag ok">Accepted</span>' : x.status === 'declined' ? '<span class="tag bad">Declined</span>' : '<span class="tag">Waiting</span>'}
            <div class="small muted">${fmt(x.handled_at || x.created_at)}</div></td><td>${x.class_name ? esc(x.class_name + (x.class_section ? ' — ' + x.class_section : '')) + (x.copy_published ? '' : ' <span class="muted small">(not published)</span>') : '—'}</td>
            <td class="num">${x.copy_id ? x.students : '—'}</td><td class="num">${x.copy_id ? x.submitted : '—'}</td><td class="num">${x.avg_percent != null ? x.avg_percent + '%' : '—'}</td></tr>`).join('')}</tbody></table></div>`
          : '<div class="empty">To share an exam: open it (Exams → Edit) and click <b>👥 Share with teachers</b>.</div>'}</div></div></div>`;
    $('#newTeam').onclick = () => {
      const d = dialog('New team', `<div class="field"><label for="tName">Team name</label><input id="tName" placeholder="e.g. EEE 130 — 1st semester 2027"></div>
        <div class="hint">Then add the other teachers by the email of their Exam Wizard teacher account.</div>`, {
        buttons: [{ label: 'Cancel' }, { label: 'Create team', primary: true, onClick: async (ov) => { await api('/teacher/teams', { name: $('#tName', ov).value }); toast('Team created'); viewTeam(view); } }] });
      setTimeout(() => $('#tName', d.el).focus(), 50);
    };
    $$('[data-add]').forEach((f) => f.onsubmit = async (e) => {
      e.preventDefault();
      try { const res = await api('/teacher/teams/' + f.dataset.add, { addEmail: f.querySelector('input').value }); toast(res.added + ' added to the team'); viewTeam(view); } catch (x) { toast(x.message, true); }
    });
    $$('[data-remove]').forEach((b) => b.onclick = async () => {
      const [t, m] = b.dataset.remove.split('|');
      if (!(await App.confirmBox('Remove from the team?', 'They keep the exams they already accepted.', 'Remove'))) return;
      await api('/teacher/teams/' + t, { remove: m }); viewTeam(view);
    });
    $$('[data-leave]').forEach((b) => b.onclick = async () => {
      if (!(await App.confirmBox('Leave this team?', 'You keep the exams you already accepted.', 'Leave'))) return;
      await api('/teacher/teams/' + b.dataset.leave, { remove: me().id }); viewTeam(view);
    });
    $$('[data-delteam]').forEach((b) => b.onclick = async () => {
      if (!(await App.confirmBox('Delete this team?', 'Exams already accepted stay with each teacher.', 'Delete team', true))) return;
      await api('/teacher/teams/' + b.dataset.delteam, { delete: true }); viewTeam(view);
    });
    $$('[data-decline]').forEach((b) => b.onclick = async () => {
      if (!(await App.confirmBox('Decline this exam?', 'The teacher who shared it sees that you declined it.', 'Decline'))) return;
      await api('/teacher/shares/' + b.dataset.decline, { decline: true }); toast('Declined'); viewTeam(view);
    });
    $$('[data-accept]').forEach((b) => b.onclick = () => {
      const x = r.inbox.find((i) => i.id === b.dataset.accept);
      if (!classes.length) { toast('Create your class first (Classes → New class), then accept the exam.', true); return; }
      dialog('Accept "' + x.title + '"', `<p style="margin-top:0">Put this exam in your class${classes.length > 1 ? ' (or classes)' : ''}:</p>
        ${classes.map((c, i) => `<label class="check"><input type="checkbox" data-cls value="${c.id}"${classes.length === 1 || i === 0 ? ' checked' : ''}> ${esc(c.name)}${c.section ? ' — ' + esc(c.section) : ''} <span class="muted small">(${s(c.student_count, 'student')})</span></label>`).join('')}
        <div class="hint">It is added as a <b>draft</b>: check the date and time, then publish it. The questions and settings come from ${esc(x.from_name)}'s exam
          (if they fix an answer key, it counts in your class too). Your students' results are only yours.</div>`, {
        buttons: [{ label: 'Cancel' }, { label: 'Accept', primary: true, onClick: async (ov) => {
          const ids = $$('[data-cls]:checked', ov).map((c) => c.value);
          if (!ids.length) throw new Error('Tick a class.');
          const res = await api('/teacher/shares/' + x.id, { classIds: ids });
          toast('Accepted: it is in your Exams as a draft');
          location.hash = '#exam/' + res.examIds[0];
        } }] });
    });
  }
  let meUser = null;
  const me = () => meUser || {};
  function badge(n) {
    const a = $('.sidenav a[data-view=team]');
    if (!a) return;
    let b = a.querySelector('.navbadge');
    if (!b) { b = document.createElement('span'); b.className = 'navbadge tag warn'; b.style.marginLeft = '6px'; a.appendChild(b); }
    b.textContent = n; b.hidden = !n;
  }

  // ───────── Share an exam ─────────
  async function shareDialog(x) {
    const r = await api('/teacher/exams/' + x.id + '/shares');
    if (!r.teammates.length) {
      dialog('Share with teachers', `<p>You are not in a team yet (or your team has no other teachers).</p><p>Go to <b>👥 Team</b>, make a team for the subject and add the other teachers by their email. Then share this exam.</p>`,
        { buttons: [{ label: 'Close' }, { label: 'Go to Team', primary: true, onClick: () => { location.hash = '#team'; } }] });
      return;
    }
    const st = (id) => { const sh = r.shares.find((y) => y.to_teacher === id); return sh ? sh.status : ''; };
    const TAG = { accepted: '<span class="tag ok">accepted</span>', declined: '<span class="tag bad">declined</span>', pending: '<span class="tag">waiting</span>' };
    dialog('Share "' + x.title + '"', `<p style="margin-top:0">Tick the teachers to send it to. Each of them accepts it into their own class, or declines it.</p>
      <div class="row" style="gap:6px;margin-bottom:6px"><button type="button" class="btn small" id="shAll">Tick all</button></div>
      ${r.teammates.map((t) => `<label class="check"><input type="checkbox" data-to value="${t.id}"${st(t.id) ? '' : ' checked'}> ${esc(t.name)} <span class="muted small">${esc(t.email)}</span> ${TAG[st(t.id)] || ''}</label>`).join('')}
      <div class="field" style="margin-top:8px"><label for="shMsg">Message <span class="muted">(optional)</span></label><textarea id="shMsg" rows="2" placeholder="e.g. Exam 2 for all sections, Dec 12, 9 AM. Please print the papers the day before."></textarea></div>
      <div class="hint">They get the questions and settings as they are now. When you change the exam later, they see "Updated by the author" and can take the update.
        For a paper exam, every student in all sections gets a different version while the versions last.</div>`, {
      wide: true,
      buttons: [{ label: 'Cancel' }, { label: 'Send', primary: true, onClick: async (ov) => {
        const to = $$('[data-to]:checked', ov).map((c) => c.value);
        if (!to.length) throw new Error('Tick at least one teacher.');
        const res = await api('/teacher/exams/' + x.id + '/share', { to, message: $('#shMsg', ov).value });
        toast('Sent to ' + s(res.sent, 'teacher'));
      } }],
    });
    setTimeout(() => { const b = $('#shAll'); if (b) b.onclick = () => $$('[data-to]').forEach((c) => { c.checked = true; }); }, 0);
  }

  // ───────── A shared exam (linked copy) ─────────
  function viewSharedExam(view, x, classes, done) {
    const o = x.options || {}, sh = x.shared || {};
    const mode = o.paperMode ? '📝 Printed papers (students key in their answers)' : o.offlineMode ? '📥 Offline exam (download before)' : o.keepGoingOffline === false ? 'Online, must stay online' : 'Online';
    const tc = (x.topic_counts || []).map((t) => t.count + ' from "' + t.topic + '"').concat(((o.typePicks || [])).map((t) => t.count + ' ' + t.type));
    view.innerHTML = `<div class="row" style="justify-content:space-between;margin-bottom:12px"><h1 style="margin:0">${esc(x.title)}</h1>
      <div class="row"><a class="btn primary" href="/preview?id=${x.id}" target="_blank" rel="noopener">👁 Preview</a>${o.paperMode ? '' : '<button type="button" class="btn" id="copyExamLink">🔗 Copy link</button>'}<a class="btn" href="#results/${x.id}">${o.paperMode ? 'Papers &amp; results' : 'Results'}</a><button type="button" class="btn danger" id="delBtn">Delete</button></div></div>
      <div class="note info" style="margin-bottom:12px">👥 <b>Shared by ${esc(sh.author || 'another teacher')}.</b> The questions and settings come from their exam (a corrected answer key counts here too).
        You choose the class, the date and time${o.paperMode ? '' : ', the password'}, and when to publish.</div>
      ${sh.changed ? `<div class="note warn row" style="justify-content:space-between;align-items:center;margin-bottom:12px"><span><b>Updated by the author</b>: ${esc(sh.author)} changed the questions or settings${sh.changedAt ? ' (' + esc(fmt(sh.changedAt)) + ')' : ''}.</span>
        <button type="button" class="btn primary" id="takeUpd">Use the update</button></div>` : ''}
      ${sh.gone ? '<div class="note warn" style="margin-bottom:12px">The author deleted their exam. Yours still works as it is.</div>' : ''}
      <div class="note ${x.published ? 'ok' : 'info'}" style="margin-bottom:12px">${x.published ? 'Published: students in the class can see this exam.' : 'Draft: students cannot see this exam until you publish it.'}</div>
      <div class="editor"><div class="panel"><div class="bd">
        <div class="field"><label for="eClass">Class</label><select id="eClass">${classes.filter((c) => !c.archived || c.id === x.class_id).map((c) => `<option value="${c.id}"${c.id === x.class_id ? ' selected' : ''}>${esc(c.name + (c.section ? ' — ' + c.section : ''))}</option>`).join('')}</select></div>
        <fieldset><legend>When</legend>
          <div class="field"><label for="eStart">Opens</label><input type="datetime-local" id="eStart" value="${App.toLocalInput(x.start_at)}"></div>
          <div class="field"><label for="eEnd">Closes</label><input type="datetime-local" id="eEnd" value="${App.toLocalInput(x.end_at)}"></div>
          ${o.paperMode ? '<div class="hint">For a paper exam this is when students can key in their answers. Set <b>Opens</b> to the start of the exam (or when you collect the papers), so no one can see the questions on the key-in page early.</div>' : ''}
          <div class="field"${o.paperMode ? ' hidden' : ''}><label for="ePass">Exam password <span class="muted">(optional${o.offlineMode ? '; an offline exam needs 8+ letters or numbers' : ''})</span></label><input type="text" id="ePass" value="${esc(x.password || '')}" autocomplete="off"></div></fieldset>
        <label class="check"><input type="checkbox" id="eScore"${x.show_score ? ' checked' : ''}> Show score to students after submitting</label>
        <div class="row" style="margin-top:10px"><button type="button" class="btn" id="saveBtn">Save</button>
          ${x.published ? '<button type="button" class="btn" id="unpubBtn">Unpublish</button>' : '<button type="button" class="btn primary" id="pubBtn">Save &amp; publish</button>'}</div>
      </div></div>
      <div class="panel"><div class="hd"><h3>From the author's exam</h3></div><div class="bd">
        <table class="kv"><tbody>
          <tr><td>How it is taken</td><td>${esc(mode)}</td></tr>
          <tr><td>Questions</td><td>${(x.question_ids || []).length} selected${tc.length ? '; each student gets ' + esc(tc.join(', ')) : x.pick_count ? '; each student gets ' + x.pick_count + ' at random' : ''}</td></tr>
          ${o.paperMode ? '' : `<tr><td>Time limit</td><td>${x.time_limit_min ? x.time_limit_min + ' minutes' : 'None'}</td></tr><tr><td>Security level</td><td>${esc(o.securityLevel || 'Custom')}</td></tr>`}
          ${(o.parts || []).length ? `<tr><td>Parts</td><td>${(o.parts || []).map((p) => esc(p.title)).join('<br>')}</td></tr>` : ''}
          ${x.instructions ? `<tr><td>Instructions</td><td style="white-space:pre-wrap">${esc(x.instructions)}</td></tr>` : ''}
        </tbody></table>
        <p class="small muted">To change the questions or settings, ask ${esc(sh.author || 'the author')}; or use Duplicate on the Exams list for a copy of your own.</p></div></div></div>`;
    const body = () => ({ classId: $('#eClass').value, startAt: App.fromLocalInput($('#eStart').value), endAt: App.fromLocalInput($('#eEnd').value), password: $('#ePass').value, showScore: $('#eScore').checked });
    const save = () => api('/teacher/exams/' + x.id, body());
    if ($('#copyExamLink')) $('#copyExamLink').onclick = () => App.copyText(location.origin + '/exam?id=' + x.id);
    $('#saveBtn').onclick = async () => { try { await save(); toast('Saved'); done(); } catch (e) { toast(e.message, true); } };
    if ($('#pubBtn')) $('#pubBtn').onclick = async () => {
      try { await save(); const res = await api('/teacher/exams/' + x.id, { publish: true }); toast(res.charged ? 'Published. 1 credit used.' : 'Published.'); done(res.user); }
      catch (e) { toast(e.message, true); if (e.code === 'NO_CREDITS') setTimeout(() => { location.hash = '#account'; }, 1500); }
    };
    if ($('#unpubBtn')) $('#unpubBtn').onclick = async () => { await api('/teacher/exams/' + x.id, { publish: false }); toast('Unpublished'); done(); };
    if ($('#takeUpd')) $('#takeUpd').onclick = async () => { await api('/teacher/exams/' + x.id + '/take-update', {}); toast('Updated to the author\'s latest version'); done(); };
    $('#delBtn').onclick = async () => {
      if (!(await App.confirmBox('Delete exam?', 'Delete "' + x.title + '" from your class? Its results are deleted too. The author\'s exam is not affected.', 'Delete exam', true))) return;
      await api('/teacher/exams/' + x.id, { delete: true, confirmDeleteResults: true }); toast('Exam deleted'); location.hash = '#exams';
    };
  }

  // ───────── Papers (Results of a paper exam) ─────────
  async function papersPanel(el, examId) {
    const r = await api('/teacher/exams/' + examId + '/papers');
    const have = r.students.filter((x) => x.code), missing = r.students.length - have.length;
    const keyed = have.filter((x) => x.keyed_at).length;
    const outdated = have.filter((x) => x.outdated).length, remakeable = have.filter((x) => !x.keyed_at && !x.attempt_id).length;
    const g = r.group;
    let capNote = g.capacity == null ? '⚠ Every paper has the <b>same questions</b> (no random set), only shuffled. For different papers, choose "Questions per student" or "pick per topic" in the exam.'
      : g.papers <= g.capacity ? `✓ Different papers: no two students share a question version until ${g.capacity} papers${g.shared ? ' (in all sections together)' : ''}. Papers made so far: ${g.papers}.`
        : `⚠ ${g.papers} papers but only enough versions for ${g.capacity} without repeating. Some question versions are now given to 2 students (their sets still differ). Add more versions to the bank to avoid this.`;
    if (g.sets) {
      const counts = 'ABCDEFGHIJ'.slice(0, g.sets).split('').map((l) => { const c = g.setCounts.find((x) => x.label === l); return 'Set ' + l + ': ' + (c ? c.mine + (g.shared ? ' here, ' + c.n + ' in all sections' : '') : 0); });
      capNote = `✓ <b>${g.sets} sets</b> (Set A–${'ABCDEFGHIJ'[g.sets - 1]}), given out at random and evenly${g.shared ? ' over all sections' : ''}: ${counts.join(' · ')}.${g.hideSet ? ' <b>Hidden from students:</b> the set is not printed on the papers or the class list (it is in the CSV and the answer keys).' : ''}`;
    }
    el.innerHTML = `<div class="hd"><h3>📝 Papers <span class="muted small">(${have.length} of ${s(r.students.length, 'student')} · ${keyed} keyed in)</span></h3></div><div class="bd">
      <p class="small" style="margin-top:0">${capNote}</p>
      ${outdated ? `<div class="note warn small" style="margin-bottom:10px">⚠ <b>${s(outdated, 'paper')} ${outdated === 1 ? 'is' : 'are'} out of date:</b> you changed the exam's questions (or the random picks, parts or order) after making ${outdated === 1 ? 'it' : 'them'}. Click <b>Remake papers</b> before you print. The codes stay the same.</div>` : ''}
      <div class="row" style="gap:8px;flex-wrap:wrap">
        ${missing ? `<button type="button" class="btn primary" id="mkPapers">Make papers for ${s(missing, 'student')}</button>` : ''}
        <button type="button" class="btn${missing ? '' : ' primary'}" id="zipPapers"${have.length ? '' : ' disabled'}>⬇ Download all papers (PDF, one per student)</button>
        <button type="button" class="btn" id="printPapers"${have.length ? '' : ' disabled'}>🖨 Print all papers</button>
        ${remakeable ? `<button type="button" class="btn${outdated ? ' primary' : ''}" id="remakePapers" title="Deal the papers again from the exam as it is now (same codes)">🔄 Remake papers</button>` : ''}
        <button type="button" class="btn" id="classList"${have.length ? '' : ' disabled'}>🖨 Class list with codes</button>
        ${g.sets ? `<button type="button" class="btn" id="setKeys"${have.length ? '' : ' disabled'}>🔑 Answer keys (per set)</button>` : ''}
        <a class="btn" href="/api/teacher/exams/${examId}/papers.csv"${have.length ? '' : ' hidden'}>⬇ Class list (CSV)</a>
        <button type="button" class="btn" id="stations">💻 Key-in station link</button>
        <a class="btn" id="scanKeyin" href="/keyin?exam=${examId}" target="_blank" rel="noopener"${have.length ? '' : ' hidden'} title="Upload scans (images or PDF) of the answered papers, or a CSV of their answers: each student's answers are filled in, you check them and save">📷 Key in from scans or CSV</a></div>
      <div id="paperProgress" class="small" style="margin-top:6px" hidden></div>
      ${keyed ? `<div class="note small" style="margin-top:10px" id="scoredBox"><b>✔ Scored papers</b> of the ${s(keyed, 'student')} who keyed in: their answers in red with ✓ or ✗ and the points.
        <div class="row" style="gap:8px;flex-wrap:wrap;margin-top:6px">
          <button type="button" class="btn small" id="zipScored">⬇ Scored papers (PDF, one per student)</button>
          <button type="button" class="btn small" id="zipSummary">⬇ Answer summaries (PDF, no questions)</button>
          <label class="small" style="margin:0">Students can download from My Exams:
            <select id="relMode" style="width:auto;display:inline-block">
              <option value=""${r.exam.scoredRelease ? '' : ' selected'}>Nothing yet (not released)</option>
              <option value="summary"${r.exam.scoredRelease === 'summary' ? ' selected' : ''}>Their answer summary (no questions)</option>
              <option value="paper"${r.exam.scoredRelease === 'paper' ? ' selected' : ''}>Their scored paper and the summary</option>
            </select></label></div></div>` : ''}
      ${r.exam.published ? '' : '<div class="note warn small" style="margin-top:8px">Publish the exam before exam day: students can only key in their answers while it is published and open.</div>'}
      <details style="margin-top:10px"${have.length && have.length < 60 ? '' : ''}><summary class="small" style="cursor:pointer">Students and their codes</summary>
        <div class="tablewrap" style="max-height:420px;overflow:auto"><table class="list"><thead><tr><th>Name</th><th>ID number</th><th>Paper code</th>${g.sets ? '<th>Set</th>' : ''}<th>Keyed in</th><th></th></tr></thead><tbody>
        ${r.students.map((x) => `<tr><td>${esc(x.name)}</td><td>${esc(x.student_no || '')}</td><td style="font-family:monospace;font-weight:700">${x.code ? esc(x.code) : '<span class="muted">no paper yet</span>'}</td>${g.sets ? '<td><b>' + esc(x.set_label || '') + '</b></td>' : ''}
          <td>${x.keyed_at ? '✓ ' + esc(fmt(x.keyed_at)) : x.attempt_status === 'IN_PROGRESS' ? '<span class="muted">opened, not sent</span>' : '—'}</td>
          <td class="actions">${x.code ? `<button type="button" class="btn small" data-one="${x.id}" title="This student's paper as a PDF">PDF</button>` : ''}${x.attempt_status === 'SUBMITTED' ? `<button type="button" class="btn small" data-scored="${x.id}" title="This student's scored paper as a PDF (to send to them)">Scored</button><button type="button" class="btn small" data-summary="${x.id}" title="This student's answers with ✓ or ✗ and the points, without the questions (PDF)">Summary</button>` : ''}${x.code && !x.keyed_at ? `<button type="button" class="btn small" data-remake="${x.id}" title="A lost or damaged paper: a new paper with a new code (the old code stops working)">New paper</button>` : ''}</td></tr>`).join('')}
        </tbody></table></div></details></div>`;
    const prog = $('#paperProgress', el);
    const content = async (student) => api('/teacher/exams/' + examId + '/papers/content' + (student ? '?student=' + student : ''));
    const busy = async (btn, fn) => { btn.disabled = true; try { await fn(); } catch (e) { toast(e.message, true); } finally { btn.disabled = false; prog.hidden = true; } };
    if ($('#mkPapers', el)) $('#mkPapers', el).onclick = (e) => busy(e.target, async () => { const res = await api('/teacher/exams/' + examId + '/papers', { make: true }); toast(s(res.made, 'paper') + ' made'); papersPanel(el, examId); });
    if ($('#remakePapers', el)) $('#remakePapers', el).onclick = (e) => busy(e.target, async () => {
      const kept = have.length - remakeable;
      if (!(await App.confirmBox('Remake the papers?', `The ${s(remakeable, 'paper')} not keyed in yet ${remakeable === 1 ? 'gets' : 'get'} new questions from the exam as it is now. The codes stay the same.${kept ? ' ' + s(kept, 'paper') + ' already keyed in (or opened for keying in) ' + (kept === 1 ? 'stays' : 'stay') + ' as ' + (kept === 1 ? 'it is' : 'they are') + '.' : ''} Throw away any copies you printed before and print again.`, 'Remake papers'))) return;
      const res = await api('/teacher/exams/' + examId + '/papers', { remakeAll: true });
      toast(s(res.remade, 'paper') + ' remade. Download or print them again.'); papersPanel(el, examId);
    });
    $('#zipPapers', el).onclick = (e) => busy(e.target, async () => {
      prog.hidden = false; prog.textContent = 'Preparing…';
      const n = await EWPaper.zipAll(await content(), (i, t) => { prog.textContent = 'Making the PDF files: ' + i + ' of ' + t + '… (keep this tab open)'; });
      toast(n > 1 ? s(n, 'paper') + ' saved in a .zip file' : 'Paper saved');
    });
    if ($('#setKeys', el)) $('#setKeys', el).onclick = (e) => busy(e.target, async () => { EWPaper.printKeys(await api('/teacher/exams/' + examId + '/papers/keys')); });
    $('#printPapers', el).onclick = (e) => busy(e.target, async () => { await EWPaper.printAll(await content()); });
    $('#classList', el).onclick = (e) => busy(e.target, async () => { EWPaper.printClassList(await content()); });
    $$('[data-one]', el).forEach((b) => b.onclick = () => busy(b, async () => { await EWPaper.zipAll(await content(b.dataset.one)); }));
    const scored = async (mode, student) => api('/teacher/exams/' + examId + '/papers/content?scored=' + mode + (student ? '&student=' + student : ''));
    const zipScored = (mode) => (e) => busy(e.target, async () => {
      prog.hidden = false; prog.textContent = 'Preparing…';
      const n = await EWPaper.zipAll(await scored(mode), (i, t) => { prog.textContent = 'Making the PDF files: ' + i + ' of ' + t + '… (keep this tab open)'; });
      toast(n > 1 ? s(n, 'file') + ' saved in a .zip file' : 'Saved');
    });
    if ($('#zipScored', el)) { $('#zipScored', el).onclick = zipScored('paper'); $('#zipSummary', el).onclick = zipScored('summary'); }
    $$('[data-scored]', el).forEach((b) => b.onclick = () => busy(b, async () => { await EWPaper.zipAll(await scored('paper', b.dataset.scored)); }));
    $$('[data-summary]', el).forEach((b) => b.onclick = () => busy(b, async () => { await EWPaper.zipAll(await scored('summary', b.dataset.summary)); }));
    if ($('#relMode', el)) $('#relMode', el).onchange = async (e) => {
      try {
        await api('/teacher/exams/' + examId + '/papers/release', { mode: e.target.value });
        toast(e.target.value === 'paper' ? 'Released: students can download their scored paper and summary' : e.target.value ? 'Released: students can download their answer summary' : 'Not released: students can\'t download them');
      } catch (x) { toast(x.message, true); }
    };
    $$('[data-remake]', el).forEach((b) => b.onclick = async () => {
      if (!(await App.confirmBox('Make a new paper?', 'For a lost or damaged paper: this student gets a new paper with a new code (and questions). The old code stops working. Print the new one.', 'Make a new paper'))) return;
      await api('/teacher/exams/' + examId + '/papers', { remake: b.dataset.remake }); toast('New paper made'); papersPanel(el, examId);
    });
    $('#stations', el).onclick = () => stationDialog(examId, r.links);
  }

  function stationDialog(examId, links) {
    const d = dialog('Key-in station', `<p style="margin-top:0">Open this link on the laptops in the room. Students type the code on their paper, confirm their name, have their photo taken and key in their answers.
      No sign-in is needed on the laptop, and it only works for this exam. Students can also key in on their own laptop from My Exams (signed in).</p>
      <div class="row" style="gap:6px;align-items:center"><label for="kHours" style="margin:0">Works for</label><select id="kHours" style="width:auto"><option value="4">4 hours</option><option value="8" selected>8 hours</option><option value="24">1 day</option><option value="72">3 days</option></select>
        <input id="kLabel" placeholder="Label, e.g. Room 301 laptops" style="max-width:240px"><button type="button" class="btn primary" id="kMake">Make a link</button></div>
      <div id="kOut" style="margin-top:10px"></div>
      ${links.length ? `<h4>Links</h4><table class="list"><tbody>${links.map((l) => `<tr><td>${esc(l.label || 'Station')}</td><td class="small">until ${esc(fmt(l.expires_at))}</td><td class="small">${s(l.uses, 'student')}</td>
        <td>${l.revoked ? '<span class="muted">turned off</span>' : new Date(l.expires_at) < Date.now() ? '<span class="muted">expired</span>' : `<button type="button" class="btn small" data-off="${l.id}">Turn off</button>`}</td></tr>`).join('')}</tbody></table>` : ''}`,
    { wide: true, buttons: [{ label: 'Close' }] });
    $('#kMake', d.el).onclick = async () => {
      const res = await api('/teacher/exams/' + examId + '/keyin-links', { hours: $('#kHours', d.el).value, label: $('#kLabel', d.el).value });
      const url = location.origin + res.link;
      $('#kOut', d.el).innerHTML = `<div class="note ok"><b>Station link</b> (only shown now; copy it):<br><code style="word-break:break-all">${esc(url)}</code><br>
        <button type="button" class="btn small" id="kCopy">Copy</button> <a class="btn small" href="${esc(url)}" target="_blank" rel="noopener">Open here</a></div>`;
      $('#kCopy', d.el).onclick = () => App.copyText(url);
    };
    $$('[data-off]', d.el).forEach((b) => b.onclick = async () => { await api('/teacher/exams/' + examId + '/keyin-links', { revoke: b.dataset.off }); b.replaceWith(Object.assign(document.createElement('span'), { className: 'muted', textContent: 'turned off' })); });
  }

  window.TeamUI = { viewTeam, shareDialog, viewSharedExam, papersPanel, badge, setMe: (u) => { meUser = u; } };
}());
