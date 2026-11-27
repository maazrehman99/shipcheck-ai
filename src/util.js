import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

export const CONFIG_NAME = 'shipcheck.config.json';

// Project root: the nearest folder (going up) with a shipcheck config or a .git folder.
export function findRoot(start = process.cwd()) {
  let dir = path.resolve(start);
  for (;;) {
    if (fs.existsSync(path.join(dir, CONFIG_NAME)) || fs.existsSync(path.join(dir, '.git'))) return dir;
    const up = path.dirname(dir);
    if (up === dir) return path.resolve(start);
    dir = up;
  }
}

export const stateDir = (root) => path.join(root, '.shipcheck');

export function ensureDir(p) {
  fs.mkdirSync(p, { recursive: true });
  return p;
}

export function readJSON(p, fallback = null) {
  try {
    return JSON.parse(fs.readFileSync(p, 'utf8'));
  } catch {
    return fallback;
  }
}

export function writeJSON(p, value) {
  ensureDir(path.dirname(p));
  fs.writeFileSync(p, JSON.stringify(value, null, 2) + '\n');
}

export function readText(p) {
  try {
    return fs.readFileSync(p, 'utf8');
  } catch {
    return '';
  }
}

export const stripAnsi = (s) =>
  String(s).replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, '').replace(/\x1b\][^\x07]*(\x07|\x1b\\)/g, '');

export const sha1 = (s) => crypto.createHash('sha1').update(s).digest('hex');

export const randHex = (n = 6) => crypto.randomBytes(Math.ceil(n / 2)).toString('hex').slice(0, n);

export function clock(t) {
  const d = new Date(t);
  return d.toTimeString().slice(0, 8) + '.' + String(d.getMilliseconds()).padStart(3, '0');
}

export function short(s, n = 200) {
  s = String(s ?? '');
  return s.length > n ? s.slice(0, n - 1) + '…' : s;
}

export function oneLine(s, n = 200) {
  return short(String(s ?? '').replace(/\s+/g, ' ').trim(), n);
}

// Show a URL without the origin when it is the app's own origin.
export function shortUrl(u, baseOrigin) {
  try {
    const url = new URL(u);
    const rest = url.pathname + url.search;
    if (baseOrigin && url.origin === baseOrigin) return rest;
    return url.host + rest;
  } catch {
    return String(u);
  }
}

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// JS string literal for generated test code.
export const js = (v) => (typeof v === 'string' ? `'${v.replace(/\\/g, '\\\\').replace(/'/g, "\\'").replace(/\n/g, '\\n')}'` : JSON.stringify(v));

export function slug(s, n = 48) {
  return (
    String(s)
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, n) || 'run'
  );
}

// Hide values of keys that look secret in a JSON-ish or form body.
export function maskSecrets(text) {
  return String(text ?? '')
    .replace(/(Bearer\s+)[A-Za-z0-9._~+/-]+=*/g, '$1•••')
    .replace(/("?(?:password|passwd|pass|secret|token|api[_-]?key|authorization|auth|otp|pin)"?\s*[:=]\s*)("[^"]*"|[^&,\s}]+)/gi, '$1"•••"');
}

const SECRET_PARAM = /^(k|key|apikey|api_key|token|access_token|id_token|refresh_token|code|secret|auth|sig|signature|password|pass|session|sid|jwt|otp)$/i;

// Hide secret-looking values in a URL's query and #hash (sign-in links, magic links, OAuth codes).
export function maskUrl(u) {
  return String(u ?? '').replace(/([?&#])([A-Za-z_][\w-]*)=([^&#\s]*)/g, (all, sep, name, value) => (SECRET_PARAM.test(name) && value ? `${sep}${name}=•••` : all));
}

export function isWindows() {
  return process.platform === 'win32';
}
