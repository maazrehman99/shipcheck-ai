// Test secrets (passwords for test accounts, API keys for a staging login) kept out of chat, reports and saved tests.
// Stored in .shipcheck/secrets.json (git-ignored, readable only by you). Use them as {{secret:NAME}} in commands.
import fs from 'node:fs';
import path from 'node:path';
import { stateDir, readJSON, writeJSON } from './util.js';

const file = (root) => path.join(stateDir(root), 'secrets.json');
export const SECRET_REF = /\{\{secret:([A-Za-z0-9_]+)\}\}/g;

export function loadSecrets(root) {
  const out = { ...(readJSON(file(root), {}) || {}) };
  for (const [k, v] of Object.entries(process.env)) if (k.startsWith('SHIPCHECK_SECRET_') && v) out[k.slice('SHIPCHECK_SECRET_'.length)] = v;
  return out;
}

export function setSecret(root, name, value) {
  if (!/^[A-Za-z0-9_]+$/.test(name)) throw new Error('secret names use letters, numbers and _ only, e.g. TEST_PASSWORD');
  const all = readJSON(file(root), {}) || {};
  all[name] = value;
  writeJSON(file(root), all);
  try {
    fs.chmodSync(file(root), 0o600);
  } catch {
    /* Windows */
  }
}

export function removeSecret(root, name) {
  const all = readJSON(file(root), {}) || {};
  delete all[name];
  writeJSON(file(root), all);
}

// Replace {{secret:NAME}} with the value. Returns the real text and the list of names used.
export function fillSecrets(text, secrets) {
  const used = [];
  const real = String(text).replace(SECRET_REF, (_, name) => {
    if (!(name in secrets)) throw new Error(`unknown secret ${name}. Ask the user to run: shipcheck secret set ${name}`);
    used.push(name);
    return secrets[name];
  });
  return { real, used };
}

// Hide any secret value that shows up in recorded text (logs, replies, console lines).
export function scrub(text, secrets) {
  let s = String(text ?? '');
  for (const v of Object.values(secrets)) if (v && v.length >= 4) s = s.split(v).join('•••');
  return s;
}

// Ask for a value without showing it on screen.
export async function askHidden(prompt) {
  if (!process.stdin.isTTY) {
    let data = '';
    for await (const c of process.stdin) data += c;
    return data.replace(/\r?\n$/, '');
  }
  process.stdout.write(prompt);
  process.stdin.setRawMode(true);
  process.stdin.resume();
  process.stdin.setEncoding('utf8');
  return new Promise((resolve, reject) => {
    let v = '';
    const done = (err) => {
      process.stdin.setRawMode(false);
      process.stdin.pause();
      process.stdin.removeListener('data', onData);
      process.stdout.write('\n');
      err ? reject(err) : resolve(v);
    };
    const onData = (ch) => {
      for (const c of ch) {
        if (c === '\r' || c === '\n') return done();
        if (c === '\u0003') return done(new Error('cancelled'));
        if (c === '\u007f' || c === '\b') v = v.slice(0, -1);
        else v += c;
      }
    };
    process.stdin.on('data', onData);
  });
}
