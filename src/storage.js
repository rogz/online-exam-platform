'use strict';
/**
 * Storage monitor for the admin Overview: database size against the plan's limit (Site settings → dbLimitMb,
 * Neon's free plan = 512 MB), what uses the space, how fast it grows, and the server disk (camera pictures, backups).
 * Runs only when an admin opens the Overview, so it never wakes the database by itself.
 */
const fs = require('fs');
const path = require('path');
const db = require('./db');
const snapshots = require('./snapshots');
const backup = require('./backup');

// Tables grouped the way a teacher would think of them. Anything not listed counts as "Accounts, classes and exams".
const GROUPS = [
  ['answers', "Students' answers and grades", ['attempts', 'responses', 'locked_answers', 'violations', 'grade_entries', 'papers', 'paper_sets', 'offline_packages', 'keyin_links', 'collector_links']],
  ['questions', 'Questions and their pictures', ['questions', 'images', 'question_folders']],
  ['camera', 'Camera picture records (the pictures are on the server disk)', ['attempt_snapshots']],
  ['avatars', 'Profile pictures', ['avatars']],
  ['accounts', 'Accounts, classes and exams', []],
];

async function folderBytes(dir) {
  let total = 0, files = 0;
  let names = [];
  try { names = await fs.promises.readdir(dir); } catch (e) { return { bytes: 0, files: 0 }; }
  for (const n of names) {
    const st = await fs.promises.stat(path.join(dir, n)).catch(() => null);
    if (st && st.isFile()) { total += st.size; files++; }
  }
  return { bytes: total, files };
}

function diskOf(dir) {
  try {
    const s = fs.statfsSync(dir);
    const total = s.blocks * s.bsize, free = s.bavail * s.bsize;
    return { total, free, used: total - s.bfree * s.bsize };
  } catch (e) { return null; }
}

async function report(limitMb) {
  const size = await db.one('SELECT pg_database_size(current_database())::bigint AS n');
  const total = Number(size.n);
  const rows = await db.many(`SELECT c.relname AS name, pg_total_relation_size(c.oid)::bigint AS bytes
      FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND c.relkind = 'r'`);
  const groups = GROUPS.map(([id, label]) => ({ id, label, bytes: 0 }));
  const byTable = new Map();
  GROUPS.forEach(([id, , tables]) => tables.forEach((t) => byTable.set(t, id)));
  let tablesTotal = 0;
  rows.forEach((r) => {
    const b = Number(r.bytes) || 0; tablesTotal += b;
    groups.find((g) => g.id === (byTable.get(r.name) || 'accounts')).bytes += b;
  });
  groups.unshift({ id: 'base', label: "The database's own files (always there)", bytes: Math.max(0, total - tablesTotal) });
  // camera pictures that could not be written to the disk went into the database instead
  const inDb = await db.one(`SELECT count(*)::int AS n FROM attempt_snapshots WHERE file IS NULL`).catch(() => ({ n: 0 }));

  const appDir = path.resolve(__dirname, '..');
  const disk = diskOf(fs.existsSync(snapshots.DIR()) ? snapshots.DIR() : appDir);
  const pics = await folderBytes(snapshots.DIR());
  const backups = await folderBytes(backup.DIR());

  // one row per day; growth = change since the oldest row of the last 60 days that is at least 7 days old
  await db.query(`INSERT INTO storage_log (day, db_bytes, disk_used) VALUES (current_date, $1, $2)
      ON CONFLICT (day) DO UPDATE SET db_bytes = EXCLUDED.db_bytes, disk_used = EXCLUDED.disk_used`, [total, disk ? disk.used : null]);
  const history = await db.many(`SELECT to_char(day, 'YYYY-MM-DD') AS day, db_bytes FROM storage_log WHERE day > current_date - 60 ORDER BY day`);
  let growth = null;
  const first = history[0];
  if (first) {
    const days = Math.round((Date.now() - new Date(first.day + 'T00:00:00Z').getTime()) / 86400000);
    if (days >= 7) growth = { days, bytes: total - Number(first.db_bytes), perDay: (total - Number(first.db_bytes)) / days };
  }
  const limit = Math.max(1, Number(limitMb) || 512) * 1024 * 1024;
  return {
    database: { bytes: total, limit, groups, picturesInDb: inDb.n, growth, history: history.map((h) => ({ day: h.day, bytes: Number(h.db_bytes) })) },
    disk: disk ? Object.assign(disk, { pictures: pics, backups }) : null,
  };
}

module.exports = { report };
