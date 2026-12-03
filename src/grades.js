// Grade sheet (class record) for one class: categories with weights, items with CO/ILO codes and a number of items,
// typed scores and scores taken from Exam Wizard exams, then weighted points, total, equivalent grade, promotion and the
// CQI block (passing score per item, number / % of students passed, CO attainment, grade distribution).
// Modelled on the teacher's own Excel class record (MAIN FORMAT sheet).

const num = (v, d) => { const n = Number(v); return Number.isFinite(n) ? n : d; };
const txt = (v, max) => String(v === undefined || v === null ? '' : v).trim().slice(0, max || 60);
const round2 = (x) => Math.round(x * 100) / 100;

/** The equivalent-grade table from the MAIN FORMAT sheet (total weighted points ≥ min → grade). */
const DEFAULT_SCALE = [
  { min: 96.72, grade: '1.0' }, { min: 93.38, grade: '1.25' }, { min: 90.04, grade: '1.5' }, { min: 86.7, grade: '1.75' },
  { min: 83.36, grade: '2.0' }, { min: 80.02, grade: '2.25' }, { min: 76.68, grade: '2.5' }, { min: 73.34, grade: '2.75' },
  { min: 70, grade: '3.0' },
];

let idSeq = 0;
const newId = (p) => p + Date.now().toString(36) + (idSeq++).toString(36);

/** A starting setup like MAIN FORMAT: Quizzes 5%, Problem Sets 5%, Case Study 10%, Major Exams 80% (no items yet). */
function defaultConfig() {
  return {
    categories: [
      { id: 'cq', name: 'Quizzes', weight: 5, items: [] },
      { id: 'cp', name: 'Problem Sets', weight: 5, items: [] },
      { id: 'cc', name: 'Case Study', weight: 10, items: [] },
      { id: 'ce', name: 'Major Exams', weight: 80, items: [] },
    ],
    scale: DEFAULT_SCALE.map((s) => Object.assign({}, s)),
    failGrade: '5.0',
    incMin: 65,       // total ≥ incMin but below the lowest grade's min → INC
    passingPct: 70,   // CQI: an item counts as passed at this % of its number of items
  };
}

/** Cleans a setup sent by the browser. Unknown or broken parts are dropped, so a bad save can't break the sheet. */
function normalizeConfig(raw) {
  const c = raw && typeof raw === 'object' ? raw : {};
  const seen = new Set();
  const uid = (v, p) => { let id = txt(v, 40).replace(/[^\w-]/g, ''); if (!id || seen.has(id)) id = newId(p); seen.add(id); return id; };
  const categories = (Array.isArray(c.categories) ? c.categories : []).slice(0, 12).map((cat) => ({
    id: uid(cat && cat.id, 'c'),
    name: txt(cat && cat.name, 60) || 'Category',
    weight: Math.max(0, Math.min(100, num(cat && cat.weight, 0))),
    items: (Array.isArray(cat && cat.items) ? cat.items : []).slice(0, 40).map((it) => ({
      id: uid(it && it.id, 'i'),
      code: txt(it && it.code, 20) || 'Item',
      co: txt(it && it.co, 20),
      ilo: txt(it && it.ilo, 20),
      max: Math.max(0, Math.min(100000, num(it && it.max, 10))),
      examId: it && /^[0-9a-f-]{36}$/i.test(String(it.examId || '')) ? String(it.examId).toLowerCase() : null,
    })),
  }));
  let scale = (Array.isArray(c.scale) ? c.scale : []).slice(0, 20)
    .map((s) => ({ min: Math.max(0, Math.min(100, num(s && s.min, NaN))), grade: txt(s && s.grade, 8) }))
    .filter((s) => Number.isFinite(s.min) && s.grade)
    .sort((a, b) => b.min - a.min);
  if (!scale.length) scale = DEFAULT_SCALE.map((s) => Object.assign({}, s));
  return {
    categories: categories.length ? categories : defaultConfig().categories,
    scale,
    failGrade: txt(c.failGrade, 8) || '5.0',
    incMin: Math.max(0, Math.min(100, num(c.incMin, 65))),
    passingPct: Math.max(0, Math.min(100, num(c.passingPct, 70))),
  };
}

/** Equivalent grade and promotion for a total (0–100), from the setup's table. */
function equivalent(cfg, total) {
  if (total === null) return { grade: '', promotion: '' };
  for (const s of cfg.scale) if (total >= s.min) return { grade: s.grade, promotion: 'PASSED' };
  if (cfg.incMin > 0 && total >= cfg.incMin) return { grade: 'INC', promotion: 'INC' };
  return { grade: cfg.failGrade, promotion: 'FAILED' };
}

/**
 * Works out the sheet.
 * students: [{ id, ... }]; scores: { studentId: { itemId: number } } (typed and exam scores together).
 * Returns { rows: { studentId: { cats: { catId: { total, max, weighted } }, total, grade, promotion } }, cqi }.
 */
function compute(cfg, students, scores) {
  const rows = {};
  students.forEach((s) => {
    const sc = scores[s.id] || {};
    const cats = {};
    let total = 0, any = false;
    cfg.categories.forEach((cat) => {
      let t = 0, m = 0, has = false;
      cat.items.forEach((it) => { m += it.max; const v = sc[it.id]; if (typeof v === 'number') { t += v; has = true; } });
      const weighted = m > 0 ? (t / m) * 100 * (cat.weight / 100) : 0;
      cats[cat.id] = { total: round2(t), max: m, weighted: round2(weighted), has };
      if (has) any = true;
      total += weighted;
    });
    const tot = any ? round2(total) : null;
    rows[s.id] = Object.assign({ cats, total: tot }, equivalent(cfg, tot));
  });
  // CQI: per item, students at or above the passing score; CO attainment = average % passed of that CO's items in a
  // category, then weighted by the category weights (like "OVER-ALL COURSE OUTCOMES ATTAINMENT").
  const n = students.length;
  const items = {};
  cfg.categories.forEach((cat) => cat.items.forEach((it) => {
    const pass = it.max * cfg.passingPct / 100;
    const passed = students.filter((s) => { const v = (scores[s.id] || {})[it.id]; return typeof v === 'number' && v >= pass - 1e-9; }).length;
    items[it.id] = { passingScore: round2(pass), passed, pctPassed: n ? round2((passed / n) * 100) : 0 };
  }));
  const cos = [...new Set(cfg.categories.flatMap((cat) => cat.items.map((it) => it.co)).filter(Boolean))];
  const coAttainment = cos.map((co) => {
    let sum = 0, wsum = 0;
    const byCat = cfg.categories.map((cat) => {
      const its = cat.items.filter((it) => it.co === co);
      if (!its.length) return null;
      const avg = its.reduce((a, it) => a + items[it.id].pctPassed, 0) / its.length;
      sum += avg * cat.weight; wsum += cat.weight;
      return { catId: cat.id, avg: round2(avg) };
    }).filter(Boolean);
    return { co, byCategory: byCat, attainment: wsum ? round2(sum / wsum) : 0 };
  });
  const grades = cfg.scale.map((s) => s.grade).concat(['INC', cfg.failGrade]);
  const distribution = grades.map((g) => {
    const count = Object.values(rows).filter((r) => r.grade === g).length;
    return { grade: g, count, pct: n ? round2((count / n) * 100) : 0 };
  });
  return { rows, cqi: { students: n, items, coAttainment, distribution, inc: Object.values(rows).filter((r) => r.promotion === 'INC').length } };
}

module.exports = { defaultConfig, normalizeConfig, compute, equivalent, DEFAULT_SCALE };
