# Setting up Sutra

This guide takes you from a computer with nothing installed to Sutra answering questions on a shop's website. Each step says what to type or click, and what you should see afterwards. You do not need to read the code.

For more detail, see `README.md` (how it works), `DEMO.md` (a guided tour with screenshots), `DEPLOY.md` (a Linux server, in full) and `RUN-REPORT.md` (what was measured, and what does not work yet).

1. [What Sutra is, and what you need](#1-what-sutra-is-and-what-you-need)
2. [Run it on your own computer](#2-run-it-on-your-own-computer)
3. [Your first business](#3-your-first-business)
4. [Put the chat on a website](#4-put-the-chat-on-a-website)
5. [The hosted chat page and its QR code](#5-the-hosted-chat-page-and-its-qr-code)
6. [Going live on a server](#6-going-live-on-a-server)
7. [Plans and billing](#7-plans-and-billing)
8. [Everyday jobs](#8-everyday-jobs)
9. [When something goes wrong](#9-when-something-goes-wrong)
10. [Handover checklist](#10-handover-checklist)

---

## 1. What Sutra is, and what you need

Sutra is a chat assistant for a shop's website.
It answers visitors only from the shop's own documents, and shows where each answer came from.
It runs on your own computer or server with free, built-in models, so no AI account or key is needed.

You need:

| What | Why | Where to get it |
|---|---|---|
| A computer with 8 GB of memory or more | Sutra was built on a Mac with 8 GB | |
| About 5 GB of free disk | The software takes about 2.5 GB (packages 1.2 GB, Docker images 0.9 GB, answer models 0.2 GB). Your documents need room too. | |
| Docker Desktop | Runs the database, the file storage and a test mailbox | https://www.docker.com/products/docker-desktop/ |
| Node.js 22 | Runs Sutra itself | https://nodejs.org/en/download (choose version 22) |
| pnpm 9 | Downloads the parts Sutra is built from | https://pnpm.io/installation |
| Git | Downloads Sutra and its updates. On a Mac, typing `git` in Terminal the first time offers to install it. | https://git-scm.com/downloads |
| Internet, the first time | Packages, and about 200 MB of answer models from Hugging Face | |

Sutra was built and tested on a Mac. It has not been tested on Windows or on a Linux desktop. For a server, see section 6.

### Check what you have

1. Open the Terminal app. On a Mac, press Cmd+Space, type Terminal and press Return.

2. Check Node:

   ```bash
   node --version
   ```

   **You should see:** `v22.` and more numbers. If you see another version or "command not found", install Node 22 from the link above, then open a new Terminal window.

3. Install pnpm. This is the exact version named in Sutra's `package.json`:

   ```bash
   npm install -g pnpm@9.15.9
   ```

   If the Mac answers with a permission error (`EACCES`), run it with `sudo` in front and type your Mac password:

   ```bash
   sudo npm install -g pnpm@9.15.9
   ```

4. Check pnpm:

   ```bash
   pnpm --version
   ```

   **You should see:** `9.15.9`.

5. Open Docker Desktop and wait until it says the engine is running. Then check:

   ```bash
   docker compose version
   ```

   **You should see:** `Docker Compose version v2.` and more numbers.

---

## 2. Run it on your own computer

1. **Make sure Docker Desktop is open** and says the engine is running.

2. **Download Sutra:**

   ```bash
   git clone https://github.com/techcodie/chatbot sutra
   ```

   **You should see:** `Cloning into 'sutra'...`, then `done`. You now have a folder called `sutra`.

3. **Go into the folder:**

   ```bash
   cd sutra
   ```

4. **Start everything with one command:**

   ```bash
   pnpm sutra up
   ```

   The first run takes about 5 minutes (4.5 minutes when it was measured, 3 of them downloading packages). It does all of this by itself:

   - writes a `.env` file with new random passwords (they are never printed);
   - starts Postgres (the database), MinIO (the file storage) and Mailpit (a test mailbox) in Docker;
   - downloads the packages, then builds the chat widget and the web app;
   - prepares the database, a built-in library of six public-domain books, and a made-up sample shop called Costume Atelier;
   - starts Sutra and the demo shop.

   **You should see** these lines among the output, and the addresses at the end:

   ```text
   › Created .env with fresh random secrets (values are never printed).
   › Starting Postgres, MinIO and Mailpit (Docker)…
   › Installing packages (first run)…
   › Building the widget…
   › Preparing the database, the built-in library and the sample workspace…
   › Starting Sutra…
   › Building the web app (about a minute)…

   Sutra is running.
     Website and dashboard  http://localhost:4800
     Demo shop with widget  http://localhost:4802
     API docs               http://localhost:4800/docs
     Emails (Mailpit)       http://localhost:4814
     Sample login           demo@sutra.local / atelier-demo  (or "Try the demo" on the sign-in page)
   ```

   If it ends with "Sutra started with problems" or a red `✖` line instead, go to section 9.

   You can close the Terminal now: Sutra keeps running until you stop it. After restarting the computer, open Docker Desktop, open Terminal, type `cd sutra` and press Return, then run `pnpm sutra up` again.

5. **Wait for the answer models.** The first time, Sutra downloads its models (about 200 MB) and reads the sample documents in the background. Check on it:

   ```bash
   pnpm sutra status
   ```

   **You should see** something like this (about a minute after "Sutra is running", when it was measured):

   ```text
   ● API 200 models: embed ready, rerank ready, qa ready, stt loading; queue: 0 waiting, 0 reading
   ● Web 200
   ● Demo site 200
   ```

   `embed`, `rerank` and `qa` say `ready`, and the queue says `0 waiting, 0 reading`. `stt` is speech recognition on the server, and it may keep loading for a while longer. If a model still says `loading`, wait a minute and run the command again. The chat answers before then, but from keyword search only.

6. **Ask the demo shop a question.** Open http://localhost:4802 in your browser. Click the round button at the bottom right. Type `How do I book a fitting?` and press Return.

   **You should see:** an answer with numbered steps, the assistant's name above it, and its source under it, starting with "From Shop Guide". Click the source to open the document at that passage.

7. **Open the sample dashboard.** Go to http://localhost:4800/login?demo=1.

   **You should see:** the dashboard of "Costume Atelier (sample)", signed in with one click. You can also sign in at http://localhost:4800/login with `demo@sutra.local` and the password `atelier-demo`, or with the button **Explore the sample workspace** on that page (the start-up message calls it "Try the demo").

### The addresses

| Address | What it is |
|---|---|
| http://localhost:4800 | landing page and dashboard |
| http://localhost:4800/login?demo=1 | the sample dashboard, no password |
| http://localhost:4800/signup | create your own account |
| http://localhost:4802 | the demo shop, with the chat in the corner |
| http://localhost:4802/green.html | a green demo shop page: the same chat wears the page's colours |
| http://localhost:4800/b/costume-atelier | the sample's hosted chat page (section 5) |
| http://localhost:4800/docs | the API reference, for developers |
| http://localhost:4814 | Mailpit: every email Sutra sends from your computer lands here, never in a real inbox |

Demo login: `demo@sutra.local` with the password `atelier-demo`. The sample shop is made up. Its documents, prices and FAQs are sample data.

### Everyday commands

Run these inside the `sutra` folder. In a new Terminal window, type `cd sutra` and press Return first.

See what is running:

```bash
pnpm sutra status
```

Follow the logs (press Ctrl+C to stop following):

```bash
pnpm sutra logs
```

Stop everything. Your data is kept.

```bash
pnpm sutra down
```

Start again:

```bash
pnpm sutra up
```

While Sutra is running (after `pnpm sutra up`), store the built-in library and the sample shop again, if they are missing. It is safe to repeat.

```bash
pnpm sutra seed
```

`pnpm start` and `pnpm stop` do the same as `pnpm sutra up` and `pnpm sutra down`. For developers, `pnpm sutra dev` runs the web app in development mode, so changes to its code show at once.

### Ports and files

Sutra uses the ports 4800 to 4814. The API (4801), the demo shop (4802), the database, the file storage and Mailpit (4810 to 4814) listen on this computer only (127.0.0.1). The web app on 4800 also answers other devices on the same network, at `http://<this computer's address>:4800`, so anyone on the same Wi-Fi can open its pages, the sign-in page among them. The links and QR codes Sutra makes still point at `localhost`, so they do not open on a phone. On shared Wi-Fi, stop Sutra (`pnpm sutra down`) when you are not using it.

| Port | What |
|---|---|
| 4800 | the web app: landing page, dashboard, hosted chat pages |
| 4801 | the API: answers, and the widget script |
| 4802 | the demo shop |
| 4810 | Postgres, in Docker |
| 4811 and 4812 | MinIO file storage and its console, in Docker |
| 4813 and 4814 | Mailpit: mail in, and its web page, in Docker |

| Where | What |
|---|---|
| `.env` | settings and passwords, written on the first run. Keep it. Never share it or commit it. |
| `.models/` | the downloaded answer models |
| `.tmp/logs/` | the logs: `api.log`, `worker.log`, `web.log` and `demo-site.log` |
| Docker volumes `sutra_pgdata` and `sutra_miniodata` | the database and the stored files |

---

## 3. Your first business

1. **Sign up.** Open http://localhost:4800/signup. Fill in your name, email, a password (at least 8 characters) and, if you like, the shop's name. Click **Create account**.

   **You should see:** the welcome wizard, at "Step 1 of 5". Each sign-up gets its own workspace.

2. **Name your assistant** (step 1). Type a name. The switch **Start with the costume library** adds six public-domain books about dress, fabric care and sewing. Leave it on for a costume or tailoring shop, and turn it off for any other business. Click **Continue**.

3. **Give it a document** (step 2). Drag a file onto the box, or click to choose one. PDF, Word, Excel, CSV, Markdown and text all work, up to 200 MB and 2,000 pages. A price list, a shop guide and your terms are good first documents.

   **You should see:** step 3, "Reading your document", with a progress bar, then "Read and ready".

4. **Ask it something** (step 4, "Ask it, typed or spoken"). Ask a question your document answers.

   **You should see:** the answer, and the document it came from.

5. **Copy the snippet** (step 5), or do it later under **Install** (section 4). **Skip to dashboard**, at the top, leaves the wizard at any step.

6. **Add more documents.** In the dashboard, open **Documents**. Click **Upload files**, or drop files anywhere on the page. To read the pages of a website, click **Add a website**.

   **You should see:** a card for each document, with its reading progress. A scanned PDF is read by OCR, in English only.

7. **Pick a look.** Open **Appearance**. The preview changes as you choose. Visitors see nothing until you click **Save** in the bar at the bottom.

   - **Fabric:** seven tested looks: Atelier Noir, Ivory Silk, Marigold, Indigo Block-print, Mehendi (green), Peacock and Rani Pink. **Mode** switches between the dark and the light ones. **Accent colour** changes the main colour.
   - **Match my website:** type the shop's website address and click **Read my website**. Sutra reads its colours, font and logo. Pick a colour, then click **Use these colours**. Every text colour is checked so it stays readable.
   - **Follow each page's colours:** for websites with a dark mode, or different colours on different pages. The chat reads each page's colours as it opens.
   - **Style:** the chat button (Round, Pill with words, or Logo), a greeting bubble (a short line that pops up beside the button), corners (Soft, Round or Square), the header (Plain, or a Colour band), a pattern (Weave, Bandhani, Block print, Ikat or None) and the font.
   - **Name and welcome**, **Quick buttons** and **Suggested questions** set what visitors see first.

8. **Try the chat.** Open **Why this answer?** and ask anything. You see exactly what a visitor would get, then every step behind it. To use the real chat, open **Install** and click **Open the chat page**.

9. **Read the unanswered questions.** Open **Unanswered**. It lists the questions your documents could not answer, and the answers visitors marked as not helpful, grouped when they ask the same thing. Click **Write FAQ** on a group and type the right answer once.

   **You should see:** the next visitor who asks it gets your answer. Look at this page once a week.

Also useful: **FAQs** (answers you write yourself; they are used before the documents), **Categories** (groups of documents; visitors see them as **Topics** in the chat and can pick from them), and, in **Settings**, "Words that mean the same" (the words your customers use, such as two names for one garment).

---

## 4. Put the chat on a website

1. **Allow your websites.** Open **Install**. Under step 1, "Allow your websites", type the website's address and click **Add**. Then click **Save websites**.

   - `shop.in` also covers `www.shop.in`.
   - `*.shop.in` covers every subdomain.
   - To test on your own computer, add `localhost` with its port, such as `localhost:3000`.
   - Twenty websites is the limit.

   **You should see:** "Websites saved". The key only works on these websites, so nobody can borrow it for theirs.

2. **Copy the snippet.** Under step 2, "Paste the snippet", click **Copy snippet**. It is one script tag:

   ```html
   <!-- Sutra chatbot -->
   <script src="https://your-sutra-address/widget.js"
           data-bot="pk_live_…" defer></script>
   ```

   The address is your Sutra server's address (`PUBLIC_URL` in `.env`). The `pk_live_` key is a publishable key: it is safe in page source, it only works on your allowed websites, and it is not an AI key.

   On your own computer, the snippet points at `http://localhost:4800`. That works only in your own browser. For real visitors, Sutra must run on a server first (section 6).

3. **Paste it into the website.** These are the steps the dashboard shows for each platform:

   | Website | Steps |
   |---|---|
   | Plain HTML | Open the HTML of every page where the chat should appear, or the shared footer or layout file. Paste the snippet just before the closing `</body>` tag. Save and publish. |
   | WordPress | Install the free plugin WPCode: Plugins → Add New Plugin, search for WPCode, then Install Now and Activate. Open Code Snippets → Header & Footer, paste the snippet into the Footer box and click Save Changes. It stays when the theme updates. |
   | Shopify | In Shopify admin, go to Online Store → Themes → … → Edit code. Open `layout/theme.liquid` and paste the snippet just before `</body>`. Save. |
   | Wix | Custom code needs a paid Wix plan with your own domain connected. Open Settings → Custom code → + Add Custom Code. Paste the snippet, choose "All pages" and place it in "Body - end". Apply and publish the site. |
   | React / Next.js | React: paste the snippet just before `</body>` in `public/index.html` (Create React App) or `index.html` (Vite). Next.js: in the root layout, add `<Script src="https://your-sutra-address/widget.js" data-bot="pk_live_…" strategy="lazyOnload" />`, with `Script` from `next/script`. Deploy as usual. |

   **Send to my developer**, under step 3 of Install, emails the snippet and the steps for the platform you pick.

4. **Check it.** Open the website.

   **You should see:** the chat button in the corner. Ask it a question. If nothing appears, see section 9, problem 6.

### Every script-tag setting

These go on the `<script>` tag, next to `data-bot`. Everything else about the chat (name, colours, button, greeting, corners, pattern, quick buttons, suggested questions) is set under **Appearance**, so it changes without touching the website.

| Setting | What it does | Default | Example |
|---|---|---|---|
| `src` | Where the chat comes from: your Sutra address followed by `/widget.js`. Required. | none | `src="https://chat.example.com/widget.js"` |
| `data-bot` | The publishable key: which assistant to show. Required. Without it nothing appears. If it is there but empty, the browser console says `[Sutra] The widget script needs data-bot…`; if it is missing altogether, the console stays silent, so compare the tag with the one under Install. | none | `data-bot="pk_live_…"` |
| `data-mode` | `bubble`: a chat button in the corner. `inline`: the chat inside a box on the page (needs `data-target`). `page`: the chat fills the whole window, with the visitor's chats in a side list, like the hosted chat page. | `bubble` | `data-mode="inline"` |
| `data-target` | For `data-mode="inline"`: the box to draw the chat in, as a CSS selector. Give the box a height; the chat fills it. | none | `data-target="#sutra-chat"` |
| `data-theme` | Forces one fabric look, whatever Appearance says: `atelier-noir`, `ivory-silk`, `marigold`, `indigo-block`, `mehendi`, `peacock` or `rani`. Or `follow`: wear the colours of the page the chat is on. | the look saved in Appearance | `data-theme="follow"` |
| `data-open` | `1` opens the chat as soon as the page loads. | closed, or as the visitor left it in this browser tab | `data-open="1"` |
| `data-ask` | A question typed in and asked once when the page loads, up to 300 characters. | none | `data-ask="What are your store hours?"` |
| `data-voice` | Which speech recognition to use: `auto`, `browser` (the browser's own) or `server` (Sutra's own). Meant for testing. | `auto` | `data-voice="server"` |
| `data-credit` | `1` shows "Made with Sutra" in the side list of the full-page chat. The hosted chat page sets it. | off | `data-credit="1"` |
| `data-preview` | `1` is for the dashboard's own preview, which sends no feedback. Do not use it on a live website. | off | none |
| `defer` | Standard HTML: the script loads after the page, so it never slows the page down. Keep it. | | `defer` |

A chat inside a box on the page:

```html
<div id="sutra-chat" style="height: 600px"></div>
<script src="https://chat.example.com/widget.js"
        data-bot="pk_live_…" data-mode="inline" data-target="#sutra-chat" defer></script>
```

A chat that wears the page's colours, as on `demo-site/green.html`:

```html
<script src="https://chat.example.com/widget.js"
        data-bot="pk_live_…" data-theme="follow" defer></script>
```

### Controls for a web developer

Once the script has loaded, the page can control the chat:

| Call | What it does |
|---|---|
| `Sutra.open()` | opens the chat |
| `Sutra.close()` | closes it |
| `Sutra.ask("What are your store hours?")` | opens the chat and asks this question |
| `Sutra.setAppearance({ accent: "#2f6b3a" })` | changes the look on this page only, with the same fields Appearance saves. Nothing is saved. |

For example, a button of the website's own:

```html
<button type="button" onclick="Sutra.open()">Ask us</button>
```

A server can also add documents, categories and FAQs, with a secret key from **API keys** ("For your server"). The API reference is at `/docs` on your Sutra address.

---

## 5. The hosted chat page and its QR code

Every assistant also has a page of its own, for shops without a website: `<your Sutra address>/b/<name>`. The sample's is http://localhost:4800/b/costume-atelier.

1. **Find your link.** Open **Install**. Under step 3, "Share it anywhere", the **Chat page** box shows the link. Click **Copy**, or **Open the chat page**.

   **You should see:** a full-page chat in your assistant's look. On the left: **New chat**, **Recent chats** (kept on the visitor's device), **Topics** (your categories) and **Quick links**, with saved answers, Talk to a person and the text size at the foot. On a wide screen, a source opens beside the answer. On a phone, the side list folds away behind a menu button.

2. **Share the link.** Put it in an Instagram bio, a WhatsApp message or an email signature. It needs no allowed websites, because it runs on Sutra's own address.

3. **Print the QR code.** In the **QR code** box, click **Download PNG**, or **SVG for print** for sharp printing. Or click **Print a counter card**: it downloads an A6 card with your assistant's name and colours, the QR code and the page address, ready to print at the counter or at a print shop.

   **You should see:** a phone camera that scans the code opens the chat page.

Good to know:

- The list of a visitor's chats is kept only in their own browser, with a delete button on each. Their questions still reach Sutra to be answered, and show in your Overview and Unanswered pages.
- The name in the address comes from the assistant's name when it was created. If that name was taken, a short random ending is added. There is no setting to change it.
- The link and the QR code use the address in `PUBLIC_URL`. On your own computer that is `http://localhost:4800`, which a phone cannot open. Make the QR codes you print on the live server.

---

## 6. Going live on a server

`DEPLOY.md` has every step in full. This is the short path through it.

Be aware: the production files (`Dockerfile`, `docker-compose.prod.yml` and the `deploy/` folder) were checked without running them (the compose file, `nginx -t`, shellcheck and hadolint), but the production image has not yet been built and run end to end (`RUN-REPORT.md`, "What does not work yet"). Do the first run on a spare server, before the real one.

1. **Get a server:** Ubuntu 24.04 LTS or Debian 12, with 4 CPU cores and 8 GB of memory (4 GB works with 4 GB of swap; step 3 shows how to add it) and 40 GB of disk. It must be Linux: the production setup uses the host's network, which Docker Desktop on a Mac or on Windows does not offer.

2. **Point your domain at it.** Add an `A` record for your domain, for example `chat.example.com`, holding the server's IPv4 address. Check from your own computer:

   ```bash
   dig +short chat.example.com
   ```

   **You should see:** the server's address.

3. **Connect to the server and install Docker** (`DEPLOY.md` section 3).

   Connect first. In Terminal on your Mac, type the line below with your server's address (the hosting company's welcome email gives the address and the login), and answer `yes` the first time it asks. Every command from here on runs in that window, on the server.

   ```bash
   ssh root@<server address>
   ```

   Install the two tools the next steps use. If you are logged in as `root` and it says `sudo: command not found`, run `apt-get install -y sudo` first, then this again:

   ```bash
   sudo apt-get update && sudo apt-get install -y curl git
   ```

   On a server with 4 GB of memory, add 4 GB of swap, because building Sutra needs about 3 GB of free memory. Skip this with 8 GB:

   ```bash
   sudo fallocate -l 4G /swapfile && sudo chmod 600 /swapfile && sudo mkswap /swapfile && sudo swapon /swapfile && echo '/swapfile none swap sw 0 0' | sudo tee -a /etc/fstab
   ```

   Then install Docker. Run these one by one:

   ```bash
   curl -fsSL https://get.docker.com -o get-docker.sh
   ```

   ```bash
   sudo sh get-docker.sh
   ```

   ```bash
   sudo usermod -aG docker "$USER"
   ```

   Type `exit`, then connect again with the same `ssh` command, and check:

   ```bash
   docker compose version
   ```

   **You should see:** v2.20 or newer.

4. **Get Sutra and write its settings** (`DEPLOY.md` section 4). Use your own domain in place of `chat.example.com`:

   ```bash
   sudo mkdir -p /opt/sutra && sudo chown "$USER" /opt/sutra
   ```

   ```bash
   git clone https://github.com/techcodie/chatbot /opt/sutra
   ```

   ```bash
   cd /opt/sutra
   ```

   ```bash
   sh deploy/make-env.sh chat.example.com
   ```

   ```bash
   sed -i 's/sutra\.example\.com/chat.example.com/g' deploy/nginx.conf
   ```

   **You should see:** "Wrote .env for https://chat.example.com with new random secrets". Open it with `nano .env` and read it: every setting is explained there (Ctrl+O, then Return, saves a change; Ctrl+X closes it). Decide `SUTRA_SAMPLE` (keep `0` on a private server, since anyone can open the sample with one click), email (`SMTP_HOST`, `SMTP_PORT`, `MAIL_FROM`) and backups (`BACKUP_DIR`, `BACKUP_AT`, `BACKUP_TZ`, `BACKUP_KEEP_DAYS`). Keep a copy of `.env` in a password manager.

5. **Build and start** (`DEPLOY.md` section 5). The first build takes 10 to 20 minutes.

   ```bash
   docker compose -f docker-compose.prod.yml build
   ```

   ```bash
   docker compose -f docker-compose.prod.yml up -d
   ```

   ```bash
   docker compose -f docker-compose.prod.yml ps -a
   ```

   **You should see:** `init` as `Exited (0)`, `worker` as `Up`, and every other service as `(healthy)`. The first start downloads the models, so give it a few minutes.

6. **Turn on HTTPS** (`DEPLOY.md` section 6):

   ```bash
   sh deploy/certbot.sh issue chat.example.com you@example.com
   ```

   **You should see:** `https://chat.example.com` opens with a padlock.

   Certificates last 90 days, and nothing renews them until you add the line below. Run `crontab -e`. The first time, it asks for an editor: choose nano (type its number, usually `1`, then Return). Paste the line at the end, then press Ctrl+O, Return, Ctrl+X:

   ```text
   17 3 * * * cd /opt/sutra && sh deploy/certbot.sh renew >> "$HOME/sutra-certbot.log" 2>&1
   ```

7. **Create the first account** at `https://chat.example.com/signup`. Sign-ups stay open to anyone who finds the page. To close them, run `nano deploy/nginx.conf` and find the four lines from `# location = /api/auth/signup {` to `# }`. At the start of each of those lines, delete the `#` and the space after it. Press Ctrl+O, Return, Ctrl+X, then:

   ```bash
   docker compose -f docker-compose.prod.yml restart nginx
   ```

8. **Close the firewall** to everything except SSH, HTTP and HTTPS. `DEPLOY.md` section 13 has the six `ufw` commands.

9. **Backups.** The `backup` service saves the database and every stored file each night (02:30 UTC unless you change it) into `/var/backups/sutra`, and keeps 14 days. To make one now:

   ```bash
   docker compose -f docker-compose.prod.yml exec backup backup.sh
   ```

   Not automated: copying the backups off the server. Backups on the same disk do not survive the loss of the server, so set up a nightly copy elsewhere (`DEPLOY.md` section 9 shows one with `rsync`). Try a restore on a spare server now and then.

10. **Email.** Sutra sends mail through an SMTP server that accepts it without a password, such as a relay on the same server (`DEPLOY.md` section 11). It cannot log in to a mail provider by itself. Without email, Sutra still works: requests show in the Inbox, and failed emails are only logged.

    To set up the relay, you need your mail provider's SMTP address, port 587, and a username and password for it. Use them in place of `smtp.your-provider.com`, `username` and `password` below. Install Postfix. When it asks, choose **Satellite system**, enter your domain (such as `chat.example.com`) as the mail name, and give `[smtp.your-provider.com]:587` as the relay host:

    ```bash
    sudo apt-get install -y postfix libsasl2-modules
    ```

    ```bash
    sudo postconf -e 'relayhost = [smtp.your-provider.com]:587' 'inet_interfaces = loopback-only' 'smtp_sasl_auth_enable = yes' 'smtp_sasl_password_maps = hash:/etc/postfix/sasl_passwd' 'smtp_sasl_security_options = noanonymous' 'smtp_tls_security_level = encrypt'
    ```

    Run `sudo nano /etc/postfix/sasl_passwd`, type this one line, then press Ctrl+O, Return, Ctrl+X:

    ```text
    [smtp.your-provider.com]:587 username:password
    ```

    ```bash
    sudo chmod 600 /etc/postfix/sasl_passwd && sudo postmap /etc/postfix/sasl_passwd && sudo systemctl restart postfix
    ```

    In `.env`, set `MAIL_FROM` to an address your provider sends for (`SMTP_HOST=127.0.0.1` and `SMTP_PORT=25` stay as they are), then apply it:

    ```bash
    docker compose -f docker-compose.prod.yml up -d api worker
    ```

    **You should see:** a **Talk to a person** request sent from your chat arrives in your inbox.

11. **Updating to a new version** (`DEPLOY.md` section 8). In `/opt/sutra`, run these one by one. The first makes a backup.

    ```bash
    docker compose -f docker-compose.prod.yml exec backup backup.sh
    ```

    Your domain, written into `deploy/nginx.conf` in step 4 (and the sign-up lines of step 7), is a change Git would refuse to pull over. Put it aside, pull, and put it back:

    ```bash
    git stash
    ```

    ```bash
    git pull
    ```

    ```bash
    git stash pop
    ```

    If `git stash` said "No local changes to save", skip `git stash pop`. If `git stash pop` reports a conflict, run `git checkout HEAD -- deploy/nginx.conf`, then `git stash drop`, then the `sed` line from step 4 again (and redo step 7 if you closed sign-ups).

    ```bash
    docker compose -f docker-compose.prod.yml build
    ```

    ```bash
    docker compose -f docker-compose.prod.yml up -d
    ```

    `up -d` does not reload nginx when only its settings file changed, so restart it:

    ```bash
    docker compose -f docker-compose.prod.yml restart nginx
    ```

    ```bash
    docker image prune -f
    ```

    **You should see:** the same healthy `ps -a` as in step 5. Database changes are applied by themselves at start. They only move forward: to go back, check out the older version, build again and restore the backup you made first.

---

## 7. Plans and billing

Sutra can run the plans on its pricing page (`/pricing`): answers a month, file storage, text pages, assistants and a 14-day free trial. One setting in the server's `.env` decides how. Its lines are already in `.env.example`, empty, which means off:

| `BILLING_MODE` | What it does | Settings it needs |
|---|---|---|
| `off`: the default, also for an empty or unknown value | Nothing is enforced and nothing is shown. Sutra works as before. | none |
| `manual` | Plans are enforced, after the free trial. Owners ask for a plan from Plan and billing in the dashboard, then pay you by bank transfer or UPI. You apply each payment with a command on the server. | `BILLING_MANUAL_NOTE`: how to pay, shown on the billing page and in emails (`\n` starts a new line). `BILLING_ADMIN_EMAIL`: where plan requests go; when empty, the address in `MAIL_FROM`. Working email: `SMTP_HOST`, `SMTP_PORT`, `MAIL_FROM`. |
| `razorpay` | As manual, and owners can also pay online with a Razorpay subscription. | Everything manual needs, plus `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET` and `RAZORPAY_WEBHOOK_SECRET`, and a webhook in the Razorpay Dashboard pointing at `https://<your domain>/v1/billing/razorpay/webhook`. |

After changing any of these, apply them:

```bash
docker compose -f docker-compose.prod.yml up -d api worker
```

On your own computer (section 2), `.env` is read only when Sutra starts: run `pnpm sutra down`, then `pnpm sutra up`.

- Switching billing on pauses nobody at once: every running or ended trial is moved to end at least 14 days later.
- The sample workspace is never counted or paused.
- When a workspace's answers for the month run out, its chat takes messages: it still answers its common questions, and visitors can leave their question for the team. When a workspace is paused, its chat only takes questions.
- In `razorpay` mode with a key or the webhook secret missing, plans are still enforced, online payment says it is not set up yet, and the API logs an error at start.
- Use Razorpay's test keys (`rzp_test_…`) first, then the live ones (`rzp_live_…`).
- The values belong only in `.env` on the server. Never put them in a document, an email, a chat or a commit.
- `DEPLOY.md` section 15 has the rest: the daily routine, Razorpay's test mode and going live, the webhook's events, the emails owners receive, and every billing command (`sutra-billing`, `sutra-billing-retention`, `sutra-razorpay`). On your own computer the same commands run as `pnpm --filter @sutra/api billing <command>`, and likewise `billing-retention` and `razorpay`.

---

## 8. Everyday jobs

| Job | Where | How |
|---|---|---|
| Add or replace documents | Documents | **Upload files**, drop files on the page, or **Add a website**. Each card shows its reading progress. Drag a card onto a category to file it. **Save space** keeps only a document's text. |
| Change the look | Appearance | Change it, check the preview, click **Save**. Visitors see it the next time they open a page. The website itself needs no change. |
| Answer visitors who asked for a person | Inbox | The number beside Inbox counts the people waiting. Your reply reaches the visitor's chat straight away, while it is open. For an email about each new one: Settings → Talk to a person → "Email me new conversations at". |
| Teach missing answers | Unanswered, FAQs | Once a week, click **Write FAQ** on each group. Add your customers' words in Settings → "Words that mean the same". |
| See how it is doing | Overview | Questions asked, how many found an answer, the most asked ones, storage used. |
| Check it is healthy | Terminal | On your computer: `pnpm sutra status`. On a server: `docker compose -f docker-compose.prod.yml ps -a`. |

### Backups

- **On a server:** automatic, every night (section 6, step 9). Copying them off the server is up to you.
- **On your own computer:** there is no automatic backup. Everything lives in Docker volumes on that computer. Do not keep a real shop's only copy on a laptop.

### Updates

On your own computer, run these one by one:

```bash
pnpm sutra down
```

```bash
git pull
```

```bash
pnpm install --frozen-lockfile
```

```bash
pnpm sutra up
```

`pnpm sutra up` installs packages only when the `node_modules` folder is missing, so run `pnpm install` yourself after each update. It applies database changes by itself. It also rebuilds the widget and the web app, but only when their own source folders (`packages/widget/src` and `apps/web/src`) have changed. If an update changes only shared code and the change does not show, rebuild both by hand, then run `pnpm sutra up` again:

```bash
pnpm build:widget
```

```bash
rm -rf apps/web/.next
```

The second command deletes only the web app's last build, which `pnpm sutra up` then makes again (about a minute).

On a server, see section 6, step 11.

---

## 9. When something goes wrong

First, look at what is running and what the logs say:

```bash
pnpm sutra status
```

```bash
pnpm sutra logs
```

The logs are also files in `.tmp/logs/`. After fixing a cause, running `pnpm sutra up` again is safe: it stops the old processes first. On a server, use `docker compose -f docker-compose.prod.yml logs -f --tail=100 api worker`, and see `DEPLOY.md` section 14.

### 1. "Docker is not running. Start Docker Desktop and try again."

Open Docker Desktop and wait until it says the engine is running. Then run `pnpm sutra up` again.

### 2. "Port 4801 is already in use by process …" (or 4800, or 4802)

Often an earlier Sutra is still running. Stop it and start again:

```bash
pnpm sutra down
```

```bash
pnpm sutra up
```

If the port is still taken, see which program holds it. Put the port from the message in place of 4801:

```bash
lsof -nP -iTCP:4801 -sTCP:LISTEN
```

Close that program. The message also offers moving the port in `.env` (`API_PORT`, `WEB_PORT`, `DEMO_SITE_PORT`), but the demo shop expects 4800 and 4802, and `PUBLIC_URL` must follow `WEB_PORT`, so freeing the port is simpler. If Docker says a port from 4810 to 4814 "is already allocated", another database or another copy of Sutra holds it. Those ports are fixed in `docker-compose.yml`, so stop the other one.

### 3. "command not found: pnpm", or "Node … found; Sutra is tested on Node 22"

Install the missing tool (section 1), open a new Terminal window, and check that `node --version` starts with `v22`.

### 4. The status says "loading", and answers are weak

The models are still downloading (about 200 MB from Hugging Face, the first time). Until they are ready, answers come from keyword search only, and http://localhost:4801/readyz says "Meaning search is off: answers use keyword search only." Wait, then run `pnpm sutra status` again. If a model says `failed`, check that the computer can reach huggingface.co, then stop and start again:

```bash
pnpm sutra down
```

```bash
pnpm sutra up
```

### 5. "Sutra started with problems", or a page does not open

The message names the part that is not answering. Read its log in `.tmp/logs/` (for example `api.log`) or run `pnpm sutra logs`. The usual causes are problems 1 to 4.

### 6. The chat does not show on a website

- Check that the snippet is on the page, just before `</body>`.
- Open the browser's console (right-click the page → Inspect → Console) and look for a line starting with `[Sutra]`:
  - "This website is not on the allowed list for this assistant": add the website under Install → "Allow your websites", then click **Save websites**. `shop.in` covers `www.shop.in` but no other subdomain; use `*.shop.in` for those.
  - "This publishable key is not valid. It may have been rotated.": the key was changed under API keys. Copy the snippet from Install again and replace the old one.
  - "The widget script needs data-bot": the `data-bot` setting is empty. If the setting is missing altogether, nothing is printed: compare the tag on the page with the one under Install.
  - `data-mode="inline" needs data-target`: the `data-target` matches nothing on the page.
- The script's address must be your Sutra server's address. A snippet pointing at `localhost` shows the chat only in your own browser.

### 7. The chat says "I could not find that in our documents" to a question the documents answer

- The document may still be reading: open Documents and wait until its card has finished.
- Scanned PDFs are read by OCR in English only.
- Your customers may use other words: add them in Settings → "Words that mean the same".
- Write the answer once as an FAQ, under FAQs or with **Write FAQ** in Unanswered.
- Open **Why this answer?** and ask the same question. It shows every step, and where the score fell short.

### 8. Emails do not arrive

On your own computer, every email goes to Mailpit at http://localhost:4814, never to a real inbox. On a server, Sutra needs an SMTP relay that accepts mail without a password (`DEPLOY.md` section 11). Failed emails are only logged, and the Inbox still shows every request.

### 9. "password authentication failed" after `.env` was deleted or replaced

The database keeps the password it was created with. Put the old `.env` back. If it is lost, the only way on your own computer is to start again with empty data. In the `sutra` folder, run these one by one. The second deletes every local account, document and chat:

```bash
pnpm sutra down
```

```bash
docker compose down -v
```

```bash
pnpm sutra up
```

### 10. The computer gets slow or runs out of memory

In `.env`, set these two lines (change them if they are already there):

```bash
SUTRA_STT=0
INGEST_CONCURRENCY=1
```

Then stop and start Sutra (`pnpm sutra down`, then `pnpm sutra up`). `SUTRA_STT=0` turns off speech recognition on the server, which saves about 0.9 GB once it has been used; browsers with their own speech recognition still offer the microphone. `INGEST_CONCURRENCY=1` reads one document at a time.

On a server, `DEPLOY.md` section 14 also covers a failed `init`, "502 Bad Gateway", certificate requests that fail, large uploads that fail, and ports 80 and 443 being taken.

---

## 10. Handover checklist

### Access and secrets

- [ ] The new owner can reach the repository and has the server's SSH login.
- [ ] `.env` from the server is saved in a password manager. It is never emailed, pasted in a chat or committed.
- [ ] The domain's DNS login is handed over, and the `A` record points at the server.

### The server

- [ ] `https://<your domain>` opens with a padlock, and the renewal line is in `crontab -e`.
- [ ] `docker compose -f docker-compose.prod.yml ps -a` shows every service healthy, and `https://<your domain>/readyz` says `"ok":true`.
- [ ] The firewall allows only SSH, HTTP and HTTPS.
- [ ] `SUTRA_SAMPLE` is decided (`0` on a private server).
- [ ] Sign-ups are closed in `deploy/nginx.conf`, if only you should create accounts.
- [ ] Email works: a "Talk to a person" request reaches the owner's inbox.
- [ ] A backup was made, copied off the server, and restored once on a spare server.
- [ ] The update steps (section 6, step 11) were tried once.
- [ ] `BILLING_MODE` is decided, and its settings are in `.env` (section 7), if plans are used.
- [ ] The optional AI plugin stays off, or was switched on knowingly after reading its privacy warning (`DEPLOY.md` section 12).

### Each shop

- [ ] The owner can sign in, and their documents show as read under Documents.
- [ ] The look is chosen (a fabric preset, or Match my website) and saved.
- [ ] The shop's websites are under Install → "Allow your websites".
- [ ] The snippet is on the website, and a question asked from a phone gets an answer.
- [ ] The chat page link and the QR code (made on the live server) are shared.
- [ ] "Email me new conversations at" is filled in under Settings → Talk to a person.
- [ ] The owner knows the weekly routine: Unanswered, then Inbox.

### Known limits to explain (from `RUN-REPORT.md`, "What does not work yet")

- [ ] The production image has not been built and run end to end yet (section 6).
- [ ] About one question in six in the test set is still answered wrongly or missed.
- [ ] OCR reads English only.
- [ ] Sutra sends no alerts when something fails: someone has to look at `ps -a` and the backups.
