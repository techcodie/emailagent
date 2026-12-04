# Going live

This guide takes the agent from a laptop trial to real sending. It follows the setup checklist in section 4 of the plan.

In the examples, `example.com` is your domain:

- `mail.example.com` is the sending subdomain;
- `bounce.mail.example.com` is the bounce subdomain SES uses;
- `outreach.example.com` is the server.

Work through the steps in order. Ask for SES production access (step 3) on day one, because AWS can take a few days to answer.

## The server the easy way: Docker on a small VPS

This is the quickest way to put the app on the internet with https. It replaces step 4 below (PM2 and nginx); the other steps stay the same. A small server is enough: 1 CPU, 1 GB of memory and 20 GB of disk, with Ubuntu 24.04.

1. **Point your domain at the server.** At your domain registrar, add a DNS record: type `A`, name `outreach` (for `outreach.example.com`), value the server's IP address. Wait until `ping outreach.example.com` shows that address. It can take a few minutes, sometimes an hour.
2. **Install Docker** on the server, as the Docker website explains for Ubuntu ("Install Docker Engine"). Open ports 80 and 443 in the server's firewall.
3. **Copy the app** to the server (for example with `git clone`), then in its folder start it with your domain:

   ```sh
   DOMAIN=outreach.example.com docker compose up -d
   ```

   The first start builds the app, which takes a few minutes. Caddy then gets the https certificate for your domain by itself and renews it.
4. **Find the setup code:**

   ```sh
   docker compose logs app
   ```

   Look for the line `Setup code (only needed from another computer): XXXX-XXXX`. Open `https://outreach.example.com`, type the code when asked, and follow the setup. The code works once, until the owner account exists.
5. **Forgot the owner password?** On the server:

   ```sh
   docker compose exec app node dist/cli.js reset-password --email you@your-company.com
   ```

   It prints a new password. Sign in and change it in Account.

Everything the app keeps (the database, its secret key and emails saved as files) is in one Docker volume, `data`. The app container has no port of its own on the internet: only Caddy talks to it.

**Backups.** Copy the volume to a file once a day, and keep the copies somewhere else as well (another server, or cloud storage):

```sh
docker compose exec app node -e "const D=require('better-sqlite3');new D('/data/outreach.db',{readonly:true}).backup('/data/backup.db').then(()=>console.log('ok'))"
docker compose cp app:/data/backup.db ./outreach-$(date +%F).db
```

The backup is made while the app runs, so it is always consistent. To restore, stop the app (`docker compose stop app`), copy the file back with `docker compose cp ./outreach-YYYY-MM-DD.db app:/data/outreach.db`, and start it again. Keep the secret key too (`docker compose cp app:/data/token-secret ./token-secret`): saved passwords and keys in the database can only be read with it.

**Updating.** Get the new version (for example `git pull`), then:

```sh
DOMAIN=outreach.example.com docker compose up -d --build
```

The data volume stays as it is. The database upgrades itself when the new version starts.

## 1. The sending domain

- **Use a subdomain** for these emails, such as `mail.example.com`, so that their reputation stays apart from your everyday mail. In `.env`:

  ```ini
  MAIL_FROM=Example Platform <hello@mail.example.com>
  MAIL_REPLY_TO=team@example.com
  ```

- **`MAIL_REPLY_TO` must be an inbox a person reads.** Replies such as "please remove me" arrive there, and they must go on the "do not email" list within one working day (see [COMPLIANCE.md](COMPLIANCE.md)).
- **Fill in the footer settings:** `PLATFORM_NAME`, `COMPANY_LEGAL_NAME`, `POSTAL_ADDRESS` and `PRIVACY_EMAIL`. They appear in every email.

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
5. **SMTP credentials.** In "SMTP settings", create SMTP credentials. They are not your AWS access keys. Then set:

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

Any small Linux server will do: 1 GB of memory is enough, and 2 GB is comfortable.

1. **Node 22.** Install Node 22.12 or later, for example from nodejs.org, NodeSource or nvm.
2. **The app.** Run it as its own user, for example `outreach`, in `/srv/emailagent`:

   ```sh
   git clone <this repository> /srv/emailagent
   cd /srv/emailagent
   npm ci
   npm run build
   node dist/cli.js init
   ```

   `npm ci` uses a prebuilt SQLite driver on common Linux servers. If it starts compiling and fails, install your distribution's build tools and Python, then run it again.
3. **Production settings.** Edit `.env`. `init` creates it readable by its owner only. Change these lines:

   ```ini
   PUBLIC_BASE_URL=https://outreach.example.com
   HOST=127.0.0.1
   PORT=8787
   ADMIN_PASSWORD=<a long random password>
   LLM_PROVIDER=anthropic
   APPROVER_EMAILS=approver@example.com
   REPORT_EMAILS=team@example.com
   TEST_EMAILS=<your test inboxes, step 7>
   ```

   - `PUBLIC_BASE_URL` goes into every unsubscribe and click link. With `MAIL_TRANSPORT=smtp` it must be the server's public `https://` address: every command refuses `http://`, `localhost`, local names and private addresses.
   - `init` copied the example feature list to `config/features.yaml`. Replace it with your own features: only features with an approved image are picked.

   Then set the mail settings from step 3, and run `node dist/cli.js check` until it shows no FAIL lines.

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

The writer, the facts step and the QA review use Claude through the Anthropic API. Give the agent credentials in one of two ways:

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
