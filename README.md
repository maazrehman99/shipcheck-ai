# shipcheck-ai

**A QA teammate for Claude Code, Codex and other coding agents.** After your agent builds a feature, shipcheck lets it test the feature like a real user, in a real browser, and see everything on one timeline: what the page showed, console errors, failed requests and their replies, socket messages, **and the backend's log lines and stack traces from the same moment**.

- **No API key, no account, no cloud.** Your agent is the brain; shipcheck is the eyes and hands. It runs on your computer.
- **One command to set up.** It works out how your app starts and teaches your agent how to use it.
- **Proof, not "looks good".** Each step passes or fails with evidence, and it can save the flow as a normal Playwright test that reruns without AI.

```
you: "add an invite form to team settings"
agent: builds it → calls shipcheck → finds POST /api/invites → 500
       backend: UniqueViolation at routers/invites.py:42 (same click, same second)
       → fixes it → tests again → ✓ PASS → saves tests/shipcheck/invite-teammate.spec.js
```

## Quick start

```bash
npm install -D shipcheck-ai     # or run it from a clone: node /path/to/shipcheck/bin/shipcheck.js
npx playwright install chromium # once per machine
npx shipcheck-ai init           # detects your app, writes shipcheck.config.json, teaches your agent
```

Then ask your agent: **"test my change with shipcheck"**. With Claude Code you usually don't need to ask: after it changes app files, a hook reminds it to test before it says it's done.

Inside a project that has it installed, the command is also available as plain `shipcheck` (the examples below use that). Not published to npm yet: for now, run it from this folder.

## What `init` sets up

| For | It adds |
|---|---|
| Your app | `shipcheck.config.json`: how each part starts (`npm run dev`, `uvicorn ...`), its URL, extra log sources |
| Claude Code | a **skill** (`.claude/skills/shipcheck`), a **QA subagent** (`.claude/agents/shipcheck.md`) and a **Stop hook** that reminds Claude to test changed app files once per turn |
| Codex and others | a short section in `AGENTS.md` |
| git | `.shipcheck/` in `.gitignore` (runs, screenshots and browser sign-in stay on your machine) |

It recognises Next.js, Nuxt, Remix, SvelteKit, Astro, Angular, Vite, Create React App, Vue CLI, Express, Fastify, Koa, Hono, NestJS, plain Node servers, FastAPI, Django, Flask, Rails, Laravel, Go, Spring Boot, Docker Compose and monorepos (`apps/*`, `frontend/` + `backend/`, ...). Tested so far: Vite + FastAPI + Postgres, Next.js, plain Node servers with static pages. If it guesses wrong, edit the config.

## How a test goes

```bash
shipcheck changed                      # what changed, sorted into frontend / backend / config
shipcheck new "invite teammate"
shipcheck up                           # starts (or attaches to) your app, opens the browser
shipcheck step "invite a new email"
shipcheck open /settings/team
shipcheck look                         # page outline with refs: - button "Invite" [ref=e12]
shipcheck fill e7 "sam@example.com"
shipcheck click e12
shipcheck expect text "Invite sent"
shipcheck check                        # problems in this step, from every side
shipcheck report "invites work"        # report.html + report.md with screenshots
shipcheck save-test "invite teammate"  # Playwright test, replays without AI
shipcheck down
```

`check` looks like this:

```
step 3 "add an empty todo" · now at http://localhost:4319/
✗ 5 problems
  backend:app    POST /api/todos 500 id=9bf4.3   ← carries this run's shipcheck id, mentions /api/todos
  backend:app    TypeError: Cannot read properties of undefined (reading 'trim')
                   at IncomingMessage.<anonymous> (file:///app/server.mjs:17:34)
  browser        console.error: save failed: 500  (/:12)
  network        POST /api/todos → 500 in 62 ms   reply: {"error":"Internal Server Error"}  sent: {}
traffic: 1 request (POST /api/todos 500 62ms)
```

All commands: `shipcheck help`.

## How it links a click to a backend line

1. shipcheck starts your app's processes itself (or reads log files and log commands you list), so it sees every line they print, with the time.
2. Every request the page makes to its own server carries a hidden `x-shipcheck-id` header (`<run>.<step>`). If your backend logs request headers, or you use OpenTelemetry, the match is exact.
3. Otherwise it matches by time (the step's window) and by path (the backend line mentions `/api/todos`).
4. Stack traces are kept together with the error line they belong to.

## Backend somewhere else

shipcheck does not assume everything is local.

| Setup | What to do |
|---|---|
| Everything on your machine | nothing, this is the default |
| Frontend local, API on staging | add the host to `safety.allowHosts`; add a log command under `logs`, e.g. `{"name": "api", "cmd": "ssh staging docker logs -f api --since 1s"}` or `kubectl logs -f deploy/api`, `aws logs tail /ecs/api --follow`, `vercel logs <url>`, `fly logs` |
| No access to backend logs | it still tests; you get browser, network and replies, just no server lines |
| Production | blocked unless you add its host yourself. Don't. |

shipcheck stores no cloud keys. Log commands run with the tools you are already signed in to.

## Safety

- Opens only `localhost` (and hosts you add).
- Hides secrets in reports: passwords and tokens in request bodies, and secret-looking URL values (`#k=`, `?token=`, `?code=`).
- Generated tests use `CHANGE_ME` / `SHIPCHECK_SECRET` instead of real secrets.
- The helper listens on `127.0.0.1` with a random port and token, and stops itself after 30 idle minutes.
- It never changes your app: only same-origin requests from the main page get the id header (no CORS changes), and frames are left alone.

## Platforms

Node 20+ on Linux, macOS and Windows (no shell-specific code; processes are stopped with process groups on Linux/macOS and `taskkill` on Windows). So far it has been tested on Linux only.

## Config reference

```jsonc
{
  "app": { "url": "http://localhost:5173" },
  "services": [
    { "name": "web", "role": "frontend", "cmd": "npm run dev", "cwd": "frontend", "url": "http://localhost:5173", "start": "auto" },
    { "name": "api", "role": "backend", "cmd": "python -m uvicorn app.main:app --reload --port 8000", "cwd": "backend", "url": "http://localhost:8000", "env": { "DEBUG": "1" } }
  ],
  "logs": [
    { "name": "db", "cmd": "docker compose logs -f --no-color --since 1s db" },
    { "name": "worker", "file": "logs/worker.log" }
  ],
  "browser": { "headless": true, "viewport": "desktop", "args": [], "permissions": [] },
  "safety": { "allowHosts": [] },
  "ignore": { "console": [], "network": [], "logs": [] },
  "slowMs": 2000,
  "idleMinutes": 30,
  "hook": "remind",        // or "off"
  "testDir": "tests/shipcheck"
}
```

`start`: `auto` uses the app if its URL already answers, otherwise starts `cmd`; `always` always starts it (and refuses if the port is busy); `never` only attaches. If a service has a URL with a port and no `PORT` in `env`, shipcheck sets `PORT` to match.

## Roadmap

- Project map: a small graph of pages → API endpoints → handlers → tables, learned from runs, so a diff maps straight to what to test
- Android (adb + Maestro) and iOS simulator targets
- Video and Playwright traces in the report
- CI mode that drives `claude -p` / `codex exec`

## License

MIT
