# shipcheck-ai

[![npm](https://img.shields.io/npm/v/shipcheck-ai)](https://www.npmjs.com/package/shipcheck-ai) [![license](https://img.shields.io/badge/license-MIT-blue)](LICENSE)

**Your coding agent says "done". shipcheck-ai checks whether the feature actually works.**

shipcheck-ai gives Claude Code (and other coding agents) a QA teammate. After the agent builds a feature, it opens your app in a real browser, uses the feature like a person would, and watches **both sides at once**:

- **Frontend:** what the page shows, console errors, failed requests and what the server replied
- **Backend:** your server's log lines and stack traces **from the same click, in the same second**

Then it tells the agent exactly what broke and where, so the agent can fix it before you ever see it.

```
You:    "Add a way to invite a teammate"
Agent:  builds it ... then tests it with shipcheck-ai:

        step 3 "invite the same email twice"
        ✗ 2 problems
          network      POST /api/invites → 500 in 41 ms   reply: {"error":"Internal Server Error"}
          backend:api  UniqueViolation: duplicate key value violates "invites_email_key"
                         at create_invite (routers/invites.py:42)      ← same click

Agent:  fixes routers/invites.py → tests again → ✓ PASS → saves a Playwright test
```

**No API key. No account. No cloud.** Your agent does the thinking; shipcheck-ai is its eyes and hands, and everything runs on your computer.

---

## Why

Coding agents can write a whole feature in minutes, but they're bad at checking it:

- They say "it should work now" without opening the app.
- Browser tools for agents (Playwright MCP, Chrome DevTools MCP) only see the **browser**. When the page shows "Something went wrong", the real reason is in the **backend log**, which they never look at.
- Cloud testing services need an account and an API key, and they send your app through their servers.

shipcheck-ai puts the browser, the network and your backend logs on **one timeline**, so "it broke" becomes "this click sent this request, the server crashed on line 42, here's the stack trace".

## How it compares

| | Sees the page | Sees backend logs | Links a click to its log line | Runs locally, no key | Saves a repeatable test |
|---|---|---|---|---|---|
| Playwright MCP / CLI | ✓ | – | – | ✓ | ✓ (you write it) |
| Chrome DevTools MCP | ✓ | – | – | ✓ | – |
| Cloud AI testing services | ✓ | some | – | – (account + key) | ✓ |
| **shipcheck-ai** | ✓ | ✓ | ✓ | ✓ | ✓ (written for you) |

shipcheck-ai is built on Playwright. It doesn't replace it, it adds the backend half and the agent workflow.

---

## Quick start (2 minutes)

You need Node 20+ and a coding agent (Claude Code works today).

```bash
npm install -D shipcheck-ai   # 1. add it to your project
npx shipcheck-ai init         # 2. set it up
```

> On npm: [shipcheck-ai](https://www.npmjs.com/package/shipcheck-ai). For the newest code from GitHub instead: `npm install -D github:maazrehman99/shipcheck-ai`

`init` looks at your project, works out how it starts, and teaches your agent to use shipcheck-ai. The first test downloads a browser once (about 150 MB), unless you already have Google Chrome. Then just ask:

> **"Test my change with shipcheck"**

With Claude Code you often don't even have to ask: when Claude finishes changing app files, a hook reminds it to test before it says it's done.

### What `init` does

1. **Finds your app.** It reads `package.json`, `requirements.txt`, `pyproject.toml`, `docker-compose.yml` and friends to find the frontend, the backend, their start commands and their ports. It knows Next.js, Vite, React, Vue, Svelte, Astro, Angular, Express, Fastify, NestJS, FastAPI, Django, Flask, Rails, Laravel, Go, Spring Boot, Docker Compose and monorepos (npm/Yarn/pnpm workspaces).
   - **Monorepos:** it starts the main web app plus the backends, and leaves admin panels, docs and mobile apps off until you switch them on. If two apps want the same port, one is moved.
   - **Backends in another repo:** if your `.env` points at a local service outside the repo (say `API_URL=http://localhost:7272`), shipcheck checks that it's up and tells you how to see its logs.
   - **Missing settings:** it tells you when `.env` is missing or lacks settings from `.env.example`. It shows the names only, never the values.
2. **Writes `shipcheck.config.json`.** It's short and readable; check it once.
3. **Teaches your agent:**
   - **Claude Code:** a skill, a QA subagent (`.claude/agents/shipcheck.md`) and a reminder hook.
   - **Codex and other agents:** a section in `AGENTS.md`.
4. **Adds `.shipcheck/` to `.gitignore`.** Test runs, screenshots and browser sign-ins stay on your machine.

---

## What happens during a test

```
 your agent                     shipcheck-ai                          your app
 ──────────                     ────────────                          ────────
 reads the git diff
 plans 3–6 user steps   ──►   starts your dev servers  ───────────►  frontend + backend
                              opens a real browser
 "click Invite"         ──►   clicks, records everything  ─────────►  POST /api/invites
                              reads server output       ◄───────────  500 + stack trace
 "check"                ──►   "✗ backend crashed at invites.py:42"
 fixes the code, tests again
 "report", "save-test"  ──►   report.html + a Playwright test
```

1. **Look at the change.** `shipcheck changed` lists changed files as frontend, backend or config, so the agent tests what changed instead of the whole app.
2. **Act like a user.** `look` gives the agent a short outline of the page (`button "Invite" [ref=e12]`). It then uses `click e12`, `fill e7 "sam@example.com"`, `press Enter` and `viewport phone`.
3. **Prove it.** `expect text "Invite sent"`, `expect url /team`.
4. **Check every side.** `check` lists problems from the browser, the network, sockets and the backend for that step.
5. **Report and keep it.** `report` writes an HTML report with screenshots. `save-test` writes a normal Playwright test that reruns later **without AI**: fast and free.

### Checking the database (read-only)

The page saying "Saved" doesn't prove anything was saved. If your config has a database, the agent can look:

```bash
shipcheck db "select id, email, status from invites order by id desc limit 3"
shipcheck expect db "select count(*) from invites where email = 'sam@example.com'" 1
```

- Postgres, MySQL/MariaDB and SQLite. `init` finds `DATABASE_URL` in your `.env` files. The URL stays in the env file and is never printed.
- **It can't change data.** Every query runs in a read-only transaction (SQLite: a read-only file handle) with a 5 s time limit and is rolled back. Write statements and multiple statements are refused before they reach the database.
- Columns that look secret (`password`, `token`, `hash`, …) are shown as `•••`.
- MySQL needs `npm install -D mysql2`. Postgres (`pg`) and SQLite are built in.

```jsonc
"db": [{ "name": "db", "url": "${DATABASE_URL}", "envFile": ".env.local" }]
// or build it from separate settings in another repo's env file:
"db": [{ "name": "api", "url": "postgres://${PG_USER}:${PG_PASSWORD}@localhost:${PG_PORT}/${PG_DB}", "envFile": "../api/.env" }]
```

### Test accounts and passwords

Passwords never go into the chat, the report or a saved test:

```bash
shipcheck secret set TEST_PASSWORD        # you type it; it's hidden and saved in .shipcheck/secrets.json (git-ignored)
shipcheck fill e5 "{{secret:TEST_PASSWORD}}"
```

Anywhere the value shows up later (page text, server logs, replies), it's replaced with `•••`. Saved tests read it from `SHIPCHECK_SECRET_TEST_PASSWORD`. Screenshots are pictures and can't be scrubbed, so don't put secrets on screen.

### How a click is matched to a backend log line

- shipcheck-ai starts your servers itself (or reads the log files and log commands you list), so it sees every line they print, with the time.
- Each request from the page carries a hidden `x-shipcheck-id` header. If your backend logs it, or you use OpenTelemetry, the match is exact.
- Otherwise it matches by time and by the API path in the log line, which is usually enough.
- Stack traces are kept together with their error line.

---

## When it runs

| Mode | When | Uses AI? |
|---|---|---|
| **Automatic** (Claude Code) | When Claude finishes a change to app files. Skipped if only docs changed | yes |
| **On request** | "test this", or run the commands yourself | yes |
| **Replay** | `npx playwright test tests/shipcheck/` replays saved tests | **no** |

The background helper sits idle and stops itself after 30 minutes without use.

## Backend not on your machine?

That works too.

| Your setup | What to do |
|---|---|
| Everything local | nothing |
| Frontend local, API on staging | add the host to `safety.allowHosts` and add a log command, e.g. `ssh staging docker logs -f api`, `kubectl logs -f deploy/api`, `aws logs tail /ecs/api --follow`, `fly logs` |
| No access to server logs | it still tests the browser and network side and says the backend view is limited |
| Production | blocked unless you add its host yourself. Please don't. |

shipcheck-ai never stores cloud keys; log commands use the tools you're already signed in to.

## Safety

- **It never tests the wrong copy of your app.** If the port is already taken by a server started from a different folder (another branch or worktree), shipcheck stops and tells you which one, instead of quietly testing it. Linux and macOS check the folder. Windows can't tell, so it only warns.
- If your app is already running and writes its output to a file, shipcheck reads that file (Linux). If the output goes to a terminal, it says the backend logs aren't visible.

- It only opens `localhost` unless you allow another host.
- Secrets are hidden in reports: passwords and tokens in request bodies, and secret-looking URL values (`?token=`, `?code=`, `#k=`).
- Saved tests use `CHANGE_ME` placeholders instead of real secrets.
- The helper only listens on `127.0.0.1`, with a random port and token.
- It doesn't change how your app behaves. Only the main page's own requests get the id header, so cross-origin calls, CORS and iframes are left alone.

---

## Commands

```
setup      init · detect · changed
session    up · down · status · new "<name>" · step "<what the user does>"
           check [--all] · allow "<pattern>" "<why>" · report · save-test · logs [--errors]
browser    open <url|/path> · look · click · fill · type · press · hold · select · tick
           upload · wait · back · reload · viewport <phone|tablet|desktop> · shot · js
proof      expect text | no-text | url | title | visible | hidden | value | count
```

`<t>` (what to act on) can be a ref from `look` (`e12`), a Playwright selector (`#email`, `role=button[name="Save"]`) or visible text (`"Save"`).
`allow` marks a problem you expect, like a 400 you're testing on purpose, so it doesn't count as a failure.
Run `shipcheck help` for the full list.

## Config

```jsonc
{
  "app": { "url": "http://localhost:5173" },
  "services": [
    { "name": "web", "role": "frontend", "cmd": "npm run dev", "cwd": "frontend", "url": "http://localhost:5173" },
    { "name": "api", "role": "backend",  "cmd": "python -m uvicorn app.main:app --reload --port 8000", "cwd": "backend", "url": "http://localhost:8000" }
  ],
  "logs": [
    { "name": "db", "cmd": "docker compose logs -f --no-color --since 1s db" },
    { "name": "worker", "file": "logs/worker.log" }
  ],
  "browser": { "headless": true, "viewport": "desktop" },
  "safety": { "allowHosts": [] },
  "hook": "remind"          // "off" to turn the Claude Code reminder off
}
```

`start` per service: `auto` (default) uses the app if it's already running, otherwise starts it; `always` always starts it; `never` only attaches.

---

## FAQ

**Do I need an API key or a subscription for shipcheck-ai?**
No. It has no AI model inside. It uses the coding agent you already have.

**Which agents work?**
- **Claude Code:** tested. Given only "check adding todos works and fix what's broken", Claude called the shipcheck QA subagent by itself, found the bug from both the browser and the backend log, and fixed it.
- **Codex and other agents that read `AGENTS.md`:** they get instructions and plain shell commands, so they should work, but they haven't been tested yet.

**Does it replace my tests?**
No. It helps the agent check new work like a person would, then turns that check into a normal Playwright test you keep.

**Can it read my database?**
Yes, read-only: see *Checking the database*. It can't change data.

**Is my code sent anywhere?**
Not by shipcheck-ai. Everything stays on your computer. (Your coding agent talks to its own provider as usual.)

**Windows, macOS, Linux?**
It's written to work on all three. So far it has been tested on Linux.

**Mobile apps?**
Not yet. Android and iOS simulator support are planned.

## Status

**v0.1, early.** It works end to end on real apps. Expect rough edges, and please open an issue when it guesses your app wrong.

What has been tested:

- **Automated tests:** unit tests plus a full browser test on an example app with a planted bug.
- **A real app:** a full-stack Node app with WebSockets and sandboxed previews, where it found 2 real bugs.
- **Stacks it detected correctly:** Vite + FastAPI + Postgres, Next.js, and plain Node servers.

## Roadmap

- **Project map:** learn which pages call which endpoints and tables, so a diff maps straight to what to test
- **Android** (adb + Maestro) and **iOS simulator**
- **Video and Playwright traces** in the report
- **CI mode**

## License

MIT © 2026 Maaz Rehman
