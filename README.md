# emailagent

A small, self-hosted agent for one company's feature emails. Once a week it drafts one email about one feature of your product, using only facts it can quote from your own website. A person approves it. Then it sends the email in safe waves, only to people who said yes to these emails.

It runs on one small server with Node 22 and SQLite. It sends through Amazon SES (or any SMTP service), and Claude writes the drafts through the Anthropic API. Two settings switch both off, so you can try it on a laptop without AI and without sending real email.

## Start in three steps

You need Node 22.12 or later. Nothing to edit first.

```sh
npm install
npm start
```

Then open the address it prints, usually <http://localhost:8787>. The first screen sets up your company in a few minutes: your account, your website, your email account, Claude, who approves and when to send. You can skip any step and come back later. To look around first, choose **Look around with demo data**: an invented costume company with emails, replies and numbers, and nothing is really sent. **Remove demo data** clears it again.

`npm start` builds the server and the app the first time, and again after you get a new version (run `npm install` first if it asks). It keeps everything in the `data` folder: the database, a secret key it makes for itself, and emails saved as files while you try it out.

From another computer the app asks for a one-time setup code. It is printed when the server starts, and kept in `data/setup-code.txt`.

### What you see in the app

- **Home**: this week's email from start to finish (feature picked, draft written, waiting for your OK, scheduled, sending, done) with one big button for the next step; your numbers for this email and the last 30 days; everything that happened, newest first; and the health of sending, with the "Stop all sending" switch.
- **Inbox**: replies to your emails, each labelled (interested, question, wants a call, ...) with a suggested answer you can edit. Nothing is sent until you press Send.
- **Emails**: every weekly email. Open one to read it as it looks on a computer and a phone, see the facts it uses with their quotes, and approve it. Your OK covers exactly the version you read.
- **Contacts**, **Features** and **Settings**, and **Connect to Claude** to use the app from Claude.
- The bell shows what is new. Installed on a phone (Add to Home Screen), the app can also send notifications.

Pictures of each screen, on a computer and a phone, in light and dark, are in [docs/screenshots](docs/screenshots). They show the demo data.

### On a server with Docker

On a small server with Docker, point your domain at it, then:

```sh
DOMAIN=outreach.example.com docker compose up -d
docker compose logs app    # shows the one-time setup code
```

Caddy gets the https certificate by itself. Everything lives in one Docker volume. See [docs/SETUP.md](docs/SETUP.md) for the steps, backups and updating.

The rest of this page describes the command line, which still works on its own. Settings in a `.env` file or the server's environment always win over settings made in the app.

## What it does

1. **Picks a feature.** Every Monday at 10:00 (in `TIMEZONE`, Asia/Kolkata by default), the scheduler inside `outreach serve` picks one live feature with an approved image from `config/features.yaml`, and one audience segment. Segments take turns, and a feature does not go to the same segment again within 8 weeks.
2. **Reads the page.** It reads that feature's page on your own site, and only your own site. It collects facts, each with a quote copied word for word from the page.
3. **Writes and checks.** Claude writes a short, letter-style email: 120–180 words, at most one image and one link, to the feature page. Code checks and an AI review then look at it. They check that every claim rests on a quote, and check the word count, size, link, image rights and banned words. A draft that needs fixes is rewritten at most twice. If it still fails, it is blocked, with the reasons.
4. **Asks a person.** The approvers get an email with a preview and a link to an approval page. Nothing is sent until one of them presses Approve on that page. The request expires after 72 hours, and so does a draft whose last check is older than that.
5. **Sends in waves.** At the next send slot (Tuesday to Thursday at 11:00), wave 1 goes to 10% of what that day may send, the people who were active most recently first. Two hours later the rest of the day's share follows, but only if hard bounces and complaints are under the limits. Daily caps warm up a new sending account: a bigger list goes on at the next send slot on a later day, and each sending day again starts with a 10% wave and the check.
6. **Learns and reports.** SES reports bounces and complaints, people unsubscribe with one click, and clicks are counted per person. Every Monday at 09:00 the team gets a report with the results, the limits and the AI cost.

## Safety rules

- **A person approves every email.** The approval covers the exact content: if anything changes, the old approval link stops working. The scheduler, the AI and the MCP tools cannot approve.
- **Consent first.** Only contacts with a consent record (Track A) are ever emailed. Everyone else is kept, but the agent never emails them (Track B). See [docs/COMPLIANCE.md](docs/COMPLIANCE.md).
- **The "do not email" list wins.** Unsubscribes, hard bounces, complaints and erase requests go on it at once. The list is checked again right before each email.
- **Facts only from your own page.** Every claim must rest on a quote from the feature page. The one link is always that page. Images come only from the cleared list in `features.yaml`.
- **The AI never sees contacts.** No names or addresses go to Claude. The greeting is added when the email is sent.
- **Automatic pauses.** If hard bounces reach 2%, the send pauses. If complaints reach 0.1% (for the email, or over 30 days), all sending stops. Bounces and complaints that arrive after the last email still count for 30 days. Only a person can restart, and they must add a note.
- **One email a week at most.** The weekly run drafts only when no other campaign is open, and nobody gets two emails within 7 days.
- **Every email** has a one-click unsubscribe (in the header and as a footer link) and your legal name and postal address. It also says that it is promotional.
- **Everything is logged.** The audit log records who drafted, edited, approved, paused or resumed what, and when.
- **Kill switch:** `outreach stop-all`, or the "Stop all sending" button on the admin page.

## Quick start: try it without AI or real email

You need Node 22.12 or later, and a public page or two on your own website that describe a feature.

1. Install, then create your settings and the database:

   ```sh
   npm install
   npm run cli -- init
   ```

   `init` writes `.env` from `.env.example`, with a random `TOKEN_SECRET`, creates `data/outreach.db`, and copies the example feature list to `config/features.yaml`. It never overwrites a file that is already there.

2. Edit `.env`. For a trial, change these lines:

   ```ini
   LLM_PROVIDER=offline
   SITE_URL=https://www.your-site.com
   APPROVER_EMAILS=you@your-company.com
   SEND_SLOTS_CRON=* * * * *
   WAVE_GAP_MINUTES=0
   ```

   - `LLM_PROVIDER=offline` builds the email from sentences copied from your page, with no AI.
   - `MAIL_TRANSPORT=file` is already the default. Every email becomes an `.eml` file in `data/outbox`, and nothing is really sent.
   - The last two lines are only for the trial. They make a send slot every minute and remove the wait between the two waves.
   - The platform name, legal name and postal address go in the footer; the example values are fine for a trial.

3. Make the feature list in `config/features.yaml` yours. Point each live feature's `url` at a real public page on your site, and each image `url` at a real image file. A feature is only picked when it has at least one approved image (owned or licensed, not AI-made). The example's www.example.com pages do not exist, so a draft about them stops with a read error. Then check everything:

   ```sh
   npm run cli -- check
   npm run cli -- features list
   ```

4. Import the example contacts. Try a dry run first:

   ```sh
   npm run cli -- contacts import examples/contacts.example.csv --dry-run
   npm run cli -- contacts import examples/contacts.example.csv
   ```

   The file has 9 rows. 4 have a consent record (Track A) and can be emailed. 4 are kept but never emailed (Track B). One with a bad address is skipped.

5. Draft this week's email:

   ```sh
   npm run cli -- draft
   ```

   It picks a feature, reads its page, writes the email and checks it. If the draft passes, the approval request is written to `data/outbox` as an `.eml` file. If it is blocked, `npm run cli -- show 1` says why.

6. Approve it. The approval page is served by the web server, so start it in a second terminal:

   ```sh
   npm run serve
   ```

   Open the newest `.eml` file in `data/outbox` with your mail app (double-click it) and click the approval link. The page shows the email at desktop and phone width, the QA result and the facts with their quotes. Press **Approve**. You can also approve from the terminal. `npm run cli -- approve 1 --by you@your-company.com` prints the whole email and its fingerprint and approves nothing; run it again with `--hash <fingerprint>` to approve exactly that text.

7. Send it, once the minute shown as the send time has begun:

   ```sh
   npm run cli -- worker --once
   npm run cli -- status 1
   ```

   The emails appear in `data/outbox` as `.eml` files. While `npm run serve` is running, its scheduler does the same pass every minute, so they may already be there.

## Going live

Before the first real send you need:

- a sending subdomain with SPF, DKIM and DMARC;
- Amazon SES in Mumbai with production access, and bounce and complaint events wired to the server;
- the server on a small VPS behind nginx with HTTPS, running under PM2;
- backups of `data/outreach.db`;
- Claude credentials;
- the first-send checklist, done.

Every step is in [docs/SETUP.md](docs/SETUP.md). Read [docs/COMPLIANCE.md](docs/COMPLIANCE.md) as well, and have a lawyer check section 5 of the plan before the first send.

To prepare drafts from Claude Desktop or Claude Code, see [docs/MCP.md](docs/MCP.md).

## Commands

In this folder, run a command as `npm run cli -- <command>`. After `npm run build` you can also run `node dist/cli.js <command>`, and `npm link` puts `outreach` on your PATH. Every command takes `--help`. Exit codes: 0 done, 1 failed, 2 wrong usage.

| Command | What it does |
|---|---|
| `init` | Creates `.env` with a random `TOKEN_SECRET`, the database, and `config/features.yaml` from the example (never overwrites a file) |
| `check` | Shows the settings without secrets, and checks the features file, the mail mode, SPF and DMARC |
| `contacts import <file.csv> [--segment <id>] [--dry-run]` | Imports contacts. Track A rows can be emailed; Track B rows are kept, never emailed; rows on the "do not email" list are not imported |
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
| `serve` | The web server (approval, unsubscribe, clicks, SES webhook, admin page) and the scheduler |

`npm run serve` is the same as `serve`, and `npm start` runs the built version (`node dist/cli.js serve`). `npm run mcp` starts the MCP server from source.

## Costs

The plan estimates (section 3.2) for one email a week to every contact, through SES:

| Contacts | A month, before GST | With 18% GST |
|---|---|---|
| 2,000 | about ₹258 | about ₹304 |
| 10,000 | about ₹578 | about ₹682 |

- These figures assume 60 KB emails and SES pay-as-you-go pricing ($0.10 per 1,000 emails). They include about ₹179 of AI drafting (24 drafts a month with Sonnet 5.5).
- Sending each person one email a fortnight costs less.
- The server is extra unless you already have one. A 2 GB Lightsail server, for example, costs $12 (about ₹1,116) a month.
- AI costs a few rupees per draft. The plan's estimate is about ₹7 with Sonnet 5.5, and Opus 5.5, the default, costs twice as much per token. A run stops if its AI cost passes `LLM_RUN_BUDGET_INR` (₹150 by default). The Monday report shows what the AI really cost.

## Project layout

```text
src/
  cli.ts            the outreach command
  mcp.ts            MCP server (stdio) for Claude Desktop and Claude Code
  scheduler.ts      weekly draft, Monday report, send tick, approval expiry
  config.ts         settings from .env
  features.ts       features.yaml, image rights, the weekly pick
  approval.ts       approval requests, approve, reject, expiry
  links.ts          signed unsubscribe and click links
  report.ts         the Monday report
  notify.ts         alerts to the team
  contacts/         CSV import with the consent rules
  db/               SQLite schema and the Store (all reads and writes)
  email/            the letter-style HTML and plain-text email
  llm/              Claude client, prices, run budget, prompts
  pipeline/         facts, writer, QA, and the run that ties them together
  send/             mail transports and the send worker
  site/             a safe reader for your own site
  web/              approval, unsubscribe, click, webhook and admin pages
  webhooks/         SES events through SNS
  util/             crypto, time, URLs, logging
config/             features.example.yaml
examples/           contacts.example.csv
docs/               SETUP, MCP, COMPLIANCE, DECISIONS, ARCHITECTURE
test/               tests, fixtures and a fake website
data/               the database and the outbox (made at run time; not in git)
```

## Development

```sh
npm test            # all tests
npm run typecheck   # TypeScript, strict
npm run build       # compiles to dist/
```

How the parts fit together is in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md), and why it is built this way is in [docs/DECISIONS.md](docs/DECISIONS.md).
