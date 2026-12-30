'use strict';
/**
 * Reads the answers on photos or scans of a printed paper with Google Gemini (key: GEMINI_API_KEY in the server's .env).
 * The AI only copies what the student wrote; a person always checks the answers before they are submitted.
 * Used by the key-in page (src/routes/papers.js): "Scan my paper" (student) and "Key in from photos" (teacher).
 */
const { getSettings, saveSettings } = require('./settings');

const URL = 'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions';
const MODELS_URL = 'https://generativelanguage.googleapis.com/v1beta/openai/models';
const DEFAULT_MODEL = 'gemini-3.5-flash';
const TIMEOUT_MS = Number(process.env.AI_TIMEOUT_MS || 120000);
const ROMAN = ['I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII', 'IX', 'X'];

let mock = null; // tests: (kind, { items, images }) => reply object
const setMock = (fn) => { mock = fn; };
const configured = () => !!mock || !!process.env.GEMINI_API_KEY;
let lastError = null; // { at, message } (shown to the admin)

class ReadError extends Error {}

/** Numbers as printed on the paper: "Part II No. 3" (numbering restarts in each part), or "No. 3". */
function labels(items, parts) {
  const hasParts = Array.isArray(parts) && parts.length && items.some((q) => typeof q.part === 'number');
  if (!hasParts) return items.map((q, i) => 'No. ' + (i + 1));
  let prev = null, n = 0, groups = 0, short = '';
  return items.map((q) => {
    const p = typeof q.part === 'number' ? q.part : parts.length - 1;
    if (p !== prev) {
      prev = p; n = 0; groups++;
      const title = (parts[p] && parts[p].title) || 'Part ' + ROMAN[groups - 1];
      const m = /^\s*((?:part|section|test|set)\s+[A-Za-z0-9]{1,5})\b/i.exec(title);
      short = m ? m[1] : title;
    }
    n++;
    return short + ' No. ' + n;
  });
}
const blanksOf = (q) => (q.type === 'FIB' ? (String(q.text).match(/_{3,}/g) || []).length : 0);
const clip = (s, n) => { s = String(s || '').replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n) + '…' : s; };

/** The model to use (saved in the settings once a better one is found). */
async function model() { return (await getSettings()).paperReadModel || DEFAULT_MODEL; }

/** Picks a current Gemini "flash" model (not lite: handwriting needs the better one) after the saved one stopped working. */
async function findModel(failed) {
  try {
    const res = await fetch(MODELS_URL, { headers: { Authorization: 'Bearer ' + process.env.GEMINI_API_KEY } });
    if (!res.ok) return null;
    const j = await res.json();
    const ids = (j.data || j.models || []).map((m) => String(m.id || m.name || '').replace(/^models\//, ''))
      .filter((id) => /^gemini-\d/.test(id) && /flash/.test(id) && !/(image|tts|audio|live|embed|thinking)/.test(id) && id !== failed);
    const v = (id) => Number((/(\d+(?:\.\d+)?)/.exec(id) || [])[1] || 0);
    ids.sort((a, b) => (v(b) * 10 - (/lite/.test(b) ? 2 : 0) - (/preview|exp/.test(b) ? 5 : 0)) - (v(a) * 10 - (/lite/.test(a) ? 2 : 0) - (/preview|exp/.test(a) ? 5 : 0)));
    if (!ids[0]) return null;
    await saveSettings({ paperReadModel: ids[0] });
    console.log('Paper reader: model ' + failed + ' is not available; switched to ' + ids[0]);
    return ids[0];
  } catch (e) { return null; }
}

/** One request to Gemini; returns the JSON object of its reply. */
async function ask(system, content, maxTokens) {
  if (!process.env.GEMINI_API_KEY) throw new ReadError('Reading papers from photos is not set up on this site yet (no Gemini key on the server).');
  let m = await model(), think = true, switched = false;
  for (let tries = 0; tries < 3; tries++) {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), TIMEOUT_MS);
    let res, text;
    try {
      res = await fetch(URL, { method: 'POST', signal: ctl.signal, headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + process.env.GEMINI_API_KEY },
        // newer models "think" first, which counts against max_tokens: ask for brief thinking and leave room for the answer
        body: JSON.stringify(Object.assign({ model: m, temperature: 0, max_tokens: maxTokens + (think ? 4000 : 0), response_format: { type: 'json_object' },
          messages: [{ role: 'system', content: system }, { role: 'user', content }] }, think ? { reasoning_effort: 'low' } : {})) });
      text = await res.text();
    } catch (e) {
      throw note(new ReadError(e.name === 'AbortError' ? 'The reader took too long. Try again with fewer pages at a time.' : 'Could not reach the reader: ' + e.message));
    } finally { clearTimeout(timer); }
    if (!res.ok) {
      let msg = text.slice(0, 300);
      try { const j = JSON.parse(text); const e = Array.isArray(j) ? j[0] && j[0].error : j.error; msg = (e && (e.message || e)) || msg; } catch (e) { /* not JSON */ }
      msg = String(msg);
      if (think && res.status === 400 && /reasoning|thinking/i.test(msg)) { think = false; continue; }
      if (!switched && [400, 403, 404, 410].includes(res.status) && /model/i.test(msg) && /(not found|no longer|deprecat|not available|unavailable|not supported|retired|unknown)/i.test(msg)) {
        const next = await findModel(m);
        switched = true;
        if (next && next !== m) { m = next; continue; }
      }
      if (res.status === 429) {
        // Google's free plan: a few requests per minute and a number per day (the day starts again at midnight Pacific time)
        const daily = /per ?day|daily/i.test(text);
        const e = new ReadError(daily ? 'Google\'s free daily limit for reading papers has been reached. It starts again tomorrow (around 3 or 4 pm Philippine time). Until then, type the answers or use the CSV.'
          : 'Google\'s free limit per minute was reached. Wait a minute and try again.');
        e.limit = daily ? 'day' : 'minute';
        throw note(e);
      }
      throw note(new ReadError('The reader could not read these photos (' + res.status + ': ' + msg.slice(0, 200) + ').'));
    }
    let content2;
    try { const d = JSON.parse(text); content2 = d.choices[0].message.content; } catch (e) { throw note(new ReadError('The reader\'s answer was not readable. Try again.')); }
    const s = String(content2 || ''), a = s.indexOf('{'), b = s.lastIndexOf('}');
    try { return JSON.parse(s.slice(a, b + 1)); } catch (e) { throw note(new ReadError('The reader\'s answer was not readable. Try again.')); }
  }
  throw note(new ReadError('No reader model is available right now. Try again later.'));
}
function note(e) { lastError = { at: new Date(), message: e.message }; console.error('Paper reader:', e.message); return e; }

const imagePart = (dataUrl) => ({ type: 'image_url', image_url: { url: dataUrl } });

/** The paper code printed on one page (cover or question page): "XXXX-XXXX", or '' if none is readable. */
async function readCode(image) {
  const reply = mock ? await mock('code', { images: [image] }) : await ask(
    'You read printed text on photos or scans of exam papers. Answer with JSON only.',
    [{ type: 'text', text: 'This is one page of a printed exam paper. Every page shows the student\'s paper code: 8 letters and digits written as XXXX-XXXX (for example K7MQ-3XPD), '
      + 'at the top of the page or in a box on the first page. Reply with {"code": "XXXX-XXXX", "name": "the student name printed on the page"}. Use "" for anything you cannot read.' }, imagePart(image)], 200);
  return { code: String((reply && reply.code) || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8), name: clip(reply && reply.name, 120) };
}

/**
 * The answers written on the pages of one paper. items: the paper's questions in its order (publicQuestion form, with part,
 * choices and their keys); parts: the exam's parts. Returns { answers: { questionId: value as the key-in page stores it }, read, total }.
 */
async function readAnswers(items, parts, images, { essays } = {}) {
  const lab = labels(items, parts);
  const asked = [];
  const lines = items.map((q, i) => {
    const ref = 'q' + (i + 1), nb = blanksOf(q);
    let what;
    if (q.type === 'MC') what = 'multiple choice: the letter of the chosen answer (' + q.choices.map((c, k) => String.fromCharCode(65 + k)).join(', ') + ')';
    else if (q.type === 'TF') what = 'true or false: "T" or "F"';
    else if (nb > 1) what = 'problem with ' + nb + ' answer boxes: a list of ' + nb + ' answers in order';
    else if (q.type === 'FIB') what = 'fill in the blank: the answer written on its line';
    else if (essays) what = 'essay: copy the text the student wrote, word for word';
    else return null;
    asked.push({ ref, q, nb });
    return ref + ' | ' + lab[i] + ' | ' + what + ' | question: ' + clip(q.text, 140);
  }).filter(Boolean);
  if (!asked.length) return { answers: {}, read: 0, total: 0 };
  const prompt = 'These are photos or scans of the pages of ONE student\'s printed exam paper, answered by hand. Copy the answers the student WROTE for these questions:\n'
    + lines.join('\n') + '\n\nRules:\n- Copy exactly what is written; never solve a question or correct the student. Keep numbers, units and signs as written.\n'
    + '- Multiple choice and true/false answers are written on the line to the LEFT of the question number. Problem answers are in the boxes after each label.\n'
    + '- If an answer is blank, fully crossed out, or you cannot read it, use null (do not guess).\n'
    + '- Math: write it as plain text, e.g. 3.2 x 10^-3, sqrt(2), 1/2.\n'
    + 'Reply with JSON only: {"answers": {"q1": "B", "q2": "T", "q3": "12.5 V", "q4": ["4 A", null, "10"]}} with every ref listed above.';
  const reply = mock ? await mock('answers', { items, images, refs: asked.map((a) => a.ref) })
    : await ask('You copy handwritten answers from photos of exam papers into JSON, exactly as written. You never solve the questions.', [{ type: 'text', text: prompt }, ...images.map(imagePart)], 1500 + asked.length * 60);
  const got = (reply && reply.answers && typeof reply.answers === 'object') ? reply.answers : {};
  return toAnswers(items, (q, i) => got['q' + (i + 1)], { essays });
}

/**
 * Turns written answers (valueAt(question, index): a letter, T/F, text, or a list / "a ; b ; c" for several blanks) into
 * answers as the key-in page stores them. Used for the AI's reading and for a CSV of answers typed by the teacher.
 */
function toAnswers(items, valueAt, { essays } = {}) {
  const answers = {};
  let read = 0, total = 0;
  const txt = (v) => (v === null || v === undefined ? '' : String(Array.isArray(v) ? v.join(' ') : v).trim().slice(0, 2000));
  items.forEach((q, i) => {
    const nb = blanksOf(q);
    if (q.type === 'ESSAY' && !essays) return;
    total++;
    const v = valueAt(q, i);
    if (q.type === 'MC') {
      const L = txt(v).toUpperCase().replace(/[^A-Z]/g, '');
      const c = L.length === 1 && q.choices[L.charCodeAt(0) - 65];
      if (c) { answers[q.id] = c.key; read++; }
    } else if (q.type === 'TF') {
      const t = txt(v).toUpperCase();
      if (/^(T|TRUE|TAMA)\.?$/.test(t)) { answers[q.id] = 'TRUE'; read++; } else if (/^(F|FALSE|MALI)\.?$/.test(t)) { answers[q.id] = 'FALSE'; read++; }
    } else if (nb > 1) {
      const list = (Array.isArray(v) ? v : typeof v === 'string' && v.includes(';') ? v.split(';') : [v]).map(txt);
      // "a) 202; b) 0.17; d) 5": take the labels off and put each answer under its own letter (a missing one stays empty)
      const LBL = /^\(?([a-z])\s*[).:]\s*/i;
      const labelled = list.filter(Boolean).length > 0 && list.filter(Boolean).every((x) => LBL.test(x));
      const arr = Array(nb).fill('');
      if (labelled) list.filter(Boolean).forEach((x) => { const k = LBL.exec(x)[1].toLowerCase().charCodeAt(0) - 97; if (k >= 0 && k < nb && !arr[k]) arr[k] = x.replace(LBL, '').trim(); });
      else list.slice(0, nb).forEach((x, k) => { arr[k] = x.replace(LBL, '').trim(); });
      if (arr.some(Boolean)) { answers[q.id] = JSON.stringify(arr); read++; }
    } else {
      const t = txt(v);
      if (t) { answers[q.id] = t; read++; }
    }
  });
  return { answers, read, total };
}

module.exports = { configured, readCode, readAnswers, toAnswers, labels, setMock, ReadError, lastError: () => lastError };
