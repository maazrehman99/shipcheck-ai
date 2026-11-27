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
