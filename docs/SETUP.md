# Setup: from nothing to your first weekly email

This guide takes you from nothing to your first weekly email approved. Each step says what to type or press, and what you should see. Words in **bold** are the names on the app's screens.

1. [What you need](#what-you-need)
2. [Run it on your own computer](#run-it-on-your-own-computer) (to try it; nothing is sent)
3. [Put it on a server](#put-it-on-a-server) (its own web address, for real emails)
4. [The setup, screen by screen](#the-setup-screen-by-screen)
5. [Your first weekly email](#your-first-weekly-email)
6. [Invite your team](#invite-your-team)
7. [On your phone: Home Screen and notifications](#on-your-phone-home-screen-and-notifications)
8. [Everyday use](#everyday-use)
9. [Handover checklist](#handover-checklist)
10. [When something goes wrong](#when-something-goes-wrong)
11. [For the technical person](#for-the-technical-person): your sending domain, Amazon SES, a server without Docker, backups, Claude keys and the first real send

Your mailbox, provider by provider (Gmail, Zoho, Outlook and others), has its own page: [MAIL-PROVIDERS.md](MAIL-PROVIDERS.md). Connecting Claude is in [CONNECT-CLAUDE.md](CONNECT-CLAUDE.md).

## What you need

**To try it on your own computer**

- A Mac or Linux computer with **Node 22.12 or later** (from <https://nodejs.org>, the "LTS" download).
- About 10 minutes. Nothing to edit first, and no key or mailbox needed.

**To send real emails**

- **A small server** with Ubuntu 24.04, for example on Amazon Lightsail: 1 CPU, 1 GB of memory (2 GB is comfortable) and 20 GB of disk.
- **A web address for it**, such as `outreach.your-company.com`, on a domain you own.
- **An email account to send from**: Gmail or Google Workspace, Zoho, Microsoft 365, your web host's mailbox, or Amazon SES for bigger lists. See [MAIL-PROVIDERS.md](MAIL-PROVIDERS.md).
- **A Claude key** from the Claude Console, if you want Claude to write the drafts and suggest answers. Without one, the app still works with simple templates.
- **Your contacts who agreed** to get your emails, in a spreadsheet, with how and when they agreed.
- **Your website's feature pages**, with pictures you own or have a licence for.

## Run it on your own computer

1. **Check Node.** Open Terminal and type:

   ```sh
   node --version
   ```

   You should see `v22.12.0` or a higher number. If not, install Node from <https://nodejs.org> and open a new Terminal window.

2. **Get the app.** On the app's GitHub page, press the green **Code** button and copy the address. Then type `git clone`, a space, the address you copied, and press Enter. Or choose **Download ZIP** there and unzip it.

3. **Go into its folder.** Type `cd ` (with a space), drag the app's folder into the Terminal window, and press Enter. For example:

   ```sh
   cd emailagent
   ```

4. **Install it.** This downloads what the app needs, once:

   ```sh
   npm install
   ```

   It takes a minute or two and ends with a line that starts with `added` and a number of packages.

5. **Start it:**

   ```sh
   npm start
   ```

   The first time it builds the app first ("Building the server...", "Building the app..."). Then you should see:

   ```text
   Open http://localhost:8787 to set up. Setup code (only needed from another computer): ABCD-EFGH
   ```

   Your code will be different. Leave this window open: closing it stops the app.

6. **Open the app.** In your browser, go to <http://localhost:8787>. You should see **Welcome** with two choices: **Set up my company** and **Look around with demo data**.

**Just looking?** Choose **Look around with demo data**, create your account, and the app fills with a made-up company: emails, replies, contacts and numbers. Nothing is ever sent. Remove it with **Remove demo data** in the banner at the top. (From the Terminal, `npm run cli -- demo` loads it and `npm run cli -- demo --remove` removes it.)

**On your own computer, emails stay as files.** Real emails need the app on its server (next section), so in the setup keep **Not now: keep emails as files**. Everything else works: drafts, approvals, contacts, features and the Inbox with demo data.

**To stop the app,** press Ctrl+C in its Terminal window. **To start it again,** go into the folder and type `npm start`. Everything you did is kept in the `data` folder.

**To get a new version:** in the folder, type `git pull`, then `npm install`, then `npm start`. It builds the new version by itself.

## Put it on a server

This gives the app its own `https://` address, so real emails, Claude and phone notifications work. It uses Docker, with Caddy in front for the https certificate, which Caddy gets and renews by itself. Plan on 30 minutes.

### 1. Point your web address at the server

1. Create the server at your provider (Ubuntu 24.04) and note its **public IP address**.
2. In the server provider's firewall settings, allow ports **80** and **443** (and 22 for SSH).
3. At the company where you bought your domain, add a DNS record: type **A**, name `outreach` (for `outreach.your-company.com`), value the server's IP address.
4. Wait a few minutes, then check from your computer:

   ```sh
   ping outreach.your-company.com
   ```

   You should see the server's IP address in the first line (press Ctrl+C to stop). It can take up to an hour.

### 2. Install Docker on the server

1. Open a terminal on the server: most providers have a **Connect** or **Console** button on their website, or use `ssh` from your computer.
2. Install Docker with its official script:

   ```sh
   curl -fsSL https://get.docker.com | sudo sh
   ```

3. Let your user run Docker without `sudo`:

   ```sh
   sudo usermod -aG docker $USER
   ```

   Then close the terminal and open a new one.

4. Check:

   ```sh
   docker compose version
   ```

   You should see a version number. (If a later command says "permission denied", put `sudo` in front of it.)

### 3. Start the app

1. Get the app (copy the address from the green **Code** button on its GitHub page; if `git` is missing, first run `sudo apt-get install -y git`):

   ```sh
   git clone <the address you copied> outreach
   cd outreach
   ```

2. Save your web address once. Docker reads it from this file every time, so later commands need nothing more:

   ```sh
   echo "DOMAIN=outreach.your-company.com" > .env
   ```

3. Start it:

   ```sh
   docker compose up -d
   ```

   The first time it builds the app, which takes a few minutes. It ends with the two parts, `app` and `caddy`, shown as **Started**.

4. Check that both run:

   ```sh
   docker compose ps
   ```

   You should see `app` and `caddy`, with **Up** in their status (the app adds "healthy" after about 30 seconds).

5. Get the one-time setup code:

   ```sh
   docker compose exec app cat /data/setup-code.txt
   ```

   You should see a code like `ABCD-EFGH`. (It is also in `docker compose logs app`; ignore the `localhost` address in that line.)

6. In your browser, open `https://outreach.your-company.com`. You should see **Welcome** with a padlock in the address bar. Choose **Set up my company**, and type the setup code when the form asks for it. Then follow [the setup](#the-setup-screen-by-screen).

The setup code works only until the owner account exists. Everything the app keeps is in one Docker volume called `data`. The app has no port of its own on the internet: only Caddy talks to it.

**Check from anywhere** that the app answers:

```sh
curl https://outreach.your-company.com/health
```

You should see `{"ok":true}`.

### 4. Back up every day

Everything is in the `data` volume: the database and `token-secret`, the key that unlocks the passwords saved in the app. Keep copies somewhere else as well.

1. Keep a copy of the key once (it never changes). Put it in a password manager, not in an email:

   ```sh
   mkdir -p ~/outreach-backups
   docker compose cp app:/data/token-secret ~/outreach-backups/token-secret
   ```

2. Make a backup of the database (safe while the app runs):

   ```sh
   docker compose exec -T app node -e "const D=require('better-sqlite3');new D('/data/outreach.db',{readonly:true}).backup('/data/backup.db').then(()=>console.log('ok'))"
   docker compose cp app:/data/backup.db ~/outreach-backups/outreach-$(date +%F).db
   ```

   The first command prints `ok`. You now have a file named like `outreach-2026-12-05.db`.

3. To do this every night at 02:30, run `crontab -e` and add this line (with your folder):

   ```text
   30 2 * * * cd $HOME/outreach && docker compose exec -T app node -e "const D=require('better-sqlite3');new D('/data/outreach.db',{readonly:true}).backup('/data/backup.db')" && docker compose cp app:/data/backup.db $HOME/outreach-backups/outreach-$(date +\%F).db && find $HOME/outreach-backups -name 'outreach-*.db' -mtime +30 -delete
   ```

   It keeps 30 days of backups. Copy them off the server too (another server, or cloud storage): they hold personal data, so keep them private.

**To restore a backup** (for example `outreach-2026-12-01.db`):

```sh
docker compose stop app
docker compose run --rm --no-deps -u root -v "$HOME/outreach-backups:/backup:ro" app sh -c 'cp /backup/outreach-2026-12-01.db /data/outreach.db && cp /backup/token-secret /data/token-secret && rm -f /data/outreach.db-wal /data/outreach.db-shm && chown node:node /data/outreach.db /data/token-secret && chmod 600 /data/outreach.db /data/token-secret'
docker compose run --rm --no-deps app node dist/cli.js stop-all --reason "restored from backup"
docker compose start app
```

On a new server, start the app once first (step 3), then run these. The restored app starts with all sending stopped, because anyone who unsubscribed after the backup is missing from Do not email: see [Backups](#5-backups-of-dataoutreachdb) below, then press **Switch sending back on**.

### 5. Update to a new version

1. Make a backup (step 4).
2. Get the new version and rebuild:

   ```sh
   cd ~/outreach
   git pull
   docker compose up -d --build
   ```

   The app is rebuilt and restarted. Your data stays, and the database upgrades itself when the new version starts.

### 6. Forgot the owner password?

On the sign-in page, press **Forgot your password?**, type your email address and press **Email me a reset link**. The link works once, for one hour. This needs a connected email account; until then, or if the email does not arrive, run this on the server:

```sh
docker compose exec app node dist/cli.js reset-password --email you@your-company.com
```

You should see "New password set for (your name). They are signed out everywhere." and a line `Password (shown once):` with a new 16-character password. Sign in with it, then change it in **Account**. The same command works for any team member's address. (On your own computer: `npm run cli -- reset-password --email you@your-company.com`.)

## The setup, screen by screen

The first screen walks you through the setup. You can press **Skip for now** on every step except your company, and finish it later in Settings; Home reminds you with **Continue setting up**.

1. **Welcome.** Press **Set up my company** ("About 5 minutes").
2. **Create your owner account.** Type **Your name**, **Your email address** and a **Password** of at least 10 characters (a short sentence works well). On the server, also type the **Setup code**. Press **Create account**. The owner can change every setting and invite the team.
3. **Step 1 of 8: Your company.** **Company name**, **Website** (facts in your emails come only from this website), **One line about the company**, **Legal name**, **Privacy email** and **Postal address** (both appear at the bottom of every email, as the law asks), a **Brand colour**, a **Logo** (optional) and your **Groups of contacts** (for example fashion labels and film teams; each weekly email goes to one group). Press **Save and continue**. This step cannot be skipped.
4. **Step 2 of 8: Your email account.** On your own computer, choose **Not now: keep emails as files**. On the server, choose **Connect my email account** and follow [MAIL-PROVIDERS.md](MAIL-PROVIDERS.md): pick your provider, type the password (the server settings wait under **Advanced settings**), press **Send me a test email** and **Check the inbox connection**. Press **Save and continue**.
5. **Step 3 of 8: Claude.** Choose **Write with Claude**, paste your **Claude API key** (the help under the field links to the Claude Console, under "API keys") and press **Check the key**: you should see "The key works. Claude is ready." Or choose **Try without AI for now**: drafts use sentences from your own pages and replies get ready-made answers. Press **Save and continue**.
6. **Step 4 of 8: Who approves emails.** Keep **I approve emails too** ticked. To add someone, press **Add someone else who approves** and type their **Name** and **Email address**. Press **Save and continue**. If you added people, the app shows an invite link for each: send it to them (it works once, for 7 days), then press **Continue**.
7. **Step 5 of 8: When to send.** A sentence shows your plan, for example "Every Monday at 10:00 we write a draft. After your OK it goes out Tuesday to Thursday at 11:00." Change **Write the draft on**, **Send on these days**, **Sending starts at**, **Your OK is needed within** (after that the draft expires and nothing is sent), **Weekly report on** and **Time zone** if you like. Press **Save and continue**.
8. **Step 6 of 8: Your contacts.** Bring in a spreadsheet saved as CSV ("Download as CSV" in Excel or Google Sheets), up to 5 MB, with column names in the first row:
   - **Upload:** press **Choose a file**.
   - **Match columns:** tell the app what each column holds (at least the **Email address**), then **Continue**.
   - **Consent:** choose the column with the date they agreed, how they agreed and where the proof is kept. People without a date are kept but never emailed ("Kept only"). Press **Check the file**.
   - **Check:** read what will happen; nothing is saved yet. Press **Import** (it shows the number of contacts).
   - **Done:** press **Continue**.
9. **Step 7 of 8: What to write about.** Press **Find features on my website**. The app reads your home page, its menu and your sitemap, and suggests features with their pictures. Tick the ones to keep, and for each picture tick **Use this picture: we own it or have a licence** (a picture that shows a person also needs **We have their written OK to use it**). Press **Add and continue**. A weekly email needs at least one feature with a picture ticked like this.
10. **Step 8 of 8: You are all set.** Press **Go to Home**.

You should now see **Home**: a greeting, **This week** with one big button for the next step, your numbers, **Updates** and the health of sending.

## Your first weekly email

You do not have to wait for Monday.

1. On **Home**, the **This week** card shows the next step. When features and contacts are in place, its button reads **Draft now**. (**Emails** has the same button at the top.) If it reads **Add your features**, **Add a picture to a feature** or **Add contacts** instead, press it and finish that first.
2. Press **Draft now**. After a short wait you should see "Draft written. It is waiting for your OK." and the email opens.
3. Read it. You see it as it looks on a computer and on a phone, the facts it uses with the words from your page, and the checks. **Send a test to me** sends you a copy marked [Test].
4. Press **Approve and schedule**. You should see "Approved. It goes out" with the day and time of the next send slot.

That is the first weekly email approved. At the send time it goes out in two waves, only to people who can be emailed. On Home, **This week** moves to **Scheduled**, then **Sending**, then done, and **Updates** records each step. If emails are still kept as files, nothing really leaves: connect your email account on the server for real sending.

**Before the first real send,** have someone check the footer and consent wording, and let the technical person run the checks in [Before the first real send](#7-before-the-first-real-send).

## Invite your team

1. Open **Settings → Team** and press **Invite someone**.
2. Type their **Name** and **Email**, and choose a **Role**:
   - **Owner**: can change everything.
   - **Approver**: approves emails, answers replies, manages contacts and features.
   - **Viewer**: can look at everything but not change it.
3. Keep **Send them the "waiting for your OK" emails** ticked for approvers who should be asked.
4. Press **Create invite link**. Copy the link and send it to them on WhatsApp or email; it is shown only now. (When the email account works, it is also emailed to them.)
5. They open the link, see "Welcome", choose a password (at least 10 characters), type it again and press **Start using the app**.

The link works once, for 7 days. If it ran out, press **New link** next to their name (shown while their invite is not accepted yet). To switch someone off, press the round "no" button next to their name and confirm: they are signed out everywhere, and any Claude connection they allowed stops.

## On your phone: Home Screen and notifications

This needs the app on its server, with its `https://` address.

**Put the app on your Home Screen**

- **iPhone:** open the address in **Safari**, tap the **Share** button (on newer iPhones it is under the **···** button), then **Add to Home Screen**, then **Add**.
- **Android:** open the address in **Chrome**, tap the **⋮** menu, then **Add to Home screen** or **Install app**.

An icon named **Outreach** appears. Open the app from that icon from now on: it opens full screen, with a tab bar at the bottom (**Home**, **Inbox**, **Emails**, **Contacts** and **More**).

**Turn on notifications**

1. In the app, open **More → Settings → Notifications**.
2. Switch on **Notifications on this device**, and press **Allow** when the phone asks. You should see "Notifications are on for this device."
3. Press **Send a test**. A notification should arrive.

On an iPhone this works only when the app was opened from its Home Screen icon. You get a notification when an email is waiting for your OK, someone replied and is interested, sending paused or stopped, the weekly report is ready, or replies cannot be read. The owner chooses these under **Send a notification when**. Notifications never contain private details: the app shows them when you open it.

## Everyday use

A normal week, with the standard schedule:

- **Monday 10:00:** the weekly email is written. The approvers get a notification, an email and **Waiting for your OK** on Home. Open it, read it and press **Approve and schedule**, or **Not now** to set it aside with a note. The OK is needed within 72 hours, or the draft expires and nothing is sent.
- **Tuesday to Thursday 11:00:** it goes out in waves. Home shows **Sending**, the numbers grow, and **Updates** records each wave.
- **Any day:** replies arrive in the **Inbox** within about 2 minutes, labelled (for example Interested or Question), with a one-line summary and a suggested answer. Change the answer if you like and press **Send**: it goes from your own email address, in the same conversation. **Mark done** when nothing more is needed. Anyone who asks to stop is put on **Do not email** by themselves.
- **Monday 09:00:** the weekly report reaches the team (choose who in **Settings → Notifications**).

Where to look:

- **Home:** where this week's email stands, the one next step, your numbers, everything that happened and the health of sending.
- **The bell** at the top: the newest updates. **Updates** (under **More** on a phone) has the full list.
- **Emails:** every weekly email; open one to see who got it, clicked, replied or unsubscribed, and to **Pause** or resume it.
- **Contacts:** search, add someone, import a spreadsheet, or put someone on Do not email.
- **Features:** add or switch off what the emails talk about; **Find features on my website** finds more.

**If something looks wrong,** open **Settings → Stop all sending** and press **Stop all sending**. Nothing more goes out until the owner presses **Switch sending back on** and writes what was fixed. The app also pauses by itself if too many emails bounce or someone reports spam.

## Handover checklist

Tick each line before you hand the app over.

- [ ] The app opens at its `https://` address, and `https://<address>/health` shows `{"ok":true}`.
- [ ] The owner can sign in, and knows how to get a new password (**Forgot your password?** on the sign-in page, or the `reset-password` command above).
- [ ] **Settings → Company** has the real legal name, postal address and privacy email (real email pauses while the footer has a made-up address).
- [ ] **Settings → Email account**: **Send me a test email** and **Check the inbox connection** both pass.
- [ ] **Settings → Claude** shows **Working**, or the owner chose **Try without AI for now**.
- [ ] **Settings → Schedule** has the right days, time and time zone.
- [ ] **Settings → Team** lists every approver, and each has accepted their invite.
- [ ] **Contacts** shows people under **Can be emailed**, each with a consent record.
- [ ] **Features** has at least one live feature with a picture you own or have a licence for.
- [ ] Demo data is removed (no "Demo data" banner).
- [ ] The app is on the owner's phone Home Screen, and **Send a test** in **Settings → Notifications** arrived.
- [ ] Claude is connected ([CONNECT-CLAUDE.md](CONNECT-CLAUDE.md)) and answers "What happened with this week's email?".
- [ ] A backup runs every night, a copy of `token-secret` is in a password manager, and one restore was tried.
- [ ] The sending domain passes SPF, DKIM and DMARC, and the [first real send checks](#7-before-the-first-real-send) are done.
- [ ] Someone checked the footer and consent wording before the first real send.

## When something goes wrong

The ten most likely problems, and what to do.

1. **`npm start` says "Building the server failed. Run "npm install" first".** Run `npm install` in the app's folder, then `npm start` again. Check `node --version` shows 22.12 or later.
2. **The browser cannot open localhost:8787.** The Terminal window with `npm start` must stay open. If it says the port is in use, start on another port, for example `PORT=8788 npm start`, and open <http://localhost:8788>.
3. **The form asks for a setup code.** You are not on the computer running the app. The code is printed where the app started, is in `data/setup-code.txt`, and on a server is shown by `docker compose exec app cat /data/setup-code.txt`. Capitals, spaces and the dash do not matter.
4. **A `docker compose` command says "required variable DOMAIN is missing a value".** You are in another folder, or the `.env` file with your domain is missing. Go into the app's folder (`cd ~/outreach`) and do step 2 of [Start the app](#3-start-the-app) again.
5. **The address does not open, or shows a certificate warning.** Check that `ping` shows the server's IP address and that ports 80 and 443 are open. Then look at `docker compose logs caddy`: Caddy retries by itself once the domain points at the server.
6. **Saving the email account says "real emails need this app on a public https address".** You are on your own computer: keep **Not now: keep emails as files** until the app is on its server.
7. **Send me a test email says the account did not accept the user name or password.** For Gmail, use an app password; for Microsoft 365, ask your IT person to allow password sign-in. See [If a test fails](MAIL-PROVIDERS.md#if-a-test-fails).
8. **Draft now does not offer a draft, or the draft is stopped by the checks.** A draft needs a live feature with a picture you ticked as yours, and contacts who can be emailed: press the button Home shows (**Add your features**, **Add a picture to a feature** or **Add contacts**). A stopped draft shows what to fix: press **See what to fix**.
9. **Replies do not show in the Inbox.** Check **Settings → Email account**: **Show replies in the app** on, and **Check the inbox connection** passes. The Inbox shows when it last checked, with **Check now**. It reads only replies to your weekly emails and mail from your contacts.
10. **Nobody can sign in, or a team member forgot their password.** Press **Forgot your password?** on the sign-in page (it needs a connected email account); otherwise run the `reset-password` command in [Forgot the owner password?](#6-forgot-the-owner-password) with their address. After 5 wrong tries the sign-in waits 15 minutes.

Also good to know: **all sending stopped** (a red banner) means someone pressed **Stop all sending**, or the bounce or spam limit was reached. **Updates** says why. Only the owner can switch it back on. Claude problems are in [CONNECT-CLAUDE.md](CONNECT-CLAUDE.md#if-something-goes-wrong).

---

# For the technical person

Everything above is done in the app. This part covers what happens outside it: the sending domain, Amazon SES, a server without Docker, backups, Claude credentials and the checks before the first real send.

In the examples, `example.com` is your domain: `mail.example.com` is the sending subdomain, `bounce.mail.example.com` the bounce subdomain SES uses, and `outreach.example.com` the server.

**Where settings go.** Names in capitals, such as `MAIL_FROM`, are settings. You set them in the app (Settings), or in the server's environment or a `.env` file. When both have a value, the server's wins, and the app shows the field as "Set on the server". Passwords and keys saved in the app are kept encrypted. With Docker, the `.env` next to `docker-compose.yml` only gives Docker the `DOMAIN`; the app's settings live in the app.

If you use Amazon SES, ask for production access (step 3) on day one, because AWS can take a few days to answer.

## 1. The sending domain

- **Use a subdomain** for these emails, such as `mail.example.com`, so that their reputation stays apart from your everyday mail. In the app this is **Sender address** and **Replies go to** in Settings → Email account; on the server, for example in `.env`:

  ```ini
  MAIL_FROM=Example Platform <hello@mail.example.com>
  MAIL_REPLY_TO=team@example.com
  ```

- **`MAIL_REPLY_TO` must be a mailbox the app can read, or a person reads.** Replies arrive there. When the Inbox is connected to it, "please remove me" replies go on the "do not email" list at once, and the rest wait in the Inbox. Without the Inbox, a person must add those requests within one working day (see [COMPLIANCE.md](COMPLIANCE.md)).
- **Fill in the footer settings** in Settings → Company (`PLATFORM_NAME`, `COMPANY_LEGAL_NAME`, `POSTAL_ADDRESS` and `PRIVACY_EMAIL`). They appear in every email.

## 2. SPF, DKIM and DMARC

Gmail, Yahoo and Outlook.com require bulk senders to pass SPF and DKIM, and to have a DMARC record. The records come from SES (step 3), so do the two steps side by side.

- **DKIM.** SES Easy DKIM shows three CNAME records for `mail.example.com`. Publish them, and wait until SES shows DKIM as "Successful".
- **SPF.** Give SES a custom MAIL FROM domain, such as `bounce.mail.example.com`. Then publish the two records SES shows for it:
  - an MX record pointing to `feedback-smtp.ap-south-1.amazonses.com` (priority 10);
  - a TXT record `v=spf1 include:amazonses.com ~all`.

  Publish the same SPF record on `mail.example.com` too: that is the name `outreach check` looks at. Keep one SPF record per name: if a name already has one, edit it instead of adding a second.
- **DMARC.** Publish a TXT record at `_dmarc.example.com`:

  ```text
  v=DMARC1; p=none; rua=mailto:dmarc@example.com
  ```

  If the main domain already has a DMARC record, keep it and check what it says about subdomains (`sp=`). After 4–6 weeks of clean reports, move to `p=quarantine`, then to `p=reject`.
- **Check:**
  - `outreach check` looks up SPF on the From domain and DMARC on it and its parent domains.
  - DKIM is checked in SES.
  - After the first test send (step 7), open "Show original" in Gmail and confirm that SPF, DKIM and DMARC all show PASS.

## 3. Amazon SES in Mumbai (ap-south-1)

1. **Region.** Open SES in Mumbai (ap-south-1).
2. **Plan.** New accounts start on the Essentials plan ($0.16 per 1,000 emails). Switch to pay-as-you-go ($0.10 per 1,000), which takes effect at once. Add your GSTIN in AWS Billing, so the 18% GST can be claimed.
3. **Identity.** Create a domain identity for `mail.example.com`, with Easy DKIM. Then set its custom MAIL FROM domain, as in step 2.
4. **Production access.** New accounts start in a sandbox. There they can send only to verified addresses, at most 200 emails a day and 1 a second. Ask for production access early, because AWS first replies within 96 hours. In the request, explain:
   - **Where the list comes from:** opt-in only, with a consent record for every contact.
   - **Bounces and complaints:** they go straight to the "do not email" list, and sending pauses by itself at 2% hard bounces or 0.1% complaints.
   - **Unsubscribing:** one click (RFC 8058), plus a link in every footer.
   - **Volume:** how often you send and how many emails, with a sample email. `outreach show <id> --html sample.html` saves one.
5. **SMTP credentials.** In "SMTP settings", create SMTP credentials. They are not your AWS access keys. In the app, choose **Amazon SES** in Settings → Email account and paste the SMTP user name and password; then connect the mailbox your replies go to (see [MAIL-PROVIDERS.md](MAIL-PROVIDERS.md#amazon-ses-for-bigger-lists)). Or, on the server, set:

   ```ini
   MAIL_TRANSPORT=smtp
   SMTP_URL=smtp://SMTP_USERNAME:SMTP_PASSWORD@email-smtp.ap-south-1.amazonaws.com:587
   ```

   Percent-encode special characters in the password: `/` as `%2F`, `+` as `%2B` and `=` as `%3D`. Port 587 uses STARTTLS. The URL is a secret: it lives only in `.env`, and the agent never logs it.
6. **Configuration set and events.** Bounces and complaints reach the server through SNS:
   - Create an SNS topic (Standard) in ap-south-1, for example `ses-events`.
   - Create a configuration set, for example `outreach`. Add an event destination of type Amazon SNS with that topic, for bounce, complaint and delivery events. The server ignores other event types.
   - In `.env`, set:

     ```ini
     SES_CONFIGURATION_SET=outreach
     SES_SNS_TOPIC_ARN=arn:aws:sns:ap-south-1:123456789012:ses-events
     ```

     Every email then carries the configuration set's header. The webhook accepts only signed messages from that topic:
     - `SES_SNS_TOPIC_ARN` must be the topic's full ARN, or every command refuses to start. The agent takes the region from it, and accepts signing certificates and subscription addresses only from SNS in that region (`sns.ap-south-1.amazonaws.com` here).
     - SNS may deliver a message more than once. Each one is recorded once (its id is kept for 30 days), and a message published more than 30 days ago is ignored.
   - Once the server answers on HTTPS (step 4), subscribe it to the topic:
     - protocol HTTPS;
     - endpoint `https://outreach.example.com/webhooks/ses`;
     - "raw message delivery" left off.

     The server checks the signature and confirms the subscription by itself. The subscription then shows "Confirmed" in SNS, and the audit log has a `ses.subscription_confirmed` entry. If it stays pending, use "Request confirmation" in SNS while the server is running.
7. **Sending speed.** Keep `SEND_RATE_PER_SECOND` (5 by default) below your account's maximum send rate.

## 4. The server: a VPS with Node 22, PM2 and nginx

If you used Docker ([Put it on a server](#put-it-on-a-server)), skip this step: Caddy already does the https part. This is the other way, without Docker. Any small Linux server will do: 1 GB of memory is enough, and 2 GB is comfortable. Start it with `npm start` (which builds the app) or `node dist/cli.js serve` under PM2.

1. **Node 22.** Install Node 22.12 or later, for example from nodejs.org, NodeSource or nvm.
2. **The app.** Run it as its own user, for example `outreach`, in `/srv/emailagent`:

   ```sh
   git clone <the repository address> /srv/emailagent
   cd /srv/emailagent
   npm ci
   npm run build
   ```

   `npm ci` uses a prebuilt SQLite driver on common Linux servers. If it starts compiling and fails, install your distribution's build tools and Python, then run it again.
3. **The server's own settings.** Create `/srv/emailagent/.env` with one line, your public address (the rest is set in the app's setup):

   ```ini
   PUBLIC_BASE_URL=https://outreach.example.com
   ```

   - `PUBLIC_BASE_URL` goes into every unsubscribe, click and invite link, and is the address Claude connects to. With real sending it must be the server's public `https://` address: every command refuses `http://`, `localhost`, local names and private addresses.
   - The app listens on `127.0.0.1:8787` by default (`HOST` and `PORT`). Add `ADMIN_PASSWORD=<at least 12 characters>` to switch on the version 1 admin page.
   - Do not run `node dist/cli.js init` here: it writes a whole version 1 `.env` with example values, and every value set there is locked in the app as "Set on the server".

   **Two settings must never change after the first real send:**
   - `TOKEN_SECRET` signs every unsubscribe link, and those links never expire. A new secret breaks the links in every email already sent.
   - The host in `PUBLIC_BASE_URL` is in those links too. If you ever must move, keep the old name working as well.
4. **PM2** keeps `serve` running and restarts it after a reboot:

   ```sh
   sudo npm install -g pm2
   cd /srv/emailagent
   pm2 start dist/cli.js --name outreach -- serve
   pm2 save
   pm2 startup    # prints one command to run, so PM2 starts at boot
   ```

   - Run exactly one copy, never in cluster mode. The scheduler and the rate limiter live inside the process.
   - `pm2 logs outreach` shows the logs: JSON lines with ids and counts, never secrets, addresses or email text. `pm2 install pm2-logrotate` keeps them small.
   - To update: `git pull && npm ci && npm run build && pm2 restart outreach`. The server stops cleanly on restart.
   - The one-time setup code for the first sign-in is in `pm2 logs outreach` and in `data/setup-code.txt`.
5. **nginx with HTTPS.** Put nginx in front, on the same machine:

   ```nginx
   server {
       listen 80;
       server_name outreach.example.com;

       location / {
           proxy_pass http://127.0.0.1:8787;
           proxy_set_header Host $host;
           proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
           proxy_set_header X-Forwarded-Proto $scheme;
       }
   }
   ```

   Then add a certificate with Let's Encrypt (`sudo certbot --nginx -d outreach.example.com`), which also redirects http to https.
   - The app trusts `X-Forwarded-For` only from the same machine; it uses it for the per-address rate limit.
   - Keep nginx's default body size (1 MB): SNS messages can be up to 256 KB.
   - Open only ports 22, 80 and 443 in the firewall. Port 8787 stays on 127.0.0.1.
   - Check from outside: `curl https://outreach.example.com/health` answers `{"ok":true}`.
6. **The admin page** is at `https://outreach.example.com/admin`, user name `admin`, password `ADMIN_PASSWORD`. It has the "Stop all sending" button and the campaign controls. While `ADMIN_PASSWORD` is empty it does not exist: every admin address answers 404.

## 5. Backups of data/outreach.db

**With Docker,** use [Back up every day](#4-back-up-every-day) above. Either way, keep the whole data folder safe, not only the database: the `token-secret` file in it is the only key to the passwords and the Claude key saved in the app.

Everything the agent knows is in `data/outreach.db`: contacts, consent records, the "do not email" list, campaigns, sends and the audit log. The agent creates the `data` folder readable by its owner only (`0700`), and the database and its files `0600`; with `MAIL_TRANSPORT=file`, the outbox and its `.eml` files are kept the same way. While the server runs, SQLite also keeps `-wal` and `-shm` files next to it, so never copy the file directly. Use SQLite's online backup instead (`sudo apt install sqlite3`), for example in `/usr/local/bin/outreach-backup`. Its `umask 077` keeps the backups private too:

```sh
#!/bin/sh
set -eu
umask 077
day=$(date +%F)
sqlite3 /srv/emailagent/data/outreach.db ".backup '/srv/backups/outreach-$day.db'"
gzip -f "/srv/backups/outreach-$day.db"
find /srv/backups -name 'outreach-*.db.gz' -mtime +30 -delete
```

Run it every night from the `outreach` user's crontab: `30 2 * * * /usr/local/bin/outreach-backup`.

- **Copy the backups off the server, encrypted.** They hold personal data: limit who can read them.
- **Old backups keep erased people** until those backups expire (30 days here). Say so in your privacy notice.
- **Keep a copy of `.env`** in a password manager. Above all, keep `TOKEN_SECRET` (see step 4).
- **Test a restore once a month:**

  ```sh
  gunzip -k outreach-2026-12-01.db.gz
  ENV_FILE=/srv/emailagent/.env DATABASE_PATH=$PWD/outreach-2026-12-01.db node /srv/emailagent/dist/cli.js status
  ```

- **After a real restore,** run `outreach stop-all --reason "restored from backup"` first. Anyone who unsubscribed, bounced or complained after the backup is missing from the "do not email" list. The server log records each unsubscribe with the contact id (`pm2 logs`). Add those people back with `outreach suppress` before you run `resume-all`.

## 6. Claude credentials

The writer, the facts step, the QA review and the Inbox (labels, summaries and suggested answers) use Claude through the Anthropic API. Give the app credentials in one of these ways:

- **In the app,** open Settings → Claude (or the Claude step of the setup), paste a key from the Claude Console and press Save. It is kept encrypted and shows as "Saved, ends in 4f2a" (to the owner only). "Try without AI for now" switches to offline mode: emails are built from sentences on your page, and replies get simple labels and ready-made answers. Settings → Claude also shows this month's AI cost.
- **On your own computer,** run `ant auth login` once. The Anthropic SDK finds that login.
- **On the server,** set `ANTHROPIC_API_KEY` in `.env`.

Then:

- **Model settings:**
  - `LLM_MODEL` is `claude-opus-5-5` by default. Set `claude-sonnet-5-5` to halve the price per token.
  - `LLM_EFFORT` is `medium` by default.
  - `LLM_QA_MODEL` can set a different model for the review.
- **Cost limits:** `LLM_RUN_BUDGET_INR` (₹150 by default) stops any run that costs more. Also set a monthly spend limit for the key in the Claude Console.
- **Checking:** `outreach check` says whether a key is set. Without working credentials, a draft stops with: "No working Anthropic credentials. Run `ant auth login` once, or set ANTHROPIC_API_KEY."
- **What Claude sees:** page text, facts, the feature and image records, and the segment labels. Never names or email addresses.

## 7. Before the first real send

**Clean the list first** (plan 4.6):

- Delete bought, scraped and directory contacts.
- Check every Track A address with a verification service.
- Fill in `last_activity_at`, because wave 1 and the warm-up go to the most recently active first.
- The CSV format is in [COMPLIANCE.md](COMPLIANCE.md).

**Set the warm-up** with `WARMUP_DAILY_CAPS`, a cap for each sending day:

- The default, `200,300,500,1000`, suits a 2,000-contact list.
- For 10,000 contacts, the plan uses `500,1000,1500,2500,4500`.

**Then test** (plan 4.8):

- [ ] In Settings → Email account, **Send me a test email** and **Check the inbox connection** both pass.
- [ ] Reply to a test email from one of your test inboxes. Within about 2 minutes the reply shows in the Inbox with a label and a suggested answer. Reply "please remove me" from another: it shows as an unsubscribe request, and the address is on Do not email.
- [ ] Open the app on your phone, add it to the home screen, and switch on notifications in Settings → Notifications.
- [ ] Set up test inboxes the team owns: Gmail, Outlook.com, Yahoo and iCloud, plus one Google Workspace and one Microsoft 365 business address. List them in `TEST_EMAILS`.
- [ ] Draft without asking anyone (`outreach draft --no-approval`), then run `outreach test-send <id>`. It goes only to the approvers and `TEST_EMAILS`, with "[Test]" in the subject.
- [ ] For each inbox, check that:
  - [ ] the email lands in the inbox (Gmail's Promotions tab is fine);
  - [ ] SPF, DKIM and DMARC show PASS in "Show original", and the DKIM signature's `h=` list includes `List-Unsubscribe` and `List-Unsubscribe-Post`;
  - [ ] the unsubscribe headers are there, and both ways to unsubscribe work (see the dry run below);
  - [ ] the email still makes sense with images off, because Outlook blocks automatic picture downloads by default;
  - [ ] it is under 100 KB, because Gmail clips messages over 102 KB (the QA check also blocks anything over `MAX_EMAIL_BYTES`);
  - [ ] the plain-text version is there;
  - [ ] the one link works and carries its tracking tag (`utm_source=feature-email`);
  - [ ] it reads well on a phone.
- [ ] **A dry run to your own inboxes.** Test sends use a preview unsubscribe link that removes nobody, so test the real path with a real send to the team:
  1. Add a segment such as `team=Our test inboxes` to `SEGMENTS`, and add `team` to one feature's `audience`.
  2. Import the test inboxes as Track A contacts in that segment.
  3. Run `outreach draft --feature <id> --segment team`, approve it on the page, and let it send.
  4. Unsubscribe one inbox with Gmail's own "Unsubscribe" button, and another with the footer link.
  5. Check that `outreach contacts stats` shows both on the "do not email" list.
  6. Afterwards, take `team` out of the feature's `audience` and out of `SEGMENTS`, or the weekly run will take turns with it.

  The dry run counts as the first sending day of the warm-up. To keep the real warm-up intact, put a small cap in front for it, for example `WARMUP_DAILY_CAPS=10,200,300,500,1000`.
- [ ] To test the bounce path from SES to the server, include `bounce@simulator.amazonses.com` in the dry run. Mail to the SES mailbox simulator does not affect your account's bounce and complaint rates.
  - Within a few minutes, the address should be on the "do not email" list as a hard bounce.
  - If the dry-run campaign is still sending, the bounce may pause it. Cancel it with `outreach cancel <id> --note "dry run"`.
  - Complaints arrive the same way. Do not use the complaint simulator with the live database: the complaint would count toward the 30-day complaint limit and stop all sending within a minute, even after the campaign has finished.

## 8. Watching it

- **Google Postmaster Tools:** register the sending domain, to watch Gmail's spam rate.
- **DMARC reports:** read them every week for the first 6 weeks.
- **The Monday report** has the results, the limits and the AI cost. `outreach status` shows the same totals at any time.
- **Alerts:** automatic pauses and stops (also from bounces and complaints that arrive after a campaign has finished), blocked weekly drafts, and drafts and approval requests that expired are emailed to `REPORT_EMAILS`, or to the approvers when `REPORT_EMAILS` is empty.
