#!/usr/bin/env bash
# Restores one backup folder made by backup.sh: the database is replaced by its dump, and the bucket
# is made to match its objects/ folder exactly. Stop the app first (DEPLOY.md, "Backups and restore"):
#   docker compose -f docker-compose.prod.yml stop api worker web
#   docker compose -f docker-compose.prod.yml run --rm backup restore.sh /backups/latest
#   docker compose -f docker-compose.prod.yml up -d
# It asks you to type RESTORE first (RESTORE_CONFIRM=yes skips the question).
set -Eeuo pipefail
umask 077
export LC_ALL=C

if [[ $# -ne 1 ]]; then
  echo "usage: restore.sh /backups/<folder>   (for example /backups/latest)" >&2
  exit 2
fi
src=$(cd "$1" && pwd -P)
if [[ ! -f $src/postgres.dump || ! -d $src/objects ]]; then
  echo "$src is not a Sutra backup folder (postgres.dump and objects/ expected)" >&2
  exit 2
fi
export PGHOST=${PGHOST:-postgres} PGPORT=${PGPORT:-5432} PGUSER=${PGUSER:-sutra} PGDATABASE=${PGDATABASE:-sutra}
: "${PGPASSWORD:?PGPASSWORD is not set}"
S3_ENDPOINT=${S3_ENDPOINT:-http://minio:9000}
S3_BUCKET=${S3_BUCKET:-sutra}
: "${S3_ACCESS_KEY:?S3_ACCESS_KEY is not set}"
: "${S3_SECRET_KEY:?S3_SECRET_KEY is not set}"

log() { printf '%s restore: %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$*"; }

# The dump must be intact before anything is removed.
pg_restore --list "$src/postgres.dump" > /dev/null
echo "This REPLACES the database \"$PGDATABASE\" and the bucket \"$S3_BUCKET\" with the backup ${src##*/}."
if [[ ${RESTORE_CONFIRM:-} != yes ]]; then
  read -r -p 'Type RESTORE to continue: ' answer
  if [[ $answer != RESTORE ]]; then
    echo "Nothing was changed."
    exit 1
  fi
fi

# The database must not change under a running API or worker.
open=$(psql -X -At --dbname=postgres -c "SELECT count(*) FROM pg_stat_activity WHERE datname = '$PGDATABASE' AND pid <> pg_backend_pid()")
if ((open > 0)); then
  echo "Something is still connected to the database $PGDATABASE (open connections: $open), so nothing was changed." >&2
  echo "Stop the app first: docker compose -f docker-compose.prod.yml stop api worker web" >&2
  exit 1
fi

MC_CONFIG_DIR=$(mktemp -d)
export MC_CONFIG_DIR
trap 'rm -rf "$MC_CONFIG_DIR"' EXIT

log "database $PGDATABASE: recreating it from postgres.dump"
psql -X -q -v ON_ERROR_STOP=1 --dbname=postgres -c "DROP DATABASE IF EXISTS \"$PGDATABASE\"" -c "CREATE DATABASE \"$PGDATABASE\""
pg_restore --exit-on-error --no-owner --no-privileges --dbname="$PGDATABASE" "$src/postgres.dump"

log "bucket $S3_BUCKET: making it match the backup"
mc alias set dst "$S3_ENDPOINT" "$S3_ACCESS_KEY" "$S3_SECRET_KEY" --api S3v4 > /dev/null
mc mb --ignore-existing "dst/$S3_BUCKET" > /dev/null
mc mirror --quiet --overwrite --remove --exclude 'uploads/*' "$src/objects" "dst/$S3_BUCKET" > /dev/null

log "restored ${src##*/}. Start the app again: docker compose -f docker-compose.prod.yml up -d"
