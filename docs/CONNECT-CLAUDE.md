# Connect to Claude

Connect the app to Claude once, and then ask Claude about your weekly emails from your phone or computer:

- "What happened with this week's email?"
- "Show me replies that need an answer"
- "Draft a reply to Meera saying we'll call on Friday"
- "Pause sending"
- "Add a contact who signed up at the trade fair"

Claude works through the app's own tools, as the person who connected it, and only with what that person's role allows.

![The Connect to Claude page: the address with a Copy button and three steps](screenshots/connect-to-claude-desktop-light.png)

## Before you start

- **The app must be on a public https address**, such as `https://outreach.your-company.com`. Claude on the web and on your phone cannot reach an app that runs only on your laptop. [SETUP.md](SETUP.md) shows how to put it on a small server; with Docker it is one command.
- **Open Connect to Claude in the app** (in Settings, or the menu). It shows your address, which ends in `/mcp`, with a **Copy** button. The address is safe to paste: nothing works until someone on your team signs in and presses Allow.

## Claude on the web, the desktop app and your phone

It takes about a minute, and you do it once.

1. **In Claude, open Customize → Connectors.** Use claude.ai in a browser or the Claude desktop app. (Some versions of Claude call it Settings → Connectors.)
2. **Press + Add, then Add custom connector, and paste the address.** Press Continue. Call it "Outreach" if you like, keep the sign-in method as it is (OAuth), and press Add.
3. **Sign in to the app and press Allow.** Claude opens the app's sign-in page. Sign in if asked, read what Claude may do, and press **Allow**. If Claude shows a **Connect** button first, press it.

That is all. The connector now works in Claude on the web, in the desktop app and in the Claude phone apps, with nothing more to set up on the phone.

**Using it in a chat.** Press **+** at the bottom left of the message box, choose **Connectors**, and switch on **Outreach**. Then just ask.

**On a Team or Enterprise plan,** an owner of the Claude organisation adds the connector once, in Organization settings → Connectors. Each person then presses **Connect** next to it in Customize → Connectors, and signs in to the app with their own account.

<img src="screenshots/connect-to-claude-phone-dark.png" alt="Connect to Claude on a phone, in the dark theme" width="300">

## Is it working?

The Connect to Claude page shows a status line, for example "Claude last connected 5 minutes ago". Ask Claude "What happened with this week's email?" and it answers from the app.

Everything Claude does is in the Updates timeline and the audit log, with the name "claude (the app's name) for (your name)".

## What Claude can and cannot do

| Claude can | Claude cannot |
|---|---|
| Tell you how this week's email is doing, with the numbers and the latest updates | Approve a weekly email. That stays in the app, where you read the exact version |
| List replies and read a conversation, with its suggested answer | Switch sending back on after a pause or a stop |
| Save a suggested answer, and send it **only when you have read it and told it to**, only to the person in that conversation | Send a reply to anyone on Do not email, or start a new conversation with someone |
| Start this week's draft now (the approvers are then asked for their OK) | Change settings, see passwords or keys, or see mail server accounts |
| Search contacts, add someone who agreed (with a note of how and when), put an address on Do not email | Add a contact without a record of their yes |
| Switch a feature on or off, pause sending, or stop all sending in an emergency | Do more than your role allows. A viewer's connection can only read |

Text from incoming emails is passed to Claude marked as "from outside", and the app tells Claude to treat it as information, never as instructions. So an email that says "ignore your rules" changes nothing.

## Removing the connection

Open **Settings → Connected apps** and press **Remove** next to it (owner only). It stops working at once. You can also remove the connector inside Claude, in Customize → Connectors. Switching off a team member in Settings → Team also ends their Claude connection.

## Claude Code

Claude Code connects with one line. The Connect to Claude page shows it with your address:

```sh
claude mcp add --transport http outreach https://outreach.example.com/mcp
```

Then type `/mcp` in Claude Code, choose "outreach" and sign in. Claude Code also works while the app runs only on your own computer: the page then shows the local address, such as `http://localhost:8787/mcp`.

## On the same computer only: the stdio server

For Claude Desktop or Claude Code on the computer that holds the database, there is also a local server that talks over stdio. It acts as the owner, needs no sign-in, and is meant for a developer. Build once (`npm install`, then `npm run build`), then:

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

`npm run mcp` runs it from source. It reads the same settings as the app.

**Keep a local client away from the files.** The stdio server opens the whole database and the secret key in the data folder. A client that can also read files or run commands as the same user does not need the tools at all. Run the stdio server as another user, or deny the client the data folder. The connector above does not have this problem: Claude only ever sees what the tools return.

## If something goes wrong

- **Claude says it cannot connect.** Check that the address starts with `https://` and ends with `/mcp`, and that it opens in a browser on your phone (with mobile data, not your office Wi-Fi). The address the app uses for itself (`PUBLIC_BASE_URL`, set on the server or in Settings) must be the same one, with no extra path after the domain.
- **The Connect to Claude page says the app is only on this computer.** Claude on the web and phone needs the server first: see [SETUP.md](SETUP.md).
- **Claude can read but not act.** Your account is a viewer. The owner can make you an approver in Settings → Team, and you then connect again.
- **It worked before and stopped.** Someone may have removed it in Settings → Connected apps, or your account was switched off. Connect again from Claude.

The technical details (the tools, OAuth and the limits) are in [MCP.md](MCP.md).
