/* Exam Wizard: the grade sheet (class record) of one class, for teachers. Opened from Classes → Grades (#grades/<classId>).
 * Laid out like the teacher's Excel class record: categories with weights, items with CO / ILO codes and a number of
 * items, typed scores (saved as you type) and scores from linked Exam Wizard exams, weighted points, total, equivalent
 * grade, promotion, and the CQI block. The calculations are done on the server (src/grades.js).
 */
window.GradeSheet = (function () {
  'use strict';
  const { $, $$, esc, api, toast, dialog } = App;
  const fmt = (x) => (x === null || x === undefined || x === '' ? '' : (Math.round(Number(x) * 100) / 100).toString());

  async function show(view, classId) {
    const d = await api('/teacher/classes/' + classId + '/grades');
    draw(view, d);
  }

  function draw(view, d) {
    const cfg = d.config, cats = cfg.categories, items = cats.flatMap((c) => c.items.map((it) => Object.assign({ cat: c }, it)));
    const title = d.class.name + (d.class.section ? ' — ' + d.class.section : '');
    const wsum = cats.reduce((a, c) => a + c.weight, 0);
    const examTitle = (id) => (d.exams.find((x) => x.id === id) || {}).title || 'exam';
    const head1 = cats.map((c) => `<th colspan="${c.items.length + 2}" class="gs-cat">${esc(c.name)} <span class="muted">(${fmt(c.weight)}%)</span></th>`).join('');
    const rowOf = (label, fn, sumTotal, sumWeighted) => `<tr><th colspan="3" class="gs-left gs-lab">${label}</th>${cats.map((c) =>
      c.items.map((it) => '<th>' + fn(it) + '</th>').join('') + '<th class="gs-sum">' + (sumTotal ? sumTotal(c) : '') + '</th><th class="gs-sum">' + (sumWeighted ? sumWeighted(c) : '') + '</th>').join('')}</tr>`;
    const students = d.students;
    const body = students.map((s, i) => {
      const r = d.result.rows[s.id] || { cats: {} };
      return `<tr data-sid="${s.id}"><td class="gs-left gs-no">${i + 1}</td><td class="gs-left gs-id">${esc(s.student_no || '')}</td><td class="gs-left gs-name">${esc(s.name)}</td>${cats.map((c) =>
        c.items.map((it) => {
          const v = (d.scores[s.id] || {})[it.id], src = (d.fromExam[s.id] || {})[it.id];
          if (it.examId) {
            // a linked column: the exam's score, or a score typed here (e.g. a special exam), which wins; clearing it brings the exam's back
            const ex = ((d.examScores || {})[s.id] || {})[it.id], t = '“' + examTitle(it.examId) + '”';
            const tip = src === 'typed' ? 'Typed by you' + (typeof ex === 'number' ? ' (the exam ' + t + ' gave ' + fmt(ex) + ')' : '') + '. Clear the box to use the exam score again.'
              : src === 'voided' ? 'From the exam ' + t + ': voided, counts 0. Type a score to replace it (e.g. a retake on paper).'
                : src ? 'From the exam ' + t + '. Type a score to replace it.' : 'No attempt in the exam ' + t + '. Type a score (e.g. a special exam).';
            return `<td class="gs-exam${src === 'typed' ? ' gs-typed' : src === 'voided' ? ' gs-void' : ''}" title="${esc(tip)}"><input class="gs-in" type="number" inputmode="decimal" min="0" max="${it.max}" step="any" data-item="${it.id}" data-linked="1" value="${typeof v === 'number' ? v : ''}" aria-label="${esc(s.name)}: ${esc(it.code)} (${esc(tip)})"></td>`;
          }
          return `<td><input class="gs-in" type="number" inputmode="decimal" min="0" max="${it.max}" step="any" data-item="${it.id}" value="${typeof v === 'number' ? v : ''}" aria-label="${esc(s.name)}: ${esc(it.code)}"></td>`;
        }).join('') + `<td class="gs-sum" data-ct="${c.id}">${fmt(r.cats[c.id] && r.cats[c.id].has ? r.cats[c.id].total : '')}</td><td class="gs-sum gs-w" data-cw="${c.id}">${fmt(r.cats[c.id] && r.cats[c.id].has ? r.cats[c.id].weighted : '')}</td>`).join('')}
        <td class="gs-fin gs-total">${fmt(r.total)}</td><td class="gs-fin gs-grade">${esc(r.grade || '')}</td><td class="gs-fin gs-prom ${r.promotion === 'FAILED' ? 'bad-text' : r.promotion === 'INC' ? 'warn-text' : ''}">${esc(r.promotion || '')}</td></tr>`;
    }).join('');
    const q = d.result.cqi;
    const foot = items.length && students.length ? [['Passing score (' + fmt(cfg.passingPct) + '%):', (it) => fmt(q.items[it.id].passingScore)], ['No. of students passed:', (it) => q.items[it.id].passed], ['% of students passed:', (it) => fmt(q.items[it.id].pctPassed)]]
      .map(([lab, fn]) => `<tr><th colspan="3" class="gs-left gs-lab">${lab}</th>${cats.map((c) => c.items.map((it) => '<td>' + fn(it) + '</td>').join('') + '<td class="gs-sum"></td><td class="gs-sum"></td>').join('')}<td class="gs-fin" colspan="3"></td></tr>`).join('') : '';

    view.innerHTML = `<div class="stack">
      <div class="panel"><div class="hd"><h2>Grade sheet — ${esc(title)}</h2>
        <div class="row"><a class="btn small" href="#classes">← Classes</a><button type="button" class="btn small" id="gsSetup">⚙ Set up columns</button>
          <a class="btn small" href="/api/teacher/classes/${d.class.id}/grades.xlsx" id="gsXlsx">⬇ Download Excel</a></div></div>
        <div class="bd">
          ${!items.length ? `<div class="note info">Start with <b>Set up columns</b>: the categories and their weights (e.g. Quizzes 5%, Problem Sets 5%, Case Study 10%, Major Exams 80%), then each quiz, problem set or exam with its CO and ILO codes and number of items. Link a column to an Exam Wizard exam to fill it in automatically; type the others here.</div>` : ''}
          ${wsum !== 100 && items.length ? `<div class="note warn small">The category weights add up to ${fmt(wsum)}%, not 100%.</div>` : ''}
          ${!students.length ? '<div class="note info small">No students in this class yet.</div>' : ''}
          <div class="row small muted" style="justify-content:space-between;margin-bottom:6px"><span>Type scores in the white boxes; they are saved as you go. <span class="gs-exam-key">Shaded</span> columns come from Exam Wizard exams (best submitted attempt); you can type over a score there (e.g. a special exam): it turns <span class="gs-typed-key">yellow</span>, and clearing the box brings the exam score back.</span><span id="gsSave"></span></div>
          ${items.length ? `<div class="gs-wrap"><table class="gs">
            <thead>
              <tr><th colspan="3" class="gs-left gs-lab">ASSESSMENT STRATEGIES/TOOLS:</th>${head1}<th class="gs-fin" rowspan="5">TOTAL WEIGHTED POINTS (100%)</th><th class="gs-fin" rowspan="5">EQUIVALENT GRADE</th><th class="gs-fin" rowspan="5">PROMOTION</th></tr>
              ${rowOf('COURSE OUTCOMES CODE:', (it) => esc(it.co), () => 'TOTAL', () => 'WEIGHTED')}
              ${rowOf('INTENDED LEARNING OUTCOMES CODE:', (it) => esc(it.ilo))}
              ${rowOf('ASSESSMENT CODE:', (it) => esc(it.code) + (it.examId ? ' <span title="Linked to an Exam Wizard exam">🔗</span>' : ''))}
              ${rowOf('Number of items:', (it) => fmt(it.max), (c) => fmt(c.items.reduce((a, it) => a + it.max, 0)), (c) => fmt(c.weight) + '%')}
            </thead>
            <tbody>${body}</tbody>
            <tfoot>${foot}</tfoot>
          </table></div>` : ''}
        </div></div>
      ${items.length && students.length ? `<div class="grid2">
        <div class="panel"><div class="hd"><h3>Course outcomes attainment</h3></div><div class="bd">
          ${q.coAttainment.length ? `<table class="list"><thead><tr><th>CO</th>${cats.map((c) => '<th>' + esc(c.name) + '</th>').join('')}<th>Over-all</th></tr></thead><tbody>${q.coAttainment.map((co) => `<tr><td><b>${esc(co.co)}</b></td>${cats.map((c) => { const b = co.byCategory.find((x) => x.catId === c.id); return '<td>' + (b ? fmt(b.avg) + '%' : '<span class="muted">—</span>') + '</td>'; }).join('')}<td><b>${fmt(co.attainment)}%</b></td></tr>`).join('')}</tbody></table>
            <div class="hint">Average % of students who passed the items of each CO, then weighted by the category weights.</div>` : '<div class="muted small">Add CO codes to the items to see this.</div>'}</div></div>
        <div class="panel"><div class="hd"><h3>Grade distribution</h3></div><div class="bd"><table class="list"><thead><tr><th>Grade</th><th>Students</th><th>%</th></tr></thead><tbody>
          ${q.distribution.map((g) => `<tr><td><b>${esc(g.grade)}</b></td><td>${g.count}</td><td>${fmt(g.pct)}</td></tr>`).join('')}</tbody></table>
          <div class="small" style="margin-top:6px">Students with INC: <b>${q.inc}</b></div></div></div></div>` : ''}
    </div>`;

    $('#gsSetup').onclick = () => setupDialog(view, d);
    // typing: saved shortly after a change; Enter moves down the column
    const pending = new Map();
    let timer = null;
    const saveState = (t, bad) => { const el = $('#gsSave'); if (el) { el.textContent = t; el.className = bad ? 'bad-text' : ''; } };
    async function flush() {
      timer = null;
      if (!pending.size) return;
      const changes = [...pending.values()]; pending.clear();
      saveState('Saving…');
      try {
        const r = await api('/teacher/classes/' + d.class.id + '/grades/scores', { changes });
        d.result = r.result; d.scores = r.scores; d.fromExam = r.fromExam; d.examScores = r.examScores;
        refreshComputed(view, d);
        saveState('✓ Saved');
      } catch (e) { changes.forEach((c) => pending.set(c.studentId + '|' + c.itemId, c)); saveState('Not saved: ' + e.message, true); }
    }
    $$('.gs-in', view).forEach((inp) => {
      inp.addEventListener('input', () => {
        const max = Number(inp.max), v = inp.value.trim();
        const bad = v !== '' && (!Number.isFinite(Number(v)) || Number(v) < 0 || Number(v) > max);
        inp.classList.toggle('bad', bad);
        if (bad) { saveState('A score must be from 0 to ' + max + '.', true); return; }
        const sid = inp.closest('tr').dataset.sid;
        pending.set(sid + '|' + inp.dataset.item, { studentId: sid, itemId: inp.dataset.item, score: v === '' ? null : Number(v) });
        saveState('…'); clearTimeout(timer); timer = setTimeout(flush, 700);
      });
      inp.addEventListener('keydown', (e) => {
        if (e.key !== 'Enter') return;
        e.preventDefault();
        const tr = inp.closest('tr'), next = e.shiftKey ? tr.previousElementSibling : tr.nextElementSibling;
        const nx = next && next.querySelector('.gs-in[data-item="' + inp.dataset.item + '"]');
        if (nx) { nx.focus(); nx.select(); }
      });
    });
    $('#gsXlsx').addEventListener('click', () => { if (pending.size) flush(); });
  }

  /** After a save: update the computed cells without redrawing the inputs (so typing isn't interrupted). */
  function refreshComputed(view, d) {
    $$('tbody tr[data-sid]', view).forEach((tr) => {
      const r = d.result.rows[tr.dataset.sid]; if (!r) return;
      $$('[data-ct]', tr).forEach((td) => { const c = r.cats[td.dataset.ct]; td.textContent = c && c.has ? fmt(c.total) : ''; });
      $$('[data-cw]', tr).forEach((td) => { const c = r.cats[td.dataset.cw]; td.textContent = c && c.has ? fmt(c.weighted) : ''; });
      tr.querySelector('.gs-total').textContent = fmt(r.total);
      tr.querySelector('.gs-grade').textContent = r.grade || '';
      const p = tr.querySelector('.gs-prom'); p.textContent = r.promotion || ''; p.className = 'gs-fin gs-prom ' + (r.promotion === 'FAILED' ? 'bad-text' : r.promotion === 'INC' ? 'warn-text' : '');
    });
    clearTimeout(refreshComputed.t);
    refreshComputed.t = setTimeout(() => { if (!view.querySelector('.gs-in:focus')) draw(view, d); }, 1500); // the CQI block catches up when typing pauses (not while a box is in use)
  }

  /** Categories, items (code, CO, ILO, number of items, linked exam), grade table; optionally copied to other sections. */
  function setupDialog(view, d) {
    const st = JSON.parse(JSON.stringify(d.config));
    let n = 0; const tmpId = () => 'n' + Date.now().toString(36) + (n++);
    const dlg = dialog('Set up the grade sheet', '<div id="gsCfg"></div>', {
      wide: true,
      buttons: [{ label: 'Cancel' }, { label: 'Save', primary: true, onClick: async (ov) => {
        readAll(ov);
        const copyTo = $$('[data-copyto]:checked', ov).map((c) => c.value);
        const copyWhat = ($('input[name=gsCopyWhat]:checked', ov) || {}).value || 'table';
        const r = await api('/teacher/classes/' + d.class.id + '/grades/config', { config: st, copyTo, copyWhat });
        Object.assign(d, r); d.class.configured = true;
        toast('Grade sheet saved' + (r.copied ? '; ' + (copyWhat === 'all' ? 'the whole setup' : 'the grade table') + ' copied to ' + r.copied + ' other class' + (r.copied === 1 ? '' : 'es') : ''));
        draw(view, d);
      } }],
    });
    const ov = dlg.el;
    const examOpts = (sel) => '<option value="">Typed in</option>' + d.exams.map((x) => `<option value="${x.id}"${x.id === sel ? ' selected' : ''}>Exam: ${esc(x.title)}</option>`).join('');
    function readAll(o) {
      st.categories.forEach((c) => {
        const box = $('[data-cat="' + c.id + '"]', o); if (!box) return;
        c.name = $('[data-f="name"]', box).value; c.weight = Number($('[data-f="weight"]', box).value) || 0;
        c.items.forEach((it) => {
          const row = $('[data-it="' + it.id + '"]', box); if (!row) return;
          it.code = $('[data-f="code"]', row).value; it.co = $('[data-f="co"]', row).value; it.ilo = $('[data-f="ilo"]', row).value;
          it.max = Number($('[data-f="max"]', row).value) || 0; it.examId = $('[data-f="exam"]', row).value || null;
        });
      });
      st.scale = $$('[data-sc]', o).map((row) => ({ min: Number($('[data-f="min"]', row).value), grade: $('[data-f="grade"]', row).value.trim() })).filter((s) => s.grade && Number.isFinite(s.min));
      st.incMin = Number($('#gsInc', o).value) || 0; st.failGrade = $('#gsFail', o).value.trim() || '5.0'; st.passingPct = Number($('#gsPass', o).value) || 70;
    }
    function render() {
      const sum = st.categories.reduce((a, c) => a + (Number(c.weight) || 0), 0);
      $('#gsCfg', ov).innerHTML = `
        <p class="hint" style="margin-top:0">Like your Excel class record: each <b>category</b> has a weight (they should add up to 100%), and each <b>item</b> has its code, CO and ILO, and number of items. Choose an exam for an item to take its scores from Exam Wizard (scaled to the number of items); leave "Typed in" to type scores yourself.</p>
        ${st.categories.map((c, ci) => `<fieldset class="gs-catbox" data-cat="${c.id}"><legend>Category ${ci + 1}</legend>
          <div class="row" style="gap:8px"><input type="text" data-f="name" value="${esc(c.name)}" aria-label="Category name" style="flex:1;min-width:140px">
            <label class="row small" style="gap:4px;margin:0">Weight <input type="number" data-f="weight" value="${c.weight}" min="0" max="100" step="any" style="width:70px"> %</label>
            <button type="button" class="btn small danger" data-delcat="${c.id}">Remove category</button></div>
          <div class="fit-table"><table class="list gs-items"><thead><tr><th>Code</th><th>CO</th><th>ILO</th><th>No. of items</th><th>Scores</th><th></th></tr></thead><tbody>
            ${c.items.map((it) => `<tr data-it="${it.id}"><td><input type="text" data-f="code" value="${esc(it.code)}" style="width:80px" aria-label="Code"></td><td><input type="text" data-f="co" value="${esc(it.co)}" style="width:62px" aria-label="CO"></td>
              <td><input type="text" data-f="ilo" value="${esc(it.ilo)}" style="width:80px" aria-label="ILO"></td><td><input type="number" data-f="max" value="${it.max}" min="0" step="any" style="width:70px" aria-label="Number of items"></td>
              <td><select data-f="exam" aria-label="Where the scores come from">${examOpts(it.examId)}</select></td><td><button type="button" class="btn small" data-delit="${it.id}" aria-label="Remove item">✕</button></td></tr>`).join('') || '<tr><td colspan="6" class="muted small">No items yet.</td></tr>'}
          </tbody></table></div>
          <button type="button" class="btn small" data-addit="${c.id}">+ Add item</button></fieldset>`).join('')}
        <div class="row" style="justify-content:space-between;margin:8px 0 14px"><button type="button" class="btn small" id="gsAddCat">+ Add category</button>
          <span class="${sum === 100 ? 'small muted' : 'small bad-text'}">Weights add up to ${fmt(sum)}%</span></div>
        <fieldset><legend>Equivalent grade</legend>
          <div class="hint" style="margin-top:0">Total weighted points from … gives the grade. Below the lowest line: INC from the INC limit, otherwise the failing grade.</div>
          <div class="gs-scale">${st.scale.map((s, i) => `<div class="row" data-sc="${i}" style="gap:6px"><span class="small">from</span><input type="number" data-f="min" value="${s.min}" step="any" style="width:80px" aria-label="From"><span class="small">→</span><input type="text" data-f="grade" value="${esc(s.grade)}" style="width:60px" aria-label="Grade"><button type="button" class="btn small" data-delsc="${i}" aria-label="Remove line">✕</button></div>`).join('')}</div>
          <button type="button" class="btn small" id="gsAddSc" style="margin-top:6px">+ Add line</button>
          <div class="row" style="gap:12px;margin-top:10px"><label class="row small" style="gap:4px;margin:0">INC from <input type="number" id="gsInc" value="${st.incMin}" step="any" style="width:70px"></label>
            <label class="row small" style="gap:4px;margin:0">Failing grade <input type="text" id="gsFail" value="${esc(st.failGrade)}" style="width:60px"></label>
            <label class="row small" style="gap:4px;margin:0">CQI passing score <input type="number" id="gsPass" value="${st.passingPct}" step="any" style="width:60px"> % of the items</label></div></fieldset>
        ${d.otherClasses.length ? `<fieldset><legend>Copy to other classes</legend>
          <div class="row" style="gap:14px;margin-bottom:6px"><label class="check inline"><input type="radio" name="gsCopyWhat" value="table" checked> <b>Only the equivalent grade table</b> (with INC, failing grade and CQI passing score); their columns and scores stay</label>
            <label class="check inline"><input type="radio" name="gsCopyWhat" value="all"> <b>Everything</b>: columns and grade table (their typed scores stay; exam links are set in each class)</label></div>
          <div class="row" style="gap:6px;margin-bottom:4px"><button type="button" class="btn small" id="gsCopyAll">Tick all</button><span class="hint" style="margin:0">Copied when you click Save.</span></div>
          ${d.otherClasses.map((o) => `<label class="check"><input type="checkbox" data-copyto value="${o.id}"> ${esc(o.name)}${o.section ? ' — ' + esc(o.section) : ''}</label>`).join('')}</fieldset>` : ''}`;
      if ($('#gsCopyAll', ov)) $('#gsCopyAll', ov).onclick = () => $$('[data-copyto]', ov).forEach((c) => { c.checked = true; });
      $$('[data-addit]', ov).forEach((b) => b.onclick = () => { readAll(ov); const c = st.categories.find((x) => x.id === b.dataset.addit); const k = c.items.length + 1; c.items.push({ id: tmpId(), code: (c.name.match(/[A-Z]/g) || ['I']).join('').slice(0, 3) + k, co: '', ilo: '', max: 10, examId: null }); render(); });
      $$('[data-delit]', ov).forEach((b) => b.onclick = () => { readAll(ov); st.categories.forEach((c) => { c.items = c.items.filter((it) => it.id !== b.dataset.delit); }); render(); });
      $$('[data-delcat]', ov).forEach((b) => b.onclick = () => { readAll(ov); st.categories = st.categories.filter((c) => c.id !== b.dataset.delcat); render(); });
      $('#gsAddCat', ov).onclick = () => { readAll(ov); st.categories.push({ id: tmpId(), name: 'New category', weight: 0, items: [] }); render(); };
      $$('[data-delsc]', ov).forEach((b) => b.onclick = () => { readAll(ov); st.scale.splice(Number(b.dataset.delsc), 1); render(); });
      $('#gsAddSc', ov).onclick = () => { readAll(ov); st.scale.push({ min: 0, grade: '' }); render(); };
      $$('[data-f="weight"]', ov).forEach((i) => i.addEventListener('input', () => { readAll(ov); const s2 = st.categories.reduce((a, c) => a + c.weight, 0); const el = ov.querySelector('#gsAddCat + span'); if (el) { el.textContent = 'Weights add up to ' + fmt(s2) + '%'; el.className = s2 === 100 ? 'small muted' : 'small bad-text'; } }));
    }
    render();
  }

  return { show };
})();
