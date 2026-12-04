#!/bin/sh
# Writes .env for docker-compose.prod.yml with fresh random secrets (DEPLOY.md, "Settings"):
#   sh deploy/make-env.sh chat.example.com
# The argument is the domain visitors will use. An existing .env is never overwritten, and the
# secrets are never printed: open .env on the server to see or change them.
set -eu
cd "$(dirname "$0")/.."

domain=${1:-}
case "$domain" in
  '' | *[!A-Za-z0-9.-]* | .* | *. | *..*)
    echo "usage: sh deploy/make-env.sh your.domain   (for example chat.example.com, without https://)" >&2
    exit 2
    ;;
  *.*) ;;
  *)
    echo "usage: sh deploy/make-env.sh your.domain   (for example chat.example.com, without https://)" >&2
    exit 2
    ;;
esac
if [ -e .env ]; then
  echo ".env already exists, so nothing was changed. To start over, move it away first." >&2
  exit 1
fi

umask 077
# n random bytes as hex: letters and digits only, safe in URLs and in .env.
secret() { od -An -N"$1" -tx1 /dev/urandom | tr -d ' \n'; }
pg=$(secret 18)

cat > .env <<EOF
# Sutra on this server (docker-compose.prod.yml, DEPLOY.md). Written by deploy/make-env.sh on $(date -u +%Y-%m-%d).
# Private: this file holds the database, storage and session secrets. It is never part of an image.
# After a change: docker compose -f docker-compose.prod.yml up -d

# The site's address, used in links, emails, the embed snippet and upload addresses.
# Changing it later also needs a rebuild (the landing page shows it): docker compose -f docker-compose.prod.yml build
PUBLIC_URL=https://$domain

# Database (Postgres in docker-compose.prod.yml)
POSTGRES_PASSWORD=$pg
DATABASE_URL=postgres://sutra:$pg@127.0.0.1:4810/sutra

# Object storage (MinIO in docker-compose.prod.yml; the two keys are also MinIO's admin login).
# Browsers send large uploads to S3_PUBLIC_ENDPOINT/S3_BUCKET/..., which nginx passes to MinIO.
S3_ENDPOINT=http://127.0.0.1:4811
S3_PUBLIC_ENDPOINT=https://$domain
S3_REGION=us-east-1
S3_BUCKET=sutra
S3_ACCESS_KEY=sutra$(secret 6)
S3_SECRET_KEY=$(secret 24)
S3_FORCE_PATH_STYLE=true

# Sign-in sessions
SESSION_SECRET=$(secret 32)

# Email (new-message notices, install instructions for a web developer): an SMTP server that accepts
# mail from this server without a password, such as a relay on this server (DEPLOY.md, "Email").
# Without one, Sutra still works; those emails are not sent.
SMTP_HOST=127.0.0.1
SMTP_PORT=25
MAIL_FROM=Sutra <hello@$domain>

# Limits and speed: storage per workspace, files read at once (1 or 2), model threads per process.
STORAGE_QUOTA_BYTES=1073741824
INGEST_CONCURRENCY=2
API_MODEL_THREADS=4
WORKER_MODEL_THREADS=2

# 1 adds the sample workspace "Costume Atelier (sample)". It powers the live demo on the landing
# page, and anyone can open it (and change it) with one click. Leave 0 on a private server.
SUTRA_SAMPLE=0

# Nightly backups (the backup service): the folder on this server, the time, its time zone, days kept.
BACKUP_DIR=/var/backups/sutra
BACKUP_AT=02:30
BACKUP_TZ=UTC
BACKUP_KEEP_DAYS=14

# Optional AI plugin, off by default (DEPLOY.md, "Optional AI plugin"). When it is on, visitor
# questions and the matching passages from your documents are sent to the provider at BASE_URL.
# Free hosted tiers may keep or train on what they receive.
AI_PLUGIN_ENABLED=false
AI_PLUGIN_BASE_URL=
AI_PLUGIN_MODEL=
AI_PLUGIN_KEYS=
AI_PLUGIN_TIMEOUT_MS=4000
EOF
chmod 600 .env

echo "Wrote .env for https://$domain with new random secrets (not shown; the file is readable by you only)."
echo "Next: put your domain in deploy/nginx.conf, then build and start (DEPLOY.md, \"First start\")."
