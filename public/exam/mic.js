/* Microphone clips (optional, per exam). Before the exam: a sound bar and a short "record and play back" test.
 * During the exam: short clips (20 s) up to the exam's total (default 2 minutes, at most 5). The exam is split into
 * equal parts with one clip in each: at a random moment, or earlier when the microphone hears talking or noise for a
 * couple of seconds. Only the loudness is looked at on this device; the clips are sent to the teacher. */
window.ExamMic = (function () {
  'use strict';
  const CLIP_S = 20;
  const LOUD = 0.3;      // sound bar level counted as talking or noise
  let stream = null, ctx = null, analyser = null, buf = null, meter = null, level = 0, heard = false, onLevel = null;
  let plan = null, recorder = null;

  const supported = () => !!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia && window.MediaRecorder && (window.AudioContext || window.webkitAudioContext));

  /** Turns the microphone on (asks for permission) and starts the sound bar. onLvl(level 0..1, heardSomething). */
  async function start(onLvl) {
    onLevel = onLvl || onLevel;
    if (stream && stream.active) return;
    if (!supported()) throw new Error('This browser cannot record sound. Use Google Chrome, Microsoft Edge, Firefox or Safari.');
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true }, video: false });
    } catch (e) {
      throw new Error(e && e.name === 'NotAllowedError'
        ? 'The microphone is blocked. Click the lock or microphone icon in the address bar, allow the microphone, then try again.'
        : e && e.name === 'NotFoundError' ? 'No microphone was found. Connect one (or use a laptop with a built-in microphone) and try again.'
          : 'The microphone could not be turned on (' + ((e && e.message) || 'unknown error') + ').');
    }
    const AC = window.AudioContext || window.webkitAudioContext;
    ctx = new AC();
    analyser = ctx.createAnalyser();
    analyser.fftSize = 1024;
    ctx.createMediaStreamSource(stream).connect(analyser);
    buf = new Float32Array(analyser.fftSize);
    clearInterval(meter);
    meter = setInterval(measure, 100);
  }

  function measure() {
    if (!analyser) return;
    if (ctx.state === 'suspended') ctx.resume().catch(() => {});
    analyser.getFloatTimeDomainData(buf);
    let sum = 0;
    for (let i = 0; i < buf.length; i++) sum += buf[i] * buf[i];
    const rms = Math.sqrt(sum / buf.length);
    level = Math.min(1, Math.sqrt(rms) * 2.2); // quiet room ≈ 0.05–0.1, speaking ≈ 0.3–0.7
    if (level > LOUD) heard = true;
    if (onLevel) onLevel(level, heard);
  }

  const isOn = () => !!(stream && stream.active && stream.getAudioTracks().some((t) => t.readyState === 'live'));

  function pickType() {
    const types = ['audio/webm;codecs=opus', 'audio/ogg;codecs=opus', 'audio/mp4', 'audio/webm'];
    return types.find((t) => MediaRecorder.isTypeSupported && MediaRecorder.isTypeSupported(t)) || '';
  }

  /** Records secs seconds; resolves { blob, secs } (or null). */
  function record(secs) {
    return new Promise((resolve) => {
      if (!isOn()) { resolve(null); return; }
      const type = pickType();
      let rec;
      try { rec = new MediaRecorder(stream, Object.assign({ audioBitsPerSecond: 24000 }, type ? { mimeType: type } : {})); } catch (e) { resolve(null); return; }
      const parts = [], t0 = Date.now();
      rec.ondataavailable = (e) => { if (e.data && e.data.size) parts.push(e.data); };
      rec.onstop = () => { if (recorder === rec) recorder = null; resolve(parts.length ? { blob: new Blob(parts, { type: (rec.mimeType || type || 'audio/webm') }), secs: (Date.now() - t0) / 1000 } : null); };
      rec.onerror = () => resolve(null);
      recorder = rec;
      rec.start();
      setTimeout(() => { if (rec.state !== 'inactive') rec.stop(); }, secs * 1000);
    });
  }

  /** The "test your microphone" button: records a few seconds and plays them back. */
  async function testPlayback(secs) {
    const r = await record(secs || 3);
    if (!r) throw new Error('Nothing was recorded. Check that the microphone is on.');
    const url = URL.createObjectURL(r.blob);
    const a = new Audio(url);
    a.onended = () => URL.revokeObjectURL(url);
    await a.play();
    return a;
  }

  /**
   * During the exam. o: { clips (how many 20-second clips in total), durationMs (expected exam length),
   * send(blob, secs, reason 'RANDOM' | 'SOUND') }.
   */
  function startClips(o) {
    stopClips();
    const n = Math.max(0, Math.floor(o.clips || 0));
    if (!n || !isOn()) return;
    const part = Math.max(60000, (o.durationMs || 3600000) / n);
    const p = { i: 0, partStart: Date.now(), taken: false, busy: false, loudMs: 0, timers: [] };
    plan = p;
    const take = async (reason) => {
      if (plan !== p || p.busy || p.taken) return;
      p.busy = true; p.taken = true;
      const r = await record(CLIP_S);
      p.busy = false;
      if (r && plan === p) o.send(r.blob, r.secs, reason);
    };
    const schedule = () => {
      if (plan !== p || p.i >= n) return;
      p.taken = false;
      const at = p.partStart + 15000 + Math.random() * Math.max(0, part - 15000 - CLIP_S * 1000);
      p.timers.push(setTimeout(() => take('RANDOM'), Math.max(1000, at - Date.now())));
      p.timers.push(setTimeout(() => { p.i++; p.partStart += part; schedule(); }, Math.max(1000, p.partStart + part - Date.now())));
    };
    // talking or noise for about 2 seconds: this part's clip is taken now
    p.timers.push(setInterval(() => {
      if (p.taken || p.busy) { p.loudMs = 0; return; }
      p.loudMs = level > LOUD ? p.loudMs + 250 : Math.max(0, p.loudMs - 125);
      if (p.loudMs >= 2000) { p.loudMs = 0; take('SOUND'); }
    }, 250));
    schedule();
  }

  function stopClips() {
    if (!plan) return;
    plan.timers.forEach((t) => { clearTimeout(t); clearInterval(t); });
    plan = null;
    if (recorder && recorder.state !== 'inactive') { try { recorder.stop(); } catch (e) { /* ignore */ } }
  }

  function stop() {
    stopClips();
    clearInterval(meter); meter = null;
    if (stream) stream.getTracks().forEach((t) => t.stop());
    stream = null;
    if (ctx) ctx.close().catch(() => {});
    ctx = null; analyser = null;
  }

  return { supported, start, stop, isOn, heard: () => heard, level: () => level, record, testPlayback, startClips, stopClips, CLIP_S };
})();
