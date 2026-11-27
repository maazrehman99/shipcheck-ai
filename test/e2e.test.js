// Full run against the planted-bug todo app: browser + backend logs + hook.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const BIN = path.join(HERE, '..', 'bin', 'shipcheck.js');

function sc(cwd, ...args) {
  const r = spawnSync(process.execPath, [BIN, ...args], { cwd, encoding: 'utf8', timeout: 120000, env: { ...process.env, PORT: '' } });
  return (r.stdout || '') + (r.stderr || '');
}

test('finds the planted bug from both ends and the hook reminds once', { timeout: 180000 }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shipcheck-e2e-'));
  fs.cpSync(path.join(HERE, 'fixtures', 'todo-app'), dir, { recursive: true });
  const git = (...a) => execFileSync('git', a, { cwd: dir, stdio: 'ignore' });
  git('init', '-q');
  git('add', '-A');
  git('-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', 'init');
  try {
    assert.match(sc(dir, 'init', '--claude'), /fullstack/);
    fs.appendFileSync(path.join(dir, 'server.mjs'), '\n// a change\n');
    const before = JSON.parse(spawnSync(process.execPath, [BIN, 'hook'], { cwd: dir, input: JSON.stringify({ cwd: dir }), encoding: 'utf8' }).stdout || '{}');
    assert.equal(before.decision, 'block');
    const again = spawnSync(process.execPath, [BIN, 'hook'], { cwd: dir, input: JSON.stringify({ cwd: dir, stop_hook_active: true }), encoding: 'utf8' }).stdout;
    assert.equal(again, '');

    const up = sc(dir, 'up');
    if (/No browser found/.test(up)) return; // no Chromium on this machine
    assert.match(up, /ready in/);
    sc(dir, 'step', 'add a todo');
    sc(dir, 'open', '/');
    sc(dir, 'fill', 'New todo', 'Walk the dog');
    assert.match(sc(dir, 'click', 'Add'), /POST \/api\/todos 201/);
    assert.match(sc(dir, 'check'), /no problems found/);
    sc(dir, 'step', 'add an empty todo');
    sc(dir, 'click', 'Add');
    const check = sc(dir, 'check');
    assert.match(check, /POST \/api\/todos → 500/);
    assert.match(check, /TypeError: Cannot read properties of undefined/);
    assert.match(check, /server\.mjs:\d+/);
    assert.match(check, /carries this run’s shipcheck id/);
    assert.match(check, /save failed: 500/);
    assert.match(sc(dir, 'report'), /PROBLEMS/);
    assert.ok(fs.readdirSync(path.join(dir, '.shipcheck', 'runs')).length >= 1);
    const after = spawnSync(process.execPath, [BIN, 'hook'], { cwd: dir, input: JSON.stringify({ cwd: dir }), encoding: 'utf8' }).stdout;
    assert.equal(after, '', 'no reminder once the change was checked');
    const t = sc(dir, 'save-test', 'add todo');
    const spec = fs.readFileSync(path.join(dir, 'tests', 'shipcheck', 'add-todo.spec.js'), 'utf8');
    assert.match(t, /saved a Playwright test/);
    assert.match(spec, /getByRole\('button', \{ name: 'Add' \}\)\.click\(\)/);
  } finally {
    sc(dir, 'down');
  }
});
