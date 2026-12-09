# Runbook — Move production from Singapore to a US region

> **Status: COMPLETED 2026-12-09.** Both services now run in
> `us-east4-eqdc4a` (US East Metal, Virginia) — the nearest Railway US region
> to Meridian. Kept as the record of how it was done and what was verified.
>
> **What was verified:**
> - Pre-migration backup taken and verified in the bucket (80,085,594 bytes)
> - Restore drill PASSED beforehand: 1,686,075 IRS rows + 112 seed nonprofits
>   + 124 seed businesses restored into a scratch server and matched production
>   exactly
> - Postgres moved first, volume migrated by Railway, data intact afterwards
>   (590.2 MB, 1.3 GB on disk — unchanged)
> - App redeployed and read 1,686,075 records from the migrated database,
>   matching the baseline
> - Post-migration backup succeeded: 80,085,589 bytes, within 10 bytes of the
>   pre-migration dump (timestamp noise only)
> - Zero `[envAudit]` criticals on the post-migration boot
>
> **Gotcha worth keeping:** `redeploy` reuses the source deployment's region and
> does NOT adopt a newly-configured one, even when the service config already
> shows the new region and no staged changes remain. Only a fresh build picks it
> up. Changing a region therefore needs a new deployment, not a redeploy.
>
> **Prepared by:** Claude · **Owner:** Timothy Franklin

---

## 1. Why this matters

Both production services run in Railway's `asia-southeast1-eqsg3a` region
(Singapore):

| Service | Region | Replicas | Volume |
|---|---|---|---|
| `GoodCircles` (app) | `asia-southeast1-eqsg3a` | 1 | none |
| `Postgres` | `asia-southeast1-eqsg3a` | 1 | 5 GB at `/var/lib/postgresql/data` (1.3 GB used) |

Good Circles launches Meridian-first. Every request from Mississippi
currently crosses the Pacific twice. That is roughly 200–250 ms of added
round-trip on **every** request, before any application work happens. On a
page that makes several sequential calls this is the difference between a
site that feels instant and one that feels broken.

**This is a latency problem, not a correctness problem.** Nothing is wrong
today. Treat it as a pre-launch improvement with a defined downtime window,
not an emergency.

---

## 2. The one thing that must happen first: a backup

**Current state: 0 backups, no backup schedule, no point-in-time recovery,
against 590 MB of live data.**

That is the real risk here — not the migration. Right now a volume problem
of any kind, migration or not, means the data is gone.

Railway's own backups were checked and **refused**:

> Manual backups and backup schedules are only available for Pro workspaces.

So there are three honest options. **Do not run section 4 until one is in
place and a restore has been tested.**

### Option A — Railway Pro
Upgrade the workspace, then set DAILY + WEEKLY schedules and take a one-off
backup before migrating. Simplest, and gives volume-level restore. Check
current pricing on Railway's plans page before committing.

### Option B — pg_dump to a Railway Storage Bucket (no Pro needed)
`scripts/backup-db.mjs` already exists and does pg_dump + gzip + retention,
and refuses to rotate out a good backup for a short one. It needs somewhere
to run on a schedule and somewhere durable to write:

1. Create a Railway Storage Bucket (S3-compatible).
2. Add a second Railway service from this same repo, with a **cron
   schedule** and a start command that runs the script.
3. Give it `DATABASE_URL` (reference the Postgres service) and the bucket
   credentials; have the script upload the `.sql.gz` rather than keep it on
   a local disk that dies with the container.
4. Verify by restoring into a scratch database and counting rows.

This is a few hours of work and is the right long-term answer regardless of
the migration, because it also gives off-platform-restorable dumps.

### Option C — accept the risk
Migrate with no backup. Railway's volume migration is a supported, routine
operation, so this will very likely be fine. "Very likely" is the wrong
standard for the only copy of real user data. **Not recommended.**

---

## 3. What Railway does automatically (verified in their docs)

Two facts shape this plan, both confirmed against docs.railway.com rather
than assumed:

- **Domains and private networking survive a region change.** "The region
  of a service can be changed at any time, without any changes to your
  domain, private networking, etc." So `DATABASE_URL`, the
  `postgres.railway.internal` style private endpoint, and
  `goodcircles-production.up.railway.app` all keep working. **No variable
  needs editing.**
- **Volumes are migrated for you, with downtime.** "If you changed your
  service's region and it has a volume attached, the volume data must be
  migrated. This can take significant time depending on volume size" and
  it "will cause downtime of your service during that time."

That second point is the whole cost of this operation. 1.3 GB is small, so
expect minutes rather than hours — but do not promise a number, and do it
in a window where a long tail is survivable.

---

## 4. The migration

Pick the window deliberately: lowest traffic, and **not** while anything
financial is in flight. Confirm there are no `PENDING` transactions first
(section 5, step 0).

### Step 0 — Preconditions
- [ ] A backup exists (section 2) **and a restore has been tested**
- [ ] Row-count baseline captured (section 5)
- [ ] No `PENDING` transactions outstanding
- [ ] The target US region confirmed from Railway's own region selector —
      take the closest US option to Mississippi. Do not type a region id
      from memory; pick it from the list.
- [ ] A maintenance notice posted if any users are active

### Step 1 — Move Postgres first
Change the `Postgres` service's region to the chosen US region.

Postgres must move **first**. If the app moves first, the app is in the US
while the database is still in Singapore, and every single query crosses the
Pacific — strictly worse than today, and worse than during the migration
itself.

- Railway migrates the volume. The database is **down** during this.
- Watch the deploy logs through the pre-deploy/volume-migration phase.
- Do not interrupt it.

### Step 2 — Verify the database
Run the verification queries (section 5) and compare against the baseline
**before** touching the app. If anything is short, stop and restore.

### Step 3 — Move the app
Change the `GoodCircles` service's region to the same US region. No volume,
so this is an ordinary redeploy.

Note that on boot the app runs `prisma migrate deploy` and `ensureColumns()`.
Both are idempotent, so a fresh boot against the migrated database is
expected to be a no-op. Read the boot log and confirm it was.

### Step 4 — Verify end to end
Section 6.

---

## 5. Verification queries

Capture these **before** step 1 and compare after step 2. Exact numbers
matter more than approximate health.

```sql
-- Baseline row counts for everything that cannot be regenerated
SELECT 'users'         AS table, COUNT(*) FROM "User"
UNION ALL SELECT 'merchants',      COUNT(*) FROM "Merchant"
UNION ALL SELECT 'nonprofits',     COUNT(*) FROM "Nonprofit"
UNION ALL SELECT 'transactions',   COUNT(*) FROM "Transaction"
UNION ALL SELECT 'products',       COUNT(*) FROM "ProductService";

-- Money must be conserved across the move, to the cent
SELECT status,
       COUNT(*)                  AS rows,
       SUM("grossAmount")        AS gross,
       SUM("nonprofitShare")     AS nonprofit,
       SUM("merchantNet")        AS merchant,
       SUM("platformFee")        AS platform
FROM "Transaction"
GROUP BY status
ORDER BY status;

-- There should be nothing mid-flight during a migration
SELECT COUNT(*) AS pending FROM "Transaction" WHERE status = 'PENDING';

-- Newest row, to confirm nothing recent was lost
SELECT MAX("createdAt") AS newest FROM "Transaction";
```

**Pass condition:** every count and every sum is identical before and
after. Not "close" — identical.

---

## 6. End-to-end check after the move

- [ ] Site loads on `goodcircles-production.up.railway.app`
- [ ] Boot log clean; `[envAudit]` reports no criticals (see below)
- [ ] Log in as an existing user — proves the database and JWTs both work
- [ ] Browse the catalog — proves reads
- [ ] Verification queries still match the baseline
- [ ] **Stripe webhook delivers.** Send a test event from the Stripe
      dashboard and confirm a 200, not a 503. This is the one most likely
      to be broken, and for a reason unrelated to the move — see below.
- [ ] Latency sanity check from a Mississippi connection

---

## 7. Known blocker that is NOT caused by this migration

Production has a variable named `Stripe_Webhook_Secret`. The code reads
`process.env.STRIPE_WEBHOOK_SECRET`. **Environment variable names are
case-sensitive**, so the application sees nothing.

Both webhook handlers correctly fail closed, which means every Stripe
webhook would be rejected with a 503. The consequence: customers charged,
`checkout.session.completed` never processed, every `Transaction` stuck at
`PENDING` forever, and — because `PENDING` rows are excluded from all
financial aggregates — every nonprofit share reading as zero.

**Fix: rename the variable to exactly `STRIPE_WEBHOOK_SECRET`.** Do this
before launch, independently of the migration.

`auditEnvAtBoot()` (`server/src/utils/envAudit.ts`) now logs this at error
level on every production boot, naming the near-miss variable explicitly, so
it cannot be silent again.

---

## 8. Rollback

| Stage | If it fails | Action |
|---|---|---|
| Step 1, volume migration | Postgres will not come up in the US region | Set the region back to `asia-southeast1-eqsg3a`; the volume migrates back. If the volume is damaged, restore from the section 2 backup. **This is why section 2 is not optional.** |
| Step 2, counts short | Data loss | Do **not** proceed. Restore from backup. Do not move the app — leaving the app in Singapore keeps the old topology intact. |
| Step 3, app will not boot | App-side only; data is safe | Set the app's region back; redeploy. |
| Step 4, webhooks 503 | Almost certainly section 7, not the move | Fix the variable name; redeploy. |

The ordering is deliberate: every step before the app moves is reversible,
and the only irreversible risk in the whole plan is a damaged volume with no
backup.

---

## 9. Also worth doing while in the Railway settings

Cheap, unrelated cleanups spotted in the live config:

- **`CATALOG_MOCK_MODE`** — set in production but no longer read anywhere
  in the codebase (the mock-data sweep removed its readers). Safe to
  delete. Worth confirming it is gone so nobody assumes mock mode is still
  wired.
- **`ADMIN_EMAIL` / `ADMIN_PASSWORD`** — **KEEP THESE.** An earlier draft of
  this document said nothing read them and suggested questioning them. That
  was wrong: the scan behind it missed root-level files. `seed-admin.ts` reads
  both, and it is the admin bootstrap (`npm run seed:admin`), which also seeds
  a PLATFORM_VIEWER from `VIEWER_EMAIL` / `VIEWER_PASSWORD`, falling back to
  the admin password. Deleting them would remove the only way to create or
  reset the platform admin — and admin access is what verifies a nonprofit,
  without which no checkout can complete.
- **`EMAIL_FROM`, `JWT_EXPIRES_IN`** — set but genuinely unread (verified
  across the whole repo, root files included). Safe to delete.
- **Not set, and worth setting:** `CRITICAL_ALERT_TO` (money-path alerts
  currently fall back to a built-in recipient), `SENTRY_DSN` (no error
  tracking in production), `EMAIL_PHYSICAL_ADDRESS` (marketing sends stay
  blocked by the CAN-SPAM pre-flight until set).
- **Scheduled jobs and replicas.** `server.ts` starts 18 `setInterval`
  jobs. At `numReplicas: 1` this is fine. If replicas ever go above 1,
  every job fires once per instance — duplicate digests and duplicate
  emails to real merchants and nonprofits. Before scaling horizontally,
  add a single-runner guard. Noted here because the region screen is also
  the replica screen.
