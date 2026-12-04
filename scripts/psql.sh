#!/usr/bin/env bash
# Runs psql inside the Postgres container. Reads the password from .env; never prints it.
set -euo pipefail
cd "$(dirname "$0")/.."
PW=$(grep -E '^POSTGRES_PASSWORD=' .env | cut -d= -f2-)
exec docker exec -i -e PGPASSWORD="$PW" sutra-postgres-1 psql -U sutra -d sutra -v ON_ERROR_STOP=1 "$@"
