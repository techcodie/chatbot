# Sutra

Sutra is a chat assistant for a website that answers only from the owner's own documents and shows the page each answer came from. Visitors can type or speak their questions. Everything runs on your own machine with free models. No AI key is needed, for you or for your customers.

It was built for costume houses, tailors and wardrobe teams. A built-in library of six public-domain books on costume and fabric gives every new assistant something to answer from on day one.

New to Sutra? [SETUP.md](SETUP.md) takes you step by step from a fresh computer to the chat on a live website, with no need to read the code.

## Run it

You need Docker Desktop, Node 22 and pnpm 9.

```bash
pnpm sutra up        # production build; `pnpm sutra dev` for hot reload
```

The first run does the following (4.5 minutes from a fresh clone on this Mac, 3 of them installing packages; RUN-REPORT E21):

- writes a `.env` with fresh random secrets
- starts Postgres, MinIO and Mailpit in Docker
- installs the packages, then builds the widget and the web app
- downloads the models (about 200 MB, once; `du -sh .models` gives 201 MB with Whisper and the OCR language data)
- reads the library and the sample shop's documents
- prints these addresses:

| What | Where |
|---|---|
| Landing page, dashboard | http://localhost:4800 |
| Sample dashboard (no sign-up) | http://localhost:4800/login?demo=1 |
| Demo shop with the widget | http://localhost:4802 |
| API reference (OpenAPI) | http://localhost:4800/docs |
| Emails sent by the app (Mailpit) | http://localhost:4814 |

`pnpm sutra status` shows what is running, `pnpm sutra logs` shows the logs and `pnpm sutra down` stops everything. The ports are 4800 to 4814, all on 127.0.0.1.

## Put it on a website

```html
<!-- Sutra chatbot -->
<script src="https://your-sutra-host/widget.js"
        data-bot="pk_live_…" defer></script>
```

The `pk_live_` key is a publishable key: it is safe to show in page source and only works on the websites you allow under **Install**. The dashboard has step-by-step instructions for HTML, WordPress, Shopify, Wix and React, a QR code, and a hosted chat page at `/b/<name>` for shops without a website.

## How an answer is made

No generative AI is involved. Every answer is a passage from the owner's documents. The steps are:

1. **Clean-up.** The question is normalised, spelling is corrected against the words that really occur in this bot's documents, and synonyms are added (built-in ones like *lehenga / ghagra*, plus the owner's own).
2. **FAQs first.** FAQs are matched by meaning (embeddings) and by wording (trigrams).
3. **Search.** Keyword search (Postgres full text) and meaning search (pgvector HNSW over half-precision bge-small embeddings) each return 50 passages. They are merged with reciprocal rank fusion. Keyword hits that contain more of the question's distinct words rank first. The vector index is shared by all workspaces, so it is read iteratively until 50 of this assistant's passages are found; the top 50 matches an exact scan (`src/cli/vector-recall.ts`).
4. **Focus.** A cross-encoder (ms-marco MiniLM) re-reads the best 12 passages a few sentences at a time (windows stop at section headings). The best window re-orders the passages and becomes the excerpt that is shown. Spreadsheet rows are read whole. Simple rules prefer contact lines for contact questions and prices for price questions.
5. **Confidence.** The assistant says *sure*, *partly sure* or *not found* using thresholds calibrated on the eval set (`eval/thresholds.json`). Questions it cannot answer are logged for the owner to teach.
6. **Pinpoint.** Extractive QA (distilbert SQuAD) highlights the exact words inside the excerpt.

At a busy moment (four or more answers already being worked out) an answer reads 10 windows instead of 20 and skips the highlights, so it does not queue behind the others. While visitors are being answered, the document reader steps back (on macOS it moves to the efficiency cores; in Docker it has a quarter of the API's CPU weight). With 10 visitors asking back to back, p95 was 874 ms, and 918 ms while a 500-page PDF was being read (RUN-REPORT, quality gates).
7. **Cards.** The answer is shown as a steps, table, definition or contact card when the passage has that shape.

`pnpm eval` prints the accuracy of each stage; the latest numbers are in RUN-REPORT.md. `pnpm --filter @sutra/api why "question"` explains one answer in the terminal, and **Why this answer?** in the dashboard shows the same trace.

## What is where

```
apps/api          Fastify API, ingest worker, plans and billing, CLI tools (seed, eval, why, billing)
apps/web          Next.js: landing page, dashboard, source viewer, share page, /design
packages/engine   readers (PDF, DOCX, XLSX, CSV, HTML, Markdown, crawl), chunker, models, search and answers
packages/widget   the embeddable widget (Preact in a Shadow DOM, one file)
packages/db       schema and migrations (Postgres 16 + pgvector)
packages/storage  content-addressed object storage (MinIO / S3)
packages/shared   types, themes, swatches shared by everything
demo-site         a sample shop page that embeds the widget
eval              questions with known answer passages, and calibrated thresholds
library           the built-in public-domain books and their sources
```

Originals are stored once per workspace, addressed by their SHA-256. Text is kept compressed in Postgres. Embeddings are reused for passages whose text has not changed. Large files are read page by page in the background: each batch is checkpointed, and an interrupted read resumes where it stopped.

## Tests

```bash
pnpm test        # unit, storage and API tests, including tenant isolation (vitest)
pnpm e2e         # Playwright, against a running `pnpm sutra up`
pnpm typecheck
pnpm check:any   # no explicit `any` anywhere
pnpm eval        # accuracy of each answer stage on 80 questions over the library
```

Measurements, all against a running stack (outputs pasted in RUN-REPORT.md):

```bash
node scripts/load.mjs --concurrency 10          # /v1/ask latency with 10 visitors (start the API with SUTRA_ANSWER_CACHE=off SUTRA_RATE_LIMITS=off)
node scripts/heavy-load.mjs                     # the same while a 500-page PDF is read; pages a minute, storage per page
node scripts/ocr-check.mjs                      # a scanned PDF read by OCR, with its live progress
node scripts/demo-check.mjs                     # DEMO.md through the API: the pages, the visitor's questions, the owner's views
node scripts/demo-check-handoff.mjs             # open a source, talk to a person, the owner's reply (leaves one request in the sample Inbox)
node scripts/axe.mjs                            # accessibility of every page and the widget, dark and light
cd apps/api && node ../../node_modules/tsx/dist/cli.mjs src/cli/vector-recall.ts   # vector search against an exact scan
```

## Documents in this repository

- `DECISIONS.md`: every choice made during the build, one line each, with the measurements behind them
- `RUN-REPORT.md`: the checklist, quality gates and measured results
- `DEMO.md`: a guided tour with screenshots
- `DEPLOY.md`: putting Sutra on a Linux server

## Put it on a server

`DEPLOY.md` takes a new Linux server to Sutra on its own domain, step by step. It uses one Docker image for the API, the document reader and the web app, plus `docker-compose.prod.yml` and nginx with Let's Encrypt. It also covers nightly backups of the database and the stored files, and how to restore them.

## Optional AI plugin

Off by default: Sutra needs no AI service, and nothing is sent anywhere while the plugin is off. Only whoever runs the server can switch it on, in `.env`. Workspace owners cannot.

When it is on, a language model from any OpenAI-compatible service (Ollama, Groq, OpenRouter, Gemini) rewrites the passages Sutra found into a short answer that cites them. The widget shows it above the passages, labelled "Summary written by AI from the sources below". On any failure, visitors get the normal answer.

The keys take turns from a pool with "rotate by" dates. The settings are `AI_PLUGIN_ENABLED`, `AI_PLUGIN_BASE_URL`, `AI_PLUGIN_MODEL`, `AI_PLUGIN_KEYS` and `AI_PLUGIN_TIMEOUT_MS`. `DEPLOY.md` section 12 has the details.

> **Privacy warning.** Visitor questions and the matching passages from your documents are sent to the provider's host. Free hosted tiers may keep or train on what they receive. While the plugin is on, every owner's Settings page shows this warning with the host's name.

## Plans and billing

Off by default (`BILLING_MODE=off`): nothing is counted or limited, and there is no pricing page. Only whoever runs the server can switch it on, in `.env`.

- **Manual mode** (`BILLING_MODE=manual`): owners pick a plan in the dashboard's Plan and billing page and send a request. You email them how to pay by bank transfer or UPI, and apply the plan with the admin CLI (`pnpm --filter @sutra/api billing …`).
- **Razorpay mode** (`BILLING_MODE=razorpay`): owners pay online with Razorpay Checkout, plans renew by subscription, and verified webhooks change the plan. Plans that debit more than ₹15,000 at a time are still paid by request.
- **Visitors never see an error at a limit.** When a workspace's answers are used up, its assistant takes messages: it still answers exact FAQ questions, and visitors can leave their question for the Inbox. A paused workspace's assistant only takes messages.
- In both modes, `/pricing` shows the plans and new workspaces start a 14-day free trial. Settings → Export your data and each document's "Download original" work in every mode, off included.

`DEPLOY.md` section 15 has the details: switching on, the Razorpay set-up (test mode first), the emails that go out and the full CLI.
