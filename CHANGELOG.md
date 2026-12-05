# Changelog

## 2.0.0 (December 2026)

Version 2 puts everything in an app you open in the browser, on a computer or a phone, and lets you work with it from Claude. The weekly pipeline, the waves, the approval rules and every safety rule are unchanged.

### New

- **Start without editing a file.** `npm install`, `npm start`, open the address. The secret key is made once and kept in the data folder. Settings live in the database and are changed in the app; environment variables still win on a server.
- **Setup wizard** on the first run: owner account, company and brand colour, email account, Claude (or "Try without AI for now"), who approves, the schedule, contacts and features.
- **Look around with demo data**: an invented costume platform with 5 features, 60 contacts, a sent email with two waves, an email waiting for approval, 8 labelled replies and a full timeline. **Remove demo data** clears exactly that. Also `outreach demo [--remove]`.
- **Accounts**: owner, approver and viewer, with email and password. Approvers approve inside the app, bound to the exact version they were shown. The emailed approval link still works. `outreach reset-password` for when nobody can receive email yet.
- **The app**: Home with this week's steps and the one next action, the numbers and a health card; Updates, a plain-language timeline; Inbox; Emails with computer and phone previews, facts, checks, Approve, Send a test to me, recipients and waves; Contacts with a CSV import wizard and export; Features; Settings. Light and dark, works from 360 px wide, installable on a phone's home screen.
- **Inbox**: reads the sending mailbox over IMAP every 2 minutes and on "Check now", and keeps only replies to our emails, mail from known contacts and bounce reports. Each reply gets a label, a one-line summary and a suggested answer from your website's facts only. Replies go out threaded, from the same mailbox. "Please remove me" replies go on Do not email at once; hard bounces read from the mailbox count towards the automatic pause.
- **Email account presets** for Gmail and Google Workspace, Zoho Mail, Microsoft 365, Amazon SES, Hostinger, GoDaddy and any other SMTP and IMAP server, each with help, a test email and an inbox check.
- **Features in the app** instead of `config/features.yaml` (imported once if present), with picture rights confirmed by a person, and **Find features on my website**.
- **Connect to Claude**: a remote MCP server at `/mcp` with OAuth 2.1, so the app works as a custom connector in Claude on the web, desktop and phone, and in Claude Code. A Connect to Claude page with the address and three steps, and Connected apps to remove access. 17 tools for the overview, updates, inbox, replies, emails, contacts, features, pausing and the emergency stop. Approving, resuming and settings stay in the app.
- **Notifications**: the bell, and Web Push to installed apps for an approval needed, an interested reply, sending paused, the weekly report and a failing inbox. An optional daily summary email, off by default.
- **Ready for a server**: a Dockerfile and `docker-compose.yml` with Caddy for automatic https, one data volume and a health check at `/health`.

### Changed

- Every email we send carries a Message-ID we chose and stored, so replies can be matched to it.
- Saved secrets (the Claude key, mail passwords, the push key) are encrypted with AES-256-GCM under a key derived from `TOKEN_SECRET`. The browser only sees "Saved"; the owner also sees the last 4 characters of the Claude key, never of a mail password.
- `npm start` builds the server and the app when they are missing or older than the code.
- The app says "Can be emailed", "Kept only (no consent)", "Do not email" and "Waiting for your OK". The docs still mention Track A and Track B for the plan's terms.

### Fixed after review

- The API's sign-in, JSON and CSRF rules follow the route the server matched, so a percent-encoded address such as `/%61pi/...` gets them too. Sign-in tries are counted before the password check, so tries sent at the same moment cannot pass the limit of 5.
- Inbox stop requests: our own quoted footer, Zoho and wrapped quote headers, and phrases like "please don't unsubscribe me" or "remove me from the CC" no longer stop anyone. A request applies to the person who wrote it. With Claude on, the words and Claude must agree; otherwise the conversation waits for a person, marked "May be asking to stop emails".
- A bounce report in the mailbox counts only when it returns the Message-ID of an email we sent, so a forged report cannot put a customer on Do not email.
- A suggested answer with a bare web address, an outside email address or a phone number is refused, like a link to another site.
- Claude connector: updates about replies, the sender's name and Claude's drafts carry the untrusted marker; at most 20 Do not email entries and 20 new contacts an hour per connection.
- Team members who are not the owner see no mail servers, user names or key endings.
- An inbox connection without TLS must upgrade with STARTTLS. The mailbox is closed while Claude sorts a batch, so a slow batch cannot time it out, and after a refused password the 2-minute check waits 30, then 60 minutes.
- "Remove demo data" no longer hides the next real updates from the bell and from push, and leaves no notes of demo emails behind.
- The setup leaves the made-up privacy email blank, and real sending pauses while the footer still has a made-up privacy email, postal address or legal name.
- Recording consent with today's date works in the morning in India.
- Home and Settings show when Claude stops working for replies, and again when it works.
- Wave 2 is recorded for each day the daily limit ends.
- Find features shows the pictures it finds on your website. They now come through the app at `/api/features/picture`, and only addresses that discovery signed (an HMAC under a key derived from `TOKEN_SECRET`) are fetched. The fetch follows the same rules as discovery and passes on only JPEG, PNG, WebP, GIF or AVIF of at most 5 MB, never SVG: the file's first bytes must show the picture type, not only the website's label. At most four pictures are fetched and sent at once. The app still loads pictures from itself only, and a ticked picture is saved with its website address as before.
- Pictures saved on a feature show on the Features page and in the feature editor through the app at `/api/features/saved-picture`, for anyone who may see Features. The address is signed under a key of its own, so a Find features address does not open it nor the reverse, and only pictures still saved on a feature are fetched, under the same rules. Email previews keep loading the website's pictures from the website, as the sent email does.
- On phones: setup buttons keep their size, tap targets are at least 44 px, help steps are numbered, banners keep their text beside the icon, and the sender line of a message fits. A failed Inbox load says so instead of "You're all caught up". Plainer words on the sign-in, Draft now and Connect to Claude screens, a warning on the Allow page when the app does not go back to Claude, and Strict-Transport-Security on https.

### Kept

- The command line, the scheduler, the waves, the SES webhook, the tokenised approval and unsubscribe pages, the admin page and the stdio MCP server (`npm run mcp`).
- A version 1 `.env` keeps working: its values win over anything saved in the app.

## 1.0.0 (December 2026)

The first version: the weekly pipeline (pick a feature, read the page, write, check), approval by a signed link, sending in waves through Amazon SES or SMTP, one-click unsubscribe, click counting, automatic pauses, the Monday report, the command line, the admin page and an MCP server over stdio.
