// Claude Code Stop hook: if app files changed since the last shipcheck, ask Claude to test before it stops.
import path from 'node:path';
import { loadConfig } from './config.js';
import { changedFiles, fingerprint, RELEVANT } from './changes.js';
import { stateDir, readJSON, writeJSON } from './util.js';
import { binCommand } from './init.js';

export async function readStdin() {
  if (process.stdin.isTTY) return '';
  let data = '';
  for await (const chunk of process.stdin) data += chunk;
  return data;
}

export function decide(root, input) {
  const cfg = loadConfig(root);
  if (cfg.hook === 'off') return null;
  if (input?.stop_hook_active) return null; // already reminded once in this turn: never loop
  const ch = changedFiles(root);
  if (!ch.git) return null;
  const rel = ch.files.filter((f) => RELEVANT.has(f.kind));
  if (!rel.length) return null;
  const fp = fingerprint(root, ch.files);
  const last = readJSON(path.join(stateDir(root), 'last-check.json'), {});
  if (fp && last.fingerprint === fp) return null;
  const kinds = {};
  for (const f of rel) kinds[f.kind] = (kinds[f.kind] || 0) + 1;
  const what = Object.entries(kinds)
    .map(([k, n]) => `${n} ${k}`)
    .join(', ');
  const bin = binCommand(root);
  return {
    decision: 'block',
    reason: `shipcheck: app files changed since the last check (${what}). Before finishing, test the change like a user: use the shipcheck subagent (or the shipcheck skill: ${bin} changed → up → step/act/check → report). If it cannot or need not be tested in a browser, run \`${bin} skip "<reason>"\` and finish.`,
  };
}

export function skip(root, reason) {
  const ch = changedFiles(root);
  writeJSON(path.join(stateDir(root), 'last-check.json'), { fingerprint: fingerprint(root, ch.files), verdict: 'skipped', reason, at: new Date().toISOString() });
}
