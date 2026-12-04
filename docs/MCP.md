# Working on drafts from Claude Desktop or Claude Code (MCP)

The agent includes an MCP server. With it, Claude Desktop or Claude Code can work on a draft with you:

- look at the feature list;
- read a feature page;
- write or revise a draft;
- ask the approvers to look at it.

Its tools cannot read contacts, approve or send. A person still approves every email on the approval page.

The server speaks MCP over stdio. It opens the agent's SQLite database directly, so it runs on the machine that holds the database. That is also the limit of the promise above: the MCP server process loads the whole `.env` (with `TOKEN_SECRET` and `SMTP_URL`) and the whole database. The tools hold the line only if the client cannot read those files some other way. See [Keep the client away from the files](#keep-the-client-away-from-the-files).

## Before you start

1. In the project folder, run `npm install` and `npm run build`. Clients start the built file `dist/mcp.js`.
2. Make sure `.env` works: `outreach check` should show no FAIL lines.
3. Note three absolute paths, because clients do not load your shell's settings:
   - Node: the output of `which node`, for example `/Users/you/.nvm/versions/node/v22.23.3/bin/node`;
   - the server: `/Users/you/emailagent/dist/mcp.js`;
   - the settings: `/Users/you/emailagent/.env`.

`ENV_FILE` tells the server which settings file to load. Relative paths inside it (`DATABASE_PATH`, `FEATURES_FILE`, `OUTBOX_DIR`) are read from the folder that holds the file, so it does not matter where the client starts the server.

## Claude Desktop

Open the config file from Settings → Developer → Edit Config. It lives at:

- macOS: `~/Library/Application Support/Claude/claude_desktop_config.json`;
- Windows: `%APPDATA%\Claude\claude_desktop_config.json`.

Add the server:

```json
{
  "mcpServers": {
    "emailagent": {
      "command": "/Users/you/.nvm/versions/node/v22.23.3/bin/node",
      "args": ["/Users/you/emailagent/dist/mcp.js"],
      "env": { "ENV_FILE": "/Users/you/emailagent/.env" }
    }
  }
}
```

Restart Claude Desktop. The ten tools below then appear under "emailagent".

## Claude Code

Add it once for your user:

```sh
claude mcp add emailagent --scope user -e ENV_FILE=/Users/you/emailagent/.env -- /Users/you/.nvm/versions/node/v22.23.3/bin/node /Users/you/emailagent/dist/mcp.js
```

To set it up for one project instead, put the same settings in that project's `.mcp.json`:

```json
{
  "mcpServers": {
    "emailagent": {
      "type": "stdio",
      "command": "/Users/you/.nvm/versions/node/v22.23.3/bin/node",
      "args": ["/Users/you/emailagent/dist/mcp.js"],
      "env": { "ENV_FILE": "/Users/you/emailagent/.env" }
    }
  }
}
```

`claude mcp list`, or `/mcp` inside a session, shows whether it is connected.

## When the database is on your server

If the agent runs on a VPS, the MCP server must run there too. A client on your laptop can start it over SSH, as long as you log in with a key and no password prompt. On the server, use the absolute path to Node:

```json
{
  "mcpServers": {
    "emailagent": {
      "command": "/usr/bin/ssh",
      "args": ["-T", "outreach@outreach.example.com", "ENV_FILE=/srv/emailagent/.env /usr/bin/node /srv/emailagent/dist/mcp.js"]
    }
  }
}
```

The MCP server and `serve` can use the database at the same time.

## Keep the client away from the files

The tools never hand out contacts and cannot approve. But a client that can also read files or run commands as the user who owns `.env` and `data/` does not need the tools: it could read the contacts straight from the database, and with `TOKEN_SECRET` it could sign an approval link. So:

- **Run the MCP server as another user.** The SSH setup above does this when the client runs on your laptop and the files are on the server. On one machine, create a user such as `outreach` that owns the project folder, and let the client start the server as that user, for example with `"command": "/usr/bin/ssh", "args": ["-T", "outreach@localhost", "ENV_FILE=/srv/emailagent/.env /usr/bin/node /srv/emailagent/dist/mcp.js"]`. The agent keeps `.env` and the database readable by their owner only (`0600`, in a `0700` data folder), so your own user, and any client running as you, cannot read them.
- **Use a client with file or shell tools only outside that folder,** or deny it the project's `.env`, the `data/` folder and the `sqlite3` command in the client's permission settings. Deny rules are a second line only: a shell command can still read whatever the user can read.
- **Never point `ENV_FILE` at a settings file that a client can open,** and never paste `.env` or the database into a chat.

## The tools

| Tool | What it does | What it changes |
|---|---|---|
| `list_features` | The segments; the features with status, page, audience, priority and cleared images; when each went to each segment; and the next weekly pick | Nothing |
| `get_feature` | Reads the feature page now. Returns its title, headings, a text excerpt, facts copied word for word from it (taken without AI), the cleared images and the writing rules | Nothing (it reads your site) |
| `list_images` | Every image listed for a feature, and whether it is cleared for email | Nothing |
| `draft_email` | Runs the weekly pipeline with the server's own writer: pick, read, facts, write and QA. It saves a draft but does not ask for approval. A feature it is asked for must have an approved image and must not have gone to the group within `REPEAT_GAP_WEEKS` (8 weeks) | Saves a campaign; counts against the AI budget |
| `save_draft` | Saves an email the client wrote: subject, preheader, three paragraphs, link text, an optional cleared image, the facts with their quotes (4 to 40 words each), and a claim map. It refuses a feature without an approved image, or one that went to the group within `REPEAT_GAP_WEEKS`. The page is read again and every quote checked word for word. Facts that fail are dropped, then QA runs; a claim that rests on a dropped fact blocks the draft. Without an AI model on the server, every sentence of the paragraphs must be in the claim map | Saves a campaign as a draft, or as blocked |
| `revise_draft` | Changes the wording or image of a draft, blocked or pending campaign, and checks it again. A pending campaign goes back to draft, and its approval links stop working | Updates the campaign |
| `get_draft` | One campaign: wording, facts, claim map, QA result, the plain-text email as a sample reader sees it, and the next step | Nothing |
| `request_approval` | Emails the approvers a preview and the link to the approval page. Only for a draft that passed QA. It returns how many approvers were emailed, not their addresses | Emails the approvers |
| `get_last_results` | Totals for recent campaigns: sent, bounces, complaints, unsubscribes and clicks, with rates | Nothing |
| `audience_summary` | Contacts per segment and how many can be emailed, the "do not email" list by reason, and whether sending is stopped. Counts only | Nothing |

A typical session:

1. `list_features`, then `get_feature`.
2. `save_draft` with your own wording, or `draft_email` to let the pipeline write.
3. `get_draft`, and `revise_draft` if QA asks for changes.
4. `request_approval`. A person then approves on the page.

You can simply ask, for example:

- "Draft this week's email about the fabric library for fashion designers."
- "How did last week's email do?"

## What the AI can and cannot do

It can:

- read the feature list, the image list and the feature pages, but only on `SITE_URL` and `SITE_ALLOWED_HOSTS`;
- save and revise drafts, which go through the same quote check and QA as the weekly run;
- email the approvers a request;
- see totals: results, and counts of contacts and of the "do not email" list.

Through the tools, it cannot:

- **See contacts.** No names, addresses, or who clicked or unsubscribed. (This holds only while the client cannot open the database itself: see [Keep the client away from the files](#keep-the-client-away-from-the-files).)
- **Approve, reject, send or test-send,** or pause, resume or cancel a campaign. A person does those on the approval page, on the admin page or with the `outreach` command.
- **Change the records:** the "do not email" list, consent records, contacts, settings or `features.yaml`.
- **Choose the link,** which is always the feature page, or use an image that is not cleared.
- **Repeat a feature** to the same group within `REPEAT_GAP_WEEKS`. Only a person can, with `outreach draft --feature <id>`; the draft then says so to the approver.
- **Get round the checks.** A blocked draft cannot be approved, and an approval covers only the exact content the approver saw.

Everything it does is in the audit log, with the actor `mcp-client (<the client's name>)`.

## Good to know

- **`draft_email` can take a minute or two** with Claude: three model calls, plus rewrites if QA asks for them. If your client gives up waiting, use `get_feature` and `save_draft`, or run `outreach draft` in a terminal.
- **Errors come back as plain sentences,** for example the fix for missing Anthropic credentials.
- **Logs go to stderr,** which clients show as the server's log. Stdout carries only the protocol.
- **`npm run mcp`** runs the server from source (`tsx src/mcp.ts`), for development.
