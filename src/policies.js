// Public business pages that payment providers (PayMongo) ask for: About (nature of business), Pricing in PHP,
// Terms, Privacy, and Refunds (with the cancellation and recurring-payments clause).
// Built from the cached site settings, so opening them doesn't wake the database. The owner fills in the business
// details in Admin → Site settings; the text is a plain-language draft for the owner to review.
const { getSettings, parsePackages } = require('./settings');

const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const peso = (n) => '₱' + Number(n).toLocaleString('en-PH', { minimumFractionDigits: Number(n) % 1 ? 2 : 0, maximumFractionDigits: 2 });
const UPDATED = 'December 14, 2026';

const PAGES = [
  ['about', 'About us'],
  ['pricing', 'Pricing'],
  ['terms', 'Terms and Conditions'],
  ['privacy', 'Privacy Policy'],
  ['refunds', 'Refund, Return and Cancellation Policy'],
];

const passes = (s) => parsePackages(s.passPackages).map((p) => ({ days: p.credits, price: p.price }));
const rule = (s) => {
  const m = Number(s.creditMinutes) || 0;
  return m ? '1 credit for every ' + m + ' minutes of exam time (rounded up: a ' + m * 2 + '-minute exam uses 2 credits); exams without a time limit and paper exams use 1 credit. Editing an exam later is free unless its time limit is made longer; then only the difference is used.'
    : '1 credit per exam. Editing and re-publishing it later is free.';
};

function contactHtml(s) {
  const bits = [];
  if (s.businessEmail) bits.push('Email: <a href="mailto:' + esc(s.businessEmail) + '">' + esc(s.businessEmail) + '</a>');
  if (s.businessPhone) bits.push('Phone: ' + esc(s.businessPhone));
  if (s.businessAddress) bits.push('Address: ' + esc(s.businessAddress));
  if (!bits.length && s.supportContact) bits.push(esc(s.supportContact));
  return bits.length ? bits.join('<br>') : 'Use the contact details given by your site administrator.';
}

function body(id, s) {
  const biz = esc(s.businessName || s.siteName), site = esc(s.siteName);
  const packs = parsePackages(s.creditPackages);
  const php = String(s.currency).toUpperCase() === 'PHP';
  const days = Number(s.refundDays) || 0;
  switch (id) {
    case 'about': return `
<p><b>${site}</b> is an online quiz and exam service operated by <b>${biz}</b>${s.businessAddress ? ', ' + esc(s.businessAddress) : ', Philippines'}.</p>
<h2>Nature of business</h2>
<p>We provide software as a service for schools and teachers: a website where teachers build question banks and exams, and students take them online or on printed paper. It is a digital service only. We do not sell or ship physical goods.</p>
<h2>Products and services</h2>
<ul>
<li><b>Student accounts</b>: free. Students join their teachers' classes and take exams.</li>
<li><b>Teacher accounts</b>: free to create. Teachers build question banks, classes and exams for free.</li>
<li><b>Exam credits</b> (paid): used when a teacher publishes an exam to students: ${esc(rule(s))} Credits are prepaid, one-time purchases. See <a href="/pricing">Pricing</a>.</li>
${passes(s).length ? '<li><b>Day passes</b> (paid): unlimited exam publishing for 1 or more days. One-time purchases.</li>' : ''}
<li><b>Access periods</b>: days of full access, given by the administrator with an access code (for example for a school).</li>
</ul>
<p>Features include automatic grading, timed and scheduled exams, random question sets, printed-paper exams with answer key-in, and integrity checks during online exams (tab switching, camera and device checks).</p>
<h2>Contact</h2><p>${contactHtml(s)}</p>`;

    case 'pricing': return `
<p>All prices are in Philippine Peso (PHP)${php ? '' : ' (the site currently lists prices in ' + esc(s.currency) + ')'} and include all fees. No hidden charges.</p>
<table class="prices"><thead><tr><th>What</th><th>Price</th></tr></thead><tbody>
<tr><td>Student account</td><td><b>Free</b></td></tr>
<tr><td>Teacher account (build question banks, classes and exams)</td><td><b>Free</b>${Number(s.signupCredits) > 0 ? '<br><span class="muted">includes ' + Number(s.signupCredits) + ' free credit' + (Number(s.signupCredits) === 1 ? '' : 's') + ' when you sign up</span>' : ''}</td></tr>
${packs.map((p) => `<tr><td>${p.credits} exam credit${p.credits === 1 ? '' : 's'}</td><td><b>${php ? peso(p.price) : esc(s.currency) + ' ' + p.price}</b><br><span class="muted">${php ? peso(Math.round(p.price / p.credits * 100) / 100) : ''} per credit</span></td></tr>`).join('\n')}
${passes(s).map((p) => `<tr><td>${p.days === 1 ? '1-day pass' : p.days + '-day pass'}: unlimited exams for ${p.days === 1 ? '24 hours' : p.days + ' days'}</td><td><b>${php ? peso(p.price) : esc(s.currency) + ' ' + p.price}</b></td></tr>`).join('\n')}
</tbody></table>
<p><b>How credits are used:</b> ${esc(rule(s))} You cannot publish without enough credits. Results, grading and printing are free. Credits do not expire.</p>
${passes(s).length ? '<p><b>Day pass:</b> publish as many exams as you like while the pass lasts (a 1-day pass lasts 24 hours from when it is added). Exams published during the pass stay published after it ends.</p>' : ''}
<p><b>One-time payments only.</b> Credits and day passes are bought one at a time. There is no subscription and nothing is charged automatically.</p>
<p>Pay with GCash, Maya, debit or credit card, or QR Ph through our payment partner PayMongo, or by the other methods shown in your account. Credits are added to your account as soon as the payment is confirmed.</p>
<p>See also the <a href="/refunds">Refund, Return and Cancellation Policy</a>.</p>`;

    case 'terms': return `
<p>These terms apply to everyone who uses ${site}, operated by ${biz} ("we", "us"). By creating an account or buying credits you agree to them.</p>
<h2>1. The service</h2>
<p>${site} lets teachers create and run quizzes and exams and lets students take them. See <a href="/about">About us</a> for what is offered and <a href="/pricing">Pricing</a> for prices.</p>
<h2>2. Accounts</h2>
<ul><li>Give true information and keep your password private. You are responsible for what is done with your account.</li>
<li>Teachers are responsible for their classes, questions and exams, and for having the right to use any material they upload.</li>
<li>Students below 18 should use the site with the knowledge of their school or parent or guardian.</li></ul>
<h2>3. Acceptable use</h2>
<p>Do not cheat the exam checks, try to get into other people's accounts, upload unlawful or harmful content, or overload or attack the site. We may suspend accounts that do.</p>
<h2>4. Credits and payments</h2>
<ul><li>Prices are in Philippine Peso (PHP) as listed on the <a href="/pricing">Pricing</a> page when you pay.</li>
<li>Credits are prepaid and used to publish exams. They have no cash value, cannot be transferred to another account, and do not expire while the service runs.</li>
<li>Payments by GCash, Maya, card and QR Ph are processed by PayMongo. We never see or store your card number or wallet password.</li>
<li><b>No recurring payments:</b> every purchase is a one-time payment that you start yourself. We never charge you automatically.</li>
<li>Refunds and cancellations follow our <a href="/refunds">Refund, Return and Cancellation Policy</a>.</li></ul>
<h2>5. Exam integrity checks</h2>
<p>Some exams use the camera, microphone or device checks set by the teacher. You are told before an exam starts, and you can choose not to take it. See the <a href="/privacy">Privacy Policy</a>.</p>
<h2>6. Availability</h2>
<p>We work to keep the site running, but it may sometimes be down for updates or problems outside our control. If an exam is affected, the teacher can reopen it or give more time.</p>
<h2>7. Limits of liability</h2>
<p>The service is provided as is. To the extent the law allows, our liability for any claim is limited to the amount you paid us in the 12 months before the claim.</p>
<h2>8. Changes</h2>
<p>We may update these terms. The date below shows the latest version. Continuing to use the site means you accept the update.</p>
<h2>9. Governing law</h2>
<p>These terms are governed by the laws of the Republic of the Philippines.</p>
<h2>Contact</h2><p>${contactHtml(s)}</p>`;

    case 'privacy': return `
<p>${biz} runs ${site}. We follow the Data Privacy Act of 2012 (Republic Act No. 10173). This page explains what we collect, why, and your rights.</p>
<h2>What we collect</h2>
<ul><li><b>Account details</b>: name, email address, password (stored scrambled, never readable), school and profile picture if you add them.</li>
<li><b>Class and exam data</b>: classes you join or create, questions, answers, scores and grades.</li>
<li><b>Exam integrity records</b>, only for exams where the teacher turns them on: tab or window switches, device checks, camera snapshots and short microphone clips. Camera snapshots and microphone clips are deleted 30 days after the exam closes, or earlier when the exam or class is archived.</li>
<li><b>Payment records</b>: package, amount, date, payment method and reference number. Card numbers and wallet logins go directly to PayMongo and never reach us.</li>
<li><b>Technical data</b>: a sign-in cookie and basic server logs (such as IP address and browser type) used to keep the site secure.</li></ul>
<h2>Why we use it</h2>
<p>To run your account and classes, grade exams and show results to the teacher, check exam integrity as set by the teacher, process purchases, answer support questions, and keep the site safe. We do not sell your data and we do not show ads.</p>
<h2>Who can see it</h2>
<ul><li>Teachers see the work and records of students in their own classes (and co-teachers they share a class or exam with).</li>
<li>Service providers that help run the site: our database host, our server host, PayMongo for payments, and our email provider for password-reset emails. They may only use the data to provide their service to us.</li>
<li>Government authorities, only when required by law.</li></ul>
<h2>How long we keep it</h2>
<p>Account and class data is kept while your account is active and as long as your school or teacher needs the records. Camera snapshots and microphone clips: up to 30 days after the exam closes. Payment records: as long as tax and accounting laws require.</p>
<h2>Cookies</h2>
<p>We use one cookie to keep you signed in, and the browser's local storage to remember screen settings and unsent exam answers. No tracking or advertising cookies.</p>
<h2>Your rights</h2>
<p>You may ask to see, correct, or delete your personal data, or object to its use, and you may complain to the National Privacy Commission. Some records (for example grades your school needs) may have to be kept by your teacher or school.</p>
<h2>Security</h2>
<p>The site uses encrypted connections (HTTPS), scrambled passwords, and access limited to the people listed above.</p>
<h2>Contact (Data Protection)</h2><p>${contactHtml(s)}</p>`;

    case 'refunds': return `
<p>${site} sells digital, prepaid exam credits. There is nothing to ship or return. This policy explains when you can get your money back.</p>
<h2>Refunds</h2>
<ul><li><b>Unused credits</b>: ${days ? `you can ask for a full refund of credits you have not used, within <b>${days} day${days === 1 ? '' : 's'}</b> of buying them.` : 'contact us if you bought credits you do not need; we review each request.'}</li>
<li><b>Used credits</b> (an exam was already published with them) cannot be refunded, because the service was delivered. If you used part of a package, the unused credits can be refunded at the price per credit of that package.</li>
<li><b>Double or wrong charges</b>: if you were charged twice, charged the wrong amount, or paid but did not receive your credits, tell us and we will fix it or refund the difference in full.</li>
<li><b>Service problems</b>: if an exam could not be held because of a problem on our side, we will return the credit used or refund it.</li></ul>
<h2>How to ask for a refund</h2>
<p>Contact us with your account email, the date, amount and payment reference number. We reply within 3 business days. Approved refunds are sent back to the original payment method (GCash, Maya, card or other) through PayMongo or the method you used, usually within 5 to 10 business days, depending on your bank or wallet. The refunded credits are removed from your account.</p>
<h2>Returns</h2>
<p>We sell only digital credits, so there are no physical returns. A refund of unused credits counts as the return.</p>
<h2>Cancellation</h2>
<ul><li>You can cancel a purchase any time before you pay: just close the payment page. Nothing is charged.</li>
<li>After payment, use the refund steps above for unused credits.</li>
<li>You can close your account any time by contacting us. Unused credits bought within the refund window can be refunded first.</li></ul>
<h2>Recurring payments</h2>
<p><b>${site} has no subscriptions or recurring payments.</b> Every purchase is a one-time payment that you start yourself. We never save your card or charge you automatically, so there is nothing to cancel later.</p>
<h2>Contact</h2><p>${contactHtml(s)}</p>`;
  }
  return '';
}

function render(id, s) {
  const title = PAGES.find((p) => p[0] === id)[1];
  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<link rel="icon" href="/favicon.svg" type="image/svg+xml">
<title>${esc(title)} · ${esc(s.siteName)}</title>
<link rel="stylesheet" href="/assets/theme.css">
<style>
  .doc { max-width: 820px; margin: 0 auto; padding: 24px max(16px, env(safe-area-inset-right, 0px)) 40px max(16px, env(safe-area-inset-left, 0px)); }
  .doc .panel { padding: 22px 26px; font-size: 15px; line-height: 1.6; }
  @media (max-width: 600px) { .doc .panel { padding: 16px; } }
  .doc h1 { font-size: 24px; margin-bottom: 4px; }
  .doc h2 { font-size: 17px; margin: 22px 0 6px; }
  .doc ul { padding-left: 20px; } .doc li { margin: 4px 0; }
  .pnav { display: flex; flex-wrap: wrap; gap: 4px 14px; margin: 0 0 14px; font-size: 13.5px; }
  .pnav a.on { font-weight: 700; color: var(--text); }
  table.prices { width: 100%; border-collapse: collapse; margin: 12px 0; }
  table.prices th, table.prices td { text-align: left; padding: 9px 10px; border-bottom: 1px solid var(--line); vertical-align: top; }
  table.prices th { background: var(--panel-alt); font-size: 13px; }
  table.prices td:last-child { white-space: nowrap; }
  .topbar a.brand { color: #fff; }
</style>
<script src="/assets/theme-mode.js"></script>
</head><body>
<header class="topbar"><a class="brand" href="/">${esc(s.siteName)}</a><div style="flex:1"></div><div class="theme-slot" data-theme-slot></div></header>
<main class="doc">
<nav class="pnav">${PAGES.map(([p]) => `<a href="/${p}"${p === id ? ' class="on" aria-current="page"' : ''}>${esc({ about: 'About us', pricing: 'Pricing', terms: 'Terms', privacy: 'Privacy', refunds: 'Refunds' }[p])}</a>`).join('')}</nav>
<article class="panel"><h1>${esc(title)}</h1><p class="muted small">Last updated ${UPDATED}</p>
${body(id, s)}
</article>
<p class="small muted" style="margin-top:14px">© ${new Date().getFullYear()} ${esc(s.businessName || s.siteName)} · <a href="/">Sign in</a></p>
</main></body></html>`;
}

/** Adds GET /about, /pricing, /terms, /privacy, /refunds to the app. */
function mount(app) {
  for (const [id] of PAGES) {
    app.get('/' + id, async (req, res, next) => {
      try { res.set('Cache-Control', 'no-cache').type('html').send(render(id, await getSettings())); } catch (e) { next(e); }
    });
  }
}

module.exports = { mount, PAGES };
