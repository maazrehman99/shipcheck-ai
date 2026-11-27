#!/usr/bin/env node
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { findRoot, stateDir, readJSON, ensureDir, sleep } from '../src/util.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const VERSION = JSON.parse(fs.readFileSync(path.join(HERE, '..', 'package.json'), 'utf8')).version;

const HELP = `shipcheck-ai ${VERSION} — test a feature like a real user; browser + network + backend logs on one timeline.
No API key: your coding agent (Claude Code, Codex, ...) drives it.

setup
  init [--claude] [--codex] [--no-hook] [--force]   detect the app, write the config, teach your agent
  detect                                            show what shipcheck thinks your app is
  changed                                           what changed since the last commit, by frontend/backend

session
  up | down | status                                start (or attach to) the app and the browser / stop
  new "<name>"                                      start a new test run
  step "<what the user does>"                       start a step on the timeline
  check [--all | --step N]                          problems in this step: browser, network, socket, backend
  allow "<text|/regex/>" "<why>"                    a problem you expect (a 400 tested on purpose): not counted
  report ["<summary>"]                              write report.html + report.md for the run
  save-test ["<name>"]                              write a Playwright test that replays without AI
  logs [source] [--errors] [--lines N]              recent backend log lines
  db [name] "<select …>"                            read-only database query (Postgres, MySQL, SQLite)

browser
  open <url|/path>   look [--full]   click <t>   dblclick <t>   hover <t>   fill <t> "<text>"
  type "<text>"   press <key> [t]   hold <key> [ms]   select <t> "<v>"   tick <t>   untick <t>
  upload <t> <file...>   wait <ms | text "..." | gone "...">   back   reload   viewport <phone|tablet|desktop|WxH>
  shot ["<name>"] [--full]   js "<expression>"
  expect text "<t>" | no-text "<t>" | url <part> | title <part> | visible <t> | hidden <t> | value <t> "<v>" | count <t> <n> | db "<select>" [value]
  <t> = a ref from \`look\` (e12), a Playwright selector (css=..., role=..., #id), or visible text

secrets (test passwords, never shown or saved in reports)
  secret set NAME | secret list | secret rm NAME      then use {{secret:NAME}} in fill, type, open

agent hooks
  hook        (Claude Code Stop hook; reads JSON on stdin)
  skip "<reason>"   mark the current changes as not needing a browser test
`;

function parse(argv) {
  const args = [];
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--') {
      args.push(...argv.slice(i + 1));
      break;
    }
    const m = /^--([a-z][a-z-]*)(?:=(.*))?$/.exec(a);
    if (m) {
      const takesValue = ['step', 'lines', 'root', 'base', 'cwd'].includes(m[1]);
      flags[m[1]] = m[2] !== undefined ? m[2] : takesValue && argv[i + 1] !== undefined ? argv[++i] : true;
    } else args.push(a);
  }
  return { cmd: args.shift(), args, flags };
}

async function daemonInfo(root) {
  const info = readJSON(path.join(stateDir(root), 'daemon.json'));
  if (!info) return null;
  try {
    const r = await call(info, 'ping');
    return r.ok ? info : null;
  } catch {
    return null;
  }
}

async function call(info, cmd, args = [], flags = {}) {
  const res = await fetch(`http://127.0.0.1:${info.port}/`, {
    method: 'POST',
    headers: { 'x-shipcheck-token': info.token, 'content-type': 'application/json' },
    body: JSON.stringify({ cmd, args, flags }),
    signal: AbortSignal.timeout(10 * 60000),
  });
  if (!res.ok) throw new Error(`shipcheck helper answered ${res.status}`);
  return res.json();
}

async function startDaemon(root) {
  const dir = ensureDir(stateDir(root));
  try {
    fs.unlinkSync(path.join(dir, 'daemon.json'));
  } catch {
    /* none */
  }
  const log = fs.openSync(path.join(dir, 'daemon.log'), 'a');
  const child = spawn(process.execPath, [path.join(HERE, '..', 'src', 'daemon.js'), root], { detached: true, stdio: ['ignore', log, log], windowsHide: true, cwd: root });
  child.unref();
  const until = Date.now() + 15000;
  while (Date.now() < until) {
    await sleep(150);
    const info = await daemonInfo(root);
    if (info) return info;
    if (child.exitCode !== null) break;
  }
  throw new Error(`the shipcheck helper did not start. See ${path.join(dir, 'daemon.log')}`);
}

const LOCAL = new Set(['init', 'detect', 'changed', 'hook', 'skip', 'secret', 'help', 'version', '--help', '-h', '--version', '-v']);

async function main() {
  const raw = process.argv.slice(2);
  if (raw[0] === '--version' || raw[0] === '-v') return void console.log(VERSION);
  const { cmd, args, flags } = parse(raw);
  if (!cmd || cmd === 'help' || cmd === '--help' || cmd === '-h') return void process.stdout.write(HELP);
  if (cmd === 'version' || cmd === '--version' || cmd === '-v') return void console.log(VERSION);
  const root = findRoot(flags.root || process.cwd());

  if (LOCAL.has(cmd)) {
    if (cmd === 'init') {
      const { init } = await import('../src/init.js');
      return void console.log(init(root, flags));
    }
    if (cmd === 'detect') {
      const { detect, formatDetect } = await import('../src/detect.js');
      return void console.log(formatDetect(detect(root)));
    }
    if (cmd === 'changed') {
      const { changedFiles, formatChanges } = await import('../src/changes.js');
      return void console.log(formatChanges(changedFiles(root, { base: flags.base || 'HEAD' })));
    }
    if (cmd === 'hook') {
      const { readStdin, decide } = await import('../src/hook.js');
      let input = {};
      try {
        input = JSON.parse((await readStdin()) || '{}');
      } catch {
        /* no input */
      }
      const out = decide(input.cwd ? findRoot(input.cwd) : root, input);
      if (out) process.stdout.write(JSON.stringify(out));
      return;
    }
    if (cmd === 'secret') {
      const { setSecret, removeSecret, loadSecrets, askHidden } = await import('../src/secrets.js');
      const [sub, name] = args;
      if (sub === 'set' && name) {
        const v = await askHidden(`value for ${name} (hidden): `);
        if (!v) return void console.log('nothing saved (empty value)');
        setSecret(root, name, v);
        return void console.log(`saved ${name} in .shipcheck/secrets.json (git-ignored). Use it as {{secret:${name}}}, e.g. shipcheck fill e5 "{{secret:${name}}}"`);
      }
      if (sub === 'rm' && name) {
        removeSecret(root, name);
        return void console.log(`removed ${name}`);
      }
      const names = Object.keys(loadSecrets(root));
      return void console.log(names.length ? `secrets (values hidden): ${names.join(', ')}\nuse as {{secret:NAME}}` : 'no secrets yet. The user adds one with: shipcheck secret set NAME');
    }
    if (cmd === 'skip') {
      const { skip } = await import('../src/hook.js');
      skip(root, args.join(' '));
      return void console.log('ok: these changes are marked as not needing a browser test');
    }
  }

  let info = await daemonInfo(root);
  if (cmd === 'db' && !info) {
    // no running session: query directly (nothing to record on a timeline)
    const { loadConfig } = await import('../src/config.js');
    const { readQuery, formatRows } = await import('../src/db.js');
    const cfg = loadConfig(root);
    if (!cfg.db.length) throw new Error('no database in shipcheck.config.json. Add one: "db": [{ "name": "db", "url": "${DATABASE_URL}", "envFile": ".env.local" }]');
    const named = cfg.db.find((d) => d.name === args[0]);
    const db = named && args.length > 1 ? named : cfg.db[0];
    const query = named && args.length > 1 ? args.slice(1).join(' ') : args.join(' ');
    const res = await readQuery(db, root, query);
    return void console.log(`${db.name} (${res.type}, read-only)\n${formatRows(res)}`);
  }
  if (cmd === 'down' || cmd === 'status') {
    if (!info) return void console.log(cmd === 'down' ? 'shipcheck was not running' : 'not running (start with: shipcheck up)');
  } else if (!info) {
    info = await startDaemon(root);
    if (cmd !== 'up') {
      const up = await call(info, 'up');
      console.log(up.text);
      if (!up.ok) process.exit(1);
    }
  }
  const r = await call(info, cmd, args, flags);
  if (cmd === 'down') {
    // wait until the helper is really gone, so the next `up` starts fresh
    const alive = () => {
      try {
        process.kill(info.pid, 0);
        return true;
      } catch {
        return false;
      }
    };
    const until = Date.now() + 20000;
    while (Date.now() < until && alive()) await sleep(150);
  }
  console.log(r.text);
  if (!r.ok) process.exitCode = 1;
}

main().catch((e) => {
  console.error(`shipcheck: ${e.message}`);
  process.exit(1);
});
