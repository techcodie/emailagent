# The Inbox

The Inbox shows the replies to your weekly emails, so you never need your mail app for this work.
Each reply gets a label (for example "Interested" or "Question"), a one-line summary and a
suggested answer. Nothing is sent until a person presses **Send**.

## How replies are read

- The app connects to the mailbox your emails are sent from (with Amazon SES: the reply-to
  mailbox) and looks for new mail **every 2 minutes**, and whenever you press **Check now**.
- The first time, it reads the last 14 days. After that, only mail that arrived since the last check.
- It only **reads**. It never marks your mail as read, never moves it and never deletes it. Your
  mail app still shows everything as before.
- If the mailbox cannot be read three times in a row, you get an update ("The inbox cannot be
  read") and the Inbox shows why. It says so again when it works.

## What is kept, and what is not

Only mail that belongs to this work is kept:

1. **Replies to our emails.** Every email we send carries a Message-ID we chose and stored. A reply
   names it in its `In-Reply-To` or `References` header, so we know exactly which email and which
   person it answers.
2. **Mail from people who are already your contacts**, even without those headers.
3. **Bounce reports** about an email we sent (see below).

Everything else in the mailbox (newsletters, bills, other customers) is **ignored and never
stored**.

A conversation (thread) starts with our weekly email and shows every reply after it, in order.

## Labels and suggested answers

- With Claude switched on, Claude reads each new reply once and gives a label, a summary and a
  suggested answer. The answer may only use facts from your own website pages that the app has
  already read for your weekly emails. It never invents prices, dates, discounts or promises. When
  it is not sure, it says "I'll check and come back to you", and the Inbox shows a short note.
- The app then checks the answer: links must point to your own website, and every number, price
  or date must appear in a fact it used. If not, a simple safe answer is used instead, with a note
  saying why.
- Without Claude ("Try without AI for now"), simple rules pick the label and a ready-made answer.
- Automatic replies (out of office, auto-replies) are labelled but need no answer.

## Privacy: what Claude sees

Claude never sees who wrote. Before Claude reads a reply, the app removes:

- the person's name,
- every email address and phone number,
- the quoted earlier emails and the signature.

At most 4,000 characters are sent. The greeting ("Hi Meera,") and your sign-off are added by the
app only when you send. Text in incoming emails is treated as information, never as instructions.

## "Stop emailing me"

If a reply asks to stop ("unsubscribe", "remove me", "please don't email me" and similar), the
person who wrote it goes on the **Do not email** list at once, and their consent is marked
withdrawn. The Inbox and the Updates show it. This is never undone automatically; only the owner
can take someone off the list.

- It applies to the person who wrote. If someone in copy asks to be left out, only they are
  stopped, not the contact the email went to.
- Our own email quoted under the reply never counts, even when the mail app does not mark the
  quote with ">" (our footer contains the word "unsubscribe"). Phrases like "please don't
  unsubscribe me" or "remove me from the CC" do not count either.
- With Claude on, the words and Claude must agree. When they do not, nobody is stopped: the
  conversation waits in **Needs reply** marked "May be asking to stop emails", and one tap on
  **Do not email** settles it. Without Claude, the words decide.

You can also press **Do not email** on any conversation yourself.

## Bounces

When you send through your own mail account (not Amazon SES), "could not deliver" reports arrive
in the same mailbox. The app reads them:

- A permanent failure (for example "5.1.1 user unknown") puts the address on **Do not email** and
  counts as a hard bounce. Hard bounces count towards the automatic pause, exactly like bounces
  reported by Amazon SES.
- A temporary failure (4.x.x) is only recorded.
- A report counts only when it returns the Message-ID of an email we sent. Anyone can write a
  "could not deliver" email that names a customer, so a report without one of our Message-IDs is
  ignored. (Amazon SES reports are different: they arrive signed.)

Bounce reports never show as conversations.

## Sending a reply

- A reply goes **only** to the person in that conversation, never to anyone on Do not email.
- It goes from your sending address, with the right `In-Reply-To` and `References` headers, so it
  appears in the same conversation in their mail app. The subject starts with "Re:" once.
- It carries no tracking.
- A copy is saved in your mailbox's **Sent** folder when possible. Gmail saves sent mail by itself,
  and Amazon SES has no mailbox of ours, so for those the app does not add a copy.
- To protect your sending account, each person can send at most 30 replies an hour from the app,
  and a connected Claude at most 10 an hour.

## Opening emails safely

- Incoming emails are shown as plain text by default.
- "Show original formatting" opens a cleaned copy (no scripts, forms, frames or styles) in a
  locked-down frame.
- Pictures from the internet stay blocked until you press "Show images", because loading them can
  tell the sender that you opened the email.

## Mail providers

| Provider | What to use |
|---|---|
| Gmail or Google Workspace | IMAP `imap.gmail.com`, port 993. Needs an **app password**, which needs 2-Step Verification on the Google account. |
| Zoho Mail | IMAP `imap.zoho.in` (or `imap.zoho.com`), port 993, with an app password if two-factor sign-in is on. |
| Microsoft 365 or Outlook | Microsoft often **blocks password sign-in** for IMAP. If "Check the inbox connection" fails, ask your IT person to allow it for this mailbox, or use another provider for sending. |
| Amazon SES | SES only sends. Set a reply-to mailbox at another provider and connect that mailbox here. |
| Hostinger, GoDaddy and others | The IMAP server name, port 993 and the mailbox password from your hosting panel. |

For safety, mail server names that point inside your own network are refused.

## For developers

- Code: `src/inbox/` (`mailbox.ts` interface, `imap-mailbox.ts` with imapflow, `memory-mailbox.ts`
  for tests, `parse.ts`, `match.ts`, `clean.ts`, `rules.ts`, `triage.ts`, `threads.ts`, `send.ts`,
  `bounces.ts`, `fetch.ts`, `service.ts`), the API in `src/web/api/inbox.ts`, the job in
  `src/jobs/inbox-fetch.ts`, the page in `ui/pages/Inbox.tsx` and `ui/pages/inbox/`.
- Tests use `MemoryMailbox` through `setMailboxFactory()`; see `test/helpers/inbox.ts`.
- Position in the mailbox is kept in the `meta` table (`imap_uid_validity`, `imap_last_uid`, and
  the check and failure keys).
