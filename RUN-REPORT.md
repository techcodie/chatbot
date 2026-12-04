# Run report

- **Start:** Fri Dec 4 09:26:41 IST 2026 (`date` output)
- **End:** _not yet_

## Checklist

Legend: `[x]` done and verified, `[~]` partly done (see notes), `[ ]` not started.

### Tier A
**Setup**
- [x] Read brief, record start time
- [ ] DECISIONS.md, git init, Docker services up, this checklist

**5.1 Storage**
- [ ] Originals in object storage (MinIO) behind one small storage interface
- [ ] Content addressing by SHA-256, stored once per workspace, delete only when unreferenced; library stored once
- [ ] Gzip TXT/MD/HTML/CSV originals; PDF/DOCX as-is
- [ ] Postgres text with lz4; generated tsvector; heading path, page, char offsets; 150–350-word chunks
- [ ] Embedding reuse by chunk-text hash
- [ ] First-page WebP thumbnails, made once
- [ ] Storage meter per workspace (files / text / search data), quota, friendly "full" message

**5.2 Large documents**
- [ ] Stream page by page; embed in batches of ~32; batch writes; checkpoint after each batch; resume after crash
- [ ] Live progress over SSE ("Reading page 212 of 640")
- [ ] 1–2 reading jobs at a time, lower priority than answers
- [ ] Limits: 200 MB, 2,000 pages, magic-byte type check, DOCX decompressed cap, job time limit
- [ ] Formats: PDF, DOCX, TXT, Markdown, URL crawl (same domain, page limit), CSV/XLSX rows; two-column Q/A sheet → FAQs
- [ ] Delete removes chunks, vectors, thumbnail, stored file when unreferenced

**4. Engine**
- [ ] Clean-up: normalise, synonyms (owner + built-in), spelling against bot vocabulary
- [ ] FAQs and pinned answers first (embedding + fuzzy), high threshold
- [ ] Keyword top 50 (FTS + pg_trgm typos) + vector top 50 (pgvector HNSW) + RRF k=60
- [ ] Cross-encoder re-rank top ~30 → best 5
- [ ] Extractive QA span, highlight, 1–3 surrounding sentences
- [ ] Sure / partly sure / not sure with calibrated thresholds; log unanswered
- [ ] 3 follow-up suggestions from FAQ titles and headings
- [ ] Models load at start and are reused; keyword-only fallback if models fail (recorded)
- [ ] eval/: ≥60 questions with answer passages, ≥10 with no answer; table per stage in this report

**5.3 Accounts, keys, API**
- [ ] Built-in library: 4–8 public-domain books, ≥3 categories, library/SOURCES.md
- [ ] Email + password (argon2), httpOnly session cookies; workspace → bots → categories → documents → chunks
- [ ] pk_ per bot: allowed domains (Origin), rate-limited, rotatable
- [ ] sk_ per workspace: shown once, stored hashed
- [ ] POST /v1/ask; CRUD documents, categories, FAQs; OpenAPI docs page
- [ ] Every query scoped to one bot + test that bot A never sees bot B
- [ ] Rate limits per key and per IP; answers rendered as text / sanitised subset
- [ ] Stack: strict TS, pnpm workspace, Fastify, Next.js, packages engine/widget/db/storage, Postgres16+pgvector, MinIO, Mailpit, pg-boss, ports 4800–4899

**6. Front end**
- [ ] Design system tokens + components (button, input, card, swatch chip, tabs, modal, toast, tooltip, skeleton, empty state), 8-pt grid, type scale, one icon set, dark + light, `/design` page
- [ ] Atelier look: aubergine/ink base, brass accent, ivory text, Fraunces + Manrope, thread lines, stitched borders, fabric swatches, inline-SVG empty states
- [ ] Motion: spring launcher, needle-and-thread stitch loader, unfolding cards, marker sweep, silk shimmer skeletons, transform/opacity only, reduced-motion off
- [ ] Widget: Shadow DOM, one JS file < 60 KB gz, phone sheet / 380×600 panel, keyboard + screen reader + Esc
- [ ] Widget welcome: greeting, swatch-board categories, 4 suggested chips, recent questions (device)
- [ ] Voice input: mic, live captions, thread waveform, auto-send after ~1.2 s silence with ring, tap to stop, en-IN default (owner: en-US/en-GB), pre-permission explainer, denied help, tooltip about browser speech service
- [ ] Read aloud with word highlighting; hands-free auto read when spoken (owner can turn off)
- [ ] Answer actions: copy, read aloud, 👍/👎, Open source; branding (name, logo, accent, welcome, position)
- [ ] demo-site/index.html with the 3-line snippet
- [ ] Dashboard onboarding wizard (< 3 min): name → drop doc → weaving progress → ask (voice too) in live preview → copy snippet
- [ ] Dashboard pages: Overview, Documents, Categories, FAQs, Unanswered, Appearance, Install, API keys, Settings
- [ ] Overview: answer-rate ring, questions over time, top questions, storage meter (real data, friendly empty states)
- [ ] Header search across documents, FAQs, past questions
- [ ] Undo on every delete, optimistic updates, toasts, works on a phone
- [ ] Landing page: real widget hero, snippet, "How it works" in 3 steps, Lighthouse ≥ 90
- [ ] Visual self-check (1440 + 390, dark + light) for every screen, shots in demo-shots/

**Checkpoint:** [ ] tests green, commit, `git tag tier-a`

### Tier B1
- [ ] 1 Voice everywhere (MediaRecorder + server Whisper fallback)
- [ ] 2 Live widget designer with mock site, phone/desktop, presets (Atelier Noir, Ivory Silk, Marigold, Indigo Block-print)
- [ ] 3 "Why this answer?" in playground (steps, passages with score bars, span)
- [ ] 4 Source viewer (pdf.js page + highlight; other docs at section)
- [ ] 5 Smart answer cards (steps, table, definition, contact; spreadsheet row price answer)
- [ ] 6 Type-ahead (5 matches, typo-tolerant, "Did you mean …?")
- [ ] 7 Relevant suggestions first (host page title/headings)
- [ ] 8 Follow-up questions with clearable "Following up on" chip
- [ ] 9 Talk to a person: form + consent, dashboard Inbox, live owner reply over SSE
- [ ] 10 👍/👎 that teaches (pick passage or write answer once, reused)
- [ ] 11 Quick buttons (answer, link, handoff)
- [ ] 12 Visual document library (thumb cards, drag onto category swatch)
- [ ] 13 Install wizard (HTML, WordPress, Shopify, Wix, React) + "Send to my developer"
- [ ] 14 Save answers, A−/A+, conversation PDF download
- [ ] 15 Share page `/b/<slug>` + QR (PNG, SVG)
- [ ] 16 Demo workspace (sample data, library, fictional FAQ, price-list CSV, demo login) + DEMO.md with screenshots

**Checkpoint:** [ ] `git tag tier-b1`

### Tier B2
- [ ] 1 Resumable multipart uploads (presigned parts, progress, resume)
- [ ] 2 Only re-process changed chunks ("12 sections changed, 230 unchanged")
- [ ] 3 "Save space": keep text only, show bytes freed first
- [ ] 4 halfvec measured; kept only if eval shows no meaningful loss (both numbers recorded)
- [ ] 5 Answer cache, cleared on document change, shown in "Why this answer?"
- [ ] 6 Scanned PDFs via tesseract.js in background with visible state
- [ ] 7 Housekeeping: orphan files, failed uploads > 24 h, questions > 90 days (configurable)
- [ ] 8 /healthz, /readyz, structured logs with request ids, no secrets or document text in logs
- [ ] 9 Heavy-load test: 500-page PDF + 10 concurrent visitors; pages/min, p95 < 1.5 s; bytes per page with/without halfvec

**Checkpoint:** [ ] `git tag tier-b2`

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

_pending_

## What does not work yet

_pending_

## What to build next

_pending_
