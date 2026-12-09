// Database backup — the fallback for workspaces without Railway Pro.
//
// WHY THIS EXISTS
// ---------------
// Checked 2026-12-08: the production Postgres has NO backups. Backup schedules
// are "none" and point-in-time recovery is off, against ~590 MB of live data.
// Railway's scheduled and manual backups are a Pro feature, so on the current
// plan there is no backup at all unless something like this runs.
//
// That matters more here than for most apps: this database is the system of
// record for what each nonprofit is owed. Losing a day of it is not an outage,
// it is a set of charitable obligations that cannot be proven or paid.
//
// USAGE
//   One-off:
//     DATABASE_URL=<prod> node scripts/backup-db.mjs
//
//   Scheduled (Railway cron, GitHub Actions, or any host that can run node):
//     DATABASE_URL=<prod> BACKUP_DIR=/data/backups node scripts/backup-db.mjs
//
// ENVIRONMENT
//   DATABASE_URL       required. The Postgres connection string.
//   BACKUP_DIR         where dumps are written. Default ./backups
//   BACKUP_RETAIN_DAYS how long to keep local dumps. Default 14
//   BACKUP_MIN_BYTES   fail if the dump is smaller than this. Default 1048576 (1 MB)
//   BACKUP_UPLOAD_CMD  optional. Shell command to ship the dump off-box. The
//                      dump's path is appended as the final argument, and it
//                      is also available as $BACKUP_FILE. Non-zero exit fails
//                      the whole run, BEFORE rotation, so a failed upload can
//                      never retire an older backup that is still good.
//                      Examples:
//                        rclone copyto            (to any rclone remote)
//                        aws s3 cp --endpoint-url <railway-bucket-endpoint>
//                      Deliberately a hook rather than a built-in S3 client:
//                      no new dependency, nothing bespoke to audit, and it
//                      works with whatever the host already has.
//   BACKUP_REQUIRE_UPLOAD  set to 1 to FAIL when no upload command is
//                      configured. Use this in production so a local-only
//                      dump is never mistaken for a backup.
//
// REQUIREMENTS
//   pg_dump must be on PATH, and its major version must be >= the server's.
//   On Debian/Ubuntu: apt-get install -y postgresql-client-18
//
// WHAT THIS DOES NOT DO
//   It does not itself speak S3. Set BACKUP_UPLOAD_CMD to ship the dump
//   off-box; without it the dump stays on this host, and a backup on the same
//   host as the database is not a backup. Set BACKUP_REQUIRE_UPLOAD=1 in
//   production so that gap fails loudly instead of passing silently.
//
//   AND IT IS NOT A BACKUP UNTIL YOU HAVE RESTORED ONE. Restore a dump into a
//   scratch database and boot the app against it, once, before trusting this.
//     createdb gc_restore_test
//     gunzip -c <dump>.sql.gz | psql gc_restore_test

import { spawn } from 'node:child_process';
import { createWriteStream, mkdirSync, readdirSync, statSync, unlinkSync } from 'node:fs';
import { createGzip } from 'node:zlib';
import { join } from 'node:path';
import { pipeline } from 'node:stream/promises';

const DATABASE_URL = process.env.DATABASE_URL;
const BACKUP_DIR = process.env.BACKUP_DIR || './backups';
const RETAIN_DAYS = Number(process.env.BACKUP_RETAIN_DAYS || 14);
const MIN_BYTES = Number(process.env.BACKUP_MIN_BYTES || 1024 * 1024);
const UPLOAD_CMD = (process.env.BACKUP_UPLOAD_CMD || '').trim();
const REQUIRE_UPLOAD = process.env.BACKUP_REQUIRE_UPLOAD === '1';

function fail(msg) {
  // Non-zero exit so a scheduler reports the failure instead of silently
  // "succeeding" and leaving you with no backup you don't know about.
  console.error(`[backup] FAILED: ${msg}`);
  process.exit(1);
}

if (!DATABASE_URL) fail('DATABASE_URL is not set.');
if (DATABASE_URL.startsWith('file:')) fail('DATABASE_URL points at SQLite. This script is for Postgres.');

mkdirSync(BACKUP_DIR, { recursive: true });

const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
const outPath = join(BACKUP_DIR, `goodcircles-${stamp}.sql.gz`);

console.log(`[backup] starting -> ${outPath}`);
const startedAt = Date.now();

// --no-owner / --no-acl so the dump restores cleanly into a database owned by a
// different role, which is what a restore drill actually looks like.
const dump = spawn(
  'pg_dump',
  ['--no-owner', '--no-acl', '--format=plain', '--clean', '--if-exists', DATABASE_URL],
  { stdio: ['ignore', 'pipe', 'pipe'] },
);

let stderr = '';
dump.stderr.on('data', (d) => { stderr += d.toString(); });
dump.on('error', (err) => {
  if (err.code === 'ENOENT') fail('pg_dump not found on PATH. Install the postgresql-client package.');
  fail(String(err.message ?? err));
});

// Register the exit listener NOW, synchronously, before anything is awaited.
//
// This used to be attached after `await pipeline(...)`. By the time the
// pipeline resolved, pg_dump had usually already exited and emitted 'close',
// so a listener added afterwards never fired: the promise never settled, Node
// found nothing left to do and exited with "Detected unsettled top-level
// await". The job died silently after writing a partial dump, having neither
// verified nor uploaded it. Caught by actually running the job rather than
// waiting for its schedule.
const closed = new Promise((resolve) => dump.on('close', resolve));

try {
  await pipeline(dump.stdout, createGzip({ level: 9 }), createWriteStream(outPath));
} catch (err) {
  fail(`writing the dump failed: ${err?.message ?? err}`);
}

const code = await closed;
if (code !== 0) {
  try { unlinkSync(outPath); } catch {}
  fail(`pg_dump exited ${code}.\n${stderr.trim()}`);
}

const { size } = statSync(outPath);
if (size < MIN_BYTES) {
  // A dump that is suspiciously small usually means pg_dump connected but wrote
  // almost nothing — a wrong database, or a permissions problem. Refuse it
  // rather than rotating a good backup out in favour of an empty one.
  try { unlinkSync(outPath); } catch {}
  fail(`dump was only ${size} bytes (minimum ${MIN_BYTES}). Refusing it and keeping older backups.`);
}

const seconds = ((Date.now() - startedAt) / 1000).toFixed(1);
console.log(`[backup] wrote ${(size / 1024 / 1024).toFixed(1)} MB in ${seconds}s`);

// Ship it off-box BEFORE rotating. Ordering is the point: if the upload fails
// we exit non-zero with every older backup still in place, rather than having
// retired one in favour of a dump that only exists on the host we are trying
// to protect against losing.
if (UPLOAD_CMD) {
  console.log('[backup] uploading off-box...');
  const code = await new Promise((resolve) => {
    const child = spawn(`${UPLOAD_CMD} "$BACKUP_FILE"`, {
      shell: true,
      stdio: 'inherit',
      env: { ...process.env, BACKUP_FILE: outPath },
    });
    child.on('error', () => resolve(-1));
    child.on('close', (c) => resolve(c ?? -1));
  });
  if (code !== 0) {
    fail(`upload command exited ${code}. The local dump is kept at ${outPath} and nothing was rotated.`);
  }
  console.log('[backup] upload succeeded');
} else if (REQUIRE_UPLOAD) {
  fail(
    'BACKUP_REQUIRE_UPLOAD=1 but BACKUP_UPLOAD_CMD is not set. A dump that never leaves this host is not a backup. ' +
    `The local dump is kept at ${outPath} and nothing was rotated.`
  );
} else {
  console.warn('[backup] WARNING: no BACKUP_UPLOAD_CMD set — this dump has not left the host.');
}

// Rotate, but only ever delete something older than the retention window AND only
// when a fresh backup was just written successfully AND any upload succeeded.
const cutoff = Date.now() - RETAIN_DAYS * 24 * 60 * 60 * 1000;
let removed = 0;
for (const name of readdirSync(BACKUP_DIR)) {
  if (!name.startsWith('goodcircles-') || !name.endsWith('.sql.gz')) continue;
  const p = join(BACKUP_DIR, name);
  if (p === outPath) continue;
  if (statSync(p).mtimeMs < cutoff) {
    unlinkSync(p);
    removed++;
  }
}
if (removed) console.log(`[backup] rotated out ${removed} backup(s) older than ${RETAIN_DAYS} days`);

const kept = readdirSync(BACKUP_DIR).filter((n) => n.endsWith('.sql.gz')).length;
console.log(`[backup] done. ${kept} backup(s) in ${BACKUP_DIR}`);
console.log('[backup] reminder: a backup you have never restored is a hypothesis, not a backup.');
