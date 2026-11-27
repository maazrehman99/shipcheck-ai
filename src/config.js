import path from 'node:path';
import { CONFIG_NAME, readJSON } from './util.js';

export const VIEWPORTS = {
  phone: { width: 390, height: 844 },
  tablet: { width: 820, height: 1180 },
  desktop: { width: 1280, height: 800 },
  wide: { width: 1600, height: 900 },
};

export function parseViewport(v) {
  if (!v) return VIEWPORTS.desktop;
  if (typeof v === 'object') return v;
  if (VIEWPORTS[v]) return VIEWPORTS[v];
  const m = /^(\d{3,4})x(\d{3,4})$/.exec(v);
  if (m) return { width: +m[1], height: +m[2] };
  throw new Error(`unknown viewport "${v}". Use phone, tablet, desktop, wide or WIDTHxHEIGHT`);
}

const DEFAULT_HOSTS = ['localhost', '127.0.0.1', '::1', '[::1]', '0.0.0.0'];

export function loadConfig(root) {
  const raw = readJSON(path.join(root, CONFIG_NAME), null);
  return normalizeConfig(raw || {}, root, !!raw);
}

export function normalizeConfig(c, root, found = true) {
  const services = (c.services || []).map((s, i) => ({
    name: s.name || `service${i + 1}`,
    role: s.role || 'app',
    cmd: s.cmd || null,
    cwd: path.resolve(root, s.cwd || '.'),
    url: s.url || null,
    env: s.env || {},
    readyTimeoutMs: s.readyTimeoutMs ?? 90000,
    // auto: use the running app if the url answers, else start cmd. never: only attach. always: always start.
    start: s.start || 'auto',
    external: !!s.external,
  }));
  const appUrl = c.app?.url || services.find((s) => s.url && /front|app|full|web/.test(s.role))?.url || services.find((s) => s.url)?.url || 'http://localhost:3000';
  return {
    found,
    root,
    app: { url: appUrl },
    services,
    logs: (c.logs || []).map((l, i) => ({
      name: l.name || `log${i + 1}`,
      file: l.file ? path.resolve(root, l.file) : null,
      cmd: l.cmd || null,
      cwd: path.resolve(root, l.cwd || '.'),
    })),
    browser: {
      headless: c.browser?.headless ?? true,
      viewport: c.browser?.viewport || 'desktop',
      args: c.browser?.args || [],
      executablePath: c.browser?.executablePath || null,
      channel: c.browser?.channel || null,
      serviceWorkers: c.browser?.serviceWorkers || 'allow',
      video: c.browser?.video ?? false,
      permissions: c.browser?.permissions || [],
    },
    safety: { allowHosts: [...new Set([...DEFAULT_HOSTS, ...(c.safety?.allowHosts || [])])] },
    ignore: {
      console: (c.ignore?.console || []).map((r) => new RegExp(r, 'i')),
      network: ['/favicon\\.ico', ...(c.ignore?.network || [])].map((r) => new RegExp(r, 'i')),
      logs: (c.ignore?.logs || []).map((r) => new RegExp(r, 'i')),
      files: c.ignore?.files || [],
    },
    db: (c.db || []).map((d, i) => ({ name: d.name || (i ? `db${i + 1}` : 'db'), url: d.url || '', envFile: d.envFile || null })),
    slowMs: c.slowMs ?? 2000,
    idleMinutes: c.idleMinutes ?? 30,
    hook: c.hook || 'remind',
    testDir: c.testDir || 'tests/shipcheck',
  };
}

export function hostAllowed(cfg, url) {
  try {
    const u = new URL(url);
    if (u.protocol === 'about:' || u.protocol === 'data:' || u.protocol === 'blob:') return true;
    return cfg.safety.allowHosts.includes(u.hostname) || cfg.safety.allowHosts.includes(u.host);
  } catch {
    return false;
  }
}
