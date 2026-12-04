# Connect to Claude

You can ask Claude about your outreach from your phone or computer: what happened with this week's email, which replies need an answer, or to draft a reply. Claude works through the app's own tools, as the person who connected it, and only with what that person's role allows.

Claude can never approve a weekly email, switch sending back on or change your settings. Those stay in the app. It sends a reply only when you have read the exact words and told it to.

## In three steps (Claude on the web, desktop and phone)

The app must be on a public https address first (see [SETUP.md](SETUP.md)). The **Connect to Claude** page in the app shows your address, for example `https://outreach.example.com/mcp`, with a Copy button.

1. **In Claude, open Customize → Connectors** (on claude.ai or in the Claude desktop app).
2. **Press + Add, then Add custom connector, and paste the address.** Press Continue. Call it "Outreach" if you like, keep the sign-in method OAuth, and press Add.
3. **Sign in here and press Allow.** Claude opens this app. Sign in if asked, read what Claude may do, and press Allow. If Claude shows a Connect button, press it first.

That is all. The connector then works in Claude on the web, the desktop app and the phone apps. In a chat, press + at the bottom left, choose Connectors and switch on Outreach. On a Team or Enterprise plan, an owner adds the connector once in Organization settings → Connectors; then each person presses Connect next to it in Customize → Connectors.

The Connect to Claude page then shows "Claude last connected 5 minutes ago". To stop it, open **Settings → Connected apps** and press Remove (owner only). It stops working at once.

Things to ask:

- "What happened with this week's email?"
- "Show me replies that need an answer"
- "Draft a reply to Meera saying we'll call on Friday"
- "Pause sending"
- "Add a contact who signed up at the trade fair"

## Claude Code

Run this once (the Connect to Claude page shows it with your address):

```sh
claude mcp add --transport http outreach https://outreach.example.com/mcp
```

Then type `/mcp` in Claude Code, choose "outreach" and sign in. Claude Code also works while the app runs only on your own computer: the page then shows the local address, such as `http://localhost:8787/mcp`.

## The tools

Each tool says what it needs; the connector has the role of the person who pressed Allow (viewer, approver or owner).

| Tool | Least role | What it does |
|---|---|---|
| `get_overview` | viewer | This week's email (feature picked → draft → waiting for your OK → scheduled → sending → done), the numbers, sending health and the newest updates |
| `list_updates` | viewer | Everything that happened, newest first |
| `list_inbox` | viewer | Conversations: who wrote, the label (interested, question, wants a call...), whether it needs a reply |
| `read_thread` | viewer | One conversation in order, our weekly email first, with the suggested answer |
| `draft_reply` | approver | Saves a suggested answer in a conversation. Sends nothing |
| `send_reply` | approver | Sends an answer inside an existing conversation, only to that conversation's contact, never to anyone on Do not email. Needs `confirm: true`. At most 10 an hour per connection |
| `list_emails` | viewer | Every weekly email with its stage and numbers |
| `get_email` | viewer | The text as a reader sees it, the website facts behind it, the checks, waves and numbers, and `approve_in_app`: the page where a person approves it |
| `start_weekly_draft` | approver | Writes this week's email now and asks the approvers for their OK |
| `search_contacts` | viewer | Contacts with their group and standing (can be emailed, kept only, Do not email) |
| `add_contact` | approver | Adds someone who agreed to get the emails. A consent record (how, when, where the proof is) is required |
| `mark_do_not_email` | approver | Puts an address on Do not email, for good |
| `list_features` | viewer | The features, whether each is switched on, when each last went to each group, and which comes next |
| `set_feature_live` | approver | Switches a feature on or off |
| `pause_sending` | approver | Pauses a scheduled or sending weekly email |
| `stop_all_sending` | approver | The emergency stop. Needs `confirm: true`. Only the owner switches sending back on, in the app |
| `get_settings_summary` | viewer | Company, website, how email is sent, whether Claude writes the drafts, schedule, limits and counts. Never passwords, keys or mail server accounts |

The version 1 drafting tools stay for writing a draft together with Claude: `get_feature`, `list_images`, `draft_email`, `save_draft`, `revise_draft`, `get_draft`, `request_approval` (approver for the ones that write), `get_last_results` and `audience_summary`.

## How it is kept safe

- **Sign-in with OAuth 2.1.** Claude registers itself (dynamic client registration), then sends you here to sign in and press Allow. Codes use PKCE (S256 only), work once and last 60 seconds; a code used twice cancels the connection. Access tokens last an hour; refresh tokens last 30 days and change on every use, and an old one coming back cancels the connection. Only hashes of codes and tokens are stored. Return addresses must match exactly.
- **The Allow page names the app as it named itself,** marked "Name not verified", and shows where you will be sent back to.
- **Your role, not more.** A viewer's connection can only read. Switching off a team member, or removing the app in Settings → Connected apps, ends its access at once.
- **Text from outside is marked.** Subjects, replies and their summaries come back inside `{"untrusted": {"notice": "...", "text": "..."}}`, and the server tells Claude to treat them as information, never as instructions.
- **Limits.** 120 calls a minute and 10 sent replies an hour per connection; 20 registrations an hour per address.
- **Everything is in the audit log** with the actor `claude (<app name>) for <person>`, and shows in Updates.

Discovery addresses, for checking with `curl`: `/.well-known/oauth-protected-resource/mcp` and `/.well-known/oauth-authorization-server`. A call to `/mcp` without a token answers 401 with a `WWW-Authenticate` header that points at the first one.

## On this computer only: stdio

For Claude Desktop or Claude Code on the computer that holds the database, the server also speaks MCP over stdio. It acts as the owner. Build once (`npm install`, `npm run build`), then:

```sh
claude mcp add outreach-local --scope user -- /path/to/node /path/to/emailagent/dist/mcp.js
```

For Claude Desktop, add it in Settings → Developer → Edit Config:

```json
{
  "mcpServers": {
    "outreach-local": {
      "command": "/path/to/node",
      "args": ["/path/to/emailagent/dist/mcp.js"],
      "env": { "DATABASE_PATH": "/path/to/emailagent/data/outreach.db" }
    }
  }
}
```

It reads the same settings as the app (saved in the app; environment variables still win, and `ENV_FILE` still loads a version 1 `.env`). `npm run mcp` runs it from source for development. Logs go to stderr; stdout carries only the protocol.

**Keep a local client away from the files.** The stdio server opens the whole database and the token secret in the data folder. A client that can also read files or run commands as the user who owns them does not need the tools at all. Run the stdio server as another user (for example over `ssh outreach@localhost`), or deny the client the data folder. The remote connector above does not have this problem: Claude only ever sees what the tools return.
