# Kizuna

**English** · [Русский](README.ru.md)

Kizuna is a daily planner you write to the way you talk.

> Call with Anya tomorrow at 11, and the estimate has to go out today.

Kizuna splits that sentence into two tasks. The estimate lands on today's list, and the call with Anya goes into tomorrow's plan at 11:00.

When actions share a goal, Kizuna groups them as subtasks. For example, “Tomorrow at 11, review the estimate with Anya and send Igor the results” creates two steps for tomorrow with one reminder for the main task.

**[Try Kizuna in your browser →](https://yourkizuna.com/)** · You can start right after signing up. There are apps [for Mac](https://yourkizuna.com/public/mac-download.html) and [for Android](https://yourkizuna.com/public/android-download.html), and you can connect Kizuna to ChatGPT, Claude and other AI agents.

[![Kizuna's “Today” screen in the autumn theme: a capture field on top, the schedule and tasks for the day below.](docs/design/workshop/today-day.jpg)](https://yourkizuna.com/)

## Agent-first setup

You don't have to read the rest of this page to run your own Kizuna. Give the repository link to your AI coding agent (Claude Code, Codex, Cursor and so on) and say:

> Set up Kizuna for me from https://github.com/mcoder33/kizuna — follow AGENTS.md.

[AGENTS.md](AGENTS.md) is written for the agent. It explains how to run Kizuna locally or on a server, which settings exist, and which questions to ask you before changing anything: your domain, which language model to use, whether you want Telegram, Google Calendar or the Android app.

## What you can do in Kizuna

- **Plan your day.** In “Today”, meetings sit at their hours and tasks without a fixed time have their own list. An idea you want to come back to can go to “Notes”.
- **Ask for help.** Invite someone into a shared circle and write “Anya — send the estimate by Friday”. Anya can answer “Take”, and you'll see that you are waiting on her.
- **Remember what you got done.** Tap the circle next to a finished task. “Done” shows what you closed today and which meetings happened this week.
- **Hand it to an agent.** Tell ChatGPT or Claude “add a call tomorrow at 11 to Kizuna” or ask “what's on today?”. The agent works with the same planner.

## When a thought comes on the go

**In Telegram**, forward a message to the connected bot to turn it into a task. You can find it later right in the chat. [How search works](docs/telegram-task-search.md)

The bot sends alerts enabled in the **Phone** column. On days with a scheduled morning report, it replaces the short digest and individual untimed reminders. Timed reminders still arrive. In the chat, you can complete a task, snooze its reminder for 15 minutes, an hour or until the same time tomorrow, or cancel the reminder and keep the task open. Turn off this channel under **Settings → Notifications → Telegram notifications**.

**On a Mac**, press ⌘⇧Space while Kizuna is running. A small capture window opens, and the task appears in the same planner. [Download Kizuna for Mac](https://yourkizuna.com/public/mac-download.html)

**On Android**, tap “Share” → “Kizuna” in any app: the text or link lands in the capture field. A long press on the Kizuna icon opens the capture shortcut. The app shows the same website full-screen, so everything new on the site appears in the app right away. Android 8 or later. [Download Kizuna for Android](https://yourkizuna.com/public/android-download.html)

## Kizuna in ChatGPT, Claude and other agents

Kizuna has an MCP server at `https://yourkizuna.com/mcp` (on your own server, `https://<your-domain>/mcp`). Any AI agent can use it to add a task, read the day plan, search entries and mark tasks done. The address, ready-made setup and the list of connected agents are in **Settings → AI agents (MCP)**.

- **ChatGPT**: Settings → Apps → Advanced settings, turn on Developer mode, then Create. Paste the MCP address and choose OAuth sign-in.
- **Claude** (claude.ai, desktop app): Settings → Connectors → Add custom connector, paste the MCP address.
- **Claude Code**: `claude mcp add --transport http kizuna https://yourkizuna.com/mcp`, then `/mcp` and sign in.
- **Codex**: add a `[mcp_servers.kizuna]` block with `url = "https://yourkizuna.com/mcp"` to `~/.codex/config.toml`, then run `codex mcp login kizuna`.
- **Cursor**: add `{ "mcpServers": { "kizuna": { "url": "https://yourkizuna.com/mcp" } } }` to `~/.cursor/mcp.json`.
- **An agent without OAuth or your own script**: create a personal token in settings and send it as `Authorization: Bearer kz_…`.

Agent tools: `add_entry` (capture), `get_day` (day plan), `search_entries` (search), `complete_task` (mark done).

The agent signs in with OAuth: Kizuna shows a consent page that says who is asking for access and where it will go. The agent only works with the planner of the person who connected it: it reads the day plan, searches, adds and completes tasks. The rest of the API is closed to it. You can disconnect an agent in settings, and “Sign out on all devices” disconnects all agents at once.

## Running from source

You need Node.js 22 or 24.

```sh
git clone https://github.com/mcoder33/kizuna.git
cd kizuna
npm ci
cp .env.example .env
npm run dev
```

Open `http://127.0.0.1:3000` and create a local account. The basic mode works without an API key. To have a language model parse your entries, configure a provider. Data is stored in SQLite at `data/pagent.sqlite`.

For a direct connection to DeepSeek Flash, set `DEEPSEEK_API_KEY` and `PAGENT_AI_PROVIDER=deepseek` in `.env`. You can also enter the key and choose **DeepSeek Flash** in the admin panel. The saved provider takes precedence over `.env`. Kizuna tracks token counts for these calls. Their cost is excluded from the monthly dollar limit because the API does not report the amount charged.

### Tests

```sh
npm test                                           # unit tests, the same ones the deploy runs
npm run test:e2e                                   # browser tests (Playwright)
npx playwright test -c playwright.i18n.config.js   # translation tests: their own config with the UTC time zone
```

By default the browser tests use ports 3001 and 3099 and the database `/tmp/pagent-e2e.sqlite`. To keep parallel runs (for example from different worktrees) from wiping each other's database, set all three values:

```sh
E2E_PORT=3021 E2E_FAKE_PORT=3119 PAGENT_E2E_DB=/tmp/pagent-e2e-x.sqlite npx playwright test
```

[Server settings](.env.example) · [Guide for AI agents](AGENTS.md) · [macOS build](desktop/macos/README.md) · [Android build](android/README.md) · [Project docs](docs/) · [Archive of prototypes and decisions](https://github.com/mcoder33/kizuna/blob/874c579bcf30410c40d8bf82aacb5d88549f46cf/README.md)

The interface, code comments and commit messages are mostly in Russian; the app itself is available in seven languages.
