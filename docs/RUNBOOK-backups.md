# Runbook — Postgres backups

> **Why this is urgent:** as of 2026-12-08 production had **0 backups**, no
> schedule and no point-in-time recovery, against ~590 MB of live data. This
> database is the system of record for what each nonprofit is owed. Losing a
> day of it is not an outage, it is a set of charitable obligations that cannot
> be proven or paid.

## Why not Railway's own backups

Railway refused them outright:

> Manual backups and backup schedules are only available for Pro workspaces.

The workspace is on Hobby ($5/mo). But cost is not the real argument — **Railway
backups are volume snapshots tied to Railway and do not travel.** A `pg_dump`
restores onto any Postgres anywhere, which is what you want both if the host
ever changes and for the region migration (see `RUNBOOK-region-migration.md`).

## Shape

```
Railway cron service  ──(private network)──>  Postgres
        │
        └──(aws-cli)──>  S3-compatible bucket
```

The dump runs **inside** Railway, so the database is never exposed to the public
internet — no TCP proxy, no public Postgres endpoint. Only the finished dump
leaves, to object storage.

Prefer an **off-provider** bucket (Cloudflare R2, Backblaze B2) over a Railway
bucket. A backup of a Railway database stored in a Railway bucket is far better
than nothing, but it still has one provider as a single point of failure. R2/B2
costs pennies at this volume. Either works with the same configuration — only
`BACKUP_S3_ENDPOINT` and the credentials change.

## Pieces

| Path | What it is |
|---|---|
| `scripts/backup-db.mjs` | dump, gzip, size check, upload hook, retention |
| `ops/backup/Dockerfile` | pg_dump 18 + node + aws-cli in one image |
| `ops/backup/upload-s3.sh` | uploads one dump and **verifies the object size** |

`pg_dump` must be >= the server major version or it refuses to run; the server
is `postgres-ssl:18`, hence the Postgres-based image.

## Service setup

Create a **second service from this same repo** with:

- **Dockerfile path:** `ops/backup/Dockerfile`, root directory `/` (the build
  context must be the repo root so `scripts/` is reachable)
- **Cron schedule:** e.g. `17 9 * * *` (daily). Avoid `0` minutes — scheduled
  work bunches on the hour.
- **No public domain.** It is a job, not a web service.

### Variables

| Variable | Value |
|---|---|
| `DATABASE_URL` | `${{Postgres.DATABASE_URL}}` — a reference, so it follows password rotation |
| `BACKUP_S3_BUCKET` | bucket name |
| `BACKUP_S3_ENDPOINT` | the bucket's S3 endpoint |
| `AWS_ACCESS_KEY_ID` / `AWS_SECRET_ACCESS_KEY` | bucket credentials |
| `BACKUP_UPLOAD_CMD` | `/app/upload-s3.sh` |
| `BACKUP_REQUIRE_UPLOAD` | `1` |
| `BACKUP_RETAIN_DAYS` | `14` (local pruning only; bucket lifecycle handles the rest) |
| `BACKUP_MIN_BYTES` | `1048576` |

`BACKUP_REQUIRE_UPLOAD=1` matters: without it, a missing upload command would
produce a dump on an ephemeral container disk, report success, and vanish. With
it, that configuration fails loudly instead.

Set a **bucket lifecycle rule** for long-term retention (e.g. 90 days). The
script's `BACKUP_RETAIN_DAYS` only prunes the container's local copies, which
are discarded anyway.

## Ordering guarantee

The script uploads **before** it rotates, and aborts the whole run on a non-zero
upload exit. Rotating first would mean a failed upload had already retired a
good backup in favour of a dump that exists only on the host you are trying to
protect against losing. Every failure path in `upload-s3.sh` exits non-zero,
including a size mismatch between the local file and the uploaded object.

## Verify — this is not optional

**A backup nobody has restored is a hypothesis, not a backup.** Do this once,
now, and again after any change to the database or the schedule:

```sh
# 1. Fetch the newest dump
aws s3 cp "s3://$BACKUP_S3_BUCKET/postgres/<newest>.sql.gz" . \
  --endpoint-url "$BACKUP_S3_ENDPOINT"

# 2. Restore into a scratch database
createdb gc_restore_test
gunzip -c <newest>.sql.gz | psql gc_restore_test

# 3. Compare against production. These must MATCH, not merely look plausible.
psql gc_restore_test -c 'SELECT COUNT(*) FROM "User";'
psql gc_restore_test -c 'SELECT COUNT(*) FROM "Transaction";'
psql gc_restore_test -c 'SELECT status, SUM("nonprofitShare") FROM "Transaction" GROUP BY status;'

# 4. Clean up
dropdb gc_restore_test
```

If the counts do not match production, the backup is not a backup and the
schedule is giving false comfort. Fix it before relying on it.

## Monitoring

A silent backup job is the classic failure: it stops running and nobody learns
until a restore is needed. The job exits non-zero on any failure, so point a
cron monitor at it (Railway deploy notifications, or a dead-man's-switch such as
Healthchecks.io pinged on success). Consider setting `CRITICAL_ALERT_TO` so the
existing alerting has a real recipient.
