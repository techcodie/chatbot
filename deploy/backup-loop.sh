#!/usr/bin/env bash
# The backup service's main process: runs backup.sh every night at BACKUP_AT (HH:MM in the
# container's time zone, TZ). The result of the last run is kept for the health check.
set -Eeuo pipefail

at=${BACKUP_AT:-02:30}
if ! [[ $at =~ ^([01][0-9]|2[0-3]):[0-5][0-9]$ ]]; then
  echo "BACKUP_AT must be HH:MM (24-hour), got: $at" >&2
  exit 2
fi
trap 'exit 0' TERM INT
echo "backup: every night at $at ($(date +%Z)), keeping ${BACKUP_KEEP_DAYS:-14} days in ${BACKUP_DIR:-/backups}"

while true; do
  now=$(date +%s)
  next=$(date -d "today $at" +%s)
  if ((next <= now)); then next=$(date -d "tomorrow $at" +%s); fi
  # Sleep in the background and wait, so a stop signal is handled at once.
  sleep $((next - now)) &
  wait $!
  if backup.sh; then
    echo ok > /tmp/backup-health
  else
    echo failed > /tmp/backup-health
    echo "backup: the backup FAILED (see above); the next attempt is tomorrow at $at" >&2
  fi
done
