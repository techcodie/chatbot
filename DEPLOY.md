# Deploying Sutra on a Linux server

This guide takes a new Linux server to Sutra on your own domain. You get HTTPS, nightly backups and a tested way to restore them. Everything runs in Docker on one machine:

| Service | What it does | Listens on |
|---|---|---|
| `nginx` | HTTPS; sends each request to the right service | ports 80 and 443, the only ones open to the internet |
| `web` | landing page, dashboard, share pages, source viewer (Next.js) | 127.0.0.1:4800 |
| `api` | answers, widget and dashboard API, REST API, live updates | 127.0.0.1:4801 |
| `worker` | reads uploaded documents in the background | no port |
| `postgres` | the database (Postgres 16 with pgvector) | 127.0.0.1:4810 |
| `minio` | stored files (S3-compatible) | 127.0.0.1:4811; console on 127.0.0.1:4812 |
| `backup` | nightly backups into a folder on the server | no port |
| `init` | runs at every start, then stops: models, database migrations, built-in library | no port |

The files are `Dockerfile`, `docker-compose.prod.yml` and the `deploy/` folder (the nginx config and the scripts). Every command below runs on the server, in the Sutra folder.

## 1. What you need

- A Linux server running Ubuntu 24.04 LTS or Debian 12, x86-64 or ARM64. The app's containers use the host's network, which only works on Linux, not in Docker Desktop on a Mac or on Windows.
- 4 CPU cores and 8 GB of memory are comfortable. 4 GB works if you add 4 GB of swap. Building the image needs about 3 GB of free memory.
- 40 GB of disk or more. The Docker images and their build cache take about 4 GB; documents and backups grow with use.
- A domain or subdomain you control, for example `chat.example.com`.
- Outbound internet access:
  - Docker Hub, ghcr.io and the npm registry, for the build;
  - Hugging Face on the first start, for the answer models (about 200 MB);
  - jsDelivr, the first time a scanned page needs OCR, for its language data.
- An email address for Let's Encrypt.

## 2. DNS

Point the domain at the server with an `A` record holding the server's IPv4 address. If the server has IPv6, add an `AAAA` record too, and uncomment the `[::]` lines in `deploy/nginx.conf`.

Check it from your own computer:

```bash
dig +short chat.example.com
```

It must print the server's address before you ask for a certificate in step 6.

## 3. Install Docker

```bash
curl -fsSL https://get.docker.com -o get-docker.sh
sudo sh get-docker.sh                # installs Docker Engine and the Compose plugin
sudo usermod -aG docker "$USER"      # then log out and back in
docker compose version               # v2.20 or newer
```

## 4. Get Sutra and write its settings

```bash
sudo mkdir -p /opt/sutra && sudo chown "$USER" /opt/sutra
git clone <your copy of this repository> /opt/sutra    # or copy the folder with rsync
cd /opt/sutra
sh deploy/make-env.sh chat.example.com
sed -i 's/sutra\.example\.com/chat.example.com/g' deploy/nginx.conf
```

`deploy/make-env.sh` writes `.env` with new random secrets. The file is readable by you only. The secrets are never printed and never built into an image. Open `.env` to review it: every setting is explained there. These are the ones you may want to change now:

| Setting | Default | Meaning |
|---|---|---|
| `SUTRA_SAMPLE` | `0` | `1` adds the sample workspace "Costume Atelier (sample)". The live demo on the landing page and its "Try the demo" button need it. Anyone can open it with one click and change it, so keep `0` on a private server. |
| `SMTP_HOST`, `SMTP_PORT`, `MAIL_FROM` | `127.0.0.1`, `25` | Email (section 11). |
| `BACKUP_DIR`, `BACKUP_AT`, `BACKUP_TZ`, `BACKUP_KEEP_DAYS` | `/var/backups/sutra`, `02:30`, `UTC`, `14` | Backups (section 9). |
| `STORAGE_QUOTA_BYTES` | 1 GB | Storage for each workspace. |
| `INGEST_CONCURRENCY`, `API_MODEL_THREADS`, `WORKER_MODEL_THREADS` | `2`, `4`, `2` | Speed and memory (section 14). |
| `AI_PLUGIN_*` | off | The optional AI plugin (section 12). |

Keep a copy of `.env` somewhere safe, such as a password manager. If you move Sutra to a new server with the same `.env`, sign-ins and visitors' open conversations keep working.

## 5. First start

```bash
docker compose -f docker-compose.prod.yml build      # 10 to 20 minutes the first time
docker compose -f docker-compose.prod.yml up -d
```

On the first start, `init` downloads the answer models, which takes a few minutes. The API and the worker wait for it, the web app waits for the API, and nginx waits for both. `up -d` returns once everything has started. To watch:

```bash
docker compose -f docker-compose.prod.yml logs -f init
docker compose -f docker-compose.prod.yml ps -a
```

When it is ready, `init` shows `Exited (0)`, `worker` shows `Up`, and every other service shows `(healthy)`. Check from the server itself:

```bash
curl -s http://127.0.0.1:4801/readyz      # "ok":true; the models change from "loading" to "ready"
curl -sI http://chat.example.com/         # 301, to https://chat.example.com/
```

HTTPS does not work until the next step.

## 6. TLS (HTTPS) with Let's Encrypt

```bash
sh deploy/certbot.sh issue chat.example.com you@example.com
```

certbot proves you control the domain through nginx on port 80, stores the certificate in a Docker volume, and reloads nginx. Open `https://chat.example.com`.

Certificates last 90 days. Add a daily renewal with `crontab -e`; it renews only when one is due:

```cron
17 3 * * * cd /opt/sutra && sh deploy/certbot.sh renew >> "$HOME/sutra-certbot.log" 2>&1
```

nginx starts before any certificate exists, so that certbot can reach it on port 80. For this, the certificate's path in `deploy/nginx.conf` contains a variable, and nginx reads the files when a visitor connects. `deploy/certbot.sh` therefore lets nginx's worker group (101) read them, after every issue and renewal.

## 7. First account

Open `https://chat.example.com/signup` and create your account. Each sign-up gets its own workspace, and there is no separate admin account.

Sign-ups stay open to anyone who finds the page. To close them once your own account exists:

1. Uncomment the `location = /api/auth/signup` block in `deploy/nginx.conf`.
2. Run `docker compose -f docker-compose.prod.yml restart nginx`.

Restart nginx after every change to `deploy/nginx.conf`.

## 8. Updates

```bash
cd /opt/sutra
docker compose -f docker-compose.prod.yml exec backup backup.sh    # a backup first
git stash                                                           # sets aside your domain in deploy/nginx.conf
git pull                                                            # or copy the new files
git stash pop                                                       # puts it back (skip if stash saved nothing)
docker compose -f docker-compose.prod.yml build
docker compose -f docker-compose.prod.yml up -d
docker compose -f docker-compose.prod.yml restart nginx            # up -d does not reload a changed nginx.conf
docker image prune -f                                               # removes the old image
```

`deploy/nginx.conf` is tracked by Git and holds your domain (section 4) and perhaps the closed sign-ups (section 7), so a plain `git pull` stops whenever an update changes it. If `git stash pop` reports a conflict, run `git checkout HEAD -- deploy/nginx.conf`, then `git stash drop`, then the `sed` line from section 4 again (and close sign-ups again if you had).

`init` applies any new database migrations before the API and the worker start again. Migrations only move forward. To go back to an older version, check it out, rebuild, and restore the backup you made before the update (section 9).

After changing `.env`, run `docker compose -f docker-compose.prod.yml up -d` again. It recreates the services whose settings changed. Changing `PUBLIC_URL` also needs a `build`, because the landing page shows the address.

`DEMO_URL` in `.env` is where the landing and pricing footers' "See it on a demo shop" link goes. Leave it empty and the link is hidden.

## 9. Backups and restore

Every night at `BACKUP_AT` (in the time zone `BACKUP_TZ`), the `backup` service writes one dated folder into `BACKUP_DIR` on the server:

```
/var/backups/sutra/2026-12-05T0230Z/postgres.dump   the whole database (pg_dump, custom format)
/var/backups/sutra/2026-12-05T0230Z/objects/        every stored file from the bucket (mc mirror)
/var/backups/sutra/2026-12-05T0230Z/MANIFEST.txt    what is inside
/var/backups/sutra/latest                           the newest folder
```

- **Size.** Stored files are named by their content and never change, so each night's `objects/` starts as hard links to the night before. A night adds only that day's new files, yet every folder is a complete copy that matches its own database dump.
- **What is left out.** Files still being uploaded are not included.
- **Retention.** Folders older than `BACKUP_KEEP_DAYS` (14) are removed.
- **Failures.** A failed night is logged, removes its partial copy, and marks the service unhealthy until the next good night.

Useful commands:

```bash
docker compose -f docker-compose.prod.yml exec backup backup.sh      # a backup now
docker compose -f docker-compose.prod.yml logs backup                # what happened each night
sudo cat /var/backups/sutra/latest/MANIFEST.txt
```

**Copy them off the server.** Backups on the same disk do not survive the loss of the server. Copy the folder somewhere else every night, for example with `rsync -aH --delete /var/backups/sutra/ backup-host:/srv/sutra-backups/`, where `-H` keeps the hard links. `restic` and `rclone` also work. Keep a copy of `.env` too.

**Restore.** This replaces the database and the bucket with one backup folder. It asks you to type `RESTORE`. It refuses to run while the app is still connected to the database.

```bash
docker compose -f docker-compose.prod.yml stop api worker web
docker compose -f docker-compose.prod.yml run --rm backup restore.sh /backups/latest
docker compose -f docker-compose.prod.yml up -d
```

Use `/backups/2026-12-05T0230Z` instead of `/backups/latest` for an older backup. Inside the container, `/backups` is `BACKUP_DIR`.

**Restore on a new server.**

1. Follow steps 1 to 5. In step 4, put your saved `.env` in place instead of running `deploy/make-env.sh`.
2. Copy the backup folder into `BACKUP_DIR` with `rsync -aH`.
3. Run the three restore commands above.

Try a restore on a spare server from time to time, so you know it works before you need it.

## 10. Logs and health

```bash
docker compose -f docker-compose.prod.yml ps -a                    # state and health of every service
docker compose -f docker-compose.prod.yml logs -f --tail=100 api worker
docker stats                                                       # memory and CPU per container
curl -s https://chat.example.com/healthz                           # the API process answers
curl -s https://chat.example.com/readyz                            # database, storage, models, queue
```

- **`/readyz`.** It returns 503 when the database or storage cannot be reached. Its `degraded` list says in plain words what is not at full strength, for example "Meaning search is off" while the models are still loading.
- **Log size.** The API and the worker log JSON lines. Each service keeps at most 5 log files of 20 MB.
- **What logs leave out.** Sutra does not write document text, AI keys or other secrets to its logs. nginx's access log leaves out query strings (what visitors type) and the tokens in source and conversation links. Its error log can still name the address of a request that failed, for example while the API restarts.

## 11. Email

Sutra emails an owner when a visitor asks to talk to a person, and can send install instructions to a web developer. It sends through `SMTP_HOST:SMTP_PORT` without a password. Two ways to set this up:

- **A relay on this server.** Postfix as a "satellite system" listens on 127.0.0.1:25 and forwards to your mail provider with its username and password. This is the default setting.
- **A provider that allows the server's IP address without a password.** Put its host and port in `.env`.

To set up the relay, with your provider's SMTP address, port 587, username and password in place of `smtp.your-provider.com`, `username` and `password`: install Postfix and, when asked, choose "Satellite system", enter your domain as the mail name and give `[smtp.your-provider.com]:587` as the relay host.

```bash
sudo apt-get install -y postfix libsasl2-modules
sudo postconf -e 'relayhost = [smtp.your-provider.com]:587' 'inet_interfaces = loopback-only' 'smtp_sasl_auth_enable = yes' 'smtp_sasl_password_maps = hash:/etc/postfix/sasl_passwd' 'smtp_sasl_security_options = noanonymous' 'smtp_tls_security_level = encrypt'
echo '[smtp.your-provider.com]:587 username:password' | sudo tee /etc/postfix/sasl_passwd > /dev/null
sudo chmod 600 /etc/postfix/sasl_passwd && sudo postmap /etc/postfix/sasl_passwd && sudo systemctl restart postfix
```

Set `MAIL_FROM` in `.env` to an address your provider sends for (keep `SMTP_HOST=127.0.0.1` and `SMTP_PORT=25`), run `docker compose -f docker-compose.prod.yml up -d api worker`, and send a "Talk to a person" request from the chat to test.

Without email, Sutra still works: notices appear in the dashboard's Inbox, and failed emails are only logged.

## 12. Optional AI plugin

The plugin is off by default, and nothing is sent anywhere while it is off. Only the people who run the server can switch it on, in `.env`; workspace owners cannot.

When it is on, a language model rewrites the passages Sutra found into a short answer that cites them, such as "[1]". The widget shows this summary above the passages, labelled "Summary written by AI from the sources below". It is used only for visitors' answers (the widget, share pages and the REST API) that are sure or partly sure and show passages. FAQ answers stay exactly as the owner wrote them. A slow reply (`AI_PLUGIN_TIMEOUT_MS`, 4 seconds), an error, or a reply that cites a passage that was not shown all fall back to the normal answer.

> **Privacy warning.** Visitor questions and the matching passages from your documents are sent to the provider's host. Free hosted tiers may keep or train on what they receive.
>
> While the plugin is on, every owner's Settings page shows this warning with the provider's host name. Use a paid tier with a no-training agreement, or run the model yourself with Ollama, if your documents or your visitors' questions are private.

Any OpenAI-compatible service works. Sutra posts to `{AI_PLUGIN_BASE_URL}/chat/completions`.

| Provider | `AI_PLUGIN_BASE_URL` | Key |
|---|---|---|
| Ollama on this server (nothing leaves the server) | `http://127.0.0.1:11434/v1` | none |
| Groq | `https://api.groq.com/openai/v1` | yes |
| OpenRouter | `https://openrouter.ai/api/v1` | yes |
| Google Gemini | `https://generativelanguage.googleapis.com/v1beta/openai` | yes |

In `.env`, set `AI_PLUGIN_MODEL` to a model name from your provider's current list, for example `llama3.2:3b` on Ollama:

```bash
AI_PLUGIN_ENABLED=true
AI_PLUGIN_BASE_URL=https://api.groq.com/openai/v1
AI_PLUGIN_MODEL=<a model name from the provider's list>
AI_PLUGIN_KEYS='[{"key":"<key 1>","rotateBy":"2027-03-31","label":"groq-1"},{"key":"<key 2>","rotateBy":"2027-06-30","label":"groq-2"}]'
AI_PLUGIN_TIMEOUT_MS=4000
```

Then apply the change with `docker compose -f docker-compose.prod.yml up -d api`. The API log says "AI plugin is on" and names the provider and the number of keys, never the keys themselves.

How the keys are used:

- Keys take turns.
- A key that is refused (401 or 403) or rate-limited (429) rests for a while, and the next key is used.
- After `rotateBy`, a key is skipped.
- The log warns by label, never by key, from 7 days before a `rotateBy` date and again once it has passed.
- Keep the single quotes around the list in `.env`. `AI_PLUGIN_KEYS` may also be a plain comma-separated list of keys. Ollama needs none.

For Ollama, install it on the server (it listens on 127.0.0.1:11434), pull a model, and leave `AI_PLUGIN_KEYS` empty. A 3B model needs about 3 GB of extra memory.

To switch the plugin off, set `AI_PLUGIN_ENABLED=false` and run `up -d api` again.

## 13. Firewall

Only SSH, HTTP and HTTPS need to be open:

```bash
sudo ufw default deny incoming
sudo ufw default allow outgoing
sudo ufw allow OpenSSH
sudo ufw allow 80/tcp
sudo ufw allow 443/tcp
sudo ufw enable
```

The internal ports (4800, 4801 and 4810 to 4812) listen on 127.0.0.1 only. Docker's published ports bypass ufw, which is why they are bound to 127.0.0.1. To open the MinIO console from your computer, use an SSH tunnel, `ssh -L 4812:127.0.0.1:4812 you@server`, then go to `http://localhost:4812`. Its login is `S3_ACCESS_KEY` and `S3_SECRET_KEY` from `.env`.

## 14. Troubleshooting and tuning

- **`init` failed.** Read `docker compose -f docker-compose.prod.yml logs init`.
  - A database error stops the start, because the API and the worker wait for `init`. Fix it and run `up -d` again.
  - If only the models could not be downloaded, `init` warns and Sutra starts anyway, with answers from keyword search only. Fix the server's access to huggingface.co, then run `docker compose -f docker-compose.prod.yml up -d --force-recreate init api worker`.
- **502 Bad Gateway.** The API or the web app is not running. Check `ps -a` and their logs.
- **The certificate request fails.** Check three things:
  - the DNS record points at this server (`dig +short`);
  - port 80 is open;
  - `deploy/nginx.conf` has your domain, and nginx was restarted after editing it.
- **Large uploads fail, but small ones work.** Large files go from the browser straight to storage, at `https://<your domain>/sutra/…`. Check two things:
  - `S3_PUBLIC_ENDPOINT` in `.env` is `https://<your domain>`;
  - the `location ^~ /sutra/` block in `deploy/nginx.conf` matches `S3_BUCKET`.
- **Out of memory.** Look at `docker stats`. Three ways to use less:
  - `INGEST_CONCURRENCY=1` reads one document at a time;
  - `WORKER_MODEL_THREADS=1`;
  - `SUTRA_STT=0` skips the speech model, so browsers without built-in speech recognition lose the mic button.
  The memory limits for each service are in `docker-compose.prod.yml`.
- **Faster answers on a bigger server.** Set `API_MODEL_THREADS` to the number of CPU cores.
- **Postgres memory.** Set these in `.env`; an empty value keeps the default.

  | `.env` | Default (today) | 8 GB server | 16 GB server |
  | --- | --- | --- | --- |
  | `PG_MEM_LIMIT` | 1g | 2g | 6g |
  | `PG_SHARED_BUFFERS` | 256MB | 512MB | 1536MB |
  | `PG_EFFECTIVE_CACHE_SIZE` | 768MB | 1536MB | 4608MB |
  | `PG_MAINTENANCE_WORK_MEM` | 256MB | 256MB | 1GB |
  | `PG_SHM_SIZE` | 256m | 512m | 1536m |

  - shared_buffers is about a quarter of the Postgres limit, and effective_cache_size about three quarters. `PG_SHM_SIZE` must be larger than `PG_MAINTENANCE_WORK_MEM`, because index builds use shared memory: a vector index build with too little `/dev/shm` fails with "could not resize shared memory segment … No space left on device".
  - On 8 GB, the running containers' caps add up to about 8.1 GB (api 2, worker 2, Postgres 2, MinIO 0.75, web 0.75, backup 0.5, nginx 0.125), and the `init` container takes up to 2 GB more while a deploy runs. Real use is lower, but swap is required: add at least 2 GB, and consider `SUTRA_STT=0`.
  - Apply the change with `docker compose -f docker-compose.prod.yml up -d postgres`. Postgres restarts and the app reconnects.
- **Something else is using port 80 or 443.** Stop that web server, or move it behind this nginx.

## 15. Plans and billing

Sutra can run the plans on its pricing page: answers a month, file storage, text pages, assistants and the 14-day free trial. One setting in `.env` decides how:

| `BILLING_MODE` | What it does |
| --- | --- |
| `off` (the default) | Nothing is enforced and nothing is shown: Sutra works exactly as before. |
| `manual` | Plans are enforced. Owners send a request from Plan and billing, pay by bank transfer or UPI, and you apply the payment with the commands below. |
| `razorpay` | As manual, and owners can also pay online by Razorpay subscription. Plans whose debit is above ₹15,000 are still paid by request (see below). |

While the mode is `off`, nothing reads the billing tables, and no limit or email applies.

**Aliases.** Run these from the folder that holds `docker-compose.prod.yml`:

```sh
alias sutra-billing='docker compose -f docker-compose.prod.yml exec api node /app/node_modules/tsx/dist/cli.mjs src/cli/billing.ts'
alias sutra-billing-retention='docker compose -f docker-compose.prod.yml exec api node /app/node_modules/tsx/dist/cli.mjs src/cli/billing-retention.ts'
alias sutra-razorpay='docker compose -f docker-compose.prod.yml exec api node /app/node_modules/tsx/dist/cli.mjs src/cli/razorpay.ts'
```

Locally, the same commands run as `pnpm --filter @sutra/api billing <command>`.

### Switching on

- The first start with billing on (after it was off, or never on) records the moment and moves every running or ended trial to end at least 14 days later. So nobody is paused at once, however late you switch on. Switching off and on again moves the trials again.
- Before switching on, run `sutra-billing list --api`. It lists the workspaces whose secret keys were used in the last 30 days. The server API comes with Pro and Business only: workspaces that existed before the switch-on keep it until their trial ends, so tell those owners before then.

### Manual mode

1. In `.env`: `BILLING_MODE=manual`; `BILLING_MANUAL_NOTE` with your bank and UPI details (`\n` for a new line; shown on the billing page and in emails); `BILLING_ADMIN_EMAIL`, where requests go (empty: the address in `MAIL_FROM`).
2. `docker compose -f docker-compose.prod.yml up -d api worker`.
3. Every day: `sutra-billing requests`. Each open request prints the line that applies it (`renew`, `set-plan`, `add-pack` or `add-storage`). Run that line once the payment has arrived.

### Razorpay: test mode first

1. **Test keys.** In the Razorpay Dashboard, switch to Test mode and create API keys. Put them in `.env`: `RAZORPAY_KEY_ID=rzp_test_…` and `RAZORPAY_KEY_SECRET=…`. Never commit them.
2. **Webhook.** Dashboard → Webhooks → Add:
   - URL `https://<your domain>/v1/billing/razorpay/webhook`;
   - Secret: `openssl rand -hex 32`, the same value as `RAZORPAY_WEBHOOK_SECRET`;
   - Events: `subscription.authenticated`, `subscription.activated`, `subscription.charged`, `subscription.pending`, `subscription.halted`, `subscription.cancelled`, `subscription.completed`, `payment.failed`, `order.paid`.
   - nginx already sends `/v1/` straight to the API.
3. **Start.** `BILLING_MODE=razorpay`, then `up -d api worker`. With a key or the secret missing, plans are still enforced, online payment answers "not set up yet", and the API logs an error at start.
4. **Plans.** `sutra-razorpay plans` creates the Razorpay plans for the current key mode and prints their ids.
5. **Test** with a test workspace and Razorpay's test cards or UPI ids: subscribe; check `sutra-billing show`; fail a payment; cancel; buy a pack; choose a plan over ₹15,000 (Pro quarterly): the page sends a request instead, and you apply it with `set-plan`, then `renew`.

### Going live

- Switch the keys to `rzp_live_…`, add the live webhook with a new secret, and run `sutra-razorpay plans` again. Live plans are separate: ids are kept per key mode.
- Replace `RAZORPAY_WEBHOOK_SECRET` with the live webhook's secret; do not add it next to the test one. A test secret left in the list would let test-mode events through.
- Test subscriptions stay in the database marked as test and are never used again: they do not count as a workspace's subscription, events for them change nothing, and the tick does not try to cancel them. To retire them for good, run `UPDATE billing_subscriptions SET role = 'ended', status = 'expired' WHERE account_mode = 'test';` in psql. Reset test workspaces with `set-plan` or `pause`.

### Debits above ₹15,000

Under RBI's e-mandate framework, a recurring debit above ₹15,000 needs the customer's approval every time, so unattended renewals would fail. UPI AutoPay also caps a mandate at ₹1,00,000. These plans are therefore paid each period by payment link or bank transfer, in both modes, and renewed with `sutra-billing renew`:

| Plan | Quarterly | Annual |
| --- | --- | --- |
| Growth | ₹6,899 (subscription) | ₹24,990 (by request) |
| Pro | ₹16,549 (by request) | ₹59,990 (by request) |
| Business | ₹33,099 (by request) | ₹1,19,990 (by request) |

Every monthly plan, and Starter on every period, renews by subscription.

### Emails

With billing on, the worker checks every 15 minutes and emails the workspace owner, once each: 80% of the month's answers used, answers used up (free extra answers running), taking messages, the trial ending in 3 days, paused, payment due, and the renewal notice (7 days and 1 day before the end when paid by request; 1 day before with a subscription). They need working SMTP (section 11).

### Retention

Nothing is deleted automatically. A paused workspace is kept for 60 days. Run `sutra-billing-retention report` every week: it lists the workspaces past their 60 days and those due within 30, and deletes nothing. `sutra-billing-retention delete <workspace id>` deletes one workspace, its files and its members who belong to no other workspace, after you type its id. It refuses while a Razorpay subscription of the workspace may still charge: cancel it in the Razorpay Dashboard, or run `sutra-razorpay sync <workspace id>`, first.

### Commands

`<workspace>` is a workspace id, the owner's email or the workspace's exact name. Every command that changes a workspace prints "The change reaches the API within 30 seconds."

| Command | Does |
| --- | --- |
| `sutra-billing list [--status <s>]` | Each workspace: name, id, owner email, plan, period, status, trial or period end, answers used / paid |
| `sutra-billing list --api` | Workspaces whose secret keys were used in the last 30 days, and whether each keeps the server API |
| `sutra-billing show <workspace>` | Plan, status, dates, the usage meters, packs and open requests |
| `sutra-billing requests` | Open requests, oldest first, each with the line that applies it |
| `sutra-billing set-plan <workspace> <plan> <period> [--from YYYY-MM-DD[THH:MM]] [--until YYYY-MM-DD] [--force]` | A new plan or period, or a new start after a pause. Nothing carries over into it |
| `sutra-billing renew <workspace> [--periods N] [--period <period>] [--force]` | The same plan paid again, early or late: the end moves forward from the old end |
| `sutra-billing add-pack <workspace> <answers-1000\|answers-5000> [--note "…"]` | Adds an answer pack, valid 12 months |
| `sutra-billing add-storage <workspace> <storage-10gb\|storage-50gb> --until YYYY-MM-DD [--note "…"]` | Adds a storage pack until that date |
| `sutra-billing end-storage <workspace> <pack id>` | Ends a storage pack now |
| `sutra-billing resume <workspace>` | Paused → active, when a paid period is running |
| `sutra-billing pause <workspace>` | Pauses a workspace (kept for 60 days) |
| `sutra-billing extend-trial <workspace>\|--all --days N` | Adds N days (1 to 90) to the trial, counted from now if it has already ended; it never shortens a trial. A named workspace the admin paused during its trial comes back too; `--all` leaves admin pauses alone |
| `sutra-billing credit <workspace> <answers>` | Takes answers off this month (for bot spikes) |
| `sutra-billing set-used <workspace> <answers>` | Sets this month's answer count (corrections and demos) |
| `sutra-billing-retention [report]` | Dry run of what is due for deletion |
| `sutra-billing-retention delete <workspace id> [--confirm <workspace id>]` | Deletes one paused workspace past its 60 days |
| `sutra-razorpay plans` | Creates the missing Razorpay plans for the current key mode |
| `sutra-razorpay sync [<workspace>]` | Fetches live subscriptions from Razorpay and applies them |
