# Decisions

Why the agent is built the way it is. Each entry gives what we chose, the reasons, the price of that choice, and how to change it later.

## 1. SQLite, not Postgres

**Choice.** One SQLite file (`data/outreach.db`) through better-sqlite3. It runs in WAL mode with a 5-second busy timeout.

**Why.**

- The agent runs on one server and sends at most one campaign a week, to at most a few tens of thousands of contacts.
- The web server, the scheduler, the CLI and the MCP server all share the file safely.
- There is no database server to run, patch or pay for.
- A backup is one command (see [SETUP.md](SETUP.md)).
- Tests use an in-memory database (`DATABASE_PATH=:memory:`).

**Price.**

- Everything must run on the machine that holds the file. That includes the MCP server, so it loads the same `.env` and opens the whole database; [MCP.md](MCP.md) explains how to keep a client away from those files.
- Other systems, such as the platform's super-admin panel, cannot query it over the network.
- The plan (3.4) puts these tables in Postgres beside the platform.

**How to move to Postgres.**

1. Everything that touches the database is in `src/db/schema.ts` and `src/db/store.ts`, apart from one query for the AI cost in `src/report.ts`. The rest of the code calls `Store` methods.
2. Port the schema:
   - `INTEGER PRIMARY KEY` becomes an identity column;
   - the ISO-string timestamps become `timestamptz`;
   - the JSON text columns (`topics`, facts, QA) become `jsonb`;
   - the `CHECK` constraints carry over as they are.
3. Write a Postgres `Store` with the same methods:
   - better-sqlite3 is synchronous and a Postgres client is not, so callers gain an `await`. This is a mechanical change.
   - `store.tx` becomes a transaction.
   - `store.transition` stays a compare-and-set (`UPDATE … WHERE status IN (…)`).
   - The `meta` rows (the send lease, the "stop all" switch) can stay as rows.
4. Copy the data table by table (`sqlite3 … .mode csv`, then `COPY`), keeping the ids. The ids are inside signed links already sent.
5. Run the test suite against the new `Store`.

## 2. A fixed pipeline, plus MCP

**Choice.** The weekly job is plain code. It makes three narrow Claude calls (facts, writing, review), each with a JSON schema, and at most two rewrites. For people who want to work with Claude directly, an MCP server offers the same core as tools.

**Why.**

- The job is the same every week. A fixed pipeline is predictable, cheap and testable: the tests drive it with a scripted fake model.
- Every call is recorded with its tokens, cost, input and output, and each run has a budget.
- Invalid output is retried once, then the step fails with a plain message.
- **The safety does not rest on the model's behaviour.** The plan (3.4) suggested an Agent SDK agent whose tool calls are allowed or denied one by one. Here the code paths to contacts, approval and sending simply do not exist for the AI.
- **MCP meets the plan's wish to connect Claude to the outreach server** (3.3), for questions such as "how did last week's email do?". It goes through the same checks: `save_draft` reads the page again and checks every quote, QA decides, and a person approves on the page. A feature cannot go to the same group again within `REPEAT_GAP_WEEKS` through MCP, and without an AI model on the server a client's draft must rest every sentence on a checked quote.

**Price.**

- The pipeline cannot explore: it reads one page, by design.
- Anything new, such as reading two pages for one email, is a code change.

## 3. Our own one-click unsubscribe, not SES subscription management

**Choice.** Each email gets a signed link `/u/<token>` on our server:

- a POST unsubscribes at once (RFC 8058 one-click);
- a GET shows a page with one button.

The plan (4.5) suggested SES subscription management instead, where SES adds the headers and hosts the page.

**Why.**

- **One list.** Our "do not email" list changes in the same request, so no sync job copies SES unsubscribes into it, and none can lag or fail. The list covers every channel we control.
- **Any provider.** It works with any SMTP service, and in file mode for offline trials.
- **We control the page.** Opening the page never unsubscribes, so mail scanners cannot unsubscribe people, while the one-click POST acts at once. The address is masked, and there is no login.

**Price.**

- The server must be reachable over HTTPS for unsubscribes to work. While it is down, people can still reply, and "remove me" replies are handled by hand.
- There is no "change topics" page yet.
- `TOKEN_SECRET` and the host in `PUBLIC_BASE_URL` must never change after the first send.

**How to change.** Send with SES list-management options, then import SES unsubscribe events into our list before every send.

## 4. SMTP, not the SES API

**Choice.** nodemailer over SMTP (two pooled connections) to SES's endpoint in ap-south-1.

**Why.**

- No AWS SDK, and no AWS keys in the app: only SMTP credentials.
- Any SMTP provider works, so a move away from SES is a settings change.
- The same `Transport` interface has a file transport (`.eml` files for trials) and an in-memory one (tests).
- What we need from SES works over SMTP. The configuration set is chosen with the `X-SES-CONFIGURATION-SET` header, and SES signs with Easy DKIM.

**Price.**

- SES events are matched to a send by our `Message-ID` header (SES reports it in `mail.commonHeaders`). If that header is missing, the event goes to the latest email we sent to that address. With one recipient per email and one email a week, that is almost always the same send.
- SMTP is slower per message than the API, which does not matter at `SEND_RATE_PER_SECOND=5`.

**How to change.** Implement the `Transport` interface in `src/send/transport.ts` with SES's `SendEmail` call (raw content), and return the SES message id. The webhook already matches on `mail.messageId` as well.

## 5. No open tracking

**Choice.** No tracking pixel and no image proxy. Images load straight from your site.

**Why.** Open counts are unreliable (plan 8.1). Apple Mail Privacy Protection loads images for the reader, and Outlook blocks them by default. A pixel would also process personal data for numbers we would not trust. We judge an email by its clicks, replies and sign-ups instead.

## 6. Click counting per recipient

**Choice.** Each recipient gets their own signed link, `/c/<token>`, which holds the campaign and the contact. A click is counted once per person per campaign, then answered with a 302 to the feature page with UTM tags.

**Why.**

- Clicks are the main signal (plan 8.1), and per-person counting gives unique clicks.
- The draft notice in plan 5.3 tells people that clicks are counted.
- The link can only lead to the campaign's own stored page, so it can never become an open redirect.

**Price.**

- Security scanners that follow links can add clicks, so treat the counts as a guide.
- Previews and test sends link straight to the page and count nothing.

## 7. An offline mode

**Choice.**

- `LLM_PROVIDER=offline`:
  - facts are whole sentences copied from the page, after dropping headings glued to their front;
  - the email is a plain template built from those facts;
  - the AI review is skipped, and the code checks still run.
- `MAIL_TRANSPORT=file` writes `.eml` files instead of sending.

**Why.** It lets you try the whole flow without keys or cost. Tests run without the network. And it is a fallback if the API is down: a plainer email can still go out after a person approves it.

**Price.** Offline emails read plainly, and without the AI review, QA catches less. The QA result says so (`facts_note`, `writer_note`), and the approver must read carefully. The approval page and `outreach approve` also say who wrote a draft that no AI reviewed. A draft an MCP client wrote for a server without an AI model gets stricter code checks instead: every sentence of its paragraphs must be in the claim map, resting on a fact whose quote was found on the page.

## 8. Claude Opus 5.5 at medium effort, by default

**Choice.** `LLM_MODEL=claude-opus-5-5` and `LLM_EFFORT=medium`. The review uses the same model unless `LLM_QA_MODEL` is set.

**Why.**

- The hard part is judgement: finding checkable facts on a page, and catching claims the quotes do not support.
- With a handful of drafts a month, the larger model still costs little.
- Medium effort keeps the model's thinking, which is billed as output, in proportion.

**Switching to Sonnet.** The plan (3.4) costed Sonnet 5.5. Set `LLM_MODEL=claude-sonnet-5-5` to halve the price per token: $2 / $10 per million input / output tokens, against $4 / $20 for Opus 5.5. You can keep `LLM_QA_MODEL=claude-opus-5-5`, so a second, larger model checks the first one's work.

**Either way:**

- `LLM_RUN_BUDGET_INR` stops any run that costs more.
- Every call's tokens and cost are recorded.
- The Monday report shows the week's AI cost.

## 9. Approval by a button behind a signed link, without accounts

**Choice.** Each approver gets their own signed link.

- The link is tied to the campaign, to the approver and to a fingerprint of the exact content.
- It expires with the request (72 hours). A draft that waits longer than that after its last check expires too, because the page it quotes may have changed.
- Opening it only shows the page. Approving takes a button press (a POST).
- From the terminal, `outreach approve` first prints the whole email and its fingerprint, and approves only when that fingerprint is passed back with `--hash`.

The admin page uses one password over HTTPS. The plan (3.4) puts approval behind a login in the super-admin panel.

**Why.**

- A self-hosted tool should not need a user system.
- Scanners that open links cannot approve.
- An edit after the link was made stops the link from working.
- Every approval is in the audit log with the approver's address and the content fingerprint.

**Price.**

- Anyone who gets hold of an approver's email can approve as that approver, so do not forward approval emails.
- When the platform's super-admin panel exists, the approval page can move behind its login, calling the same `approveCampaign`.

**Version 2.** The app adds accounts (entry 12). An approver can now also approve inside the app, under the same rule: the approval binds the content fingerprint of the version the page showed them, and fails if the draft changed since. The signed link keeps working for one-tap approval from the email.

## 10. Version 2: settings in the database, the environment still wins

**Decision.** Settings are edited in the app and saved in the database. A non-empty environment variable always wins over a saved setting.

**Why.**

- The owner should never edit a file. `npm start` and a browser must be enough.
- Servers set things like `PUBLIC_BASE_URL` and `TRUST_PROXY` in their environment, and people who run the server need to know nobody can change those from the app.
- Version 1 installs keep working: their `.env` sets everything, so nothing changes for them.

**Price.** Two places can hold a value. The app shows server-set fields as read-only, with "Set on the server", so it is always clear which one counts.

## 11. Secrets encrypted with a key from TOKEN_SECRET

**Decision.** The Claude key and mail passwords are saved with AES-256-GCM, using a key derived from `TOKEN_SECRET` with HKDF. They are never sent back to the browser.

**Why.** A copy of the database alone (a backup, a laptop) reveals no passwords. The setting's name is bound into the encryption, so a value cannot be swapped between settings.

**Price.** Losing `TOKEN_SECRET` (the `token-secret` file in the data folder) means typing the saved passwords and key again. Back up the data folder as a whole.

## 12. Our own sessions and CSRF tokens, no extra packages

**Decision.** Sessions are random ids in an HttpOnly cookie, stored as hashes. CSRF tokens are an HMAC of the session. Passwords use scrypt from `node:crypto`.

**Why.** Two cookies and one header do not need a framework plugin, and `node:crypto` has everything. Fewer packages, fewer surprises.

**Price.** Rate limits live in memory, so a restart clears them. For one small server that is fine.

## 13. One updates table, fed by the audit log

**Decision.** Every audit entry is turned into an update inside `Store.audit()`. The timeline, the bell, push and the daily summary all read the same table.

**Why.** Actions come from the command line, the scheduler, Claude and the app. Hooking the one place they all write means nothing is missed, and no part has to remember to announce itself.

**Price.** Update titles are written when the event happens, so renaming an email later does not change old updates. That is how a timeline should read anyway.

## 14. The app is served by the same server, built with Preact and esbuild

**Decision.** The app is a single page in Preact and TSX, bundled by esbuild into `dist/ui` and served at `/` by the same Fastify server. No CDN, and a strict Content Security Policy (`default-src 'self'`). `npm start` builds it when it is missing or older than the code.

**Why.**

- One process and one address: nothing else to install, start or keep in step.
- Preact is small, so the app opens fast on a phone over mobile data. esbuild is a dev dependency only, and builds the app quickly on the server itself.
- Everything comes from our own server, so the browser can refuse any script from elsewhere. That matters on pages that show text from incoming emails.
- A web app installed to the home screen gives the owner an app icon and notifications without an app store.

**Price.** We keep our own small router and components instead of a large UI kit. The app works only with the server running, which is always true here.

## 15. The inbox reads the sending mailbox over IMAP, and only reads

**Decision.** The app connects to the mailbox the emails are sent from (with Amazon SES, the reply-to mailbox) over IMAP, every 2 minutes and on "Check now". It never marks mail as read, moves or deletes it. It keeps only replies to our emails, mail from known contacts and bounce reports, and ignores everything else.

**Why.**

- The owner should never need their mail app for this work, and the replies arrive in that mailbox anyway.
- IMAP works with every provider he might use (Google Workspace, Zoho, his host), with no app to approve at Google or Microsoft.
- Read-only means his mail app shows everything as before, and the app can never lose a message.
- Keeping only mail about this work means other customers' mail never enters the database.

**Price.** It needs a mailbox password or app password. Microsoft 365 often blocks password sign-in for IMAP, so the setup says so and suggests another option or the IT person. Replies show within about 2 minutes, not instantly.

## 16. Replies are matched by a Message-ID we choose

**Decision.** Every email we send carries a Message-ID we chose and stored. A reply is linked to the email and the person through its `In-Reply-To` and `References` headers. Mail from a known contact without those headers is kept too.

**Why.** It is exact. Matching on subjects or names guesses, and a wrong guess could show one person's reply under another's name or send an answer to the wrong person.

**Price.** A reply from a mail app that drops those headers, sent from an address that is not a contact, is not kept. That is rare, and safer than guessing.

## 17. Claude suggests answers, a person sends them

**Decision.** For each reply, Claude gives a label, a one-line summary and a suggested answer. The answer may only use facts already read from the company's website. Code then checks that every link and every bare web address points to the company's site, that no outside email address or phone number appears, and that every number, price or date appears in a fact used; if not, a simple safe answer is used instead. Nothing is sent until a person presses Send (or tells Claude to send, with `confirm: true`). A stop request ("remove me", "unsubscribe") is acted on at once. Code checks for those words too; with Claude on, both must agree before someone is stopped for good, and a disagreement waits for a person, marked "May be asking to stop emails".

**Why.** A wrong price or a made-up promise in a reply costs more than the time saved. The same rule as the weekly email applies: facts only from our own pages, and a person decides. Stop requests are the exception, because waiting to honour them is the risk.

**Price.** Answers to unusual questions are often "I'll check and come back to you", and need a person to finish them.

## 18. Incoming email is never trusted

**Decision.** Incoming emails show as plain text. "Show original formatting" opens a sanitised copy in a sandboxed frame with no scripts, and pictures from the internet stay blocked until "Show images". Before Claude reads a reply, names, addresses, phone numbers, quoted earlier emails and signatures are removed. Text from emails reaches Claude marked as untrusted.

**Why.** Anyone can send an email. A message must not be able to run code in the app, tell the sender that it was opened, show contacts' details to the AI, or give Claude instructions.

**Price.** Some emails look plainer than in a mail app until you press "Show original formatting".

## 19. Our own OAuth 2.1 server for the Claude connector

**Decision.** `/mcp` is protected by an OAuth 2.1 authorisation server inside the app: dynamic client registration, authorisation code with PKCE (S256 only), exact redirect address matching, opaque access tokens for 1 hour and rotating refresh tokens for 30 days, all stored as hashes. People sign in with their app account and press Allow. Settings → Connected apps removes a connection at once.

**Why.**

- Claude's custom connectors expect exactly this: discovery through the metadata documents, registration, then sign-in in the browser. With it, connecting is "paste the address, sign in, Allow", on the web, desktop and phone.
- The connection carries the person's own role, so a viewer's Claude can only read, and switching a person off ends their Claude too.
- No outside identity service: nothing more to sign up for or pay, and no other company sees who uses it.

**Price.** It is security code we own. It follows the RFCs closely, refuses anything it does not need (plain PKCE, implicit flow, loose redirect matching), and a test runs the whole flow with the MCP SDK's own client and OAuth provider.

## 20. Claude's tools never approve, resume or change settings

**Decision.** The tools can read, draft, start a weekly draft, send a reply inside an existing conversation (with `confirm: true`, rate-limited, never to Do not email), add a contact only with a consent record, pause and stop. Approving a weekly email, switching sending back on and changing settings stay in the app. `get_email` returns the approval link, not an approval.

**Why.** An approval binds the exact content a person read. A chat summary of an email is not the email. Resuming after an automatic pause needs a person to look at why it paused and write a note. Stopping, on the other hand, should be easy from anywhere.

**Price.** One tap in the app for those actions, which is the point.

## 21. Web Push without a payload, signed with node:crypto

**Decision.** Notifications to installed apps use Web Push with an empty message. The VAPID token is signed with ES256 from `node:crypto`. When a push arrives, the service worker asks our server for the newest updates and shows them.

**Why.** No web-push package and no third-party notification service. With no payload there is no message encryption to get right, and no text about contacts or emails passes through the browser makers' push servers.

**Price.** One extra request per notification. On an iPhone, notifications need the app added to the home screen first.

## 22. Demo data lives in the same database, marked and removable

**Decision.** "Look around with demo data" (and `outreach demo`) fills the real database with an invented costume platform and records every row it made. A banner says "Demo data". "Remove demo data" deletes exactly those rows and opens the setup at the company step. In demo mode every email goes to a file instead of being sent, and background jobs that would reach the outside skip. It refuses to load over real contacts.

**Why.** The owner can see every screen with believable numbers before setting anything up, on the same code they will really use. Offline mode with the file transport is enough.

**Price.** The seeder and its removal must keep up with every new table. A test checks that removal takes away exactly the demo rows.

## 23. Docker with Caddy for a server

**Decision.** A Dockerfile and `docker-compose.yml` run the app behind Caddy, which gets and renews the https certificate for the domain by itself. One volume holds all the app's data. The app has no port of its own on the internet.

**Why.** A server with https is needed for Claude on the phone and for notifications, and this makes it one command for whoever sets it up. One volume makes backups simple.

**Price.** The server needs Docker. The PM2 and nginx path in [SETUP.md](SETUP.md) still works for anyone who prefers it.
