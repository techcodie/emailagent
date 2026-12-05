# Consent, unsubscribes and limits

> **This is not legal advice; have a lawyer check plan section 5** (the "Legal checklist" in the project plan) before the first real send.

This page explains how the agent applies the plan's consent and sending rules. Some of the work is not in the agent, and is yours to do:

- collecting consent on your sign-up form, with a notice;
- writing Track B invites by hand;
- answering replies (the Inbox brings them into the app with a suggested answer, but a person decides and presses Send);
- answering people's requests about their data.

## Two tracks

| | Track A: automated | Track B: personal |
|---|---|---|
| Who | Only people who clearly said yes to these emails, with proof | Everyone else you would like to reach |
| How | The agent drafts, a person approves, and the agent sends in waves | A person writes from their own work mailbox, to one person at a time |
| How many | About one email a fortnight per person (segments take turns); never two within 7 days | Up to 20 a day per person (our rule) |
| What it says | One feature, one image, one link | A short personal note asking one thing: "May we email you about one platform feature every two weeks?" No image, no tracking, no follow-up chain |
| Afterwards | They can unsubscribe at any time | "Yes": save the reply as proof and re-import the row with a consent record, so the person moves to Track A. "No", or no reply: no more marketing emails |

In the app, Track A contacts show as **"Can be emailed"** and Track B contacts as **"Kept only (no consent)"**.
**How the agent decides.** On import, a row is Track A (consent `granted`) only if it has all three of these:

- a valid `consent_at` that is not in the future;
- a `consent_method` of `form`, `written_reply` or `other`;
- a `consent_proof`.

Anything less makes the row Track B (consent `none`). Track B contacts are stored and counted, but the agent never queues them for an email. A row whose address is on the "do not email" list is not imported at all.

**Who can be Track A** (plan 5.3):

| Where the contact came from | Track A? |
|---|---|
| Ticked your unticked "email me feature updates" box, after seeing the notice | Yes: keep the record |
| Replied in writing asking for updates | Probably; the lawyer should confirm. Save the reply as proof |
| A platform user who never ticked the box | Not yet. Ask once inside the product, not by bulk email |
| Someone emailed one by one before, who never clearly said yes | No: Track B, with one personal invite at most |
| A visiting card or event contact without a clear yes to updates | No: Track B |
| An address from the person's own website or Instagram | No: Track B at most |
| Bought lists, directories, scraped data | Never: delete them |
| A shared company address (info@, costume@) | Treat it like a person for now |
| Anyone outside India | Only with a clear yes. Record the country |

Claude may write one general Track B invite, with no names or addresses in the request. Never give it the contact list.

## The consent record

Collect consent on your own sign-up form. Use a tick box that is unticked by default and separate from the terms of use, next to a link to a short notice. Drafts of both are in plan 5.3. Each consent is then stored with these fields:

| Plan 5.3 field | CSV column | Stored as |
|---|---|---|
| Email address | `email` | Lower-cased; also a SHA-256 hash for matching |
| Notice version, and the exact wording of the tick box | `notice_version`, `consent_wording` | Text |
| Method: form, written reply or other | `consent_method` | `form`, `written_reply` or `other` |
| Where: the page address or the event | `consent_where` | Text |
| Date and time (IST) | `consent_at` | UTC instant; shown in `TIMEZONE` |
| For web forms: IP address and browser | `consent_ip`, `consent_user_agent` | Text |
| A link to the proof (the saved reply or form record) | `consent_proof` | Text (required for Track A) |
| Topics chosen | `topics` | A list |
| Date and method of withdrawal | (set by the agent) | Set on unsubscribe, complaint or a "remove me" reply |

**Topics are recorded, but they do not choose the emails.** The contact's `segment` decides which emails a person gets. Make sure each Track A contact's segment is a topic they chose.

## The CSV format

`outreach contacts import <file.csv>` reads a CSV file with a header row. [examples/contacts.example.csv](../examples/contacts.example.csv) shows every column.

- **Header names** can be in any case, and spaces count as `_`. `group` is accepted for `segment`. Unknown columns are ignored.
- **Columns:**
  - `email` (required);
  - `name`, `company`, `role`;
  - `segment`: a segment id from `SEGMENTS`. It is required, unless you pass `--segment` as the default for rows without one;
  - `country`: a two-letter code such as `IN`;
  - `source`: where you got the contact;
  - `last_activity_at`: when they last signed up, replied or met you. Wave 1 and the warm-up go to the most recently active first;
  - `consent_method`, `consent_at`, `consent_where`, `consent_proof`, `notice_version`, `consent_wording`, `topics` (separated by `;`), `consent_ip`, `consent_user_agent`.
- **Dates** can be written `2026-10-12`, `2026-10-12 09:30` or `2026-10-12T09:30:00+05:30`. A date without a time zone is read in `TIMEZONE` (IST by default).
- **Rows that are skipped and listed by line number:** a bad address, an unknown segment, a `last_activity_at` that is not a date or is in the future, and an address already used earlier in the same file.
- **Re-importing** updates a contact's details, with these limits:
  - It never re-grants a withdrawn consent, unless the new `consent_at` is later than the withdrawal.
  - A row without consent never removes an existing consent record.
  - A row whose address is on the "do not email" list is not imported: nothing about the person is saved or changed, so a re-import cannot bring back an erased contact or undo an unsubscribe. The report counts these rows on their own line.
- **Track A and Track B in the report** count the consent on record after the import. A row for someone who withdrew, re-imported with an older consent date, stays withdrawn and counts as Track B.
- **`--dry-run`** shows the counts and saves nothing.
- **The audit log** gets one entry per import, with counts only.

In the example file:

- Rows 1–4 are Track A.
- Neha, Rahul and the studio address are Track B, because they have no consent record.
- Kabir is Track B: he has a method and a date but no proof.
- "meera.example.com" is skipped, because it is not an email address.

## The footer

The agent adds the footer to every email (plan 5.3), in the HTML and the plain-text versions:

> You are getting this email because you asked {PLATFORM_NAME} for feature emails on {the consent date}.
>
> {COMPANY_LEGAL_NAME}, {POSTAL_ADDRESS}. This is a promotional email.
>
> Unsubscribe with one click: unsubscribe
>
> Privacy: {PRIVACY_EMAIL}
>
> You can object to these emails at any time.

The consent date is left out when it is not known. Every email also carries these headers:

- `List-Unsubscribe: <https://…/u/…>`;
- `List-Unsubscribe-Post: List-Unsubscribe=One-Click` (RFC 8058).

The plan's draft footer also has a "Change topics" link. The agent has no topics page yet: one click takes a person off all feature emails. Ask the lawyer whether that is enough. The footer does not link to the consent notice either, so make sure the notice is easy to find from your privacy page.

## Unsubscribes

- **One click from the mail app.** Gmail, Yahoo and others send a POST to the `List-Unsubscribe` address. The address goes on the "do not email" list at once, and the consent is marked withdrawn (`unsubscribe_one_click`).
- **The footer link** opens a page: "Unsubscribe p****@example.com?", with one button. Pressing it does the same (`unsubscribe_page`). There is no login and no "are you sure?" maze. Opening the page alone changes nothing, so a mail scanner that follows links cannot unsubscribe anyone.
- **Unsubscribe links never expire.** They are signed with `TOKEN_SECRET`, so that secret and the host in `PUBLIC_BASE_URL` must never change after the first send (see [SETUP.md](SETUP.md)).
- **Timing.** The change is made in the same request. The send worker checks the list again right before every email, so even a send in progress skips the person.
- **"Remove me" replies** go to `MAIL_REPLY_TO`. When the Inbox is connected to that mailbox, a reply that asks to stop ("unsubscribe", "remove me", "please don't email me" and similar) puts the sender's address on the "do not email" list at once (reason `remove_me_reply`), withdraws the consent, and shows in the Inbox and in Updates. Our own quoted email and phrases like "don't unsubscribe me" never count. With Claude on, code checks for those words and Claude must agree; when they disagree, nobody is stopped and the conversation waits in Needs reply marked "May be asking to stop emails" for a person to decide with one tap. Without Claude, the words decide. Without the Inbox, a person adds them within one working day: **Do not email** on the contact in the app, or `outreach suppress <email> --reason remove_me_reply`. Yahoo allows at most 2 days. Either way, someone should look at the Inbox every working day, because people word these requests in many ways.
- **Test emails** (`test-send`, previews) use a preview unsubscribe link that removes nobody.

## The "do not email" list

- **What is stored:** a SHA-256 hash of each address, never the address itself. So an entry can outlive an erased contact and still block a future import.
- **Reasons:**

  | Reason | Added by |
  |---|---|
  | `unsubscribed` | One click, or the footer page |
  | `hard_bounce` | SES (permanent bounces), an SMTP "no such user" answer, or a permanent bounce report read from the mailbox by the Inbox |
  | `complaint` | SES; "not-spam" feedback is ignored |
  | `remove_me_reply` | The Inbox, when a reply asks to stop; or a person, with `outreach suppress` |
  | `manual` | A person: **Do not email** in the app, `outreach suppress`, or through Claude (`mark_do_not_email`) |
  | `erased` | `outreach contacts erase` |

  Unsubscribes, complaints and "remove me" replies also withdraw the person's consent.
- **Where it is checked:** on import (the row is not imported), when an approval locks the recipients, again right before each email, and before every reply sent from the Inbox or by Claude.
- **Counts by reason:** `outreach contacts stats`, the admin page and the Monday report.
- **Removing an entry** is only for fixing a mistake: `outreach unsuppress <email> --note <why>`, which is recorded in the audit log. A withdrawn consent stays withdrawn. The person is emailed again only after a fresh consent, dated after the withdrawal, is imported.
- **Keep it in every tool:** if you also email these people from other tools, apply the list there too.
- **For the lawyer:** how long may a minimal "do not email" entry be kept (plan 5.2)?

## Replies and the Inbox

The Inbox (see [INBOX.md](INBOX.md)) reads the mailbox the emails are sent from. What it means for people's data:

- **Only mail about this work is stored:** replies to our emails, mail from people who are already contacts, and bounce reports. Everything else in the mailbox is ignored and never stored. The mailbox itself is only read: nothing is marked, moved or deleted.
- **What Claude reads:** the reply text, without the person's name, email addresses, phone numbers, quoted earlier emails or signature, and at most 4,000 characters. The greeting is added only when a person sends the answer. Mention in your privacy notice that replies may be read by an AI service to sort them and suggest answers, with names and addresses removed. Without a Claude key, simple rules do this on the server and nothing leaves it.
- **Answers are one-to-one.** A reply from the Inbox goes only to the person in that conversation, never to anyone on the "do not email" list, with no tracking. It answers their message; it is not a marketing email, so it does not count towards the one-a-week rule. A person always presses Send (or tells Claude to send, after reading the exact words).
- **Bounces in the mailbox** count like bounces from SES: a permanent failure puts the address on the list and counts towards the automatic pause.
- **For the lawyer:** does a written "yes" in a reply count as consent? The app never treats it as one: a person must add the contact with a consent record (how, when, and where the proof is).

## Erase requests and other data requests

People can ask to see, correct or delete their data by writing to `PRIVACY_EMAIL`. Our target is an answer within 7 days; 90 days is the legal maximum.

- **Delete:** `outreach contacts erase <email> --yes`.
  - It deletes the contact and consent records.
  - It replaces the address in past send records with `[erased]`.
  - It keeps only the hash on the "do not email" list (reason `erased`), so a future import skips the address and can never email the person again.
  - It deletes their conversations in the Inbox, and mail from them is not kept again.
  - The audit entry records the contact id, not the address.
  - Copies in backups go when those backups expire (30 days in [SETUP.md](SETUP.md)).
- **See:** the contact, the consent record and the sends:

  ```sh
  sqlite3 -header -column data/outreach.db "
    SELECT c.*, cs.status, cs.method, cs.consented_at, cs.where_text, cs.proof, cs.notice_version,
           cs.wording, cs.topics, cs.ip, cs.user_agent, cs.withdrawn_at, cs.withdrawal_method
      FROM contacts c LEFT JOIN consents cs ON cs.contact_id = c.id
     WHERE c.email = 'person@example.com';
    SELECT campaign_id, status, sent_at FROM recipients WHERE email = 'person@example.com';"
  ```

  Bounce, complaint, click and unsubscribe events are stored against a hash of the address, never the address itself.
- **Correct:** import a CSV row with the corrected details; contacts are matched by address. To change the address itself, erase the old one and import the new one.

The agent never sends contact data to the AI: prompts for the weekly email hold page text, facts, feature and image records, and segment labels only. For a reply in the Inbox, Claude reads the reply text after the name, every email address and phone number, the quoted earlier emails and the signature have been removed (see below).

## Safe limits (plan 8.2)

| Measure | Target | Watch | Stop | In the agent |
|---|---|---|---|---|
| Hard bounces, per send | Under 1% (our rule) | 1–2% | 2% or more: pause and clean the list | `HARD_BOUNCE_PAUSE_RATE=0.02`: the campaign pauses and the team is alerted. SES asks senders to stay under 2%, reviews the account at 5% and may pause sending at 10% |
| Spam complaints, per send and over 30 days | Under 0.05% (our rule) | 0.05–0.1% | 0.1% or more: pause all sends | `COMPLAINT_PAUSE_RATE=0.001`, for the campaign and over the last 30 days: all sending stops. Gmail and Yahoo require under 0.3%, and Gmail recommends under 0.1%. SES reviews the account at 0.1% and may pause sending at 0.5% |
| Only during a Resend pilot | Complaints under 0.08%, bounces under 4% | | Resend's own limits | Not used: this agent does not send through Resend |
| Unsubscribes, per send | Under 0.5% (our rule) | 0.5–1% | Over 1%: no pause, but review the topic and frequency before the next send (our rule) | The Monday report marks it "review" |
| Emails per person | One a fortnight | One a week, only for people who chose it | Never more than one a week | `MIN_DAYS_BETWEEN_EMAILS=7` (7 to 90; a lower value is refused). The weekly run drafts only when no campaign is open, and segments take turns |
| Size and content | Under 100 KB; 1 image; 1 link; 120–180 words | | The QA check blocks anything else | `MAX_EMAIL_BYTES`, `MIN_WORDS`, `MAX_WORDS`; at most one cleared image; the one link is the feature page |
| Unsubscribe applied | Within minutes | | Never later than 2 days (Yahoo) or 10 business days (CAN-SPAM) | At once, in the same request. "Remove me" replies by hand within one working day |
| Approval | The same day | | The draft expires after 72 hours (our rule) | `APPROVAL_TTL_HOURS=72`: an approval request expires 72 hours after it was sent, and a draft 72 hours after its last check. Expiry is checked every 15 minutes, and the team is told |
| Personal invites (Track B) | Up to 20 a day per person (our rule) | | Never in bulk | The agent never emails Track B |
| Requests to see, correct or delete data | Answered within 7 days (our rule) | | 90 days is the legal maximum | See "Erase requests and other data requests" above |
| A data breach | | | Report to CERT-In within 6 hours. Send a detailed report to the Data Protection Board within 72 hours. Tell the people affected without delay | Outside the agent: your incident process |
| AI cost per weekly run | Under ₹150 (our rule) | ₹150–300 | Over ₹300: stop the run and alert the team (our rule) | `LLM_RUN_BUDGET_INR=150` stops a run at ₹150 by default, earlier than the plan's ₹300. A failed weekly run alerts the team |

**Small sends.** In the first waves, a single complaint can cross 0.1%, because 1 in 250 is 0.4%. The stop still happens. A person looks into it, and restarts sending with `outreach resume-all --note …` if it was a one-off (our rule).

**Automatic actions (plan 8.3):**

- **Pause.** When a limit is crossed, the send worker stops the current send and blocks new ones, and the team gets an alert by email.
- **Late bounces and complaints.** Many arrive after the last batch has gone. For 30 days after a campaign's last email, it is checked again every minute; crossing a limit then stops all sending, and the team is alerted.
- **Exact counts.** SNS may deliver the same event twice: each message is recorded once. The 30-day complaint rate counts people, not reports. After a restart, only a complaint from someone who had not complained before the stop stops sending again.
- **Kill switch:** `outreach stop-all`, or "Stop all sending" on the admin page.
- **Restart:** only a person can restart, with `resume` / `resume-all` or the admin page, and they must add a note. The note goes into the audit log.
- **Every send is logged:** who approved it and when, the content fingerprint, the waves and the results. See `outreach status <id>` and the audit log.

Sources for the limits are in the plan, section 8.2: the SES enforcement FAQ, Google's and Yahoo's sender guidelines, the FTC's CAN-SPAM guide, the DPDP Rules (PIB) and the CERT-In directions.
