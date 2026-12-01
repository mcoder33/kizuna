# AGENTS.md — guide for AI agents

You are an AI agent working with Kizuna (internal name `pagent`): a daily planner where people write tasks in plain language and a language model turns them into tasks, meetings and notes. This file tells you how to set it up for a person, what to ask them, and how to work on the code.

People will often just give you the repository link and say “set it up”. Follow **Setup playbook** below. Ask questions in the person's language.

## Ground rules

- Ask before anything that changes the outside world: buying or configuring a server or domain, writing DNS records, creating bots or Google Cloud projects, pushing to `main` (it deploys), deleting data.
- Never print, commit or paste secrets (API keys, bot tokens, `.env`, signing keys). Put them in `.env` on the machine that runs Kizuna, or in **Settings → Keys** in the app.
- Kizuna works without any API key (`PAGENT_AI_PROVIDER=fallback`): entries are saved as written, without smart parsing of dates, people and splitting. A model makes it much better but is optional, so don't block setup on it.

## Setup playbook

### 1. Ask the person

Ask only what you need for the path they choose. Defaults are in brackets.

1. **Where should it run?** On this computer for themselves [default], or on a server so it is reachable from a phone, Telegram and AI agents.
2. **For a server:** do they already have one (Linux, SSH access) and a domain? The domain is needed for HTTPS, the Android app, ChatGPT/Claude connectors and Google Calendar.
3. **Which language model parses entries?** None [basic mode, no parsing], OpenRouter (one key, many models), OpenAI, Gemini, or a local `codex`/`claude` CLI already signed in on that machine.
4. **Optional channels** — each needs something from the person:
   - Telegram bot: a token from @BotFather;
   - Google Calendar: a Google Cloud OAuth client (web application) with redirect URI `https://<domain>/api/calendar/google/callback`;
   - voice conversation: an OpenAI or Gemini key;
   - AI agents over MCP: nothing extra, works once there is HTTPS;
   - Android app: works with the published APK only for `yourkizuna.com`; for their own domain they need their own build (see `android/README.md`).
5. **Time zone** for server-side schedules [`Europe/Samara`; each person can also set their own in settings].

### 2. Run locally

Requirements: Node.js 22 or 24 (`engines` in `package.json`), git. `better-sqlite3` is a native module, so `npm ci` needs a working build toolchain if no prebuilt binary matches.

```sh
git clone https://github.com/mcoder33/kizuna.git && cd kizuna
npm ci
cp .env.example .env        # then fill in what the person chose
npm run dev                 # http://127.0.0.1:3000
```

The first account to register becomes the administrator. Keys can be set either in `.env` or later in **Settings → Keys** as the administrator. Data lives in SQLite at `data/pagent.sqlite` (`PAGENT_DB_PATH`).

Check it works: `curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:3000/login` → `200`.

### 3. Run on a server

There is no installer. The production setup that `deploy.sh` expects:

- code in `/opt/kizuna/app`, data in `/opt/kizuna/data`, settings in `/opt/kizuna/.env` (mode 600), all owned by user `kizuna`;
- a systemd unit `kizuna` running `node server/index.js` from `/opt/kizuna/app` as `kizuna`, `Restart=always`, `EnvironmentFile=/opt/kizuna/.env`;
- a reverse proxy with HTTPS (the author uses Caddy: `<domain> { reverse_proxy 127.0.0.1:3000 }`) that forwards **all** paths, including `/mcp`, `/oauth/*` and `/.well-known/*`;
- in `/opt/kizuna/.env`: `HOST=127.0.0.1`, `PORT=3000`, `PAGENT_DB_PATH=/opt/kizuna/data/pagent.sqlite`, `PAGENT_SECURE_COOKIES=on`, `PAGENT_PUBLIC_URL=https://<domain>`, plus the model and channel keys.

Write the unit and proxy config for the person, show them, and apply only after they agree. Then open `https://<domain>/login`, register the admin account, and confirm `https://<domain>/.well-known/oauth-protected-resource` returns JSON with `"resource":"https://<domain>/mcp"`.

**Deploying updates.** `deploy.sh` rsyncs the working tree to the server, runs `npm ci --omit=dev` when `package-lock.json` changed, installs journald limits and a systemd drop-in via `ops/install-observability.sh` (needs systemd ≥ 245), restarts `kizuna` and waits for `/login` to answer 200. It targets the author's server by default; for another server set `KIZUNA_SERVER=root@<host>` (and `KIZUNA_PATH` if needed). The GitHub workflow `.github/workflows/deploy.yml` runs it on every push to `main` with the `DEPLOY_SSH_KEY` secret and pinned server host keys — a fork must replace both.

### 4. After setup, tell the person

- the address and that the first registered account is the admin;
- how to connect AI agents: **Settings → AI agents (MCP)**, address `https://<domain>/mcp`;
- Telegram: **Settings → Telegram → Connect** (each person links their own account);
- where data and settings live, and how to back up `data/pagent.sqlite`.

## Working on the code

### Layout

| Path | What |
|---|---|
| `server/index.js` | Express app: middleware order, all routes, settings registry (`env` keys editable in Settings → Keys) |
| `server/db.js` | SQLite schema, migrations (run on start), ledger queries |
| `server/ai.js`, `server/classifier.js`, `server/openrouter.js`, `server/gemini.js`, `server/cli-*.js` | parsing entries with a model; `fallback` works without one |
| `server/accounts.js`, `server/security.js` | accounts, sessions (`pagent_session` cookie), Origin checks, `PAGENT_PUBLIC_URL` |
| `server/mcp.js`, `server/oauth.js`, `server/agent-connections.js` | MCP server at `/mcp`, OAuth 2.1 for agents, personal tokens `kz_…` |
| `server/telegram*.js`, `server/calendar.js`, `server/google-calendar.js` | Telegram bot, calendars |
| `server/android.js` | `assetlinks.json` and `/share` for the Android app |
| `public/` | the web app without a build step: `app.html` + `app.js` (main app), `hello.html` (landing), `*-download.html` |
| `public/i18n-catalog.js`, `public/*-i18n.js` | translations, see below |
| `android/` | Android app (Trusted Web Activity); build and release in `android/README.md` |
| `desktop/macos/` | Mac app; `desktop/macos/README.md` |
| `tests/*.test.js` | unit and API tests (`node:test`) |
| `tests/*.spec.js` | browser tests (Playwright) |
| `docs/`, `ops/` | design notes, monitoring and observability |

### Rules that bite

- **Seven languages.** Every user-visible string is a Russian source key with translations into `en`, `es`, `pt-BR`, `de`, `fr`, `ja`. Add new ones in a `public/*-i18n.js` file (see `agents-i18n.js`) and register it in `i18n-catalog.js`. Tests check that all locales have the same keys. In HTML, mark text with `data-i18n="<exact Russian text>"`.
- **Guest language follows the device time zone first**, then the browser language. Browser tests that check translations must set `timezoneId: 'UTC'`.
- **Agent tokens only open tool routes.** A bearer token (`agent-connections.js`, `API_ROUTES`) opens `/mcp` and a short list of `/api` routes. Don't widen that list without a reason; the `/api/agents` management routes must stay cookie-only.
- **Code comments, commit messages and PR descriptions are in Russian.** Commit messages explain why, what changed and how it was checked.

### Tests

```sh
npm test                                           # unit tests; the deploy runs exactly this
npx playwright test tests/<file>.spec.js           # one browser test file
npx playwright test -c playwright.i18n.config.js   # translation tests (UTC time zone)
```

Browser tests start the app on `E2E_PORT` (3001), a fake model on `E2E_FAKE_PORT` (3099) and use `PAGENT_E2E_DB` (`/tmp/pagent-e2e.sqlite`). If anything else may run tests at the same time, set **all three** to unique values, otherwise the runs wipe each other's database.

The full browser suite currently has failures that also happen on `main`. Before blaming your change, run the same tests on a clean checkout of `main` and compare the lists.

### Shipping

- A push to `main` is a release: GitHub Actions runs `npm test` and deploys. Check with `gh run list --workflow deploy.yml` and `gh run view <id>`. If a flaky unit test fails, rerun with `gh run rerun <id> --failed`.
- Don't run `./deploy.sh` from your machine for the author's production.
- Several agents often work in this repository at once. Work in your own branch or worktree, check `git status` before committing, and commit only your own files.
