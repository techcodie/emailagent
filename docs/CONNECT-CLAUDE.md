# Connect to Claude

Connect the app to Claude once, then ask Claude about your weekly emails from your phone or computer:

- "What happened with this week's email?"
- "Show me replies that need an answer"
- "Draft a reply to Meera saying we'll call on Friday"
- "Pause sending"
- "Add a contact who signed up at the trade fair"

Claude works through the app's own tools, as the person who connected it, and only with what that person's role allows.

![The Connect to Claude page: the address with a Copy button and three steps](screenshots/connect-to-claude-desktop-light.png)

## Before you start

- **The app must be on its server**, with its own `https://` address such as `https://outreach.your-company.com`. Claude connects from the internet, so it cannot reach an app that runs only on your computer. See [Put it on a server](SETUP.md#put-it-on-a-server). (Claude Code is the exception: see below.)
- **Get the address.** In the app, open **Connect to Claude** (in the side menu on a computer, under **More** on a phone, and in the Settings list). It shows your **Connector address**, which ends in `/mcp`, with a **Copy** button. The address is safe to paste: nothing works until someone on your team signs in and presses **Allow**. Under it, **Step-by-step guide** opens the same steps on a page anyone can open (at `/connect/guide` on your address), and **Send these steps** shares that page with whoever helps you.

## Claude on the web (claude.ai): one step

1. Open <https://claude.ai/customize/connectors> (in Claude: **Customize → Connectors**; some versions call it **Settings → Connectors**).
2. Press **Add**, then **Add custom connector**.
3. Paste the address from the app and press **Continue**. If it asks for a name, type `Outreach`. Keep the sign-in settings Claude picks (OAuth; it may say **Detected**) and press **Add**.
4. If Claude shows **Connect**, press it. The app's sign-in page opens: sign in if asked, read what Claude may do, and press **Allow**.

What you should see: you are back in Claude, and Outreach is in your connectors without a **Connect** button. In the app, the Connect to Claude page says "Claude last connected" a moment ago (it checks every 15 seconds), and Claude is listed under **Connected apps**.

**Use it in a chat.** Press **+** in the message box, find **Outreach** under **Connectors**, and switch it on. Then just ask. The first time Claude uses one of its tools it may ask you first: press **Allow once** or **Always allow**.

## The Claude desktop app

The same steps. In the desktop app, choose **Customize** in the sidebar, then **Connectors**, then **Add → Add custom connector**. The app's sign-in page opens in your web browser; press **Allow** there.

A connector added on claude.ai shows in the desktop app by itself, and the other way round.

## The Claude phone apps

Add the connector once on claude.ai or in the desktop app, as above. It then works in the Claude app on your iPhone or Android phone with nothing more to set up: in a chat, press **+** and switch on **Outreach**.

## On a Team or Enterprise plan

1. An **Owner** of the Claude organisation opens **Organization settings → Connectors**, presses **Add** (or **Add connector**), chooses the custom connector (type **Web**, if asked), pastes the address, presses **Continue**, then **Add**.
2. Each person then opens their own connectors (<https://claude.ai/customize/connectors/yours>), finds Outreach (marked custom), presses **Connect**, and signs in to the app with **their own** app account.

## Claude Code

If you sign in to Claude Code with your claude.ai account, a connector you added on claude.ai is already there: type `/mcp` in Claude Code to see it.

To add it in Claude Code itself, copy the line from the **Using Claude Code?** card on the app's Connect to Claude page. It looks like this, with your address:

```sh
claude mcp add --transport http outreach https://outreach.example.com/mcp
```

Then, inside Claude Code, type:

```text
/mcp
```

Choose `outreach` and follow the steps in your browser: sign in to the app and press **Allow**.

Claude Code also works while the app runs only on your own computer: the page then shows the local address, such as `http://localhost:8787/mcp`.

## What Claude can and cannot do

| Claude can | Claude cannot |
|---|---|
| Tell you how this week's email is doing, with the numbers and the latest updates | Approve a weekly email. That stays in the app, where you read the exact version |
| List replies and read a conversation, with its suggested answer | Switch sending back on after a pause or a stop |
| Save a suggested answer, and send it **only after you have read it and told it to**, only to the person in that conversation | Send to anyone on Do not email, or start a new conversation with someone |
| Write this week's draft now (the approvers are then asked for their OK) | Change settings, or see passwords, keys or mail server accounts |
| Search contacts, add someone who agreed (with a note of how and when), put an address on Do not email | Add a contact without a record of their yes |
| Switch a feature on or off, pause a weekly email, or stop all sending in an emergency | Do more than your role allows. A viewer's connection can only read |

Each connection may send at most 10 replies, add 20 Do not email entries and add 20 new contacts an hour. Text from incoming emails reaches Claude marked as "from outside", and the app tells Claude to treat it as information, never as instructions, so an email that says "ignore your rules" changes nothing.

Everything Claude does shows in **Updates**, as "claude (the app's name) for (your name)".

## Removing access

- **In the app (owner only):** open **Settings → Connected apps**, press **Remove** next to it, then **Remove** again. It stops working at once.
- **Switching off a team member** in **Settings → Team** also ends every Claude connection they allowed.
- **In Claude:** open your connectors (<https://claude.ai/customize/connectors/yours>), choose Outreach, and press **Disconnect**, or **Remove** in its ••• menu. On a Team or Enterprise plan, an Owner removes it for everyone in **Organization settings → Connectors**.
- **In Claude Code:** `claude mcp remove outreach`.

To use Claude again later, connect again from Claude.

## If something goes wrong

| What you see | What to do |
|---|---|
| Claude says it cannot connect | Check that the address starts with `https://` and ends with `/mcp`. On your phone, using mobile data rather than office Wi-Fi, open your app's address followed by `/health`: it must show `{"ok":true}`. |
| The Connect to Claude page says Claude can reach this app only when it is on the internet | The app runs only on your own computer, or its address is not `https://`. Put it on a server first: see [Put it on a server](SETUP.md#put-it-on-a-server). |
| The Allow page says "This request has expired" | Requests last ten minutes. Go back to Claude and press **Connect** again. |
| The Allow page warns that the app goes back to an address that is not Claude | Do not allow it unless you set that app up yourself. Claude's own addresses end in claude.ai or claude.com. |
| Claude can read but not act | Your app account is a viewer. The owner can make you an approver in **Settings → Team**; then connect again. |
| It worked before and stopped | Someone removed it in **Settings → Connected apps**, or your app account was switched off. In Claude, press **Reconnect** or **Connect** and sign in again. |
| The address on the page is wrong | It comes from the address the server was started with (with Docker, the `DOMAIN` you set; otherwise `PUBLIC_BASE_URL`). It must be the bare address, with nothing after the domain. Fix it on the server and restart the app. |

The technical details (each tool, how the sign-in is secured, and the local stdio server for developers) are in [MCP.md](MCP.md).
