# Decisions

One line per decision: the choice, why, and what was rejected.

## Setup
- **Project folder:** built in the folder the owner opened (`~/Desktop/Sutra-Chatbot-Brief`), not `~/sutra`. The owner opened this folder and asked for the build here; the brief files stay at the root. Rejected: `~/sutra` (invisible in the owner's open editor window).
- **Node 22 LTS** (`.nvmrc`), not the machine's default Node 25 (odd-numbered, non-LTS; some packages break on it). Rejected: Node 24 (no pnpm installed for it on this Mac).
- **Other projects' containers left running.** Stopping them was a step for the person; this build touches only its own. Sutra's containers have memory limits instead.
- **MinIO image:** `ghcr.io/intikhab49/minio-from-source` (MinIO server built from its public source at release 2025-10-15), already on this Mac. MinIO no longer publishes server images (Docker Hub says the repository does not exist; quay.io refuses). Rejected: switching to another S3 server (the brief names MinIO; the storage interface is plain S3, so production can use any S3 service).
- **No bind mounts in Docker**, only named volumes: avoids macOS folder-permission prompts for `~/Desktop` while nobody is awake.
- **Pinned majors whose APIs could be verified tonight** rather than brand-new majors: TypeScript 5.9, Preact 10, postgres.js 3, pdfjs-dist 5, transformers.js 3, Playwright 1.62 (its Chromium build is already cached on this Mac, saving a download on a nearly full disk).

- **Docker services on the default bridge network** (`network_mode: bridge`): Docker on this Mac has no free address pools for a new network. Rejected: pruning other projects' networks (not ours to touch).
- **API runs TypeScript through `tsx`** in development and in the one-command start, rather than a bundled build: transformers.js and pdf.js load files dynamically and bundle poorly. Rejected: esbuild bundle of the API.

- **Next.js helper files are switched off** (`agentRules: false`, `experimental.agentUpgrade: false`): `next dev` would otherwise write an AGENTS.md into the app folder.
- **Fastify's URL-parameter limit is 2,048 characters**: signed source-viewer tokens carry the excerpt to highlight and are ~550 characters; the default 100 returned 414.
- **The pdf.js worker is copied into `apps/web/public` at start** (`scripts/copy-pdf-worker.mjs`, run by `pnpm sutra up` and the web app's pre-scripts) so the source viewer loads it from the same origin; it is not committed.
- **The `/design` page's chart specimens use example values, labelled "(example)"**; every number in the dashboard comes from the API.

## Storage
- **Text is stored once, as ordered chunks.** Chunks tile each document's text without overlap; the "extracted text" is the concatenation of a file's chunks (lz4-compressed column). Rejected: a second full-text column (would store every word twice).
- **The chunks table is the embedding cache.** Before embedding, look up existing chunks with the same `text_hash` (same workspace or the library) and reuse their vector. Rejected: a separate cache table (stores each vector twice).
- **Files are content-addressed per workspace** (`ws/<workspace>/<sha256>`), library files at `library/<sha256>`. Dedupe stays inside a workspace so one customer can never probe another's files by upload behaviour.
- **A `files` row owns everything derived from one original** (chunks, vectors, thumbnail, vocabulary). Documents point at files. Two documents with the same bytes in one workspace share one file, its chunks and vectors.
- **The built-in library is a set of shared files.** A bot "includes" a library book through an ordinary document row pointing at the shared file. Library storage never counts against a workspace quota.

## Engine
- **Typo tolerance with pg_trgm runs on each bot's vocabulary table**, not on chunk text: a trigram index over all chunk text would be several times the text size. Unknown query words are corrected to the closest word that really occurs in the bot's documents, so names in the documents are never "corrected" away.
- **Re-rank sentence windows, not whole chunks.** The cross-encoder reads the top 12 merged candidates three-to-five sentences at a time (45–90-word windows, one sentence of overlap); a chunk's score is its best window, and that window is the excerpt shown. Measured on the eval: whole-chunk re-ranking of the top 30 lowered recall@5 from 77.3% to 74.2% and took ~300 ms; windows of the top 12 raise it to 90.9% (MRR 0.603 → 0.836) in ~450 ms for the whole answer. Rejected: the brief's "re-rank the top ~30 passages" as written (measured worse), and windows of the top 16 (no gain over 12, +30% time).
- **Confidence thresholds come from the eval** (`eval/thresholds.json`, written by `pnpm eval --write-thresholds`). Wrong answers cost twice a correct one in the calibration; an honest "could not find" costs a quarter. A 2-fold cross-validated score is reported next to the in-sample one so the calibration's optimism is visible.
- **Extractive QA highlights; it does not decide.** Calibration set the QA-score floor to 0: downgrading "sure" answers on a low QA score made results worse. The QA span is still shown as the highlighted words inside the excerpt.
- **Chunks are 150–350 words without overlap.** A heading starts a new chunk once the current one has its 150-word minimum; shorter sections are merged with the next, so a short stain-removal entry can share a chunk with its neighbour. Sentence-window re-ranking makes that harmless for answers. Rejected: one chunk per section (hundreds of 30-word chunks with weak vectors).
- **Rule-based intent boosts** (no AI): a question about phone/email/address shows the passage's contact lines as the excerpt and is at least "partly sure"; a price question prefers spreadsheet rows and passages with prices. Spreadsheet rows are re-ranked whole. This is what makes "Price of a silk dupatta" answer from the price-list row.
- **Each re-ranked window carries the heading in force where it starts**, not the chunk's first heading (chunks can span short sections). Same accuracy on the eval (80.0%), better headings on cards.
- **Common-word pruning for keyword search is off by default** (`SUTRA_PRUNE=1` turns it on). It drops question words that are 15× more frequent in the bot's documents than the rarest question word. Measured: keyword recall@5 50.0% → 60.6%, but final accuracy 80.0% → 78.8% and cross-validated 76.3% → 66.3%. The final answer matters more than the first stage.
- **Sample bot's publishable key is fixed** (`pk_live_costumeatelier0demo`) so `demo-site/index.html` embeds it as-is. Publishable keys are public by design and locked to allowed domains.
- **CLI tools and servers exit by letting the event loop drain** after releasing model sessions: `process.exit()` makes onnxruntime-node 1.21 abort on macOS (exit code 134, measured), a natural exit returns 0.
- **Keyword search ranks by how many of the question's distinct words a passage contains, then by cover density** (`ts_rank_cd`). With plain OR'ed terms, long library pages that repeat "silk" outranked the price-list row "Silk dupatta … ₹4,500" (keyword rank 23). Measured on the eval: keyword recall@5 50.0% → 83.3%, keyword-only accuracy 22.5% → 58.8%, final accuracy 80.0% → 82.5% (cross-validated 76.3% → 78.8%); p95 single-question latency 550 → 691 ms.
- **With the models down, keyword matches are shown as "partly sure" above a low bar** (ts_rank_cd ≥ 0.02) instead of the eval-calibrated keyword-only bar, which abstains on most questions; the brief requires keyword search to keep working. Confidence is judged by the stages that actually ran, not the ones requested.
- **Answers are cached only when all three answer models are loaded.** An answer made while the re-ranker was still loading was weaker and stayed cached until the documents changed.
- **The crawler checks addresses at connect time** (a `lookup` hook on Node's http/https request) and decodes every IPv6 spelling of an IPv4 address (`::ffff:7f00:1`, NAT64, IPv4-compatible) before refusing private networks; every redirect hop is checked, robots.txt included. Found by the tests: `[::ffff:127.0.0.1]` used to get through.
- **FAQ categories must belong to the FAQ's assistant** (dashboard and REST), checked on create and edit.
- **Only 20 windows are cross-encoded per question**, picked by the question's rarer words (each leading passage keeps its best window). Eval, same code: all windows 81.3% at p50 283 ms; 20 windows 80.0% at p50 121 ms; 14 windows 78.8% at p50 104 ms.
- **Windows are cross-encoded shortest first in batches of 8**, so each batch pads to similar lengths.
- **The QA model reads only the first card's window.** Reading three tripled its time, for highlights only.
- **Everyday phrasings are reworded before searching** ("get candle wax out of a costume" → "remove candle wax from a costume"). The visitor's wording is kept for display, "Did you mean" and the cache.
- **A question that starts with a question word stands alone** (what, how, can, tell…). Only one- or two-word fragments and short questions with a pronoun are read as follow-ups.
- **Spelling correction ignores inflection-only changes** ("costumes" is not changed to "costume").
- **Busy mode.** Once 4 answers are already being worked out, further ones cross-encode 10 windows instead of 20, skip the QA highlights, and are not cached (`SUTRA_BUSY_AT`, `SUTRA_BUSY_WINDOWS`; 0 turns it off). Eval with the stored thresholds: 81.3% normally, 76.3% in busy mode. Load test (10 visitors asking back to back, cache off, straight to the API): 9.25 answers/s and p95 1625 ms without it, 14.22/s and p95 1095 ms with it.
- **One API process with 4 inference threads; no pool.** Each extra inference process cost about 350 MB. A second worker thread crashed: onnxruntime-node 1.21's binding keeps process-wide state. Two child processes of 2 threads each gave 10.07 answers/s against 9.25, for 430 MB more, and aborted when stopped mid-load. 6 and 8 threads were slower (6.05/s and 4.41/s), because the efficiency cores hold up each parallel step.

## Front end
- **Buttons are `type="button"` unless they submit.** The design-system `Button` defaults to it and every raw `<button>` carries it: the onboarding switch sat inside the name form and submitted it (found by the onboarding e2e test).
- **Light-theme status colours are darker** (success `#246436`, warning `#714b07`, danger `#9c3526`) so badge text on its own 12–14 % tint passes 4.5:1 on every light surface; axe flagged the old ones at 4.2–4.4:1.
- **The Appearance preview is a stand-in drawn with the widget's own colour rules** (instant, no network, nothing logged), labelled "the answer card above is an example". The real widget also accepts `data-preview="1"` and `Sutra.setAppearance()` if a live embed is wanted later. Rejected for now: an iframe with the real widget (slower to update, more moving parts).
- **The sign-in pages' dress-form drawing is a small, faint corner mark**: at 70 % height it was wider than the panel and sat on top of the quote.

## Tests and measurements
- **Lighthouse is measured on the production build at the real address** (`next start` on port 4800): on another port the sample widget's origin check refused the page, so the landing page was measured without its widget.
- **Load tests run with two switches**: `SUTRA_ANSWER_CACHE=off` (every request runs the whole pipeline) and `SUTRA_RATE_LIMITS=off` (one machine plays ten visitors; ignored when `NODE_ENV=production`). Numbers with the cache on are reported separately.
- **Load tests use their own account and assistant** (`scripts/load.mjs` creates "Load test" with the library on first use; its random password stays in `.tmp/`): the sample workspace's numbers are real visitor questions and must stay that way.
- **`/v1/ask` load tests go straight to the API (port 4801).** In production, nginx sends `/v1/` to the API without passing through Next. Through the Next dev server, the proxy added its own delays, and dropped requests while the machine was swapping.
