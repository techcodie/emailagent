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
- Saved secrets (the Claude key, mail passwords, the push key) are encrypted with AES-256-GCM under a key derived from `TOKEN_SECRET`, and the browser only sees "Saved, ends in 4f2a".
- `npm start` builds the server and the app when they are missing or older than the code.
- The app says "Can be emailed", "Kept only (no consent)", "Do not email" and "Waiting for your OK". The docs still mention Track A and Track B for the plan's terms.

### Kept

- The command line, the scheduler, the waves, the SES webhook, the tokenised approval and unsubscribe pages, the admin page and the stdio MCP server (`npm run mcp`).
- A version 1 `.env` keeps working: its values win over anything saved in the app.

## 1.0.0 (December 2026)

The first version: the weekly pipeline (pick a feature, read the page, write, check), approval by a signed link, sending in waves through Amazon SES or SMTP, one-click unsubscribe, click counting, automatic pauses, the Monday report, the command line, the admin page and an MCP server over stdio.
