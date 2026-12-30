/* Paper exams: the student keys in the answers written on their printed paper.
 * Code → "Is this you?" (name from the paper) → photo → answers (same numbers and letters as the paper) → check → submit.
 * At a key-in station (/keyin?t=…, a laptop in the room) the page goes back to the start for the next student. */
(function () {
  'use strict';
  const $ = (s, r) => (r || document).querySelector(s);
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const token = new URLSearchParams(location.search).get('t') || '';
  const examParam = new URLSearchParams(location.search).get('exam') || ''; // the teacher keying in papers (Results → Papers)
  const screen = $('#screen');
  let station = !!token, teacher = false, hello = null, cur = null, stream = null, resetTimer = null, batch = null;

  async function api(body) {
    const res = await fetch('/api/keyin', { method: 'POST', credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' }, body: JSON.stringify(Object.assign({ t: token || undefined, exam: examParam || undefined }, body)) });
    let d; try { d = await res.json(); } catch (e) { d = { ok: false, error: 'The server did not answer. Check the internet and try again.' }; }
    if (!d.ok) { const e = new Error(d.error || 'Something went wrong.'); e.code = d.code; throw e; }
    return d;
  }
  const deviceType = () => (matchMedia('(pointer: coarse)').matches && !matchMedia('(hover: hover)').matches ? (Math.min(window.screen.width, window.screen.height) < 520 ? 'phone' : 'tablet') : 'computer');
  function stopCam() { if (stream) { stream.getTracks().forEach((t) => t.stop()); stream = null; } }
  function err(msg) { const e = $('#kerr'); if (e) { e.textContent = msg; e.hidden = !msg; } }

  // ── 1. The code ──
  function codeScreen(msg) {
    stopCam(); cur = null; clearTimeout(resetTimer);
    const head = teacher
      ? `<h1 style="margin-bottom:2px">Key in papers: ${esc(hello.title)}</h1><p class="muted">Signed in as the teacher (${esc(hello.name)}). No photo is taken and there is no time limit.</p>${batchHtml()}
        <h2 style="font-size:18px;margin:22px 0 0">Or key in one paper by its code</h2>`
      : station
      ? `<h1 style="margin-bottom:2px">${esc(hello ? hello.title : 'Key in your answers')}</h1><p class="muted">Key-in station${hello && hello.label ? ' · ' + esc(hello.label) : ''}. Done with your paper? Type the code on its first page.</p>`
      : `<h1 style="margin-bottom:2px">Key in your answers</h1><p class="muted">Signed in as <b>${esc(hello ? hello.name : '')}</b>. Type the code on the first page of your paper.</p>`;
    screen.innerHTML = `${head}
      <form id="codeForm" class="center" autocomplete="off" style="margin:20px 0">
        <label for="code" class="small muted" style="display:block;margin-bottom:6px">Paper code</label>
        <input id="code" class="codebox" maxlength="12" placeholder="XXXX-XXXX" autocapitalize="characters" spellcheck="false" required>
        <p><button class="btn primary big" type="submit">Continue</button></p>
        <div id="kerr" class="notice bad" ${msg ? '' : 'hidden'}>${esc(msg || '')}</div>
      </form>
      <p class="small muted">The code has 8 letters and numbers, e.g. K7MQ-3XPD. Check that the paper in front of you is yours: your name is on its first page.</p>`;
    const inp = $('#code');
    inp.oninput = () => { // XXXX-XXXX as they type
      const v = inp.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8);
      inp.value = v.length > 4 ? v.slice(0, 4) + '-' + v.slice(4) : v;
    };
    if (!teacher) inp.focus();
    if (teacher) batchWire();
    $('#codeForm').onsubmit = async (e) => {
      e.preventDefault();
      const btn = $('#codeForm button'); btn.disabled = true; err('');
      try { const r = await api({ action: 'lookup', code: inp.value }); confirmScreen(r); } catch (x) { err(x.message); } finally { btn.disabled = false; }
    };
  }

  // ── 2. Is this you? + photo ──
  async function confirmScreen(p) {
    if (p.done && p.teacher && p.again) { cur = { code: p.code, name: p.name, photo: null }; await openPaper(null, '', true); return; }
    if (p.done) {
      screen.innerHTML = `<div class="center"><h1>Already keyed in</h1><p>The answers of the paper of <b>${esc(p.name)}</b> (${esc(p.code)}) were already received.</p>
        ${p.teacher ? `<p class="muted">To correct them, key this paper in again: the new answers replace the old ones and the score is recalculated. Essays you already graded keep their points.</p>
          <p style="display:flex;gap:10px;justify-content:center"><button class="btn big" id="back">Back</button><button class="btn primary big" id="again">Key in again (replace the answers)</button></p></div>`
        : `<p class="muted">If this is wrong, tell your teacher.</p><button class="btn primary big" id="back">OK</button></div>`}`;
      $('#back').onclick = () => codeScreen();
      if ($('#again')) $('#again').onclick = async () => { cur = { code: p.code, name: p.name, photo: null }; try { await openPaper(null, '', true); } catch (x) { alert(x.message); } };
      return;
    }
    cur = { code: p.code, name: p.name, photo: null };
    if (p.teacher) { await openPaper(null, ''); return; }
    screen.innerHTML = `<div class="center">
      <p class="muted" style="margin:0">${esc(p.title)} · ${esc(p.className)}</p>
      <h1 style="margin:10px 0 0">Is this you?</h1>
      <div class="who">${esc(p.name)}</div>
      <div class="muted">${p.studentNo ? 'ID number ' + esc(p.studentNo) + ' · ' : ''}Paper ${esc(p.code)}${p.set ? ' · <b>Set ' + esc(p.set) + '</b>' : ''}</div>
      ${p.minutes ? `<div class="notice warn" style="margin-top:14px">You have <b>${p.minutes} minute${p.minutes === 1 ? '' : 's'}</b> to key in your answers, starting when you click Yes. Have your paper ready.</div>` : ''}
      ${p.photo ? `<div class="camwrap" id="cam"><video id="video" muted playsinline autoplay></video></div>
        <p class="small muted" id="camNote">A photo of you is taken when you click Yes, so your teacher can see who keyed in these answers.</p>` : ''}
      <div id="kerr" class="notice bad" hidden></div>
      <p style="display:flex;gap:10px;justify-content:center;flex-wrap:wrap">
        <button class="btn big" id="no">No, that's not me</button>
        <button class="btn primary big" id="yes">${p.photo ? 'Yes, this is me — take my photo' : 'Yes, this is me'}</button></p></div>`;
    $('#no').onclick = () => codeScreen('Then this is not your paper (or the code was typed wrong). Check the code on the first page of your own paper.');
    let camProblem = '';
    if (p.photo) {
      try {
        stream = await navigator.mediaDevices.getUserMedia({ video: { width: { ideal: 640 }, height: { ideal: 480 }, facingMode: 'user' }, audio: false });
        $('#video').srcObject = stream;
      } catch (e) {
        camProblem = e && e.name ? e.name : 'no camera';
        $('#cam').hidden = true;
        $('#camNote').textContent = 'The camera could not be opened (' + camProblem + '). You can still continue; your teacher will see that no photo was taken.';
      }
    }
    $('#yes').onclick = async () => {
      $('#yes').disabled = true; err('');
      let photo = null;
      const v = $('#video');
      if (stream && v && v.videoWidth) {
        const c = document.createElement('canvas'); const w = 320; c.width = w; c.height = Math.round(w * v.videoHeight / v.videoWidth);
        c.getContext('2d').drawImage(v, 0, 0, c.width, c.height);
        photo = c.toDataURL('image/jpeg', 0.7);
      }
      stopCam();
      try { await openPaper(photo, camProblem); } catch (x) { err(x.message); $('#yes').disabled = false; }
    };
  }
  async function openPaper(photo, camProblem, again) {
    const r = await api({ action: 'open', code: cur.code, again: again || undefined, photo, noPhoto: photo ? '' : camProblem || 'camera not ready', env: { userAgent: navigator.userAgent, device: deviceType() } });
    Object.assign(cur, r, { answers: {}, leftN: 0, sending: false, pages: [], aiIds: new Set(),
      deadlineMs: r.deadline ? new Date(r.deadline).getTime() - (new Date(r.serverNow).getTime() - Date.now()) : 0 });
    const g = batch && batch.groups.get(cur.code);
    if (g) cur.pages = g.pages.slice();
    if (g && g.row) {
      const t = await api({ action: 'table', code: cur.code, attemptId: cur.attemptId, again: cur.again || undefined, row: g.row });
      Object.assign(cur.answers, t.answers); Object.keys(t.answers).forEach((id) => cur.aiIds.add(id));
      cur.fillFrom = 'the CSV';
      cur.scanNote = '<span class="aitag">From the CSV</span> ' + t.read + ' of ' + t.total + ' answers were filled in from your file (marked "check it"). <b>Compare each one with the paper</b>, then save.';
    }
    answerScreen(); tick();
    if (g && cur.scan && cur.pages.length && !g.row) readPages();
  }

  // ── 3. The answers ──
  const ROMAN = ['I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII', 'IX', 'X'];
  function numbers() {
    const P = window.EWQ && EWQ.partsOf(cur.questions, cur.parts);
    return cur.questions.map((q, i) => (P ? { n: P.at[i].n, part: P.list[P.at[i].group], first: P.list[P.at[i].group].first === i } : { n: i + 1 }));
  }
  const label = (nb) => (nb.part ? nb.part.short + ' · ' : '') + 'No. ' + nb.n;
  function answered(q) {
    const v = cur.answers[q.id];
    if (q.type === 'ESSAY') return !cur.typeEssays || String(v || '').trim() !== '';
    if (q.type === 'FIB' && (q.text.match(/_{3,}/g) || []).length > 1) { try { return JSON.parse(v || '[]').every((x) => String(x || '').trim()); } catch (e) { return false; } }
    return v !== undefined && String(v).trim() !== '';
  }

  function answerScreen() {
    clearTimeout(resetTimer);
    const nbs = numbers();
    screen.innerHTML = `<h1 style="margin-bottom:2px">${esc(cur.title)}</h1>
      <p class="muted" style="margin-top:0">${esc(cur.name)} · Paper ${esc(cur.code)}</p>
      ${cur.again ? '<div class="notice warn"><b>Keying in again:</b> when you save, these answers replace the ones keyed in before and the score is recalculated. Essays you already graded keep their points.</div>' : ''}
      <div class="notice info">Copy each answer <b>from your paper</b>. The numbers and the letters of the choices are the same as on your paper. ${cur.typeEssays ? 'Type your essays <b>word for word</b> as on your paper; your teacher compares them with it.' : 'Essays and solutions stay on the paper; your teacher grades them there.'}
        ${cur.flagLeave ? '<br><b>Stay on this page</b> until you submit: leaving it (another tab or app) is noted for your teacher.' : ''}
        ${cur.deadlineMs ? '<br>When the time is up, what you have typed is sent by itself.' : ''}</div>
      ${leftNote()}
      ${cur.scan ? scanHtml() : cur.scanNote ? '<div class="scanbox small">' + cur.scanNote + '</div>' : ''}
      <div id="qs"></div>
      <div class="sticky-bar"><span class="small muted" id="count"></span>${timerEl()}<button class="btn primary big" id="review">Check my answers</button></div>`;
    const box = $('#qs');
    cur.questions.forEach((q, i) => {
      const nb = nbs[i];
      if (nb.first) { const h = document.createElement('h2'); h.className = 'part-title'; EWQ.setText(h, nb.part.title); box.appendChild(h); }
      const d = document.createElement('div'); d.className = 'kq' + (cur.aiIds.has(q.id) ? ' ai' : ''); d.dataset.id = q.id;
      const head = document.createElement('div');
      head.innerHTML = `<span class="kn">${nb.n}.</span><span class="kmeta">${q.points}${q.bonus ? ' bonus' : ''} pt${q.points === 1 ? '' : 's'}</span>${cur.aiIds.has(q.id) ? ' <span class="aitag">from ' + (cur.fillFrom || 'the photo') + ': check it</span>' : ''}`;
      d.addEventListener('input', () => { if (cur.aiIds.delete(q.id)) { d.classList.remove('ai'); const t = d.querySelector('.aitag'); if (t) t.remove(); } });
      d.appendChild(head);
      const nBlanks = q.type === 'FIB' ? (q.text.match(/_{3,}/g) || []).length : 0;
      const text = document.createElement('div'); text.className = 'q-text';
      d.appendChild(text);
      if (q.image) { const im = document.createElement('img'); im.className = 'qimg'; im.alt = 'Picture of the question'; im.src = q.image.src; d.appendChild(im); }
      if (q.type === 'MC') {
        EWQ.setText(text, q.text);
        const ch = document.createElement('div'); ch.className = 'kchoices';
        q.choices.forEach((c, ci) => {
          const l = document.createElement('label');
          l.innerHTML = `<input type="radio" name="q_${q.id}" value="${esc(c.key)}"${cur.answers[q.id] === c.key ? ' checked' : ''}><span class="kl">${String.fromCharCode(65 + ci)}.</span>`;
          const sp = document.createElement('span'); EWQ.setText(sp, c.text); l.appendChild(sp);
          l.querySelector('input').onchange = () => { cur.answers[q.id] = c.key; mark(); };
          ch.appendChild(l);
        });
        d.appendChild(ch);
      } else if (q.type === 'TF') {
        EWQ.setText(text, q.text);
        const ch = document.createElement('div'); ch.className = 'kchoices';
        [['TRUE', 'True'], ['FALSE', 'False']].forEach(([v, t]) => {
          const l = document.createElement('label');
          l.innerHTML = `<input type="radio" name="q_${q.id}" value="${v}"${cur.answers[q.id] === v ? ' checked' : ''}> ${t}`;
          l.querySelector('input').onchange = () => { cur.answers[q.id] = v; mark(); };
          ch.appendChild(l);
        });
        d.appendChild(ch);
      } else if (nBlanks > 1) {
        let vals = []; try { vals = JSON.parse(cur.answers[q.id] || '[]'); } catch (e) { vals = []; }
        const bl = EWQ.blankLinesEl(q.text, vals, (v) => { cur.answers[q.id] = JSON.stringify(v); mark(); }, { idPrefix: 'k' + i, points: q.blankPoints });
        EWQ.setText(text, bl.stem); if (!bl.stem) text.hidden = true;
        d.appendChild(bl.el);
      } else if (q.type === 'FIB') {
        EWQ.setText(text, q.text.replace(/_{3,}/g, '______'));
        const inp = document.createElement('input'); inp.type = 'text'; inp.className = 'blank'; inp.autocomplete = 'off'; inp.spellcheck = false;
        inp.setAttribute('aria-label', 'Answer to number ' + nb.n); inp.value = cur.answers[q.id] || '';
        inp.style.marginTop = '6px';
        inp.oninput = () => { cur.answers[q.id] = inp.value; mark(); };
        d.appendChild(inp);
      } else if (cur.typeEssays) {
        // essays typed too: word for word as on the paper (the teacher compares them with it)
        EWQ.setText(text, q.text);
        const ta = document.createElement('textarea'); ta.className = 'kessay'; ta.rows = 8; ta.spellcheck = false;
        ta.setAttribute('aria-label', 'Your essay for number ' + nb.n); ta.value = cur.answers[q.id] || '';
        ta.placeholder = 'Type your essay exactly as you wrote it on your paper.';
        const wc = document.createElement('div'); wc.className = 'small muted';
        const words = () => { const n = (ta.value.trim().match(/\S+/g) || []).length; wc.textContent = n + ' word' + (n === 1 ? '' : 's') + ' · type it exactly as on your paper: your teacher compares the two'; };
        ta.oninput = () => { cur.answers[q.id] = ta.value; words(); mark(); };
        words();
        d.append(ta, wc);
      } else {
        EWQ.setText(text, q.text);
        const n = document.createElement('p'); n.className = 'small muted'; n.textContent = '✍ Essay: answered on your paper. Nothing to type here.';
        d.appendChild(n);
      }
      box.appendChild(d);
    });
    function mark() {
      let left = 0;
      cur.questions.forEach((q) => { const ok = answered(q); if (!ok) left++; const el = box.querySelector('[data-id="' + q.id + '"]'); if (el) el.classList.toggle('empty', !ok && cur.checked); });
      $('#count').textContent = left ? left + ' not answered yet' : 'All answered';
    }
    mark();
    if (cur.scan) scanWire();
    $('#review').onclick = () => { stopCam(); cur.checked = true; reviewScreen(); };
  }

  // ── 4. Check before sending ──
  function shown(q) {
    const v = cur.answers[q.id];
    if (q.type === 'ESSAY') {
      if (!cur.typeEssays) return '<span class="muted">on the paper</span>';
      const t = String(v || '').trim(), n = (t.match(/\S+/g) || []).length;
      return t ? esc(t.length > 140 ? t.slice(0, 140) + '…' : t) + ' <span class="muted">(' + n + ' word' + (n === 1 ? '' : 's') + ')</span>' : '';
    }
    if (q.type === 'MC') { const i = q.choices.findIndex((c) => c.key === v); return i < 0 ? '' : '<b>' + String.fromCharCode(65 + i) + '</b>'; }
    if (q.type === 'TF') return v ? '<b>' + (v === 'TRUE' ? 'True' : 'False') + '</b>' : '';
    if (q.type === 'FIB' && (q.text.match(/_{3,}/g) || []).length > 1) {
      let a = []; try { a = JSON.parse(v || '[]'); } catch (e) { a = []; }
      const n = (q.text.match(/_{3,}/g) || []).length;
      return Array.from({ length: n }, (_, i) => String.fromCharCode(97 + i) + ') ' + (String(a[i] || '').trim() ? esc(a[i]) : '<span class="none">—</span>')).join('<br>');
    }
    return v && String(v).trim() ? esc(v) : '';
  }
  function reviewScreen() {
    const nbs = numbers();
    const empty = cur.questions.filter((q) => !answered(q)).length;
    screen.innerHTML = `<h1 style="margin-bottom:2px">Check your answers</h1>
      <p class="muted" style="margin-top:0">${esc(cur.name)} · Paper ${esc(cur.code)}. Compare each line with your paper.</p>
      ${leftNote()}
      ${empty ? `<div class="notice warn">${empty} not answered. Go back if you have an answer for ${empty === 1 ? 'it' : 'them'} on your paper.</div>` : ''}
      <table class="review" style="width:100%;border-collapse:collapse"><tbody>
      ${cur.questions.map((q, i) => `<tr><td style="white-space:nowrap">${esc(label(nbs[i]))}</td><td>${shown(q) || '<span class="none">not answered</span>'}${cur.aiIds.has(q.id) ? ' <span class="aitag">from ' + (cur.fillFrom || 'the photo') + '</span>' : ''}</td></tr>`).join('')}
      </tbody></table>
      <div id="kerr" class="notice bad" hidden></div>
      <div class="sticky-bar"><button class="btn big" id="back">← Go back and fix</button>${timerEl()}<button class="btn primary big" id="send">Submit my answers</button></div>`;
    $('#back').onclick = () => answerScreen();
    $('#send').onclick = async () => {
      inDialog = true; const yes = confirm('Submit your answers? You can\'t change them after this.'); inDialog = false;
      if (!yes || !cur || cur.sending) return;
      $('#send').disabled = true; err(''); cur.sending = true;
      try { doneScreen(await api({ action: 'submit', code: cur.code, attemptId: cur.attemptId, again: cur.again || undefined, answers: cur.answers })); }
      catch (x) { err(x.message); $('#send').disabled = false; if (cur) cur.sending = false; }
    };
    tick();
  }

  // ── 5. Received ──
  function doneScreen(r, timeUp) {
    const name = cur.name;
    if (teacher) {
      const g = batch && batch.groups.get(cur.code); if (g) g.keyed = true;
      cur = null;
      screen.innerHTML = `<div class="center"><div class="bigok">✅</div><h1>Saved</h1><p>The answers of <b>${esc(name)}</b> were keyed in. Receipt <b>${esc(r.receipt)}</b>.</p>
        <p><button class="btn primary big" id="next">${batch ? 'Back to the list' : 'Next paper'}</button></p></div>`;
      $('#next').onclick = () => codeScreen();
      return;
    }
    cur = null;
    const res = r.result;
    screen.innerHTML = `<div class="center"><div class="bigok">✅</div><h1>Your answers were received</h1>
      ${timeUp ? '<p class="notice warn">The time for keying in was up, so what you had typed was sent.</p>' : ''}
      <p>${esc(name)}</p>
      <p class="muted" style="margin-bottom:4px">Receipt code (write it on the first page of your paper):</p><div class="receipt">${esc(r.receipt)}</div>
      ${res ? `<p>Score so far: <b>${res.score} / ${res.max}</b>${res.pending ? ' (essays and solutions are still to be graded)' : ''}</p>` : ''}
      <p class="muted">Hand your paper to your teacher.</p>
      ${station ? '<p><button class="btn primary big" id="next">Next student</button></p><p class="small muted">This screen clears itself in 30 seconds.</p>' : '<p><a class="btn big" href="/student">Back to My Exams</a></p>'}</div>`;
    if (station) { $('#next').onclick = () => codeScreen(); resetTimer = setTimeout(() => codeScreen(), 30000); }
  }

  // ── Photos or scans of the paper → answers (AI); the person keying in checks each one ──
  const MAXPX = 2000;
  const canvasJpeg = (c) => c.toDataURL('image/jpeg', 0.85);
  /** Every page of the chosen files (photos, or PDF scans) as JPEG data URLs, at most 2000 px on the long side. */
  async function filesToPages(files, onProgress) {
    const out = [];
    for (const f of files) {
      if (f.type === 'application/pdf' || /\.pdf$/i.test(f.name)) {
        const pdfjs = await import('/vendor/pdfjs/pdf.min.mjs');
        pdfjs.GlobalWorkerOptions.workerSrc = '/vendor/pdfjs/pdf.worker.min.mjs';
        const doc = await pdfjs.getDocument({ data: new Uint8Array(await f.arrayBuffer()), wasmUrl: '/vendor/pdfjs/wasm/' }).promise;
        for (let i = 1; i <= doc.numPages; i++) {
          onProgress && onProgress(f.name + ', page ' + i + ' of ' + doc.numPages);
          const page = await doc.getPage(i), v1 = page.getViewport({ scale: 1 });
          const vp = page.getViewport({ scale: Math.min(4, MAXPX / Math.max(v1.width, v1.height)) });
          const c = document.createElement('canvas'); c.width = Math.round(vp.width); c.height = Math.round(vp.height);
          const ctx = c.getContext('2d'); ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height);
          await page.render({ canvasContext: ctx, canvas: c, viewport: vp }).promise;
          out.push({ url: canvasJpeg(c), label: f.name + ' p. ' + i });
        }
        continue;
      }
      onProgress && onProgress(f.name);
      let bmp;
      try { bmp = await createImageBitmap(f, { imageOrientation: 'from-image' }); } catch (e) { throw new Error('"' + f.name + '" could not be opened. Use JPG, PNG or PDF files.'); }
      const k = Math.min(1, MAXPX / Math.max(bmp.width, bmp.height));
      const c = document.createElement('canvas'); c.width = Math.round(bmp.width * k); c.height = Math.round(bmp.height * k);
      c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
      out.push({ url: canvasJpeg(c), label: f.name });
    }
    return out;
  }
  function scanHtml() {
    const n = cur.pages.length;
    return `<div class="scanbox" id="scanbox"><b>📷 ${teacher ? 'Scans of this paper' : 'Scan your paper'}</b> <span class="small muted">${teacher ? '' : 'Take a clear photo of each page (flat, good light, the whole page). '}The answers are filled in for you; then check each one against the paper.</span>
      <div class="row" style="display:flex;gap:8px;flex-wrap:wrap;margin-top:8px"><button type="button" class="btn" id="scanCam">Use the camera</button>
        <label class="btn" style="cursor:pointer">Choose photos or PDF<input type="file" id="scanFiles" accept="image/*,application/pdf" multiple hidden></label></div>
      <div id="camBox" hidden style="margin-top:8px"><video id="scanVideo" playsinline muted autoplay style="width:100%;max-width:520px;background:#000;border-radius:8px;display:block"></video>
        <div style="display:flex;gap:8px;margin-top:6px"><button type="button" class="btn primary" id="snapPage">Take photo of this page</button><button type="button" class="btn" id="camOff">Close the camera</button></div></div>
      <div class="thumbs">${cur.pages.map((pg, i) => `<span class="thumb"><img src="${pg.url}" alt="Page ${i + 1}"><button type="button" class="btn small" data-rmpage="${i}" title="Remove this photo">✕</button></span>`).join('')}</div>
      ${n ? `<button type="button" class="btn primary" id="scanRead">Read the answers from ${n} page${n === 1 ? '' : 's'}</button>` : ''}
      <div id="scanMsg" class="small" style="margin-top:6px">${cur.scanNote || ''}</div></div>`;
  }
  const redrawScan = () => { const b = $('#scanbox'); if (!b) return; const live = !!stream; b.outerHTML = scanHtml(); scanWire(); if (live) startScanCam(); };
  async function startScanCam() {
    $('#camBox').hidden = false;
    try {
      if (!stream) stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment', width: { ideal: 1920 }, height: { ideal: 1080 } }, audio: false });
      $('#scanVideo').srcObject = stream;
    } catch (e) { $('#camBox').hidden = true; $('#scanMsg').textContent = 'The camera could not be opened (' + (e.name || e.message) + '). Use "Choose photos or PDF" instead.'; }
  }
  function scanWire() {
    $('#scanCam').onclick = startScanCam;
    $('#camOff').onclick = () => { stopCam(); $('#camBox').hidden = true; };
    $('#snapPage').onclick = () => {
      const v = $('#scanVideo'); if (!v.videoWidth) return;
      const k = Math.min(1, MAXPX / Math.max(v.videoWidth, v.videoHeight));
      const c = document.createElement('canvas'); c.width = Math.round(v.videoWidth * k); c.height = Math.round(v.videoHeight * k);
      c.getContext('2d').drawImage(v, 0, 0, c.width, c.height);
      cur.pages.push({ url: canvasJpeg(c), label: 'Camera' }); redrawScan();
    };
    $('#scanFiles').onchange = async (e) => {
      const files = [...e.target.files]; if (!files.length) return;
      try { cur.pages.push(...await filesToPages(files, (t) => { $('#scanMsg').textContent = 'Opening ' + t + '…'; })); cur.scanNote = ''; }
      catch (x) { cur.scanNote = '<span style="color:var(--bad,#c0392b)">' + esc(x.message) + '</span>'; }
      redrawScan();
    };
    document.querySelectorAll('[data-rmpage]').forEach((b) => { b.onclick = () => { cur.pages.splice(+b.dataset.rmpage, 1); redrawScan(); }; });
    if ($('#scanRead')) $('#scanRead').onclick = readPages;
  }
  async function readPages() {
    const btn = $('#scanRead'); if (btn) btn.disabled = true;
    const msg = $('#scanMsg'); if (msg) msg.textContent = 'Reading ' + cur.pages.length + ' page' + (cur.pages.length === 1 ? '' : 's') + '… (up to a minute)';
    try {
      const code = cur.code;
      const r = await withWaits(() => api({ action: 'read', code: cur.code, attemptId: cur.attemptId, again: cur.again || undefined, images: cur.pages.map((p) => p.url) }),
        (t) => { const m = $('#scanMsg'); if (m && cur && cur.code === code) m.textContent = t; });
      if (!cur || cur.code !== code) return;
      Object.assign(cur.answers, r.answers);
      Object.keys(r.answers).forEach((id) => cur.aiIds.add(id)); cur.fillFrom = 'the photo';
      cur.scanNote = '<span class="aitag">Done</span> ' + r.read + ' of ' + r.total + ' answers were read from the photos and filled in below (marked "check it"). <b>Compare each one with the paper</b> and fix any mistake; type the ones left empty.';
      stopCam(); answerScreen();
    } catch (x) {
      if (!cur) return;
      cur.scanNote = '<span style="color:var(--bad,#c0392b)">' + esc(x.message) + '</span>'; redrawScan();
    }
  }

  // ── The teacher's stack of scans: each page is matched to its paper by the code printed on it ──
  function batchHtml() {
    const up = `<div class="scanbox">${hello.scan ? `<b>Upload photos or scans of the answered papers</b> <span class="small muted">(JPG, PNG or PDF; many files and many papers at once, in any order).
        Each page is matched to its student by the paper code on it. Then open each paper: its answers are filled in from the pages, you check them and save.</span>
      <div style="margin-top:8px"><label class="btn primary" style="cursor:pointer">Choose files<input type="file" id="batchFiles" accept="image/*,application/pdf" multiple hidden></label></div>`
      : '<b>Reading papers from photos is not set up on this site yet.</b> <span class="small muted">The site needs a Gemini key on the server (GEMINI_API_KEY). You can still key in papers from a CSV or by typing their code below.</span>'}
      <div style="margin-top:12px;padding-top:10px;border-top:1px solid var(--line,#d8dee6)"><b>Or type the answers in a spreadsheet (CSV)</b> <span class="small muted">One row per paper, one column per number as printed on the papers.
        Multiple choice: the letter on that student's paper; true/false: T or F; a blank: the answer; several blanks in one number: separated by ; (e.g. 4 A ; 20 ; 0.5). Leave empty what was not answered.</span>
        <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:8px"><a class="btn" href="/api/teacher/exams/${encodeURIComponent(examParam)}/papers/answers.csv">⬇ Download the CSV template</a>
        <label class="btn primary" style="cursor:pointer">Upload the filled-in CSV<input type="file" id="csvFile" accept=".csv,text/csv" hidden></label></div></div>
      <div id="batchMsg" class="small" style="margin-top:6px">${batch && batch.msg ? batch.msg : ''}</div></div>`;
    if (!batch || (!batch.groups.size && !batch.unknown.length)) return up;
    const rows = [...batch.groups.values()].sort((a, b) => String(a.name).localeCompare(String(b.name))).map((g) => `<tr><td><b>${esc(g.name)}</b></td><td class="mono">${esc(g.code)}</td><td>${g.pages.length}${g.row ? ' <span class="aitag">CSV</span>' : ''}</td>
      <td>${g.keyed ? `<span class="aitag" style="background:#e3f4e8;color:#1e7a3c">keyed in ✓</span> <button type="button" class="btn small" data-bagain="${esc(g.code)}" title="Replace the keyed-in answers (the score is recalculated)">Key in again</button>` : `<button type="button" class="btn primary small" data-bopen="${esc(g.code)}">Key in</button>`}</td></tr>`).join('');
    const unk = batch.unknown.map((u, i) => `<div class="thumb wide"><img src="${u.url}" alt="Page without a readable code"><div class="small">${esc(u.label)}${u.seen ? '<br>Code read: ' + esc(u.seen) : ''}${u.notRead ? '<br><i>not read yet</i>' : ''}</div>
      <input type="text" data-ucode="${i}" placeholder="Code" maxlength="12" style="width:110px"> <button type="button" class="btn small" data-uadd="${i}">Add to this paper</button></div>`).join('');
    return up + `<table class="review" style="width:100%;border-collapse:collapse;margin-top:12px"><thead><tr><th style="text-align:left">Student</th><th style="text-align:left">Code</th><th style="text-align:left">Pages</th><th></th></tr></thead><tbody>${rows}</tbody></table>
      ${unk ? `<h3 style="margin:16px 0 6px;font-size:16px">Pages whose code could not be read (${batch.unknown.length})</h3><p class="small muted" style="margin-top:0">Type the code printed on the page to add it to that paper.
        ${batch.unknown.some((u) => u.notRead) ? ` <button type="button" class="btn small primary" id="retryPages">Try them again (${batch.unknown.filter((u) => u.notRead).length} not read yet)</button>` : ''}</p><div class="thumbs">${unk}</div>` : ''}`;
  }
  /** Finds the paper of each page (the code printed on it) and adds it to the list; waits out Google's per-minute limit. */
  async function sortPages(pages) {
    const msg = (t) => { batch.msg = t; const m = $('#batchMsg'); if (m) m.innerHTML = t; };
    const before = batch.groups.size;
    for (let i = 0; i < pages.length; i++) {
      msg('Finding the paper code on page ' + (i + 1) + ' of ' + pages.length + '…');
      try {
        const r = await withWaits(() => api({ action: 'findcode', image: pages[i].url }), (t) => msg('Page ' + (i + 1) + ' of ' + pages.length + ': ' + esc(t)));
        if (r.found) {
          const g = batch.groups.get(r.code) || { code: r.code, name: r.name, keyed: r.keyed, pages: [] };
          g.pages.push(pages[i]); batch.groups.set(r.code, g);
        } else batch.unknown.push(Object.assign(pages[i], { seen: r.code || '' }));
      } catch (x) {
        pages.slice(i).forEach((pg) => { pg.notRead = true; batch.unknown.push(pg); });
        batch.msg = '<span style="color:var(--bad,#c0392b)">' + esc(x.message) + '</span><br>The ' + (pages.length - i) + ' page' + (pages.length - i === 1 ? '' : 's') + ' not read yet are listed below: press <b>Try them again</b> later, or type their codes.';
        codeScreen(); return;
      }
    }
    const added = batch.groups.size - before;
    batch.msg = pages.length + ' page' + (pages.length === 1 ? '' : 's') + ' sorted' + (added ? ' (' + added + ' new paper' + (added === 1 ? '' : 's') + ')' : '') + '. ' + batch.groups.size + ' paper' + (batch.groups.size === 1 ? '' : 's') + ' in the list. You can upload more files at any time.';
    codeScreen();
  }
  /** Runs a reader call; when Google's per-minute limit is reached, waits a minute and tries again (up to 5 times). */
  async function withWaits(fn, show) {
    for (let tries = 0; ; tries++) {
      try { return await fn(); } catch (x) {
        if (x.code !== 'READ_LIMIT' || tries >= 5) throw x;
        for (let s = 60; s > 0; s--) { show('Google\'s free limit per minute was reached; continuing by itself in ' + s + ' s…'); await new Promise((r) => setTimeout(r, 1000)); }
      }
    }
  }
  function batchWire() {
    const f = $('#batchFiles');
    if (f) f.onchange = async (e) => {
      const files = [...e.target.files]; if (!files.length) return;
      batch = batch || { groups: new Map(), unknown: [], msg: '' };
      const msg = (t) => { batch.msg = t; const m = $('#batchMsg'); if (m) m.innerHTML = t; };
      let pages;
      try { pages = await filesToPages(files, (t) => msg('Opening ' + esc(t) + '…')); } catch (x) { msg('<span style="color:var(--bad,#c0392b)">' + esc(x.message) + '</span>'); return; }
      await sortPages(pages);
    };
    const again = $('#retryPages');
    if (again) again.onclick = () => { const left = batch.unknown.filter((u) => u.notRead); batch.unknown = batch.unknown.filter((u) => !u.notRead); left.forEach((u) => { delete u.notRead; }); sortPages(left); };
    const cf = $('#csvFile');
    if (cf) cf.onchange = async (e) => {
      const file = e.target.files[0]; if (!file) return;
      batch = batch || { groups: new Map(), unknown: [], msg: '' };
      const msg = (t) => { batch.msg = t; const m = $('#batchMsg'); if (m) m.innerHTML = t; };
      const rows = parseCsv((await file.text()).replace(/^\uFEFF/, ''));
      const head = (rows.shift() || []).map((h) => String(h).trim());
      const ci = head.findIndex((h) => /code/i.test(h));
      if (ci < 0) { msg('<span style="color:var(--bad,#c0392b)">The CSV needs a "Paper code" column. Download the template to see the format.</span>'); return; }
      let added = 0; const bad = [];
      for (const r of rows) {
        if (!r.some((c) => String(c).trim())) continue;
        const raw = String(r[ci] || '').trim(); if (!raw) continue;
        const row = {}; head.forEach((h, k) => { if (k !== ci && !/^name$/i.test(h) && h) row[h] = r[k] === undefined ? '' : r[k]; });
        msg('Checking paper ' + esc(raw) + '…');
        try {
          const lk = await api({ action: 'lookup', code: raw });
          const g = batch.groups.get(lk.code) || { code: lk.code, name: lk.name, keyed: !!lk.done, pages: [] };
          g.row = row; batch.groups.set(lk.code, g); added++;
        } catch (x) { bad.push(raw + ': ' + x.message); }
      }
      batch.msg = added + ' paper' + (added === 1 ? '' : 's') + ' loaded from the CSV. Open each one to check its answers and save.' + (bad.length ? '<br><span style="color:var(--bad,#c0392b)">Not loaded: ' + bad.map(esc).join('<br>') + '</span>' : '');
      codeScreen();
    };
    document.querySelectorAll('[data-bopen]').forEach((b) => { b.onclick = async () => {
      b.disabled = true;
      try { const r = await api({ action: 'lookup', code: b.dataset.bopen }); if (r.done) { batch.groups.get(b.dataset.bopen).keyed = true; codeScreen(); return; } await confirmScreen(r); }
      catch (x) { b.disabled = false; alert(x.message); }
    }; });
    document.querySelectorAll('[data-bagain]').forEach((b) => { b.onclick = async () => {
      if (!confirm('Key in this paper again? The new answers replace the ones saved before, and the score is recalculated. Essays you already graded keep their points.')) return;
      b.disabled = true;
      try { const r = await api({ action: 'lookup', code: b.dataset.bagain }); await confirmScreen(Object.assign(r, { again: true })); }
      catch (x) { b.disabled = false; alert(x.message); }
    }; });
    document.querySelectorAll('[data-uadd]').forEach((b) => { b.onclick = async () => {
      const i = +b.dataset.uadd, raw = document.querySelector('[data-ucode="' + i + '"]').value;
      try {
        const r = await api({ action: 'lookup', code: raw });
        const g = batch.groups.get(r.code) || { code: r.code, name: r.name, keyed: !!r.done, pages: [] };
        g.pages.push(batch.unknown[i]); batch.groups.set(r.code, g); batch.unknown.splice(i, 1); codeScreen();
      } catch (x) { alert(x.message); }
    }; });
  }

  /** A CSV file's rows (quoted fields, commas and line breaks inside quotes). */
  function parseCsv(text) {
    const rows = []; let row = [], f = '', q = false;
    const sep = (text.split('\n')[0].split(';').length > text.split('\n')[0].split(',').length) ? ';' : ',';
    for (let i = 0; i < text.length; i++) {
      const c = text[i];
      if (q) { if (c === '"') { if (text[i + 1] === '"') { f += '"'; i++; } else q = false; } else f += c; }
      else if (c === '"') q = true;
      else if (c === sep) { row.push(f); f = ''; }
      else if (c === '\n' || c === '\r') { if (c === '\r' && text[i + 1] === '\n') i++; row.push(f); rows.push(row); row = []; f = ''; }
      else f += c;
    }
    if (f || row.length) { row.push(f); rows.push(row); }
    return rows;
  }

  // ── Key-in time limit: a countdown; at zero, what was typed is sent by itself ──
  const timerEl = () => (cur && cur.deadlineMs ? '<span class="ktime" id="ktime" style="font-weight:700;font-variant-numeric:tabular-nums"></span>' : '');
  function tick() {
    const el = $('#ktime');
    if (!cur || !cur.deadlineMs || !cur.attemptId) return;
    const left = Math.max(0, cur.deadlineMs - Date.now());
    if (el) {
      const s = Math.ceil(left / 1000);
      el.textContent = '⏱ ' + Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0') + ' left';
      el.style.color = s <= 60 ? 'var(--bad, #c0392b)' : '';
    }
    if (left <= 0 && !cur.sending) timeUp();
  }
  async function timeUp() {
    cur.sending = true;
    try { doneScreen(await api({ action: 'submit', code: cur.code, attemptId: cur.attemptId, answers: cur.answers, timeUp: true }), true); }
    catch (x) {
      // not sent (no internet?): keep the answers on screen and let them try again
      screen.insertAdjacentHTML('afterbegin', '<div class="notice bad" id="tuErr">Time is up, but your answers could not be sent: ' + esc(x.message) + ' <button class="btn small" id="tuRetry">Try again</button></div>');
      $('#tuRetry').onclick = () => { $('#tuErr').remove(); timeUp(); };
    }
  }
  setInterval(tick, 500);

  // ── Leaving the key-in page (another tab or app): noted for the teacher, if the exam asks for it ──
  let awayAt = 0, inDialog = false;
  const leftNote = () => (cur && cur.leftN ? `<div class="notice warn" id="kleft">You left this page ${cur.leftN} time${cur.leftN === 1 ? '' : 's'}. Your teacher can see this.</div>` : '<div id="kleft" hidden></div>');
  function away() { if (cur && cur.attemptId && cur.flagLeave && !cur.sending && !inDialog && !awayAt) awayAt = Date.now(); }
  function back() {
    if (!awayAt) return;
    const secs = (Date.now() - awayAt) / 1000; awayAt = 0;
    if (!cur || !cur.attemptId || cur.sending || secs < 1) return;
    cur.leftN++;
    const el = $('#kleft'); if (el) el.outerHTML = leftNote();
    api({ action: 'left', code: cur.code, attemptId: cur.attemptId, seconds: secs }).catch(() => {});
  }
  document.addEventListener('visibilitychange', () => (document.visibilityState === 'hidden' ? away() : back()));
  window.addEventListener('blur', away);
  window.addEventListener('focus', back);

  // a station left on someone's answers for 20 minutes goes back to the start (nothing is sent)
  let idle = Date.now();
  ['keydown', 'pointerdown', 'input'].forEach((t) => document.addEventListener(t, () => { idle = Date.now(); }, true));
  setInterval(() => { if (station && cur && Date.now() - idle > 20 * 60000) codeScreen('The screen was left open for 20 minutes, so it was cleared. Start again with your code.'); }, 30000);

  (async function start() {
    try {
      hello = await api({ action: 'hello' });
      station = hello.station; teacher = !!hello.teacher;
      codeScreen();
    } catch (x) {
      if (x.code === 'SIGNED_OUT') { location.href = '/?next=' + encodeURIComponent('/keyin' + location.search); return; }
      screen.innerHTML = `<h1>Key in your answers</h1><div class="notice bad">${esc(x.message)}</div>`;
    }
  })();
}());
