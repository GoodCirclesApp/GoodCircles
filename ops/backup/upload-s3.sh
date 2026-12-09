#!/bin/sh
# Ship one dump to an S3-compatible bucket.
#
# Invoked by scripts/backup-db.mjs via BACKUP_UPLOAD_CMD, which appends the
# dump's path as the final argument -- so the file arrives here as "$1".
#
# Exits non-zero on any failure, which is what makes the backup script abort
# BEFORE rotation. A failed upload must never be allowed to retire an older
# backup that is still good.
#
# Required:
#   BACKUP_S3_BUCKET        bucket name
#   BACKUP_S3_ENDPOINT      S3 endpoint URL
#   AWS_ACCESS_KEY_ID       }
#   AWS_SECRET_ACCESS_KEY   } read by aws-cli directly
# Optional:
#   BACKUP_S3_PREFIX        key prefix. Default "postgres"
#   AWS_DEFAULT_REGION      default "auto" (what R2 and Railway buckets want)
set -eu

FILE="${1:?no dump path was passed}"
[ -f "$FILE" ] || { echo "[upload] no such file: $FILE" >&2; exit 1; }

: "${BACKUP_S3_BUCKET:?BACKUP_S3_BUCKET is not set}"
: "${BACKUP_S3_ENDPOINT:?BACKUP_S3_ENDPOINT is not set}"
: "${AWS_ACCESS_KEY_ID:?AWS_ACCESS_KEY_ID is not set}"
: "${AWS_SECRET_ACCESS_KEY:?AWS_SECRET_ACCESS_KEY is not set}"

PREFIX="${BACKUP_S3_PREFIX:-postgres}"
export AWS_DEFAULT_REGION="${AWS_DEFAULT_REGION:-auto}"

KEY="${PREFIX}/$(basename "$FILE")"
echo "[upload] s3://${BACKUP_S3_BUCKET}/${KEY}"

aws s3 cp "$FILE" "s3://${BACKUP_S3_BUCKET}/${KEY}" \
  --endpoint-url "$BACKUP_S3_ENDPOINT" \
  --only-show-errors

# Confirm it is actually there. `aws s3 cp` exiting 0 is good evidence but not
# proof the object is readable, and this is the step everything else trusts.
SIZE=$(aws s3api head-object \
  --bucket "$BACKUP_S3_BUCKET" \
  --key "$KEY" \
  --endpoint-url "$BACKUP_S3_ENDPOINT" \
  --query ContentLength --output text)

LOCAL=$(wc -c < "$FILE" | tr -d ' ')
if [ "$SIZE" != "$LOCAL" ]; then
  echo "[upload] size mismatch: local ${LOCAL} bytes, remote ${SIZE} bytes" >&2
  exit 1
fi

echo "[upload] verified ${SIZE} bytes in the bucket"
