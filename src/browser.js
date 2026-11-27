import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { parseViewport, hostAllowed } from './config.js';
import { short, shortUrl, sleep, js, maskSecrets, maskUrl, ensureDir } from './util.js';

const API_TYPES = new Set(['fetch', 'xhr', 'document', 'eventsource']);

// One real browser that records everything the page does.
export class Browser {
  constructor(cfg, dirs, emit, getId) {
    this.cfg = cfg;
    this.dirs = dirs; // { state, run }
    this.emit = emit;
    this.getId = getId;
    this.inflight = new Set();
    this.started = new WeakMap();
    this.watched = new WeakSet();
    this.answered = new WeakSet();
    this.page = null;
    this.lastSnapshot = '';
    this.origin = safeOrigin(cfg.app.url);
  }

  get storagePath() {
    return path.join(this.dirs.state, 'browser-storage.json');
  }

  async launch() {
    const b = this.cfg.browser;
    const opts = { headless: b.headless, args: b.args };
    if (b.executablePath) opts.executablePath = b.executablePath;
    if (b.channel) opts.channel = b.channel;
    try {
      this.browser = await chromium.launch(opts);
    } catch (e) {
      if (b.executablePath || b.channel || !/Executable doesn't exist|playwright install/i.test(e.message)) throw e;
      try {
        this.browser = await chromium.launch({ ...opts, channel: 'chrome' }); // use installed Google Chrome if there is one
      } catch {
        // First run on this computer: download Playwright's Chromium once (about 150 MB), then go on.
        try {
          const cli = path.join(path.dirname(createRequire(import.meta.url).resolve('playwright/package.json')), 'cli.js');
          execFileSync(process.execPath, [cli, 'install', 'chromium'], { stdio: 'ignore', timeout: 10 * 60000 });
          this.browser = await chromium.launch(opts);
        } catch {
          throw new Error('No browser found and the automatic download failed. Run once: npx playwright install chromium');
        }
      }
    }
    this.context = await this.browser.newContext({
      viewport: parseViewport(b.viewport),
      ignoreHTTPSErrors: true,
      serviceWorkers: b.serviceWorkers,
      storageState: fs.existsSync(this.storagePath) ? this.storagePath : undefined,
      recordVideo: b.video ? { dir: ensureDir(path.join(this.dirs.run, 'video')) } : undefined,
      permissions: b.permissions,
    });
    this.context.setDefaultTimeout(8000);
    await this.context.route('**/*', (route, req) => this.onRoute(route, req));
    this.context.on('page', (p) => this.watch(p));
    this.page = await this.context.newPage();
    this.watch(this.page);
  }

  async close() {
    try {
      await this.context?.storageState({ path: this.storagePath }); // stay signed in next time
    } catch {
      /* ignore */
    }
    await this.browser?.close().catch(() => {});
  }

  // Tag same-origin requests with the step id so backend logs can be matched to the click.
  // Cross-origin requests are left alone: a new header would trigger CORS preflight and change the app.
  onRoute(route, req) {
    try {
      const type = req.resourceType();
      if (API_TYPES.has(type) && hostAllowed(this.cfg, req.url())) {
        let frameOrigin = null;
        try {
          frameOrigin = new URL(req.frame().url()).origin;
        } catch {
          /* service worker or detached frame */
        }
        const reqOrigin = new URL(req.url()).origin;
        let mainFrame = false;
        try {
          mainFrame = req.frame() === req.frame().page().mainFrame();
        } catch {
          /* not a page request */
        }
        // Only the main page's own requests: never touch frames (they may be sandboxed) or cross-origin calls.
        if ((type === 'document' && mainFrame) || (mainFrame && reqOrigin === frameOrigin)) {
          return route.continue({ headers: { ...req.headers(), 'x-shipcheck-id': this.getId() } }).catch(() => {});
        }
      }
    } catch {
      /* fall through */
    }
    return route.continue().catch(() => {});
  }

  watch(page) {
    if (this.watched.has(page)) return;
    this.watched.add(page);
    if (this.page && page !== this.page) {
      this.page = page;
      this.emit({ kind: 'page', level: 'info', text: `a new tab opened and is now active: ${maskUrl(page.url())}` });
    }
    page.on('console', (m) => {
      const type = m.type();
      const text = m.text();
      if (this.cfg.ignore.console.some((r) => r.test(text))) return;
      const loc = m.location();
      const where = loc?.url ? `${maskUrl(shortUrl(loc.url, this.origin))}:${(loc.lineNumber ?? 0) + 1}` : '';
      const level = type === 'error' || type === 'assert' ? 'error' : type === 'warning' ? 'warn' : 'info';
      this.emit({ kind: 'console', level, type, text: short(maskUrl(maskSecrets(text)), 1500), where });
    });
    page.on('pageerror', (e) => this.emit({ kind: 'pageerror', level: 'error', text: short(e.message, 1500), stack: short(e.stack || '', 2500) }));
    page.on('crash', () => this.emit({ kind: 'page', level: 'error', text: 'the page crashed' }));
    page.on('dialog', (d) => {
      this.emit({ kind: 'dialog', level: 'warn', text: `${d.type()} dialog: ${short(d.message(), 300)} (shipcheck dismissed it)` });
      d.dismiss().catch(() => {});
    });
    page.on('request', (r) => {
      this.inflight.add(r);
      this.started.set(r, { t: Date.now(), id: this.getId() });
    });
    // Record a request as soon as its reply arrives: some frames (sandboxed, opaque origin) never send "finished".
    page.on('response', (res) => {
      const r = res.request();
      this.inflight.delete(r);
      this.answered.add(r);
      this.netEvent(r, res, null);
    });
    page.on('requestfinished', (r) => this.inflight.delete(r));
    page.on('requestfailed', (r) => {
      this.inflight.delete(r);
      if (this.answered.has(r)) return; // it had a reply; only the body was cut off
      this.netEvent(r, null, r.failure()?.errorText || 'failed');
    });
    page.on('websocket', (ws) => this.watchSocket(ws));
  }

  async netEvent(r, res, fail) {
    const type = r.resourceType();
    const url = r.url();
    if (this.cfg.ignore.network.some((rx) => rx.test(url))) return;
    const status = res ? res.status() : null;
    const start = this.started.get(r) || { t: Date.now(), id: this.getId() };
    const ms = Date.now() - start.t;
    const bad = fail || (status && status >= 400);
    if (!API_TYPES.has(type) && !bad) return; // skip images, css, js that loaded fine
    let level = 'info';
    if (fail) level = /ERR_ABORTED|NS_BINDING_ABORTED|cancelled/i.test(fail) ? 'warn' : 'error';
    else if (status >= 500) level = 'error';
    else if (status >= 400) level = 'warn';
    else if (ms > this.cfg.slowMs && type !== 'eventsource') level = 'warn';
    const ev = { kind: 'net', level, type, method: r.method(), url: maskUrl(url), path: maskUrl(shortUrl(url, this.origin)), status, ms, fail, rid: start.id, slow: !fail && ms > this.cfg.slowMs };
    if (bad && res && (type === 'fetch' || type === 'xhr' || type === 'document')) {
      try {
        const body = await Promise.race([res.text(), new Promise((_, no) => setTimeout(() => no(new Error('slow body')), 1500))]);
        ev.body = short(maskSecrets(body.replace(/\s+/g, ' ')), 500);
      } catch {
        /* no body */
      }
      const sent = r.postData();
      if (sent) ev.sent = short(maskSecrets(sent), 300);
    }
    this.emit(ev);
  }

  watchSocket(ws) {
    const u = shortUrl(ws.url(), this.origin);
    this.emit({ kind: 'ws', level: 'info', text: `socket open ${u}` });
    const frame = (dir) => (f) => {
      const p = typeof f.payload === 'string' ? f.payload : '';
      let op = '';
      let err = '';
      try {
        const o = JSON.parse(p);
        if (o && typeof o === 'object') {
          op = String(o.op || o.type || o.event || o.action || o.method || '');
          err = o.err || o.error || (o.ok === false ? o.message || 'ok:false' : '');
          if (err && typeof err !== 'string') err = JSON.stringify(err);
        }
      } catch {
        /* not JSON */
      }
      this.emit({ kind: 'ws', dir, level: err ? 'error' : 'info', op, size: p.length, data: short(maskSecrets(p), 240), text: err ? `${dir} ${op || 'message'} with error: ${short(maskSecrets(err), 300)}` : `${dir} ${op || short(p, 60) || '<binary>'}` });
    };
    ws.on('framesent', frame('sent'));
    ws.on('framereceived', frame('recv'));
    ws.on('socketerror', (e) => this.emit({ kind: 'ws', level: 'error', text: `socket error on ${u}: ${e}` }));
    ws.on('close', () => this.emit({ kind: 'ws', level: 'warn', text: `socket closed ${u}` }));
  }

  // Wait until the page has gone quiet (no requests in flight), up to a limit.
  async settle(maxMs = 2500) {
    await sleep(200);
    const until = Date.now() + maxMs;
    while (Date.now() < until) {
      const busy = [...this.inflight].filter((r) => r.resourceType() !== 'eventsource' && r.resourceType() !== 'websocket');
      if (!busy.length) break;
      await sleep(100);
    }
    await sleep(150);
  }

  // ---------- finding things on the page ----------

  refInfo(ref) {
    const esc = ref.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const m = new RegExp(`-\\s+([a-z]+)(?:\\s+"((?:[^"\\\\]|\\\\.)*)")?[^\\n]*\\[ref=${esc}\\]`).exec(this.lastSnapshot);
    return m ? { role: m[1], name: m[2] ? m[2].replace(/\\"/g, '"') : '' } : null;
  }

  async resolve(target) {
    const page = this.page;
    if (!target) throw new Error('say what to act on: a ref from `shipcheck look` (like e12), a Playwright selector, or visible text');
    if (/^(f\d+)?e\d+$/.test(target)) {
      if (!this.lastSnapshot) throw new Error(`ref ${target} is unknown: run \`shipcheck look\` first`);
      const info = this.refInfo(target);
      const code = info && info.name ? `page.getByRole(${js(info.role)}, { name: ${js(info.name)}, exact: true })` : `page.getByRef(${js(target)}) /* TODO: stable locator */`;
      return { loc: page.getByRef(target), code, label: info ? `${info.role} "${info.name}"` : target };
    }
    const looksLikeSelector = /^(css|xpath|text|role|id|data-testid|internal:[a-z-]+)=/.test(target) || /^[#.[]/.test(target) || /^\/\//.test(target) || (!/\s/.test(target) && /[#.[\]>=:]/.test(target));
    if (looksLikeSelector) {
      const loc = page.locator(target);
      const n = await loc.count().catch(() => 0);
      const strong = /^(css|xpath|text|role|id|data-testid|internal:[a-z-]+)=/.test(target) || /^[#[]|^\/\//.test(target) || /[[\]>=]/.test(target);
      if (n > 0 || strong) return { loc: n > 1 ? loc.first() : loc, code: `page.locator(${js(target)})${n > 1 ? '.first()' : ''}`, label: target };
      // looked like a selector (e.g. "demo.html") but matched nothing: treat it as visible text
    }
    const tries = [
      ['getByRole', ['button', { name: target }]],
      ['getByRole', ['link', { name: target }]],
      ['getByLabel', [target]],
      ['getByPlaceholder', [target]],
      ['getByRole', ['textbox', { name: target }]],
      ['getByRole', ['tab', { name: target }]],
      ['getByRole', ['menuitem', { name: target }]],
      ['getByRole', ['checkbox', { name: target }]],
      ['getByRole', ['option', { name: target }]],
      ['getByTitle', [target]],
      ['getByText', [target]],
    ];
    for (const [method, args] of tries) {
      const loc = page[method](...args);
      const n = await loc.count().catch(() => 0);
      if (n > 0) {
        const code = `page.${method}(${args.map((a) => (typeof a === 'object' ? `{ name: ${js(a.name)} }` : js(a))).join(', ')})${n > 1 ? '.first()' : ''}`;
        const kind = method === 'getByRole' ? args[0] : method.replace('getBy', '').toLowerCase();
        return { loc: n > 1 ? loc.first() : loc, code, label: `${kind} "${target}"${n > 1 ? ` (first of ${n})` : ''}` };
      }
    }
    // Not on the main page: look inside frames (previews, embeds, payment widgets...).
    const kids = page.frames().filter((f) => f !== page.mainFrame());
    for (let k = 0; k < kids.length; k++) {
      for (const [method, args] of [['getByRole', ['button', { name: target }]], ['getByRole', ['link', { name: target }]], ['getByLabel', [target]], ['getByText', [target]]]) {
        const loc = kids[k][method](...args);
        const n = await loc.count().catch(() => 0);
        if (n > 0) {
          const inner = `${method}(${args.map((a) => (typeof a === 'object' ? `{ name: ${js(a.name)} }` : js(a))).join(', ')})`;
          return { loc: loc.first(), code: `page.locator('iframe').nth(${k}).contentFrame().${inner}.first()`, label: `${method === 'getByRole' ? args[0] : method.replace('getBy', '').toLowerCase()} "${target}" in frame ${k + 1}` };
        }
      }
    }
    throw new Error(`nothing on the page matches "${target}". Run \`shipcheck look\` and use a ref like e12`);
  }

  // Is this text visible anywhere (main page or any frame)? Polls until it is (or is gone) or time runs out.
  async textState(text, want = 'visible', timeout = 5000) {
    const until = Date.now() + timeout;
    for (;;) {
      let where = -1;
      const frames = this.page.frames();
      for (let i = 0; i < frames.length && where < 0; i++) {
        if (await frames[i].getByText(text).first().isVisible().catch(() => false)) where = i;
      }
      if (want === 'visible' && where >= 0) return { ok: true, frame: where };
      if (want === 'hidden' && where < 0) return { ok: true, frame: -1 };
      if (Date.now() > until) return { ok: false, frame: where };
      await sleep(200);
    }
  }

  async look({ full = false, boxes = false } = {}) {
    const snap = await this.page.ariaSnapshot({ mode: 'ai', boxes });
    this.lastSnapshot = snap;
    const head = `page: ${maskUrl(this.page.url())}  title: ${await this.page.title().catch(() => '')}`;
    const max = full ? Infinity : 7000;
    const body = snap.length > max ? snap.slice(0, max) + `\n… (cut at ${max} chars, run \`shipcheck look --full\`)` : snap;
    return `${head}\n${body}`;
  }
}

function safeOrigin(u) {
  try {
    return new URL(u).origin;
  } catch {
    return null;
  }
}
