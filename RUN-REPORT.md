# Run report

- **Start:** Fri Dec 4 09:26:41 IST 2026 (`date` output)
- **End:** _not yet_

## Checklist

Legend: `[x]` done and verified, `[~]` partly done (see notes), `[ ]` not started.

### Tier A
Evidence codes (E1…) point to the pasted command output under "Evidence" at the end.

**Setup**
- [x] Read brief, record start time
- [x] DECISIONS.md, git init, Docker services up, this checklist: first commit at 09:47; Postgres on 4810, MinIO on 4811/4812, Mailpit on 4813/4814 (E7)

**5.1 Storage**
- [x] Originals in object storage (MinIO) behind one small storage interface: `ObjectStore` in `packages/storage` (put, get, head, delete, ping)
- [x] Content addressing by SHA-256, stored once per workspace, delete only when unreferenced; library stored once. Tests "stores the same bytes once per workspace", "keeps workspaces apart", "keeps the stored file while any document uses it" (E1); library files are stored once for everyone (`workspace_id` NULL)
- [x] Gzip TXT/MD/HTML/CSV originals; PDF/DOCX as-is: `GZIP_KINDS` in `packages/storage`, recorded per file in `files.gzipped`
- [x] Postgres text with lz4; generated tsvector; heading path, page, char offsets; 150–350-word chunks: `COMPRESSION lz4` and `tsv … GENERATED ALWAYS` in `001_init.sql`; chunker tests (E1)
- [x] Embedding reuse by chunk-text hash: test "re-embeds only the passages that changed" (E1)
- [x] First-page WebP thumbnails, made once: `packages/engine/src/thumbs.ts`; test "uploads a file … lists it with its thumbnail" (E1)
- [x] Storage meter per workspace (files / text / search data), quota, friendly "full" message: meter on Overview; a full workspace gets HTTP 413 with a plain message

**5.2 Large documents**
- [x] Stream page by page; embed in batches of ~32; batch writes; checkpoint after each batch; resume after crash: `BATCH_SIZE = 32` in `ingest/pipeline.ts`; test "continues an interrupted read from its checkpoint: no duplicate passages" (E1)
- [x] Live progress over SSE ("Reading page 212 of 640"): progress text from `ingest/pipeline.ts`, shown live on each document card
- [x] 1–2 reading jobs at a time, lower priority than answers: the reader is its own process at a lower OS priority, at most two files at once (`worker.ts`)
- [x] Limits: 200 MB, 2,000 pages, magic-byte type check, DOCX decompressed cap, job time limit: `LIMITS` in `extract/types.ts`, `extract/detect.ts`, streamed DOCX cap, 2-hour job limit
- [x] Formats: PDF, DOCX, TXT, Markdown, URL crawl (same domain, page limit), CSV/XLSX rows; two-column Q/A sheet → FAQs: extractor tests (E1)
- [x] Delete removes chunks, vectors, thumbnail, stored file when unreferenced: test "removes it with its thumbnail and passages after the last purge" (E1)

**4. Engine**
- [x] Clean-up: normalise, synonyms (owner + built-in), spelling against bot vocabulary: text and helper tests (E1)
- [x] FAQs and pinned answers first (embedding + fuzzy), high threshold: FAQ match at 0.90 similarity (embedding) or 0.62 (fuzzy); passages picked by 👎 teaching are kept as FAQs
- [x] Keyword top 50 (FTS + pg_trgm typos) + vector top 50 (pgvector HNSW) + RRF k=60
- [x] Cross-encoder re-rank → best 5: the cross-encoder reads sentence windows of the top 12 rather than whole chunks of the top 30 (DECISIONS → Engine, measured)
- [x] Extractive QA span, highlight, 1–3 surrounding sentences
- [x] Sure / partly sure / not sure with calibrated thresholds; log unanswered: `eval/thresholds.json` written by the eval (E3); Unanswered page
- [x] 3 follow-up suggestions from FAQ titles and headings: headings that name no topic are left out (`suggest.test.ts`, E1)
- [x] Models load at start and are reused; keyword-only fallback if models fail (recorded): tests "when the models are unavailable" (E1); a `system_events` row
- [x] eval/: ≥60 questions with answer passages, ≥10 with no answer; table per stage in this report: 66 answerable + 14 with no answer; table under "Eval results" (E3)

**5.3 Accounts, keys, API**
- [x] Built-in library: 4–8 public-domain books, ≥3 categories, library/SOURCES.md: 6 books in 3 categories (costume history, fabric care, sewing and needlework)
- [x] Email + password (argon2), httpOnly session cookies; workspace → bots → categories → documents → chunks: test "signs up, reads the session, signs out, and signs in again" (E1)
- [x] pk_ per bot: allowed domains (Origin), rate-limited, rotatable: tests "refuses other websites, missing keys and unknown keys", "stops accepting a publishable key as soon as it is rotated", "limits how fast one visitor address can ask" (E1)
- [x] sk_ per workspace: shown once, stored hashed: test "shows a secret key once, stores only its hash" (E1)
- [x] POST /v1/ask; CRUD documents, categories, FAQs; OpenAPI docs page: test "uploads, reads, lists, answers from and deletes documents with a secret key" (E1); OpenAPI 3.1 at `http://localhost:4801/docs` (HTTP 200, E7)
- [x] Every query scoped to one bot + test that bot A never sees bot B: 5 tenant-isolation tests (E1)
- [x] Rate limits per key and per IP; answers rendered as text / sanitised subset: `askPerKey`, `askPerIp` and `secretKey` limits in `routes/v1.ts`
- [x] Stack: strict TS, pnpm workspace, Fastify, Next.js, packages engine/widget/db/storage, Postgres16+pgvector, MinIO, Mailpit, pg-boss, ports 4800–4899: `"strict": true` in `tsconfig.base.json`; no explicit `any` (E7)

**6. Front end**
- [x] Design system tokens + components (button, input, card, swatch chip, tabs, modal, toast, tooltip, skeleton, empty state), 8-pt grid, type scale, one icon set, dark + light, `/design` page: `demo-shots/design-*.png`
- [x] Atelier look: aubergine/ink base, brass accent, ivory text, Fraunces + Manrope, thread lines, stitched borders, fabric swatches, inline-SVG empty states
- [x] Motion: spring launcher, needle-and-thread stitch loader, unfolding cards, marker sweep, silk shimmer skeletons, transform/opacity only, reduced-motion off: `prefers-reduced-motion` in the widget styles and `globals.css`
- [x] Widget: Shadow DOM, one JS file < 60 KB gz, phone sheet / 380×600 panel, keyboard + screen reader + Esc: 34.4 KB gzipped (E2); axe finds 0 serious or critical issues with the widget closed, open and answering (E5)
- [x] Widget welcome: greeting, swatch-board categories, 4 suggested chips, recent questions (device): `demo-shots/widget-1440-dark-welcome.png`
- [x] Voice input: mic, live captions, thread waveform, auto-send after ~1.2 s silence with ring, tap to stop, en-IN default, pre-permission explainer, denied help, tooltip: e2e voice test (E6); `demo-shots/widget-1440-dark-voice-*.png`
- [x] Read aloud with word highlighting; hands-free auto read when spoken (owner can turn off): `speak.ts` follows word boundaries; `demo-shots/widget-1440-dark-read-aloud.png`
- [x] Answer actions: copy, read aloud, 👍/👎, Open source; branding (name, logo, accent, welcome, position)
- [x] demo-site/index.html with the 3-line snippet: e2e demo-shop tests (E6)
- [x] Dashboard onboarding wizard (< 3 min): the e2e test runs the whole flow (sign up → name → document → reading → ask in the preview → copy the snippet) in 4.0 s (E6)
- [x] Dashboard pages: Overview, Documents, Categories, FAQs, Unanswered, Appearance, Install, API keys, Settings (plus Inbox, Playground, Welcome)
- [x] Overview: answer-rate ring, questions over time, top questions, storage meter (real data, friendly empty states)
- [x] Header search across documents, FAQs, past questions: one search over all three
- [x] Undo on every delete, optimistic updates, toasts, works on a phone: tests "deletes with undo, and restores" (E1); 390-px screenshots
- [x] Landing page: real widget hero, snippet, "How it works" in 3 steps, Lighthouse ≥ 90: phone 95 / 100 / 100 / 100, desktop 99 / 100 / 100 / 100 (E4)
- [x] Visual self-check (1440 + 390, dark + light) for every screen, shots in demo-shots/: 113 screenshots

**Checkpoint:** [x] tests green, commit, `git tag tier-a`

### Tier B1
- [x] 1 Voice everywhere (MediaRecorder + server Whisper fallback): a spoken question made with `say` was transcribed word for word by `/v1/transcribe` (E8); voice screenshots `demo-shots/widget-1440-dark-voice-*.png`; e2e voice test (E6)
- [x] 2 Live widget designer with mock site, phone/desktop, presets (Atelier Noir, Ivory Silk, Marigold, Indigo Block-print): Appearance page, `demo-shots/app-appearance-*.png`
- [x] 3 "Why this answer?" in playground (steps, passages with score bars, span): `demo-shots/demo-why-this-answer.png`
- [x] 4 Source viewer (pdf.js page + highlight; other docs at section): `demo-shots/source-*.png`, `widget-1440-dark-source.png`; the heading shown is the section at the passage
- [x] 5 Smart answer cards (steps, table, definition, contact; spreadsheet row price answer): card tests (E1); screenshots of each kind in DEMO.md
- [x] 6 Type-ahead (5 matches, typo-tolerant, "Did you mean …?"): `widget-1440-dark-typeahead.png`
- [x] 7 Relevant suggestions first (host page title/headings): `packages/widget/src/relevance.ts` ranks suggested questions by the host page's title and headings
- [x] 8 Follow-up questions with clearable "Following up on" chip: a follow-up swaps its subject into the earlier question (text tests, E1); `demo-shots/demo-widget-follow-up.png`
- [x] 9 Talk to a person: form + consent, dashboard Inbox, live owner reply over SSE: `widget-1440-dark-handoff.png`, `widget-1440-dark-person.png`, `app-inbox-thread-*.png`
- [x] 10 👍/👎 that teaches (pick passage or write answer once, reused): `POST /api/questions/:id/teach` saves the picked passage or written answer as an FAQ, matched first from then on
- [x] 11 Quick buttons (answer, link, handoff): set in Settings, shown under the welcome
- [x] 12 Visual document library (thumb cards, drag onto category swatch): `app-documents-*.png`
- [x] 13 Install wizard (HTML, WordPress, Shopify, Wix, React) + "Send to my developer": `app-install-*.png`
- [x] 14 Save answers, A−/A+, conversation PDF download: `widget-1440-dark-saved.png`, `widget-1440-dark-large-text.png`; the PDF comes from `POST /v1/transcript`, nothing stored
- [x] 15 Share page `/b/<slug>` + QR (PNG, SVG): `b-costume-atelier-*.png`
- [x] 16 Demo workspace (sample data, library, fictional FAQ, price-list CSV, demo login) + DEMO.md with screenshots: one-click sign-in at `/login?demo=1`; DEMO.md

**Checkpoint:** [x] `git tag tier-b1`

### Tier B2
- [x] 1 Resumable multipart uploads (presigned parts, progress, resume): files over 8 MB go straight to storage in 5 MB parts, each part URL signed with its size; six tests, among them "sends a large file … in parts, resumes from the parts already there" (E9); a reload at 30% of an 18 MB file kept the 5 MB already sent (DECISIONS → Storage)
- [x] 2 Only re-process changed chunks ("12 sections changed, 230 unchanged"): test "re-embeds only the passages that changed" checks `meta.changed` = 1 changed, the rest unchanged, with only that one embedded (E9); the message comes from `ingest/pipeline.ts` and the document card shows "Re-read 1 changed, 41 reused"
- [x] 3 "Save space": keep text only, show bytes freed first: tests "shows what it frees, deletes the original, keeps the text …" and "frees a file shared by two documents once … refuses library books" (E9)
- [x] 4 halfvec measured; kept only if eval shows no meaningful loss (both numbers recorded): 776 instead of 1,540 bytes a vector, HNSW index 1.45 MB instead of 2.73 MB; eval identical at every stage (accuracy 58.8 / 76.3 / 87.5 / 82.5%), recall@5 after re-ranking 89.4% → 90.9% (E10). Kept: migration `003_halfvec.sql`
- [x] 5 Answer cache, cleared on document change, shown in "Why this answer?": the second identical question is answered from the cache in 1 ms with the trace step "Answered from the cache"; adding an FAQ clears it (E11). The key holds the assistant's cache generation, which every document or FAQ change raises
- [x] 6 Scanned PDFs via tesseract.js in background with visible state: a two-page scan with no text layer was read in the worker with the card showing "Reading scanned page 1 of 2"; 77 of 77 words recognised; an answer came from the scan; the card says "2 pages read by OCR" (E12, `demo-shots/app-documents-ocr-card.png`)
- [x] 7 Housekeeping: orphan files, failed uploads > 24 h, questions > 90 days (configurable): hourly job in the worker (`services/housekeeping.ts`); test "removes stored files nothing uses, uploads left unfinished for a day, and questions past the retention period" (E9); retention set per workspace in Settings (1–3,650 days, default 90)
- [x] 8 /healthz, /readyz, structured logs with request ids, no secrets or document text in logs: E13. Request lines carry the request id, the route pattern (never the URL or its query), status and time. Secret fields, `text`, `question` and `answer` are redacted. The 18,618-line API log contains neither the test question, nor the OCR'd text, nor the load-test password
- [x] 9 Heavy-load test: 500-page PDF + 10 concurrent visitors; pages/min, p95 < 1.5 s; bytes per page with/without halfvec: **p95 897 ms** while the file was read at 191 pages a minute (864 a minute with nobody asking), 15.5 answers a second, no errors; 6.99 KB a page with halfvec, 9.23 KB with full-precision vectors (E14). First run failed at p95 1,890 ms; the reader now steps back while visitors are being answered (DECISIONS → Storage)

**Checkpoint:** [x] `git tag tier-b2`

### Tier C
- [ ] 1 Knowledge gaps: grouped unanswered, "Top gaps this week", one-click Write FAQ
- [ ] 2 Optional AI plugin (server switch, OpenAI-compatible client, key pool + rotate-by dates, fallback, privacy warning)
- [ ] 3 Deployment kit (Dockerfile, docker-compose.prod.yml, nginx, nightly backups, DEPLOY.md)

### Final pass
- [ ] Quality gates (table below), visual self-check of every screen, self-review, README/DEMO/RUN-REPORT finished

## Quality gates

| Gate | Target | Result | Evidence |
|---|---|---|---|
| Visual self-check | every screen, both widths, both themes | | |
| Eval table | better at every stage than keyword-only | | |
| /v1/ask p95, 10 concurrent | < 1 s | | |
| Same during 500-page ingest | < 1.5 s | | |
| Storage per page | measured, with/without halfvec | | |
| Widget size gz | < 60 KB | | |
| Lighthouse landing | ≥ 90 perf + a11y | | |
| axe widget + dashboard | 0 serious/critical | | |
| Tenant isolation + storage tests | pass | | |

## Eval results

80 questions over the built-in library (66 with an answer passage, 14 with none), `pnpm eval` at 14:38 (E3). "Correct" means the right passage is shown: the first card when sure, one of up to three when partly sure. Thresholds are fitted per stage on these questions; the cross-validated line fits them on one half and scores the other.

| Stage | Recall@5 | MRR@10 | Correct | Correctly not found | Wrong | Missed | Accuracy | Thresholds (sure / partial) |
|---|---|---|---|---|---|---|---|---|
| Keyword only (Postgres FTS) | 83.3% | 0.713 | 36 | 11 | 12 | 21 | 58.8% | 1.581 / 0.609 |
| Merged (keyword + vector, RRF k=60) | 83.3% | 0.747 | 49 | 12 | 6 | 13 | 76.3% | 0.033 / 0.032 |
| + Re-ranking sentence windows of the top 12 (cross-encoder) | 89.4% | 0.835 | 57 | 13 | 7 | 3 | 87.5% | 8.763 / -2.419 |
| + Pinpointing: judged on the shown excerpt (extractive QA) | 89.4% | 0.835 | 53 | 13 | 11 | 3 | 82.5% | 8.763 / -2.419 |

- Every stage beats keyword-only search: accuracy 58.8% → 76.3% (merged) → 87.5% (re-ranked windows) → 82.5% as shown to the visitor (the excerpt itself must contain the answer).
- Cross-validated: keyword only 51.2%, full pipeline 78.8%. With the thresholds the API uses (`eval/thresholds.json`): 81.3%.
- Busy mode (10 windows, no highlights; only when 4+ answers are already in flight): 76.3% with the stored thresholds (DECISIONS → Engine).

## What does not work yet

_pending_

## What to build next

_pending_

## Evidence

Command output, pasted as printed.

**E1. Unit and API tests (14:43)**

```
$ npx vitest run packages/engine apps/api/test/api.test.ts apps/api/test/storage.test.ts
 ✓ apps/api/test/api.test.ts (22 tests) 8180ms
   ✓ accounts and sessions > signs up, reads the session, signs out, and signs in again  324ms
   ✓ documents > uploads a file, reads it, lists it with its thumbnail, and refuses unreadable files  1076ms
   ✓ documents > renames, deletes with undo, and restores a document  484ms
   ✓ secret keys and the REST API > uploads, reads, lists, answers from and deletes documents with a secret key  579ms
   ✓ public answers with a publishable key > answers from an allowed website and refuses other websites, missing keys and unknown keys  339ms
   ✓ when the models are unavailable > still answers from documents on keywords alone  371ms
   ✓ tenant isolation > does not let A read B's bot, documents, categories, FAQs, questions, leads or thumbnails  361ms
   ✓ tenant isolation > never shows B's FAQ or document content in A's answers  382ms
 ✓ apps/api/test/storage.test.ts (6 tests) 5732ms
   ✓ deleting documents > keeps the stored file while any document uses it, and removes it with its thumbnail and passages after the last purge  336ms
   ✓ resumable reading > continues an interrupted read from its checkpoint: no duplicate passages, same result as an uninterrupted read  1525ms
   ✓ replacing a document > re-embeds only the passages that changed  548ms
 ✓ packages/engine/test/chunker.test.ts (12 tests) 112ms
 ✓ packages/engine/test/extract.test.ts (11 tests) 22ms
 ✓ packages/engine/test/text.test.ts (18 tests) 27ms
 ✓ packages/engine/test/answer-helpers.test.ts (19 tests) 8ms
 ✓ packages/engine/test/cards.test.ts (19 tests) 11ms
 ✓ packages/engine/test/suggest.test.ts (5 tests) 4ms
 Test Files  8 passed (8)
      Tests  112 passed (112)
   Duration  27.98s (transform 1.16s, setup 0ms, collect 10.95s, tests 14.09s, environment 2ms, prepare 719ms)
```

**E2. Widget size (14:36)**

```
$ pnpm build:widget
widget.js: 102.1 KB minified, 34.4 KB gzipped (budget 60.0 KB)
```

**E3. Eval (14:38; latency measured while other builds ran: load average 10, 12.2 GB of swap in use)**

```
$ pnpm eval --json eval/results/run-final.json
Eval: 80 questions (66 answerable, 14 with no answer in the library), vectors=embedding, rerankTop=0, focusTop=12, focusWindows=20
| Stage | Recall@5 | MRR@10 | Correct | Correctly not found | Wrong | Missed | Accuracy | Thresholds (sure / partial) |
|---|---|---|---|---|---|---|---|---|
| Keyword only (Postgres FTS) | 83.3% | 0.713 | 36 | 11 | 12 | 21 | 58.8% | 1.581 / 0.609 |
| Merged (keyword + vector, RRF k=60) | 83.3% | 0.747 | 49 | 12 | 6 | 13 | 76.3% | 0.033 / 0.032 |
| + Re-ranking sentence windows of the top 12 (cross-encoder) | 89.4% | 0.835 | 57 | 13 | 7 | 3 | 87.5% | 8.763 / -2.419 |
| + Pinpointing: judged on the shown excerpt (extractive QA) | 89.4% | 0.835 | 53 | 13 | 11 | 3 | 82.5% | 8.763 / -2.419 |
Single-question latency (sequential, full pipeline): p50 571 ms, p95 7932 ms
Calibrated final-stage thresholds: rerankSure=8.763 rerankPartial=-2.419 spanMin=0
2-fold cross-validated (thresholds picked on one half, scored on the other):
  Keyword only: correct 29, correctly not found 12, wrong 10, missed 29, accuracy 51.2%
  Full pipeline: correct 50, correctly not found 13, wrong 13, missed 4, accuracy 78.8%
With the stored thresholds (eval/thresholds.json, as the API answers):
  Full pipeline: correct 52, correctly not found 13, wrong 11, missed 4, accuracy 81.3%
Not correct at the final stage (14): q02, q10, q14, q20, q30, q32, q35, q39, q41, q44, q45, q46, q51, n13
```

**E4. Lighthouse 13.7.0 on the production build at http://localhost:4800/ (11:56)**

```
$ npx lighthouse http://localhost:4800/ [--preset=desktop] --output=json; summary of .tmp/lh-*.json
mobile   lighthouse 13.7.0 http://localhost:4800/ at 2026-12-04T06:26:13.706Z: performance 95, accessibility 100, best-practices 100, seo 100; FCP 0.8 s, LCP 0.8 s, TBT 260 ms, CLS 0
desktop  lighthouse 13.7.0 http://localhost:4800/ at 2026-12-04T06:26:26.460Z: performance 99, accessibility 100, best-practices 100, seo 100; FCP 0.2 s, LCP 0.2 s, TBT 110 ms, CLS 0.001
```

**E5. axe-core on every public and dashboard page and the widget, dark then light (11:42)**

```
$ node scripts/axe.mjs
== dark
✓ /: 0 serious/critical, 0 moderate/minor, 44 rules passed
✓ /login: 0 serious/critical, 2 moderate/minor, 31 rules passed
✓ /signup: 0 serious/critical, 2 moderate/minor, 32 rules passed
✓ /design: 0 serious/critical, 1 moderate/minor, 46 rules passed
✓ /b/costume-atelier: 0 serious/critical, 1 moderate/minor, 37 rules passed
✓ /no-such-page: 0 serious/critical, 2 moderate/minor, 25 rules passed
✓ /source/<token>: 0 serious/critical, 2 moderate/minor, 32 rules passed
✓ /app: 0 serious/critical, 3 moderate/minor, 41 rules passed
✓ /app/documents: 0 serious/critical, 1 moderate/minor, 42 rules passed
✓ /app/categories: 0 serious/critical, 2 moderate/minor, 39 rules passed
✓ /app/faqs: 0 serious/critical, 2 moderate/minor, 39 rules passed
✓ /app/unanswered: 0 serious/critical, 1 moderate/minor, 42 rules passed
✓ /app/inbox: 0 serious/critical, 2 moderate/minor, 39 rules passed
✓ /app/playground: 0 serious/critical, 2 moderate/minor, 40 rules passed
✓ /app/appearance: 0 serious/critical, 2 moderate/minor, 41 rules passed
✓ /app/install: 0 serious/critical, 1 moderate/minor, 47 rules passed
✓ /app/keys: 0 serious/critical, 2 moderate/minor, 41 rules passed
✓ /app/settings: 0 serious/critical, 2 moderate/minor, 41 rules passed
✓ /app/welcome?new=1: 0 serious/critical, 0 moderate/minor, 38 rules passed
✓ demo shop, widget closed: 0 serious/critical, 1 moderate/minor, 36 rules passed
✓ demo shop, widget open: 0 serious/critical, 1 moderate/minor, 45 rules passed
✓ demo shop, widget answer card: 0 serious/critical, 1 moderate/minor, 47 rules passed

== light
✓ /: 0 serious/critical, 0 moderate/minor, 44 rules passed
✓ /login: 0 serious/critical, 2 moderate/minor, 31 rules passed
✓ /signup: 0 serious/critical, 2 moderate/minor, 32 rules passed
✓ /design: 0 serious/critical, 1 moderate/minor, 46 rules passed
✓ /b/costume-atelier: 0 serious/critical, 1 moderate/minor, 37 rules passed
✓ /no-such-page: 0 serious/critical, 2 moderate/minor, 25 rules passed
✓ /source/<token>: 0 serious/critical, 2 moderate/minor, 32 rules passed
✓ /app: 0 serious/critical, 3 moderate/minor, 41 rules passed
✓ /app/documents: 0 serious/critical, 1 moderate/minor, 42 rules passed
✓ /app/categories: 0 serious/critical, 2 moderate/minor, 39 rules passed
✓ /app/faqs: 0 serious/critical, 2 moderate/minor, 39 rules passed
✓ /app/unanswered: 0 serious/critical, 1 moderate/minor, 42 rules passed
✓ /app/inbox: 0 serious/critical, 2 moderate/minor, 39 rules passed
✓ /app/playground: 0 serious/critical, 2 moderate/minor, 40 rules passed
✓ /app/appearance: 0 serious/critical, 2 moderate/minor, 41 rules passed
✓ /app/install: 0 serious/critical, 1 moderate/minor, 47 rules passed
✓ /app/keys: 0 serious/critical, 2 moderate/minor, 41 rules passed
✓ /app/settings: 0 serious/critical, 2 moderate/minor, 41 rules passed
✓ /app/welcome?new=1: 0 serious/critical, 0 moderate/minor, 38 rules passed
✓ demo shop, widget closed: 0 serious/critical, 0 moderate/minor, 36 rules passed
✓ demo shop, widget open: 0 serious/critical, 0 moderate/minor, 45 rules passed
✓ demo shop, widget answer card: 0 serious/critical, 0 moderate/minor, 47 rules passed

Total serious/critical: 0
```

**E6. End-to-end tests (11:36)**

```
$ pnpm e2e
Running 4 tests using 1 worker

  ✓  1 [chromium] › e2e/demo-site.spec.ts:5:1 › demo shop: open the widget, ask, get an answer card that names its source (598ms)
  ✓  2 [chromium] › e2e/demo-site.spec.ts:19:1 › demo shop: a price question answers from the price list as a table (247ms)
  ✓  3 [chromium] › e2e/onboarding.spec.ts:4:1 › onboarding: sign up, name the assistant, add a document, watch it read, ask in the live preview, copy the snippet (4.0s)
  ✓  4 [chromium] › e2e/voice.spec.ts:40:1 › voice: speak a question (mocked SpeechRecognition), see live captions, get the answer (3.9s)

  4 passed (9.3s)
```

**E7. Services, first commit, API docs page, no explicit any (14:43)**

```
$ docker ps; git log --reverse | head -1; curl http://localhost:4801/docs/; pnpm check:any
sutra-postgres-1  pgvector/pgvector:pg16  Up 5 hours (healthy)  127.0.0.1:4810->5432/tcp
sutra-minio-1  ghcr.io/intikhab49/minio-from-source:RELEASE.2025-10-15T17-29-55Z  Up 5 hours (healthy)  127.0.0.1:4811->9000/tcp, 127.0.0.1:4812->9001/tcp
sutra-mailpit-1  axllent/mailpit:v1.31.2  Up 5 hours (healthy)  127.0.0.1:4813->1025/tcp, 127.0.0.1:4814->8025/tcp
7a84377 2026-12-04 09:47 Scaffold pnpm workspace, Docker services, library books, decisions and checklist
GET http://localhost:4801/docs/ -> HTTP 200
No explicit `any` in 139 TypeScript files.
```

**E8. Server speech (Whisper base.en), API started with speech on (15:00)**

```
$ say -o q.aiff "How do I book a fitting for a wedding costume?"; afconvert -f WAVE -d LEI16@16000 -c 1 q.aiff q.wav
wav 16000 Hz 1 ch 16 bit 2.63 s
$ curl -X POST http://localhost:4801/v1/transcribe -H 'x-sutra-key: pk_live_costumeatelier0demo' -H 'origin: http://localhost:4802' -H 'content-type: application/octet-stream' --data-binary @q.pcm   (twice)
{"text":"How do I book a fitting for a wedding costume?","ms":2115}
{"text":"How do I book a fitting for a wedding costume?","ms":1592}
$ curl -s http://localhost:4801/readyz   (models)
[('embed', 'ready', 584), ('rerank', 'ready', 408), ('qa', 'ready', 215), ('stt', 'ready', 21310)]
```

**E9. Uploads, Save space, changed passages, housekeeping (15:30)**

```
$ npx vitest run apps/api/test/storage.test.ts apps/api/test/uploads.test.ts --reporter=verbose
 ✓ apps/api/test/uploads.test.ts > resumable uploads > sends a large file straight to storage in parts, resumes from the parts already there, and finishes it into a queued document
 ✓ apps/api/test/uploads.test.ts > resumable uploads > gzips text sent in parts, like any text upload
 ✓ apps/api/test/uploads.test.ts > resumable uploads > checks size and type when an upload starts, and the real type by its first bytes when it finishes
 ✓ apps/api/test/uploads.test.ts > resumable uploads > cancels an upload and forgets its parts
 ✓ apps/api/test/uploads.test.ts > resumable uploads > sends a new version of a document in parts: it keeps the title and category, the old version goes to the trash, and reading knows what it replaces
 ✓ apps/api/test/uploads.test.ts > resumable uploads > keeps an upload private to its workspace: another workspace cannot list, sign, finish or cancel it
 ✓ apps/api/test/uploads.test.ts > save space > shows what it frees, deletes the original, keeps the text, and the source viewer shows the text
 ✓ apps/api/test/uploads.test.ts > save space > frees a file shared by two documents once, makes both text only, and refuses library books
 ✓ apps/api/test/storage.test.ts > content-addressed storage > stores the same bytes once per workspace, however many bots and documents use them
 ✓ apps/api/test/storage.test.ts > content-addressed storage > keeps workspaces apart: the same bytes in another workspace get their own file
 ✓ apps/api/test/storage.test.ts > deleting documents > keeps the stored file while any document uses it, and removes it with its thumbnail and passages after the last purge
 ✓ apps/api/test/storage.test.ts > deleting documents > does not purge a document deleted moments ago (the undo window)
 ✓ apps/api/test/storage.test.ts > resumable reading > continues an interrupted read from its checkpoint: no duplicate passages, same result as an uninterrupted read
 ✓ apps/api/test/storage.test.ts > replacing a document > re-embeds only the passages that changed
 ✓ apps/api/test/storage.test.ts > housekeeping > removes stored files nothing uses, uploads left unfinished for a day, and questions past the retention period
 Test Files  2 passed (2)
      Tests  15 passed (15)
```

**E10. halfvec, measured side by side before switching (15:04)**

```
$ psql: bytes per vector and index size, the same 1,229 library passages as vector(384) and halfvec(384)
 passages_with_vectors | vector_bytes_each | halfvec_bytes_each | vector_index_bytes | halfvec_index_bytes 
-----------------------+-------------------+--------------------+--------------------+---------------------
                  1229 |              1540 |                776 |            2727936 |             1449984
(1 row)

$ pnpm eval   (full-precision vectors, 14:55)
Eval: 80 questions (66 answerable, 14 with no answer in the library), vectors=embedding, rerankTop=0, focusTop=12, focusWindows=20
| Stage | Recall@5 | MRR@10 | Correct | Correctly not found | Wrong | Missed | Accuracy | Thresholds (sure / partial) |
|---|---|---|---|---|---|---|---|---|
| Keyword only (Postgres FTS) | 83.3% | 0.713 | 36 | 11 | 12 | 21 | 58.8% | 1.581 / 0.609 |
| Merged (keyword + vector, RRF k=60) | 83.3% | 0.747 | 49 | 12 | 6 | 13 | 76.3% | 0.033 / 0.032 |
| + Re-ranking sentence windows of the top 12 (cross-encoder) | 89.4% | 0.835 | 57 | 13 | 8 | 2 | 87.5% | 8.763 / -2.530 |
| + Pinpointing: judged on the shown excerpt (extractive QA) | 89.4% | 0.835 | 53 | 13 | 12 | 2 | 82.5% | 8.763 / -2.530 |
Single-question latency (sequential, full pipeline): p50 112 ms, p95 191 ms
Calibrated final-stage thresholds: rerankSure=8.763 rerankPartial=-2.530 spanMin=0
2-fold cross-validated (thresholds picked on one half, scored on the other):
  Keyword only: correct 29, correctly not found 12, wrong 10, missed 29, accuracy 51.2%
  Full pipeline: correct 46, correctly not found 13, wrong 13, missed 8, accuracy 73.8%
With the stored thresholds (eval/thresholds.json, as the API answers):
  Full pipeline: correct 51, correctly not found 13, wrong 11, missed 5, accuracy 80.0%
Not correct at the final stage (14): q02, q10, q14, q20, q30, q32, q35, q39, q41, q44, q45, q46, q51, n13

$ pnpm eval   (halfvec, 15:04)
Eval: 80 questions (66 answerable, 14 with no answer in the library), vectors=embedding_half, rerankTop=0, focusTop=12, focusWindows=20
| Stage | Recall@5 | MRR@10 | Correct | Correctly not found | Wrong | Missed | Accuracy | Thresholds (sure / partial) |
|---|---|---|---|---|---|---|---|---|
| Keyword only (Postgres FTS) | 83.3% | 0.713 | 36 | 11 | 12 | 21 | 58.8% | 1.581 / 0.609 |
| Merged (keyword + vector, RRF k=60) | 83.3% | 0.747 | 49 | 12 | 6 | 13 | 76.3% | 0.033 / 0.032 |
| + Re-ranking sentence windows of the top 12 (cross-encoder) | 90.9% | 0.836 | 57 | 13 | 8 | 2 | 87.5% | 8.763 / -2.530 |
| + Pinpointing: judged on the shown excerpt (extractive QA) | 90.9% | 0.836 | 53 | 13 | 12 | 2 | 82.5% | 8.763 / -2.530 |
Single-question latency (sequential, full pipeline): p50 109 ms, p95 210 ms
Calibrated final-stage thresholds: rerankSure=8.763 rerankPartial=-2.530 spanMin=0
2-fold cross-validated (thresholds picked on one half, scored on the other):
  Keyword only: correct 29, correctly not found 12, wrong 10, missed 29, accuracy 51.2%
  Full pipeline: correct 46, correctly not found 13, wrong 13, missed 8, accuracy 73.8%
With the stored thresholds (eval/thresholds.json, as the API answers):
  Full pipeline: correct 51, correctly not found 13, wrong 11, missed 5, accuracy 80.0%
Not correct at the final stage (14): q02, q10, q14, q20, q30, q32, q35, q39, q41, q44, q45, q46, q51, n13
```

**E11. Answer cache in "Why this answer?" (15:33; playground endpoint, load-test assistant)**

```
$ python3 cachecheck.py   (POST /api/bots/:id/ask four times; an FAQ added after the second)
1st ask: cached=false, 242 ms; trace step 'cache': Not in the cache
2nd ask, same question: cached=true, 1 ms; trace step 'cache': Answered from the cache: same question, documents unchanged
An FAQ is added to this assistant (its answers change)
3rd ask, same question: cached=false, 159 ms; trace step 'cache': Not in the cache
4th ask, same question: cached=true, 1 ms; trace step 'cache': Answered from the cache: same question, documents unchanged
```

**E12. Scanned PDF read by OCR (15:32)**

```
$ node scripts/ocr-check.mjs
Scanned PDF: 2 pages, 119 KB, page images only (no text layer)
    0.5 s  status processing, stage reading
    1.4 s  status processing, stage ocr
    2.2 s  status ready
Live progress on the document card: "Opening the file…" → "Reading scanned page 1 of 2" → "Reading page 1 of 2" → "Reading scanned page 2 of 2" → "Ready: 1 passage"
Status ready; pages read by OCR: 2; passages: 1
Words recognised: 77 of 77 printed words (100.0%)
Ask "How long does a zardozi repair take?": partial; first card from the scanned PDF, page 1
Dashboard card: "2 pages read by OCR" (demo-shots/app-documents-ocr-card.png)
Deleted the test document: HTTP 200
```

**E13. Health, readiness and logs (15:33)**

```
$ curl http://localhost:4801/healthz; curl http://localhost:4801/readyz
{"ok":true,"uptimeSeconds":194}  (HTTP 200)
{"ok":true,"degraded":[],"checks":{"database":{"ok":true,"ms":7},"storage":{"ok":true,"ms":12}},"models":[{"job":"embed","state":"ready","loadMs":162},{"job":"rerank","state":"ready","loadMs":75},{"job":"qa","state":"ready","loadMs":91},{"job":"stt","state":"off","loadMs":null}],"jobs":{"queued":0,"active":0,"failed":0},"answerCacheEntries":0,"memoryMb":53,"uptimeSeconds":194}  (HTTP 200)
$ tail .tmp/api.log   (request lines)
{"level":30,"time":1796378616028,"pid":59175,"hostname":"…","name":"sutra-api","reqId":"wRcKdx-WLfMG","method":"GET","route":"/api/bots/:id/faqs","status":200,"ms":3,"msg":"request"}
{"level":30,"time":1796378616033,"pid":59175,"hostname":"…","name":"sutra-api","reqId":"GUt6xZLWtoK9","method":"DELETE","route":"/api/faqs/:id","status":200,"ms":4,"msg":"request"}
$ wc -l .tmp/api.log; grep -c "<question of E11>" .tmp/api.log; grep -ci zardozi .tmp/api.log .tmp/worker.log; grep -cF "<load-test password>" .tmp/api.log
18618
0
.tmp/worker.log:0
.tmp/api.log:0
0
```

**E14. Heavy-load test: a 500-page PDF read while 10 visitors ask back to back (15:09–15:29; API with cache and rate limits off)**

```
$ node scripts/heavy-load.mjs        (first run, 15:09: reader at nice 10 only)
Heavy-load test: a 500-page PDF (0.7 MB) read while 10 visitors asked back to back, via http://localhost:4801
  status ready; uploaded in 0.1 s; ready after 93 s; pages read per minute: 354 (from the first page read: 85 s)
  answers while reading: 699 (7.54/s), errors {}
  latency  p50 1309 ms · p90 1659 ms · p95 1890 ms · p99 2365 ms · max 2850 ms
  reader memory (footprint, sampled every 5 s): start 1287 MB, peak 2458 MB, end 2458 MB
  passages 633 (1.27 a page); per page: original 1.43 KB, text 0.95 KB, keyword index 2.66 KB, vectors 2.49 KB as halfvec (4.65 KB at full precision), thumbnail 0.03 KB
  storage per page: 7.57 KB with halfvec, 9.73 KB with full-precision vectors

$ node scripts/heavy-load.mjs        (15:13: reader always at background priority, efficiency cores only)
Heavy-load test: a 500-page PDF (0.7 MB) read while 10 visitors asked back to back, via http://localhost:4801
  status ready; uploaded in 0.1 s; ready after 395 s; pages read per minute: 82 (from the first page read: 366 s)
  answers while reading: 5007 (12.68/s), errors {}
  latency  p50 752 ms · p90 1048 ms · p95 1163 ms · p99 1537 ms · max 2580 ms
  reader memory (footprint, sampled every 5 s): start 481 MB, peak 2468 MB, end 2468 MB
  passages 634 (1.27 a page); per page: original 1.43 KB, text 0.96 KB, keyword index 2.35 KB, vectors 2.47 KB as halfvec (4.66 KB at full precision), thumbnail 0.03 KB
  storage per page: 7.24 KB with halfvec, 9.43 KB with full-precision vectors

$ node scripts/heavy-load.mjs        (15:20: utility QoS clamp instead)
Heavy-load test: a 500-page PDF (0.7 MB) read while 10 visitors asked back to back, via http://localhost:4801
  status ready; uploaded in 0.1 s; ready after 140 s; pages read per minute: 232 (from the first page read: 129 s)
  answers while reading: 1061 (7.56/s), errors {}
  latency  p50 1272 ms · p90 1848 ms · p95 2056 ms · p99 2525 ms · max 2860 ms
  reader memory (footprint, sampled every 5 s): start 2344 MB, peak 2402 MB, end 2402 MB
  passages 635 (1.27 a page); per page: original 1.43 KB, text 0.96 KB, keyword index 2.16 KB, vectors 2.42 KB as halfvec (4.66 KB at full precision), thumbnail 0.03 KB
  storage per page: 6.99 KB with halfvec, 9.24 KB with full-precision vectors

$ node scripts/heavy-load.mjs        (15:25, as committed: background priority only while visitors are being answered; passages embedded 8 at a time)
Heavy-load test: a 500-page PDF (0.7 MB) read while 10 visitors asked back to back, via http://localhost:4801
  status ready; uploaded in 0.1 s; ready after 170 s; pages read per minute: 191 (from the first page read: 157 s)
  answers while reading: 2638 (15.50/s), errors {}
  latency  p50 628 ms · p90 819 ms · p95 897 ms · p99 1053 ms · max 1277 ms
  reader memory (footprint, sampled every 5 s): start 429 MB, peak 958 MB, end 822 MB
  passages 634 (1.27 a page); per page: original 1.43 KB, text 0.96 KB, keyword index 2.16 KB, vectors 2.41 KB as halfvec (4.66 KB at full precision), thumbnail 0.03 KB
  storage per page: 6.99 KB with halfvec, 9.23 KB with full-precision vectors

$ node scripts/heavy-load.mjs --concurrency 0     (15:28, as committed, nobody asking)
Heavy-load test: a 500-page PDF (0.7 MB) read while 0 visitors asked back to back, via http://localhost:4801
  status ready; uploaded in 0.1 s; ready after 38 s; pages read per minute: 864 (from the first page read: 35 s)
  answers while reading: 0 (0.00/s), errors {}
  latency  p50 NaN ms · p90 NaN ms · p95 NaN ms · p99 NaN ms · max NaN ms
  reader memory (footprint, sampled every 5 s): start 832 MB, peak 839 MB, end 839 MB
  passages 633 (1.27 a page); per page: original 1.43 KB, text 0.96 KB, keyword index 2.24 KB, vectors 2.41 KB as halfvec (4.65 KB at full precision), thumbnail 0.03 KB
  storage per page: 7.07 KB with halfvec, 9.31 KB with full-precision vectors
```

**E15. `/v1/ask` with 10 visitors asking back to back and no file being read (15:07; cache and rate limits off, busy mode on)**

```
$ node scripts/load.mjs --base http://localhost:4801 --concurrency 10
15:07:57
Load test (gate: 10 visitors, cache off, busy mode on): 10 visitors asking back to back for 60 s via http://localhost:4801
  answers 964 (15.99/s), errors {}, from cache 0
  confidence {"partial":636,"none":300,"sure":28}
  latency  p50 600 ms · p90 780 ms · p95 935 ms · p99 1111 ms · max 1567 ms
  engine time reported by the API: p50 551 ms · p95 823 ms
  api footprint: 810 MB
```
