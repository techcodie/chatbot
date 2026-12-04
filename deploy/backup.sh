#!/usr/bin/env bash
# Sutra backup: the database (pg_dump, custom format) and the object storage bucket (mc mirror) into
# one dated folder, then removes folders older than BACKUP_KEEP_DAYS (14).
#
#   $BACKUP_DIR/2026-12-05T0230Z/postgres.dump   the whole database, for pg_restore
#   $BACKUP_DIR/2026-12-05T0230Z/objects/…        every stored file, by its key in the bucket
#   $BACKUP_DIR/2026-12-05T0230Z/MANIFEST.txt     what is inside, with the dump's SHA-256
#   $BACKUP_DIR/latest                            link to the newest folder
#
# Stored files are named by their SHA-256 and never change once written, so each night's objects/
# starts as hard links to the previous night's: a night costs only the files added that day, and
# every folder is still a complete copy that matches its own database dump. Files that are still
# being uploaded (uploads/…) are skipped.
#
# The backup service in docker-compose.prod.yml runs this every night (backup-loop.sh). Run it now:
#   docker compose -f docker-compose.prod.yml exec backup backup.sh
# Restore with restore.sh (DEPLOY.md, "Backups and restore").
set -Eeuo pipefail
umask 077
export LC_ALL=C

BACKUP_DIR=${BACKUP_DIR:-/backups}
KEEP_DAYS=${BACKUP_KEEP_DAYS:-14}
export PGHOST=${PGHOST:-postgres} PGPORT=${PGPORT:-5432} PGUSER=${PGUSER:-sutra} PGDATABASE=${PGDATABASE:-sutra}
: "${PGPASSWORD:?PGPASSWORD is not set}"
S3_ENDPOINT=${S3_ENDPOINT:-http://minio:9000}
S3_BUCKET=${S3_BUCKET:-sutra}
: "${S3_ACCESS_KEY:?S3_ACCESS_KEY is not set}"
: "${S3_SECRET_KEY:?S3_SECRET_KEY is not set}"
if ! [[ $KEEP_DAYS =~ ^[1-9][0-9]{0,3}$ ]]; then
  echo "BACKUP_KEEP_DAYS must be a whole number of days, got: $KEEP_DAYS" >&2
  exit 2
fi

log() { printf '%s backup: %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$*"; }

mkdir -p "$BACKUP_DIR"
exec 9>"$BACKUP_DIR/.lock"
if ! flock -n 9; then
  log "another backup is still running; this one is skipped"
  exit 0
fi

stamp=$(date -u +%Y-%m-%dT%H%MZ)
final="$BACKUP_DIR/$stamp"
work="$BACKUP_DIR/.partial-$stamp"
if [[ -e $final ]]; then
  log "$stamp already exists; skipped"
  exit 0
fi

# mc keeps its settings (with the storage keys) in a private temporary folder, removed at exit.
MC_CONFIG_DIR=$(mktemp -d)
export MC_CONFIG_DIR
cleanup() {
  rm -rf "$MC_CONFIG_DIR"
  if [[ -d $work ]]; then rm -rf "$work"; fi
}
trap cleanup EXIT
trap 'log "FAILED at line $LINENO; the partial copy was removed and earlier backups are untouched"' ERR

# Leftovers of a run that was interrupted.
find "$BACKUP_DIR" -mindepth 1 -maxdepth 1 -name '.partial-*' -exec rm -rf {} +
mkdir -p "$work/objects"
started=$SECONDS

log "database $PGDATABASE: pg_dump"
pg_dump --format=custom --compress=6 --no-owner --no-privileges --file="$work/postgres.dump"
# Proves the archive can be read back.
pg_restore --list "$work/postgres.dump" > /dev/null

log "bucket $S3_BUCKET: mirror"
prev=$(find "$BACKUP_DIR" -mindepth 1 -maxdepth 1 -type d -name '20[0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9][0-9][0-9]Z' | sort | tail -n 1)
if [[ -n $prev && -d $prev/objects ]]; then
  cp -al "$prev/objects/." "$work/objects/"
fi
mc alias set src "$S3_ENDPOINT" "$S3_ACCESS_KEY" "$S3_SECRET_KEY" --api S3v4 > /dev/null
mc mirror --quiet --overwrite --remove --exclude 'uploads/*' "src/$S3_BUCKET" "$work/objects" > /dev/null

files=$(find "$work/objects" -type f | wc -l)
dump_bytes=$(stat -c %s "$work/postgres.dump")
{
  echo "Sutra backup $stamp"
  echo "database: $PGDATABASE on $PGHOST, postgres.dump, $dump_bytes bytes, sha256 $(sha256sum "$work/postgres.dump" | cut -d' ' -f1)"
  echo "objects: $files files from bucket $S3_BUCKET (uploads in progress are not included)"
  echo "restore: restore.sh $final (see DEPLOY.md)"
} > "$work/MANIFEST.txt"

mv "$work" "$final"
ln -sfn "$stamp" "$BACKUP_DIR/latest"

# Keep BACKUP_KEEP_DAYS days. The newest backup is never removed.
cutoff=$(date -u -d "-$KEEP_DAYS days" +%Y-%m-%dT%H%MZ)
for dir in "$BACKUP_DIR"/20[0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9][0-9][0-9]Z; do
  [[ -d $dir && $dir != "$final" ]] || continue
  name=${dir##*/}
  if [[ $name < $cutoff ]]; then
    rm -rf "$dir"
    log "removed $name (older than $KEEP_DAYS days)"
  fi
done

date -u +%Y-%m-%dT%H:%M:%SZ > "$BACKUP_DIR/.last-success"
total=$(du -shc "$BACKUP_DIR"/20[0-9][0-9]-* 2>/dev/null | tail -n 1 | cut -f1)
log "done in $((SECONDS - started)) s: $stamp has the database ($dump_bytes bytes) and $files files; all backups together use $total"
