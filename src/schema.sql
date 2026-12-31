-- Online Exam platform: database schema (PostgreSQL 14+).
-- Safe to run on every start: everything is "IF NOT EXISTS".

CREATE TABLE IF NOT EXISTS users (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email         text NOT NULL UNIQUE,            -- stored lower-case
  password_hash text NOT NULL,
  name          text NOT NULL,
  role          text NOT NULL CHECK (role IN ('student', 'teacher', 'admin')),
  student_no    text,
  school        text,
  teacher_until timestamptz,                     -- unlimited publishing until this time
  credits       integer NOT NULL DEFAULT 0,      -- 1 credit = publish 1 exam
  disabled      boolean NOT NULL DEFAULT false,
  created_at    timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS sessions (
  token_hash text PRIMARY KEY,
  user_id    uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS settings (
  key   text PRIMARY KEY,
  value jsonb NOT NULL
);

CREATE TABLE IF NOT EXISTS access_codes (
  code       text PRIMARY KEY,
  kind       text NOT NULL CHECK (kind IN ('days', 'credits')),
  amount     integer NOT NULL CHECK (amount > 0),
  max_uses   integer NOT NULL DEFAULT 1,
  uses       integer NOT NULL DEFAULT 0,
  expires_at timestamptz,
  note       text,
  active     boolean NOT NULL DEFAULT true,
  created_by uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS code_redemptions (
  code    text NOT NULL REFERENCES access_codes(code) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (code, user_id)
);

CREATE TABLE IF NOT EXISTS credit_requests (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  teacher_id  uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind        text NOT NULL DEFAULT 'credits' CHECK (kind IN ('credits', 'access')),
  credits     integer NOT NULL DEFAULT 0,
  reference   text,
  message     text,
  status      text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
  handled_by  uuid REFERENCES users(id) ON DELETE SET NULL,
  handled_at  timestamptz,
  created_at  timestamptz NOT NULL DEFAULT now()
);

-- Every change to a teacher's credits or access, for auditing
CREATE TABLE IF NOT EXISTS credit_ledger (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  teacher_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  credits    integer NOT NULL DEFAULT 0,
  days       integer NOT NULL DEFAULT 0,
  reason     text NOT NULL,
  at         timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS classes (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  teacher_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name       text NOT NULL,
  section    text,
  join_code  text NOT NULL UNIQUE,
  archived   boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS enrollments (
  class_id   uuid NOT NULL REFERENCES classes(id) ON DELETE CASCADE,
  student_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  joined_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (class_id, student_id)
);

CREATE TABLE IF NOT EXISTS images (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  teacher_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  mime       text NOT NULL,
  bytes      integer NOT NULL,
  data       bytea NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS questions (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  teacher_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  code       text NOT NULL,                       -- the teacher's own ID, e.g. EEE150-001
  type       text NOT NULL CHECK (type IN ('MC', 'TF', 'FIB', 'ESSAY')),
  text       text NOT NULL,
  choices    jsonb NOT NULL DEFAULT '[]',
  answer     text NOT NULL DEFAULT '',
  points     double precision NOT NULL DEFAULT 1,
  topic      text NOT NULL DEFAULT '',
  image_id   uuid REFERENCES images(id) ON DELETE SET NULL,
  image_url  text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (teacher_id, code)
);

CREATE TABLE IF NOT EXISTS exams (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  teacher_id       uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  class_id         uuid NOT NULL REFERENCES classes(id) ON DELETE CASCADE,
  title            text NOT NULL,
  instructions     text NOT NULL DEFAULT '',
  question_ids     jsonb NOT NULL DEFAULT '[]',
  start_at         timestamptz,
  end_at           timestamptz,
  time_limit_min   double precision NOT NULL DEFAULT 0,
  shuffle_q        boolean NOT NULL DEFAULT true,
  shuffle_c        boolean NOT NULL DEFAULT true,
  show_score       boolean NOT NULL DEFAULT true,
  display_mode     text NOT NULL DEFAULT 'ALL',
  allow_back       boolean NOT NULL DEFAULT true,
  question_seconds integer NOT NULL DEFAULT 0,
  pick_count       integer NOT NULL DEFAULT 0,
  topic_counts     jsonb NOT NULL DEFAULT '[]',
  face_mode        text NOT NULL DEFAULT 'OFF',
  camera_preview   boolean NOT NULL DEFAULT true,
  allowed_devices  text NOT NULL DEFAULT 'COMPUTER',
  password         text,
  options          jsonb NOT NULL DEFAULT '{}',
  published        boolean NOT NULL DEFAULT false,
  published_at     timestamptz,
  credit_spent     boolean NOT NULL DEFAULT false,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS attempts (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  exam_id         uuid NOT NULL REFERENCES exams(id) ON DELETE CASCADE,
  student_id      uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  status          text NOT NULL,
  started_at      timestamptz NOT NULL DEFAULT now(),
  deadline        timestamptz,
  submitted_at    timestamptz,
  score           double precision,
  max_score       double precision,
  percent         double precision,
  pending_essays  integer,
  late            boolean NOT NULL DEFAULT false,
  void_reason     text,
  voided_at       timestamptz,
  allow_retake    boolean NOT NULL DEFAULT false,
  is_retake       boolean NOT NULL DEFAULT false,
  user_agent      text,
  device          text,
  warnings        integer NOT NULL DEFAULT 0,
  last_seen       timestamptz,
  disconnected_at timestamptz,
  reconnects      integer NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS attempts_exam_student ON attempts (exam_id, student_id, started_at);

CREATE TABLE IF NOT EXISTS responses (
  attempt_id     uuid NOT NULL REFERENCES attempts(id) ON DELETE CASCADE,
  question_id    uuid NOT NULL,
  position       integer NOT NULL DEFAULT 0,
  type           text NOT NULL,
  question_text  text NOT NULL,
  student_answer text NOT NULL DEFAULT '',
  correct_answer text NOT NULL DEFAULT '',
  is_correct     boolean,
  points_earned  double precision,
  max_points     double precision NOT NULL,
  PRIMARY KEY (attempt_id, question_id)
);

-- teacher-only note from automatic grading (close spelling, different unit); cleared from "to check" once the teacher saves points
ALTER TABLE responses ADD COLUMN IF NOT EXISTS note text NOT NULL DEFAULT '';
ALTER TABLE responses ADD COLUMN IF NOT EXISTS note_checked boolean NOT NULL DEFAULT false;
-- exams in parts: the part (0 = Part I …) at grading time, and bonus questions (points added to the score, not to the total)
ALTER TABLE responses ADD COLUMN IF NOT EXISTS part integer;
ALTER TABLE responses ADD COLUMN IF NOT EXISTS bonus boolean NOT NULL DEFAULT false;
-- comment from the essay grading sheet (the teacher's or an AI's reason for the points); teacher-only
ALTER TABLE responses ADD COLUMN IF NOT EXISTS feedback text NOT NULL DEFAULT '';

CREATE TABLE IF NOT EXISTS locked_answers (
  attempt_id  uuid NOT NULL REFERENCES attempts(id) ON DELETE CASCADE,
  question_id uuid NOT NULL,
  answer      text NOT NULL DEFAULT '',
  at          timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (attempt_id, question_id)
);

CREATE TABLE IF NOT EXISTS violations (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  attempt_id uuid NOT NULL REFERENCES attempts(id) ON DELETE CASCADE,
  event      text NOT NULL,
  detail     text NOT NULL DEFAULT '',
  at         timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS violations_attempt ON violations (attempt_id, at);

-- Question bank folders (nested). Deleting a folder moves its questions and subfolders up to the parent.
CREATE TABLE IF NOT EXISTS question_folders (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  teacher_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  parent_id  uuid REFERENCES question_folders(id) ON DELETE CASCADE,
  name       text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE questions ADD COLUMN IF NOT EXISTS folder_id uuid REFERENCES question_folders(id) ON DELETE SET NULL;

-- Profile pictures (small square JPEGs)
CREATE TABLE IF NOT EXISTS avatars (
  user_id    uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  mime       text NOT NULL,
  data       bytea NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- Payments: which method the teacher used, the amount, a receipt picture, and the PayPal order (paid automatically).
ALTER TABLE credit_requests ADD COLUMN IF NOT EXISTS method text;
ALTER TABLE credit_requests ADD COLUMN IF NOT EXISTS amount numeric(12,2);
ALTER TABLE credit_requests ADD COLUMN IF NOT EXISTS currency text;
ALTER TABLE credit_requests ADD COLUMN IF NOT EXISTS proof_image_id uuid REFERENCES images(id) ON DELETE SET NULL;
ALTER TABLE credit_requests ADD COLUMN IF NOT EXISTS paypal_order_id text;
CREATE UNIQUE INDEX IF NOT EXISTS credit_requests_paypal_order ON credit_requests (paypal_order_id);

-- Small still pictures taken when the camera flags something (proof for the teacher). No video is kept.
CREATE TABLE IF NOT EXISTS attempt_snapshots (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  attempt_id uuid NOT NULL REFERENCES attempts(id) ON DELETE CASCADE,
  event      text NOT NULL,
  mime       text NOT NULL,
  bytes      integer NOT NULL,
  data       bytea NOT NULL,
  at         timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS attempt_snapshots_attempt ON attempt_snapshots (attempt_id, at);
-- kind: 'flag' (camera flagged something) or 'random' (random check). New pictures are files on the server's disk (file);
-- data is only used when the disk can't be written. See src/snapshots.js.
ALTER TABLE attempt_snapshots ADD COLUMN IF NOT EXISTS kind text NOT NULL DEFAULT 'flag';
ALTER TABLE attempt_snapshots ADD COLUMN IF NOT EXISTS file text;
ALTER TABLE attempt_snapshots ALTER COLUMN data DROP NOT NULL;
-- Microphone clips are kept in the same table (kind 'audio', event RANDOM or SOUND), with their length in seconds.
ALTER TABLE attempt_snapshots ADD COLUMN IF NOT EXISTS secs real;

-- Unstable internet: the open exam page (page_token) may lose the connection without voiding; answers are also kept on
-- the server as a draft while the exam runs. offline_ms = total time the page was without internet.
ALTER TABLE attempts ADD COLUMN IF NOT EXISTS page_token text;
ALTER TABLE attempts ADD COLUMN IF NOT EXISTS offline_ms bigint NOT NULL DEFAULT 0;
ALTER TABLE attempts ADD COLUMN IF NOT EXISTS draft_answers jsonb;
ALTER TABLE attempts ADD COLUMN IF NOT EXISTS draft_at timestamptz;
ALTER TABLE attempts ADD COLUMN IF NOT EXISTS sent_late boolean NOT NULL DEFAULT false;
ALTER TABLE attempts ADD COLUMN IF NOT EXISTS finished_at timestamptz;
-- The teacher let the student continue (after a crash or a void): until then, reopening the exam is always allowed.
ALTER TABLE attempts ADD COLUMN IF NOT EXISTS resume_until timestamptz;
-- New teacher accounts waiting for the admin's approval (Site settings: "need an access code or my approval").
ALTER TABLE users ADD COLUMN IF NOT EXISTS pending_approval boolean NOT NULL DEFAULT false;
ALTER TABLE users ADD COLUMN IF NOT EXISTS signup_note text;

-- Offline exams (src/offline.js): one locked download per student and exam. Its id becomes the attempt id when the
-- answers arrive; question_ids fixes the student's questions at download time.
CREATE TABLE IF NOT EXISTS offline_packages (
  id            uuid PRIMARY KEY,
  exam_id       uuid NOT NULL REFERENCES exams(id) ON DELETE CASCADE,
  student_id    uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  question_ids  jsonb NOT NULL,
  receipt_key   text NOT NULL,
  pw_fp         text,
  downloads     integer NOT NULL DEFAULT 1,
  downloaded_at timestamptz NOT NULL DEFAULT now(),
  synced_at     timestamptz,
  UNIQUE (exam_id, student_id)
);
-- Collector links: a helper (e.g. a student assistant) scans the answer QR codes of an offline exam without an account.
CREATE TABLE IF NOT EXISTS collector_links (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  exam_id     uuid NOT NULL REFERENCES exams(id) ON DELETE CASCADE,
  token_hash  text NOT NULL UNIQUE,
  label       text,
  created_by  uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  expires_at  timestamptz NOT NULL,
  revoked     boolean NOT NULL DEFAULT false,
  scans       integer NOT NULL DEFAULT 0
);
ALTER TABLE attempts ADD COLUMN IF NOT EXISTS offline boolean NOT NULL DEFAULT false;
ALTER TABLE attempts ADD COLUMN IF NOT EXISTS fixed_question_ids jsonb;
ALTER TABLE attempts ADD COLUMN IF NOT EXISTS review jsonb;
ALTER TABLE attempts ADD COLUMN IF NOT EXISTS receipt text;
-- Unexpected errors on the student's exam page (reported by the page, shown to the teacher).
ALTER TABLE attempts ADD COLUMN IF NOT EXISTS page_errors integer NOT NULL DEFAULT 0;

-- Tab/window switch warnings used in this attempt (the exam's focusWarnings option sets how many are allowed).
ALTER TABLE attempts ADD COLUMN IF NOT EXISTS focus_warnings integer NOT NULL DEFAULT 0;

-- Temporary passwords from an admin: the user must choose a new password after signing in.
ALTER TABLE users ADD COLUMN IF NOT EXISTS must_change_password boolean NOT NULL DEFAULT false;

-- "Forgot password" email links (only a hash of the link's secret is stored; each link works once, for 1 hour).
CREATE TABLE IF NOT EXISTS password_resets (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash  text NOT NULL UNIQUE,
  expires_at  timestamptz NOT NULL,
  used_at     timestamptz,
  created_at  timestamptz NOT NULL DEFAULT now()
);

-- Archived exams are moved to the teacher's Archived list (students still see their own past results).
ALTER TABLE exams ADD COLUMN IF NOT EXISTS archived boolean NOT NULL DEFAULT false;

-- Grade sheet (class record) per class: the setup (categories, items with CO/ILO codes, weights, grade table) and the
-- scores typed in by the teacher. Scores of linked Exam Wizard exams are read from the attempts.
ALTER TABLE classes ADD COLUMN IF NOT EXISTS grade_config jsonb;
-- Fill in the blank with several blanks: points per blank (e.g. [2, 2, 6]); NULL = an equal share each
ALTER TABLE questions ADD COLUMN IF NOT EXISTS blank_points jsonb;

CREATE TABLE IF NOT EXISTS grade_entries (
  class_id   uuid NOT NULL REFERENCES classes(id) ON DELETE CASCADE,
  student_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  item_id    text NOT NULL,
  score      double precision,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (class_id, student_id, item_id)
);

-- Teaching teams (departmental exams): teachers of the same subject share exams. A member sends ("shares") an exam;
-- each other teacher accepts it into one of their own classes (a linked copy) or declines it.
CREATE TABLE IF NOT EXISTS teams (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name       text NOT NULL,
  owner_id   uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS team_members (
  team_id    uuid NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
  teacher_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  added_by   uuid REFERENCES users(id) ON DELETE SET NULL,
  added_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (team_id, teacher_id)
);
CREATE TABLE IF NOT EXISTS exam_shares (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  source_exam_id uuid NOT NULL REFERENCES exams(id) ON DELETE CASCADE,
  from_teacher   uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  to_teacher     uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  message        text NOT NULL DEFAULT '',
  status         text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'accepted', 'declined')),
  copy_exam_id   uuid REFERENCES exams(id) ON DELETE SET NULL,
  created_at     timestamptz NOT NULL DEFAULT now(),
  handled_at     timestamptz
);
CREATE INDEX IF NOT EXISTS exam_shares_to ON exam_shares (to_teacher, status);
-- A linked copy: shared_from = the author's exam, bank_owner = the author (the questions stay in the author's bank, so a
-- corrected answer key counts in every section); shared_version = the author's exam version (updated_at) taken.
ALTER TABLE exams ADD COLUMN IF NOT EXISTS shared_from uuid;
ALTER TABLE exams ADD COLUMN IF NOT EXISTS bank_owner uuid REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE exams ADD COLUMN IF NOT EXISTS shared_version timestamptz;

-- Paper exams (printed papers; students key in their answers afterwards): one paper per student with a unique code.
-- group_id = the author's exam (all linked copies share it), so a question version given to one student in any section
-- is not given to another until the versions run out. The paper id becomes the attempt id when the answers are keyed in.
CREATE TABLE IF NOT EXISTS papers (
  id           uuid PRIMARY KEY,
  code         text NOT NULL UNIQUE,
  group_id     uuid NOT NULL,
  exam_id      uuid NOT NULL REFERENCES exams(id) ON DELETE CASCADE,
  student_id   uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  question_ids jsonb NOT NULL,
  set_key      text NOT NULL DEFAULT '',
  replaced     boolean NOT NULL DEFAULT false,
  created_at   timestamptz NOT NULL DEFAULT now(),
  keyed_at     timestamptz
);
CREATE INDEX IF NOT EXISTS papers_exam ON papers (exam_id, student_id);
CREATE INDEX IF NOT EXISTS papers_group ON papers (group_id);
-- Paper exams with fixed sets (Set A, B, C…): every student with Set A has the same questions, order and choice letters.
-- The sets belong to the group (all sections of a shared exam use the same Set A); made once, at the first papers.
CREATE TABLE IF NOT EXISTS paper_sets (
  group_id     uuid NOT NULL,
  label        text NOT NULL,
  question_ids jsonb NOT NULL,
  seed         text NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (group_id, label)
);
ALTER TABLE papers ADD COLUMN IF NOT EXISTS set_label text;
ALTER TABLE papers ADD COLUMN IF NOT EXISTS seed text;
-- Key-in station links (a laptop in the room, no account): only this exam's papers, until the time chosen.
CREATE TABLE IF NOT EXISTS keyin_links (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  exam_id     uuid NOT NULL REFERENCES exams(id) ON DELETE CASCADE,
  token_hash  text NOT NULL UNIQUE,
  label       text,
  created_by  uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  expires_at  timestamptz NOT NULL,
  revoked     boolean NOT NULL DEFAULT false,
  uses        integer NOT NULL DEFAULT 0
);
ALTER TABLE attempts ADD COLUMN IF NOT EXISTS paper_id uuid;
-- Storage monitor (admin Overview): one row per day the admin looked, to show how fast the database grows.
CREATE TABLE IF NOT EXISTS storage_log (
  day        date PRIMARY KEY,
  db_bytes   bigint NOT NULL,
  disk_used  bigint
);
-- what the exam's question setup was when a paper (or set) was dealt, to tell the teacher when the papers are out of date
ALTER TABLE papers ADD COLUMN IF NOT EXISTS deal_fp text;
ALTER TABLE paper_sets ADD COLUMN IF NOT EXISTS deal_fp text;
-- PayMongo checkouts (GCash, Maya, cards): one row per "Pay" click; paid ones add the credits once (status open → paid)
CREATE TABLE IF NOT EXISTS paymongo_checkouts (
  id          text PRIMARY KEY,            -- PayMongo's checkout id (cs_…)
  teacher_id  uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  credits     integer NOT NULL,
  amount      numeric(12,2) NOT NULL,
  currency    text NOT NULL DEFAULT 'PHP',
  status      text NOT NULL DEFAULT 'open', -- open | paid | held (paid, but the amount did not match: the admin checks it)
  payment_id  text,
  created_at  timestamptz NOT NULL DEFAULT now(),
  paid_at     timestamptz
);
-- a day pass instead of credits
ALTER TABLE paymongo_checkouts ADD COLUMN IF NOT EXISTS days integer NOT NULL DEFAULT 0;
CREATE INDEX IF NOT EXISTS paymongo_checkouts_teacher ON paymongo_checkouts (teacher_id, created_at);

-- Publishing costs 1 credit per 30 minutes of time limit (Dec 2026): what each exam has paid so far, so a longer
-- time limit later only costs the difference. Exams paid before this count as paid for their current length.
ALTER TABLE exams ADD COLUMN IF NOT EXISTS credits_paid integer NOT NULL DEFAULT 0;
UPDATE exams SET credits_paid = GREATEST(1, ceil(time_limit_min / 30.0))::int WHERE credit_spent AND credits_paid = 0;
-- Day passes bought or requested (days of unlimited publishing)
ALTER TABLE credit_requests ADD COLUMN IF NOT EXISTS days integer NOT NULL DEFAULT 0;

-- scored papers (paper exams) released to the students: '' (not released), 'summary' (answers with ✓/✗ and points only) or 'paper' (the whole scored paper, and the summary)
ALTER TABLE exams ADD COLUMN IF NOT EXISTS scored_release text NOT NULL DEFAULT '';
