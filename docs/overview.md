# Exam Wizard: project overview

Everything a new contributor (or a new Claude session) needs to know about this project: what it does, how it's
built, the decisions behind it and what is still open. Short project notes are in [`CLAUDE.md`](../CLAUDE.md); the
question CSV format is in [`question-format.md`](question-format.md); hosting steps are in the [README](../README.md).

## Purpose and people
A website for online quizzes and exams at a Philippine university (engineering courses such as power system
analysis, electromagnetics, distribution). It replaced an earlier Google Sheets + Apps Script version (same rules,
same CSV columns). The owner is a teacher and also the site admin; there are other teachers and up to about 1000
students. Time zone Asia/Manila. Students often use phones for everything except the exams themselves.

- **Students** (free): sign up, join classes with a code or a join link, see every exam from all classes in one
  list (*Open now, Upcoming, Completed, Expired*), take exams, see their score if the teacher allows.
- **Teachers**: classes, question bank, exams, results. Publishing an exam needs **days of access** (access code)
  or **credits** (since Dec 2026: 1 credit per `creditMinutes` = 30 minutes of time limit, rounded up; untimed and paper
  exams 1; `core.examCost`, mirrored in teacher.js. `exams.credits_paid` records what an exam paid, so saving a published
  exam with a longer limit charges only the difference; the editor shows the cost live and disables *Save & publish*
  when credits are short; the server refuses with 402 NO_CREDITS), or a **day pass** (`passPackages` "days = price",
  default 1/7/30 days; bought like credits with PayMongo, PayPal or a manual request; adds days to `teacher_until`,
  i.e. the same "full access" as access codes: unlimited publishing while it lasts). New teachers get **5 free
  credits** (Site settings).
- **New teacher accounts** (Site settings): open / **need an access code or my approval** / closed. With approval: a valid
  access code works at once; without one the sign-up is a request (`users.pending_approval`, note in `signup_note`;
  cannot sign in), the owner is emailed, and approves or declines in **Admin → Teacher sign-ups** (approval gives the
  welcome credits and emails the teacher).
- **Admins**: access codes, requests, teachers and students (reset password, disable, delete), other admins,
  site settings. The `ADMIN_EMAIL` account is the **site owner** (other admins can't remove, disable or reset it).

## Features (as of November 2026)

### Teachers
- **Typed codes** (class codes, access codes): `cleanCode` in `src/util.js` (and `App.cleanCode` in the browser) turns
  full-width letters, look-alike Cyrillic/Greek letters and invisible spaces from phone keyboards into plain letters
  (a student's phone typed a correct-looking code that didn't match; the join link worked). A code that still isn't
  found gets a message saying what looks wrong (odd character, wrong length, O/0/I/1/L), and the raw characters are logged.
- **Classes**: 6-character join code, **Copy join link** (`/join/CODE`, signs in or signs up, then joins), student
  list with profile pictures, archive/restore (an archived class is hidden from students).
- **Question bank**: types MC, TF, FIB (accepted answers separated by `|`; numbers as a range `122.1-122.9 V`,
  `122.5 ± 0.4` or `122.5 ± 1%`), ESSAY; points; topic; **symbol buttons** (± Ω ° μ π √ ² …) in the question editor; pictures
  (upload ≤ 2 MB, or a link incl. Google Drive/Dropbox); **folders and subfolders** (a tree: ▾/▸ folds a folder's subfolders, ⊟/⊞ fold or open all; folded folders remembered on the device in `localStorage.qFoldersClosed`, the open folder's parents always shown); filter by **date added** (the latest batch = within 10 min of the newest question, today, last 7/30 days, a chosen date) and sort newest/oldest first, the date shown under each ID (`created_at`); CSV import/export with a
  built-in format guide and sample file; IDs (re-import with the same ID updates the question). Files are added by
  dragging them into a drop box (`App.dropZone` in `common.js`: CSV import takes several files at once; the question
  picture box also takes a screenshot pasted with Ctrl+V); clicking the box still opens the file chooser.
- **Exam editor**: class, title, instructions, open/close time, time limit, password; random set per student
  (**N of the selected**, or **per topic** (optionally **combining the parts** of a topic: "Long Lines P1/P2/(Part 3)" → "Long Lines",
  `topicBase()`, saved as `{topic, count, group: true, type}`; a topic pick can be limited to one type), and/or **per question
  type** (e.g. 10 MC + 5 TF; taken from the questions not already picked by topic); optional **Points** override for
  the exam (same points for all, or per type, or per topic; the bank isn't changed) so random sets have equal totals;
  under the question list, the summary bar shows the count and points selected and, on a second line, the **topics of the
  selected questions with how many of each** (`#pTopics`; parts combined when "combine parts" is on; "no topic" last);
  shuffle questions/choices; optional **parts by question type** (`options.parts` = [{ title, instructions, types }],
  `normParts`/`partIndex`/`byParts` in `src/exam-core.js`: questions ordered part by part, shuffled inside a part, a
  type in no part goes in the last; each student question has `part`; `EWQ.partsOf`/`partHeadEl` in qtext.js draw the
  part heading and restart the numbering on the exam page and the preview; Results/CSV/answers window show a score per
  part); a part can also take questions **by topic** (`topics`; chosen before the type parts; its ticked types narrow it; a question whose type has no topic-free part goes to
  a non-bonus part that ticks its type, then to the last part; a saved topic no selected question has is still listed so it can be unticked)
  and be a **bonus** part (`bonus`: points added to the score, not to `max_score`, so a percent can pass 100; owner's
  choice); `responses.part` and `responses.bonus` are saved at grading (scores per part, regrading keeps the bonus out of
  the total); a separate timer per part is not built (maybe later);
  show score (with it: rank/statistics `showRank`, and **points per question** `showBreakdown`, on by default — My Exams and
  the printed result show "Part II No. 1: 6 / 10" per question with a subtotal per part, from `GET /student/exams/:id/breakdown`
  (loaded only when the student opens that result); never the question text or the correct answers; owner's request); all on one page or **one at a time** (optional no going back, time per question); allowed devices
  (computer / computer or tablet / any); camera (off / at start / throughout) with preview; advanced settings
  (below). **Preview** (try it as a student, check answers against the key, problems flagged, Edit links),
  **Copy link**, Duplicate, Delete.
- **Exams list**: grouped by course (class name, spaces/case ignored; header with exam count and "open now"; click to fold; folded groups and the "Group by course" choice remembered in the browser); Results / Edit / Copy link / Preview; scrollable; **Archive**, "Archive closed exams (N)",
  Archived list with Restore (archiving an exam tidies the teacher's list and deletes its camera snapshots; results stay).
- **Several blanks in one FIB question** (`V = ____ V and I = ____ A`): the answer key has one entry per blank separated
  by ` ; ` (only split when the text has 2+ blanks); the editor shows one box per blank; students see the explanation on
  top and **one answer line per blank** (a) label = [box] unit), labels and units taken from the text around each
  blank (`(a)`, `;`, `,`, `and`, `:` or a sentence end separate the parts; `EWQ.blankLines` in `public/exam/qtext.js`;
  a written `(b)` starts a part only at the start or after `.` `:` `;` or a new line, so "with R from (b)" is text; a
  blank without its own letter stays under the part above, and lines are lettered a), b) … only when none are written);
  the answer is stored as a JSON list; each correct blank earns points × 1/n (`blankCount`, `blankKeys` in `src/exam-core.js`).
- **Math in questions** (KaTeX 0.16.11, MIT, kept on the site in `public/vendor/katex/`, woff2 fonts only, also cached for
  offline exams by `public/sw.js`): `$...$` in questions, choices and instructions is drawn on the exam page, preview,
  question bank, exam editor list, the editor's "How students will see it" box and the Answers window (`EWQ.render`).
  `\$` is a plain dollar; `$` followed by a space, or a closing `$` followed by a digit, is not math ("$5 and $10" stays text).
  Also without dollar signs (`EWQ.autoMath`): short symbols with `_` or `^` such as `V_R`, `I_{sc}`, `θ_1`, `10^-3`, `x^2`
  (base of 1–2 letters or a number; ordinary words like `file_name` and the `____` blanks are left alone). Every answer
  line always has its four parts (tag, label, box, unit; empty ones too) so the boxes stay in one column; on phones the
  box and unit sit under the label.
  Text between two parts that isn't the unit or the label ("For a load resistance of 21 Ω:", "(b) At 880 rpm …;") is a
  *lead* line above the next answer (`labelAndLead`/`unitOf`); the unit is only the short text up to the first separator.
  Note: a page can't detect screen sharing by another app (e.g. Google Meet) — only Safe Exam Browser (Strict) blocks it.
  Math buttons (subscript, power, fraction, root) in the question editor. Answers are graded as plain text.
- **Light / dark colours**: `public/assets/theme-mode.js` (loaded in `<head>` of every page) sets `data-theme` on `<html>`
  from the device's choice (localStorage `ewTheme`: auto / light / dark; auto follows `prefers-color-scheme`) and puts an
  Auto/Light/Dark button in each top bar (`[data-theme-slot]`). Dark colours: `:root[data-theme="dark"]` in
  `public/exam/styles.css` and `public/assets/theme.css` (`--accent` is the text colour that used to be `--bar`).
- **Teacher and admin look**: `public/assets/console.css`, loaded only by `teacher.html` and `admin.html`
  (`<body class="console">`), adds rounded cards with soft shadows, a side menu with line icons, pill tags, flat
  rounded buttons, focus rings, bigger stat numbers, and stacked class cards on phones (light and dark). Same layout;
  every rule is scoped to `body.console`, so student pages and the exam screen keep `theme.css` as is.
- **Overview pages** (teacher home `#home`, the page a teacher lands on; admin `#overview`): a greeting banner with the
  date, what needs attention (exams open now, answers to review, shared exams / sign-ups and credit requests) and quick
  buttons; six stat cards with icons (teacher: classes + students joined, questions + topics, published exams + drafts,
  students + hand-ins this week, average score of the last 30 days, to review = submitted attempts with essays to grade
  or auto-grading notes not yet checked); a bar chart of exams handed in over the last 14 days (grouped by the viewer's
  own calendar day); the latest 6 results; a 5-step "Getting started" list until every step is done; exams open now and
  coming up. Data: `GET /api/teacher/overview`, `GET /api/admin/overview?full=1`; drawing helpers in `public/assets/dash.js`.
  The side menu is flat (no card) with a coloured bar on the page you are on.
- **Needs your attention** (both Overviews): a short list with a tag (Grade, Team, Draft, Class, Access / Approve,
  Payment, Storage, Disk, Updates, Backup) and a link. Teacher (built in `teacher.js` from `/api/teacher/overview`):
  exams with essays to grade or auto-grading notes to check, exams shared with them, drafts whose opening time has
  passed, open exams whose class has no students, full access ending within 7 days / no access with drafts waiting.
  Admin (`GET /api/admin/monitor`): sign-ups and credit requests waiting, database 80%+ full (95% = red), camera
  pictures that fell back into the database, server disk 90%+ full, site updates paused, newest backup older than 2 days.
- **Storage monitor** (admin Overview, `src/storage.js`): database size (`pg_database_size`) against **Site settings →
  Database size limit (MB)** (`dbLimitMb`, default 512 = Neon free plan), split into the database's own files, students'
  answers and grades, questions, camera picture records, profile pictures, and accounts/classes/exams; growth from the
  `storage_log` table (one row per day the admin opens the Overview, so nothing runs in the background or wakes the
  database) with an estimate of when it is full; the server disk (free/total, camera pictures and sound clips, backups).
- **Fill-in-the-blank checks**: close spellings ("Feranti"), numbers just outside the range and a different unit
  ("kV" for "V") are flagged as **to check** in Results (the number decides correct/wrong; spellings stay wrong) with a
  one-click **Give full points**. Notes are for the teacher only.
- **Exam editor → "Internet where students take the exam"**: Good or unstable (online, keep going offline; default),
  No internet or very weak (offline exam), Strict (void after the reconnect window). Results → Offline copies →
  **Exam-day sheet** prints the password, the steps for the room and an attendance list with a receipt-code column.
- **Offline exams** (exam editor → "No internet, or very weak"; needs an exam password of 8+ letters/numbers, "Make a
  strong password" gives e.g. `K7M-Q2X-9PD`): students open the exam link with internet before and click **Download
  for offline** (their own question set, uploaded pictures inside; external pictures and the camera checker are kept
  by the offline helper `public/sw.js`; no answer key). The copy is AES-GCM encrypted with the password
  (`src/offline.js`, PBKDF2 150k); the password is given in the room. On exam day the same link (or `/offline`, "Exams
  downloaded on this device") opens without internet; tab/window/camera rules, reconnect rules, snapshots and the timer
  run on the device (`localApi` in `public/exam/app.js`). Finishing shows a **receipt code** (HMAC of the answers with a
  key from the copy); the answers are sent when online (`offlineSubmit`, or the teacher uploads the student's answer
  file in Results → Offline copies) and graded with the questions fixed at download (`fixed_question_ids`). Results:
  **Offline copies** panel (downloaded / received / not downloaded / must download again after a password change),
  Before the opening time (`startMs`, device clock + the offset measured at download), the rules screen shows a
  countdown in place of the Start button and the password box, offline too (`#openWait`); when the device is online,
  the downloaded copy takes the latest opening/closing time from the site (`refreshOfflineTimes`). `offlineSubmit`
  sends `deviceNow`: a device clock more than 5 min off the real time is flagged, with the start corrected for it.
  "Offline" tag, receipt code, and **⚠ Check** notes (receipt mismatch, device clock, started before opening, finished
  after time, arrived late, two attempts). The receipt written on the attendance sheet is what proves the answers were
  not changed later (a very technical student could re-make a matching code, but not the one on paper).
  A device that downloaded the exam always uses its downloaded copy (even with internet), so one device can't have an
  online and an offline attempt. Opening My Exams (`/student`) without internet shows `/offline`. A void that could not
  be sent (online exam, internet off) is kept in the browser and sent the next time the exam page opens. Results show an
  attempt whose time (and late-sending window) ran out as "Time ran out (not submitted)".
- **QR hand-in** (offline exams): the finished screen shows **Hand in with a QR code**: the answers in one or more QR
  codes (about 280 characters each, changing every 2.5 s; format in `src/routes/collect.js`, drawn with
  `public/vendor/qrcode.js`). The teacher scans them at `/collect?exam=ID` (Results → Offline copies → Scan answers), or a
  helper at a **collector link** (`/collect?t=TOKEN`, Helper links: this exam only, no scores, 4 h–3 days, can be turned
  off). The scanner (phone camera; BarcodeDetector or `public/vendor/jsqr.js`) keeps scans when the phone is offline and
  sends them later. The receipt is checked as for any offline hand-in; the same answers arriving twice count once.
- **Security levels** (exam editor, top of Security; `options.securityLevel`): **Practice / Standard / Strict / Custom**.
  A level is a preset that fills in the existing settings (`SEC` in `public/assets/teacher.js`); the list under it shows
  what it does; "Change these settings one by one" opens Custom with those values. New exams start on Standard; existing
  exams (no level saved) show as Custom. A saved level whose values were changed elsewhere shows as Custom.
  New options (all off unless a level or Custom turns them on): `requireSEB`, `requireFullscreen`, `handsCamera`,
  `blockVirtualCamera`. Strict can't be an offline exam; the hands camera needs camera monitoring (ALWAYS).
- **Safe Exam Browser** (`src/seb.js`): `/seb/<examId>.seb` is a plain XML settings file (start page = the exam, camera
  allowed, quit page `/seb-quit`); the exam page offers a `sebs://…/seb/<id>.seb` link. SEB sends
  `X-SafeExamBrowser-ConfigKeyHash` = sha256(URL + Config Key); the Config Key is sha256 of the settings as compact JSON
  (keys sorted ignoring case, without originatorVersion), so the server can check it without the database. Opening
  `/exam?id=…` that way sets a signed 12-hour cookie for that exam (`verified`; or `detected` when the user agent says
  SEB but the key doesn't match); `start` needs it (`SEB_REQUIRED`). **Not yet confirmed with a real SEB**: until then
  `detected` is accepted; the admin setting "accept Safe Exam Browser only with this site's exact settings"
  (`sebStrict`) makes it `verified` only. `/seb-check` (and `/seb/check.seb`) is a test page for students and for
  confirming the key. Inside SEB the monitor check is skipped (SEB blocks second screens) and full screen isn't asked.
  **Inside SEB** (its cookie for the exam), leaving the window is only recorded ("Recorded (inside Safe Exam Browser…)"),
  never warned or voided: SEB blocks other apps and Alt+Tab itself, and a flickering SEB pop-up voided a student.
  **SEB for Mac**: with `sendBrowserExamKey` its automatic engine choice is the old "classic WebView" (deprecated, no
  camera: a student hit this), so the settings force the modern engine (`browserWindowWebView: 3`) and allow its camera
  and microphone (`browserMediaCaptureCamera`/`Microphone`; `allowVideoCapture`/`AudioCapture` are the Windows keys).
  The modern engine may not send the key header, so `public/exam/seb-js.js` sends its JavaScript API value
  (`SafeExamBrowser.security.configKey`, after `updateKeys`) to `POST /api/seb-key` (`seb.checkJs`), which sets the same cookie.
  Results shows 🔒 (event `SEB`).
- **Full screen** (`requireFullscreen`, **computers only**: on an iPad Safari leaves full screen when the on-screen
  keyboard opens, which warned and then voided a student typing an answer): requested on the Start click; leaving it is `FULLSCREEN_EXIT`, counted with the
  tab/window warnings (`FOCUS_EVENTS`); a "Return to full screen" button; staying out 60 s voids like being away.
- **Camera software** (`blockVirtualCamera`): camera names like OBS Virtual Camera, ManyCam, XSplit, Snap Camera are
  refused on the exam page (with a camera chooser) and by the server (`isVirtualCamera`, `VIRTUAL_CAMERA`). Phone-as-webcam
  apps (DroidCam, Camo) are allowed.
- **Strict camera choice**: the Strict summary has "Camera watches: hands and desk / face" (`eCamWatch`), which sets
  `handsCamera` without leaving Strict (`CHOICE` in teacher.js keeps those fields out of the preset match). Random face checks
  are their own option `faceChecks` (default on; only used with the hands camera).
- **Hands camera** (`handsCamera`, MediaPipe HandLandmarker in `public/exam/camera.js`, mode 'hands'): before starting, the
  face is checked, then the hands must be visible; during the exam `NO_HANDS` (grace at least 8 s) is a camera event; face
  checks every 8–20 min (first after 3–10) give 20 s to show the face (`FACE_CHECK` otherwise), with a small snapshot when
  snapshots are on. Keys/clicks while no hands are visible or the fingertips don't move are logged with the `note`
  action (`INPUT_NO_HANDS` / `INPUT_HANDS_STILL`, at most 30, never a warning) and shown in Results as "🖐 … to check".
- **Grade sheet (class record)** per class (Classes → 📊 Grades, `#grades/<classId>`, `public/assets/grades.js`), modelled on
  the owner's Excel class record (MAIN FORMAT): categories with weights; items with code, CO, ILO and number of items;
  typed scores (`grade_entries`, saved as you type; a score typed in a **linked** column overrides the exam's, e.g. a
  special exam: `fromExam` = 'typed', shown yellow, `examScores` keeps the exam's value; clearing it brings it back)
  or scores from a linked exam of the class (best SUBMITTED attempt
  scaled to the item's number of items; VOIDED counts 0). Category points = total/max×100×weight; total weighted
  points → equivalent grade from a table per class (default 96.72→1.0 … 70→3.0, INC from 65, else 5.0) and
  PASSED/INC/FAILED; CQI block: passing score (70%), no./% passed per item, CO attainment (avg % passed per CO per
  category, weighted by category), grade distribution, INC count (`src/grades.js`). Setup in `classes.grade_config`,
  "Copy to other classes": only the grade table (`copyWhat` default: scale, INC, failing grade, CQI %; their columns
  stay) or everything (`copyWhat: 'all'`, without exam links). Download Excel: `src/xlsx.js` (a small
  xlsx writer, formulas included; checked with LibreOffice). Teacher-only; no summary sheet across sections (owner's choice).
- **Help this student** (Results → Answers, for an attempt not submitted): extra time / **Let them continue** after a
  void or a crash (same questions, the server's saved answers come back; the student reopens within 30 min,
  `resume_until`), **Submit these answers** (the draft saved on the server), **Upload an answer file** (the student's
  "Save a copy of my answers" file from the offline screen), **Count as on time**. Each is logged in the events.
  After a void, Let them continue also resets the camera and tab warnings to zero. The void copy the exam page keeps in
  localStorage (`exam-void:<examId>`, sent again when the page opens, in case it was voided without internet) is removed
  once the server has it, and a re-sent void (`resend: true`) is ignored once the teacher has helped (`TEACHER_HELP`):
  before this fix a student who was let continue was voided again by their own browser.
  Unexpected errors on the exam page are reported (PAGE_ERROR, "⚠ Page problem" in Results).
- **Results**: search, status filter, sort (name, started, finished, time taken, score), notes (void reason, camera
  and tab warnings, reconnects, device), answers per student with grading (essays), **essay grading sheet**
  (`GET /exams/:id/essays.csv`: one row per essay of a submitted attempt, a code `E<8 hex of attempt id>.<8 hex of
  question id>` and "Student n" instead of names, so it can go to an AI; filled-in Points/Comment uploaded with
  `POST /exams/:id/essay-scores`, a preview first, saved with `save: true`; points outside 0..max are not saved; the
  comment is kept in `responses.feedback`, teacher-only; scores recalculated by `recalcAttempt`; owner's choice: grading
  with any AI outside the site, no AI key on the server for now), **Release scores / Hide scores** on the Results
  page (`POST /exams/:id` with only `showScore`, same `show_score` as the editor tick box), events log, **camera
  snapshots**, Allow retake, Not started list, CSV downloads (results, **scores per question** — `export.csv?perq=1`: one row per attempt, one column
  per question with its points (header "Part I No. 1 (QID)" in the exam's order, grouped by part; blank if that student didn't
  get it, "to grade" for ungraded essays), a "Max points" row, part scores, total/max/percent — and all answers).

- **Teacher's manual** at `/manual` (linked in the teacher menu): step-by-step guide with annotated screenshots
  (`public/manual/`; screenshots are generated from a demo site, so re-capture them when screens change). The same
  manual as an e-book: `public/manual/exam-wizard-teachers-manual.pdf` (cover, contents with page numbers, bookmarks; built
  from the page with Chromium's PDF printing; rebuild it when the page changes).

### Teaching teams, shared exams and paper exams (December 2026)
For departmental exams (several sections of one course, 200+ students): one teacher makes the exam, the others print it.
- **Points per blank** (FIB with several blanks): optional, e.g. 2, 2 and 6 (`questions.blank_points`; editor: a pts box
  per blank, the question's points become their total; CSV `Points` = `2 ; 2 ; 6`). Empty = equal shares. Grading adds
  the points of the correct blanks; the exam screen and papers show the points of each answer line.
- **Teams** (`👥 Team` page, `src/routes/team.js`, `public/assets/team.js`): a teacher makes a team and adds other
  teachers by email (they get an email). Teammates can share exams with each other.
- **Sharing an exam** (exam editor → *Share with my team*): only the author's own exams can be shared. The other teacher
  gets it in their **inbox** (a number on the Team link, plus an email) and can preview, **Accept** (choose their
  class(es)) or **Decline**. Accepting makes a **linked copy** (`exams.shared_from`, `bank_owner`, `shared_version`) in
  their class, unpublished: the questions, title, options and random picks stay the author's (questions are read from
  the author's bank); the receiver sets only class, open/close times, password and *show score*. When the author
  changes the exam, the copy shows *Updated by the author* and **Take the update**. The author's Team page lists who
  accepted, with students, submissions and average. An author can't delete a question that a shared exam uses.
- **Online settings hidden for paper exams**: with *Paper* chosen, the editor hides the time limit, password, *How
  questions are shown* and *Security* (`[data-online]` in `teacher.js`; they don't apply: the exam is on paper, key-in has
  no timer or checks) and shows a hint to set *Opens* to the exam start; the shared-exam page hides the password too.
- **Paper exams** (exam editor → *Internet at the exam place* → *Paper*; `options.paperMode`): each student gets a printed
  paper with a **code** (XXXX-XXXX, no look-alike letters; `papers` table). Results → **Papers**: *Make papers* deals one
  paper per student; across all sections of a shared exam the least-used question versions go first and no two
  students get the same set (`core.dealPaper`), and the panel says how many papers can be made without repeats.
  *Download all papers* gives a zip with one PDF per student named `Name - CODE.pdf` (`public/assets/paper.js` draws
  the pages in the browser: page → picture → PDF, no server work); also *Print all*, the **class list with codes**
  (print or CSV), one PDF per student and *New paper* (not after keying in).
  A paper keeps the questions and order it was dealt with (question text, points, format and instructions are read
  fresh at each download). Each paper and set stores `deal_fp`, a fingerprint of the question setup (questions, picks,
  parts, order, sets); when the exam's setup changes, the panel warns "N papers are out of date" and **Remake papers**
  (`POST …/papers {remakeAll}`) deals every paper nobody has opened for keying in again, **keeping the codes**. With
  sets, the sets are made again only while this is the only section using them and nothing was keyed in.
  Question pictures are loaded and their sizes noted before the pages are laid out (each `<img>` gets its width and
  height), so a picture still loading can't make a problem and its answer lines run over the page footer (fixed Dec 2026).
  To save paper, pictures print at most 75% of the text width (max 248 px high), and a problem with 3 or more answer
  lines puts them in two columns ("Under load:"-style lead lines span both). Part letters a) … z), (a) … (z) and
  i) … x) are recognized (j–z in brackets only when not glued to a word, so "current(s)" is not a letter).
  A problem that doesn't fit at the bottom of a page is split (`splitProb` in paper.js): the question and its picture
  stay with the answer lines that fit (plus the rest of the page as solution space), and the other answer lines and
  the solution box continue on the next page under "n. (continued)". A lead line ("Under load:") stays with its line;
  a problem without a picture moves whole when not even one answer line fits.
  When at least 75% of the chosen solution space is left on the page (50% in Compact), the solution box stays there
  (it takes the rest of the page) instead of continuing on a new page.
- **Paper format** (exam editor → Printed papers → *Paper format*, `options.paperFormat`): **Standard** (cover page,
  then the questions) or **Compact** (saves paper, for short quizzes): no cover page; page 1 starts with a small box
  (title, course, date, score ___ / total, receipt code, the instructions on one line, number of pages), narrower
  margins, 13 px print, a narrower answer column, and multiple-choice choices of up to 18 characters in 4 columns.
  The name, ID and code stay at the top of every page. Since the questions show on page 1, hand the papers out face down.
  (Also fixed: long choices now really go one per line, `pp-one`.)
- **The paper** is **long bond paper, 8.5 × 13 in**. Page 1 is a cover with only the name (in capitals, like on the class list and each page header), ID number, course, code,
  instructions, the score box, a receipt line and *Do not turn this page until your teacher says to start*: no
  question shows on it. The questions start on page 2; every page has the name, ID and code at the top and
  *Page n of N* + signature at the bottom. Objective items have an answer line on the left; problems have one answer
  line per blank (label, unit, points) and a *Solution* box (none / quarter / half / full page); essays get ruled lines.
  Option *I'll print on both sides* (`paperTwoSided`) leaves the back of the cover blank so no question shows through.
- **Fixed sets** (option *Papers*: `paperSets` 2–10; 0 = every student different): instead of a different paper per
  student, a few sets (Set A, B, C…) are made once for the whole group (`paper_sets` table; all sections of a shared
  exam use the same Set A) and given out at random, evenly (the set given least so far, random among ties; students
  taken in a random order). Everyone with Set A has the same questions, order and choice letters (the set's `seed`
  replaces the paper id as the shuffle seed), but still their own code, so key-in works the same. The set shows on
  the cover (*SET B*), on every page, in the class list (printed and CSV), on the key-in screen and in the papers panel
  (how many of each set). **Answer keys (per set)** prints one sheet per set, numbered as on the papers (MC letter and
  choice, TRUE/FALSE, each blank's answer, points) for checking by hand. Changing the number of sets later only
  affects new papers; existing sets are not remade.
  Option **Hide the set from students** (`paperHideSet`): the set is left out of everything students see (papers,
  printed class list, key-in screen), so they can't tell which set a classmate has; the teacher still sees it in the
  Papers panel, the CSV class list and the answer keys. (The codes are random, so they don't give the set away.)
- **Key-in** (`/keyin`, `public/keyin.html`, `public/assets/keyin.js`, `src/routes/papers.js`): after writing on paper,
  the student types their code on a laptop (their own while signed in, or a teacher's **key-in station** link that
  needs no sign-in, Results → Papers → *Key-in stations*), sees their name, has a photo taken (option, `paperPhoto`;
  no camera = flagged *No photo*), keys in the answers, reviews and submits,
  and gets a receipt code to write on the paper. Only once per paper (unless *Allow retake*), only in the exam's
  open/close window, only for the station's section; wrong codes are rate-limited. Paper exams can't be started online.
  Three key-in settings (exam editor → Printed papers → *Keying in the answers*), each can be turned on or off:
  - **Note when the student leaves the key-in page** (`paperFlagLeave`, on by default): blur / page hidden on the answer
    and review screens, back after 1 s or more → `action: 'left'` → a `LEFT_WINDOW` event "Recorded: left the key-in
    page … for N s" (max 100 per attempt); Results show *↗ Left the key-in page N×*; the student sees "You left this
    page N times". Never voids (a voided key-in would leave a finished paper without a score). Browsers can't block
    Alt+Tab; only Safe Exam Browser can.
  - **Key in only at the key-in station** (`paperStationOnly`): signed-in students get `STATION_ONLY`; My Exams says to
    key in at the laptop in the room. Closes the "re-solve at home and key in better answers" gap.
  - **Time limit for keying in** (`paperKeyinMinutes`, 0–180, 0 = none): `attempts.deadline` is set at "Yes, this is
    me" (reopening doesn't restart it; reopening after deadline + 1 min → `TIME_UP`, the teacher gives more time with
    Help → extra minutes); a countdown on the answer/review screens; at zero the typed answers are sent by themselves
    (`timeUp`, event "sent by itself"); a submit more than 2 min after the deadline is still graded but marked *Late*.
  - **Students also type their essays** (`paperTypeEssays`, off by default): a text box per essay on the key-in page
    ("word for word as on your paper"; word count; shown on the check screen); saved as the essay answer, still graded
    by the teacher (Answers, or the essay grading sheet, which then has the text). The teacher compares it with the
    paper. Off: essays stay on the paper and anything sent for an essay is dropped by the server.
  Decision: these replace "no integrity checks at key-in" — the key-in page shows the question text, so without them
  a student keying in from their own account later could look up or re-solve answers.
- **Reading answers from photos or scans** (`src/paper-reader.js`, Google Gemini through its OpenAI-style endpoint,
  `GEMINI_API_KEY` in `~/exam-wizard/.env`; model in the setting `paperReadModel`, default `gemini-3.5-flash`, switched by
  itself to a current "flash" model when Google retires it). Owner's decisions: **the printed paper format stays as it is**
  (no bubble sheet); **free Gemini key** (on the free plan Google may use the photos; daily/minute limits); **both** the
  student and the teacher can scan. The AI only copies what is written (never solves), unreadable = left empty; MC letters,
  T/F, single blanks and problem boxes (essays only with *Students also type their essays*). A person always checks:
  answers read from photos are marked "read from the photo: check it" until changed.
  - **Student at the key-in station** (exam option *Students can scan their paper with the camera*, `paperScan`, on by
    default; shown only when the key is set): a **Scan your paper** box on the answer screen — camera (back camera on
    phones) or *Choose photos or PDF*; *Read the answers* → `POST /api/keyin {action:'read', images}` (JPEG data URLs,
    ≤ 2000 px, ≤ 12 pages; the key-in router parses its own JSON up to 30 MB). At most 5 reads per paper (teacher 20).
  - **Teacher**: Results → Papers → **📷 Key in from scans or CSV** opens `/keyin?exam=ID` signed in (teacher mode: no
    photo of the person, no time limit or window, no leave flags; logged "keyed in by the teacher"). Upload a whole stack
    (JPG/PNG/PDF, any order; PDFs are turned into page images in the browser with pdf.js, `public/vendor/pdfjs/`):
    each page → `action:'findcode'` (AI reads the code printed on every page) → a list of papers with their pages, plus
    pages whose code wasn't readable (type the code to add them). *Key in* opens the paper and reads its pages at once.
    Uploads can be done in batches: each upload adds to the same list (kept in the page until it is closed). Google's
    free limits: per minute → the page waits 60 s by itself and continues (up to 5 times, `READ_LIMIT`); per day
    (resets at midnight Pacific time) → it stops, the pages not read stay listed with **Try them again** (`READ_LIMIT_DAY`).
  - **CSV of answers typed by the teacher** (owner's request: scan/read the papers themselves, least typing, only verify):
    on the same teacher page, *Download the CSV template* (`GET …/papers/answers.csv`: one row per paper with code and
    name, one column per number as printed, e.g. "Part I No. 1", from `reader.labels`; essays only with typed essays) →
    fill in (MC = the letter on that student's paper, T/F, blank answer, several blanks separated by ";") → *Upload the
    filled-in CSV* (parsed in the browser, `,` or `;` separated; each code checked with `lookup`) → the papers appear in
    the list (tag CSV); *Key in* fills that paper's answers (`action:'table'`, `reader.toAnswers`), marked "from the CSV:
    check it", and the teacher compares with the paper and saves. Works without the Gemini key.
    Several blanks may be written "a) 202; b) 0.17; c) 5": the labels are taken off and each answer goes under its letter.
  - **Key in again** (teacher only): a paper already keyed in shows *Key in again* (list, or "Already keyed in" screen) →
    `again: true` on open/table/read/submit; the same attempt is regraded (old responses deleted except essays already
    graded, then the score is recalculated; submitted time kept); event "Answers keyed in again by the teacher (score
    was …, now …)". Owner's request after a CSV with "a) …" labels was keyed in with the labels in the answers.
  - **Scored papers** (owner's request): Papers panel → *Scored papers* box (when some keyed in) and *Scored* / *Summary*
    per student. `GET papers/content?scored=paper|summary` (`scoredContent`: last SUBMITTED attempt of each student, its
    `paper_id` paper; `marksOf` turns the responses into the answer as written on that paper — MC letter in the paper's own
    choice order, blanks with their own ✓/✗ parsed from "(1) v ✓   (2) v ✗" — plus points). Drawn by `paper.js`: the same
    paper with the answers in black on the answer lines (owner's choice), ✓/✗ in red, the points circled in red next to each question's points, the
    cover's Score column and a red SCORED stamp; or `summaryPages` (no question text, choices or pictures: number as on
    the paper, answer, ✓/✗, points, part subtotals, score — like the key-in check page). Partial points: no mark, only the
    points; ungraded essays "to be graded". **Release** to students: `exams.scored_release` '' / 'summary' / 'paper'
    (select in the box; `POST papers/release`); My Exams then shows *My scored answers (PDF)* (and *My scored paper (PDF)*
    for 'paper') via `GET /api/student/exams/:id/scored` and `/qimage/:qid` (student router from papers.js). With
    'summary' the student never gets the questions, even if they ask for the paper. PDFs are made in the browser (zipAll).
  - The page photos are kept with the attempt (`attempt_snapshots.kind = 'page'`, event PAGE; deleted with the camera
    pictures 30 days after the exam closes) and shown in Answers → *Photos of the paper*; event `PAGE_READ` says how many
    answers the AI read. Tests use a stand-in reader (`reader.setMock`).

### Home page (`public/index.html`)
- Sections: student dashboard picture, how it works, security levels, **NEW: teaching teams and departmental exams**
  and **NEW: grade sheet**, each with a **teaser video** (`public/assets/teaser-team.mp4` ~70 s, `teaser-grades.mp4`
  ~35 s, H.264 without sound, posters `teaser-*.webp`), then features and prices. The videos play (muted, looping) only
  while on screen and aren't downloaded before (`preload="none"`; a visitor who pauses one keeps it paused; reduced
  motion: no autoplay). They are recorded from the real site with made-up people by `node tools/teaser-video.js`
  (Playwright + ffmpeg, a throw-away database; captions and a visible pointer are drawn on the page): re-record when
  those screens change. Remove the *New* pills when they are no longer new.

### Exam integrity (exam screen, `public/exam/`)
- **Leaving the exam** (tab switch, minimize, Alt+Tab, clicking another app): voids at once, or after
  On tablets and phones, typing or tapping on the exam page proves the student is there: the page may report "no
  focus" while the on-screen keyboard, dictation or Scribble is in use (an iPad student got warnings while typing), so
  a blur there waits 5 s and is cancelled by any input on the page; leaving the app (page hidden) counts as before.
  **Tab/window warnings** (per exam, default 0). One warning per time away; staying away > 1 minute voids.
  Or **only record it** (`focusRecordOnly`, a tick box under the security settings; owner's request for practice and
  open-notes exams): leaving is logged once per time away ("Recorded (allowed in this exam)"), no warning, never voids
  (the server checks it too); the rules screen says so; Results show "Left the exam page n×" (`left_count`).
- **Second monitor** (`screen.isExtended`): blocked before start, voids during the exam.
- **Reload / closed page**: reconnect window (default 60 s, max 3 times); the timer keeps running.
- **Unstable internet** (per exam, on by default: "If the internet drops: keep going"): the open exam page keeps
  running and checking without internet; answers are kept on the device (and as a draft on the server whenever there
  is a connection, "✓ Saved"); the page has a token so the server can tell "internet dropped" (logged as OFFLINE,
  `offline_ms`) from "page closed" (reconnect rules). Finished while offline: "Your exam is finished… keep this page
  open", sent automatically when the internet is back; on time if finished before the deadline and sent within
  `offlineSubmitMinutes` (default 60), shown as "Sent after the internet came back" (`sent_late`). The old rule
  (void after the reconnect window) is still a choice.
- **Copy/paste/right-click** blocked (option). Answer keys never reach the browser; grading, time limits and locked
  answers are checked on the server.
- **Devices**: hardware check that "desktop site" mode can't hide: main pointer is touch and can't hover → phone
  (screen short side < 520) or tablet. Checked on real Brave and Chrome on Android. `/device-check.html` shows
  what a device reports.
- **Camera** (MediaPipe in the browser; nothing is streamed or recorded): face present, camera covered, more than
  one person, **phone visible**; a lowered head (writing) counts as present. **Camera grace** (seconds a problem must
  last, default 3) and **Camera warnings** (default 1) per exam. A small **snapshot** (≈5–15 KB JPEG, max 10 per
  attempt) is saved when the camera flags something. Optional **random snapshots** (per exam, default 6 per hour when
  turned on; one at a random moment in each part of the hour; 240 px grayscale ≈3–5 KB; the server refuses more
  than the hourly number). Students are told on the rules screen. Rules screen reminds students to keep calculators
  flat (a calculator held up can look like a phone).
- **Microphone clips** (per exam, off by default; `audioClips`, `audioMinutes` 1–5, default 2; `public/exam/mic.js`): works
  with or without the camera. Rules screen tells students; a Microphone check (sound bar must move, optional 3-second
  record-and-play-back) gates Start. During the exam: 20-second clips (Opus/WebM at 24 kbps ≈ 60 KB; Safari mp4), one in
  each equal part of the exam (time left, or until it closes; 60 min if neither) at a random moment, or earlier when the
  loudness stays high ~2 s (event `SOUND`, else `RANDOM`). Server action `audioClip`: ≤ 400 KB, the attempt's total
  seconds ≤ minutes×60 (+5), also accepted up to 2 min after submit/void. Stored like snapshots (`attempt_snapshots`,
  kind `audio`, `secs`), files only (never in the database), streamed with range requests. Not with offline (downloaded)
  exams. Needs `Permissions-Policy: microphone=(self)` (server.js) and `allowAudioCapture` in the SEB settings.
  **Download pictures & sound** (`src/evidence.js`): Results → "⬇ Pictures & sound (.zip)" (a folder per student and a
  list) and per student in the answers window; each folder has an `index.html` with the pictures, players and events.
- **Snapshot storage and deletion** (`src/snapshots.js`): picture files on the server disk (`SNAPSHOT_DIR`, default
  `~/exam-wizard/snapshots`, outside the app folder), one database row each (picture in the row only if the disk
  fails). Deleted permanently when the exam or its class is archived (the teacher is warned with the count), and
  30 days after the exam closes; clean-up runs at most twice a day when a teacher opens the exam list (never wakes
  the database by itself) and also removes files of deleted exams/students.
- Students are **not told** the bank size or that sets are random; they only see their own question count.
- **Results report for students** (when "Show score" and the exam option `showRank`, default on): score as a big
  percent, Rank n/N, percentile rank ((below + ½·equal)/N), class mean, median, standard deviation (population),
  from each student's latest submitted attempt (`core.rankOf`); "current" while the exam is open, attempts are in
  progress or essays are ungraded; on the result screen after submitting and on My Exams, with **Print my result**.
- **My Exams and offline exams**: an "📥 Offline exam" label, an "Offline exam" tile and a box above the start button
  with **Download for offline** (opens `/exam?id=…&download=1`, which downloads at once); "✓ Downloaded on this
  device" afterwards (checked in the browser's IndexedDB). The online start becomes "Start online now".

### Accounts
- Sign-in with Enter; signed-in visitors go straight to their page. Profile (name, student number, school,
  picture cropped to ~10–30 KB, password).
- **Password help**: admin reset gives a temporary code that works in any letter case or with a trailing space,
  clears the sign-in lock, and forces a new password; **Forgot password?** emails a one-time 1-hour link (when SMTP
  is set up; Gmail app password).

### Payments (built, currently hidden)
- Site settings switch "Show payment options to teachers" (off). When on: credit packages, bank transfer, PayPal
  (PayPal.me link, or automatic PayPal checkout with API keys), GCash/other, QR codes instead of account numbers,
  receipt pictures. When off, teachers see **Request an access code**, approved in Admin → Credit requests.
- **PayMongo checkout** (owner applied Dec 2026; `src/paymongo.js`, `src/payments.js`): GCash, Maya, cards, QR Ph
  (`paymongoMethods` setting). Needs `PAYMONGO_SECRET_KEY` (sk_test_/sk_live_) in the server's `.env` and the Site
  settings switch "PayMongo". PayMongo's dashboard has no webhook page, so Site settings has **Connect payment
  notifications** (POST `/api/admin/paymongo/webhook`): it makes or reuses the webhook through PayMongo's API and keeps
  its signing secret in the settings table (`paymongoWebhook_test` / `_live`, not in DEFAULTS, cached in memory);
  `PAYMONGO_WEBHOOK_SECRET` in `.env` overrides it. The teacher is sent to PayMongo's checkout page; one
  `paymongo_checkouts` row per checkout (open → paid / held). Credits are added when the teacher comes back
  (`/teacher?paid=1#account` → POST `/api/teacher/paymongo/confirm`) or by the signed webhook
  `POST /api/paymongo/webhook` (event `checkout_session.payment.paid`, mounted before the API's same-site check),
  whichever comes first; both ask PayMongo for the checkout itself. Paid amount ≠ the checkout's amount → a pending
  credit request for the admin. Prices must be in PHP, min ₱20. Admin Site settings shows the webhook address.
- **Policy pages** (PayMongo's requirements): `/about` (nature of business, products), `/pricing` (packages in PHP,
  free accounts), `/terms`, `/privacy` (Data Privacy Act RA 10173, 30-day snapshot/clip retention), `/refunds`
  (unused credits refundable within `refundDays`, no returns, cancellation, **no recurring payments** clause).
  Built in `src/policies.js` from cached settings incl. `businessName/Email/Address/Phone`; linked in the sign-in
  page footer and the Buy credits panel. The text is a plain-language draft for the owner to review.

## How it's built
- Node 22, Express 5, `pg`; PGlite for local runs/tests. No front-end build step: plain HTML/CSS/JS in `public/`
  (`assets/common.js` has `App.api`, dialogs, toasts, top bar).
- Main files: `server.js`, `src/db.js`, `src/schema.sql`, `src/auth.js`, `src/settings.js` (cached in memory),
  `src/exam-core.js` (exam options, grading, random sets, devices), `src/mailer.js`, `src/paypal.js`, `src/paymongo.js`, `src/policies.js`,
  `src/routes/{auth,admin,teacher,student,attempt}.js`, `public/exam/{app,camera}.js`, `public/exam/preview.*`.
- Exam options live in the exam's `options` JSON (`examOptions()` in `exam-core.js` sanitizes them): reconnect,
  focus grace, tab/window warnings, camera grace/warnings, phone/head detection, snapshots, type picks, etc.
- Security: hashed session tokens in HttpOnly cookies, bcrypt, `X-Requested-With: fetch` on API calls (CSRF),
  sign-in throttle, security headers, uploads checked for type and size.

## Hosting, cost and limits
- Own Ubuntu server (AWS, Singapore, ~1 GB RAM with swap) shared with other websites behind nginx; app runs as the
  `exam-wizard` systemd service on 127.0.0.1 with its own Node.js; HTTPS by certbot; deployed by GitHub Actions on
  every push to `main` (tests first, rollback if it doesn't start). Set-up scripts in `deploy/`.
- **Web address: https://quiz.abnjworks.com** (moved from quiz.karmsys.com in Dec 2026, when that domain was suspended by
  its registrar). The address is in `deploy/site-domain`; on each deploy `deploy/change-domain.sh` adds an nginx file for
  it, gets HTTPS with certbot once DNS points to the server, then sets DOMAIN/PUBLIC_URL in `~/exam-wizard/.env`. To move
  again: change that file and push. Sign-ins, offline downloads and theme choices are per address (students sign in again).
  Afterwards the old address forwards every page to the same page of the new one (`deploy/forward-old.py` adds
  `return 301 https://<new>$request_uri;` to the old nginx file; checked with `nginx -t`, put back if it fails).
- Database: Neon free plan (Singapore), max compute capped at 0.5 CU. Watch **Usage → Compute** (100 CU-hours a
  month); page views and idle tabs no longer wake the database. For 1000 students, Neon's paid plan or moving
  PostgreSQL onto a bigger (2 GB) server are the next steps.
- **Backups** (`src/backup.js`): nightly at about 2 AM (site time zone), JSON-lines gzip in `~/exam-wizard/backups`
  (`BACKUP_DIR`), newest 14 kept; Admin → Site settings lists them (Download, Make a backup now; site owner only).
  Restore into an empty database: `DATABASE_URL=… node deploy/restore-backup.js FILE`.
- **Updates never interrupt an exam**: `deploy/remote-deploy.sh` asks the app (`/deploy-check`, local only) first and
  waits (up to 80 min) while students are taking an exam; Admin → Site settings → **Pause site updates** (exam week)
  stops deploys until it is turned off (then re-run the deploy in GitHub Actions).
- Load test (150 students at once): sign-in is the heaviest step (bcrypt); exam actions are light.

## Decisions and why
- Students never see correct answers (only the total score, if allowed): keys stay on the server.
- Sound: no live audio monitoring or voice "detection" that voids (can't tell who is talking; false alarms in labs).
  Instead optional short microphone clips the teacher listens to (owner's request: default 2 min, max 5, kept 30 days),
  disclosed on the rules screen. No video recording; only small snapshots (Philippine Data Privacy Act).
- Archiving an exam doesn't change what students see; archiving a class hides it from them. Both delete the camera
  snapshots (to save space and keep personal data no longer than needed).
- **Sign-up spam check** ("I'm not a robot", `src/human.js`, `public/assets/human-check.js`): no outside service or keys.
  Ticking the box (or pressing Create account) gets a signed puzzle from `GET /api/auth/human` (salt with a 10-minute
  expiry, sha256 hash of salt + a secret number 0–60000, HMAC with a key made at each start) and the browser finds the
  number with WebCrypto (about a second). `/register` checks it before touching the database: valid signature, not
  expired, correct number, used once (in memory). Also a hidden "website" field robots fill in, and at most 80 sign-ups
  per internet address per hour (a class at school shares one address). Chosen over Google reCAPTCHA / Turnstile: works
  on slow connections, no picture puzzles, nothing about students sent to another company. If bots get through anyway:
  raise the puzzle size or add Cloudflare Turnstile.

- Paper exams are drawn in the teacher's browser (not on the server): no PDF library or server CPU on the shared
  server, and pictures/math look exactly like on screen. Long bond paper (8.5 × 13 in) because that is what the
  school uses. Shared exams stay linked to the author (not copied) so all sections get the same exam and updates.

## Open ideas (not built)
- Faster phone checks (every 0.5 s) on fast computers.
- Nightly database backups to S3 / server; moving the database to the server after a memory upgrade.
- Sending scores back to Google Classroom.
