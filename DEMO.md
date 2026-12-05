# Sutra in five minutes

Start everything with `pnpm sutra up` (see the README), then keep two tabs open:

- **The sample shop**, as a visitor sees it: http://localhost:4802
- **Its dashboard**, as the owner sees it: http://localhost:4800/login?demo=1 (one click, no password)

Costume Atelier is a made-up costume house. Its handbook, shop guide, price list and FAQs are sample data, and every number on the dashboard comes from questions really asked of it. Every screenshot below is in `demo-shots/`.

---

## 1. Ask as a visitor (about 2 minutes)

**Open the chat.** Click the round brass button at the bottom right of the shop. The welcome shows the assistant's greeting, four questions to start with, its categories as fabric swatches and, on a later visit, your recent questions. It steps aside once you ask, so the conversation starts at the top.

![Widget welcome](demo-shots/widget-1440-dark-welcome.png)

**Type, and it suggests.** Type "do you rent jewelery", misspelling and all. As you type it offers "Did you mean do you rent jewellery?" and the matching FAQ. Up to five questions can appear: the shop's FAQs and questions it has already answered well, so the list grows as visitors ask. A question sent with a typo gets a "Did you mean …?" too.

![Type-ahead](demo-shots/widget-1440-dark-typeahead.png)

**Every answer is a passage from the shop's own documents**, shaped to fit the question:

| Ask | You get |
|---|---|
| How do I book a fitting? | numbered **steps** |
| Price of a silk dupatta | the **price list row** as a small table |
| What is zari? | a **definition** |
| What is your phone number? | a **contact card** with call and email links |

![Steps](demo-shots/widget-1440-dark-steps.png)
![Price row](demo-shots/widget-1440-dark-price.png)
![Definition](demo-shots/widget-1440-dark-definition.png)
![Contact card](demo-shots/demo-widget-contact-card.png)

**It reads like a conversation.** Every reply carries the assistant's name and avatar, and your own messages sit in the shop's colour. While it searches, a needle stitches a line and the label moves on from reading your question to checking the best passage; the answer then inks in from top to bottom. Under each answer: "Helpful?" (a thumbs down offers a person or a rephrase) and related questions. Once you have asked something, an "All collections" chip over the box lets you search one collection.

**Follow up without repeating yourself.** Ask "How much is the bridal lehenga rent?", then "and the sherwani?". The second answer says which question it follows; the chip can be cleared to ask afresh.

![Follow-up](demo-shots/demo-widget-follow-up.png)

**See where it came from.** Each card ends with its source, such as "From Price List ›". Tap it to open the document at that passage, with the words highlighted. PDFs open at the page itself.

![Source in the widget](demo-shots/widget-1440-dark-source.png)
![Source page](demo-shots/source-1440-dark.png)

**Ask by voice.** Press the microphone. A short explainer comes first (the browser asks for the microphone next), then live captions over a thread-like waveform. After about a second of silence a ring counts down and the question is sent. Where the browser has no speech recognition, the recording is transcribed on the server instead. Answers to spoken questions are read aloud, and the word being read is highlighted.

![Voice explainer](demo-shots/widget-1440-dark-voice-explainer.png)
![Listening](demo-shots/widget-1440-dark-voice-listening.png)
![About to send](demo-shots/widget-1440-dark-voice-countdown.png)
![Read aloud](demo-shots/widget-1440-dark-read-aloud.png)

**When it does not know, it says so.** Ask "Who won the cricket world cup in 2011?". Nothing is made up. The visitor is offered a person, or the question back in the box to rephrase it.

![Not found](demo-shots/widget-1440-dark-notfound.png)

**Talk to a person.** Leave a name and an email or phone number (with consent). The owner's reply appears in the chat itself, live.

![Handoff form](demo-shots/widget-1440-dark-handoff.png)
![Owner's reply in the chat](demo-shots/widget-1440-dark-person.png)

Also in the "…" menu: saved answers, larger or smaller text (A− / A+), the conversation as a PDF, a new chat and the shop's quick links.

![Saved answers](demo-shots/widget-1440-dark-saved.png)

**More room.** On a computer, the arrows next to the "…" button open a larger chat window, and the widget remembers the choice. The share page, `http://localhost:4800/b/costume-atelier` (linked from the shop's footer), is the same assistant as a full-page chat: a left rail with a new chat button, the visitor's recent chats (kept only in their own browser, with a delete button on each), the collections and quick links; the conversation in a centred column; and on a wide screen the source opens beside the answer instead of replacing it. On a phone the rail folds into a drawer behind the menu button.

![Larger window](demo-shots/widget-1440-dark-wide.png)
![Full-page chat](demo-shots/b-costume-atelier-1440-dark-chat.png)

**After the design review.** Each answer's source chip now names the document and the place in it once ("From Shop Guide · Contact"), and on a narrow screen the title gives way before the place. The conversation fades out under the question box instead of stopping at a hard line, and "Saved on this device" and the jump-to-latest button float just above the box. The header is about 40 px shorter. It shows a status line only while something is happening, such as reading aloud. "Answers come only from our documents" now appears once, under the box. Beside the rail, the header shows the open chat's title, and an open source lines up with it. A contact card no longer prints its numbers twice. "Clear all" asks first, focused on "Keep them", and also forgets the questions listed on the welcome. Two open tabs keep each other's chats, and a chat stored in an older shape is skipped instead of breaking the page.

![Jump to the latest answer, over the faded conversation](demo-shots/widget-1440-dark-jump.png)
![Full-page chat on a phone](demo-shots/b-costume-atelier-390-dark-chat.png)

**Second polish round.** For a visitor: an answer opens with its card, with one row under it: the source on the left, and copy, read aloud, save and the thumbs on the right. Older answers keep only their source in sight, plus a small "Saved" tag if the visitor kept them. The source opens at once on the answer's own passage, highlighted. The welcome fits a phone: the shop's quick links and Talk to a person under the greeting, three questions to start, and the topics as one sideways row of fabric chips. The greeting bubble shows the assistant's face and two questions that open the chat and ask. On a phone it stands above a pill button, shows up to three lines and steps aside after 8 seconds or a scroll. Talk to a person stays next to All topics once the conversation starts, but is not shown twice when the reply already offers it. Its form on a phone has one field per row, a consent box in the shop's colour, and a send button that stays above the keyboard. Saved answers keep their shape (contact rows, steps, price table). A failed reply scrolls into view with its Try again button. Under the colour band, the conversation fades out below the pinked edge. "Follow the page" now copies the website's fonts, plain background and button shape too. The larger window stays clear of the shop's top bar. If the shop's settings cannot be loaded, a returning visitor still gets the chat from the copy saved on their own device, with a line saying it cannot reach the shop, and it tries again when the connection comes back.

For the owner: the Appearance preview runs the real chat with an example conversation, sends and stores nothing, never uses the microphone, and shows the full-page chat too. Each fabric is marked light or dark, and the greeting bubble's hint says phones show about the first 60 characters. Install offers a printable counter card with the assistant's name and colours, the QR code and the page address. A shared chat-page link shows a preview picture in the shop's colours. SETUP.md is a setup guide anyone can follow.

---

## 2. Look behind it as the owner (about 2 minutes)

**Overview.** How many questions were asked, how many found an answer, the questions over time, the most asked ones and the storage used.

![Overview](demo-shots/overview-1440-dark.png)

**Why this answer?** Ask anything and see exactly what a visitor would get, then every step: how the question was cleaned up, the keyword and meaning searches, the re-ranking, the exact words found, and where the score fell against the measured cut-offs.

![Why this answer?](demo-shots/demo-why-this-answer.png)

**Unanswered and top gaps.** Questions that found nothing, or whose answer was marked not helpful, grouped when they ask the same thing. "Write FAQ" answers the whole group once, and the next visitor gets that answer.

![Top gaps](demo-shots/app-unanswered-1440-dark.png)

**Inbox.** The "talk to a person" requests, with the conversation that led to them. A reply goes straight to the visitor's chat.

![Inbox](demo-shots/app-inbox-thread-1440-dark.png)

**Documents.** Every document as a card with its first page, reading progress live as it is read ("Reading page 212 of 640"), and drag a card onto a category swatch to file it. Large files upload in parts and resume after a dropped connection; "Save space" keeps only the text of a document and shows the space freed first. A scanned PDF is read by OCR in the background ("Reading scanned page 1 of 2"), and its card says how many pages were read that way.

![Documents](demo-shots/app-documents-1440-dark.png)
![A scanned PDF read by OCR](demo-shots/app-documents-ocr-card.png)

**Appearance.** Change the look on a mock shop page, phone or desktop. Pick one of seven fabric presets (Atelier Noir, Ivory Silk, Marigold, Indigo Block-print, Mehendi, Peacock, Rani Pink), or use **Match my website**: type the shop's address and Sutra reads its brand colour, font and logo, then builds a palette whose every text colour passes a contrast check. The widget can also wear the colours of whatever page it sits on as it opens (`data-theme="follow"`; open `demo-site/green.html` to see the same assistant turn green). Style touches: a round, pill or logo chat button; a greeting bubble; soft, round or square corners; a woven, bandhani, block-print or ikat background; and a colour band across the header.

![Appearance](demo-shots/app-appearance-1440-dark.png)

**Install.** The three-line snippet, with steps for plain HTML, WordPress, Shopify, Wix and React, and "Send to my developer". The share page `/b/costume-atelier` works without a website and comes with a QR code.

![Install](demo-shots/app-install-1440-dark.png)
![Share page](demo-shots/b-costume-atelier-1440-dark.png)

---

## 3. Make your own (about 1 minute)

Sign up at http://localhost:4800/signup. The welcome wizard asks for a name, takes a document (drop a PDF, Word file, text, spreadsheet or a website address), shows it being read, lets you ask it something in a live preview (by voice too) and hands you the snippet.

![Welcome wizard](demo-shots/app-welcome-1440-dark.png)

---

## 4. Plans and billing (when switched on)

Plans and billing are off by default, so steps 1 to 3 never show them. To see them:

1. **Switch on manual mode.** In `.env`, set `BILLING_MODE=manual` and a sample note such as `BILLING_MANUAL_NOTE=Pay by UPI to shop@upi\nor by bank transfer: account 0000 0000, IFSC SAMP0000001`. Restart the API and the worker (stop `pnpm sutra up` and start it again).
2. **The pricing page.** Open http://localhost:4800/pricing (the landing page now has a Pricing link). Switch the period between Monthly, Quarterly and Annual: every card's price changes, and the line under the switch says how the prices are billed.
3. **The trial.** Sign up at http://localhost:4800/signup and open **Plan and billing** (under Account in the sidebar). It shows the 14-day free trial, the days left and this month's usage.
4. **Send a request.** Under "Choose a plan", pick Growth, monthly, and press **Send request**. The request reaches the admin's inbox: open Mailpit at http://localhost:4814 to read it. The page shows "Request sent on … for Growth, billed monthly." and the payment note from step 1.
5. **Apply it.** Run `pnpm --filter @sutra/api billing set-plan <email> growth monthly` with the email you signed up with. Reload Plan and billing: the plan is Active, with the date it is paid until.
6. **Lead-capture.** Run `pnpm --filter @sutra/api billing set-used <email> 12500` (Growth's 10,000 answers plus 2,500 free), wait 30 seconds, and open the new assistant's share page (`http://localhost:4800/b/<slug>`, from Install). Ask a question: the reply says it cannot answer right now and offers **Leave your question**. Send it, then find it in the Inbox and in Unanswered. The dashboard shows the "taking messages" banner. `billing set-used <email> 0` brings answers back. (The demo site on :4802 embeds the sample assistant, which is never limited, so it cannot show this.)
7. **Paused.** `pnpm --filter @sutra/api billing pause <email>` shows the paused chat on the same share page (no answers, only "Leave your question") and the red banner in the dashboard. `billing resume <email>` ends it.

Set `BILLING_MODE=off` (or remove it) and restart to go back to the demo as it was.

---

## What runs where

Everything runs on this machine. Answers come from small local models: a search model, a re-ranker and a reader that finds the exact words, plus Whisper for server-side speech. No text is sent to an outside AI service. The optional AI plugin is off unless the server is configured for it.

| Address | What |
|---|---|
| http://localhost:4800 | landing page and dashboard |
| http://localhost:4802 | the sample shop with the widget |
| http://localhost:4800/docs | the API reference (OpenAPI) |
| http://localhost:4814 | emails the app sent (Mailpit) |
