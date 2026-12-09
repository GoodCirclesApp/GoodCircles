# Backup job image.
#
# Needs THREE things in one place, which no stock image has:
#   pg_dump 18  -- the server is postgres-ssl:18, and pg_dump must be >= the
#                  server's major version or it refuses to run
#   node        -- to run scripts/backup-db.mjs (size check, retention, the
#                  upload hook and its ordering guarantees)
#   aws-cli     -- to ship the dump to any S3-compatible bucket
#
# Based on the Postgres image rather than a Node image because getting a
# matching-major pg_dump into a Node base is the harder half.
#
# Build context is the REPO ROOT, so scripts/ is reachable:
#   docker build -f ops/backup/Dockerfile .
FROM postgres:18-alpine

RUN apk add --no-cache nodejs aws-cli

WORKDIR /app
COPY scripts/backup-db.mjs ./backup-db.mjs
COPY ops/backup/upload-s3.sh ./upload-s3.sh
COPY ops/backup/restore-drill.sh ./restore-drill.sh
RUN chmod +x ./upload-s3.sh ./restore-drill.sh

# Dumps land here first. On Railway this is ephemeral container disk, which is
# fine and deliberate: the dump's real home is the bucket, and BACKUP_UPLOAD_CMD
# must succeed before rotation is allowed to delete anything.
ENV BACKUP_DIR=/tmp/backups

CMD ["node", "backup-db.mjs"]
