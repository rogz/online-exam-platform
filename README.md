# Exam Wizard

A website where **teachers** build and publish exams and **students** take them from one dashboard. Live at
[quiz.abnjworks.com](https://quiz.abnjworks.com). It runs on its own server with a PostgreSQL database (Neon), so it
needs no Google Sheets. It replaces the earlier Google Sheets version ([rogz/WebApp-for-Online-Exam](https://github.com/rogz/WebApp-for-Online-Exam)).

- **Students** sign up for free, join classes with a class code, and see every exam from all their classes in one side panel: *In progress, Open now, Upcoming, Completed, Expired*.
- **Teachers** sign up, then publish exams using an **access code** (free days of access) or **credits** (1 credit per 30 minutes of exam time), or a **day pass** (unlimited exams for 1, 7 or 30 days).
- **You (the admin)** create access codes, approve credit purchases, and manage teachers, students and site settings.

**Online exams:**
- security levels in one click (Practice, Standard, Strict);
- tab-switch, Alt+Tab, full-screen and second-monitor detection;
- camera face, phone and hands checks with snapshots;
- **Safe Exam Browser** for strict exams;
- exam passwords, time limits and windows;
- random sets per topic and type;
- math that looks like a textbook;
- a weak-internet mode and a full **offline mode** (download ahead, hand in with a receipt code or QR).

**What's new:**
- **Teaching teams:** share an exam with the other teachers of a subject; each one accepts it into their own class and keeps their own results.
- **Printed-paper exams:** one paper per student with a code, on 8.5 × 13 in long bond paper, either all different or **Set A, B, C** with an answer key per set. "Download all papers" gives one PDF per student, plus a class list.
- **Key-in:** students key in the answers from their paper (on their own account, or at a **key-in station** in the room). Optional extras: a time limit, a note when they leave the page, typed essays, and a photo.
- **Points per blank** in fill-in-the-blank questions (e.g. 2 + 2 + 6).
- **Grade sheet** for every class, in the teacher's own format:
  - categories, weights, CO/ILO codes;
  - exam scores filled in by themselves;
  - equivalent grade and PASSED / INC / FAILED;
  - course outcome attainment;
  - Excel download with the formulas in.

---

## What each person can do

| Who | Can do |
|---|---|
| **Student** (free) | Sign up · join classes with a code · see all exams in one list · take exams · see scores (if the teacher allows) |
| **Teacher** | Create classes (each gets a 6-character join code) · question bank with **folders and subfolders**, pictures, topics, CSV import/export (optional Folder column, e.g. `EEE 150/Midterm`) · exam editor with every option · publish (needs access or credits) · results with essay grading, retakes, event log, CSV downloads · redeem codes · request credits |
| **Admin** | Add other admins (promote a teacher, or create a new admin account) · create access codes (days or credits, single or shared, with expiry) · approve or reject credit requests · give access directly · reset passwords · disable accounts · site name, time zone, sign-up switches, payment instructions |

**Credits:**
- New teachers get **5 free credits** when they sign up (change or turn off in Site settings → Free credits for each new teacher).
- Publishing costs 1 credit per 30 minutes of time limit (untimed and paper exams: 1), unless the teacher has a day pass or days of full access. Making a published exam longer costs only the difference. Change the minutes per credit and the day-pass prices in Site settings.
- Editing, unpublishing and re-publishing that exam later is free.
- Teachers pick a package (e.g. 10 credits for ₱100) and a payment method: **bank transfer**, **PayPal** or **GCash / other**.
- For bank transfer and GCash, the teacher sends the money, then enters the reference number and can attach a picture of the receipt. You approve the request once you've checked the payment.

### Payments setup
In **Admin → Site settings**:
- **Credit packages:** one per line, `credits = price` (e.g. `10 = 100`). Set the currency (PHP, USD …).
- **Bank transfer:** tick it and type your bank name, account name and account number.
- **PayPal:** tick it and enter your PayPal.me link (e.g. `https://paypal.me/yourname`). Teachers send the money there and you approve the request, as with a bank transfer.
- **GCash / other:** tick it and type the instructions.

**Automatic PayPal checkout (optional):** teachers pay by PayPal or debit/credit card and their credits are added at once, with no approval needed.
1. Sign in at developer.paypal.com with your PayPal **Business** account → **Apps & Credentials** → **Create App**.
2. In Render, open the service → **Environment** and add `PAYPAL_CLIENT_ID` and `PAYPAL_CLIENT_SECRET` from that app.
3. To try it first with fake money, use the **Sandbox** keys and also add `PAYPAL_ENV` = `sandbox`. Switch to the **Live** keys and remove `PAYPAL_ENV` when you're ready.

Site settings shows whether automatic checkout is on. If a PayPal amount doesn't match the package, the payment is held as a request for you to check. Keep the secret key only in Render; never paste it into chat or into the code.

### Reading paper answers from photos (Google Gemini)
Students (at the key-in station) and teachers (Results → Papers → **Key in from photos or scans**) can let the site read the answers on photos or scans of the printed papers. It needs a free Gemini key:
1. Make a key at https://aistudio.google.com/apikey (signed in with a Google account).
2. On the server, add it to `~/exam-wizard/.env`, then restart: `sudo systemctl restart exam-wizard`.
   ```
   GEMINI_API_KEY=...
   ```
Without the key, keying in works as before (typing). Never paste the key into chat or into the code.

### PayMongo (GCash, Maya, cards, QR Ph)
Teachers pay on PayMongo's own page and their credits are added automatically.
1. In the PayMongo dashboard → **Settings** → **Developers**, copy the **secret key** (`sk_test_…` to try with test payments, `sk_live_…` once your account is activated).
2. On the server, add it to `~/exam-wizard/.env`, then restart: `sudo systemctl restart exam-wizard`.
   ```
   PAYMONGO_SECRET_KEY=sk_test_...
   ```
3. In **Admin → Site settings**: tick **Show payment options to teachers** and **PayMongo**, keep the currency **PHP**, fill in **Business details and policies**, and save.
4. Click **Connect payment notifications** there (PayMongo's dashboard has no webhook page, so the site makes it for you). Then credits are added even if a teacher closes the page right after paying.

When your live key arrives, replace the test key in `.env`, restart, and click **Connect payment notifications** once more (test and live have separate notifications). Never paste the keys into chat or into the code.

The pages PayMongo asks for are at `/about`, `/pricing`, `/terms`, `/privacy` and `/refunds` (linked at the bottom of the sign-in page). They are built from your Site settings. Read them over and change anything that doesn't fit your business.

---

## Put it online for free (Render + Neon)

You need free accounts on **GitHub**, **Neon** (database) and **Render** (web hosting).

1. **Database (Neon):** sign up at neon.tech → **Create project** (region: Singapore) → copy the **connection string**. It starts with `postgresql://` and ends with `?sslmode=require`.
2. **Website (Render):** sign up at render.com with GitHub → **New → Blueprint** → choose this repository. Render reads `render.yaml` and asks for:
   - `DATABASE_URL`: the Neon connection string
   - `ADMIN_EMAIL`: your email (this account becomes the admin)
   - `ADMIN_PASSWORD`: your first password (change it after signing in)
3. Click **Apply**. After a few minutes the site is live at `https://online-exam-xxxx.onrender.com`.
4. Sign in with your admin email, go to **Site settings**, and set the site name and payment instructions.

**Free-tier limits to know:**
- **Render (free):** the site goes to sleep after 15 minutes with no visitors. The first visit after that takes about a minute to wake it. **Before an exam, open the site yourself a few minutes early.** For heavy use, Render's paid plan ($7 a month) never sleeps.
- **Neon (free):** 0.5 GB of database space. That holds a lot of questions and results. Pictures are stored in the database too, so keep them small: uploads are already shrunk to 2 MB or less, and typical photos are 100–300 KB.

### Use your own address (e.g. quiz.abnjworks.com)
1. In Render: open the service → **Settings → Custom Domains** → add `quiz.abnjworks.com`.
2. At your domain's DNS provider, add the **CNAME** record Render shows you (Name `quiz` → value `online-exam-xxxx.onrender.com`).
3. Render sets up HTTPS automatically. HTTPS is required for the camera and monitor checks.

---

## Your own server (deploys on every git push)

The site can run on your own server (e.g. AWS EC2, Ubuntu). GitHub tests every push to `main`, then copies the site to the server and restarts it (`.github/workflows/deploy.yml`). If a new version fails to start, the previous one is put back automatically.

There are two set-ups:
- **`deploy/setup-shared.sh`: a server that already runs other websites with nginx.** Exam Wizard runs as a background service on a free local port with its own copy of Node.js; the database stays on **Neon**; nginx gets one new file for your web address; HTTPS comes from Let's Encrypt (certbot). Other sites are not touched. It can also add swap space on small servers.
- **`deploy/setup.sh`: a server only for Exam Wizard.** Docker with PostgreSQL on the server and Caddy for HTTPS, an optional data copy from Neon, and daily backups.

**One-time set-up**
1. **Open the ports:** the server's security group must allow **22** (SSH), **80** and **443** (web).
2. **Add three GitHub secrets:** repository **Settings → Secrets and variables → Actions → New repository secret**:
   - `SSH_HOST`: the server's IP address
   - `SSH_USER`: `ubuntu`
   - `SSH_KEY`: the whole contents of your `.pem` file, from `-----BEGIN` to the last `-----` line

   Secrets are encrypted and never shown, even in a public repository. Never commit the `.pem` file itself.
3. **First deploy:** **Actions → Test and deploy → Run workflow**. It copies the files to `~/exam-wizard/app` on the server.
4. **Set up the server once:** log in (`ssh -i your-key.pem ubuntu@SERVER_IP`) and run `bash ~/exam-wizard/app/deploy/setup-shared.sh` (or `setup.sh`). It asks for the web address, your admin email and, for the shared set-up, the Neon connection string (not shown on screen; saved only in `~/exam-wizard/.env`, readable by you).
5. **Point your web address to the server** with a DNS **A** record (e.g. `quiz` → the server IP). For the shared set-up, run `setup-shared.sh` again afterwards to turn on HTTPS.

After that, every push to `main` goes live in a few minutes. Useful commands on a shared server: `sudo systemctl status exam-wizard` (is it running?), `sudo journalctl -u exam-wizard -n 50` (recent messages), `sudo systemctl restart exam-wizard`.

-----BEGIN` to the last `-----` line

   Secrets are encrypted and never shown, even in a public repository. Never commit the `.pem` file itself.
3. **First deploy:** **Actions → Test and deploy → Run workflow**. It runs the tests, then copies the files to `~/exam-wizard/app` on the server.
4. **Set up the server once:** log in with `ssh -i your-key.pem ubuntu@SERVER_IP` and run `bash ~/exam-wizard/app/deploy/setup.sh`. It installs Docker, asks for the web address and your admin email, offers to copy your data from Neon (paste the Neon connection string when asked; it is not saved), starts the site and turns on daily backups.
5. **Point your web address to the server:** a DNS **A** record (e.g. `quiz` → the server IP). HTTPS starts on its own once it works.

After that, every push to `main` goes live in a few minutes. Settings live in `~/exam-wizard/.env` on the server. Backups are saved in `~/exam-wizard/backups` every night (14 days); copy one to your computer now and then, e.g. `scp -i your-key.pem ubuntu@SERVER_IP:exam-wizard/backups/FILE .`.

---

## New teacher accounts
In **Admin → Site settings → New teacher accounts** choose: open to anyone, **need an access code or my approval**, or closed. With approval, a teacher who has an access code from you can use the account at once; others send a request, which you approve or decline in **Admin → Teacher sign-ups** (you and they get an email when email is set up).

## Backups and updates during exams
- **Backups:** the site saves a copy of the database every night at about 2 AM in `~/exam-wizard/backups` (the newest 14 are kept). The site owner can download them, or make one at once, in **Admin → Site settings → Safety**. Keep a downloaded copy somewhere else now and then.
- **Restore** (only if something went badly wrong): create a new, empty database (e.g. a new Neon database), then on the server run `cd ~/exam-wizard/app && DATABASE_URL='postgres://…new…' ~/exam-wizard/node/bin/node deploy/restore-backup.js ~/exam-wizard/backups/backup-….jsonl.gz`, put that address in `~/exam-wizard/.env` and run `sudo systemctl restart exam-wizard`.
- **Uptime alert** (recommended): a free service such as UptimeRobot can check `https://YOUR-SITE/healthz` every 5 minutes and email you if the site is down.
- **No updates during exams:** an update waits by itself while students are taking an exam (up to 80 minutes). For exam week, tick **Pause site updates** in Site settings; updates are refused until you untick it (then re-run the waiting deploy in GitHub → Actions).

## Email: "Forgot your password?"
Until email is set up, "Forgot your password?" tells people to ask their teacher or an admin. An admin can reset a password in **Admin → Students/Teachers → Reset password**: the temporary password works in small or capital letters, clears any sign-in lock, and the user must choose their own password right after signing in.

To let people reset their password by email, give the site an email account to send from. The simplest is a Gmail account (up to about 500 emails a day):
1. Use (or create) a Gmail account for the site, e.g. `examwizard.noreply@gmail.com`. Turn on **2-Step Verification** in its Google Account → Security.
2. In the same place, open **App passwords**, create one named "Exam Wizard", and copy the 16 letters (without the spaces).
3. On the server, open the settings file: `nano ~/exam-wizard/.env` and add these lines (with your own values):
   ```
   SMTP_HOST=smtp.gmail.com
   SMTP_PORT=587
   SMTP_USER=examwizard.noreply@gmail.com
   SMTP_PASS=the16letterapppassword
   MAIL_FROM=Exam Wizard <examwizard.noreply@gmail.com>
   ```
   Save with **Ctrl+O**, **Enter**, then **Ctrl+X**.
4. Restart: `sudo systemctl restart exam-wizard`. Then in **Admin → Site settings → Email**, click **Send me a test email**.

Reset links go to `https://` + your DOMAIN (set `PUBLIC_URL` to change it). Each link works once, for 1 hour. Never paste the app password in chat or commit it to GitHub.

## Profiles
Everyone (students, teachers, admins) can click their name in the top bar to open **My profile**: profile picture, name, student number, school, and password. Pictures are cropped to a square and shrunk to about 10–30 KB. Teachers see student pictures in class lists and results. Pictures are only shown to signed-in users.

## Admins
The account set as `ADMIN_EMAIL` is the **site owner**. In **Admin → Admins** you can:
- **Add admin:** enter a teacher's email to promote them (they keep their classes and exams), or a new email and name to create an admin account with a temporary password.
- **Remove admin rights:** the person becomes a teacher again.

Safeguards: other admins can't remove, disable or reset the password of the site owner. Only the owner can reset any admin's password. Nobody can remove their own admin rights.

## Run it on your own computer

```bash
npm install
ADMIN_EMAIL=you@example.com ADMIN_PASSWORD=pick-a-password npm start
```

Open http://localhost:3000. Without `DATABASE_URL`, the site uses a built-in database stored in the `data/` folder.

## Question CSV format
The full format for **Import CSV**, with examples and tips for writing quizzes (also with AI), is in [docs/question-format.md](docs/question-format.md).

## Bringing questions over from the Google Sheets version
In your Sheet, open the **Questions** tab and click **File → Download → Comma-separated values (.csv)**. Then, on the website, go to **Question bank → Import CSV**. The columns are the same: QuestionID, Type, Question, Choices, Answer, Points, Topic, Image. Image links are kept. Uploaded Drive pictures need to be uploaded again in the question editor.

## Tests
`npm test` runs the whole site in a real browser: the admin creates a code; a teacher signs up, builds a class, questions (with a picture and CSV import) and an exam, then publishes; a student joins, takes the exam with a password, and submits; the teacher grades the essay and allows a retake; the retake is voided by a tab switch; and credits are requested, approved and spent. It also covers permission and CSRF checks and the phone layout.
`TEST_DATABASE_URL=postgres://… npm test` runs the same test against a real PostgreSQL server; use an empty database.

## Privacy and security
- Passwords are stored hashed with bcrypt. Sign-in uses secure, HTTP-only cookies and is throttled after repeated failures.
- Every change must come from the site's own pages (CSRF protection).
- Answer keys never reach students' browsers. Grading, time limits, reconnect limits and locked answers are checked on the server.
- Camera checks run in the student's browser; no video is recorded or uploaded. When the camera flags something (e.g. a phone), one small low-quality picture (about 10 KB) is saved as proof for the teacher, at most 10 per attempt. Students are told this on the rules screen, and teachers can turn it off per exam (Advanced settings). Teachers can also turn on **random snapshots** (default 6 per hour, small grayscale pictures); students are told on the rules screen. Snapshots are files in `~/exam-wizard/snapshots` on the server (set `SNAPSHOT_DIR` to change it), and are deleted when the exam or class is archived, or 30 days after the exam closes.
- Under the Philippine Data Privacy Act you are the **personal information controller** for the names, emails and results stored here. Before opening it to other schools, add a short privacy notice (Site settings is a good place to link it), keep regular database backups (Neon keeps 1 day on the free plan), and only give admin access to people who need it.

## Project layout
```
server.js            web server (Express)
src/db.js            PostgreSQL (or built-in database when DATABASE_URL is empty)
src/schema.sql       tables
src/exam-core.js     exam rules: grading, random sets, devices, integrity events
src/routes/          auth, admin, teacher, student, attempt (the exam engine)
public/              pages: home, student dashboard, teacher console, admin console
public/exam/         the exam screen
test/run.js          end-to-end browser test
render.yaml          free hosting on Render
Dockerfile, docker-compose.yml, .env.example   your own server (AWS etc.)
deploy/              server set-up (shared nginx server or Docker), Neon import, backups, deploy step
.github/workflows/   test and deploy on every push to main
```
