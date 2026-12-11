/* Exam Wizard: how question text is shown.
 * - Math between dollar signs is drawn with KaTeX: $V_S$, $10^{-3}$, $\Omega$, $\sqrt{3}$, $\frac{P}{\sqrt{3}V}$.
 *   Write \$ for a plain dollar sign. "$5 and $10" stays as plain text (a $ followed by a space or a digit after the closing $ is not math).
 * - A fill-in-the-blank question with several blanks is shown as the explanation on top and one answer line per blank:
 *   a) $V_S$ = [box] kV, b) $I_S$ = [box] A … The label and the unit are taken from the words around each blank.
 * Used by the exam page, the preview, the offline exam and the teacher pages (window.EWQ).
 */
(function () {
  'use strict';
  // \$ (a plain dollar), or $…$ that doesn't start or end with a space and isn't followed by a digit
  const MATH = /\\\$|\$(?=[^\s$])((?:\\.|[^$\\\n])*?(?:\\.|[^\s\\$]))\$(?!\d)/g; // the last character may be escaped: $100\%$
  const BLANK = /_{3,}/;

  const SKIP = { INPUT: 1, TEXTAREA: 1, SCRIPT: 1, STYLE: 1, SELECT: 1, OPTION: 1, CODE: 1 };

  /** True when the text has math in it. */
  function hasMath(s) { s = autoMath(String(s || '')); MATH.lastIndex = 0; let m; while ((m = MATH.exec(s))) if (m[0] !== '\\$') return true; return false; }

  // Plain-text math typed without dollar signs: V_R, I_sc, V_{RMS}, θ_1 → subscripts; 10^-3, x^2, m^{3} → powers.
  // Only short pieces that start a word, so ordinary words (file_name) and the blanks (____) are left alone.
  const AUTO_SUB = /(?<![\p{L}\p{N}_\\$])(\p{L}{1,2})_(\{[^{}$]{1,16}\}|[\p{L}\p{N}]{1,4})(?:\^(\{[^{}$]{1,12}\}|[-−]?\d{1,3}|\p{L}))?(?![\p{L}\p{N}_])/gu;
  const AUTO_POW = /(?<![\p{L}\p{N}_\\$.])(\p{L}{1,2}|\d+(?:\.\d+)?)\^(\{[^{}$]{1,12}\}|[-−]?\d{1,3}|\p{L})(?![\p{L}\p{N}_])/gu;
  const brace = (x) => (x.startsWith('{') ? x : '{' + x.replace('−', '-') + '}');
  function autoMath(s) {
    if (!/[_^]/.test(s)) return s;
    // only outside $…$ pieces
    let out = '', last = 0, m;
    MATH.lastIndex = 0;
    const conv = (t) => t
      .replace(AUTO_SUB, (all, base, sub, pow) => '$' + base + '_' + brace(sub) + (pow ? '^' + brace(pow) : '') + '$')
      .replace(AUTO_POW, (all, base, pow) => '$' + base + '^' + brace(pow) + '$');
    while ((m = MATH.exec(s))) { out += conv(s.slice(last, m.index)) + m[0]; last = m.index + m[0].length; }
    return out + conv(s.slice(last));
  }

  /** Draws the math in the text of an element (and everything inside it). Safe to call more than once. */
  function render(root) {
    if (!root || !/[$_^]/.test(String(root.textContent || ''))) return root;
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
      acceptNode(n) {
        if (!/[$_^]/.test(n.nodeValue)) return NodeFilter.FILTER_REJECT;
        for (let p = n.parentNode; p && p !== root.parentNode; p = p.parentNode) {
          if (SKIP[p.nodeName] || (p.classList && (p.classList.contains('katex') || p.classList.contains('no-math')))) return NodeFilter.FILTER_REJECT;
        }
        return NodeFilter.FILTER_ACCEPT;
      },
    });
    const nodes = [];
    while (walker.nextNode()) nodes.push(walker.currentNode);
    nodes.forEach((n) => {
      const s = autoMath(n.nodeValue), frag = document.createDocumentFragment();
      let last = 0, changed = false, m;
      MATH.lastIndex = 0;
      while ((m = MATH.exec(s))) {
        if (m.index > last) frag.appendChild(document.createTextNode(s.slice(last, m.index)));
        if (m[0] === '\\$') frag.appendChild(document.createTextNode('$'));
        else frag.appendChild(mathEl(m[1]));
        last = m.index + m[0].length; changed = true;
      }
      if (!changed) return;
      if (last < s.length) frag.appendChild(document.createTextNode(s.slice(last)));
      n.parentNode.replaceChild(frag, n);
    });
    return root;
  }

  function mathEl(tex) {
    const span = document.createElement('span');
    span.className = 'math';
    if (window.katex) {
      try { window.katex.render(tex, span, { throwOnError: false, strict: 'ignore', output: 'html' }); span.setAttribute('aria-label', tex); return span; }
      catch (e) { /* fall through: show the text */ }
    }
    span.textContent = '$' + tex + '$';
    return span;
  }

  /** Puts plain text in an element and draws its math. */
  function setText(el, text) { el.textContent = text == null ? '' : String(text); return render(el); }

  // ── Answer lines for several blanks ──

  /** Same text with the math hidden (same length), so commas or brackets inside math don't count as separators. */
  function mask(s) {
    MATH.lastIndex = 0;
    return s.replace(MATH, (m) => (m === '\\$' ? m : '\u0001'.repeat(m.length)));
  }
  const ENUM_AT_START = /^\s*\(?\s*([a-z]|i{1,3}|iv|vi{0,3}|ix|x|\d{1,2})\s*\)\s*/i;
  // what can come right before a label: (a)  a)  ;  :  ,  a new line  a sentence end  "and"
  const SEP = /\(\s*(?:[a-h]|i{1,3}|iv|vi{0,3}|ix|x|\d{1,2})\s*\)|(?<![a-z0-9])\(\s*[j-z]\s*\)|(?:^|(?<=\s))(?:[a-z]|\d{1,2})\)|;|:(?=\s|$)|,(?=\s)|\n|[.?!](?=\s)|\band\b|\bthen\b/gi;
  const isEnum = (t) => /\)\s*$/.test(t);

  /** Where the label of a blank starts in the text before it: { cut, start } (cut = end of the text before the label). */
  function labelStart(raw) {
    const s = mask(raw);
    let best = null, trailing = null, m;
    SEP.lastIndex = 0;
    while ((m = SEP.exec(s))) {
      if (m[0] === '') { SEP.lastIndex++; continue; }
      const enumerator = isEnum(m[0]);
      const start = enumerator ? m.index : m.index + m[0].length;
      if (enumerator || raw.slice(start).trim()) best = { cut: m.index, start };
      else if (!trailing) trailing = { cut: m.index, start: raw.length };
    }
    if (best) return best;
    // no separator: "… V = ____ kV I = ____" → the label is the word before "="
    const eq = /(\S+\s*=\s*)$/.exec(s);
    if (eq && eq.index > 0) return { cut: eq.index, start: eq.index };
    // "____ % at unity pf and ____ % at 0.85 pf": the text up to "and" belongs to the first blank
    if (trailing && trailing.cut > 0) return trailing;
    return { cut: 0, start: 0 };
  }

  /**
   * Splits a fill-in-the-blank question with several blanks into an explanation and one line per blank.
   * Returns null when there are fewer than two blanks.
   * { stem, lines: [{ tag: 'a)', label: '$V_S$ =', unit: 'kV' }], tail }
   */
  function blankLines(text) {
    const parts = String(text || '').split(/_{3,}/);
    if (parts.length < 3) return null;
    const n = parts.length - 1, lines = [];
    // Each piece of text between two blanks is: [unit of the blank before] [lead: text for the next part] [label of the next blank]
    const first = labelAndLead(parts[0], true);
    let pend = first;
    let tail = '';
    for (let k = 0; k < n; k++) {
      const after = parts[k + 1];
      let unit = '', next = null;
      if (k < n - 1) {
        const u = unitOf(after);
        unit = u.unit;
        next = labelAndLead(after.slice(u.end), false);
      } else {
        const m = /[;,\n]|[.?!](?=\s|$)/.exec(mask(after));
        unit = m ? after.slice(0, m.index) : after;
        tail = m ? after.slice(m.index + m[0].length) : '';
        if (unit.trim().length > 24) { tail = after.replace(/^\s*[.,;]?\s*/, ''); unit = ''; }
      }
      unit = unit.replace(/(\s*(\band\b|,|;|then))+\s*$/i, '').trim();
      lines.push({ tag: pend.tag, lead: pend.lead, label: pend.label, unit });
      pend = next;
    }
    // a blank without its own letter belongs to the part above it ("(a) minimum = ____ V; maximum = ____ V");
    // when no letters are written at all, the lines are lettered a), b), c) …
    const written = lines.some((l) => l.tag);
    lines.forEach((l, k) => { if (!l.tag) l.tag = written ? '' : String.fromCharCode(97 + (k % 26)) + ')'; });
    return { stem: first.stem, lines, tail: tail.trim() };
  }

  /** The unit right after a blank: the short text up to the first separator ("kV", "Ω", "% at unity pf"). */
  function unitOf(seg) {
    const ms = mask(seg);
    let m; SEP.lastIndex = 0;
    while ((m = SEP.exec(ms))) {
      if (m[0] === '') { SEP.lastIndex++; continue; }
      const u = seg.slice(0, m.index);
      if (u.trim().length > 24) return { unit: '', end: 0 };
      return { unit: u, end: isEnum(m[0]) ? m.index : m.index + m[0].length };
    }
    // no separator: "… kV I = ____" → the label is the word before "="
    const eq = /(\S+\s*=\s*)$/.exec(ms);
    if (eq && eq.index > 0) return { unit: seg.slice(0, eq.index), end: eq.index };
    return seg.trim().length <= 24 ? { unit: seg, end: seg.length } : { unit: '', end: 0 };
  }

  /**
   * The text before a blank (after the previous unit): the label (the clause the blank is in), the lead (more text for
   * this part, shown on its own line above: "For a load resistance of 21 Ω:"), the tag ("(b)") if one is written,
   * and for the first blank the explanation before it all (stem).
   */
  function labelAndLead(raw, isFirst) {
    const ms = mask(raw);
    let best = null, m;
    SEP.lastIndex = 0;
    while ((m = SEP.exec(ms))) {
      if (m[0] === '') { SEP.lastIndex++; continue; }
      const en = isEnum(m[0]);
      const start = en ? m.index : m.index + m[0].length;
      if (en || raw.slice(start).trim()) best = { at: m.index, end: m.index + m[0].length, start, en };
    }
    let label, before;
    if (best) { label = raw.slice(best.start); before = raw.slice(0, best.en ? best.at : best.end); }
    else {
      // first blank, no separator: "The load draws V = ____" → explanation "The load draws", label "V ="
      const eq = isFirst ? /(\S+\s*=\s*)$/.exec(ms) : null;
      if (eq && eq.index > 0) { label = raw.slice(eq.index); before = raw.slice(0, eq.index); } else { label = raw; before = ''; }
    }
    label = label.trim();
    let tag = null;
    const lm = ENUM_AT_START.exec(label);
    if (lm) { tag = lm[1].toLowerCase() + ')'; label = label.slice(lm[0].length).trim(); }
    // a written "(b)" in the text before the label starts this part
    let stem = '', lead = before;
    const bm = mask(before);
    const er = /\(\s*([a-h]|i{1,3}|iv|vi{0,3}|ix|x|\d{1,2})\s*\)|(?:^|(?<=\s))([a-h]|\d{1,2})\)/gi;
    // only a tag that starts a part counts: at the start, or after a sentence end, ":" or ";" or a new line.
    // "(c) With R_adj from (b), …" → c); the "(b)" is a reference to part (b), not a new part
    let e, lastE = null;
    while ((e = er.exec(bm))) { if (/(^|[.;:?!\n])\s*$/.test(bm.slice(0, e.index))) lastE = e; }
    if (lastE && !tag) {
      tag = (lastE[1] || lastE[2]).toLowerCase() + ')';
      stem = before.slice(0, lastE.index); lead = before.slice(lastE.index + lastE[0].length);
    } else if (isFirst) { stem = before; lead = ''; }
    const tidy = (x) => x.trim().replace(/^(?:[,;:]|\band\b|\bthen\b|\s)+/i, '').replace(/(?:[,;]|\band\b|\bthen\b|\s)+$/i, '').trim();
    return { stem: tidy(stem), lead: tidy(lead), label, tag };
  }

  /**
   * The answer lines for a question with several blanks, ready to put on the page.
   * values: the saved answers (one per blank); onInput(values) is called when the student types.
   * Returns { stem, el, inputs } or null.
   */
  function blankLinesEl(text, values, onInput, opts) {
    const b = blankLines(text);
    if (!b) return null;
    const o = opts || {};
    const box = document.createElement('div');
    box.className = 'blank-lines';
    const inputs = [];
    b.lines.forEach((ln, i) => {
      if (ln.lead) {
        // more text for this part, on its own line (e.g. "For a load resistance of 21 Ω:")
        const lr = document.createElement('div'); lr.className = 'blank-line bl-leadrow';
        const lt = document.createElement('span'); lt.className = 'bl-tag'; lt.textContent = ln.tag;
        const lx = document.createElement('span'); lx.className = 'bl-lead'; setText(lx, ln.lead);
        lr.append(lt, lx); box.appendChild(lr);
      }
      const row = document.createElement('div');
      row.className = 'blank-line';
      const tag = document.createElement('span'); tag.className = 'bl-tag'; tag.textContent = ln.lead ? '' : ln.tag;
      const lab = document.createElement('label'); lab.className = 'bl-label';
      const id = (o.idPrefix || 'bl') + '_' + Math.random().toString(36).slice(2, 8) + '_' + i;
      lab.htmlFor = id; setText(lab, ln.label);
      const inp = document.createElement('input');
      inp.type = 'text'; inp.className = 'blank'; inp.id = id;
      inp.autocomplete = 'off'; inp.spellcheck = false;
      inp.setAttribute('aria-label', 'Answer ' + ln.tag + (ln.label ? ' ' + ln.label.replace(/\$/g, '') : ''));
      inp.value = (values && values[i]) || '';
      if (onInput) inp.addEventListener('input', () => onInput(inputs.map((x) => x.value)));
      inputs.push(inp);
      const u = document.createElement('span'); u.className = 'bl-unit'; setText(u, ln.unit || '');
      if (o.points && o.points[i] !== undefined) { // points per blank (when they are not equal)
        const pt = document.createElement('span'); pt.className = 'bl-pts'; pt.textContent = '(' + o.points[i] + (o.points[i] === 1 ? ' pt)' : ' pts)');
        u.append(u.textContent ? ' ' : '', pt);
      }
      row.append(tag, lab, inp, u); // every line has all four parts (even empty), so the boxes line up
      box.appendChild(row);
    });
    if (b.tail) { const t = document.createElement('p'); t.className = 'bl-tail'; setText(t, b.tail); box.appendChild(t); }
    return { stem: b.stem, el: box, inputs };
  }

  // ── Parts (Part I: multiple choice, Part II: fill in the blank …) ──

  const ROMAN = ['I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII', 'IX', 'X'];
  /**
   * The parts of the questions as given (each question has q.part when the exam has parts), or null.
   * { list: [{ title, short, instructions, count, points, first }], at: [{ group, n }] } — n restarts at 1 in each part.
   */
  function partsOf(questions, parts) {
    if (!Array.isArray(parts) || !parts.length || !(questions || []).some((q) => typeof q.part === 'number')) return null;
    const list = [], at = [];
    questions.forEach((q, i) => {
      const p = typeof q.part === 'number' ? q.part : parts.length - 1;
      let g = list.length && list[list.length - 1].idx === p ? list[list.length - 1] : null;
      if (!g) {
        const title = (parts[p] && parts[p].title) || 'Part ' + ROMAN[list.length];
        const m = /^\s*((?:part|section|test|set)\s+[A-Za-z0-9]{1,5})\b/i.exec(title);
        g = { idx: p, title, short: m ? m[1] : 'Part ' + (ROMAN[list.length] || list.length + 1), instructions: (parts[p] && parts[p].instructions) || '', bonus: !!(parts[p] && parts[p].bonus), count: 0, points: 0, first: i };
        list.push(g);
      }
      g.count++; g.points = Math.round((g.points + (Number(q.points) || 0)) * 100) / 100;
      at.push({ group: list.length - 1, n: g.count });
    });
    return { list, at };
  }

  /** The heading shown above the first question of a part. */
  function partHeadEl(g) {
    const box = document.createElement('div'); box.className = 'part-head';
    const h = document.createElement('h2'); setText(h, g.title);
    const meta = document.createElement('div'); meta.className = 'part-meta';
    meta.textContent = g.count + (g.count === 1 ? ' question' : ' questions') + ' · ' + g.points + (g.bonus ? ' bonus' : '') + (g.points === 1 ? ' point' : ' points') +
      (g.bonus ? ' (extra: added to your score, not to the total)' : '');
    if (g.bonus) box.classList.add('bonus');
    box.append(h, meta);
    if (g.instructions) { const p = document.createElement('p'); p.className = 'part-instr'; setText(p, g.instructions); box.appendChild(p); }
    return box;
  }

  window.EWQ = { render, setText, hasMath, autoMath, blankLines, blankLinesEl, BLANK, partsOf, partHeadEl };
})();
