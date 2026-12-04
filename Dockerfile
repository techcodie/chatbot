# syntax=docker/dockerfile:1
# Sutra in one image: the API, the document reader (worker) and the web app. docker-compose.prod.yml
# starts each from this image with its own command. A second, small target ("backup") runs the
# nightly backups. See DEPLOY.md.
#
#   docker compose -f docker-compose.prod.yml build
#
# The API and the worker run their TypeScript through tsx, as in development. The web app is a
# production Next.js build. The answer models are not in the image: they download into the models
# volume (MODELS_DIR=/models) on the first start, about 200 MB.

FROM node:22-bookworm-slim AS base
ENV NEXT_TELEMETRY_DISABLED=1
RUN npm install -g pnpm@9.15.9 && npm cache clean --force
WORKDIR /app

# 1. Packages, exactly as in the lockfile. Rebuilt only when a package.json or the lockfile changes.
FROM base AS deps
# CI: no prompts while installing and building. onnxruntime-node: the CPU build only, without CUDA.
ENV CI=1 \
    ONNXRUNTIME_NODE_INSTALL_CUDA=skip
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
COPY packages/db/package.json packages/db/
COPY packages/engine/package.json packages/engine/
COPY packages/shared/package.json packages/shared/
COPY packages/storage/package.json packages/storage/
COPY packages/widget/package.json packages/widget/
RUN --mount=type=cache,id=sutra-pnpm-store,target=/pnpm-store \
    pnpm install --frozen-lockfile --store-dir /pnpm-store

# 2. The widget (served by the API at /widget.js, size budget checked) and the web app.
FROM deps AS build
# The landing page shows the embed snippet with the site's address, fixed when the web app is built.
ARG PUBLIC_URL=http://localhost:4800
ENV PUBLIC_URL=${PUBLIC_URL}
COPY . .
RUN pnpm --filter @sutra/widget run build \
 && node scripts/copy-pdf-worker.mjs \
 && pnpm --filter @sutra/web exec next build \
 && rm -rf apps/web/.next/cache \
 && mv apps/web/.next /web-next

# 3. The app. The code stays owned by root, read-only to the app, which writes only to the models
#    volume, its temporary folder and the web app's build folder (.next, as Next.js expects).
FROM base AS app
ENV NODE_ENV=production \
    MODELS_DIR=/models \
    SUTRA_TMP=/app/.tmp
COPY --from=build /app /app
COPY --from=build --chown=node:node /web-next /app/apps/web/.next
RUN mkdir -p /models /app/.tmp /app/apps/web/.next/cache \
 && chown node:node /models /app/.tmp /app/apps/web/.next/cache
# The image's "node" user, by number so the host and volume owners agree on it.
USER 1000:1000
WORKDIR /app/apps/api
CMD ["node", "/app/node_modules/tsx/dist/cli.mjs", "src/server.ts"]

# 4. Backups: pg_dump and pg_restore from the same Postgres 16 image as the database, and the MinIO
#    client (mc, one static binary) from the MinIO server image that docker-compose.prod.yml runs.
FROM ghcr.io/intikhab49/minio-from-source:RELEASE.2025-10-15T17-29-55Z AS mc

FROM pgvector/pgvector:pg16 AS backup
COPY --from=mc /usr/bin/mc /usr/local/bin/mc
COPY deploy/backup.sh deploy/backup-loop.sh deploy/restore.sh /usr/local/bin/
RUN chmod 755 /usr/local/bin/mc /usr/local/bin/backup.sh /usr/local/bin/backup-loop.sh /usr/local/bin/restore.sh
ENV BACKUP_DIR=/backups
ENTRYPOINT []
CMD ["backup-loop.sh"]
