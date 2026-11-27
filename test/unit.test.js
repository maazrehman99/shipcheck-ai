import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { levelOf } from '../src/logs.js';
import { classify } from '../src/changes.js';
import { detect } from '../src/detect.js';
import { analyze } from '../src/check.js';
import { maskSecrets } from '../src/util.js';
import { hostAllowed, normalizeConfig, parseViewport } from '../src/config.js';

test('log levels', () => {
  assert.equal(levelOf('TypeError: x is undefined'), 'error');
  assert.equal(levelOf('Traceback (most recent call last):'), 'error');
  assert.equal(levelOf('INFO: 127.0.0.1 - "POST /api/x HTTP/1.1" 500 Internal Server Error'), 'error');
  assert.equal(levelOf('"GET /api/x HTTP/1.1" 404'), 'warn');
  assert.equal(levelOf('compiled with 0 errors'), 'info');
  assert.equal(levelOf('server listening on 3000'), 'info');
  assert.equal(levelOf('(node:1) DeprecationWarning: x'), 'warn');
  assert.equal(levelOf('something on stderr', 'stderr'), 'stderr');
});

test('classify changed files', () => {
  assert.equal(classify('src/components/Button.tsx'), 'frontend');
  assert.equal(classify('public/app.css'), 'frontend');
  assert.equal(classify('api/routers/invites.py'), 'backend');
  assert.equal(classify('server.mjs'), 'backend');
  assert.equal(classify('README.md'), 'docs');
  assert.equal(classify('tests/login.spec.ts'), 'test');
  assert.equal(classify('package.json'), 'config');
  assert.equal(classify('.claude/settings.json'), 'tooling');
  assert.equal(classify('src\\pages\\index.vue'), 'frontend');
});

function tmpProject(files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shipcheck-'));
  for (const [f, c] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
    fs.writeFileSync(path.join(dir, f), c);
  }
  return dir;
}

test('detect: vite frontend + fastapi backend + postgres', () => {
  const dir = tmpProject({
    'frontend/package.json': JSON.stringify({ scripts: { dev: 'vite' }, devDependencies: { vite: '5' } }),
    'backend/requirements.txt': 'fastapi\nuvicorn\n',
    'backend/app/main.py': 'from fastapi import FastAPI\napi = FastAPI()\n',
    'docker-compose.yml': 'services:\n  db:\n    image: postgres:16\n    ports:\n      - "5432:5432"\n',
  });
  const d = detect(dir);
  const web = d.services.find((s) => s.role === 'frontend');
  const api = d.services.find((s) => s.role === 'backend');
  assert.equal(web.url, 'http://localhost:5173');
  assert.equal(web.cwd, 'frontend');
  assert.match(api.cmd, /uvicorn app\.main:api/);
  assert.equal(d.logs[0].name, 'db');
  assert.equal(d.appUrl, 'http://localhost:5173');
});

test('detect: next.js with pnpm', () => {
  const dir = tmpProject({ 'package.json': JSON.stringify({ scripts: { dev: 'next dev -p 3100' }, dependencies: { next: '15', react: '19' } }), 'pnpm-lock.yaml': '' });
  const d = detect(dir);
  assert.equal(d.services[0].cmd, 'pnpm run dev');
  assert.equal(d.services[0].url, 'http://localhost:3100');
  assert.equal(d.services[0].role, 'fullstack');
});

test('detect: node server with static pages reads PORT fallback', () => {
  const dir = tmpProject({ 'package.json': JSON.stringify({ scripts: { start: 'node server.mjs' }, dependencies: { ws: '8' } }), 'server.mjs': 'const port = process.env.PORT || 8788;', 'public/index.html': '<p>' });
  const d = detect(dir);
  assert.equal(d.services[0].role, 'fullstack');
  assert.equal(d.services[0].url, 'http://localhost:8788');
});

test('analyze links backend errors to requests and keeps the stack', () => {
  const t = Date.now();
  const events = [
    { kind: 'net', level: 'error', type: 'fetch', method: 'POST', url: 'http://localhost:1/api/x', path: '/api/x', status: 500, ms: 5, t },
    { kind: 'log', source: 'api', level: 'error', text: 'POST /api/x 500 id=abcd.2', t },
    { kind: 'log', source: 'api', level: 'error', text: 'TypeError: boom', t },
    { kind: 'log', source: 'api', level: 'error-cont', text: '    at f (server.js:3:1)', t },
    { kind: 'console', level: 'warn', type: 'warning', text: 'slow', t },
  ];
  const a = analyze(events, 'abcd');
  assert.equal(a.problems.length, 3);
  assert.match(a.problems[1].link, /shipcheck id/);
  assert.deepEqual(a.problems[2].more, ['    at f (server.js:3:1)']);
  assert.equal(a.warnings.length, 1);
});

test('secrets are masked', () => {
  assert.equal(maskSecrets('{"email":"a@b.c","password":"hunter2"}'), '{"email":"a@b.c","password":"•••"}');
  assert.ok(!maskSecrets('Authorization: Bearer abc.def').includes('abc.def'));
  assert.ok(!maskSecrets('token=xyz123&x=1').includes('xyz123'));
});

test('only localhost by default', () => {
  const cfg = normalizeConfig({}, '/x');
  assert.ok(hostAllowed(cfg, 'http://localhost:3000/a'));
  assert.ok(hostAllowed(cfg, 'http://127.0.0.1:8000'));
  assert.ok(!hostAllowed(cfg, 'https://example.com'));
  const cfg2 = normalizeConfig({ safety: { allowHosts: ['staging.example.com'] } }, '/x');
  assert.ok(hostAllowed(cfg2, 'https://staging.example.com/login'));
  assert.deepEqual(parseViewport('phone'), { width: 390, height: 844 });
  assert.deepEqual(parseViewport('1024x700'), { width: 1024, height: 700 });
});

test('secret URL params are hidden', async () => {
  const { maskUrl } = await import('../src/util.js');
  assert.equal(maskUrl('http://localhost:8799/#k=abc123'), 'http://localhost:8799/#k=•••');
  assert.equal(maskUrl('http://x/cb?code=xyz&state=ok'), 'http://x/cb?code=•••&state=ok');
  assert.equal(maskUrl('http://x/a?page=2'), 'http://x/a?page=2');
});

test('detect: yarn workspaces in clients/, port clash, missing .env, outside backend, database url', () => {
  const dir = tmpProject({
    'package.json': JSON.stringify({ private: true, workspaces: ['clients/*'], scripts: { dev: 'yarn workspace web dev && yarn workspace admin dev' } }),
    'yarn.lock': '',
    'clients/web/package.json': JSON.stringify({ name: 'web', scripts: { dev: 'next dev' }, dependencies: { next: '16', react: '19' } }),
    'clients/web/.env.example': 'API_URL=\nSECRET=\n',
    'clients/web/.env.local': 'API_URL=http://0.0.0.0:7272/v1\nDATABASE_URL=postgres://u:p@localhost:5432/app\n',
    'clients/admin/package.json': JSON.stringify({ name: 'admin', scripts: { dev: 'vite' }, devDependencies: { vite: '5' } }),
    'clients/admin/.env.example': 'X=\n',
  });
  const d = detect(dir);
  const web = d.services.find((s) => s.name === 'web');
  const admin = d.services.find((s) => s.name === 'admin');
  const api = d.services.find((s) => s.external);
  assert.equal(web.url, 'http://localhost:3000');
  assert.equal(web.start, 'auto');
  assert.equal(admin.start, 'never');
  assert.equal(api.url, 'http://localhost:7272');
  assert.equal(d.appUrl, 'http://localhost:3000');
  assert.ok(d.notes.some((n) => /clients\/web: 1 setting/.test(n)), 'missing SECRET noticed');
  assert.ok(d.notes.some((n) => /clients\/admin: no \.env/.test(n)));
  assert.equal(d.db[0].url, '${DATABASE_URL}');
  assert.ok(!JSON.stringify(d).includes('u:p@'), 'database password never copied');
});

test('detect: two vite apps on one port get a --port flag', () => {
  const dir = tmpProject({
    'package.json': JSON.stringify({ workspaces: ['apps/*'] }),
    'apps/web/package.json': JSON.stringify({ name: 'web', scripts: { dev: 'vite' }, devDependencies: { vite: '5' } }),
    'apps/docs/package.json': JSON.stringify({ name: 'docs', scripts: { dev: 'vite' }, devDependencies: { vite: '5' } }),
  });
  const docs = detect(dir).services.find((s) => s.name === 'docs');
  assert.equal(docs.url, 'http://localhost:5174');
  assert.equal(docs.cmd, 'npm run dev -- --port 5174');
});

test('database guard: reads only, keeps text values', async () => {
  const { checkReadOnly, safeUrl } = await import('../src/db.js');
  assert.equal(checkReadOnly("select * from t where name = 'drop me; now'"), "select * from t where name = 'drop me; now'");
  assert.equal(checkReadOnly('select updated_at, created_by from t;'), 'select updated_at, created_by from t');
  for (const bad of ['delete from t', 'select 1; drop table t', 'with x as (delete from t returning *) select * from x', 'update t set a=1', 'pragma journal_mode = wal'])
    assert.throws(() => checkReadOnly(bad));
  assert.equal(safeUrl('postgres://user:secret@host:5432/db'), 'postgres://user:•••@host:5432/db');
});

test('database: sqlite read-only query and masked columns', async () => {
  const { readQuery, formatRows, firstValue } = await import('../src/db.js');
  const { DatabaseSync } = await import('node:sqlite');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shipcheck-db-'));
  const file = path.join(dir, 'app.db');
  const w = new DatabaseSync(file);
  w.exec("create table users(id integer primary key, email text, password_hash text); insert into users(email, password_hash) values ('a@x.io','$2b$secret')");
  w.close();
  const res = await readQuery({ name: 'db', url: `sqlite://${file}` }, dir, 'select email, password_hash from users');
  assert.equal(firstValue(res), 'a@x.io');
  const table = formatRows(res);
  assert.ok(table.includes('a@x.io') && !table.includes('$2b$secret'));
  await assert.rejects(readQuery({ name: 'db', url: `sqlite://${file}` }, dir, "select 1; insert into users(email) values('b')"));
});

test('secrets are filled in and scrubbed from recorded text', async () => {
  const { fillSecrets, scrub } = await import('../src/secrets.js');
  const s = { TEST_PASSWORD: 'p4ssw0rd!' };
  assert.equal(fillSecrets('{{secret:TEST_PASSWORD}}', s).real, 'p4ssw0rd!');
  assert.throws(() => fillSecrets('{{secret:NOPE}}', s));
  assert.equal(scrub('login failed for p4ssw0rd! again', s), 'login failed for ••• again');
});

test('port owner folder check', async () => {
  const { inside } = await import('../src/ports.js');
  assert.ok(inside('/home/a/proj/clients/web', '/home/a/proj'));
  assert.ok(!inside('/home/a/proj-other/clients/web', '/home/a/proj'));
  assert.ok(!inside(null, '/home/a/proj'));
});
