/* Paper exams: draws each student's printed paper (long bond paper, 8.5 × 13 in) in the teacher's browser.
 *  - EWPaper.printAll(content)        one print job (all papers, vector; "Save as PDF" also works)
 *  - EWPaper.zipAll(content, onStep)  one PDF per student ("Name - CODE.pdf") in a .zip; the pages are pictures (≈200 dpi)
 *  - EWPaper.printClassList(content)  the class list with every student's code, to check the papers on exam day
 * content = GET /api/teacher/exams/:id/papers/content. Needs KaTeX and /exam/qtext.js (EWQ) on the page. */
(function () {
  'use strict';
  const W = 816, H = 1248, M = 52; // long bond paper 8.5 × 13 in, at 96 px per inch; margin ≈ 14 mm
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const DEFAULT_RULES = ['NO CHEATING!', 'Eyes only on your paper and keep silent.', 'Closed notes. Phones and computers are turned off until you key in your answers.',
    'No borrowing of any item.', 'Write clearly and avoid erasures (no white-out or correction tape).', 'Raise your hand and wait to be recognized if you have questions.',
    'Use only black or blue ink ballpoint pens.', 'Write your solutions only on the front of each page; use the back as scratch.',
    'Define, label and show your variables. Write all the steps of your solutions.', 'Simplify, include the units and box your final answers; also write them in the answer fields.'];

  const CSS = `
.ewp{box-sizing:border-box;width:${W}px;height:${H}px;padding:${M}px ${M}px ${M - 8}px;background:#fff;color:#111;font:14px/1.42 "Times New Roman",Times,Georgia,serif;display:flex;flex-direction:column;overflow:hidden;position:relative}
.ewp *{box-sizing:border-box}
.ewp .pp-ph{display:grid;grid-template-columns:minmax(0,1fr) auto auto;gap:14px;align-items:end;border-bottom:1.5px solid #111;padding-bottom:4px;margin-bottom:10px;font-size:12.5px}
.ewp .pp-ph b{font-size:13.5px}
.ewp .pp-code{font:700 15px/1 "Courier New",Courier,monospace;letter-spacing:1.5px;border:1.5px solid #111;padding:3px 6px;border-radius:3px;white-space:nowrap}
.ewp .pp-bd{flex:1;display:flex;flex-direction:column;min-height:0}
.ewp .pp-pf{display:flex;justify-content:space-between;align-items:flex-end;border-top:1px solid #999;padding-top:4px;margin-top:8px;font-size:11.5px;color:#333}
.ewp .pp-sig{text-align:center;font-size:11px;color:#555;min-width:200px}
.ewp .pp-sig div{border-bottom:1px solid #111;height:22px;margin-bottom:2px}
.ewp .pp-blk{margin:0 0 10px;break-inside:avoid}
.ewp .pp-blk.pp-grow{flex:1;display:flex;flex-direction:column}
.ewp .pp-part{font-size:16px;font-weight:700;margin:4px 0 2px}
.ewp .pp-part i{font-weight:400;font-size:13.5px}
.ewp .pp-pins{margin:0 0 8px;font-style:italic;font-size:13px}
.ewp .pp-obj{display:grid;grid-template-columns:150px 28px minmax(0,1fr);gap:0 6px;align-items:start}
.ewp .pp-ans{border-bottom:1.2px solid #111;height:21px;margin-top:2px}
.ewp .pp-num{font-weight:700;text-align:right}
.ewp .pp-pts{font-style:italic;color:#333;font-size:12.5px;white-space:nowrap}
.ewp .pp-ch{display:grid;grid-template-columns:1fr 1fr;gap:1px 18px;margin:3px 0 0}
.ewp .pp-ch.pp-one{grid-template-columns:1fr}
.ewp .pp-ch span b{margin-right:4px}
.ewp img.pp-qi{display:block;max-width:75%;height:auto;max-height:248px;margin:6px auto;object-fit:contain}
.ewp .pp-kprob .pp-hd{display:flex;gap:8px;align-items:baseline}
.ewp .pp-bls{margin:6px 0 4px 22px;display:grid;gap:7px}
.ewp .pp-bl{display:grid;grid-template-columns:22px auto minmax(130px,220px) auto auto;gap:6px;align-items:end}
.ewp .pp-bls.pp-two{grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:9px 26px;margin-left:10px}
.ewp .pp-two .pp-bl{grid-template-columns:20px auto minmax(115px,1fr) auto auto;gap:5px}
.ewp .pp-two .pp-bl.pp-leadrow{grid-column:1/-1}
.ewp .pp-bl .pp-lead{grid-column:2/6;font-style:italic}
.ewp .pp-bl .pp-box{border-bottom:1.2px solid #111;height:22px}
.ewp .pp-work{border:1px dashed #888;border-radius:3px;margin-top:6px;position:relative;flex:1}
.ewp .pp-work span{position:absolute;top:3px;left:6px;font-size:10.5px;color:#888}
.ewp .pp-lines{margin-top:6px;flex:1;background-image:repeating-linear-gradient(to bottom,transparent 0,transparent 27px,#9aa 27px,#9aa 28px)}
.ewp .pp-tq{white-space:pre-wrap}
.ewp .pp-tq .katex,.ewp .pp-ch .katex{font-size:1.08em}
.ewp.pp-cover .pp-top{display:flex;justify-content:space-between;align-items:flex-start;gap:14px}
.ewp.pp-cover h1{font-size:25px;margin:2px 0 4px;line-height:1.15}
.ewp.pp-cover .pp-sub{font-size:14px;color:#333}
.ewp.pp-cover .pp-stud{border:2px solid #111;border-radius:6px;padding:12px 16px;margin:16px 0 12px;display:grid;grid-template-columns:110px minmax(0,1fr);gap:7px 12px;align-items:baseline;font-size:15px}
.ewp.pp-cover .pp-stud .pp-v{font-weight:700;font-size:18px;border-bottom:1px solid #999;padding-bottom:1px}
.ewp.pp-cover .pp-bigcode{font:700 30px/1.1 "Courier New",Courier,monospace;letter-spacing:4px}
.ewp.pp-cover .pp-check{background:#f1f1f1;border-radius:4px;padding:7px 10px;font-size:13px;margin-bottom:12px}
.ewp.pp-cover .pp-rules{border:1px solid #111;display:grid;grid-template-columns:1fr 1fr;font-size:12.5px;margin-bottom:12px}
.ewp.pp-cover .pp-rules ul{margin:6px 8px 6px 0;padding-left:20px}
.ewp.pp-cover .pp-rules ul+ul{border-left:1px solid #111}
.ewp.pp-cover .pp-rules p{grid-column:1/3;margin:6px 10px;white-space:pre-wrap}
.ewp.pp-cover table{border-collapse:collapse;width:100%;font-size:13.5px}
.ewp.pp-cover td,.ewp.pp-cover th{border:1px solid #111;padding:5px 8px;text-align:left}
.ewp.pp-cover th{background:#eee}
.ewp.pp-cover .pp-rcpt{display:flex;gap:30px;margin-top:14px;font-size:13.5px}
.ewp.pp-cover .pp-rcpt div{flex:1}
.ewp.pp-cover .pp-rcpt .pp-line{border-bottom:1px solid #111;height:26px}
.ewp.pp-cover .pp-stop{margin-top:22px;border:2px solid #111;padding:12px;text-align:center;font-size:17px;font-weight:700;letter-spacing:.3px}
.ewp.pp-c{padding:34px 40px 28px;font-size:13px;line-height:1.34}
.ewp.pp-c .pp-ph{margin-bottom:7px;font-size:12px}
.ewp.pp-c .pp-pf{margin-top:5px;padding-top:2px;font-size:10.5px;align-items:center}
.ewp.pp-c .pp-sig{min-width:160px}.ewp.pp-c .pp-sig div{height:16px}
.ewp.pp-c .pp-blk{margin-bottom:7px}
.ewp.pp-c .pp-obj{grid-template-columns:105px 26px minmax(0,1fr)}
.ewp.pp-c .pp-ans{height:18px}
.ewp.pp-c .pp-ch{margin-top:2px;gap:0 14px}
.ewp.pp-c .pp-part{font-size:14.5px;margin:2px 0 1px}
.ewp.pp-c .pp-pins{margin-bottom:5px;font-size:12.5px}
.ewp .pp-ch.pp-four{grid-template-columns:repeat(4,minmax(0,1fr))}
.ewp .pp-chead{border:1.5px solid #111;border-radius:4px;padding:7px 10px;margin-bottom:10px;font-size:12.5px}
.ewp .pp-chead .pp-ct{display:flex;justify-content:space-between;align-items:baseline;gap:10px}
.ewp .pp-chead h1{font-size:17px;margin:0;line-height:1.2}
.ewp .pp-chead .pp-cr{display:grid;grid-template-columns:minmax(0,1.5fr) minmax(0,1fr) auto;gap:4px 16px;margin-top:5px;align-items:end}
.ewp .pp-chead .pp-cr b{font-size:13.5px}
.ewp .pp-chead .pp-fill{display:inline-block;border-bottom:1px solid #111;min-width:70px;height:15px;vertical-align:bottom}
.ewp .pp-chead .pp-ci{margin-top:5px;padding-top:4px;border-top:1px solid #bbb;white-space:pre-wrap}
.ewp.pp-blank{display:flex;align-items:center;justify-content:center;color:#888;font-size:13px;font-style:italic}
.ewl{box-sizing:border-box;width:${W}px;min-height:${H}px;padding:${M}px;background:#fff;color:#111;font:13px/1.35 Arial,Helvetica,sans-serif}
.ewl h1{font-size:19px;margin:0 0 2px}
.ewl table{border-collapse:collapse;width:100%;margin-top:10px}
.ewl th,.ewl td{border:1px solid #333;padding:5px 6px;text-align:left}
.ewl th{background:#eee}
.ewl .pp-set{font-weight:700;text-align:center}
.ewl h2{font-size:16px;margin:18px 0 0}
.ewl .pp-keyset{break-after:page;page-break-after:always}
.ewp.pp-cover .pp-setbig{display:inline-block;border:2px solid #111;border-radius:6px;padding:2px 12px;margin-top:6px;font:700 22px/1.2 Arial,Helvetica,sans-serif}
.ewl .pp-c{font:700 14px "Courier New",Courier,monospace;letter-spacing:1px;white-space:nowrap}
.ewp .pp-red{color:#d40000;font-family:"Segoe Print","Comic Sans MS",Arial,sans-serif;font-weight:700}
.ewp .pp-ans .pp-red,.ewp .pp-box .pp-red{display:inline-block;max-width:100%;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;vertical-align:bottom;font-size:14px;padding-left:4px}
.ewp .pp-ans,.ewp .pp-box{display:flex;align-items:flex-end;justify-content:space-between;gap:4px}
.ewp .pp-mk{font-size:19px;line-height:1;flex:none;padding-right:2px}
.ewp .pp-sc{margin-left:6px;font-size:13.5px;white-space:nowrap;border:1.5px solid #d40000;border-radius:10px;padding:0 6px}
.ewp .pp-red.pp-a{color:#111}
.ewp .pp-etxt{white-space:pre-wrap;line-height:28px;padding:0 6px;font-size:14px}
.ewp .pp-stamp{display:inline-block;border:2.5px solid #d40000;color:#d40000;border-radius:6px;padding:2px 10px;font:700 15px Arial,Helvetica,sans-serif;letter-spacing:1px;transform:rotate(-4deg);margin-top:6px}
.ewp.pp-cover td.pp-red,.ewp.pp-cover th.pp-red{font-size:15px}
.ewp .pp-sum{font:13.5px/1.35 Arial,Helvetica,sans-serif}
.ewp .pp-sum h1{font-size:19px;margin:0 0 2px;font-family:"Times New Roman",Times,serif}
.ewp .pp-sbig{display:flex;justify-content:space-between;align-items:center;border:2px solid #d40000;border-radius:6px;padding:8px 14px;margin:8px 0 10px}
.ewp .pp-sbig b{font-size:26px}
.ewp .pp-sr{display:grid;grid-template-columns:150px minmax(0,1fr) 34px 110px;gap:0 10px;border-bottom:1px solid #ccc;padding:4px 6px;align-items:start}
.ewp .pp-sr.pp-sh{background:#eee;font-weight:700;border-bottom:1.5px solid #111}
.ewp .pp-sr.pp-sp{background:#f6f6f6;font-weight:700;border-top:1.5px solid #111;margin-top:6px}
.ewp .pp-sr .pp-mk{font-size:17px;text-align:center}
.ewp .pp-sr .pp-red{font-weight:700;word-break:break-word}
.ewp .pp-sr > :last-child{text-align:right}
`;
  function ensureStyle(doc) {
    if (doc.getElementById('ewpStyle')) return;
    const s = doc.createElement('style'); s.id = 'ewpStyle'; s.textContent = CSS; doc.head.appendChild(s);
  }
  const el = (tag, cls, html) => { const e = document.createElement(tag); if (cls) e.className = cls; if (html != null) e.innerHTML = html; return e; };
  const txt = (tag, cls, text) => { const e = el(tag, cls); EWQ.setText(e, text); return e; };
  const ptsText = (p) => '(' + p + (p === 1 ? ' pt' : ' pts') + ')';
  const nBlanks = (q) => (q.type === 'FIB' ? (String(q.text).match(/_{3,}/g) || []).length : 0);
  const kind = (q) => (q.type === 'ESSAY' ? 'essay' : nBlanks(q) > 1 ? 'prob' : 'obj');
  /** A question's picture; with its size known (preload), it takes the same room before and after it loads. */
  const qImg = (q) => {
    const im = Object.assign(el('img', 'pp-qi'), { src: q.image.src, alt: '' });
    if (q.image.w && q.image.h) { im.width = q.image.w; im.height = q.image.h; }
    return im;
  };
  const SPACE = { none: 0, quarter: 240, half: 480, full: 2000 }; // sized for the 13-in page

  /** The questions of one paper, in its order, with its choice letters. */
  function itemsOf(content, paper) {
    return paper.items.map((it) => {
      const q = content.questions[it.id];
      return Object.assign({}, q, { part: it.part, bonus: it.bonus,
        choices: it.choices ? it.choices.map((k) => q.choices.find((c) => c.key === k)).filter(Boolean) : q.choices });
    });
  }

  function blockOf(q, n, ex) {
    const k = kind(q), b = el('div', 'pp-blk pp-k' + k);
    if (k === 'obj') {
      const g = el('div', 'pp-obj');
      g.append(el('div', 'pp-ans'), el('div', 'pp-num', n + '.'));
      const body = el('div');
      const t = txt('div', 'pp-tq', q.type === 'FIB' ? q.text.replace(/_{3,}/g, '______') : q.text);
      if (q.type === 'TF') t.append(' ', el('i', '', '[True | False]'));
      t.append(' ', el('span', 'pp-pts', esc(ptsText(q.points)) + (q.bonus ? ' bonus' : '')));
      body.appendChild(t);
      if (q.image) body.appendChild(qImg(q));
      if (q.type === 'MC') {
        const len = Math.max(...q.choices.map((c) => String(c.text).replace(/\$/g, '').length));
        const four = ex.format === 'compact' && q.choices.length <= 4 && len <= 18 && !q.choices.some((c) => /\$/.test(c.text) && String(c.text).length > 24);
        const ch = el('div', 'pp-ch' + (len > 38 ? ' pp-one' : four ? ' pp-four' : ''));
        q.choices.forEach((c, i) => { const s = el('span', '', '<b>' + String.fromCharCode(65 + i) + '.</b>'); const v = el('span'); EWQ.setText(v, c.text); s.appendChild(v); ch.appendChild(s); });
        body.appendChild(ch);
      }
      g.appendChild(body); b.appendChild(g);
      return b;
    }
    const hd = el('div', 'pp-hd'); hd.append(el('b', '', n + '.'));
    const bl = k === 'prob' ? EWQ.blankLines(q.text) : null;
    const t = txt('div', 'pp-tq', bl ? bl.stem : q.text);
    t.append(' ', el('span', 'pp-pts', esc(ptsText(q.points)) + (q.bonus ? ' bonus' : '')));
    hd.appendChild(t); b.appendChild(hd);
    if (q.image) b.appendChild(qImg(q));
    if (bl) {
      const box = el('div', 'pp-bls' + (bl.lines.length >= 3 ? ' pp-two' : '')); // 3 or more answers: two columns
      bl.lines.forEach((ln, i) => {
        if (ln.lead) { const r = el('div', 'pp-bl pp-leadrow'); r.append(el('span', '', esc(ln.tag)), txt('span', 'pp-lead', ln.lead)); box.appendChild(r); }
        const r = el('div', 'pp-bl');
        r.append(el('span', '', ln.lead ? '' : esc(ln.tag)), txt('span', '', ln.label ? ln.label + (/[=:]\s*$/.test(ln.label) ? '' : ' =') : ''), el('span', 'pp-box'), txt('span', '', ln.unit || ''),
          el('span', 'pp-pts', q.blankPoints ? esc(ptsText(q.blankPoints[i])) : ''));
        box.appendChild(r);
      });
      b.appendChild(box);
      if (bl.tail) b.appendChild(txt('div', 'pp-tq pp-tail', bl.tail));
      const sp = SPACE[ex.workSpace];
      if (sp) { const w = el('div', 'pp-work', '<span>Solution</span>'); w.style.minHeight = Math.min(sp, 760) + 'px'; w.dataset.space = sp; b.appendChild(w); }
    } else {
      const sp = SPACE[ex.essaySpace] || 400;
      const w = el('div', 'pp-lines'); w.style.minHeight = Math.min(sp, 760) + 'px'; w.dataset.space = sp; b.appendChild(w);
    }
    return b;
  }

  // ── scored papers: the student's answers in red, ✓ or ✗, and the points ──
  const pn = (n) => Math.round(Number(n) * 100) / 100;
  const MK = (ok) => (ok === true ? '✓' : ok === false ? '✗' : '');
  const red = (text, cls) => { const s = el('span', 'pp-red' + (cls ? ' ' + cls : '')); s.textContent = text; return s; };
  const scoreOf = (m) => (!m ? '0 / ?' : m.pts === null ? 'to be graded / ' + pn(m.max) : pn(m.pts) + ' / ' + pn(m.max));
  /** Sums of the points of each part (and all), from the marks. */
  function sums(items, P, marks) {
    const g = P ? P.list.map(() => ({ pts: 0, pending: 0 })) : [];
    let pts = 0, pending = 0;
    items.forEach((q, i) => {
      const m = marks[q.id]; if (!m) return;
      const s = P ? g[P.at[i].group] : null;
      if (m.pts === null) { pending++; if (s) s.pending++; } else { pts += m.pts; if (s) s.pts += m.pts; }
    });
    return { parts: g, pts, pending };
  }
  function markBlock(b, q, m) {
    m = m || { pts: 0, max: q.points, ok: false, ans: '' };
    const pts = b.querySelector('.pp-pts');
    if (pts) pts.after(red(scoreOf(m), 'pp-sc'));
    const k = kind(q);
    if (k === 'obj') {
      const a = b.querySelector('.pp-ans');
      a.append(red(m.ans || '—', 'pp-a'), red(MK(m.ok), 'pp-mk'));
      a.title = m.ans || '';
    } else if (k === 'prob') {
      b.querySelectorAll('.pp-box').forEach((bx, i) => { const v = (m.blanks || [])[i] || { v: '', ok: false }; bx.append(red(v.v || '—', 'pp-a'), red(MK(m.ok === null ? null : v.ok), 'pp-mk')); });
    } else if (m.ans) {
      const w = b.querySelector('.pp-lines'); if (w) w.appendChild(red(m.ans, 'pp-etxt pp-a'));
    }
  }

  /** The summary page(s): each question's number, the answer in red, ✓ or ✗ and the points (no questions). */
  function summaryPages(content, paper, host) {
    const ex = content.exam, items = itemsOf(content, paper), P = EWQ.partsOf(items, ex.parts), marks = paper.marks || {};
    const S = sums(items, P, marks), sc = paper.score || {};
    const head = el('div', 'pp-sum');
    head.innerHTML = `<h1>${esc(ex.title)}</h1><div>${esc(ex.className)}${ex.section ? ' — ' + esc(ex.section) : ''} · ${esc(ex.teacher)}</div>
      <div class="pp-sbig"><span>Scored answers of <b style="font-size:16px">${esc(String(paper.name || '').toUpperCase())}</b></span>
        <span class="pp-red">Score: <b>${pn(sc.score)}</b> / ${pn(sc.max)}${sc.max ? ' (' + Number(sc.percent).toFixed(2) + '%)' : ''}${sc.pending ? ' + ' + sc.pending + ' to be graded' : ''}</span></div>`;
    const rows = [head, Object.assign(el('div', 'pp-sum pp-sr pp-sh'), { innerHTML: '<span>No.</span><span>Answer</span><span></span><span>Points</span>' })];
    items.forEach((q, i) => {
      if (P && P.list[P.at[i].group].first === i) {
        const g = P.list[P.at[i].group], s = S.parts[P.at[i].group];
        const r = el('div', 'pp-sum pp-sr pp-sp'); r.append(txt('span', '', g.title), el('span'), el('span'), red(pn(s.pts) + ' / ' + pn(g.points) + (g.bonus ? ' bonus' : '') + (s.pending ? ' +' + s.pending : '')));
        r.children[0].style.gridColumn = '1 / 3';
        r.children[1].remove();
        rows.push(r);
      }
      const m = marks[q.id] || { pts: 0, max: q.points, ok: false, ans: '' };
      const r = el('div', 'pp-sum pp-sr');
      const ans = el('span');
      if (m.blanks) m.blanks.forEach((v, j) => { const d = el('div'); d.append(String.fromCharCode(97 + j) + ') ', red(v.v || '—', 'pp-a'), ' ', red(MK(m.ok === null ? null : v.ok))); ans.appendChild(d); });
      else if (q.type === 'ESSAY') ans.appendChild(m.ans ? red(m.ans.length > 300 ? m.ans.slice(0, 300) + '…' : m.ans, 'pp-a') : el('i', '', 'written on the paper'));
      else ans.appendChild(red(m.ans || '— (no answer)', 'pp-a'));
      r.append(el('span', '', esc(P ? P.list[P.at[i].group].short + ' No. ' + P.at[i].n : 'No. ' + (i + 1))), ans, red(m.blanks ? '' : MK(m.ok), 'pp-mk'), red(scoreOf(m) + (q.bonus ? ' bonus' : '')));
      rows.push(r);
    });
    // pages: as many rows as fit
    const probe = el('div', 'ewp'); probe.append(header(ex, paper, 1, 1), el('div', 'pp-bd'), footer(ex, paper, 1, 1));
    host.appendChild(probe);
    const room = probe.querySelector('.pp-bd').clientHeight, pages = [];
    let page = null, used = 0;
    const newPage = () => { page = el('div', 'pp-bd'); pages.push(page); used = 0; probe.replaceChild(page, probe.querySelector('.pp-bd')); };
    newPage();
    rows.forEach((r) => { page.appendChild(r); const h = r.offsetHeight; if (used + h > room && page.children.length > 1) { page.removeChild(r); newPage(); page.appendChild(r); } used += r.offsetHeight; });
    probe.remove();
    return pages.map((bd, i) => { const pg = el('div', 'ewp'); pg.append(header(ex, paper, i + 1, pages.length), bd, footer(ex, paper, i + 1, pages.length)); return pg; });
  }

  function header(ex, paper, pageNo, pages) {
    const h = el('div', 'pp-ph');
    h.innerHTML = `<div>Name: <b>${esc(String(paper.name || "").toUpperCase())}</b>${paper.studentNo ? ' &nbsp; ID: <b>' + esc(paper.studentNo) + '</b>' : ''}</div><div>${esc(ex.section || ex.className)}${paper.set ? ' · <b>Set ' + esc(paper.set) + '</b>' : ''}</div><div class="pp-code">${esc(paper.code)}</div>`;
    return h;
  }
  function footer(ex, paper, pageNo, pages) {
    const f = el('div', 'pp-pf');
    f.innerHTML = `<div>Page ${pageNo} of ${pages} · ${esc(ex.title)} · ${esc(paper.code)}</div><div class="pp-sig"><div></div>Signature</div>`;
    return f;
  }

  function cover(ex, paper, items, pages) {
    const pg = el('div', 'ewp pp-cover');
    const date = ex.date ? new Date(ex.date).toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' }) : '';
    const P = EWQ.partsOf(items, ex.parts);
    const rows = P ? P.list.map((g) => [g.title, g.points + (g.bonus ? ' (bonus)' : '')]) : [['Score', items.reduce((s, q) => s + (q.bonus ? 0 : Number(q.points) || 0), 0)]];
    const S = paper.marks ? sums(items, P, paper.marks) : null;
    const cell = (i) => (!S ? '' : P ? pn(S.parts[i].pts) + (S.parts[i].pending ? ' + ' + S.parts[i].pending + ' to grade' : '') : pn(S.pts) + (S.pending ? ' + ' + S.pending + ' to grade' : ''));
    const tot = S && paper.score ? pn(paper.score.score) : '';
    const total = items.reduce((s, q) => s + (q.bonus ? 0 : Number(q.points) || 0), 0);
    const lines = String(ex.instructions || '').split(/\n/).map((s) => s.trim()).filter(Boolean);
    const bullets = lines.length ? lines.filter((l) => /^[-•*]\s*/.test(l)).map((l) => l.replace(/^[-•*]\s*/, '')) : DEFAULT_RULES;
    const prose = lines.filter((l) => !/^[-•*]\s*/.test(l));
    const half = Math.ceil(bullets.length / 2);
    pg.innerHTML = `
      <div class="pp-top"><div><div class="pp-sub">${esc(ex.className)}${ex.section ? ' — ' + esc(ex.section) : ''} · ${esc(ex.teacher)}</div><h1>${esc(ex.title)}</h1><div class="pp-sub">${esc(date)}</div></div>
        <div style="text-align:right"><div class="pp-sub">Paper code</div><div class="pp-bigcode">${esc(paper.code)}</div>${paper.set ? '<div class="pp-setbig">SET ' + esc(paper.set) + '</div>' : ''}${S ? '<div><span class="pp-stamp">SCORED</span></div>' : ''}</div></div>
      <div class="pp-stud"><span>Name</span><span class="pp-v">${esc(String(paper.name || "").toUpperCase())}</span><span>ID number</span><span class="pp-v">${esc(paper.studentNo || ' ')}</span>
        <span>Course</span><span class="pp-v">${esc(ex.className)}${ex.section ? ' — ' + esc(ex.section) : ''}</span><span>Code</span><span class="pp-v pp-bigcode" style="font-size:22px">${esc(paper.code)}</span>${paper.set ? '<span>Set</span><span class="pp-v">Set ' + esc(paper.set) + '</span>' : ''}</div>
      <div class="pp-check">✔ Check that this is <b>your</b> paper: your name is above and every page shows the code <b>${esc(paper.code)}</b>. Tell your teacher at once if not.
        This paper has <b>${pages}</b> pages. When you are done, key in your answers with this code.</div>
      <div class="pp-rules">${bullets.length ? '<ul>' + bullets.slice(0, half).map((b) => '<li>' + esc(b) + '</li>').join('') + '</ul><ul>' + bullets.slice(half).map((b) => '<li>' + esc(b) + '</li>').join('') + '</ul>' : ''}${prose.length ? '<p>' + esc(prose.join('\n')) + '</p>' : ''}</div>
      <table><thead><tr><th>For the teacher</th><th style="width:110px">Points</th><th style="width:120px">Score</th></tr></thead>
        <tbody>${rows.map((r, i) => `<tr><td>${esc(r[0])}</td><td>${esc(r[1])}</td><td class="pp-red">${cell(i)}</td></tr>`).join('')}<tr><th>Total</th><th>${total}</th><th class="pp-red">${tot}</th></tr></tbody></table>
      <div class="pp-rcpt"><div>Receipt code after keying in<div class="pp-line"></div></div><div>Student's signature<div class="pp-line"></div></div></div>
      <div class="pp-stop">Do not turn this page until your teacher says to start.</div>`;
    return pg;
  }

  /** Compact format: the top of page 1 instead of a cover page. */
  function compactHead(ex, paper, items) {
    const total = items.reduce((s, q) => s + (q.bonus ? 0 : Number(q.points) || 0), 0);
    const date = ex.date ? new Date(ex.date).toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' }) : '';
    const ins = String(ex.instructions || '').split(/\n/).map((x) => x.trim().replace(/^[-•*]\s*/, '')).filter(Boolean).join(' · ');
    const h = el('div', 'pp-blk pp-chead');
    h.innerHTML = `<div class="pp-ct"><h1>${esc(ex.title)}</h1><span>${esc(ex.className)}${ex.section ? ' — ' + esc(ex.section) : ''}${date ? ' · ' + esc(date) : ''}</span></div>
      <div class="pp-cr"><span>${paper.set ? '<b>Set ' + esc(paper.set) + '</b>' : ''}</span>
        <span>Score: <span class="pp-fill">${paper.score ? '<span class="pp-red">' + pn(paper.score.score) + '</span>' : ''}</span> / ${total}${paper.marks ? ' <span class="pp-stamp" style="margin:0 0 0 8px">SCORED</span>' : ''}</span><span>Receipt code: <span class="pp-fill" style="min-width:90px"></span></span></div>
      <div class="pp-ci">${esc(ins || 'Answer on this paper. When you are done, key in your answers with the code at the top right of this page.')} This paper has <b class="pp-npages">1</b> page<span class="pp-npl">s</span>.</div>`;
    return h;
  }

  /** Splits a problem (in the page, so it can be measured) into [the part that fits in `avail` px, the rest], or null. */
  function splitProb(b, avail, enough) {
    const bls = b.querySelector('.pp-bls');
    if (!b.classList.contains('pp-kprob') || !bls || avail < 120) return null;
    const rows = Array.from(bls.children), work = b.querySelector('.pp-work'), hasPic = !!b.querySelector('img.pp-qi');
    const head = b.querySelector('.pp-hd > b'), num = head ? head.textContent : '';
    for (let k = rows.length; k >= 0; k--) {
      if (k === rows.length && !work) continue; // nothing would be left for the next page
      if (k > 0 && rows[k - 1].classList.contains('pp-leadrow')) continue; // "Under load:" stays with its line
      if (k === 0 && !hasPic) break; // the question alone: move the whole problem instead
      const p1 = b.cloneNode(true);
      const w1 = p1.querySelector('.pp-work'); if (w1) w1.remove();
      if (k < rows.length) { const t = p1.querySelector('.pp-tail'); if (t) t.remove(); }
      const b1 = p1.querySelector('.pp-bls');
      if (k === 0) b1.remove(); else Array.from(b1.children).slice(k).forEach((r) => r.remove());
      b.replaceWith(p1);
      const h1 = p1.offsetHeight;
      if (h1 > avail) { p1.replaceWith(b); continue; }
      if (k === rows.length && work && avail - h1 >= Math.max(100, (enough || 0.75) * Number(work.dataset.space || 0))) {
        p1.appendChild(work); work.style.minHeight = '60px'; return [p1, null]; // nearly the space asked for: the solution stays here (the rest of the page)
      }
      if (work && avail - h1 >= 100) { // the room left on this page is space for the solution too
        const w = el('div', 'pp-work', '<span>Solution</span>'); w.style.minHeight = '60px'; w.dataset.space = '1'; p1.appendChild(w);
      }
      const p2 = el('div', 'pp-blk pp-kprob pp-cont');
      const hd = el('div', 'pp-hd'); hd.append(el('b', '', esc(num)), el('i', '', '(continued)')); p2.appendChild(hd);
      if (k < rows.length) {
        const b2 = el('div', bls.className); rows.slice(k).forEach((r) => b2.appendChild(r)); p2.appendChild(b2);
        const t = b.querySelector('.pp-tail'); if (t) p2.appendChild(t);
      }
      if (work) p2.appendChild(work);
      return [p1, p2];
    }
    return null;
  }

  /** Lays out one paper into pages (inside `host`, which must be in the page so heights can be measured). */
  function layout(content, paper, host) {
    const ex = content.exam;
    const items = itemsOf(content, paper);
    const P = EWQ.partsOf(items, ex.parts);
    // the blocks in order (part headings stay with the first question of their part)
    const blocks = [];
    items.forEach((q, i) => {
      const b = blockOf(q, P ? P.at[i].n : i + 1, ex);
      if (paper.marks) markBlock(b, q, paper.marks[q.id]);
      if (P && P.list[P.at[i].group].first === i) {
        const g = P.list[P.at[i].group];
        const wrap = el('div');
        const h = el('div', 'pp-part'); EWQ.setText(h, g.title); h.appendChild(el('i', '', ' (' + g.points + (g.bonus ? ' bonus' : '') + ' points)'));
        wrap.appendChild(h);
        if (g.instructions) wrap.appendChild(txt('div', 'pp-pins', g.instructions));
        b.prepend(wrap);
      }
      blocks.push(b);
    });
    // measure the room on a page
    const compact = ex.format === 'compact', GAP = compact ? 7 : 10, ENOUGH = compact ? 0.5 : 0.75, PG = compact ? 'ewp pp-c' : 'ewp';
    if (compact) blocks.unshift(compactHead(ex, paper, items));
    const probe = el('div', PG); probe.append(header(ex, paper, 1, 1), el('div', 'pp-bd'), footer(ex, paper, 1, 1));
    host.appendChild(probe);
    const room = probe.querySelector('.pp-bd').clientHeight;
    const pages = [];
    let page = null, used = 0;
    const newPage = () => { page = el('div', 'pp-bd'); pages.push(page); used = 0; probe.replaceChild(page, probe.querySelector('.pp-bd')); };
    newPage();
    const queue = blocks.slice();
    while (queue.length) {
      const b = queue.shift();
      page.appendChild(b);
      let h = b.offsetHeight + GAP;
      const sp = b.querySelector('[data-space]');
      if (sp && Number(sp.dataset.space) >= 2000) { // a full page of space: a page of its own
        if (page.children.length > 1) { page.removeChild(b); newPage(); page.appendChild(b); }
        b.classList.add('pp-grow'); sp.style.minHeight = '120px'; newPage(); continue;
      }
      if (used + h > room) {
        // a problem that doesn't fit: the question (and its picture) stays here with the answer lines that fit; the rest continues on the next page
        let parts = splitProb(b, room - used - GAP, ENOUGH);
        if (!parts && page.children.length > 1) { page.removeChild(b); newPage(); page.appendChild(b); h = b.offsetHeight + GAP; if (h > room) parts = splitProb(b, room - GAP, ENOUGH); }
        if (parts) { used += parts[0].offsetHeight + GAP; if (parts[1]) queue.unshift(parts[1]); newPage(); continue; }
      }
      if (h > room) { // taller than a page: shrink it to fit
        const s = Math.max(0.5, room / h); b.style.zoom = s; h = room;
      }
      used += h;
    }
    if (!page.children.length) pages.pop();
    // the last problem or essay on a page gets the rest of the page for writing
    pages.forEach((pg) => { const last = pg.lastElementChild; if (last && last.querySelector('[data-space]')) last.classList.add('pp-grow'); });
    probe.remove();
    // two-sided printing: the back of the cover stays blank, so no question shows before the start
    if (compact) { // no cover page: page 1 starts with the short header
      const n = pages.length;
      pages[0].querySelectorAll('.pp-npages').forEach((e) => { e.textContent = n; });
      pages[0].querySelectorAll('.pp-npl').forEach((e) => { e.textContent = n === 1 ? '' : 's'; });
      return pages.map((bd, i) => { const pg = el('div', PG); pg.append(header(ex, paper, i + 1, n), bd, footer(ex, paper, i + 1, n)); return pg; });
    }
    const skip = ex.twoSided ? 1 : 0;
    const total = pages.length + 1 + skip;
    const out = [cover(ex, paper, items, total)];
    if (skip) out.push(el('div', 'ewp pp-blank', 'This page is left blank on purpose. The questions start on the next page.'));
    pages.forEach((bd, i) => { const n = i + 2 + skip; const pg = el('div', 'ewp'); pg.append(header(ex, paper, n, total), bd, footer(ex, paper, n, total)); out.push(pg); });
    return out;
  }

  function hostBox() {
    ensureStyle(document);
    const host = el('div'); host.style.cssText = 'position:fixed;left:-20000px;top:0;width:' + W + 'px';
    document.body.appendChild(host);
    return host;
  }
  async function imagesReady(root) {
    await Promise.all(Array.from(root.querySelectorAll('img')).map((im) => (im.complete ? 0 : new Promise((r) => { im.onload = im.onerror = r; }))));
  }
  /** Pictures are loaded first (so heights are right). */
  async function preload(content) {
    const host = hostBox();
    const list = Object.values(content.questions).filter((q) => q.image);
    list.forEach((q) => host.appendChild(Object.assign(el('img'), { src: q.image.src })));
    await imagesReady(host);
    // keep each picture's size: the pages are measured with it, so a picture that is still loading can't make a page overflow
    Array.from(host.querySelectorAll('img')).forEach((im, i) => { if (im.naturalWidth) Object.assign(list[i].image, { w: im.naturalWidth, h: im.naturalHeight }); });
    host.remove();
  }

  /** All papers in one print job. */
  async function printAll(content) {
    await preload(content);
    const w = window.open('', '_blank');
    if (!w) throw new Error('The browser blocked the new window. Allow pop-ups for this site and try again.');
    w.document.write(`<!doctype html><html><head><meta charset="utf-8"><title>${esc(content.exam.title)} — papers</title>
      <link rel="stylesheet" href="${location.origin}/vendor/katex/katex.min.css"><style>@page{size:8.5in 13in;margin:0}html,body{margin:0;background:#888}
      .ewp{margin:0 auto 12px;page-break-after:always;break-after:page}@media print{body{background:#fff}.ewp{margin:0}.noprint{display:none}}</style></head>
      <body><div class="noprint" style="padding:10px;text-align:center;font:15px Arial;color:#fff">Preparing ${content.papers.length} papers… then use Print (long bond paper 8.5 × 13 in, no margins, scale 100%).</div></body></html>`);
    w.document.close();
    ensureStyle(w.document);
    const host = hostBox();
    for (const p of content.papers) {
      const pages = content.scored === 'summary' ? summaryPages(content, p, host) : layout(content, p, host);
      pages.forEach((pg) => w.document.body.appendChild(w.document.importNode(pg, true)));
    }
    host.remove();
    await imagesReady(w.document.body);
    w.document.querySelector('.noprint').textContent = content.papers.length + ' papers ready. Print on long bond paper (8.5 × 13 in), margins none, scale 100%.';
    setTimeout(() => w.print(), 600);
  }

  // ── one PDF per student: each page drawn as a picture (SVG foreignObject → canvas → JPEG), put in a small PDF ──
  let cssInline = null;
  async function inlineCss() {
    if (cssInline) return cssInline;
    let k = await (await fetch('/vendor/katex/katex.min.css')).text();
    const urls = Array.from(new Set((k.match(/url\((fonts\/[^)]+\.woff2)\)/g) || []).map((u) => u.slice(4, -1))));
    for (const u of urls) {
      const b = await (await fetch('/vendor/katex/' + u)).blob();
      k = k.split('url(' + u + ')').join('url(' + await dataUrl(b) + ')');
    }
    k = k.replace(/,?\s*url\(fonts\/[^)]+\.(woff|ttf)\)\s*format\("(woff|truetype)"\)/g, '');
    cssInline = k + CSS;
    return cssInline;
  }
  const dataUrl = (blob) => new Promise((r) => { const f = new FileReader(); f.onload = () => r(f.result); f.readAsDataURL(blob); });
  const imgCache = new Map();
  async function inlineImages(node) {
    for (const im of Array.from(node.querySelectorAll('img'))) {
      const src = im.getAttribute('src');
      if (!src || src.startsWith('data:')) continue;
      if (!imgCache.has(src)) imgCache.set(src, await fetch(src, { credentials: 'same-origin' }).then((r) => (r.ok ? r.blob() : null)).then((b) => (b ? dataUrl(b) : '')).catch(() => ''));
      im.setAttribute('src', imgCache.get(src));
    }
  }
  async function pageJpeg(pg, css) {
    const node = pg.cloneNode(true);
    await inlineImages(node);
    node.setAttribute('xmlns', 'http://www.w3.org/1999/xhtml');
    const xhtml = new XMLSerializer().serializeToString(node);
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}"><foreignObject width="100%" height="100%"><div xmlns="http://www.w3.org/1999/xhtml"><style>${css.replace(/</g, '\\3c ')}</style>${xhtml.replace(/^<div xmlns="http:\/\/www\.w3\.org\/1999\/xhtml"/, '<div')}</div></foreignObject></svg>`;
    const img = new Image();
    img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
    await img.decode();
    await new Promise((r) => setTimeout(r, 30)); // fonts inside the picture
    const S = 2.1, c = document.createElement('canvas'); c.width = Math.round(W * S); c.height = Math.round(H * S);
    const g = c.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height); g.scale(S, S); g.drawImage(img, 0, 0);
    let url;
    try { url = c.toDataURL('image/jpeg', 0.82); } catch (e) { throw new Error('This browser can\'t make the PDF files. Use Google Chrome or Microsoft Edge, or use "Print all papers" instead.'); }
    const bin = atob(url.split(',')[1]); const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return { bytes, w: c.width, h: c.height };
  }
  /** A PDF with one JPEG per page (8.5 × 13 in). */
  function pdfOf(jpegs, title) {
    const enc = new TextEncoder(), parts = [], offs = [];
    let len = 0;
    const put = (x) => { const b = typeof x === 'string' ? enc.encode(x) : x; parts.push(b); len += b.length; };
    const obj = (n, body) => { offs[n] = len; put(n + ' 0 obj\n'); body(); put('\nendobj\n'); };
    const n = jpegs.length, kids = [];
    put('%PDF-1.4\n%\xE2\xE3\xCF\xD3\n');
    const pdfStr = (s) => '(' + String(s).replace(/[^\x20-\x7e]/g, '?').replace(/[\\()]/g, '\\$&') + ')';
    obj(1, () => put('<< /Type /Catalog /Pages 2 0 R >>'));
    for (let i = 0; i < n; i++) kids.push((3 + i * 3) + ' 0 R');
    obj(2, () => put('<< /Type /Pages /Count ' + n + ' /Kids [' + kids.join(' ') + '] >>'));
    jpegs.forEach((j, i) => {
      const p = 3 + i * 3;
      obj(p, () => put('<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 936] /Resources << /XObject << /I' + i + ' ' + (p + 1) + ' 0 R >> >> /Contents ' + (p + 2) + ' 0 R >>'));
      obj(p + 1, () => { put('<< /Type /XObject /Subtype /Image /Width ' + j.w + ' /Height ' + j.h + ' /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ' + j.bytes.length + ' >>\nstream\n'); put(j.bytes); put('\nendstream'); });
      const cs = 'q 612 0 0 936 0 0 cm /I' + i + ' Do Q';
      obj(p + 2, () => put('<< /Length ' + cs.length + ' >>\nstream\n' + cs + '\nendstream'));
    });
    const info = 3 + n * 3;
    obj(info, () => put('<< /Title ' + pdfStr(title) + ' /Producer (Exam Wizard) >>'));
    const xref = len;
    put('xref\n0 ' + (info + 1) + '\n0000000000 65535 f \n');
    for (let i = 1; i <= info; i++) put(String(offs[i]).padStart(10, '0') + ' 00000 n \n');
    put('trailer\n<< /Size ' + (info + 1) + ' /Root 1 0 R /Info ' + info + ' 0 R >>\nstartxref\n' + xref + '\n%%EOF\n');
    return new Blob(parts, { type: 'application/pdf' });
  }
  // a .zip without compression (the PDFs are pictures already)
  const CRC = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
  const crc32 = (b) => { let c = 0xFFFFFFFF; for (let i = 0; i < b.length; i++) c = CRC[(c ^ b[i]) & 255] ^ (c >>> 8); return (c ^ 0xFFFFFFFF) >>> 0; };
  async function zipOf(files) {
    const enc = new TextEncoder(), out = [], central = [];
    let off = 0;
    for (const f of files) {
      const data = new Uint8Array(await f.blob.arrayBuffer()), name = enc.encode(f.name), crc = crc32(data);
      const h = new DataView(new ArrayBuffer(30));
      h.setUint32(0, 0x04034b50, true); h.setUint16(4, 20, true); h.setUint16(6, 0x0800, true); h.setUint16(8, 0, true);
      h.setUint32(14, crc, true); h.setUint32(18, data.length, true); h.setUint32(22, data.length, true); h.setUint16(26, name.length, true);
      out.push(h.buffer, name, data);
      const c = new DataView(new ArrayBuffer(46));
      c.setUint32(0, 0x02014b50, true); c.setUint16(4, 20, true); c.setUint16(6, 20, true); c.setUint16(8, 0x0800, true);
      c.setUint32(16, crc, true); c.setUint32(20, data.length, true); c.setUint32(24, data.length, true); c.setUint16(28, name.length, true); c.setUint32(42, off, true);
      central.push(c.buffer, name);
      off += 30 + name.length + data.length;
    }
    const size = central.reduce((s, x) => s + (x.byteLength || x.length), 0);
    const e = new DataView(new ArrayBuffer(22));
    e.setUint32(0, 0x06054b50, true); e.setUint16(8, files.length, true); e.setUint16(10, files.length, true); e.setUint32(12, size, true); e.setUint32(16, off, true);
    return new Blob(out.concat(central, [e.buffer]), { type: 'application/zip' });
  }
  const fileName = (s) => String(s).replace(/[\\/:*?"<>|\u0000-\u001f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 120);
  function save(blob, name) {
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name;
    document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 60000);
  }

  /** One PDF per student ("Name - CODE.pdf"); several are put in a .zip. onStep(done, total). */
  async function zipAll(content, onStep) {
    await preload(content);
    const css = await inlineCss();
    const host = hostBox(), files = [];
    try {
      for (let i = 0; i < content.papers.length; i++) {
        const p = content.papers[i];
        onStep && onStep(i, content.papers.length);
        const pages = content.scored === 'summary' ? summaryPages(content, p, host) : layout(content, p, host);
        const jpegs = [];
        for (const pg of pages) jpegs.push(await pageJpeg(pg, css));
        const tag = content.scored === 'summary' ? ' - scored answers' : content.scored ? ' - scored paper' : '';
        files.push({ name: fileName(p.name + ' - ' + p.code + tag) + '.pdf', blob: pdfOf(jpegs, content.exam.title + ' - ' + p.name + ' - ' + p.code + tag) });
      }
    } finally { host.remove(); }
    onStep && onStep(content.papers.length, content.papers.length);
    const base = fileName(content.exam.title + ' - ' + (content.exam.section || content.exam.className));
    if (files.length === 1) save(files[0].blob, files[0].name);
    else save(await zipOf(files), base + (content.scored === 'summary' ? ' - scored answers.zip' : content.scored ? ' - scored papers.zip' : ' - papers.zip'));
    return files.length;
  }

  /** The class list with codes (print), for checking the papers in the room. */
  function printClassList(content) {
    const ex = content.exam;
    const w = window.open('', '_blank');
    if (!w) throw new Error('The browser blocked the new window. Allow pop-ups for this site and try again.');
    w.document.write(`<!doctype html><html><head><meta charset="utf-8"><title>${esc(ex.title)} — class list</title><style>@page{size:8.5in 13in;margin:0}body{margin:0}${CSS}</style></head><body>
      <div class="ewl"><h1>${esc(ex.title)} — class list</h1><div>${esc(ex.className)}${ex.section ? ' — ' + esc(ex.section) : ''} · ${esc(ex.teacher)}${ex.date ? ' · ' + esc(new Date(ex.date).toLocaleDateString()) : ''}</div>
      <p style="margin:8px 0 0">Give each student the paper with their name and code. When they key in their answers, they write the receipt code on their paper and here.</p>
      <table><thead><tr><th>No.</th><th>Name</th><th>ID number</th><th>Paper code</th>${content.papers.some((p) => p.set) ? '<th>Set</th>' : ''}<th>Signature</th><th>Receipt code</th></tr></thead><tbody>
      ${content.papers.map((p, i) => `<tr><td>${i + 1}</td><td>${esc(String(p.name || "").toUpperCase())}</td><td>${esc(p.studentNo)}</td><td class="pp-c">${esc(p.code)}</td>${content.papers.some((q) => q.set) ? '<td class="pp-set">' + esc(p.set) + '</td>' : ''}<td style="width:140px"></td><td style="width:100px"></td></tr>`).join('')}
      </tbody></table></div></body></html>`);
    w.document.close();
    setTimeout(() => w.print(), 400);
  }

  /** Answer keys per set (Set A, B, C…), numbered as on the papers, for checking by hand. Teacher only. */
  function printKeys(r) {
    const w = window.open('', '_blank');
    if (!w) throw new Error('The browser blocked the new window. Allow pop-ups for this site and try again.');
    const sets = r.sets.map((st) => {
      const P = EWQ.partsOf(st.items, r.exam.parts);
      const rows = st.items.map((q, i) => {
        const head = P && P.list[P.at[i].group].first === i ? `<tr><th colspan="3">${esc(P.list[P.at[i].group].title)}</th></tr>` : '';
        const pts = q.blankPoints ? q.blankPoints.join(' + ') + ' = ' + q.points : q.points;
        return head + `<tr><td style="width:40px">${P ? P.at[i].n : i + 1}</td><td>${esc(q.answer)}</td><td style="width:90px">${esc(pts)}${q.bonus ? ' bonus' : ''}</td></tr>`;
      }).join('');
      return `<div class="ewl pp-keyset"><h1>${esc(r.exam.title)} — answer key, Set ${esc(st.label)}</h1>
        <div>${esc(r.exam.className)}${r.exam.section ? ' — ' + esc(r.exam.section) : ''} · ${st.papers} paper${st.papers === 1 ? '' : 's'} of Set ${esc(st.label)} in this class · keep this sheet away from students</div>
        <table><thead><tr><th>No.</th><th>Answer</th><th>Points</th></tr></thead><tbody>${rows}</tbody></table></div>`;
    }).join('');
    w.document.write(`<!doctype html><html><head><meta charset="utf-8"><title>${esc(r.exam.title)} — answer keys</title><style>@page{size:8.5in 13in;margin:0}body{margin:0}${CSS}</style></head><body>${sets}</body></html>`);
    w.document.close();
    setTimeout(() => w.print(), 400);
  }

  window.EWPaper = { printAll, zipAll, printClassList, printKeys, layout, summaryPages, _pdfOf: pdfOf, _zipOf: zipOf };
}());
