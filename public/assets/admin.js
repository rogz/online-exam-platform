(async function () {
  'use strict';
  const { $, $$, esc, api, toast, dialog } = App;
  const me = await App.requireRole(['admin']);
  App.renderTopbar(me.user, me.site, [{ href: '/admin', label: 'Admin', on: true }, { href: '/teacher', label: 'Teacher' }]);
  $('#meName').textContent = me.user.name;
  const drawMe = () => { $('.sidenav .avatar').outerHTML = '<div class="avatar">' + App.avatarHtml(me.user, 44) + '</div>'; $('#meName').textContent = me.user.name; };
  drawMe();
  window.addEventListener('profile-changed', (e) => { me.user = Object.assign(me.user, e.detail); drawMe(); });
  const view = $('#view');

  async function badge() {
    const r = await api('/admin/overview');
    $('#reqBadge').hidden = !r.counts.pending_requests;
    $('#reqBadge').textContent = r.counts.pending_requests;
    $('#signBadge').hidden = !r.counts.pending_signups;
    $('#signBadge').textContent = r.counts.pending_signups;
    return r.counts;
  }

  async function route() {
    const name = location.hash.replace(/^#/, '') || 'overview';
    $$('.sidenav a[data-view]').forEach((a) => a.classList.toggle('on', a.dataset.view === name));
    view.innerHTML = '<div class="empty">Loading…</div>';
    if (name !== 'overview') badge().catch(() => {});
    try {
      if (name === 'overview') await overview();
      else if (name === 'requests') await requests();
      else if (name === 'signups') await signups();
      else if (name === 'codes') await codes();
      else if (name === 'teachers') await users('teacher');
      else if (name === 'students') await users('student');
      else if (name === 'settings') await settings();
      else if (name === 'admins') await admins();
    } catch (e) { view.innerHTML = '<div class="note bad">' + esc(e.message) + '</div>'; }
  }
  window.addEventListener('hashchange', route);

  /** New teacher accounts waiting for approval (Site settings → New teacher accounts → need an access code or my approval). */
  async function signups() {
    const r = await api('/admin/signups');
    const s = (await api('/admin/settings')).settings;
    const mode = !s.teacherSignup ? 'closed' : s.teacherApproval ? 'approval' : 'open';
    view.innerHTML = `<div class="panel"><div class="hd"><h2>Teacher sign-ups <span class="muted small">(${r.signups.length} waiting)</span></h2></div><div class="bd">
      <div class="note ${mode === 'approval' ? 'info' : mode === 'open' ? 'warn' : 'bad'} small" style="margin-bottom:12px">New teacher accounts: <b>${mode === 'approval' ? 'need an access code or your approval' : mode === 'open' ? 'open to anyone' : 'closed'}</b>.
        <a href="#settings">Change it in Site settings</a>.</div>
      ${r.signups.length ? `<div class="tablewrap"><table class="list"><thead><tr><th>Teacher</th><th>School</th><th>Their note</th><th>Asked</th><th></th></tr></thead><tbody>
        ${r.signups.map((u) => `<tr><td><b>${esc(u.name)}</b><div class="small muted">${esc(u.email)}</div></td><td>${esc(u.school || '')}</td><td class="small">${esc(u.signup_note || '')}</td>
          <td class="small nowrap">${esc(App.fmtDate(u.created_at))}</td>
          <td class="actions"><button type="button" class="btn small primary" data-approve="${u.id}">Approve</button> <button type="button" class="btn small danger" data-decline="${u.id}">Decline</button></td></tr>`).join('')}
        </tbody></table></div>` : '<p class="muted">No requests waiting.</p>'}
      <p class="small muted" style="margin-top:10px">Approving gives the teacher their welcome credits and emails them that they can sign in (when email is set up). Declining deletes the request.</p></div></div>`;
    $$('[data-approve]').forEach((b) => b.onclick = async () => {
      const x = await api('/admin/signups/' + b.dataset.approve, { approve: true });
      toast('Approved' + (x.emailed ? ': the teacher was emailed.' : '. Email is off: tell the teacher they can sign in now.')); signups(); badge().catch(() => {});
    });
    $$('[data-decline]').forEach((b) => b.onclick = async () => {
      const u = r.signups.find((x) => x.id === b.dataset.decline);
      if (!(await App.confirmBox('Decline this request?', 'The request from ' + u.name + ' (' + u.email + ') is deleted. They can ask again later.', 'Decline', true))) return;
      await api('/admin/signups/' + u.id, { decline: true }); toast('Declined'); signups(); badge().catch(() => {});
    });
  }

  async function overview() {
    const r = await api('/admin/overview?full=1');
    const c = r.counts;
    $('#reqBadge').hidden = !c.pending_requests; $('#reqBadge').textContent = c.pending_requests;
    $('#signBadge').hidden = !c.pending_signups; $('#signBadge').textContent = c.pending_signups;
    const news = [];
    if (c.pending_signups) news.push(`<b>${c.pending_signups}</b> teacher sign-up${c.pending_signups === 1 ? '' : 's'} waiting`);
    if (c.pending_requests) news.push(`<b>${c.pending_requests}</b> credit request${c.pending_requests === 1 ? '' : 's'} waiting`);
    if (c.open_now) news.push(`<b>${c.open_now}</b> exam${c.open_now === 1 ? '' : 's'} open now`);
    view.innerHTML = `<div class="dash">
      ${Dash.hero(me.user.name, news.length ? news.join(' · ') : 'You’re all caught up.', [
        c.pending_signups ? { label: 'Review sign-ups', href: '#signups', primary: true } : c.pending_requests ? { label: 'Review requests', href: '#requests', primary: true } : { label: '+ Access code', href: '#codes', primary: true },
        { label: 'Teachers', href: '#teachers' }, { label: 'Site settings', href: '#settings' }])}
      ${Dash.stats([
        { icon: 'teacher', value: c.teachers, label: 'Teachers', sub: `<b>${c.new_teachers}</b> new in the last 30 days`, href: '#teachers' },
        { icon: 'students', value: c.students, label: 'Students', sub: `<b>${c.new_students}</b> new in the last 30 days`, href: '#students' },
        { icon: 'classes', value: c.classes, label: 'Classes', sub: `<b>${c.questions}</b> questions in all banks` },
        { icon: 'exams', value: c.exams, label: 'Published exams', sub: `<b>${c.open_now}</b> open now` },
        { icon: 'chart', value: c.attempts, label: 'Exam attempts', sub: `<b>${c.week}</b> handed in this week` },
        { icon: c.pending_signups ? 'signup' : 'card', value: c.pending_requests + c.pending_signups, label: 'Waiting for you', sub: `<b>${c.pending_signups}</b> sign-up${c.pending_signups === 1 ? '' : 's'} · <b>${c.pending_requests}</b> credit request${c.pending_requests === 1 ? '' : 's'}`,
          href: c.pending_signups ? '#signups' : '#requests', tone: c.pending_requests + c.pending_signups ? 'warn' : '' },
      ])}
      <div class="dash-cols"><div class="stack"><div class="panel"><div class="hd"><h3>Exams handed in (whole site)</h3><span class="small muted">Last 14 days</span></div><div class="bd">
          ${Dash.dayChart(r.handedIn, 'No exams handed in during the last 14 days.')}</div></div>
          <div id="storageBox"><div class="panel"><div class="hd"><h3>Storage</h3></div><div class="bd small muted">Measuring…</div></div></div></div>
        <div class="stack"><div id="attnBox"><div class="panel"><div class="hd"><h3>Needs your attention</h3></div><div class="bd small muted">Checking…</div></div></div>
        <div class="panel"><div class="hd"><h3>How teacher access works</h3></div><div class="bd">
        <ul class="dash-howto">
          <li>Anyone can sign up as a teacher and build classes, questions and exams.</li>
          <li>To <b>publish</b> an exam, a teacher needs <b>full access</b> (days, e.g. a 30-day free trial) or <b>credits</b> (1 credit per 30 minutes of exam time), or a <b>day pass</b> they buy (unlimited exams while it lasts).</li>
          <li>Give access with <a href="#codes">access codes</a>, or add it directly on the <a href="#teachers">Teachers</a> page.</li>
          <li>Teachers who pay send a <a href="#requests">credit request</a> with their payment reference; approve it once you have checked the payment.</li></ul></div></div></div></div></div>`;
    try {
      const m = await api('/admin/monitor');
      if (!$('#attnBox')) return; // the admin went to another page meanwhile
      $('#attnBox').innerHTML = Dash.attention(m.items, 'Nothing needs your attention right now.');
      $('#storageBox').innerHTML = Dash.storage(m.storage);
    } catch (e) {
      if ($('#storageBox')) $('#storageBox').innerHTML = '<div class="note bad">' + esc(e.message) + '</div>';
    }
  }

  const money = (n, cur) => { try { return new Intl.NumberFormat('en-PH', { style: 'currency', currency: cur || 'PHP' }).format(n); } catch (e) { return (cur || '') + ' ' + n; } };
  const methodName = (m) => ({ bank: 'Bank transfer', paypal: 'PayPal', paymongo: 'PayMongo', other: 'GCash / other' })[m] || m || '';

  async function requests() {
    const r = await api('/admin/requests');
    view.innerHTML = `<div class="panel"><div class="hd"><h2>Credit requests</h2></div><div class="tablewrap"><table class="list"><thead><tr><th>Date</th><th>Teacher</th><th>Request</th><th>Reference / message</th><th>Status</th><th></th></tr></thead><tbody>
      ${r.requests.length ? r.requests.map((q) => `<tr><td class="small nowrap">${esc(App.fmtDate(q.created_at))}</td>
        <td><b>${esc(q.teacher_name)}</b><div class="small muted">${esc(q.teacher_email)}</div><div class="small muted">Has ${q.teacher_credits} cr${q.teacher_until && new Date(q.teacher_until) > Date.now() ? ', access until ' + esc(App.fmtDay(q.teacher_until)) : ''}</div></td>
        <td>${q.kind === 'access' ? (q.amount || q.method ? '<b>' + q.days + '-day pass</b>' : 'Free access' + (q.days ? ' (' + q.days + ' days)' : '')) : '<b>' + q.credits + '</b> credits'}${q.amount ? '<div class="small">' + esc(money(q.amount, q.currency)) + '</div>' : ''}${q.method ? '<div class="small muted">' + esc(methodName(q.method)) + '</div>' : ''}</td>
        <td class="small">${q.reference ? '<b>Ref:</b> ' + esc(q.reference) + '<br>' : ''}${esc(q.message || '')}${q.proof_image_id ? '<div><a href="/api/admin/requests/' + q.id + '/proof" target="_blank" rel="noopener">View receipt picture</a></div>' : ''}</td>
        <td><span class="tag ${q.status === 'approved' ? 'ok' : q.status === 'rejected' ? 'bad' : 'warn'}">${esc(q.status)}</span></td>
        <td class="nowrap">${q.status === 'pending' ? `<button type="button" class="btn small primary" data-approve="${q.id}">Approve…</button> <button type="button" class="btn small danger" data-reject="${q.id}">Reject</button>` : ''}</td></tr>`).join('')
      : '<tr><td colspan="6"><div class="empty">No requests yet.</div></td></tr>'}</tbody></table></div></div>`;
    $$('[data-reject]').forEach((b) => b.onclick = async () => {
      if (!(await App.confirmBox('Reject request?', 'The teacher will see it as rejected.', 'Reject', true))) return;
      await api('/admin/requests/' + b.dataset.reject, { action: 'reject' }); toast('Rejected'); route(); badge();
    });
    $$('[data-approve]').forEach((b) => b.onclick = () => {
      const q = r.requests.find((x) => x.id === b.dataset.approve);
      dialog('Approve request', `<p style="margin-top:0">${esc(q.teacher_name)} asked for ${q.kind === 'access' ? (q.amount || q.method ? 'a ' + q.days + '-day pass' : 'free access') : q.credits + ' credits'}. Give:</p>
        <div class="grid2"><div class="field"><label for="apCred">Credits</label><input type="number" id="apCred" min="0" value="${q.kind === 'credits' ? q.credits : 0}"></div>
        <div class="field"><label for="apDays">Days of full access</label><input type="number" id="apDays" min="0" value="${q.kind === 'access' ? (q.days || Number((String(q.message || '').match(/^Requested (\d+) days/) || [])[1]) || 30) : 0}"></div></div>`, {
        buttons: [{ label: 'Cancel' }, { label: 'Approve', primary: true, onClick: async (ov) => {
          await api('/admin/requests/' + q.id, { action: 'approve', credits: $('#apCred', ov).value, days: $('#apDays', ov).value }); toast('Approved'); route(); badge();
        } }],
      });
    });
  }

  async function codes() {
    const r = await api('/admin/codes');
    view.innerHTML = `<div class="stack"><div class="panel"><div class="hd"><h2>Create access codes</h2></div><div class="bd">
        <div class="grid3"><div class="field"><label for="cKind">Code gives</label><select id="cKind"><option value="days">Days of full access</option><option value="credits">Credits</option></select></div>
          <div class="field"><label for="cAmount">How many (days or credits)</label><input type="number" id="cAmount" min="1" value="30"></div>
          <div class="field"><label for="cCount">Number of codes</label><input type="number" id="cCount" min="1" max="200" value="1"></div>
          <div class="field"><label for="cUses">Uses per code</label><input type="number" id="cUses" min="1" value="1"><div class="hint">More than 1 = one code shared by several teachers</div></div>
          <div class="field"><label for="cExp">Code expires <span class="muted">(optional)</span></label><input type="datetime-local" id="cExp"></div>
          <div class="field"><label for="cNote">Note <span class="muted">(optional)</span></label><input type="text" id="cNote" placeholder="e.g. Free trial, Dept. of EE"></div></div>
        <button type="button" class="btn primary" id="cCreate">Create codes</button><div id="cOut" style="margin-top:12px"></div></div></div>
      <div class="panel"><div class="hd"><h3>All codes</h3></div><div class="tablewrap"><table class="list"><thead><tr><th>Code</th><th>Gives</th><th>Used</th><th>Expires</th><th>Note</th><th>Used by</th><th></th></tr></thead><tbody>
      ${r.codes.length ? r.codes.map((c) => `<tr${c.active ? '' : ' style="opacity:.55"'}><td class="nowrap"><b style="font-family:ui-monospace,Menlo,Consolas,monospace">${esc(c.code)}</b> <button type="button" class="btn small" data-copy="${esc(c.code)}">Copy</button></td>
        <td class="nowrap">${c.amount} ${c.kind === 'days' ? 'days' : 'credits'}</td><td class="num">${c.uses} / ${c.max_uses}</td><td class="small nowrap">${esc(App.fmtDate(c.expires_at)) || '—'}</td>
        <td class="small">${esc(c.note || '')}</td><td class="small">${c.used_by.map((u) => esc(u.name)).join(', ')}</td>
        <td><button type="button" class="btn small" data-toggle="${esc(c.code)}" data-active="${c.active}">${c.active ? 'Disable' : 'Enable'}</button></td></tr>`).join('')
      : '<tr><td colspan="7"><div class="empty">No codes yet.</div></td></tr>'}</tbody></table></div></div></div>`;
    $('#cKind').onchange = () => { $('#cAmount').value = $('#cKind').value === 'days' ? 30 : 10; };
    $('#cCreate').onclick = async () => {
      try {
        const x = await api('/admin/codes', { kind: $('#cKind').value, amount: $('#cAmount').value, count: $('#cCount').value, maxUses: $('#cUses').value,
          expiresAt: App.fromLocalInput($('#cExp').value), note: $('#cNote').value });
        await codes();
        $('#cOut').innerHTML = '<div class="note ok">Created: ' + x.codes.map((c) => '<span class="code-box" style="font-size:15px;margin:3px">' + esc(c) + '</span>').join(' ') + '</div>';
      } catch (e) { toast(e.message, true); }
    };
    $$('[data-copy]').forEach((b) => b.onclick = () => App.copyText(b.dataset.copy));
    $$('[data-toggle]').forEach((b) => b.onclick = async () => { await api('/admin/codes/' + encodeURIComponent(b.dataset.toggle), { active: b.dataset.active !== 'true' }); codes(); });
  }

  async function users(role) {
    view.innerHTML = `<div class="panel"><div class="hd"><h2>${role === 'teacher' ? 'Teachers' : 'Students'}</h2><input type="search" id="uq" placeholder="Search name or email…" style="max-width:260px" aria-label="Search"></div>
      <div class="tablewrap"><table class="list"><thead><tr><th>Name</th><th>Email</th>${role === 'teacher' ? '<th>Access</th><th>Classes / exams</th>' : '<th>Student no.</th>'}<th></th></tr></thead><tbody id="urows"></tbody></table></div></div>`;
    const load = async () => {
      const r = await api('/admin/users?role=' + role + '&q=' + encodeURIComponent($('#uq').value));
      $('#urows').innerHTML = r.users.length ? r.users.map((u) => `<tr${u.disabled ? ' style="opacity:.55"' : ''}><td class="user-name"><b>${esc(u.name)}</b>${u.school ? '<div class="small muted">' + esc(u.school) + '</div>' : ''}${u.disabled ? ' <span class="tag bad">Disabled</span>' : ''}</td>
        <td>${esc(u.email)}<div class="small muted">Joined ${esc(App.fmtDay(u.created_at))}</div></td>
        ${role === 'teacher' ? `<td class="small">${u.teacher_until && new Date(u.teacher_until) > Date.now() ? '<span class="tag ok">Until ' + esc(App.fmtDay(u.teacher_until)) + '</span>' : ''} ${u.credits} credit${u.credits === 1 ? '' : 's'}</td><td class="num">${u.class_count} / ${u.exam_count}</td>` : `<td>${esc(u.student_no || '')}</td>`}
        <td><div class="user-actions${role === 'teacher' ? ' two' : ''}">${role === 'teacher' ? `<button type="button" class="btn small primary" data-grant="${u.id}">Give access…</button>` : ''}
          <button type="button" class="btn small" data-reset="${u.id}">Reset password</button><button type="button" class="btn small" data-disable="${u.id}" data-state="${u.disabled}">${u.disabled ? 'Enable' : 'Disable'}</button><button type="button" class="btn small danger" data-delete="${u.id}">Delete</button></div></td></tr>`).join('')
        : '<tr><td colspan="6"><div class="empty">Nobody found.</div></td></tr>';
      $$('[data-grant]').forEach((b) => b.onclick = () => {
        const u = r.users.find((x) => x.id === b.dataset.grant);
        dialog('Give access to ' + u.name, `<div class="grid2"><div class="field"><label for="gCred">Add credits</label><input type="number" id="gCred" value="0"><div class="hint">Negative to remove</div></div>
          <div class="field"><label for="gDays">Add days of full access</label><input type="number" id="gDays" value="30"></div></div>
          <div class="field"><label for="gReason">Reason <span class="muted">(shown in their history)</span></label><input type="text" id="gReason" placeholder="e.g. Free trial"></div>`, {
          buttons: [{ label: 'Cancel' }, { label: 'Save', primary: true, onClick: async (ov) => {
            await api('/admin/users/' + u.id, { credits: $('#gCred', ov).value, days: $('#gDays', ov).value, reason: $('#gReason', ov).value }); toast('Saved'); load();
          } }],
        });
      });
      $$('[data-reset]').forEach((b) => b.onclick = async () => {
        if (!(await App.confirmBox('Reset password?', 'This creates a temporary password and signs the user out everywhere. Give it to them privately.', 'Reset password'))) return;
        const x = await api('/admin/users/' + b.dataset.reset + '/reset-password', {});
        dialog('Temporary password', `<p style="margin-top:0">Give this to the user privately. They can change it after signing in.</p><span class="code-box">${esc(x.tempPassword)}</span>`, { buttons: [{ label: 'Done', primary: true }] });
      });
      $$('[data-disable]').forEach((b) => b.onclick = async () => { await api('/admin/users/' + b.dataset.disable, { disabled: b.dataset.state !== 'true' }); load(); });
      $$('[data-delete]').forEach((b) => b.onclick = () => deleteUser(b.dataset.delete, load));
    };
    let t; $('#uq').oninput = () => { clearTimeout(t); t = setTimeout(load, 300); };
    await load();
  }

  async function admins() {
    const r = await api('/admin/admins');
    view.innerHTML = `<div class="stack"><div class="panel"><div class="hd"><h2>Admins</h2><button type="button" class="btn primary" id="addAdmin">+ Add admin</button></div>
      <div class="tablewrap"><table class="list"><thead><tr><th>Name</th><th>Email</th><th>Since</th><th></th></tr></thead><tbody>
      ${r.admins.map((a) => `<tr><td><b>${esc(a.name)}</b> ${a.isOwner ? '<span class="tag">Site owner</span>' : ''} ${a.isMe ? '<span class="tag grey">You</span>' : ''}${a.disabled ? ' <span class="tag bad">Disabled</span>' : ''}</td>
        <td>${esc(a.email)}</td><td class="small nowrap">${esc(App.fmtDay(a.created_at))}</td>
        <td class="nowrap">${a.isOwner || a.isMe ? '' : `<button type="button" class="btn small danger" data-demote="${a.id}">Remove admin rights</button>`}</td></tr>`).join('')}</tbody></table></div></div>
      <div class="note info small">Admins can do everything on this console: create access codes, approve credit requests, manage teachers and students, and change site settings.
        They can also publish exams without credits. Removing admin rights turns the person back into a teacher; their classes and exams stay.
        The <b>site owner</b> (the email set as ADMIN_EMAIL on the server) cannot be removed or disabled by other admins, and only the owner can reset an admin's password.</div></div>`;
    $('#addAdmin').onclick = () => dialog('Add an admin', `<div class="field"><label for="adEmail">Email</label><input type="email" id="adEmail" autocomplete="off">
        <div class="hint">If a teacher already uses this email, they are made an admin and keep their classes and exams.</div></div>
      <div class="field"><label for="adName">Full name <span class="muted">(for a new account)</span></label><input type="text" id="adName" autocomplete="off"></div>`, {
      buttons: [{ label: 'Cancel' }, { label: 'Add admin', primary: true, onClick: async (ov) => {
        const x = await api('/admin/admins', { email: $('#adEmail', ov).value, name: $('#adName', ov).value });
        if (x.created) {
          dialog('Admin account created', `<p style="margin-top:0">Give ${esc(x.name)} this <b>temporary password</b> privately. They should change it after signing in (My account → Change password).</p>
            <span class="code-box">${esc(x.tempPassword)}</span>`, { buttons: [{ label: 'Done', primary: true }] });
        } else toast(x.name + ' is now an admin');
        admins();
      } }],
    });
    $$('[data-demote]').forEach((b) => b.onclick = async () => {
      const a = r.admins.find((x) => x.id === b.dataset.demote);
      if (!(await App.confirmBox('Remove admin rights?', a.name + ' will become a teacher. Their classes and exams stay.', 'Remove admin rights', true))) return;
      try { await api('/admin/admins/' + a.id + '/remove', {}); toast(a.name + ' is no longer an admin'); admins(); } catch (e) { toast(e.message, true); }
    });
  }

  /** Shows what will be removed, then asks for the email before deleting for good. */
  async function deleteUser(id, after) {
    let u;
    try { u = (await api('/admin/users/' + id + '/impact')).impact; } catch (e) { toast(e.message, true); return; }
    const plural = (n, one, many) => n + ' ' + (n === 1 ? one : many);
    const lost = u.role === 'teacher'
      ? [plural(u.classes, 'class', 'classes'), plural(u.exams, 'exam', 'exams'), plural(u.questions, 'question', 'questions'), plural(u.student_attempts, 'student result', 'student results')]
      : [plural(u.own_attempts, 'exam attempt', 'exam attempts') + ' and their answers', plural(u.enrollments, 'class membership', 'class memberships')];
    dialog('Delete ' + u.name + '?', `<div class="note bad" style="margin-bottom:12px"><b>This cannot be undone.</b> Deleting this ${u.role} also permanently deletes:
        <ul style="margin:6px 0 0;padding-left:18px">${lost.map((l) => '<li>' + esc(l) + '</li>').join('')}</ul></div>
      ${u.role === 'teacher' && u.exams ? '<p class="small">Tip: to keep their exams and results, use <b>Disable</b> instead: they can no longer sign in, but nothing is lost.</p>' : ''}
      <div class="field"><label for="delEmail">Type <b>${esc(u.email)}</b> to confirm</label><input type="text" id="delEmail" autocomplete="off"></div>`, {
      buttons: [{ label: 'Cancel' }, { label: 'Delete permanently', danger: true, onClick: async (ov) => {
        await api('/admin/users/' + u.id + '/delete', { confirmEmail: $('#delEmail', ov).value });
        toast(u.name + ' was deleted');
        after();
      } }],
    });
  }

  /** QR code upload for a payment method (saved right away). */
  const qrField = (method, id) => `<div class="field qrfield"><label>QR code <span class="muted">(optional)</span></label>
    <div class="qrrow">${id ? `<img src="/api/admin/payment-qr/${method}?v=${encodeURIComponent(id)}" alt="QR code" class="qrthumb">` : '<div class="qrthumb empty">No QR</div>'}
      <div><input type="file" accept="image/*" data-qr="${method}"> ${id ? `<button type="button" class="btn small danger" data-qrdel="${method}">Remove</button>` : ''}
      <div class="hint">Use the "Receive money" QR (QR Ph) from GCash, Maya or your bank app. Teachers scan it, and only part of your name is shown.</div></div></div></div>`;

  async function settings() {
    const s = (await api('/admin/settings')).settings;
    view.innerHTML = `<div class="panel"><div class="hd"><h2>Site settings</h2></div><div class="bd">
      <div class="grid2"><div class="field"><label for="sName">Site name</label><input type="text" id="sName" value="${esc(s.siteName)}"></div>
        <div class="field"><label for="sTz">Time zone</label><input type="text" id="sTz" value="${esc(s.timeZone)}"><div class="hint">e.g. Asia/Manila</div></div></div>
      <div class="field" style="margin-bottom:6px"><label for="sTeachMode">New teacher accounts</label>
        <select id="sTeachMode" style="max-width:520px">
          <option value="open"${s.teacherSignup && !s.teacherApproval ? ' selected' : ''}>Open: anyone can sign up as a teacher</option>
          <option value="approval"${s.teacherSignup && s.teacherApproval ? ' selected' : ''}>Need an access code or my approval (requests come to Teacher sign-ups)</option>
          <option value="closed"${!s.teacherSignup ? ' selected' : ''}>Closed: no teacher sign-ups</option></select>
        <div class="hint">With an access code from you, a teacher's account works at once. Without one, they send a request and you approve it in <a href="#signups">Teacher sign-ups</a>.</div></div>
      <div class="field" style="margin:6px 0 4px"><label for="sWelcome">Free credits for each new teacher</label><input type="number" id="sWelcome" min="0" max="1000" value="${esc(s.signupCredits)}" style="max-width:120px"><div class="hint">Given once, when a teacher signs up. 0 = none.</div></div>
      <label class="check"><input type="checkbox" id="sStud"${s.studentSignup ? ' checked' : ''}> Anyone can sign up as a student</label>
      <h3 class="settings-h">Credit packages</h3>
      <div class="grid2"><div class="field"><label for="sPack">Packages, one per line: <code>credits = price</code></label><textarea id="sPack" rows="4">${esc(s.creditPackages)}</textarea>
        <div class="hint">e.g. <code>10 = 100</code> means 10 credits for 100. Teachers pick one of these.</div></div>
        <div class="field"><label for="sPass">Day passes, one per line: <code>days = price</code></label><textarea id="sPass" rows="3">${esc(s.passPackages)}</textarea>
          <div class="hint">e.g. <code>1 = 49</code>: unlimited publishing for 24 hours for 49. Leave empty to sell no day passes.</div></div></div>
      <div class="grid2"><div class="field"><label for="sCreditMin">Minutes of exam time per credit</label><input type="number" id="sCreditMin" min="0" max="1000" value="${esc(s.creditMinutes)}" style="max-width:120px">
          <div class="hint">30 = a 60-minute exam uses 2 credits. Exams without a time limit and paper exams use 1. 0 = 1 credit per exam.</div></div>
        <div class="field"><label for="sCur">Currency</label><input type="text" id="sCur" value="${esc(s.currency)}" maxlength="3" style="text-transform:uppercase;max-width:120px"><div class="hint">PHP, USD …</div></div></div>
      <h3 class="settings-h">Payment methods</h3>
      <label class="check" style="margin-bottom:8px"><input type="checkbox" id="sPayOn"${s.paymentsEnabled ? ' checked' : ''}> <b>Show payment options to teachers</b> (Buy credits)</label>
      <div class="hint" style="margin:-4px 0 10px">When off, teachers see <b>Request an access code</b> instead, and you approve their requests in Credit requests.</div>
      <div class="paymethod"><label class="check"><input type="checkbox" id="sPmOn"${s.paymongoEnabled ? ' checked' : ''}> <b>PayMongo: GCash, Maya, cards, QR Ph</b> <span class="muted small">(credits are added automatically)</span></label>
        <div id="sPmStatus" class="note small info">Checking…</div>
        <div class="field"><label for="sPmMethods">Ways to pay on PayMongo's page</label><input type="text" id="sPmMethods" value="${esc(s.paymongoMethods)}">
          <div class="hint">Separated by commas: <code>gcash, paymaya, card, qrph</code> (also <code>grab_pay</code>, <code>shopee_pay</code>, <code>billease</code>, <code>dob</code>). Use only the ones PayMongo turned on for your account. Prices must be in <b>PHP</b>.</div></div></div>
      <div class="paymethod"><label class="check"><input type="checkbox" id="sBankOn"${s.bankEnabled ? ' checked' : ''}> <b>Bank transfer</b></label>
        <div class="field"><label for="sBank">Bank details shown to teachers</label><textarea id="sBank" rows="4">${esc(s.bankDetails)}</textarea><div class="hint">Bank name, account name, account number. <b>To hide your account number</b>, leave this blank and upload a QR code instead.</div></div>
        ${qrField('bank', s.bankQr)}</div>
      <div class="paymethod"><label class="check"><input type="checkbox" id="sPpOn"${s.paypalEnabled ? ' checked' : ''}> <b>PayPal</b></label>
        <div id="sPpStatus" class="note small"></div>
        <div class="field"><label for="sPpLink">PayPal.me link or PayPal email <span class="muted">(used when automatic checkout is not set up)</span></label><input type="text" id="sPpLink" value="${esc(s.paypalLink)}" placeholder="https://paypal.me/yourname"></div></div>
      <div class="paymethod"><label class="check"><input type="checkbox" id="sOtherOn"${s.otherEnabled ? ' checked' : ''}> <b>GCash / other</b></label>
        <div class="field"><label for="sPay">Instructions shown to teachers</label><textarea id="sPay" rows="3">${esc(s.paymentInstructions)}</textarea>
          <div class="hint">To hide your GCash number, remove it from this text and upload your GCash QR code instead.</div></div>
        ${qrField('other', s.otherQr)}</div>
      <h3 class="settings-h">Business details and policies</h3>
      <div class="hint" style="margin:-4px 0 10px">Shown on the public pages <a href="/about" target="_blank">About</a>, <a href="/pricing" target="_blank">Pricing</a>, <a href="/terms" target="_blank">Terms</a>, <a href="/privacy" target="_blank">Privacy</a> and <a href="/refunds" target="_blank">Refunds</a> (linked at the bottom of the sign-in page). Payment providers like PayMongo ask for these pages.</div>
      <div class="grid2"><div class="field"><label for="sBizName">Business name</label><input type="text" id="sBizName" value="${esc(s.businessName)}"></div>
        <div class="field"><label for="sBizEmail">Business email</label><input type="email" id="sBizEmail" value="${esc(s.businessEmail)}" placeholder="e.g. support@yourdomain.com"></div></div>
      <div class="grid2"><div class="field"><label for="sBizAddr">Business address</label><input type="text" id="sBizAddr" value="${esc(s.businessAddress)}" placeholder="City, Province, Philippines"></div>
        <div class="field"><label for="sBizPhone">Phone <span class="muted">(optional)</span></label><input type="text" id="sBizPhone" value="${esc(s.businessPhone)}"></div></div>
      <div class="field"><label for="sRefundDays">Refund window for unused credits (days)</label><input type="number" id="sRefundDays" min="0" max="365" value="${esc(s.refundDays)}" style="max-width:120px">
        <div class="hint">Teachers can ask for their money back for credits they have not used, within this many days of buying them.</div></div>
      <h3 class="settings-h">Email (forgot password)</h3>
      <div class="paymethod"><div id="sEmailStatus" class="note small info">Checking…</div>
        <button type="button" class="btn small" id="sTestEmail" style="margin-top:8px">Send me a test email</button></div>
      <h3 class="settings-h">Safety: updates and backups</h3>
      <div class="paymethod"><label class="check"><input type="checkbox" id="sSebStrict"${s.sebStrict ? ' checked' : ''}> <b>Strict exams: accept Safe Exam Browser only with this site's exact settings</b></label>
        <div class="hint">Leave this off until a test on a real computer shows "verified" on the Safe Exam Browser test page (open <b>${location.origin.replace(/^http/, 'seb')}/seb/check.seb</b> there). Off: any Safe Exam Browser is accepted and Results shows whether it was verified.</div></div>
      <div class="paymethod"><label class="check"><input type="checkbox" id="sPause"${s.updatesPaused ? ' checked' : ''}> <b>Pause site updates</b> (e.g. during exam week)</label>
        <div class="hint">While on, new versions of the site are not installed, so nothing changes during your exams. Updates also wait by themselves while students are taking an exam. Turn it off after the exams.</div></div>
      <div class="field"><label for="sDbLimit">Database size limit (MB)</label><input type="number" id="sDbLimit" min="1" value="${esc(s.dbLimitMb)}" style="max-width:140px">
        <div class="hint">Your database plan's storage limit, for the Storage box on the Overview. Neon's free plan: 512 MB. You are warned at 80%.</div></div>
      <div class="paymethod" id="sBackups"><div class="small muted">Checking backups…</div></div>
      <h3 class="settings-h">Support</h3>
      <div class="field"><label for="sSupport">Support contact <span class="muted">(optional)</span></label><input type="text" id="sSupport" value="${esc(s.supportContact)}" placeholder="e.g. Email support@abnjworks.com"></div>
      <button type="button" class="btn primary" id="sSave">Save settings</button></div></div>`;
    $$('[data-qr]').forEach((inp) => { inp.onchange = async () => {
      const f = inp.files[0]; if (!f) return;
      try { const pic = await App.pictureToDataUrl(f); await api('/admin/payment-qr', { method: inp.dataset.qr, dataUrl: pic.dataUrl }); toast('QR code saved'); settings(); }
      catch (e) { toast(e.message, true); inp.value = ''; }
    }; });
    $$('[data-qrdel]').forEach((b) => { b.onclick = async () => {
      await api('/admin/payment-qr', { method: b.dataset.qrdel, remove: true }); toast('QR code removed'); settings();
    }; });
    const drawBackups = async () => {
      const box = $('#sBackups'); if (!box) return;
      const r = await api('/admin/backups');
      if (!r.owner) { box.innerHTML = '<div class="small muted">Backups are managed by the site owner.</div>'; return; }
      const fmtKB = (b) => (b > 1048576 ? (b / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(b / 1024)) + ' KB');
      box.innerHTML = `<b>Database backups</b>
        <div class="hint">${r.nightly ? 'A backup is made every night at about 2 AM and the newest 14 are kept on the server (<code>~/exam-wizard/backups</code>).' : 'Nightly backups run on the real server only (not in this test copy).'} Download one now and then to keep a copy of your own.</div>
        ${r.backups.length ? '<table class="list" style="margin:8px 0"><tbody>' + r.backups.slice(0, 5).map((f) => `<tr><td>${esc(App.fmtDate(f.at))}</td><td class="num">${fmtKB(f.bytes)}</td>
          <td><a class="btn small" href="/api/admin/backups/${encodeURIComponent(f.name)}" download>Download</a></td></tr>`).join('') + '</tbody></table>' : '<p class="small muted">No backups yet.</p>'}
        <button type="button" class="btn small" id="sBackupNow">Make a backup now</button>`;
      $('#sBackupNow').onclick = async () => {
        $('#sBackupNow').disabled = true;
        try { const x = await api('/admin/backups', {}); toast('Backup saved (' + fmtKB(x.backup.bytes) + ')'); drawBackups(); } catch (e) { toast(e.message, true); $('#sBackupNow').disabled = false; }
      };
    };
    drawBackups().catch(() => {});
    $('#sTestEmail').onclick = async () => {
      try { const r = await api('/admin/test-email', {}); toast('Test email sent to ' + r.to + '. Check the inbox (and Spam).'); } catch (e) { toast(e.message, true); }
    };
    api('/admin/payments').then((x) => {
      const e = $('#sEmailStatus');
      if (e) { e.className = 'note small ' + (x.email ? 'ok' : 'info'); e.innerHTML = x.email
        ? '✓ <b>Email is on.</b> "Forgot your password?" on the sign-in page sends a reset link.'
        : 'Email is off: "Forgot your password?" tells people to ask you. To turn it on, add the SMTP settings to the server (see the README, "Email").'; }
      const pm = $('#sPmStatus');
      if (pm) {
        pm.className = 'note small ' + (x.paymongo && x.paymongo.webhook ? 'ok' : x.paymongo ? 'warn' : 'info');
        pm.innerHTML = !x.paymongo
          ? 'Not connected yet. Add <code>PAYMONGO_SECRET_KEY</code> to the server\'s <code>.env</code> file (see the README, "PayMongo").'
          : '✓ <b>PayMongo is connected</b>' + (x.paymongo.test ? ' in <b>test mode</b> (no real money)' : '') + '.' +
            (x.paymongo.webhook ? ' ✓ Payment notifications are on: credits are added even if a teacher closes the page after paying.'
              : '<br><b>One more step:</b> turn on payment notifications, so credits are added even if a teacher closes the page after paying.' +
                ' <button type="button" class="btn small primary" id="sPmHook">Connect payment notifications</button>');
        const hb = $('#sPmHook');
        if (hb) hb.onclick = async () => {
          hb.disabled = true; hb.textContent = 'Connecting…';
          try { await api('/admin/paymongo/webhook', {}); toast('Payment notifications are on'); settings(); }
          catch (e) { toast(e.message, true); hb.disabled = false; hb.textContent = 'Connect payment notifications'; }
        };
      }
      const n = $('#sPpStatus'); if (!n) return;
      n.className = 'note small ' + (x.paypalCheckout ? 'ok' : 'info');
      n.innerHTML = x.paypalCheckout
        ? '✓ <b>Automatic PayPal checkout is on</b>' + (x.paypalCheckout.sandbox ? ' in <b>test mode</b> (sandbox, no real money)' : '') + '. Teachers pay by PayPal or card and their credits are added at once.'
        : 'Automatic checkout is off: teachers send money to the link below and you approve their request. To turn on automatic checkout, add <code>PAYPAL_CLIENT_ID</code> and <code>PAYPAL_CLIENT_SECRET</code> on the server (see the README).';
    }).catch(() => {});
    $('#sSave').onclick = async () => {
      await api('/admin/settings', { siteName: $('#sName').value, timeZone: $('#sTz').value, teacherSignup: $('#sTeachMode').value !== 'closed', teacherApproval: $('#sTeachMode').value === 'approval', studentSignup: $('#sStud').checked, signupCredits: $('#sWelcome').value,
        paymentsEnabled: $('#sPayOn').checked, creditPackages: $('#sPack').value, passPackages: $('#sPass').value, creditMinutes: $('#sCreditMin').value, currency: $('#sCur').value, bankEnabled: $('#sBankOn').checked, bankDetails: $('#sBank').value,
        paymongoEnabled: $('#sPmOn').checked, paymongoMethods: $('#sPmMethods').value,
        businessName: $('#sBizName').value, businessEmail: $('#sBizEmail').value, businessAddress: $('#sBizAddr').value, businessPhone: $('#sBizPhone').value, refundDays: $('#sRefundDays').value,
        paypalEnabled: $('#sPpOn').checked, paypalLink: $('#sPpLink').value, otherEnabled: $('#sOtherOn').checked,
        paymentInstructions: $('#sPay').value, supportContact: $('#sSupport').value, dbLimitMb: $('#sDbLimit').value, updatesPaused: $('#sPause').checked, sebStrict: $('#sSebStrict').checked }).then(() => toast('Settings saved'), (e) => toast(e.message, true));
    };
  }

  badge();
  route();
})();
