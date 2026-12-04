#!/bin/sh
# The init service (docker-compose.prod.yml) runs this before the API and the worker start, at every
# "up". Everything here is safe to repeat:
#   1. the first time, downloads the answer models into the models volume (MODELS_DIR, about 200 MB),
#      so the API and the worker never download the same file at once;
#   2. applies database migrations and stores the built-in library (only what is missing);
#   3. with SUTRA_SAMPLE=1 in .env, adds the sample workspace "Costume Atelier (sample)".
set -eu
cd /app/apps/api
tsx=/app/node_modules/tsx/dist/cli.mjs
models=${MODELS_DIR:-/models}
marker="$models/.sutra-models-ready"
jobs=embed,rerank,qa,stt
if [ "${SUTRA_STT:-1}" = 0 ]; then jobs=embed,rerank,qa; fi

if [ -f "$marker" ]; then
  echo "init: the answer models are in $models"
else
  echo "init: downloading the answer models into $models (first start, about 200 MB)"
  ready=no
  for attempt in 1 2 3; do
    # A download that was cut off leaves a partial file behind, so each attempt starts clean.
    # (OCR language data, in tesseract/, downloads separately when first needed and is kept.)
    find "$models" -mindepth 1 -maxdepth 1 ! -name tesseract -exec rm -rf {} +
    out=$(node "$tsx" src/cli/models-check.ts "$jobs" 2>&1) || true
    printf '%s\n' "$out"
    # One line per model, "<job> <state> <model id> load=…ms", and every one must say ready.
    if printf '%s\n' "$out" | awk -v want="$(echo "$jobs" | tr ',' ' ' | wc -w)" '
      $1 ~ /^(embed|rerank|qa|stt)$/ && $4 ~ /^load=/ { n++; if ($2 != "ready") bad++ }
      END { exit !(n == want && bad == 0) }'; then
      ready=yes
      break
    fi
    echo "init: attempt $attempt of 3 did not load every model"
    if [ "$attempt" -lt 3 ]; then sleep $((attempt * 15)); fi
  done
  if [ "$ready" = yes ]; then
    date -u +%Y-%m-%dT%H:%M:%SZ > "$marker"
    echo "init: models ready"
  else
    # Sutra still starts: answers use keyword search, and the API tries to load the models again.
    echo "init: WARNING: the models could not be downloaded (see above). Check this server's access to"
    echo "init: huggingface.co, then run: docker compose -f docker-compose.prod.yml up -d --force-recreate init api worker"
  fi
fi

echo "init: database migrations and the built-in library"
node "$tsx" src/cli/seed-library.ts

if [ "${SUTRA_SAMPLE:-0}" = 1 ]; then
  echo "init: the sample workspace (SUTRA_SAMPLE=1)"
  node "$tsx" src/cli/seed.ts
fi
echo "init: done"
