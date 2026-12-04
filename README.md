# Outreach: your weekly feature email, done for you

Once a week this app writes one short email about one feature of your platform, using only facts from your own website. You read it and press **Approve**. Then it sends it, carefully and in small batches, only to people who said yes to these emails. Replies come into the app, each with a suggested answer, so you never need your mail app for this work.

It runs on your phone and your computer, and you can also talk to it from Claude: "What happened with this week's email?" or "Show me replies that need an answer".

![Home on a computer: this week's email, the next step, numbers and everything that happened](docs/screenshots/home-desktop-light.png)

## What it does for you

- **Writes the weekly email.** It picks a feature, reads that page on your website, and writes a short, friendly email with one picture and one link. Every sentence must rest on words from your own page, so it never makes things up.
- **Waits for your OK.** Nothing goes out until you, or a person you choose, press Approve. Your OK covers exactly the version you read.
- **Sends safely.** A small first batch, then the rest, and it stops by itself if too many emails bounce or someone complains.
- **Brings the replies to you.** Each reply is labelled (interested, question, wants a call, not interested and so on), summed up in one line, and given a suggested answer you can change. Nothing is sent until you press Send.
- **Keeps people's wishes.** Anyone who unsubscribes, or writes "please remove me", is never emailed again.
- **Shows everything in one place.** Home shows where this week's email stands, your numbers, and a timeline of everything that happened. The bell, and notifications on your phone, tell you when something needs you.

## Start in three steps

You need a computer with Node 22.12 or later. There is nothing to edit first.

1. In this folder, type `npm install`
2. Then type `npm start`
3. Open the address it shows, usually <http://localhost:8787>

The first screen walks you through the setup in a few minutes: your account, your company, your email account, Claude, who approves, when to send, your contacts and your features. You can skip a step and come back to it later in Settings.

Just want to see it first? Choose **Look around with demo data**. It fills the app with an invented costume platform: emails, replies, contacts and numbers. Nothing is really sent. **Remove demo data** clears it again.

![The first screen: set up your company, or look around with demo data](docs/screenshots/setup-welcome-desktop-light.png)

On a server, the same app runs with one command and gets its own https address (see [On a server](#on-a-server) below).

## What you see

<table>
<tr>
<td width="62%"><img src="docs/screenshots/home-desktop-dark.png" alt="Home in the dark theme"></td>
<td><img src="docs/screenshots/home-phone-light.png" alt="Home on a phone, with the tab bar at the bottom" width="260"></td>
</tr>
</table>

**Home.** This week's email from start to finish (feature picked, draft written, waiting for your OK, scheduled, sending, done) with one big button for the next step. Your numbers for this email and the last 30 days: sent, delivered, clicks, replies, interested, unsubscribes and bounces. **Updates**: everything that happened, in plain words, newest first. And a health card that shows how close sending is to the safety limits.

![The Inbox: a reply labelled Interested, with its summary and a suggested answer](docs/screenshots/inbox-desktop-light.png)

**Inbox.** Replies to your emails, nothing else. Filters for "Needs reply", "Interested", "All" and "Done". Open a conversation to read the summary and the suggested answer, change it if you like, and press **Send**. The reply goes from your own email address, in the same conversation in the other person's mail app. **Do not email** and **Mark done** are one tap away. More in [docs/INBOX.md](docs/INBOX.md).

<table>
<tr>
<td width="62%"><img src="docs/screenshots/email-approve-desktop-light.png" alt="One weekly email: preview, facts with their quotes, checks and the Approve button"></td>
<td><img src="docs/screenshots/email-preview-phone-light.png" alt="The email previewed as it looks on a phone" width="260"></td>
</tr>
</table>

**Emails.** Every weekly email with its status and numbers. Open one to see it as it looks on a computer and on a phone, the facts it uses with the words from your page, and the results of the checks. Press **Approve** (approvers only), or **Send a test to me** first. Later you see who got it, who clicked, replied or unsubscribed, and you can pause or resume sending.

![Contacts: the import wizard with the file preview and matched columns](docs/screenshots/contacts-import-desktop-light.png)

**Contacts.** Search, filter ("Can be emailed", "Kept only (no consent)", "Do not email"), add someone, or bring in a spreadsheet (CSV) with a step-by-step import that shows what will happen before anything changes. Only people with a record of their yes are ever emailed.

![Features: Find features on my website, with suggested features and their pictures](docs/screenshots/features-find-desktop-light.png)

**Features.** The parts of your platform the weekly email can be about. **Find features on my website** reads your site and suggests features with their page and pictures. You tick the ones to keep and confirm that you own the pictures or have a licence for them.

![Settings: the email account with presets, Send me a test email and Check the inbox connection](docs/screenshots/settings-email-desktop-light.png)

**Settings.** Your company, your email account (with ready settings for Gmail, Zoho, Microsoft 365, Amazon SES, Hostinger and GoDaddy, each with short "where do I find this" help, **Send me a test email** and **Check the inbox connection**), Claude, the schedule, your team (owner, approvers and viewers), the safety limits, notifications, **Connect to Claude**, connected apps, and **Stop all sending**.

**On your phone.** Open the address on your phone and choose **Add to Home Screen**. The app then opens like any other app, with a tab bar at the bottom, and can send notifications: an email waiting for your OK, an interested reply, sending paused, the weekly report, or a problem reading the inbox.

<table>
<tr>
<td><img src="docs/screenshots/home-phone-dark.png" alt="Home on a phone in the dark theme" width="240"></td>
<td><img src="docs/screenshots/inbox-phone-dark.png" alt="The Inbox on a phone" width="240"></td>
<td><img src="docs/screenshots/connect-to-claude-phone-dark.png" alt="Connect to Claude on a phone" width="240"></td>
</tr>
</table>

Pictures of each screen, on a computer and a phone, in light and dark, are in [docs/screenshots](docs/screenshots). They show the demo data.

## Use it from Claude

You can connect the app to Claude once and then ask it things from Claude on the web, the desktop app or your phone. In Claude: **Customize → Connectors → + Add → Add custom connector**, paste your app's address ending in `/mcp`, sign in, and press **Allow**. The app's **Connect to Claude** page shows the address with a Copy button and the three steps with pictures.

![Connect to Claude: the address with a Copy button and three steps](docs/screenshots/connect-to-claude-desktop-light.png)

Claude can tell you what happened, show replies, draft and (when you say so) send an answer, add a contact who agreed, or pause sending. Approving a weekly email, switching sending back on and changing settings stay in the app. The full guide is in [docs/CONNECT-CLAUDE.md](docs/CONNECT-CLAUDE.md).

## What it needs to go live

Trying it on a laptop needs nothing more. For real emails you need:

1. **A small server with a web address**, for example `outreach.your-company.com`. About ₹1,100 a month. With Docker it is one command, and the https certificate comes by itself. Claude on your phone needs this public address too.
2. **An email account to send from.** Your Google Workspace, Zoho or hosting mailbox works for a small list. For a bigger list, Amazon SES (Mumbai) is cheaper and safer, with your normal mailbox for the replies.
3. **Your sending domain set up**: three small records at your domain provider (SPF, DKIM and DMARC), so Gmail and Outlook trust your emails.
4. **A Claude key** from the Anthropic Console, so Claude writes the drafts and suggested answers. Without one, the app still works: it builds emails from sentences on your page and labels replies with simple rules.
5. **Your contacts who said yes**, with a note of how and when they agreed. Everyone else is kept, but never emailed.
6. **Your feature pages and pictures** you own or have a licence for.
7. **A daily backup** of the data folder.
8. **A lawyer's look** at the footer and the consent wording before the first real send.

Every step is in [docs/SETUP.md](docs/SETUP.md). The consent rules are in [docs/COMPLIANCE.md](docs/COMPLIANCE.md).

## Safety rules

- **A person approves every email.** The approval covers the exact content: if anything changes, the old approval stops working, in the app and in the emailed link. The scheduler, the AI and the Claude tools cannot approve.
- **Consent first.** Only contacts with a consent record ("Can be emailed", Track A) are ever emailed. Everyone else is kept, but the agent never emails them ("Kept only", Track B). See [docs/COMPLIANCE.md](docs/COMPLIANCE.md).
- **The "do not email" list wins.** Unsubscribes, "please remove me" replies, hard bounces, complaints and erase requests go on it at once. The list is checked again right before each email and each reply.
- **Facts only from your own page.** Every claim must rest on a quote from the feature page. The one link is always that page. Pictures come only from those whose rights a person confirmed. Suggested answers to replies use only facts already read from your website.
- **The AI never sees contacts.** No names or addresses go to Claude. The greeting is added when the email is sent. Replies are cleaned of names, addresses, phone numbers and signatures before Claude reads them.
- **Automatic pauses.** If hard bounces reach 2%, the send pauses. If complaints reach 0.1% (for the email, or over 30 days), all sending stops. Bounces and complaints that arrive after the last email still count for 30 days. Only a person can restart, and they must add a note.
- **One email a week at most.** The weekly run drafts only when no other campaign is open, and nobody gets two emails within 7 days.
- **Every email** has a one-click unsubscribe (in the header and as a footer link) and your legal name and postal address. It also says that it is promotional.
- **Everything is logged.** The audit log records who drafted, edited, approved, paused, resumed or replied, and when. Updates shows it in plain words.
- **Kill switch:** **Stop all sending** in the app, `outreach stop-all`, or the button on the admin page. Only the owner can switch sending back on.

## Costs

The plan estimates (section 3.2) for one email a week to every contact, through Amazon SES:

| Contacts | A month, before GST | With 18% GST |
|---|---|---|
| 2,000 | about ₹258 | about ₹304 |
| 10,000 | about ₹578 | about ₹682 |

- These figures assume 60 KB emails and SES pay-as-you-go pricing ($0.10 per 1,000 emails). They include about ₹179 of AI drafting (24 drafts a month with Sonnet 5.5).
- Sending each person one email a fortnight costs less. Sending from your own mailbox costs nothing extra, within your provider's daily limits.
- The server is extra unless you already have one. A 2 GB Lightsail server, for example, costs $12 (about ₹1,116) a month.
- AI costs a few rupees per draft. The plan's estimate is about ₹7 with Sonnet 5.5, and Opus 5.5, the default, costs twice as much per token. Labelling a reply and suggesting an answer costs much less. A run stops if its AI cost passes `LLM_RUN_BUDGET_INR` (₹150 by default). Settings → Claude shows this month's AI cost, and so does the Monday report.

---

# For the technical person

Node 22, TypeScript (strict, ESM), Fastify 5, SQLite through better-sqlite3, zod 4, the Anthropic SDK for Claude, the MCP SDK, imapflow and mailparser for the inbox, and an app in Preact built with esbuild. One process, one SQLite file, no other services.

## On a server

On a small VPS with Docker, point your domain at it, then:

```sh
DOMAIN=outreach.example.com docker compose up -d
docker compose logs app    # shows the one-time setup code
```

Caddy gets and renews the https certificate. Everything the app keeps is in one Docker volume (`data`). `GET /health` answers `{"ok":true}` and the container has a health check. Steps, mailboxes, backups and updating: [docs/SETUP.md](docs/SETUP.md).

From another computer, the first setup asks for a one-time setup code. It is printed when the server starts and kept in `data/setup-code.txt`, until the owner account exists.

## Settings, secrets and the data folder

- `npm start` builds the server and the app when they are missing or older than the code, then runs `outreach serve`.
- Settings are edited in the app and saved in the database. A non-empty environment variable (or a line in `.env`, or the file named by `ENV_FILE`) always wins; the app shows those fields as "Set on the server". The keys are the version 1 environment variable names, so a version 1 `.env` keeps working.
- `TOKEN_SECRET` comes from the environment, or is made once and kept in `data/token-secret` (mode 0600). Saved secrets (the Claude key, mail passwords, the push key) are encrypted with AES-256-GCM under a key derived from it with HKDF, and are never sent back to the browser.
- The data folder (`DATA_DIR`, default `./data`) holds the database, the token secret, the setup code and, in file mode, the outbox of `.eml` files. Back it up as a whole.

## How the weekly email works

1. **Picks a feature.** Every Monday at 10:00 (in `TIMEZONE`, Asia/Kolkata by default; the day and time are in Settings → Schedule), the scheduler picks one live feature with a picture whose rights a person confirmed, and one audience segment. Segments take turns, and a feature does not go to the same segment again within 8 weeks.
2. **Reads the page.** It reads that feature's page on your own site, and only your own site. It collects facts, each with a quote copied word for word from the page.
3. **Writes and checks.** Claude writes a short, letter-style email: 120–180 words, at most one image and one link, to the feature page. Code checks and an AI review then look at it. They check that every claim rests on a quote, and check the word count, size, link, image rights and banned words. A draft that needs fixes is rewritten at most twice. If it still fails, it is blocked, with the reasons.
4. **Asks a person.** The approvers get an email with a preview and a link to an approval page, and see "Waiting for your OK" in the app. Nothing is sent until one of them presses Approve, in the app or on that page. The approval binds the content fingerprint they were shown. The request expires after 72 hours, and so does a draft whose last check is older than that.
5. **Sends in waves.** At the next send slot (Tuesday to Thursday at 11:00), wave 1 goes to 10% of what that day may send, the people who were active most recently first. Two hours later the rest of the day's share follows, but only if hard bounces and complaints are under the limits. Daily caps warm up a new sending account: a bigger list goes on at the next send slot on a later day, and each sending day again starts with a 10% wave and the check.
6. **Reads the replies.** Every 2 minutes the inbox reads new mail over IMAP and keeps only replies to our emails (matched by `In-Reply-To` and `References` against the Message-IDs we stored), mail from known contacts and bounce reports. See [docs/INBOX.md](docs/INBOX.md).
7. **Learns and reports.** SES (or the mailbox's bounce reports) tells it about bounces and complaints, people unsubscribe with one click, and clicks are counted per person. Every Monday at 09:00 the team gets a report with the results, the limits and the AI cost.

## Commands

The command line still works on its own. In this folder, run a command as `npm run cli -- <command>`. After `npm run build` you can also run `node dist/cli.js <command>`, and `npm link` puts `outreach` on your PATH. Every command takes `--help`. Exit codes: 0 done, 1 failed, 2 wrong usage.

| Command | What it does |
|---|---|
| `serve` | The whole server: the app, the API, Claude's `/mcp` address, the approval, unsubscribe, click and SES webhook pages, and the scheduler |
| `reset-password --email <email>` | Sets a new password for an account and prints it. For when nobody can receive email yet |
| `demo [--remove]` | Loads the demo data (nothing is really sent), or removes exactly that data |
| `init` | Creates `.env` with a random `TOKEN_SECRET`, the database, and `config/features.yaml` from the example (never overwrites a file). Not needed for the app |
| `check` | Shows the settings without secrets, and checks the features, the mail mode, SPF and DMARC |
| `contacts import <file.csv> [--segment <id>] [--dry-run]` | Imports contacts. Rows with consent can be emailed; the rest are kept, never emailed; rows on the "do not email" list are not imported |
| `contacts stats` | Counts per segment: contacts, consent, the "do not email" list |
| `contacts erase <email> --yes` | An erase request: deletes the contact and consent records, and keeps only a hash on the "do not email" list |
| `suppress <email> [--reason manual\|remove_me_reply] [--note <text>]` | Adds an address to the "do not email" list |
| `unsuppress <email> --note <why>` | Removes an address added by mistake. A withdrawn consent stays withdrawn |
| `features list` | The features, when each last went to each segment, and the next pick |
| `features discover` | Pages in your sitemap that no feature uses yet |
| `draft [--feature <id>] [--segment <id>] [--no-approval]` | Drafts an email now and, unless `--no-approval`, asks the approvers |
| `show <id> [--html <file>]` | A campaign's wording, QA result, facts and claim map; `--html` saves the email as a reader sees it |
| `edit <id> [--subject …] [--preheader …] [--paragraph1\|2\|3 …] [--link-text …] [--image <id\|none>] [--image-alt …]` | Changes a draft and checks it again. A pending campaign goes back to draft |
| `test-send <id> [--to <email>]` | Sends the email, marked [Test], to the approvers and `TEST_EMAILS` only |
| `request-approval <id>` | Emails the approvers a preview and the approval link |
| `approve <id> --by <approver email> [--hash <fingerprint>] [--note …]` | Without `--hash`: shows the whole email, the recipients and its fingerprint, and approves nothing. With the fingerprint shown: approves exactly that text |
| `reject <id> --by <name or email> --note <why>` | Rejects a draft or a pending campaign |
| `pause <id> --reason <text>` / `resume <id> --note <text>` | Pauses or resumes one campaign |
| `cancel <id> --note <why>` | Cancels a campaign that has not finished |
| `stop-all --reason <text>` / `resume-all --note <text>` | The kill switch, and the way back after it or after an automatic stop |
| `worker [--once]` | The send worker: every minute, or one pass with `--once` |
| `report [--send]` | Shows the weekly report; `--send` emails it to `REPORT_EMAILS` |
| `status [<id>]` | The sending switch, campaigns and audience, or one campaign in detail |

`npm run serve` runs `serve` from source. `npm start` builds when needed and runs the built version. `npm run mcp` starts the local stdio MCP server from source.

### The command line without the app, without AI and without real email

You can still run everything from a terminal, as in version 1:

1. `npm install`, then `npm run cli -- init`, which writes `.env` with a random `TOKEN_SECRET`.
2. In `.env`, set `LLM_PROVIDER=offline` (no AI), keep `MAIL_TRANSPORT=file` (every email becomes an `.eml` file in `data/outbox`), and set `SITE_URL` and `APPROVER_EMAILS`. For a quick trial add `SEND_SLOTS_CRON=* * * * *` and `WAVE_GAP_MINUTES=0`.
3. Point the live features in `config/features.yaml` at real pages and pictures on your site (it is imported into the database once), then `npm run cli -- check`.
4. `npm run cli -- contacts import examples/contacts.example.csv --dry-run`, then without `--dry-run`. Of its 9 rows, 4 can be emailed, 4 are kept only and one bad address is skipped.
5. `npm run cli -- draft`. The approval request lands in `data/outbox`.
6. `npm run serve` in a second terminal, open the newest `.eml` file and press **Approve** on the approval page. Or approve from the terminal: `approve 1 --by you@your-company.com` prints the email and its fingerprint, then `--hash <fingerprint>` approves exactly that text.
7. `npm run cli -- worker --once` and `npm run cli -- status 1`.

## Project layout

```text
src/
  cli.ts            the outreach command
  mcp.ts            MCP server over stdio, for local use
  runtime.ts        the store and the effective settings, rebuilt when a setting is saved
  scheduler.ts      weekly draft, Monday report, send tick, approval expiry, extra jobs
  approval.ts       approval requests, approve, reject, expiry
  auth/             accounts, scrypt passwords, sessions, CSRF, sign-in limits
  settings/         setting keys, saved settings, encrypted secrets, first run
  setup/            the setup wizard's steps and the mail presets
  oauth/            OAuth 2.1 for Claude: registration, authorize, token, metadata, bearer check
  mcp/              the MCP tools and the Streamable HTTP endpoint at /mcp
  inbox/            the Mailbox interface, IMAP, matching, threads, labels, answers, bounces
  updates/          one updates timeline, fed by the audit log
  push/             Web Push with our own VAPID signing
  home/             the overview: this week, numbers, health
  features/         finding features on your site, feature views
  contacts/         CSV import with the consent rules, mapping, export, history
  demo/             the demo data and its removal
  jobs/             inbox fetch, push and daily summary jobs
  db/               SQLite schema and the Store (all reads and writes)
  email/            the letter-style HTML and plain-text email
  llm/              Claude client, prices, run budget, prompts
  pipeline/         facts, writer, QA, and the run that ties them together
  send/             mail transports and the send worker
  site/             a safe reader for your own site
  web/              the server, the JSON API, the app, and the version 1 pages
  webhooks/         SES events through SNS
  util/             crypto, time, URLs, logging
ui/                 the app (Preact and TSX), built by esbuild into dist/ui
scripts/start.mjs   npm start: build when needed, then serve
deploy/Caddyfile    Caddy in front of the app, for Docker
docs/               guides, decisions, architecture and screenshots
test/               tests, fixtures and a fake website
data/               the database, the token secret and the outbox (made at run time; not in git)
```

## Development

```sh
npm test            # all tests
npm run typecheck   # TypeScript, strict, server and app
npm run build       # server to dist/, app to dist/ui
```

## The guides

- [docs/SETUP.md](docs/SETUP.md): a server, your domain, https, mailboxes per provider, Amazon SES, backups and the first-send checklist.
- [docs/CONNECT-CLAUDE.md](docs/CONNECT-CLAUDE.md): Claude on the web, desktop and phone, Claude Code, and the local stdio server.
- [docs/INBOX.md](docs/INBOX.md): how replies are read, labelled and answered.
- [docs/COMPLIANCE.md](docs/COMPLIANCE.md): consent, unsubscribes, the "do not email" list and the safe limits.
- [docs/MCP.md](docs/MCP.md): the Claude tools and how the connection is secured.
- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md): how the parts fit together.
- [docs/DECISIONS.md](docs/DECISIONS.md): why it is built this way.
- [CHANGELOG.md](CHANGELOG.md): what changed in each version.
