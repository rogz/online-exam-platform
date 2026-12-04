'use strict';
/**
 * Safe Exam Browser for Mac/iPad (modern browser engine): its JavaScript API gives the Config Key hash of this page;
 * the site checks it and remembers it (like the header other SEB versions send). Resolves to 'verified', 'detected' or null.
 */
window.sebJsKey = function (examId) {
  const S = window.SafeExamBrowser;
  if (!S || !S.security) return Promise.resolve(null);
  const send = () => {
    const key = S.security.configKey;
    if (!key) return Promise.resolve(null);
    return fetch('/api/seb-key', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' },
      body: JSON.stringify({ examId, url: location.href.split('#')[0], configKey: key }) }).then((r) => r.json()).then((r) => r.level || null).catch(() => null);
  };
  return new Promise((resolve) => {
    const t = setTimeout(() => resolve(send()), 3000);
    if (typeof S.security.updateKeys === 'function') {
      try { S.security.updateKeys(() => { clearTimeout(t); resolve(send()); }); } catch (e) { clearTimeout(t); resolve(send()); }
    } else { clearTimeout(t); resolve(send()); }
  });
};
