#!/bin/sh
# Restore drill — proves a backup is restorable, not merely present.
#
# A backup nobody has restored is a hypothesis. This downloads the newest dump
# from the bucket, restores it into a scratch database, and then compares row
# counts and money sums against PRODUCTION. The pass condition is that the
# numbers MATCH, not that they look plausible.
#
# Production is touched read-only: SELECT COUNT and SELECT SUM, nothing else.
#
# Required:
#   DATABASE_URL          production, read-only use here
#   SCRATCH_DATABASE_URL  the throwaway server to restore into
#   BACKUP_S3_BUCKET / BACKUP_S3_ENDPOINT / AWS_* credentials
# Optional:
#   BACKUP_S3_PREFIX      default "postgres"
set -eu

: "${DATABASE_URL:?DATABASE_URL is not set}"
: "${SCRATCH_DATABASE_URL:?SCRATCH_DATABASE_URL is not set}"
: "${BACKUP_S3_BUCKET:?BACKUP_S3_BUCKET is not set}"
: "${BACKUP_S3_ENDPOINT:?BACKUP_S3_ENDPOINT is not set}"
PREFIX="${BACKUP_S3_PREFIX:-postgres}"
export AWS_DEFAULT_REGION="${AWS_DEFAULT_REGION:-auto}"

echo "== 1. find the newest dump in the bucket =="
NEWEST=$(aws s3 ls "s3://${BACKUP_S3_BUCKET}/${PREFIX}/" \
  --endpoint-url "$BACKUP_S3_ENDPOINT" \
  | sort | tail -1 | awk '{print $4}')
[ -n "$NEWEST" ] || { echo "DRILL FAILED: the bucket has no dumps" >&2; exit 1; }
echo "   newest: $NEWEST"

echo "== 2. download it =="
cd /tmp
aws s3 cp "s3://${BACKUP_S3_BUCKET}/${PREFIX}/${NEWEST}" "./$NEWEST" \
  --endpoint-url "$BACKUP_S3_ENDPOINT" --only-show-errors
ls -la "./$NEWEST"

echo "== 3. check the gzip is intact =="
gunzip -t "./$NEWEST"
echo "   gzip OK"

echo "== 4. restore into the scratch server =="
# --clean --if-exists in the dump means a fresh target is fine; DROPs no-op.
# Errors are NOT suppressed: ON_ERROR_STOP makes a broken dump fail the drill
# rather than produce a half-restored database that passes a glance.
gunzip -c "./$NEWEST" | psql "$SCRATCH_DATABASE_URL" \
  --quiet --no-psqlrc --set ON_ERROR_STOP=on \
  > /tmp/restore.log 2>&1 || {
    echo "DRILL FAILED: psql restore errored. Tail of the log:" >&2
    tail -40 /tmp/restore.log >&2
    exit 1
  }
echo "   restored"

# IrsNonprofitRecord is included deliberately: it is the only table with real
# volume (~1.7M rows, most of the 590 MB). Without it this comparison runs
# against a near-empty schema and a trivially-passing drill would prove almost
# nothing about restoring actual data.
COUNT_SQL='SELECT
  (SELECT COUNT(*) FROM "IrsNonprofitRecord") AS irs_records,
  (SELECT COUNT(*) FROM "SeedNonprofit")      AS seed_nonprofits,
  (SELECT COUNT(*) FROM "SeedBusiness")       AS seed_businesses,
  (SELECT COUNT(*) FROM "User")           AS users,
  (SELECT COUNT(*) FROM "Merchant")       AS merchants,
  (SELECT COUNT(*) FROM "Nonprofit")      AS nonprofits,
  (SELECT COUNT(*) FROM "ProductService") AS products,
  (SELECT COUNT(*) FROM "Transaction")    AS transactions,
  (SELECT COALESCE(SUM("grossAmount"),0)    FROM "Transaction") AS gross,
  (SELECT COALESCE(SUM("nonprofitShare"),0) FROM "Transaction") AS nonprofit_share,
  (SELECT COALESCE(SUM("merchantNet"),0)    FROM "Transaction") AS merchant_net;'

echo "== 5. production (read-only) =="
PROD=$(psql "$DATABASE_URL" -At --no-psqlrc -c "$COUNT_SQL")
echo "   $PROD"

echo "== 6. restored copy =="
COPY=$(psql "$SCRATCH_DATABASE_URL" -At --no-psqlrc -c "$COUNT_SQL")
echo "   $COPY"

echo "== 7. verdict =="
if [ "$PROD" = "$COPY" ]; then
  echo "DRILL PASSED: the restored copy matches production exactly."
  echo "   $PROD"
  exit 0
fi

echo "DRILL FAILED: the restored copy does NOT match production." >&2
echo "   production: $PROD" >&2
echo "   restored:   $COPY" >&2
echo "" >&2
echo "Note: a MISMATCH can be legitimate if rows were written between the dump" >&2
echo "and this comparison. Check whether the differences are only recent rows" >&2
echo "before concluding the backup is bad -- but do check, do not assume." >&2
exit 1
