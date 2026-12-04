# Decisions

One line per decision: the choice, why, and what was rejected.

## Setup
- **Project folder:** built in the folder the owner opened (`~/Desktop/Sutra-Chatbot-Brief`), not `~/sutra`. The owner opened this folder and asked for the build here; the brief files stay at the root. Rejected: `~/sutra` (invisible in the owner's open editor window).
- **Node 22 LTS** (`.nvmrc`), not the machine's default Node 25 (odd-numbered, non-LTS; some packages break on it). Rejected: Node 24 (no pnpm installed for it on this Mac).
- **Other projects' containers left running.** Stopping them was a step for the person; this build touches only its own. Sutra's containers have memory limits instead.
- **MinIO image:** `ghcr.io/intikhab49/minio-from-source` (MinIO server built from its public source at release 2025-10-15), already on this Mac. MinIO no longer publishes server images (Docker Hub says the repository does not exist; quay.io refuses). Rejected: switching to another S3 server (the brief names MinIO; the storage interface is plain S3, so production can use any S3 service).
- **No bind mounts in Docker**, only named volumes: avoids macOS folder-permission prompts for `~/Desktop` while nobody is awake.
- **Pinned majors whose APIs could be verified tonight** rather than brand-new majors: TypeScript 5.9, Preact 10, postgres.js 3, pdfjs-dist 5, transformers.js 3, Playwright 1.62 (its Chromium build is already cached on this Mac, saving a download on a nearly full disk).

## Storage
- **Text is stored once, as ordered chunks.** Chunks tile each document's text without overlap; the "extracted text" is the concatenation of a file's chunks (lz4-compressed column). Rejected: a second full-text column (would store every word twice).
- **The chunks table is the embedding cache.** Before embedding, look up existing chunks with the same `text_hash` (same workspace or the library) and reuse their vector. Rejected: a separate cache table (stores each vector twice).
- **Files are content-addressed per workspace** (`ws/<workspace>/<sha256>`), library files at `library/<sha256>`. Dedupe stays inside a workspace so one customer can never probe another's files by upload behaviour.
- **A `files` row owns everything derived from one original** (chunks, vectors, thumbnail, vocabulary). Documents point at files. Two documents with the same bytes in one workspace share one file, its chunks and vectors.
- **The built-in library is a set of shared files.** A bot "includes" a library book through an ordinary document row pointing at the shared file. Library storage never counts against a workspace quota.

## Engine
- **Typo tolerance with pg_trgm runs on each bot's vocabulary table**, not on chunk text: a trigram index over all chunk text would be several times the text size. Unknown query words are corrected to the closest word that really occurs in the bot's documents, so names in the documents are never "corrected" away.
- **Docker services on the default bridge network** (`network_mode: bridge`): Docker on this Mac has no free address pools for a new network. Rejected: pruning other projects' networks (not ours to touch).
- **API runs TypeScript through `tsx`** in development and in the one-command start, rather than a bundled build: transformers.js and pdf.js load files dynamically and bundle poorly. Rejected: esbuild bundle of the API.
