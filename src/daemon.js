// The background helper: holds the browser, the app's processes and the log readers.
// Started by the CLI; listens on 127.0.0.1 with a random port and a random token.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { loadConfig, hostAllowed, parseViewport } from './config.js';
import { LogHub, waitForUrl, urlAnswers } from './logs.js';
import { Browser } from './browser.js';
import { Run } from './run.js';
import { formatCheck } from './check.js';
import { writeReport } from './report.js';
import { changedFiles, fingerprint } from './changes.js';
import { stateDir, ensureDir, writeJSON, randHex, short, js, slug, oneLine, maskUrl } from './util.js';
import { portOwner, ownerLogFiles, inside } from './ports.js';
import { loadSecrets, fillSecrets, scrub, SECRET_REF } from './secrets.js';
import { readQuery, formatRows, firstValue } from './db.js';
import os from 'node:os';

const root = process.argv[2];
const cfg = loadConfig(root);
const sdir = ensureDir(stateDir(root));
const token = randHex(32);
let secrets = loadSecrets(root);
let run = new Run(sdir, 'shipcheck run');
run.scrub = (t) => scrub(t, secrets);

function pickDb(args) {
  if (!cfg.db.length) throw new Error('no database in shipcheck.config.json. Add one: "db": [{ "name": "db", "url": "${DATABASE_URL}", "envFile": ".env.local" }]');
  const named = cfg.db.find((d) => d.name === args[0]);
  return named && args.length > 1 ? { db: named, query: args.slice(1).join(' ') } : { db: cfg.db[0], query: args.join(' ') };
}

// A JS expression for generated tests: secrets come from env vars, never from the file.
function secretCode(value) {
  const parts = String(value).split(SECRET_REF);
  if (parts.length === 1) return js(value);
  if (parts.length === 3 && parts[0] === '' && parts[2] === '') return `process.env.SHIPCHECK_SECRET_${parts[1]} ?? ''`;
  let out = '`';
  parts.forEach((p, i) => (out += i % 2 ? '${process.env.SHIPCHECK_SECRET_' + p + '}' : p.replace(/[`$\\]/g, '\\$&')));
  return out + '`';
}
const hideRefs = (v) => String(v).replace(SECRET_REF, (_, n) => `•••(${n})`);
const hub = new LogHub((ev) => run.add(ev), cfg.ignore.logs);
let browser = null;
let servicesUp = false;
const serviceNotes = [];
let lastUse = Date.now();

function emit(ev) {
  return run.add(ev);
}

async function startServices() {
  if (servicesUp) return serviceNotes;
  for (const s of cfg.services) {
    const t0 = Date.now();
    const running = s.url && s.start !== 'always' ? await urlAnswers(s.url) : false;
    if (running) {
      const u = new URL(s.url);
      const port = Number(u.port || (u.protocol === 'https:' ? 443 : 80));
      const owner = portOwner(port);
      const tidy = (d) => d.replace(os.homedir(), '~');
      const where = owner?.cwd ? ` (pid ${owner.pid}, from ${tidy(owner.cwd)})` : owner?.hidden ? ' (run by another user or Docker)' : '';
      const ours = owner?.cwd && (inside(owner.cwd, root) || inside(owner.cwd, s.cwd));
      if (owner?.cwd && !ours && !s.external && s.start !== 'attach-any') {
        throw new Error(`${s.name}: port ${port} is already in use by a server from another folder: ${tidy(owner.cwd)} (pid ${owner.pid}: ${short(owner.cmd || '', 90)}).\n  shipcheck would be testing that copy, not this project. Stop it, change this service's port in shipcheck.config.json, or set "start": "attach-any" if it really is the app you want to test.`);
      }
      const files = ownerLogFiles(owner);
      for (const f of files) hub.tail(s.name, f);
      if (files.length) serviceNotes.push(`${s.name}: already running at ${s.url}${where}; reading its log file ${files.map(tidy).join(', ')}`);
      else if (cfg.logs.length) serviceNotes.push(`${s.name}: already running at ${s.url}${where}`);
      else serviceNotes.push(`${s.name}: already running at ${s.url}${where}. ⚠ Its output goes to a terminal, so shipcheck cannot see its logs: add a "logs" entry, or stop it and let shipcheck start it`);
      continue;
    }
    if (s.start === 'never' || s.start === 'attach-any' || !s.cmd) {
      if (s.external) serviceNotes.push(`${s.name}: ⚠ NOT running at ${s.url}. The app needs it; parts of the app will fail until it is started`);
      else serviceNotes.push(`${s.name}: not running${s.url ? ` at ${s.url}` : ''} (${s.start === 'never' ? 'switched off in the config' : 'no start command'})`);
      continue;
    }
    // Most dev servers read PORT: point it at the port in the service url unless the config sets it.
    const env = { ...s.env };
    if (s.url && env.PORT === undefined) {
      const port = new URL(s.url).port;
      if (port) env.PORT = port;
    }
    if (s.url && s.start === 'always') {
      const until = Date.now() + 6000; // an earlier copy may still be shutting down
      while (Date.now() < until && (await urlAnswers(s.url))) await new Promise((r) => setTimeout(r, 200));
      if (await urlAnswers(s.url)) {
        const owner = portOwner(Number(new URL(s.url).port));
        throw new Error(`${s.name}: something is already running at ${s.url}${owner?.cwd ? ` (pid ${owner.pid} from ${owner.cwd})` : ''}. Stop it, or set "start": "auto" to use it.`);
      }
    }
    const child = hub.run(s.name, s.cmd, { cwd: s.cwd, env });
    if (s.url) {
      const ok = await waitForUrl(s.url, s.readyTimeoutMs, () => child.exitCode !== null);
      if (!ok) {
        const tail = run.events.filter((e) => e.source === s.name).slice(-12).map((e) => '    ' + e.text).join('\n');
        throw new Error(`${s.name} did not come up at ${s.url} (ran: ${s.cmd}).\n  last output:\n${tail || '    (nothing)'}`);
      }
      await new Promise((r) => setTimeout(r, 300));
      if (child.exitCode !== null) throw new Error(`${s.name} stopped right after it started (is the port already in use?). See: shipcheck logs ${s.name}`);
      serviceNotes.push(`${s.name}: started "${s.cmd}" → ${s.url} ready in ${((Date.now() - t0) / 1000).toFixed(1)} s`);
    } else serviceNotes.push(`${s.name}: started "${s.cmd}"`);
  }
  for (const l of cfg.logs) {
    if (l.file) {
      hub.tail(l.name, l.file);
      serviceNotes.push(`logs: following ${path.relative(root, l.file) || l.file}`);
    } else if (l.cmd) {
      hub.run(l.name, l.cmd, { cwd: l.cwd });
      serviceNotes.push(`logs: reading "${l.cmd}"`);
    }
  }
  servicesUp = true;
  return serviceNotes;
}

async function ensureBrowser() {
  if (browser) return browser;
  browser = new Browser(cfg, { state: sdir, run: run.dir }, emit, () => run.currentId());
  await browser.launch();
  return browser;
}

function appUrl(u) {
  if (!u) return cfg.app.url;
  try {
    return new URL(u, cfg.app.url).toString();
  } catch {
    throw new Error(`bad url ${u}`);
  }
}

// Run a browser action, then report what happened right after it.
async function act(label, code, fn) {
  const b = await ensureBrowser();
  const t0 = Date.now();
  const before = run.events.length;
  try {
    await fn(b);
  } catch (e) {
    const msg = oneLine(e.message.split('\n')[0], 300);
    emit({ kind: 'action', level: 'error', text: `${label} FAILED: ${msg}` });
    run.actions.push({ step: run.cur.n, code: `// failed: ${label}`, text: `${label} (failed: ${msg})` });
    return { ok: false, text: `✗ ${label} failed: ${msg}\n  hint: run \`shipcheck look\` to see the page, then use a ref like e12` };
  }
  await b.settle();
  run.actions.push({ step: run.cur.n, code, text: label });
  emit({ kind: 'action', level: 'info', text: label });
  const after = run.events.slice(before).filter((e) => e.t >= t0);
  const errs = after.filter((e) => e.level === 'error');
  const net = after.filter((e) => e.kind === 'net' && e.type !== 'document');
  let line = `✓ ${label}`;
  if (net.length) line += ` · ${net.slice(0, 4).map((e) => `${e.method} ${e.path} ${e.fail ? 'failed' : e.status}`).join(', ')}${net.length > 4 ? ` +${net.length - 4}` : ''}`;
  if (errs.length) line += `\n  ⚠ ${errs.length} problem(s) right after this: ${errs.slice(0, 3).map((e) => `[${e.kind === 'log' ? 'backend' : e.kind}] ${oneLine(e.text, 120)}`).join(' | ')}\n  run \`shipcheck check\` for details`;
  return { ok: true, text: line };
}

async function expectThing(args) {
  const b = await ensureBrowser();
  const [what, ...rest] = args;
  const page = b.page;
  let ok = false;
  let text = '';
  let code = '';
  try {
    if (what === 'text') {
      const t = rest.join(' ');
      text = `page shows "${t}"`;
      const st = await b.textState(t, 'visible', 5000);
      ok = st.ok;
      code = st.frame > 0 ? `await expect(page.locator('iframe').nth(${st.frame - 1}).contentFrame().getByText(${js(t)}).first()).toBeVisible();` : `await expect(page.getByText(${js(t)}).first()).toBeVisible();`;
      if (!ok) text += ' (not found on the page or in its frames within 5 s)';
    } else if (what === 'no-text') {
      const t = rest.join(' ');
      text = `page does not show "${t}"`;
      code = `await expect(page.getByText(${js(t)})).toHaveCount(0);`;
      ok = (await b.textState(t, 'hidden', 5000)).ok;
      if (!ok) text += ' (still visible after 5 s)';
    } else if (what === 'url') {
      const t = rest.join(' ');
      text = `url contains "${t}"`;
      code = `await expect(page).toHaveURL(new RegExp(${js(t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))}));`;
      await page.waitForURL((u) => u.toString().includes(t), { timeout: 5000 });
      ok = true;
    } else if (what === 'title') {
      const t = rest.join(' ');
      text = `title contains "${t}"`;
      code = `await expect(page).toHaveTitle(new RegExp(${js(t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))}));`;
      const until = Date.now() + 5000;
      while (!(await page.title()).includes(t) && Date.now() < until) await new Promise((r) => setTimeout(r, 150));
      ok = (await page.title()).includes(t);
    } else if (what === 'visible' || what === 'hidden') {
      const r = await b.resolve(rest.join(' '));
      text = `${r.label} is ${what}`;
      code = `await expect(${r.code}).${what === 'visible' ? 'toBeVisible' : 'toBeHidden'}();`;
      await r.loc.waitFor({ state: what, timeout: 5000 });
      ok = true;
    } else if (what === 'value') {
      const [target, ...v] = rest;
      const r = await b.resolve(target);
      const want = v.join(' ');
      text = `${r.label} has value "${want}"`;
      code = `await expect(${r.code}).toHaveValue(${js(want)});`;
      ok = (await r.loc.inputValue()) === want;
    } else if (what === 'count') {
      const n = Number(rest.pop());
      const r = await b.resolve(rest.join(' '));
      text = `${r.label} appears ${n} time(s)`;
      code = `await expect(${r.code.replace(/\.first\(\)$/, '')}).toHaveCount(${n});`;
      const loc = r.loc;
      ok = (await loc.count()) === n;
    } else if (what === 'db') {
      // expect db "<select ...>" <value>   or   expect db "<select ...>" --rows N   (first column of the first row)
      const want = rest.length > 1 ? rest[rest.length - 1] : undefined;
      const q = rest.length > 1 ? rest.slice(0, -1).join(' ') : rest[0];
      const { db, query } = pickDb([q]);
      const res = await readQuery(db, root, query);
      const got = firstValue(res);
      if (want === undefined) {
        ok = res.rows.length > 0;
        text = `database has a row for: ${short(query, 120)}`;
      } else {
        ok = got === want || (got !== null && want !== null && Number(got) === Number(want) && !Number.isNaN(Number(want)));
        text = `database returns "${want}" for: ${short(query, 120)}${ok ? '' : ` (got ${got === null ? 'no row' : `"${short(got, 60)}"`})`}`;
      }
      code = `// database check (not replayed): ${short(query.replace(/\s+/g, ' '), 160)}${want !== undefined ? ` = ${want}` : ''}`;
    } else {
      return { ok: false, text: 'expect what? text | no-text | url | title | visible | hidden | value | count | db' };
    }
  } catch (e) {
    ok = false;
    text ||= `expect ${args.join(' ')}`;
    text += ` (${oneLine(e.message.split('\n')[0], 120)})`;
  }
  run.expects.push({ step: run.cur.n, ok, text, code });
  run.actions.push({ step: run.cur.n, code: ok ? code : `// FAILED: ${text}\n// ${code}`, text: `expect: ${text} ${ok ? '✓' : '✗'}`, expect: true });
  emit({ kind: 'expect', level: ok ? 'info' : 'error', text: `expected ${text}: ${ok ? 'yes' : 'NO'}` });
  return { ok, text: `${ok ? '✓' : '✗'} expected ${text}${ok ? '' : ' — it did not happen'}` };
}

function saveTest(name) {
  const dir = ensureDir(path.join(root, cfg.testDir));
  const ts = fs.existsSync(path.join(root, 'tsconfig.json'));
  const file = path.join(dir, `${slug(name || run.name)}.spec.${ts ? 'ts' : 'js'}`);
  const body = [];
  let lastStep = -1;
  for (const a of run.actions) {
    if (a.step !== lastStep) {
      const s = run.steps.find((x) => x.n === a.step);
      body.push(`  // step ${a.step}: ${s?.name || ''}`);
      lastStep = a.step;
    }
    for (let l of a.code.split('\n')) {
      l = l.trim().replace(/;+$/, '');
      body.push('  ' + (l.startsWith('//') ? l : l.startsWith('await ') ? `${l};` : `await ${l};`));
    }
  }
  const src = `// Written by shipcheck from run ${run.id}. Replays without AI: npx playwright test ${path.relative(root, file).replace(/\\/g, '/')}
// Needs @playwright/test in this project (npm i -D @playwright/test).
import { test, expect } from '@playwright/test';

test(${js(name || run.name)}, async ({ page }) => {
${body.join('\n')}
});
`;
  fs.writeFileSync(file, src);
  return path.relative(root, file);
}

async function handle(cmd, args, flags) {
  secrets = loadSecrets(root); // pick up secrets set since the helper started
  switch (cmd) {
    case 'ping':
      return { ok: true, text: 'pong' };
    case 'up': {
      const notes = await startServices();
      await ensureBrowser();
      return { ok: true, text: [`shipcheck is up · run ${run.id}`, ...notes.map((n) => '  ' + n), `  browser: chromium ${cfg.browser.headless ? 'headless' : 'with a window'} · app ${cfg.app.url}`].join('\n') };
    }
    case 'new': {
      const name = args.join(' ') || 'shipcheck run';
      run.close();
      run = new Run(sdir, name);
      run.scrub = (t) => scrub(t, secrets);
      if (browser) browser.dirs.run = run.dir;
      return { ok: true, text: `new run ${run.id}: "${name}"` };
    }
    case 'step': {
      const s = run.step(args.join(' '));
      return { ok: true, text: `step ${s.n}: ${s.name}` };
    }
    case 'open': {
      const { real: realArg, used: usedOpen } = fillSecrets(args[0] || '', secrets);
      const u = appUrl(realArg || undefined);
      if (!hostAllowed(cfg, u)) return { ok: false, text: `✗ blocked: ${new URL(u).host} is not in safety.allowHosts. shipcheck only opens localhost unless you add a host to shipcheck.config.json (never production unless you really mean it).` };
      const shown = usedOpen.length ? maskUrl(appUrl(hideRefs(args[0]))) : maskUrl(u);
      const code = usedOpen.length ? `page.goto(${secretCode(appUrl(args[0]).replace(/%7B%7Bsecret:([A-Za-z0-9_]+)%7D%7D/g, '{{secret:$1}}'))})` : shown === u ? `page.goto(${js(u)})` : `// a secret was removed from this URL: put a test value in place of CHANGE_ME\npage.goto(${js(shown.replace(/•••/g, 'CHANGE_ME'))})`;
      return act(`opened ${shown}`, code, async (b) => {
        await b.page.goto(u, { waitUntil: 'domcontentloaded', timeout: 30000 });
      });
    }
    case 'back':
      return act('went back', 'page.goBack()', (b) => b.page.goBack());
    case 'reload':
      return act('reloaded the page', 'page.reload()', (b) => b.page.reload());
    case 'look': {
      const b = await ensureBrowser();
      const text = await b.look({ full: !!flags.full, boxes: !!flags.boxes });
      fs.writeFileSync(path.join(run.dir, `look-${run.cur.n}.yml`), scrub(b.lastSnapshot, secrets));
      return { ok: true, text };
    }
    case 'click':
    case 'dblclick':
    case 'hover': {
      const b = await ensureBrowser();
      let r;
      try {
        r = await b.resolve(args.join(' '));
      } catch (e) {
        return { ok: false, text: `✗ ${e.message}` };
      }
      const verb = { click: 'clicked', dblclick: 'double-clicked', hover: 'hovered' }[cmd];
      return act(`${verb} ${r.label}`, `${r.code}.${cmd}()`, () => r.loc[cmd]());
    }
    case 'fill': {
      const b = await ensureBrowser();
      const [target, ...v] = args;
      const value = v.join(' ');
      let r;
      try {
        r = await b.resolve(target);
      } catch (e) {
        return { ok: false, text: `✗ ${e.message}` };
      }
      const { real, used } = fillSecrets(value, secrets);
      const looksSecret = /pass|secret|token|otp|pin/i.test(target + r.label) || (await r.loc.getAttribute('type').catch(() => '')) === 'password';
      const shown = used.length ? hideRefs(value) : looksSecret ? '•••' : value;
      const codeVal = used.length ? secretCode(value) : looksSecret ? `process.env.SHIPCHECK_SECRET ?? 'CHANGE_ME'` : js(value);
      return act(`filled ${r.label} with "${short(shown, 80)}"`, `${r.code}.fill(${codeVal})`, () => r.loc.fill(real));
    }
    case 'type': {
      const text = args.join(' ');
      const { real } = fillSecrets(text, secrets);
      return act(`typed "${short(hideRefs(text), 80)}"`, `page.keyboard.type(${secretCode(text)})`, (b) => b.page.keyboard.type(real, { delay: 15 }));
    }
    case 'press': {
      const [key, ...t] = args;
      if (t.length) {
        const b = await ensureBrowser();
        const r = await b.resolve(t.join(' '));
        return act(`pressed ${key} in ${r.label}`, `${r.code}.press(${js(key)})`, () => r.loc.press(key));
      }
      return act(`pressed ${key}`, `page.keyboard.press(${js(key)})`, (b) => b.page.keyboard.press(key));
    }
    case 'hold': {
      // hold a key down for N ms (push-to-talk style features)
      const [key, ms = '1500'] = args;
      return act(`held ${key} for ${ms} ms`, `page.keyboard.down(${js(key)});\nawait page.waitForTimeout(${Number(ms)});\nawait page.keyboard.up(${js(key)})`, async (b) => {
        await b.page.keyboard.down(key);
        await b.page.waitForTimeout(Number(ms));
        await b.page.keyboard.up(key);
      });
    }
    case 'select': {
      const b = await ensureBrowser();
      const [target, ...v] = args;
      const r = await b.resolve(target);
      return act(`chose "${v.join(' ')}" in ${r.label}`, `${r.code}.selectOption(${js(v.join(' '))})`, () => r.loc.selectOption(v.join(' ')));
    }
    case 'tick':
    case 'untick': {
      const b = await ensureBrowser();
      const r = await b.resolve(args.join(' '));
      const m = cmd === 'tick' ? 'check' : 'uncheck';
      return act(`${cmd}ed ${r.label}`, `${r.code}.${m}()`, () => r.loc[m]());
    }
    case 'upload': {
      const b = await ensureBrowser();
      const [target, ...files] = args;
      const r = await b.resolve(target);
      const abs = files.map((f) => path.resolve(flags.cwd || root, f));
      return act(`uploaded ${files.join(', ')} to ${r.label}`, `${r.code}.setInputFiles(${js(abs)})`, () => r.loc.setInputFiles(abs));
    }
    case 'wait': {
      const [what, ...rest] = args;
      if (/^\d+$/.test(what || '')) return act(`waited ${what} ms`, `page.waitForTimeout(${what})`, (b) => b.page.waitForTimeout(Number(what)));
      if (what === 'gone') return act(`waited until "${rest.join(' ')}" was gone`, `page.getByText(${js(rest.join(' '))}).first().waitFor({ state: 'hidden' })`, async (b) => {
        if (!(await b.textState(rest.join(' '), 'hidden', 15000)).ok) throw new Error(`"${rest.join(' ')}" was still there after 15 s`);
      });
      const t = what === 'text' ? rest.join(' ') : args.join(' ');
      return act(`waited for "${t}"`, `page.getByText(${js(t)}).first().waitFor()`, async (b) => {
        if (!(await b.textState(t, 'visible', 15000)).ok) throw new Error(`"${t}" did not appear within 15 s`);
      });
    }
    case 'db': {
      const { db, query } = pickDb(args);
      const res = await readQuery(db, root, query);
      emit({ kind: 'db', level: 'info', text: `db ${db.name}: ${short(query.replace(/\s+/g, ' '), 200)} → ${res.rows.length} row(s)` });
      run.actions.push({ step: run.cur.n, code: `// database check (not replayed): ${short(query.replace(/\s+/g, ' '), 160)}`, text: `looked in the database (${db.name}): ${short(query.replace(/\s+/g, ' '), 160)} → ${res.rows.length} row(s)` });
      return { ok: true, text: `${db.name} (${res.type}, read-only)\n${formatRows(res)}` };
    }
    case 'expect':
      return expectThing(args);
    case 'viewport': {
      const vp = parseViewport(args[0]);
      return act(`set screen to ${args[0]} (${vp.width}×${vp.height})`, `page.setViewportSize(${JSON.stringify(vp)})`, (b) => b.page.setViewportSize(vp));
    }
    case 'shot': {
      const b = await ensureBrowser();
      const name = args.join(' ') || `step ${run.cur.n}`;
      const file = `shot-${run.cur.n}-${slug(name, 30)}-${Date.now() % 100000}.png`;
      await b.page.screenshot({ path: path.join(run.dir, file), fullPage: !!flags.full });
      run.shots.push({ step: run.cur.n, file, name });
      return { ok: true, text: `screenshot: ${path.join(run.dir, file)}` };
    }
    case 'js': {
      const b = await ensureBrowser();
      const expr = args.join(' ');
      try {
        const v = await b.page.evaluate(`(async () => (${expr}))()`);
        return { ok: true, text: short(typeof v === 'string' ? v : JSON.stringify(v, null, 1), 4000) };
      } catch (e) {
        return { ok: false, text: `✗ ${oneLine(e.message, 300)}` };
      }
    }
    case 'check': {
      await new Promise((r) => setTimeout(r, 500)); // let late log lines arrive
      const nums = flags.all ? run.steps.map((s) => s.n) : flags.step !== undefined ? [Number(flags.step)] : [run.cur.n];
      const res = formatCheck(run, nums, { pageUrl: maskUrl(browser?.page?.url() || '') });
      return { ok: true, text: res.text };
    }
    case 'allow': {
      const [pattern, ...why] = args;
      if (!pattern) return { ok: false, text: 'allow what? shipcheck allow "<text or /regex/>" "<why it is expected>"' };
      run.allowed.push({ pattern, reason: why.join(' ') || 'expected by the tester' });
      return { ok: true, text: `ok: problems matching ${pattern} count as expected in this run (${why.join(' ') || 'no reason given'})` };
    }
    case 'logs': {
      const n = Number(flags.lines || 40);
      let evs = run.events.filter((e) => e.kind === 'log' || e.kind === 'proc-exit');
      if (args[0]) evs = evs.filter((e) => e.source === args[0]);
      if (flags.errors) evs = evs.filter((e) => e.level === 'error' || e.level === 'error-cont');
      return { ok: true, text: evs.slice(-n).map((e) => `[${e.source}] ${e.text}`).join('\n') || '(no log lines yet)' };
    }
    case 'report': {
      const m = writeReport(run, { appUrl: cfg.app.url, services: serviceNotes, notes: args.join(' ') });
      try {
        const ch = changedFiles(root);
        writeJSON(path.join(sdir, 'last-check.json'), { fingerprint: fingerprint(root, ch.files), verdict: m.verdict, run: run.id, at: new Date().toISOString() });
      } catch {
        /* not git */
      }
      const lines = [`${m.verdict === 'pass' ? '✓ PASS' : '✗ PROBLEMS'} · ${m.steps.length} step(s), ${m.bad} with problems`];
      for (const s of m.steps) lines.push(`  ${s.ok ? '✓' : '✗'} ${s.n}. ${s.name}${s.ok ? '' : ` (${s.problems.length} problem(s)${s.expects.some((x) => !x.ok) ? ', failed expectation' : ''})`}`);
      lines.push(`report: ${path.join(run.dir, 'report.html')}`, `        ${path.join(run.dir, 'report.md')}`);
      return { ok: true, text: lines.join('\n') };
    }
    case 'save-test': {
      const f = saveTest(args.join(' '));
      return { ok: true, text: `saved a Playwright test: ${f}\nreplay without AI: npx playwright test ${f.replace(/\\/g, '/')}` };
    }
    case 'status': {
      return { ok: true, text: `running · run ${run.id} "${run.name}" · step ${run.cur.n} "${run.cur.name}" · ${run.events.length} events · page ${maskUrl(browser?.page?.url() || '') || '(no browser yet)'}` };
    }
    case 'down':
      setTimeout(shutdown, 50);
      return { ok: true, text: 'shipcheck stopped (browser closed, started processes stopped)' };
    default:
      return { ok: false, text: `unknown command ${cmd}` };
  }
}

let queue = Promise.resolve();
const server = http.createServer((req, res) => {
  if (req.headers['x-shipcheck-token'] !== token) {
    res.writeHead(403).end();
    return;
  }
  let body = '';
  req.on('data', (d) => (body += d));
  req.on('end', () => {
    lastUse = Date.now();
    if (stopping) {
      res.writeHead(503).end();
      return;
    }
    let msg;
    try {
      msg = JSON.parse(body || '{}');
    } catch {
      res.writeHead(400).end();
      return;
    }
    queue = queue.then(async () => {
      let out;
      try {
        out = await handle(msg.cmd, msg.args || [], msg.flags || {});
      } catch (e) {
        out = { ok: false, text: `✗ ${e.message}` };
      }
      lastUse = Date.now();
      out.text = scrub(out.text, secrets); // a secret shown on the page or in a log never comes back to the agent
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(out));
    });
  });
});

let stopping = false;
async function shutdown() {
  if (stopping) return;
  stopping = true;
  try {
    run.close();
  } catch {
    /* ignore */
  }
  await browser?.close();
  await hub.stopAll();
  try {
    fs.unlinkSync(path.join(sdir, 'daemon.json'));
  } catch {
    /* ignore */
  }
  server.close();
  process.exit(0);
}

process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
process.on('uncaughtException', (e) => {
  fs.appendFileSync(path.join(sdir, 'daemon.log'), `${new Date().toISOString()} uncaught: ${e.stack}\n`);
});

setInterval(() => {
  if (Date.now() - lastUse > cfg.idleMinutes * 60000) shutdown();
}, 30000).unref();

server.listen(0, '127.0.0.1', () => {
  const f = path.join(sdir, 'daemon.json');
  writeJSON(f, { port: server.address().port, token, pid: process.pid, root, startedAt: new Date().toISOString() });
  try {
    fs.chmodSync(f, 0o600);
  } catch {
    /* Windows */
  }
});
