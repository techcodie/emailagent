# Set up your mailbox

The app sends the weekly emails and your answers from one email account, and reads the replies from its mailbox, so they show in the app's Inbox. This page shows, provider by provider, what to do and what the app fills in for you.

**Before you start**

- **The app must be on its server first.** Real emails carry unsubscribe links, so they need the app's public `https://` address. On your own computer, keep **Not now: keep emails as files**. If you try anyway, the app says "real emails need this app on a public https address" and saves nothing. See [Put it on a server](SETUP.md#put-it-on-a-server).
- **Only the owner** can change the email account.

## The steps, for every provider

1. Open **Settings → Email account** (or the **Your email account** step of the setup).
2. Choose **Connect my email account**.
3. Fill in **Sender name** (for example your company name) and **Sender address** (the address emails come from). **Replies go to** is optional: leave it empty to get replies at the sender address.
4. Under **Who provides your email?**, press your provider. The app fills in the server names and ports, and shows **Where do I find this?** with short steps for that provider.
5. Type the **Password** (for Gmail, the **App password**). That is all: the app signs in with your **Sender address** as the user name, and the server names and ports it filled in wait under **Advanced settings**. You do not need to open it; it opens by itself if a check fails. (For **Amazon SES** and **Another provider**, also type the **User name**.)
6. Keep **Show replies in the app** switched on.
7. Press **Send me a test email**. You should see "Test email sent. Check your inbox in a minute (and the spam folder, just in case)."
8. Press **Check the inbox connection**. You should see "The inbox connection works. Replies will show up in the Inbox."
9. Press **Save email account** (in the setup: **Save and continue**).

The password is kept encrypted. The app never shows it again, not even to the owner; the field then reads "Saved. Leave empty to keep it."

## Gmail and Google Workspace

Google does not accept your normal password here. You need an **app password**, and app passwords need **2-Step Verification**.

1. Open your Google Account (<https://myaccount.google.com>) and go to **Security**.
2. Turn on **2-Step Verification** and finish its steps.
3. Open <https://myaccount.google.com/apppasswords> (the app's **Make an app password** link goes there).
4. Type a name such as `Outreach` and press **Create**.
5. Copy the 16-letter password Google shows.
6. In the app, choose **Gmail or Google Workspace** and paste the 16 letters into **App password**. If you sign in to Google with another address than the **Sender address**, open **Advanced settings** and change the **User name**.

On **Google Workspace** (your company's own domain on Gmail), the administrator may have to allow app passwords first, in the Google Admin console.

What the app fills in:

| | Server | Port | Security |
|---|---|---|---|
| Sending (SMTP) | `smtp.gmail.com` | 465 | TLS |
| Reading replies (IMAP) | `imap.gmail.com` | 993 | TLS |

Gmail saves a copy of every sent answer in its Sent folder by itself, so the app does not add one.

## Zoho Mail

1. In Zoho Mail settings, under **Mail Accounts**, make sure **IMAP access** is switched on.
2. If you use two-factor sign-in, make an **application-specific password** in Zoho Accounts, under **Security** (the app's **Open the help page** link goes there), and use it instead of your normal password.
3. In the app, choose **Zoho Mail** and type the password. The user name is your **Sender address**, your full Zoho address.

What the app fills in:

| | Server | Port | Security |
|---|---|---|---|
| Sending (SMTP) | `smtp.zoho.in` | 465 | TLS |
| Reading replies (IMAP) | `imap.zoho.in` | 993 | TLS |

If your Zoho account was opened on zoho.com rather than zoho.in, change `zoho.in` to `zoho.com` in both server names.

## Outlook and Microsoft 365

1. In the app, choose **Microsoft 365 or Outlook**.
2. Type your password. The user name is your **Sender address**, your full work email address.
3. Press **Send me a test email**.

**Microsoft often blocks password sign-in for apps like this one.** If the test says "The email account did not accept the user name or password", ask your IT person to switch on **Authenticated SMTP** (and IMAP) for this mailbox in the Microsoft 365 admin centre. If they cannot, use Zoho Mail or Amazon SES for sending instead. The app shows the same warning.

What the app fills in:

| | Server | Port | Security |
|---|---|---|---|
| Sending (SMTP) | `smtp.office365.com` | 587 | STARTTLS |
| Reading replies (IMAP) | `outlook.office365.com` | 993 | TLS |

## Amazon SES (for bigger lists)

Amazon SES only sends; it has no mailbox. So you connect SES for sending and your normal mailbox for the replies.

1. In the Amazon SES console, open **SMTP settings** and press **Create SMTP credentials**. They are not your Amazon sign-in.
2. In the app, choose **Amazon SES** and paste the **SMTP user name** and **SMTP password**.
3. Set **Replies go to** to a mailbox you read (for example on Zoho or Gmail).
4. Switch on **Show replies in the app**, untick **Use the same user name and password as for sending**, and type that mailbox's IMAP server, user name and password (the IMAP rows of its provider above). If you do not see these fields, open **Advanced settings**.

What the app fills in:

| | Server | Port | Security |
|---|---|---|---|
| Sending (SMTP) | `email-smtp.ap-south-1.amazonaws.com` | 587 | STARTTLS |
| Reading replies (IMAP) | Nothing: add your reply mailbox | | |

The server name is for the Mumbai region (`ap-south-1`). If your SES account is in another region, change that part. SES also needs your domain set up and production access: see [Amazon SES](SETUP.md#3-amazon-ses-in-mumbai-ap-south-1).

## Hostinger

1. In hPanel, open **Emails**, then **Connect apps and devices**, to see your mailbox's settings.
2. In the app, choose **Hostinger** and type the mailbox password. The user name is your **Sender address**.

| | Server | Port | Security |
|---|---|---|---|
| Sending (SMTP) | `smtp.hostinger.com` | 465 | TLS |
| Reading replies (IMAP) | `imap.hostinger.com` | 993 | TLS |

## GoDaddy

1. In the app, choose **GoDaddy** and type the mailbox password. The user name is your **Sender address**.
2. If your GoDaddy email is "Microsoft 365 from GoDaddy", choose **Microsoft 365 or Outlook** instead.

| | Server | Port | Security |
|---|---|---|---|
| Sending (SMTP) | `smtpout.secureserver.net` | 465 | TLS |
| Reading replies (IMAP) | `imap.secureserver.net` | 993 | TLS |

## Another provider

Choose **Another provider**. Nothing is filled in, so type the user name, the password and the servers yourself:

1. Your provider's help pages list an **SMTP server** (for sending) and an **IMAP server** (for reading replies). Your website or IT person can tell you in a minute.
2. Port 465 uses **TLS**; port 587 uses **STARTTLS**. Port 993 is the usual one for IMAP, with TLS.
3. Your user name is usually your full email address.
4. The **Folder** for replies is usually `INBOX`.

Server names that point inside your own network (such as `localhost` or `192.168.x.x`) are refused, for safety.

## If a test fails

| The app says | What to do |
|---|---|
| The email account did not accept the user name or password | Type the password again. For Gmail, use the app password, not your normal one. For Microsoft 365, ask your IT person to allow password sign-in (Authenticated SMTP). |
| Could not reach the sending server | Check the server name and port. Port 465 goes with TLS, port 587 with STARTTLS. |
| The email account refused the test email | The **Sender address** must belong to this account. Use the address you sign in with, or one your provider lets you send from. |
| This cannot be saved yet: real emails need this app on a public https address | You are on your own computer. Keep **Not now: keep emails as files** until the app is on its server. |

## Good to know

- **The inbox only reads.** It looks for new mail every 2 minutes. It never marks mail as read, moves it or deletes it, so your mail app shows everything as before. It keeps only replies to your weekly emails, mail from your contacts and bounce reports. See [INBOX.md](INBOX.md).
- **Daily limits.** Ordinary mailboxes limit how much one mailbox may send in a day, and they are not built for bulk email. For more than a few hundred contacts, send through Amazon SES and connect your normal mailbox for the replies.
- **On a server set up by hand,** the same settings can come from the environment instead: `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURITY`, `SMTP_USER`, `SMTP_PASSWORD` (or one `SMTP_URL`) and `IMAP_HOST`, `IMAP_PORT`, `IMAP_SECURITY`, `IMAP_USER`, `IMAP_PASSWORD`, `IMAP_FOLDER`. The app then shows those fields as "Set on the server".
