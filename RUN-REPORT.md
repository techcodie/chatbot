# Run report

- **Start:** Fri Dec 4 09:26:41 IST 2026 (`date` output)
- **End:** Fri Dec 4 17:06:32 IST 2026 (`date` output)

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
- [x] Widget: Shadow DOM, one JS file < 60 KB gz, phone sheet / 380×600 panel, keyboard + screen reader + Esc: 34.7 KB gzipped (E2); axe finds 0 serious or critical issues with the widget closed, open and answering (E5)
- [x] Widget welcome: greeting, swatch-board categories, 4 suggested chips, recent questions (device): `demo-shots/widget-1440-dark-welcome.png`
- [x] Voice input: mic, live captions, thread waveform, auto-send after ~1.2 s silence with ring, tap to stop, en-IN default, pre-permission explainer, denied help, tooltip: e2e voice test (E6); `demo-shots/widget-1440-dark-voice-*.png`
- [x] Read aloud with word highlighting; hands-free auto read when spoken (owner can turn off): `speak.ts` follows word boundaries; `demo-shots/widget-1440-dark-read-aloud.png`
- [x] Answer actions: copy, read aloud, 👍/👎, Open source; branding (name, logo, accent, welcome, position)
- [x] demo-site/index.html with the 3-line snippet: e2e demo-shop tests (E6)
- [x] Dashboard onboarding wizard (< 3 min): the e2e test runs the whole flow (sign up → name → document → reading → ask in the preview → copy the snippet) in 7.4 s, just after the reader restarted (E6)
- [x] Dashboard pages: Overview, Documents, Categories, FAQs, Unanswered, Appearance, Install, API keys, Settings (plus Inbox, Playground, Welcome)
- [x] Overview: answer-rate ring, questions over time, top questions, storage meter (real data, friendly empty states)
- [x] Header search across documents, FAQs, past questions: one search over all three
- [x] Undo on every delete, optimistic updates, toasts, works on a phone: tests "deletes with undo, and restores" (E1); 390-px screenshots
- [x] Landing page: real widget hero, snippet, "How it works" in 3 steps, Lighthouse ≥ 90: phone performance median 98 of four runs with accessibility 100 in each, desktop 100 / 100 / 100 / 100 (E4)
- [x] Visual self-check (1440 + 390, dark + light) for every screen, shots in demo-shots/: all 18 pages re-taken on the final build, 72 screenshots (E19), plus widget and demo shots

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
- [x] 9 Heavy-load test: 500-page PDF + 10 concurrent visitors; pages/min, p95 < 1.5 s; bytes per page with/without halfvec: **p95 918 ms** on the final code while the file was read at 166 pages a minute (864 a minute with nobody asking), 14.3 answers a second, no errors; 7.01 KB a page with halfvec, 9.21 KB with full-precision vectors (E14). First run failed at p95 1,890 ms; the reader now steps back while visitors are being answered (DECISIONS → Storage)

**Checkpoint:** [x] `git tag tier-b2`

### Tier C
- [x] 1 Knowledge gaps: grouped unanswered, "Top gaps this week", one-click Write FAQ: ten tests (E17), among them "writes one FAQ for a whole group, marks every question in it handled, and undo reopens them" and the tenant-isolation one; live, the sample workspace has 6 gaps this week (E17); `demo-shots/app-unanswered-*.png`, and the week's top gap on the Overview (`app-*.png`)
- [x] 2 Optional AI plugin (server switch, OpenAI-compatible client, key pool + rotate-by dates, fallback, privacy warning): 14 tests against a local mock service (E17): off by default, keys rested on 401/403/429, rotate-by dates skipped with a warning naming the label only, fallback on time-out and on citations of passages not sent, no key for Ollama. Live with the switch off: `/api/ai-plugin` says off and answers have no summary (E17). The privacy warning is on Settings while it is on, and in README and DEPLOY.md
- [~] 3 Deployment kit (Dockerfile, docker-compose.prod.yml, nginx, nightly backups, DEPLOY.md): every file is written and checked without running it: the compose file is valid, `nginx -t` passes, shellcheck finds nothing in the six scripts and hadolint passes the Dockerfile (E18). The image itself was not built on this machine (8 GB of RAM, 12.7 GB of swap in use); backups and restore were tried in throwaway containers while the kit was written, not re-run for this report

### Final pass
- [x] Quality gates (table below), visual self-check of every screen (E19), self-review (section below, E20), README/DEMO/RUN-REPORT finished
- [x] One documented command from a fresh clone: `pnpm sutra up` ran in 4 min 34 s, 3 min of it installing packages. On that new stack, DEMO.md was walked step by step and the e2e tests passed (E21)

## Quality gates

| Gate | Target | Result | Evidence |
|---|---|---|---|
| Visual self-check | every screen, both widths, both themes | 72 screenshots of all 18 pages at 1440 and 390 px, dark and light, on the final build; no console errors except the not-found page's own 404 | E19 |
| Eval table | better at every stage than keyword-only | keyword 58.8% → merged 76.3% → re-ranked 87.5% → as shown 82.5%; cross-validated 51.2% → 73.8% | E3 |
| /v1/ask p95, 10 concurrent | < 1 s | **874 ms** (930 answers in 61 s, no errors, cache off) | E15 |
| Same during 500-page ingest | < 1.5 s | **918 ms** while reading 166 pages a minute (864 a minute with nobody asking) | E14 |
| Storage per page | measured, with/without halfvec | 7.01 KB with halfvec, 9.21 KB with full-precision vectors | E14 |
| Widget size gz | < 60 KB | 34.7 KB | E2 |
| Lighthouse landing | ≥ 90 perf + a11y | desktop 100 / a11y 100; phone median 98 of 4 runs (74 on the first load after the server started, then 100, 96, 100), a11y 100 in every run | E4 |
| axe widget + dashboard | 0 serious/critical | 0 in 44 scans (22 pages and widget states, dark and light) | E5 |
| Tenant isolation + storage tests | pass | 159 of 159 tests pass, among them 6 tenant-isolation and 9 storage tests | E1 |

## Eval results

80 questions over the built-in library (66 with an answer passage, 14 with none), `pnpm eval` at 15:40 on the final code (E3). "Correct" means the right passage is shown: the first card when sure, one of up to three when partly sure. Thresholds are fitted per stage on these questions; the cross-validated line fits them on one half and scores the other.

| Stage | Recall@5 | MRR@10 | Correct | Correctly not found | Wrong | Missed | Accuracy | Thresholds (sure / partial) |
|---|---|---|---|---|---|---|---|---|
| Keyword only (Postgres FTS) | 83.3% | 0.713 | 36 | 11 | 12 | 21 | 58.8% | 1.581 / 0.609 |
| Merged (keyword + vector, RRF k=60) | 83.3% | 0.747 | 49 | 12 | 6 | 13 | 76.3% | 0.033 / 0.032 |
| + Re-ranking sentence windows of the top 12 (cross-encoder) | 90.9% | 0.836 | 57 | 13 | 8 | 2 | 87.5% | 8.763 / -2.530 |
| + Pinpointing: judged on the shown excerpt (extractive QA) | 90.9% | 0.836 | 53 | 13 | 12 | 2 | 82.5% | 8.763 / -2.530 |

- Every stage beats keyword-only search: accuracy 58.8% → 76.3% (merged) → 87.5% (re-ranked windows) → 82.5% as shown to the visitor (the excerpt itself must contain the answer).
- Cross-validated: keyword only 51.2%, full pipeline 73.8%. With the thresholds the API uses (`eval/thresholds.json`): 80.0%. Single-question latency p50 98 ms, p95 135 ms.
- Half-precision vectors changed no verdict (E10). Busy mode (10 windows, no highlights; only when 4+ answers are already in flight): 76.3% with the stored thresholds (DECISIONS → Engine).
- The shared vector index needed iterative scans: with pgvector's defaults, other workspaces' passages left library questions 27 vector results instead of 50, and this table dropped to 61.3% at the merged stage before the fix (E16, DECISIONS → Engine).

## Self-review

A second reader went through the code for bugs, security holes and wasted storage, leaving out the known gaps listed under "What does not work yet". I checked each finding against the code and fixed every one that held. Where a test can catch the problem, I added one and ran it once without the fix to see it fail (E20).

| # | Found | Fixed (commit) | Proof |
|---|---|---|---|
| 1 | OCR: the idle stop could end Tesseract in the middle of a page. That page then waited for ever, because tesseract.js never settles a job whose worker stopped. The file stayed "processing" and kept a database connection | No idle stop while a page is being read; time limits on starting and on each page (2 min each); a stuck page is skipped and the worker replaced (`11cf8f3`) | `ocr.test.ts`, 4 tests (E1) |
| 2 | OCR: a failed first start (language data not downloaded) left every later scanned page waiting for ever | A failed or slow start is forgotten and tried again with the next page (`11cf8f3`) | same |
| 3 | A new version was compared with an old version that the purge had already deleted, 60–80 s after the upload. A slow read then embedded every passage again, and the card's changed/unchanged count was wrong | The purge keeps a replaced version until the new one has been read (`f500024`) | storage test "replacing a document while the old version is in the trash", which failed without the fix |
| 4 | nginx's default access log kept source links, whose tokens carry passage text; conversation links; and what visitors typed into suggestions | A log format with the path only, no query string, and source and conversation tokens replaced by `[token]` (`506c41a`) | `nginx -t` (E18) |
| 5 | A staged upload whose delete failed after finishing or cancelling stayed in storage for ever | Housekeeping also scans `uploads/` (`112a18c`) | storage test "housekeeping" (E1) |
| 6 | Housekeeping aborted multipart uploads that had started more than a day earlier, even while an open upload was still using them | It leaves those that an open upload owns (`112a18c`) | same |
| 7 | The answer cache key left out the earlier question's category, so a follow-up without its own category could get the answer remembered for another category | The key holds it (`4158895`) | API test: without the fix it got the other category's answer (E20) |
| 8 | Ten or more uploads finished at once could hold every API database connection and wait on each other for good, after which every route hung | Upload locks hold at most a third of the pool (`4d2e3ee`) | upload test with 10 finishes on an 8-connection pool: passes in 335 ms; without the fix the run hung, with no result after 90 s (E20) |
| 9 | Found by the fresh-start walk (E21): the type-ahead offered follow-ups ("and the sherwani?") as questions of their own | Follow-ups are stored with the question they follow and left out of the type-ahead (`aca122a`) | API test, which offered the follow-up without the fix |

The first reviewer could not confirm these five. I checked each:

- **MinIO health check (production):** it needs curl in the third-party MinIO image. curl is there, and the image's own health check uses it too (E20). No change.
- **MinIO image architecture:** the registry lists linux/amd64 and linux/arm64. `mc`, which the backup image copies, is in it (E20). No change.
- **Library seed exit:** `seed-library.ts`, which init runs at every production start, had no fallback exit. It ends by itself in 1–2 s (E20); the fallback was added anyway (`7c60bbd`).
- **Crash-looping file:** a file that crashes the reader was queued again for ever, with fresh tries at every restart. Confirmed by reading the code and fixed (`c17a4b6`). On the dev stack, a file left "processing" on its last try was marked failed at restart, its job failed, and no new job was queued (E20). The cost is in DECISIONS → Storage.
- **Collecting a file during a re-upload:** collecting a stored file could race with an upload of the same bytes, deleting the original while the new document kept the file row. The row now goes first (`561e58e`), and an object that a file row has taken again is kept (`19e48b9`, row 12). A window of milliseconds remains (What does not work yet).

A second review, of these fixes themselves, found three faults in them. One more item, which it could not check, turned out to be real. All four are fixed:

| # | Found | Fixed (commit) | Proof |
|---|---|---|---|
| 10 | OCR (fix 1): a page that ran out of time stopped whichever worker was current, not its own. With two files read at once, a page's time also counted its wait behind the other file's page, so one stuck page could empty pages of both files in turn | Pages are read one at a time; a page that runs out of time stops only its own worker (`a52af42`) | `ocr.test.ts` "reads two files at once", which failed before (E20); the real OCR check on the final code (E12) |
| 11 | OCR (fix 2): a start whose language data never loads leaves its thread running, and tesseract.js offers no way to stop it. A new start for every page piled such threads up until the memory limit | OCR turns off after two failed starts, until the reader restarts (`a52af42`) | `ocr.test.ts` "turns OCR off after two failed starts", which failed before (E20) |
| 12 | Collecting a file (the fix above): keys are content addresses, so the same bytes uploaded again after the row went are stored under the same key, and the late delete removed the new copy | An object that a file row has taken again is kept (`19e48b9`). A window of milliseconds remains (What does not work yet) | storage test "keeps an object that a file row has taken again", which failed before (E20) |
| 13 | Could not be checked by the reviewer, confirmed here: MinIO drops multipart uploads 24 h after they start, even while parts still arrive, so a big upload resumed the next day could not be finished | `MINIO_API_STALE_UPLOADS_EXPIRY=168h` in both compose files; Sutra's housekeeping removes uploads left idle for a day (`8a3b5cf`) | MinIO's own settings before and after (E20) |

**Fake data:** none is shown as real.
- The landing page states no figures, customers or testimonials.
- The sample workspace says on every dashboard page that "Costume Atelier is a made-up shop … its documents and FAQs are sample data". Its handbook says "Names, prices and policies in this handbook are invented".
- The seed writes no visitor questions, so the sample's numbers come from questions actually asked during the build.
- The chart specimens on `/design` are labelled as example data.

## What does not work yet

- **The production image has never been built.** The deployment kit was only checked statically (E18). Docker on this machine has 3 GB shared with another project's running containers, and an out-of-memory kill could have stopped them. The kit also assumes Linux (host networking), keeps sign-ups open until the nginx block is enabled, sends mail only through a local relay (no SMTP login) and leaves the sample workspace off (`SUTRA_SAMPLE=0`).
- **One in six eval questions is still answered wrongly or missed:** 14 of 80 at the final stage (E3, listed by id). On real traffic most answers come back "partly sure" (634 of 930 in the load test, against 27 "sure"). The thresholds are deliberately cautious, so visitors often see up to three passages instead of one.
- **Busy mode costs accuracy:** 76.3% instead of 80.0% with the stored thresholds, whenever 4 or more answers are already in flight. It is what keeps p95 under a second.
- **Reading slows to a fifth while visitors ask:** 166–191 pages a minute against 864 when nobody asks (E14). That is the price of answers staying under a second. The switch was measured on macOS only; on Linux the reader relies on nice 19 and `cpu_shares`, which was not measured.
- **The vector index is shared by every workspace.** Iterative scans make the top 50 exact today (E16). They stop after 20,000 index rows (`hnsw.max_scan_tuples`), so at around a million passages a small workspace could again get fewer vector results.
- **Server speech (Whisper) costs about 0.9 GB once used.** On this 8 GB machine the API ran with `SUTRA_STT=0` for most of the build. Browsers with speech recognition do not need it.
- **The first phone Lighthouse run after a server start scored 74** (TBT 1.38 s, machine load average about 5). The runs after it scored 96–100 (E4).
- **The AI plugin was tested only against a local mock service.** The Playground's "Why this answer?" does not show its summary.
- **OCR reads English only** (tesseract `eng`).
- **A re-upload at the exact moment its file is collected can still lose its copy.** Keys are content addresses. If the same bytes are stored again but their row is not yet saved in the milliseconds between collection's check and its delete, the new copy goes, and the document fails to read. Closing it needs a lock on the content hash, shared by uploads and collection.
- **OCR stays off after two failed starts until the reader restarts.** Scanned pages are then skipped, with an error in the reader's log. Its language data (5 MB) downloads on first use, and init does not fetch it in advance.
- **A new workspace's type-ahead is nearly empty.** It offers FAQs and questions already answered well, so a fresh sample shop suggests two FAQs for "rent" and nothing for "velv" until visitors have asked (E21). Turning document headings into questions, as the suggestions under an answer already do, would fill it.

## What to build next

1. A CI job that builds the image, starts `docker-compose.prod.yml` on Linux, waits for `/readyz` and asks one question, then the same with a restore from last night's backup.
2. Thresholds per workspace, learned from 👍/👎 and from the passages owners pick when they teach; today one set fitted on the library serves everyone.
3. An eval made of shop documents (price lists, policies, care cards) and Hinglish questions, next to the library one.
4. Vector partitions per workspace once the index passes a few hundred thousand rows, with `src/cli/vector-recall.ts` in CI so recall cannot quietly fall again.
5. A Linux version of the reader's step-back (a cgroup weight changed while answering), measured like E14.
6. OCR in Hindi (Devanagari) and for images inside Word files; SMTP login; invite-only sign-up from the dashboard; the AI summary in the Playground trace.

## Added after the build: website theme matching

The widget can now take on the look of the shop's own website.
- **Match my website** (Appearance) reads the brand colour, font and logo from the shop's address and builds a palette whose text colours all pass contrast checks.
- **Follow the page** (`data-theme="follow"`, or the owner's switch) wears the colours of the page the widget sits on as it opens; `demo-site/green.html` shows it.
- **Three new fabric presets:** Mehendi, Peacock and Rani Pink (seven in all).
- **Style touches:** round, pill or logo chat button; greeting bubble; soft, round or square corners; woven, bandhani, block-print, ikat or plain background; a colour band across the header.

**Checks.** `pnpm typecheck` clean; no explicit `any` in 158 files; `pnpm test` 19 files, 256 tests passed; widget 40.6 KB gzipped (budget 60 KB).

**Review.** A security, accessibility and correctness review found 18 problems. 17 are fixed, each security fix with a test that fails without it:
- a JPEG that could hide its size;
- CSS that could cost seconds of CPU;
- a scan deadline missed between redirect hops;
- the chat and send icons in the wrong colour;
- follow mode on Sutra's own pages.

The 18th, the pill button's accessible name, differs from the spec on purpose (DECISIONS, Theme matching).

**Still open.**
- The widget's button reset still beats some one-class button styles: quick links and "Open source" draw in the text colour at 400 weight, while the dashboard preview shows them in the accent at their own weight. Fixing it restyles many buttons and needs a visual and axe pass of its own.
- The scan's DNS lookup has no deadline of its own. The deadline is checked before and after it.
- The widget has no test harness at App level, so the greeting bubble with storage blocked is tested only through its helpers.

## Added after the build: plans and billing

Plans and billing, switched by one setting on the API (`BILLING_MODE`: off, manual or razorpay). With it off, which is the default, nothing changes.
- **Plans:** Starter, Growth, Pro and Business, sized by file storage, billed monthly, quarterly or annually, with a 14-day free trial, answer packs and storage packs. The numbers live in `packages/shared/src/plans.ts`.
- **Counting:** each sourced answer counts once, from the period's start in India time. Unused answers carry over for one month. After the paid answers come free grace answers, then lead-capture: the assistant answers only exact FAQ questions and visitors leave their question for the Inbox. Visitors never see an error.
- **Limits:** text pages, file storage (original files only), OCR pages (slowed, never refused), assistants and the largest file, checked on the API.
- **Payments:** manual mode takes requests by email and the admin applies them with `billing` CLI commands. Razorpay mode uses Checkout, subscriptions and verified webhooks. Plans that debit more than ₹15,000 at a time are paid by request in both modes.
- **Emails** from the worker's 15-minute tick: the trial ending, 80% and 100% of answers, renewals, past due and paused.
- **Web:** a public `/pricing` page and a Pricing link on the landing page, both shown only while billing is on. The dashboard gets "Plan and billing" (plan, this month's usage, choosing a plan, packs, cancelling), a banner for the most important alert, the plan's numbers next to storage, "Export your data" in Settings and "Download original" on each document.
- **Widget:** a paused or limited state with "Leave your question" (filed as an unanswered question too), the microphone hidden while not answering, and the owner's new "Keep voice on this server" switch. With that switch on, the widget never uses the browser's speech service and reads answers aloud only with voices on the visitor's device.

**Checks.** `pnpm typecheck` clean; no explicit `any` in 219 files; `pnpm test` 36 files, 400 tests passed; widget 41.6 KB gzipped (budget 60 KB).

**Review.** The design was reviewed before the build: 30 findings, each checked against the code and applied in whole or in part. Three problems were found and fixed while building and checking the web and widget changes:
- With "Keep voice on this server" on, read-aloud fell back to the browser's default voice when no voice on the device matched the language. That voice can be an online one. It now takes another voice on the device, or reads nothing (`pickVoiceFrom`, tested).
- The "Leave your question" form's question was marked required, but the form skips the browser's checks, so it could be sent empty. It is now checked like the other fields.
- A visitor who had already talked to the team was sent back to that conversation instead of the form, so a question asked while the assistant was not answering never reached Unanswered. The question form now always opens.

The browser never changes a plan: Checkout's success only starts polling `/api/billing`, and the plan changes when the API has verified Razorpay's webhook. Razorpay's script loads only on Plan and billing, and only in razorpay mode.

**Still open.**
- The DEMO.md walk-through (section 4), the axe run on `/pricing` and `/app/billing`, and the two screenshots have not been done yet. `scripts/axe.mjs` now also scans the billing states on a throwaway account it removes afterwards (the sample workspace is exempt, so the demo session shows none of them): `/app/billing` in the trial with every section, the banner while taking messages and while paused, the paused widget on the share page, and the Cancel dialog on a paid plan. It needs billing on in the API and has not been run yet. The stack running on this machine predates the billing code: its API answers 404 to `/v1/billing/public` and its web app is a production build. `/pricing` and the landing page were checked on a separate development server, with the API's public billing route stood in by a stub answering `manual`: both returned 200, with the plans, the two public lines, the questions and the Pricing link, and the period switch's CSS was generated.
- The product questions in the spec stay open for the owner: proration on upgrades, paying the plans over ₹15,000 online, UPI AutoPay pricing, invoices, "not searchable yet" at the page limit, the server API during trials, analytics history, deletion reminders, the trial emails, the admin address, downgrade details, the export format, bot traffic, GST after registration, a signed preview token and email verification.

## Evidence

Command output, pasted as printed.

**E1. Unit and API tests (17:03)**

```
$ npx vitest run --reporter=verbose
✓ apps/api/test/ocr.test.ts > OCR time limits > does not stop the worker while a page is being read, however long since the last one 517ms
✓ apps/api/test/ocr.test.ts > OCR time limits > gives up on a start that never finishes, and the next page starts a new worker 105ms
✓ apps/api/test/ocr.test.ts > OCR time limits > skips a page that never finishes and replaces the worker 117ms
✓ apps/api/test/ocr.test.ts > OCR time limits > reads two files at once: a stuck page costs the other file nothing and stops only its own worker 106ms
✓ apps/api/test/ocr.test.ts > OCR time limits > turns OCR off after two failed starts instead of starting a worker for every page 103ms
✓ apps/api/test/ocr.test.ts > OCR time limits > closes promptly even while a start is stuck 152ms
✓ apps/api/test/storage.test.ts > content-addressed storage > stores the same bytes once per workspace, however many bots and documents use them 130ms
✓ apps/api/test/storage.test.ts > content-addressed storage > keeps workspaces apart: the same bytes in another workspace get their own file 30ms
✓ apps/api/test/storage.test.ts > deleting documents > keeps the stored file while any document uses it, and removes it with its thumbnail and passages after the last purge 403ms
✓ apps/api/test/storage.test.ts > deleting documents > does not purge a document deleted moments ago (the undo window) 13ms
✓ apps/api/test/storage.test.ts > resumable reading > continues an interrupted read from its checkpoint: no duplicate passages, same result as an uninterrupted read 328ms
✓ apps/api/test/storage.test.ts > replacing a document > re-embeds only the passages that changed 112ms
✓ apps/api/test/storage.test.ts > replacing a document while the old version is in the trash > keeps the old version until the new one has been read, even past the undo window 108ms
✓ apps/api/test/storage.test.ts > collecting a stored file > keeps an object that a file row has taken again by the time the old row is collected 19ms
✓ apps/api/test/storage.test.ts > housekeeping > removes stored files nothing uses, uploads left unfinished for a day, and questions past the retention period 265ms
✓ apps/api/test/uploads.test.ts > resumable uploads > sends a large file straight to storage in parts, resumes from the parts already there, and finishes it into a queued document 903ms
✓ apps/api/test/uploads.test.ts > resumable uploads > gzips text sent in parts, like any text upload 168ms
✓ apps/api/test/uploads.test.ts > resumable uploads > checks size and type when an upload starts, and the real type by its first bytes when it finishes 194ms
✓ apps/api/test/uploads.test.ts > resumable uploads > cancels an upload and forgets its parts 126ms
✓ apps/api/test/uploads.test.ts > resumable uploads > finishes more uploads at once than the database pool has connections 390ms
✓ apps/api/test/uploads.test.ts > resumable uploads > sends a new version of a document in parts: it keeps the title and category, the old version goes to the trash, and reading knows what it replaces 1022ms
✓ apps/api/test/uploads.test.ts > resumable uploads > keeps an upload private to its workspace: another workspace cannot list, sign, finish or cancel it 451ms
✓ apps/api/test/uploads.test.ts > save space > shows what it frees, deletes the original, keeps the text, and the source viewer shows the text 2178ms
✓ apps/api/test/uploads.test.ts > save space > frees a file shared by two documents once, makes both text only, and refuses library books 207ms
✓ apps/api/test/api.test.ts > accounts and sessions > signs up, reads the session, signs out, and signs in again 76ms
✓ apps/api/test/api.test.ts > accounts and sessions > refuses a second account with the same email, a bad email and a short password 15ms
✓ apps/api/test/api.test.ts > accounts and sessions > asks signed-out requests to sign in 1ms
✓ apps/api/test/api.test.ts > CSRF protection > requires the custom header on sign-up, sign-in and every dashboard write 24ms
✓ apps/api/test/api.test.ts > bots and settings > creates, lists, reads and renames a bot, keeping only valid allowed websites 18ms
✓ apps/api/test/api.test.ts > bots and settings > validates settings: keeps valid values and ignores or cleans the rest 18ms
✓ apps/api/test/api.test.ts > documents > uploads a file, reads it, lists it with its thumbnail, and refuses unreadable files 117ms
✓ apps/api/test/api.test.ts > documents > renames, deletes with undo, and restores a document 91ms
✓ apps/api/test/api.test.ts > FAQs > creates, edits, deletes and restores (undo) an FAQ, and answers with it 76ms
✓ apps/api/test/api.test.ts > secret keys and the REST API > shows a secret key once, stores only its hash, and stops accepting it once revoked 30ms
✓ apps/api/test/api.test.ts > secret keys and the REST API > uploads, reads, lists, answers from and deletes documents with a secret key 89ms
✓ apps/api/test/api.test.ts > public answers with a publishable key > answers from an allowed website and refuses other websites, missing keys and unknown keys 25ms
✓ apps/api/test/api.test.ts > public answers with a publishable key > answers a follow-up from the earlier question's category, not from a remembered answer for another category 35ms
✓ apps/api/test/api.test.ts > public answers with a publishable key > suggests FAQs and questions answered well while typing, but not follow-ups, which make no sense on their own 27ms
✓ apps/api/test/api.test.ts > public answers with a publishable key > stops accepting a publishable key as soon as it is rotated 29ms
✓ apps/api/test/api.test.ts > public answers with a publishable key > limits how fast one visitor address can ask 46ms
✓ apps/api/test/api.test.ts > when the models are unavailable > answers an FAQ on keywords alone 21ms
✓ apps/api/test/api.test.ts > when the models are unavailable > still answers from documents on keywords alone 59ms
✓ apps/api/test/api.test.ts > when the models are unavailable > matches an FAQ saved while the model was down, once the model is back 19ms
✓ apps/api/test/api.test.ts > tenant isolation > does not let A read B's bot, documents, categories, FAQs, questions, leads or thumbnails 95ms
✓ apps/api/test/api.test.ts > tenant isolation > does not let A change or delete anything of B's 34ms
✓ apps/api/test/api.test.ts > tenant isolation > does not let A's secret key reach B's bot, documents, categories or FAQs 12ms
✓ apps/api/test/api.test.ts > tenant isolation > never shows B's FAQ or document content in A's answers 53ms
✓ apps/api/test/api.test.ts > tenant isolation > does not let A file an FAQ under B's category 2ms
✓ apps/api/test/ai-plugin.test.ts > switched off > never calls the service 1ms
✓ apps/api/test/ai-plugin.test.ts > switched off > the answer path stays unchanged when the server switch is off (the default) 2ms
✓ apps/api/test/ai-plugin.test.ts > switched off > stays off when switched on without an address or a model 0ms
✓ apps/api/test/ai-plugin.test.ts > switched on > rewrites the passages into a short answer that cites them 14ms
✓ apps/api/test/ai-plugin.test.ts > switched on > sends no key to a service that needs none (Ollama) 2ms
✓ apps/api/test/ai-plugin.test.ts > switched on > falls back when the service is slower than the time limit 307ms
✓ apps/api/test/ai-plugin.test.ts > switched on > on 429 rests that key and uses the next one, now and on later questions 12ms
✓ apps/api/test/ai-plugin.test.ts > switched on > when every key is refused or rate-limited, falls back without further calls 4ms
✓ apps/api/test/ai-plugin.test.ts > switched on > skips keys past their rotate-by date and warns by label only 4ms
✓ apps/api/test/ai-plugin.test.ts > switched on > with only expired keys, never calls the service 0ms
✓ apps/api/test/ai-plugin.test.ts > switched on > falls back on citations of passages that were not sent, and on other unusable replies 6ms
✓ apps/api/test/ai-plugin.test.ts > switched on > pauses for a minute after three server errors in a row, so answers stay quick 3ms
✓ apps/api/test/ai-plugin.test.ts > reply checks and key pool > keeps plain text and normalises citations 1ms
✓ apps/api/test/ai-plugin.test.ts > reply checks and key pool > reads the key pool without ever echoing a key 0ms
✓ apps/api/test/gaps.test.ts > grouping > compares wordings without greetings, "please" or text-speak 1ms
✓ apps/api/test/gaps.test.ts > grouping > joins a group only when close to every member, so neighbours do not chain 0ms
✓ apps/api/test/gaps.test.ts > grouping > offers close wordings from outside a group, closest first 0ms
✓ apps/api/test/gaps.test.ts > knowledge gaps > groups similar wordings by meaning and keeps different ones apart 6ms
✓ apps/api/test/gaps.test.ts > knowledge gaps > groups by wording alone while the model is not ready 17ms
✓ apps/api/test/gaps.test.ts > knowledge gaps > leaves out the owner's playground questions, answered ones, handled ones and older ones 30ms
✓ apps/api/test/gaps.test.ts > knowledge gaps > writes one FAQ for a whole group, marks every question in it handled, and undo reopens them 22ms
✓ apps/api/test/gaps.test.ts > knowledge gaps > marks only the wordings the owner kept 6ms
✓ apps/api/test/gaps.test.ts > knowledge gaps > checks what it is given 5ms
✓ apps/api/test/gaps.test.ts > tenant isolation > never shows or changes another workspace's gaps 55ms
✓ packages/engine/test/chunker.test.ts > Chunker > keeps every chunk between the minimum and maximum word counts on ordinary prose (except the last) 23ms
✓ packages/engine/test/chunker.test.ts > Chunker > never loses or duplicates text: the chunks joined give back every word in order 25ms
✓ packages/engine/test/chunker.test.ts > Chunker > tiles the document text: offsets point at each chunk inside the joined text 4ms
✓ packages/engine/test/chunker.test.ts > Chunker > cuts very long sentences on word boundaries without recursion errors and without losing words 4ms
✓ packages/engine/test/chunker.test.ts > Chunker > tracks the heading path and title-cases ALL-CAPS headings 1ms
✓ packages/engine/test/chunker.test.ts > Chunker > records the pages a chunk spans and where each following page starts inside its text 0ms
✓ packages/engine/test/chunker.test.ts > Chunker > gives every spreadsheet row its own chunk 0ms
✓ packages/engine/test/chunker.test.ts > Chunker > resumes from a saved state exactly as if it had never stopped (the basis of resumable ingest) 10ms
✓ packages/engine/test/chunker.test.ts > Chunker > stays under the maximum when a short buffer is followed by one very long sentence 0ms
✓ packages/engine/test/chunker.test.ts > splitBySentences > groups sentences into pieces of about the target size and never drops words 0ms
✓ packages/engine/test/chunker.test.ts > displayHeading > title-cases ALL CAPS and leaves mixed case alone 0ms
✓ packages/engine/test/chunker.test.ts > displayHeading > keeps Roman numerals upper-case when punctuation follows them 0ms
✓ packages/engine/test/extract.test.ts > detectKind > reads the type from the first bytes, not from the extension 2ms
✓ packages/engine/test/extract.test.ts > detectKind > tells Word from Excel inside the zip container 2ms
✓ packages/engine/test/extract.test.ts > detectKind > refuses other zip archives with a friendly message 1ms
✓ packages/engine/test/extract.test.ts > detectKind > recognises CSV, Markdown, HTML and plain text 1ms
✓ packages/engine/test/extract.test.ts > detectKind > rejects images, legacy Office files and executables even when named like documents 1ms
✓ packages/engine/test/extract.test.ts > detectKind > rejects other binary data and empty files 0ms
✓ packages/engine/test/extract.test.ts > isPrivateAddress > blocks loopback, private, link-local, CGNAT, multicast and reserved IPv4 0ms
✓ packages/engine/test/extract.test.ts > isPrivateAddress > allows public IPv4 0ms
✓ packages/engine/test/extract.test.ts > isPrivateAddress > blocks loopback, link-local, unique-local, multicast and mapped private IPv6 3ms
✓ packages/engine/test/extract.test.ts > isPrivateAddress > allows public IPv6 0ms
✓ packages/engine/test/extract.test.ts > isPrivateAddress > blocks IPv4-mapped IPv6 in the hex form the URL parser produces 0ms
✓ packages/engine/test/text.test.ts > normalizeQuestion > lower-cases, unifies quotes and dashes, and drops punctuation 1ms
✓ packages/engine/test/text.test.ts > normalizeQuestion > treats the same question typed differently as one question 0ms
✓ packages/engine/test/text.test.ts > rephrase > rewords "get X out of Y" so the search reads it as removal 0ms
✓ packages/engine/test/text.test.ts > rephrase > leaves other questions alone 0ms
✓ packages/engine/test/text.test.ts > words and contentWords > drops stop words but keeps the words that carry meaning 1ms
✓ packages/engine/test/text.test.ts > sentenceSpans > splits sentences but not abbreviations or initials 0ms
✓ packages/engine/test/text.test.ts > sentenceSpans > treats a blank line as a boundary and returns offsets into the original text 0ms
✓ packages/engine/test/text.test.ts > cleanDisplay > removes Gutenberg emphasis marks and illustration notes, and tidies spaces 0ms
✓ packages/engine/test/text.test.ts > hashing and helpers > hashes text the same way regardless of whitespace 0ms
✓ packages/engine/test/text.test.ts > hashing and helpers > counts vocabulary terms for spelling correction 0ms
✓ packages/engine/test/text.test.ts > hashing and helpers > clips at a word boundary with an ellipsis 0ms
✓ packages/engine/test/text.test.ts > synonyms > parses the owner’s groups from lines with ~ , or = 1ms
✓ packages/engine/test/text.test.ts > synonyms > expands query words with their equivalents, built-in and owner-defined 0ms
✓ packages/engine/test/text.test.ts > synonyms > does not add a word that is already in the query 0ms
✓ packages/engine/test/text.test.ts > resolveFollowUp > "What about silk?" borrows the previous question’s terms and category 1ms
✓ packages/engine/test/text.test.ts > resolveFollowUp > leaves a full new question alone 0ms
✓ packages/engine/test/text.test.ts > resolveFollowUp > does nothing without a previous question 0ms
✓ packages/engine/test/text.test.ts > resolveFollowUp > treats a short complete question as a new question, and a fragment or pronoun as a follow-up 1ms
✓ packages/engine/test/text.test.ts > resolveFollowUp > swaps a new subject into the earlier question, a new fabric for the fabric only, and keeps the subject for a new aspect 1ms
✓ packages/engine/test/answer-helpers.test.ts > sentenceWindows > groups whole sentences into windows of about 45-90 words 1ms
✓ packages/engine/test/answer-helpers.test.ts > sentenceWindows > covers every sentence, starts and ends on sentence boundaries, and overlaps windows of three or more sentences 1ms
✓ packages/engine/test/answer-helpers.test.ts > sentenceWindows > never runs a window across a section heading, and leaves the heading line out 0ms
✓ packages/engine/test/answer-helpers.test.ts > sentenceWindows > keeps a single sentence longer than the maximum as one window, and handles empty text 0ms
✓ packages/engine/test/answer-helpers.test.ts > excerptFromWindow > drops the heading line (the card shows it separately), cleans emphasis and highlights the pinpointed words 0ms
✓ packages/engine/test/answer-helpers.test.ts > excerptFromWindow > gives no highlight when there is no span or it lies outside the window 0ms
✓ packages/engine/test/answer-helpers.test.ts > headingAt > finds the short section heading in force at an offset inside the chunk 0ms
✓ packages/engine/test/answer-helpers.test.ts > headingAt > falls back to the chunk heading before the first inner heading, and does not repeat a heading 0ms
✓ packages/engine/test/answer-helpers.test.ts > headingAt > does not take sentences, numbered lines or long lines for headings 0ms
✓ packages/engine/test/answer-helpers.test.ts > questionIntent > reads contact and price questions 0ms
✓ packages/engine/test/answer-helpers.test.ts > questionIntent > returns null for other questions 0ms
✓ packages/engine/test/answer-helpers.test.ts > contactBlock > returns the run of lines with phone, email and address 1ms
✓ packages/engine/test/answer-helpers.test.ts > contactBlock > returns null when there are no contact details 0ms
✓ packages/engine/test/answer-helpers.test.ts > buildTsQuery > ORs the words, grouping each word with its synonyms 0ms
✓ packages/engine/test/answer-helpers.test.ts > buildTsQuery > strips characters that would break a tsquery and drops one-letter words 0ms
✓ packages/engine/test/answer-helpers.test.ts > levenshtein > counts edits, with a swap of neighbouring letters as one edit 0ms
✓ packages/engine/test/answer-helpers.test.ts > levenshtein > never under-counts: "aba" and "bab" are two edits apart 0ms
✓ packages/engine/test/answer-helpers.test.ts > stemWord > brings plural and verb forms together 0ms
✓ packages/engine/test/answer-helpers.test.ts > preselectWindows > keeps every window when they fit the budget 0ms
✓ packages/engine/test/answer-helpers.test.ts > preselectWindows > gives each leading passage its best window, then fills up with the best matches 1ms
✓ packages/engine/test/answer-helpers.test.ts > looksLikeIndex > spots a book index but not prose, a price list or measurements 0ms
✓ packages/engine/test/cards.test.ts > detectTable > turns "Key: value" lines (a spreadsheet row) into a one-row table 1ms
✓ packages/engine/test/cards.test.ts > detectTable > refuses prose and single lines 0ms
✓ packages/engine/test/cards.test.ts > detectSteps > reads numbered lines 0ms
✓ packages/engine/test/cards.test.ts > detectSteps > reads bulleted lines 0ms
✓ packages/engine/test/cards.test.ts > detectSteps > reads "first … then … finally" prose 0ms
✓ packages/engine/test/cards.test.ts > detectSteps > reads inline numbering after an introduction 0ms
✓ packages/engine/test/cards.test.ts > detectSteps > keeps the first step when the text starts with "(1)" 0ms
✓ packages/engine/test/cards.test.ts > detectSteps > returns null for ordinary prose 0ms
✓ packages/engine/test/cards.test.ts > listAround > returns the whole list when the excerpt sits inside it 0ms
✓ packages/engine/test/cards.test.ts > listAround > returns null when the excerpt is outside any list 0ms
✓ packages/engine/test/cards.test.ts > detectDefinition > finds "X means …" and "X is …" 1ms
✓ packages/engine/test/cards.test.ts > detectDefinition > ignores pronoun subjects 0ms
✓ packages/engine/test/cards.test.ts > detectContact > finds phones, emails and street addresses 0ms
✓ packages/engine/test/cards.test.ts > detectContact > does not mistake years and prices for phone numbers 0ms
✓ packages/engine/test/cards.test.ts > detectCard > shows a spreadsheet row as a table card 0ms
✓ packages/engine/test/cards.test.ts > detectCard > shows contact details as a contact card 0ms
✓ packages/engine/test/cards.test.ts > detectCard > shows the full list as a steps card even when the excerpt shows only part of it 0ms
✓ packages/engine/test/cards.test.ts > detectCard > prefers the definition of a word from the question 0ms
✓ packages/engine/test/cards.test.ts > detectCard > falls back to a plain answer card 0ms
✓ packages/engine/test/suggest.test.ts > headingQuestion > turns a topic heading into a question, in sentence case where the passage writes the words in lower case 2ms
✓ packages/engine/test/suggest.test.ts > headingQuestion > asks "How do I" for a how-to heading 1ms
✓ packages/engine/test/suggest.test.ts > headingQuestion > joins a heading that continues its parent 0ms
✓ packages/engine/test/suggest.test.ts > headingQuestion > skips headings that name a part of a book, citations and captions 0ms
✓ packages/engine/test/suggest.test.ts > headingQuestion > lower-cases everything but acronyms without a passage 0ms
Test Files  12 passed (12)
Tests  159 passed (159)
Start at  17:03:56
Duration  17.04s (transform 365ms, setup 0ms, collect 4.21s, tests 11.30s, environment 1ms, prepare 389ms)
```

**E2. Widget size (15:37)**

```
$ pnpm build:widget
widget.js: 103.1 KB minified, 34.7 KB gzipped (budget 60.0 KB)
```

**E3. Eval (15:40)**

```
$ pnpm eval --json eval/results/run-final.json
Eval: 80 questions (66 answerable, 14 with no answer in the library), vectors=halfvec, rerankTop=0, focusTop=12, focusWindows=20

| Stage | Recall@5 | MRR@10 | Correct | Correctly not found | Wrong | Missed | Accuracy | Thresholds (sure / partial) |
|---|---|---|---|---|---|---|---|---|
| Keyword only (Postgres FTS) | 83.3% | 0.713 | 36 | 11 | 12 | 21 | 58.8% | 1.581 / 0.609 |
| Merged (keyword + vector, RRF k=60) | 83.3% | 0.747 | 49 | 12 | 6 | 13 | 76.3% | 0.033 / 0.032 |
| + Re-ranking sentence windows of the top 12 (cross-encoder) | 90.9% | 0.836 | 57 | 13 | 8 | 2 | 87.5% | 8.763 / -2.530 |
| + Pinpointing: judged on the shown excerpt (extractive QA) | 90.9% | 0.836 | 53 | 13 | 12 | 2 | 82.5% | 8.763 / -2.530 |

Single-question latency (sequential, full pipeline): p50 98 ms, p95 135 ms
Calibrated final-stage thresholds: rerankSure=8.763 rerankPartial=-2.530 spanMin=0

2-fold cross-validated (thresholds picked on one half, scored on the other):
  Keyword only: correct 29, correctly not found 12, wrong 10, missed 29, accuracy 51.2%
  Full pipeline: correct 46, correctly not found 13, wrong 13, missed 8, accuracy 73.8%

With the stored thresholds (eval/thresholds.json, as the API answers):
  Full pipeline: correct 51, correctly not found 13, wrong 11, missed 5, accuracy 80.0%

Not correct at the final stage (14): q02, q10, q14, q20, q30, q32, q35, q39, q41, q44, q45, q46, q51, n13
```

**E4. Lighthouse 13.7.0 on the production build at http://localhost:4800/ (15:46–15:47; load average about 5 from other apps)**

```
$ npx lighthouse@13.7.0 http://localhost:4800/ --preset=desktop --output=json; summary of .tmp/lh-desktop.json
desktop  lighthouse 13.7.0 http://localhost:4800/ at 2026-12-04T10:16:41.347Z: performance 100, accessibility 100, best-practices 100, seo 100; FCP 0.3 s, LCP 0.3 s, TBT 0 ms, CLS 0

$ npx lighthouse@13.7.0 http://localhost:4800/ --output=json   (four times; the first right after `next start`)
mobile run 1 at 2026-12-04T10:16:28.613Z: performance 74, accessibility 100, best-practices 100, seo 100; FCP 0.8 s, LCP 0.8 s, TBT 1,380 ms, CLS 0
mobile run 2 at 2026-12-04T10:17:06.234Z: performance 100, accessibility 100, best-practices 100, seo 100; FCP 0.8 s, LCP 0.8 s, TBT 80 ms, CLS 0
mobile run 3 at 2026-12-04T10:17:17.744Z: performance 96, accessibility 100, best-practices 100, seo 100; FCP 0.8 s, LCP 2.8 s, TBT 10 ms, CLS 0
mobile run 4 at 2026-12-04T10:17:29.104Z: performance 100, accessibility 100, best-practices 100, seo 100; FCP 0.8 s, LCP 0.8 s, TBT 20 ms, CLS 0
median performance of 4 mobile runs: 98
```

**E5. axe-core on every public and dashboard page and the widget, dark then light (15:47)**

```
$ node scripts/axe.mjs

== dark
✓ /: 0 serious/critical, 0 moderate/minor, 44 rules passed
✓ /login: 0 serious/critical, 2 moderate/minor, 31 rules passed
✓ /signup: 0 serious/critical, 2 moderate/minor, 32 rules passed
✓ /design: 0 serious/critical, 1 moderate/minor, 46 rules passed
✓ /b/costume-atelier: 0 serious/critical, 1 moderate/minor, 37 rules passed
✓ /no-such-page: 0 serious/critical, 2 moderate/minor, 24 rules passed
✓ /source/<token>: 0 serious/critical, 2 moderate/minor, 31 rules passed
✓ /app: 0 serious/critical, 3 moderate/minor, 41 rules passed
✓ /app/documents: 0 serious/critical, 1 moderate/minor, 43 rules passed
✓ /app/categories: 0 serious/critical, 2 moderate/minor, 39 rules passed
✓ /app/faqs: 0 serious/critical, 2 moderate/minor, 39 rules passed
✓ /app/unanswered: 0 serious/critical, 1 moderate/minor, 43 rules passed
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

== light
✓ /: 0 serious/critical, 0 moderate/minor, 44 rules passed
✓ /login: 0 serious/critical, 2 moderate/minor, 31 rules passed
✓ /signup: 0 serious/critical, 2 moderate/minor, 32 rules passed
✓ /design: 0 serious/critical, 1 moderate/minor, 46 rules passed
✓ /b/costume-atelier: 0 serious/critical, 1 moderate/minor, 37 rules passed
✓ /no-such-page: 0 serious/critical, 2 moderate/minor, 24 rules passed
✓ /source/<token>: 0 serious/critical, 2 moderate/minor, 31 rules passed
✓ /app: 0 serious/critical, 3 moderate/minor, 41 rules passed
✓ /app/documents: 0 serious/critical, 1 moderate/minor, 43 rules passed
✓ /app/categories: 0 serious/critical, 2 moderate/minor, 39 rules passed
✓ /app/faqs: 0 serious/critical, 2 moderate/minor, 39 rules passed
✓ /app/unanswered: 0 serious/critical, 1 moderate/minor, 43 rules passed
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

**E6. End-to-end tests (17:05, API and reader just restarted on the final code)**

```
$ pnpm e2e
Running 4 tests using 1 worker
  ✓  1 [chromium] › e2e/demo-site.spec.ts:5:1 › demo shop: open the widget, ask, get an answer card that names its source (2.9s)
  ✓  2 [chromium] › e2e/demo-site.spec.ts:19:1 › demo shop: a price question answers from the price list as a table (1.5s)
  ✓  3 [chromium] › e2e/onboarding.spec.ts:4:1 › onboarding: sign up, name the assistant, add a document, watch it read, ask in the live preview, copy the snippet (7.4s)
  ✓  4 [chromium] › e2e/voice.spec.ts:40:1 › voice: speak a question (mocked SpeechRecognition), see live captions, get the answer (4.7s)
  4 passed (19.6s)
```

**E7. Services, first commit, API docs page, no explicit any, type check (16:37)**

```
$ docker ps; git log --reverse | head -1; curl http://localhost:4801/docs/; pnpm check:any
sutra-postgres-1  pgvector/pgvector:pg16  Up 3 minutes (healthy)  127.0.0.1:4810->5432/tcp
sutra-minio-1  ghcr.io/intikhab49/minio-from-source:RELEASE.2025-10-15T17-29-55Z  Up 3 minutes (healthy)  127.0.0.1:4811->9000/tcp, 127.0.0.1:4812->9001/tcp
sutra-mailpit-1  axllent/mailpit:v1.31.2  Up 3 minutes (healthy)  127.0.0.1:4813->1025/tcp, 127.0.0.1:4814->8025/tcp
7a84377 2026-12-04 09:47 Scaffold pnpm workspace, Docker services, library books, decisions and checklist
GET http://localhost:4801/docs/ -> HTTP 200
No explicit `any` in 143 TypeScript files.
$ pnpm typecheck; echo "exit $?"
exit 0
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

**E12. Scanned PDF read by OCR (17:00, on the final OCR code)**

```
$ node scripts/ocr-check.mjs
Scanned PDF: 2 pages, 119 KB, page images only (no text layer)
    0.7 s  status processing, stage reading
    1.1 s  status processing, stage ocr
    2.8 s  status ready
Live progress on the document card: "Opening the file…" → "Reading scanned page 1 of 2" → "Reading page 1 of 2" → "Reading scanned page 2 of 2" → "Ready: 1 passage"
Status ready; pages read by OCR: 2; passages: 1
Words recognised: 77 of 77 printed words (100.0%)
Ask "How long does a zardozi repair take?": partial; first card from the scanned PDF, page 1
Dashboard card: "2 pages read by OCR" (demo-shots/app-documents-ocr-card.png)
Deleted the test document: HTTP 200
```

**E13. Health, readiness and logs (16:38)**

```
$ curl http://localhost:4801/healthz; curl http://localhost:4801/readyz | cut -c1-400
{"ok":true,"uptimeSeconds":305}  (HTTP 200)
{"ok":true,"degraded":[],"checks":{"database":{"ok":true,"ms":5},"storage":{"ok":true,"ms":9}},"models":[{"job":"embed","state":"ready","loadMs":90},{"job":"rerank","state":"ready","loadMs":70},{"job":"qa","state":"ready","loadMs":108},{"job":"stt","state":"off","loadMs":null}],"jobs":{"queued":0,"active":0,"failed":1},"answerCacheEntries":3,"memoryMb":49,"uptimeSeconds":305}
$ tail .tmp/api.log   (request lines)
{"level":30,"time":1796382516951,"pid":84473,"hostname":"…","name":"sutra-api","reqId":"1TlcVrYW5Whv","method":"DELETE","route":"/api/documents/:id","status":200,"ms":10,"msg":"request"}
{"level":30,"time":1796382534097,"pid":84473,"hostname":"…","name":"sutra-api","reqId":"dV2FIk4rQrP7","method":"GET","route":"/readyz","status":200,"ms":16,"msg":"request"}
$ wc -l .tmp/api.log; grep -ci "zardozi\|sherwani\|cricket\|jewelery" .tmp/api.log .tmp/worker.log; grep -cF "<load-test password>" .tmp/api.log
23231
.tmp/worker.log:0
.tmp/api.log:0
0
```

**E14. Heavy-load test: a 500-page PDF read while 10 visitors ask back to back (15:09–15:45; API with cache and rate limits off)**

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

$ node scripts/heavy-load.mjs        (15:42, final code: also with the vector-search settings of E16)
Heavy-load test: a 500-page PDF (0.7 MB) read while 10 visitors asked back to back, via http://localhost:4801
  status ready; uploaded in 0.1 s; ready after 193 s; pages read per minute: 166 (from the first page read: 181 s)
  answers while reading: 2760 (14.31/s), errors {}
  latency  p50 691 ms · p90 846 ms · p95 918 ms · p99 1098 ms · max 1360 ms
  reader memory (footprint, sampled every 5 s): start 481 MB, peak 934 MB, end 794 MB
  passages 631 (1.26 a page); per page: original 1.43 KB, text 0.95 KB, keyword index 2.16 KB, vectors 2.43 KB as halfvec (4.63 KB at full precision), thumbnail 0.03 KB
  storage per page: 7.01 KB with halfvec, 9.21 KB with full-precision vectors
```

**E15. `/v1/ask` with 10 visitors asking back to back and no file being read (15:41, final code; cache and rate limits off, busy mode on)**

```
$ node scripts/load.mjs --base http://localhost:4801 --concurrency 10
15:41:16
Load test (gate: 10 visitors, cache off, busy mode on): 10 visitors asking back to back for 61 s via http://localhost:4801
  answers 930 (15.33/s), errors {}, from cache 0
  confidence {"partial":634,"none":269,"sure":27}
  latency  p50 638 ms · p90 775 ms · p95 874 ms · p99 999 ms · max 1134 ms
  engine time reported by the API: p50 595 ms · p95 765 ms
  api footprint: 839 MB
```

**E16. Vector search against an exact scan (15:40)**

```
$ cd apps/api && node ../../node_modules/tsx/dist/cli.mjs src/cli/vector-recall.ts
80 questions; 1209 library passages among 4398 vectors in the index
exact scan: median 1.1 ms, p95 3.3 ms
pgvector defaults (no iterative scan, ef_search 40): 54.2% of the exact top 50 (27.1 rows a question), median 0.5 ms, p95 0.9 ms
iterative strict_order, ef_search 100: 85.1% of the exact top 50 (50.0 rows a question), median 0.8 ms, p95 7.6 ms
iterative strict_order, ef_search 200: 100.0% of the exact top 50 (50.0 rows a question), median 1.1 ms, p95 2.7 ms
as the app connects (packages/db): 100.0% of the exact top 50 (50.0 rows a question), median 1.0 ms, p95 1.7 ms
```

**E17. Knowledge gaps and the AI plugin (15:35)**

```
$ npx vitest run apps/api/test/gaps.test.ts apps/api/test/ai-plugin.test.ts --reporter=verbose
 ✓ apps/api/test/ai-plugin.test.ts > switched off > never calls the service
 ✓ apps/api/test/ai-plugin.test.ts > switched off > the answer path stays unchanged when the server switch is off (the default)
 ✓ apps/api/test/ai-plugin.test.ts > switched off > stays off when switched on without an address or a model
 ✓ apps/api/test/ai-plugin.test.ts > switched on > rewrites the passages into a short answer that cites them
 ✓ apps/api/test/ai-plugin.test.ts > switched on > sends no key to a service that needs none (Ollama)
 ✓ apps/api/test/ai-plugin.test.ts > switched on > falls back when the service is slower than the time limit
 ✓ apps/api/test/ai-plugin.test.ts > switched on > on 429 rests that key and uses the next one, now and on later questions
 ✓ apps/api/test/ai-plugin.test.ts > switched on > when every key is refused or rate-limited, falls back without further calls
 ✓ apps/api/test/ai-plugin.test.ts > switched on > skips keys past their rotate-by date and warns by label only
 ✓ apps/api/test/ai-plugin.test.ts > switched on > with only expired keys, never calls the service
 ✓ apps/api/test/ai-plugin.test.ts > switched on > falls back on citations of passages that were not sent, and on other unusable replies
 ✓ apps/api/test/ai-plugin.test.ts > switched on > pauses for a minute after three server errors in a row, so answers stay quick
 ✓ apps/api/test/ai-plugin.test.ts > reply checks and key pool > keeps plain text and normalises citations
 ✓ apps/api/test/ai-plugin.test.ts > reply checks and key pool > reads the key pool without ever echoing a key
 ✓ apps/api/test/gaps.test.ts > grouping > compares wordings without greetings, "please" or text-speak
 ✓ apps/api/test/gaps.test.ts > grouping > joins a group only when close to every member, so neighbours do not chain
 ✓ apps/api/test/gaps.test.ts > grouping > offers close wordings from outside a group, closest first
 ✓ apps/api/test/gaps.test.ts > knowledge gaps > groups similar wordings by meaning and keeps different ones apart
 ✓ apps/api/test/gaps.test.ts > knowledge gaps > groups by wording alone while the model is not ready
 ✓ apps/api/test/gaps.test.ts > knowledge gaps > leaves out the owner's playground questions, answered ones, handled ones and older ones
 ✓ apps/api/test/gaps.test.ts > knowledge gaps > writes one FAQ for a whole group, marks every question in it handled, and undo reopens them
 ✓ apps/api/test/gaps.test.ts > knowledge gaps > marks only the wordings the owner kept
 ✓ apps/api/test/gaps.test.ts > knowledge gaps > checks what it is given
 ✓ apps/api/test/gaps.test.ts > tenant isolation > never shows or changes another workspace's gaps
 Test Files  2 passed (2)
      Tests  24 passed (24)

$ python3 (demo sign-in, then the endpoints below)
GET /api/ai-plugin without a session -> 401
GET /api/ai-plugin, demo owner -> 200 {"enabled": false, "provider": null, "model": null}
GET /api/bots/:id/gaps?days=7 -> 200: 6 groups
  4 asks, 1 wordings: "How do I get candle wax out of a costume?"
  3 asks, 1 wordings: "Who won the cricket world cup in 2011?"
  2 asks, 1 wordings: "Do you sell motorcycle helmets?"
POST /v1/ask (plugin off) -> 200: confidence partial, 3 cards, summary field present: False
$ grep -c "AI plugin is on" .tmp/api.log
0
```

**E18. Deployment kit, checked without running it (15:53)**

```
15:53:53
$ docker compose -f docker-compose.prod.yml config -q && echo valid
valid
$ docker run --rm -v ./deploy/nginx.conf:/etc/nginx/conf.d/default.conf:ro nginx:1.28-alpine nginx -t
nginx: the configuration file /etc/nginx/nginx.conf syntax is ok
nginx: configuration file /etc/nginx/nginx.conf test is successful
$ docker run --rm -v .:/mnt -w /mnt koalaman/shellcheck:stable deploy/*.sh && echo clean
clean
$ docker run --rm -i hadolint/hadolint < Dockerfile && echo clean
clean
```

**E19. Visual self-check on the final build (15:51–15:52)**

```
$ node scripts/shots.mjs --full / /login /signup /design /b/costume-atelier /no-such-page
$ node scripts/shots.mjs --demo --full /app /app/documents /app/categories /app/faqs /app/unanswered /app/inbox /app/playground /app/appearance /app/install /app/keys /app/settings /app/welcome?new=1
$ find demo-shots -name '*.png' -newermt '2026-12-04 15:50:55' | wc -l
      72
$ grep -B1 -A2 '^!' (the only pages with problems reported)
! no-such-page-1440-dark.png
    HTTP 404 /no-such-page
    console: Failed to load resource: the server responded with a status of 404 (Not Found)
! no-such-page-390-dark.png
    HTTP 404 /no-such-page
    console: Failed to load resource: the server responded with a status of 404 (Not Found)
! no-such-page-1440-light.png
    HTTP 404 /no-such-page
    console: Failed to load resource: the server responded with a status of 404 (Not Found)
! no-such-page-390-light.png
    HTTP 404 /no-such-page
    console: Failed to load resource: the server responded with a status of 404 (Not Found)
```

**E20. Self-review checks (16:09–17:03)**

Each new test was run with and without its fix (`git stash`), in the order shown. Local paths and the host name are cut to `…`.

```
# Finding 7, answer cache key: without the fix
$ npx vitest run apps/api/test/api.test.ts -t "follow-up from the earlier"
   × public answers with a publishable key > answers a follow-up from the earlier question's category, not from a remembered answer for another category 101ms
Expected: "Theatre sherwanis take a deposit of 500 rupees."
Received: "Bridal sherwanis take a deposit of 2,000 rupees."
      Tests  1 failed | 22 skipped (23)
# with the fix
$ npx vitest run apps/api/test/api.test.ts
 Test Files  1 passed (1)
      Tests  23 passed (23)

# Finding 8, upload locks and the database pool: with the fix
$ npx vitest run apps/api/test/uploads.test.ts -t "more uploads at once"
   ✓ resumable uploads > finishes more uploads at once than the database pool has connections  335ms
      Tests  1 passed | 8 skipped (9)
# without the fix, stopped by an alarm after 90 s
$ perl -e 'alarm 90; exec @ARGV' npx vitest run apps/api/test/uploads.test.ts -t "more uploads at once"; echo "exit $?"
exit 142
$ tail -c 1500 nofix.log
 RUN  v3.2.7 …/Sutra-Chatbot-Brief

# MinIO image: health check, curl, architecture, mc
$ docker inspect sutra-minio-1 --format '{{json .Config.Healthcheck}} {{.Platform}} {{.Config.User}}'
{"Test":["CMD-SHELL","curl -fsS http://localhost:9000/minio/health/live || exit 1"],"Interval":10000000000,"Timeout":5000000000,"StartPeriod":10000000000,"Retries":5} linux minio
$ docker exec sutra-minio-1 sh -c 'command -v curl; command -v wget; uname -m'
/usr/bin/curl
/usr/bin/wget
aarch64
$ docker manifest inspect ghcr.io/intikhab49/minio-from-source:RELEASE.2025-10-15T17-29-55Z | grep -E '"architecture"|"os"|mediaType' | head -8
   "mediaType": "application/vnd.oci.image.index.v1+json",
         "mediaType": "application/vnd.oci.image.manifest.v1+json",
            "architecture": "amd64",
            "os": "linux"
         "mediaType": "application/vnd.oci.image.manifest.v1+json",
            "architecture": "arm64",
            "os": "linux"
         "mediaType": "application/vnd.oci.image.manifest.v1+json",
$ docker exec sutra-minio-1 sh -c 'ls -la /usr/bin/mc && /usr/bin/mc --version | head -1'
-rwxr-xr-x    1 root     root      28836000 Oct  1 16:22 /usr/bin/mc
mc version RELEASE.2025-08-13T08-35-41Z (commit-id=7394ce0dd2a80935aded936b09fa12cbb3cb8096)

# Library seed, before the fallback exit was added
$ node ../../node_modules/tsx/dist/cli.mjs src/cli/seed-library.ts
library files: 6, queued for reading: 0
exit 0 after 2 s

# Crash-looping file: with the reader stopped, a small upload is made to look interrupted on its last try
$ psql: UPDATE pgboss.job SET state = 'active', retry_count = retry_limit, started_on = now() WHERE name = 'ingest' AND data->>'fileId' = '<file>'; UPDATE files SET status = 'processing' WHERE id = '<file>'
UPDATE 1
UPDATE 1
# the reader starts with the fix
$ tail .tmp/worker.log
{"level":40,…,"name":"sutra-worker","fileId":"aa0202fd-3f48-4db9-802b-b6ce7a9966ff","msg":"stopped retrying a file that was being read whenever the reader stopped"}
{"level":30,…,"name":"sutra-worker","jobs":1,"msg":"returned interrupted ingest jobs to the queue"}
{"level":30,…,"name":"sutra-worker","concurrency":2,"threads":2,"msg":"worker ready"}
$ psql: SELECT status, error FROM files WHERE id = '<file>'; SELECT state, retry_count FROM pgboss.job WHERE name = 'ingest' AND data->>'fileId' = '<file>' ORDER BY created_on
failed|Reading this file was cut short several times. It may be damaged or too large to read: try a smaller copy.
failed|5
$ (the test document deleted)
deleted: HTTP 200
```

The second review's fixes, checked the same way (16:55–17:03):

```
# OCR, with the previous ocr.ts and the new tests
$ npx vitest run apps/api/test/ocr.test.ts
   ✓ OCR time limits > does not stop the worker while a page is being read, however long since the last one  519ms
   ✓ OCR time limits > gives up on a start that never finishes, and the next page starts a new worker 107ms
   ✓ OCR time limits > skips a page that never finishes and replaces the worker 115ms
   × OCR time limits > reads two files at once: a stuck page costs the other file nothing and stops only its own worker 109ms
   × OCR time limits > turns OCR off after two failed starts instead of starting a worker for every page 104ms
   × OCR time limits > closes promptly even while a start is stuck 155ms
⎯⎯⎯⎯⎯⎯⎯ Failed Tests 3 ⎯⎯⎯⎯⎯⎯⎯
      Tests  3 failed | 3 passed (6)
# with the fix
$ npx vitest run apps/api/test/ocr.test.ts
 ✓ apps/api/test/ocr.test.ts (6 tests) 1096ms
      Tests  6 passed (6)

# Collecting a file whose key a file row has taken again: with the fix, then without it
$ npx vitest run apps/api/test/storage.test.ts -t "taken again"
 ✓ apps/api/test/storage.test.ts (9 tests | 8 skipped) 292ms
      Tests  1 passed | 8 skipped (9)
$ npx vitest run apps/api/test/storage.test.ts -t "taken again"
   × collecting a stored file > keeps an object that a file row has taken again by the time the old row is collected 57ms
AssertionError: expected false to be true // Object.is equality
      Tests  1 failed | 8 skipped (9)

# MinIO's stale multipart uploads, before and after the compose change (credentials stay inside the container)
$ docker exec sutra-minio-1 sh -c 'mc alias set local … && mc admin config get local api' | tr ' ' '\n' | grep -i "stale\|^api$"
api
stale_uploads_cleanup_interval=6h
stale_uploads_expiry=24h
$ docker compose up -d --wait minio; docker exec sutra-minio-1 sh -c '… mc admin config get local api' | grep -n -i "stale\|^#"
1:# MINIO_API_STALE_UPLOADS_EXPIRY=168h
```

MinIO lists a value set in its environment on a `#` line and uses it in place of the stored one.

**E21. One command from a fresh clone, then DEMO.md step by step (16:25–16:34)**

A new clone has no `.env`, no `node_modules` and no models. The original stack was stopped first, because both use ports 4800–4814. The only change to the documented command is a Docker project name of its own, so that the clone gets new containers and empty volumes instead of the original ones (`docker-compose.yml` names the project `sutra`). Afterwards the fresh stack was removed (`pnpm sutra down`, then `docker compose -p sutrafresh down -v`), and the original one restarted.

```
$ git clone <this repository> .tmp/fresh && cd .tmp/fresh
$ date; COMPOSE_PROJECT_NAME=sutrafresh pnpm sutra up; date
16:25:07
› Created .env with fresh random secrets (values are never printed).
› Starting Postgres, MinIO and Mailpit (Docker)…
 Volume sutrafresh_miniodata Created
 Volume sutrafresh_pgdata Created
 Container sutrafresh-mailpit-1 Healthy
 Container sutrafresh-postgres-1 Healthy
 Container sutrafresh-minio-1 Healthy
› Installing packages (first run)…
Done in 2m 59.5s using pnpm v9.15.9
› Building the widget…
widget.js: 103.1 KB minified, 34.7 KB gzipped (budget 60.0 KB)
› Preparing the database, the built-in library and the sample workspace…
  migration applied: 001_init.sql
  migration applied: 002_resumable_uploads.sql
  migration applied: 003_halfvec.sql
Seeded. Sample workspace: "Costume Atelier (sample)", sign in as demo@sutra.local / atelier-demo or use "Try the demo". Files queued for reading: 9.
› Starting Sutra…
  started worker (log .tmp/logs/worker.log)
  started api (log .tmp/logs/api.log)
  started demo-site (log .tmp/logs/demo-site.log)
› Building the web app (about a minute)…
✓ Compiled successfully in 3.2s
✓ Generating static pages using 7 workers (18/18) in 553ms
  started web (log .tmp/logs/web.log)
Sutra is running.
exit 0
16:29:41
$ pnpm sutra status          # 16:30:55: models downloaded, the 9 sample and library files read
● API 200 models: embed ready, rerank ready, qa ready, stt loading; queue: 0 waiting, 0 reading
● Web 200
● Demo site 200
$ node scripts/demo-check.mjs           # DEMO.md: the addresses, section 1 (visitor) and section 2 (owner), through the API
# Pages
200  http://localhost:4802/
200  http://localhost:4800/
200  http://localhost:4800/login?demo=1
200  http://localhost:4800/signup
200  http://localhost:4800/b/costume-atelier
308  http://localhost:4800/docs/
200  http://localhost:4801/widget.js
200  http://localhost:4814/

# 1. Ask as a visitor
200  "How do I book a fitting?" -> partial, first card: steps, source: Shop Guide
200  "Price of a silk dupatta" -> sure, first card: table, source: Price List
200  "What is zari?" -> partial, first card: definition, source: Shop Guide
200  "What is your phone number?" -> partial, first card: contact, source: Shop Guide
200  "How much is the bridal lehenga rent?" -> sure, first card: table, source: Price List
200  "and the sherwani?" -> sure, first card: table, source: Price List, following up on "How much is the bridal lehenga rent?"
200  "Who won the cricket world cup in 2011?" -> none, first card: -, offers a person
200  type-ahead "velv" -> {"items":[],"didYouMean":"velvet"} suggestions

# 2. The owner (one-click demo sign-in)
200  demo sign-in
assistant: Costume Atelier
200  documents: 9
  documents ready: 9 of 9
200  categories: 4
200  FAQs: 6
200  overview
  overview keys: days, series, totals, top, documents, leads, storage
200  top gaps
200  "Why this answer?" trace steps: cache, faq, keyword, vector, fusion, focus, pinpoint
$ node scripts/demo-check-handoff.mjs   # open a source; talk to a person; the owner's reply in the visitor's chat
200  source viewer: "Shop Guide"
200  source page /source/<token>
200  talk to a person: leadId, token
inbox: the request is there
200  owner replies
200  the visitor's chat shows: visitor: "Do you hire costumes for a school play?" | owner: "Yes, from age six up. Come in any day."
$ pnpm e2e                   # 16:32: widget on the demo shop, price table, sign-up wizard (DEMO section 3), voice
Running 4 tests using 1 worker
  ✓  1 [chromium] › e2e/demo-site.spec.ts:5:1 › demo shop: open the widget, ask, get an answer card that names its source (1.7s)
  ✓  2 [chromium] › e2e/demo-site.spec.ts:19:1 › demo shop: a price question answers from the price list as a table (273ms)
  ✓  3 [chromium] › e2e/onboarding.spec.ts:4:1 › onboarding: sign up, name the assistant, add a document, watch it read, ask in the live preview, copy the snippet (3.3s)
  ✓  4 [chromium] › e2e/voice.spec.ts:40:1 › voice: speak a question (mocked SpeechRecognition), see live captions, get the answer (4.4s)
  4 passed (11.6s)
```

The walk found two problems:
- The type-ahead offered a follow-up ("and the sherwani?", asked a step earlier) as a question of its own. It now leaves follow-ups out (`aca122a`, with a test that failed without the fix).
- DEMO.md's type-ahead step described typing "velv", which on a fresh start offers only "Did you mean velvet?". The step now describes what its screenshot shows, which a fresh start gives too (`2deaec0`).

`/docs/` answers 308: it redirects to `/docs`, which returns 200.

```
# The type-ahead test with its fix, then without it (git stash)
$ npx vitest run apps/api/test/api.test.ts -t "not follow-ups"
 ✓ apps/api/test/api.test.ts (24 tests | 23 skipped) 366ms
      Tests  1 passed | 23 skipped (24)
$ npx vitest run apps/api/test/api.test.ts -t "not follow-ups"
   × public answers with a publishable key > suggests FAQs and questions answered well while typing, but not follow-ups, which make no sense on their own 81ms
- Expected
+ Received
    "What is the deposit for a sherwani?",
+   "And the sherwani?",
      Tests  1 failed | 23 skipped (24)
```
