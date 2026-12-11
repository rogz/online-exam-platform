// Building blocks for the teacher and admin Overview pages: greeting banner, stat cards with icons, 14-day chart.
(function () {
  'use strict';
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  const svg = (d) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
  const ICONS = {
    classes: svg('<path d="M22 10 12 5 2 10l10 5 10-5z"/><path d="M6 12v5c3 3 9 3 12 0v-5"/>'),
    questions: svg('<path d="M12 2 2 7l10 5 10-5-10-5z"/><path d="m2 17 10 5 10-5"/><path d="m2 12 10 5 10-5"/>'),
    exams: svg('<rect x="8" y="2" width="8" height="4" rx="1"/><path d="M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2"/><path d="m9 14 2 2 4-4"/>'),
    students: svg('<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/>'),
    chart: svg('<path d="M3 3v18h18"/><path d="M7 16v-4"/><path d="M12 16V8"/><path d="M17 16v-7"/>'),
    flag: svg('<path d="M4 22V4"/><path d="M4 4h13l-2 4 2 4H4"/>'),
    teacher: svg('<path d="M2 3h20"/><path d="M21 3v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V3"/><path d="m7 21 5-5 5 5"/>'),
    card: svg('<rect x="2" y="5" width="20" height="14" rx="2"/><path d="M2 10h20"/>'),
    signup: svg('<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M19 8v6"/><path d="M22 11h-6"/>'),
    check: svg('<path d="M20 6 9 17l-5-5"/>'),
  };

  function greeting(name) {
    const h = new Date().getHours();
    const first = String(name || '').trim().split(/\s+/)[0] || '';
    return (h < 12 ? 'Good morning' : h < 18 ? 'Good afternoon' : 'Good evening') + (first ? ', ' + first : '');
  }

  /** The banner at the top: date, greeting, one line of news, buttons ({label, href|id, primary}). */
  function hero(name, line, buttons) {
    const day = new Date().toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' });
    return `<section class="dash-hero"><div class="dash-hero-text"><div class="dash-date">${esc(day)}</div><h1>${esc(greeting(name))}</h1><p>${line}</p></div>
      <div class="dash-hero-btns">${buttons.map((b) => b.href
        ? `<a class="btn${b.primary ? ' primary' : ''}" href="${esc(b.href)}"${b.id ? ` id="${b.id}"` : ''}>${esc(b.label)}</a>`
        : `<button type="button" class="btn${b.primary ? ' primary' : ''}" id="${b.id}">${esc(b.label)}</button>`).join('')}</div></section>`;
  }

  /** One stat card: {icon, value, label, sub (html), href, tone: 'warn'} */
  function stat(s) {
    const tag = s.href ? 'a' : 'div';
    return `<${tag} class="dash-stat${s.tone ? ' ' + s.tone : ''}"${s.href ? ` href="${esc(s.href)}"` : ''}${s.id ? ` id="${s.id}"` : ''}>
      <div class="dash-stat-top"><span class="dash-ico">${ICONS[s.icon] || ''}</span><div><b>${s.value}</b><span>${esc(s.label)}</span></div></div>
      <div class="dash-stat-sub">${s.sub || ''}</div></${tag}>`;
  }
  const stats = (list) => `<div class="dash-stats">${list.map(stat).join('')}</div>`;

  /** Bars for the last 14 days (the viewer's own calendar days) from a list of times. */
  function dayChart(times, emptyText) {
    const days = [];
    const today = new Date(); today.setHours(0, 0, 0, 0);
    for (let i = 13; i >= 0; i--) { const d = new Date(today); d.setDate(d.getDate() - i); days.push({ d, n: 0 }); }
    const start = days[0].d.getTime();
    (times || []).forEach((t) => {
      const ms = new Date(t).getTime();
      if (ms < start) return;
      const dd = new Date(ms); dd.setHours(0, 0, 0, 0);
      const hit = days.find((x) => x.d.getTime() === dd.getTime());
      if (hit) hit.n++;
    });
    const total = days.reduce((s, x) => s + x.n, 0);
    if (!total) return `<div class="dash-empty">${emptyText}</div>`;
    const max = Math.max(...days.map((x) => x.n));
    return `<div class="dash-chart" role="img" aria-label="${total} handed in during the last 14 days">${days.map((x, i) => {
      const label = x.d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
      return `<div class="dash-bar${i === 13 ? ' today' : ''}" title="${esc(label)}: ${x.n}"><span class="n">${x.n || ''}</span>
        <i style="height:${x.n ? Math.max(4, Math.round(x.n / max * 100)) : 0}%"></i><span class="d">${i === 13 ? 'Today' : i % 2 ? '' : esc(label)}</span></div>`;
    }).join('')}</div><div class="small muted dash-total"><b>${total}</b> handed in · ${days[13].n} today</div>`;
  }

  /** Getting-started checklist: steps = [{done, title, text, href|id}] */
  function steps(list) {
    const done = list.filter((s) => s.done).length;
    return `<div class="panel dash-steps"><div class="hd"><h3>Getting started</h3><span class="small muted">${done} of ${list.length} done</span></div><div class="bd">
      <div class="dash-progress"><i style="width:${Math.round(done / list.length * 100)}%"></i></div>
      <ol>${list.map((s, i) => `<li class="${s.done ? 'done' : ''}"><span class="dash-num">${s.done ? ICONS.check : i + 1}</span><div>
        ${s.href ? `<a href="${esc(s.href)}"${s.id ? ` id="${s.id}"` : ''}>${esc(s.title)}</a>` : `<a href="#" id="${s.id}">${esc(s.title)}</a>`}
        <div class="small muted">${s.text}</div></div></li>`).join('')}</ol></div></div>`;
  }

  const ago = (t) => {
    const s = (Date.now() - new Date(t).getTime()) / 1000;
    if (s < 60) return 'just now';
    if (s < 3600) return Math.floor(s / 60) + ' min ago';
    if (s < 86400) { const h = Math.floor(s / 3600); return h + ' hour' + (h === 1 ? '' : 's') + ' ago'; }
    const d = Math.floor(s / 86400); return d === 1 ? 'yesterday' : d + ' days ago';
  };

  /** "Needs your attention": items = [{tag, tone: warn|bad|info, text, link, linkText}] */
  function attention(items, emptyText) {
    return `<div class="panel dash-attn"><div class="hd"><h3>Needs your attention</h3>${items.length ? `<span class="small muted">${items.length}</span>` : ''}</div><div class="bd">
      ${items.length ? `<ul>${items.map((i) => `<li><span class="dash-flag ${i.tone || ''}">${esc(i.tag)}</span><div>${esc(i.text)}
        ${i.link ? `<div><a href="${esc(i.link)}">${esc(i.linkText || 'Open')}</a></div>` : ''}</div></li>`).join('')}</ul>`
        : `<p class="dash-ok">${ICONS.check}<span>${esc(emptyText || 'Nothing needs your attention right now.')}</span></p>`}</div></div>`;
  }

  const fmtBytes = (b) => {
    b = Number(b) || 0;
    if (b < 1024) return b + ' B';
    const u = ['KB', 'MB', 'GB', 'TB']; let i = -1;
    do { b /= 1024; i++; } while (b >= 1024 && i < u.length - 1);
    return (b >= 100 || i === 0 ? Math.round(b) : b.toFixed(1)) + ' ' + u[i];
  };
  const pctText = (p) => (p < 10 ? p.toFixed(1) : Math.round(p)) + '%';
  const meter = (p) => `<div class="dash-meter ${p >= 95 ? 'bad' : p >= 80 ? 'warn' : ''}"><i style="width:${Math.min(100, Math.max(p, 1.2)).toFixed(1)}%"></i></div>`;

  /** The storage panel (admin Overview). */
  function storage(st) {
    const d = st.database, p = d.bytes / d.limit * 100;
    let grow = 'How fast it grows shows here after a week of use.';
    if (d.growth) {
      const g = d.growth;
      if (g.bytes <= 0) grow = `No growth in the last ${g.days} days.`;
      else {
        const daysLeft = (d.limit - d.bytes) / g.perDay;
        const left = daysLeft > 3650 ? 'more than 10 years' : daysLeft > 730 ? 'about ' + Math.round(daysLeft / 365) + ' years' : daysLeft > 60 ? 'about ' + Math.round(daysLeft / 30) + ' months' : 'about ' + Math.max(1, Math.round(daysLeft)) + ' days';
        grow = `Grew ${fmtBytes(g.bytes)} in the last ${g.days} days (about ${fmtBytes(g.perDay)} a day). At this rate it is full in ${left}.`;
      }
    }
    const groups = d.groups.filter((g) => g.bytes > 0).sort((a, b) => (a.id === 'base' ? -1 : b.id === 'base' ? 1 : b.bytes - a.bytes));
    const k = st.disk;
    const kp = k ? k.used / k.total * 100 : 0;
    return `<div class="panel dash-storage"><div class="hd"><h3>Storage</h3><a class="small" href="#settings">Settings</a></div><div class="bd">
      <div class="dash-srow"><b>Database</b><span>${fmtBytes(d.bytes)} of ${fmtBytes(d.limit)} · <b>${pctText(p)}</b></span></div>
      ${meter(p)}<p class="small muted dash-grow">${esc(grow)}</p>
      <table class="dash-parts">${groups.map((g) => `<tr><td>${esc(g.label)}</td><td>${fmtBytes(g.bytes)}</td></tr>`).join('')}</table>
      ${k ? `<div class="dash-srow dash-disk"><b>Server disk</b><span>${fmtBytes(k.free)} free of ${fmtBytes(k.total)} · <b>${pctText(kp)}</b> used</span></div>${meter(kp)}
        <table class="dash-parts"><tr><td>Camera pictures and sound clips${k.pictures.files ? ' (' + k.pictures.files + ')' : ''}</td><td>${fmtBytes(k.pictures.bytes)}</td></tr>
          <tr><td>Database backups${k.backups.files ? ' (' + k.backups.files + ')' : ''}</td><td>${fmtBytes(k.backups.bytes)}</td></tr></table>` : ''}
    </div></div>`;
  }

  window.Dash = { ICONS, hero, stats, dayChart, steps, ago, greeting, attention, storage, fmtBytes };
})();
