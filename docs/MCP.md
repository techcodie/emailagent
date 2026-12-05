# The Claude tools (MCP)

This is the technical reference for the app's MCP server: what each tool does, how the connection is signed in and kept safe, and the local stdio server. **To connect Claude, follow [CONNECT-CLAUDE.md](CONNECT-CLAUDE.md)**: Claude on the web, desktop and phone in three steps, and the one line for Claude Code.

Claude works through these tools as the person who connected it, and only with what that person's role allows. Claude can never approve a weekly email, switch sending back on or change settings. Those stay in the app. It sends a reply only when a person has read the exact words and told it to.

## Two ways in

| | Remote connector | Local stdio |
|---|---|---|
| For | Claude on the web, desktop and phone; Claude Code | Claude Desktop or Claude Code on the computer that holds the database |
| Address | `https://<your server>/mcp` (Streamable HTTP, `POST`, `GET` and `DELETE`) | `node dist/mcp.js` (`npm run mcp` from source) |
| Sign-in | OAuth 2.1, as a person with their role | None: it acts as the owner |
| Code | `src/mcp/http.ts`, `src/oauth/` | `src/mcp.ts` |

Both serve the same tools (`src/mcp/tools-v2.ts`, plus the version 1 drafting tools).

## Endpoints

| Path | What it is |
|---|---|
| `/mcp` | The MCP endpoint. Without a valid token it answers 401 with `WWW-Authenticate: Bearer resource_metadata="…"` |
| `/.well-known/oauth-protected-resource/mcp` | Protected resource metadata (RFC 9728) |
| `/.well-known/oauth-authorization-server` | Authorisation server metadata (RFC 8414). The issuer is the origin of `PUBLIC_BASE_URL` |
| `/oauth/register` | Dynamic client registration (RFC 7591) |
| `/oauth/authorize` | Starts sign-in, then the Allow page in the app (`/connect/allow`) |
| `/oauth/token` | Authorisation code (with PKCE) and refresh token grants |
| `/oauth/revoke` | Token revocation |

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
- **Text from outside is marked.** Subjects, replies, their summaries, the sender's name, updates about a reply and answers Claude drafted from a reply come back inside `{"untrusted": {"notice": "...", "text": "..."}}`, and the server tells Claude to treat them as information, never as instructions.
- **Limits.** 120 calls a minute, 10 sent replies, 20 Do not email entries and 20 new contacts an hour per connection; 20 registrations an hour per address.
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
