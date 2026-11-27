// Look at a project and guess its parts: what is frontend, what is backend, how each starts, where it listens.
import fs from 'node:fs';
import path from 'node:path';
import { readJSON, readText } from './util.js';

const FRONT_NODE = [
  ['next', 'Next.js', 3000, 'fullstack'],
  ['nuxt', 'Nuxt', 3000, 'fullstack'],
  ['@remix-run/dev', 'Remix', 3000, 'fullstack'],
  ['@sveltejs/kit', 'SvelteKit', 5173, 'fullstack'],
  ['astro', 'Astro', 4321, 'frontend'],
  ['@angular/core', 'Angular', 4200, 'frontend'],
  ['react-scripts', 'Create React App', 3000, 'frontend'],
  ['vite', 'Vite', 5173, 'frontend'],
  ['@vue/cli-service', 'Vue CLI', 8080, 'frontend'],
  ['gatsby', 'Gatsby', 8000, 'frontend'],
  ['expo', 'Expo (web)', 8081, 'frontend'],
];
const BACK_NODE = [
  ['@nestjs/core', 'NestJS', 3000],
  ['express', 'Express', 3000],
  ['fastify', 'Fastify', 3000],
  ['koa', 'Koa', 3000],
  ['hono', 'Hono', 3000],
  ['@hapi/hapi', 'hapi', 3000],
  ['ws', 'Node WebSocket server', 3000],
];
const SUBDIRS = ['frontend', 'backend', 'client', 'server', 'web', 'api', 'app', 'ui', 'site'];

function pm(dir, root) {
  for (const d of [dir, root]) {
    if (fs.existsSync(path.join(d, 'pnpm-lock.yaml'))) return 'pnpm';
    if (fs.existsSync(path.join(d, 'yarn.lock'))) return 'yarn';
    if (fs.existsSync(path.join(d, 'bun.lockb')) || fs.existsSync(path.join(d, 'bun.lock'))) return 'bun';
  }
  return 'npm';
}

const runScript = (manager, script) => (manager === 'npm' ? (script === 'start' ? 'npm start' : `npm run ${script}`) : manager === 'yarn' ? `yarn ${script}` : `${manager} run ${script}`);

// Find a port number in a script or the main server file.
function guessPort(text, fallback) {
  const pats = [/--port[= ](\d{2,5})/, /-p[= ](\d{2,5})\b/, /PORT\s*(?:\)|\]|\b)\s*(?:\|\||\?\?)\s*['"]?(\d{2,5})/, /PORT\s*=\s*['"]?(\d{2,5})/, /\.listen\(\s*(\d{2,5})/, /port\s*[:=]\s*(\d{2,5})/i];
  for (const p of pats) {
    const m = p.exec(text);
    if (m && +m[1] > 79) return +m[1];
  }
  return fallback;
}

function nodeProject(dir, root) {
  const pkg = readJSON(path.join(dir, 'package.json'));
  if (!pkg) return [];
  const deps = { ...pkg.dependencies, ...pkg.devDependencies };
  const scripts = pkg.scripts || {};
  const manager = pm(dir, root);
  const script = scripts.dev ? 'dev' : scripts.start ? 'start' : scripts.serve ? 'serve' : null;
  const scriptText = script ? scripts[script] : '';
  const rel = path.relative(root, dir) || '.';
  const out = [];
  const front = FRONT_NODE.find(([d]) => deps[d]);
  const back = BACK_NODE.find(([d]) => deps[d]);
  const mainFile = [pkg.main, 'server.js', 'server.mjs', 'server.ts', 'index.js', 'index.mjs', 'src/server.ts', 'src/index.ts', 'src/main.ts', 'app.js'].filter(Boolean).find((f) => fs.existsSync(path.join(dir, f)));
  const mainText = mainFile ? readText(path.join(dir, mainFile)) : '';
  const hasStatic = ['public/index.html', 'static/index.html', 'www/index.html'].some((f) => fs.existsSync(path.join(dir, f)));
  if (front) {
    const [, name, port, role] = front;
    out.push({ name: rel === '.' ? 'web' : path.basename(dir), role, stack: name, cmd: script ? runScript(manager, script) : null, cwd: rel, port: guessPort(scriptText, port) });
  }
  if (back && (!front || mainFile)) {
    const [, name, port] = back;
    const role = !front && hasStatic ? 'fullstack' : 'backend';
    const backScript = front ? (scripts['dev:server'] ? 'dev:server' : scripts.server ? 'server' : null) : script;
    out.push({ name: rel === '.' ? (role === 'fullstack' ? 'app' : 'api') : path.basename(dir), role, stack: name + (role === 'fullstack' ? ' + static pages' : ''), cmd: backScript ? runScript(manager, backScript) : mainFile ? `node ${mainFile}` : null, cwd: rel, port: guessPort(mainText + '\n' + scriptText, port) });
  }
  if (!out.length && script) out.push({ name: rel === '.' ? 'app' : path.basename(dir), role: hasStatic ? 'fullstack' : 'app', stack: 'Node', cmd: runScript(manager, script), cwd: rel, port: guessPort(mainText + '\n' + scriptText, 3000) });
  return out;
}

function pythonProject(dir, root) {
  const reqs = ['pyproject.toml', 'requirements.txt', 'requirements-dev.txt', 'Pipfile', 'setup.py'].map((f) => readText(path.join(dir, f))).join('\n').toLowerCase();
  const rel = path.relative(root, dir) || '.';
  const py = process.platform === 'win32' ? 'python' : 'python3';
  if (fs.existsSync(path.join(dir, 'manage.py')) || /\bdjango\b/.test(reqs)) return [{ name: 'api', role: 'backend', stack: 'Django', cmd: `${py} manage.py runserver 8000`, cwd: rel, port: 8000 }];
  if (!reqs.trim()) return [];
  const pyFiles = listPy(dir);
  if (/\bfastapi\b/.test(reqs)) {
    const hit = pyFiles.find((f) => /FastAPI\s*\(/.test(readText(path.join(dir, f))));
    const mod = hit ? hit.replace(/\.py$/, '').replace(/[\\/]/g, '.') : 'main';
    const varName = hit ? /(\w+)\s*=\s*FastAPI\s*\(/.exec(readText(path.join(dir, hit)))?.[1] || 'app' : 'app';
    return [{ name: 'api', role: 'backend', stack: 'FastAPI', cmd: `${py} -m uvicorn ${mod}:${varName} --reload --port 8000`, cwd: rel, port: 8000 }];
  }
  if (/\bflask\b/.test(reqs)) {
    const hit = pyFiles.find((f) => /Flask\s*\(/.test(readText(path.join(dir, f))));
    return [{ name: 'api', role: 'backend', stack: 'Flask', cmd: `${py} -m flask --app ${hit || 'app.py'} run --port 5000`, cwd: rel, port: 5000 }];
  }
  return [];
}

function listPy(dir, depth = 0, base = dir) {
  if (depth > 2) return [];
  let out = [];
  let entries = [];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const e of entries) {
    if (e.name.startsWith('.') || ['node_modules', 'venv', '.venv', 'env', '__pycache__', 'tests', 'test'].includes(e.name)) continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out = out.concat(listPy(p, depth + 1, base));
    else if (e.name.endsWith('.py')) out.push(path.relative(base, p));
  }
  return out;
}

function otherStacks(dir, root) {
  const rel = path.relative(root, dir) || '.';
  const out = [];
  if (fs.existsSync(path.join(dir, 'Gemfile')) && /\brails\b/.test(readText(path.join(dir, 'Gemfile')))) out.push({ name: 'app', role: 'fullstack', stack: 'Rails', cmd: 'bin/rails server -p 3000', cwd: rel, port: 3000 });
  if (fs.existsSync(path.join(dir, 'artisan'))) out.push({ name: 'app', role: 'fullstack', stack: 'Laravel', cmd: 'php artisan serve --port=8000', cwd: rel, port: 8000 });
  if (fs.existsSync(path.join(dir, 'go.mod'))) out.push({ name: 'api', role: 'backend', stack: 'Go', cmd: 'go run .', cwd: rel, port: guessPort(readText(path.join(dir, 'main.go')), 8080) });
  if (fs.existsSync(path.join(dir, 'pom.xml')) || fs.existsSync(path.join(dir, 'build.gradle')) || fs.existsSync(path.join(dir, 'build.gradle.kts'))) {
    const mvn = fs.existsSync(path.join(dir, 'pom.xml'));
    const wrapper = process.platform === 'win32' ? (mvn ? 'mvnw.cmd' : 'gradlew.bat') : mvn ? './mvnw' : './gradlew';
    const text = readText(path.join(dir, mvn ? 'pom.xml' : 'build.gradle')) + readText(path.join(dir, 'build.gradle.kts'));
    if (/spring-boot/.test(text)) out.push({ name: 'api', role: 'backend', stack: 'Spring Boot', cmd: mvn ? `${wrapper} spring-boot:run` : `${wrapper} bootRun`, cwd: rel, port: 8080 });
  }
  return out;
}

function compose(root) {
  const file = ['docker-compose.yml', 'docker-compose.yaml', 'compose.yml', 'compose.yaml'].find((f) => fs.existsSync(path.join(root, f)));
  if (!file) return null;
  const text = readText(path.join(root, file));
  const services = [];
  let inServices = false;
  let cur = null;
  for (const line of text.split('\n')) {
    if (/^services:\s*$/.test(line)) {
      inServices = true;
      continue;
    }
    if (inServices && /^\S/.test(line)) inServices = false;
    if (!inServices) continue;
    const m = /^ {2}([A-Za-z0-9_.-]+):\s*$/.exec(line);
    if (m) {
      cur = { name: m[1], ports: [], image: '' };
      services.push(cur);
      continue;
    }
    if (!cur) continue;
    const img = /^\s+image:\s*["']?([^"'\s]+)/.exec(line);
    if (img) cur.image = img[1];
    const port = /^\s+-\s*["']?(?:[\d.]+:)?(\d{2,5}):\d{2,5}/.exec(line);
    if (port) cur.ports.push(+port[1]);
  }
  for (const s of services) s.db = /postgres|mysql|mariadb|mongo|redis|valkey|sqlserver|mssql|cockroach|clickhouse|elastic|opensearch|rabbitmq|kafka|minio|mailhog|mailpit/i.test(s.image + ' ' + s.name);
  return { file, services };
}

export function detect(root) {
  let found = [];
  const dirs = [root];
  for (const d of SUBDIRS) if (fs.existsSync(path.join(root, d))) dirs.push(path.join(root, d));
  for (const group of ['apps', 'packages', 'services']) {
    const g = path.join(root, group);
    if (fs.existsSync(g)) for (const e of fs.readdirSync(g, { withFileTypes: true })) if (e.isDirectory()) dirs.push(path.join(g, e.name));
  }
  for (const d of dirs) found = found.concat(nodeProject(d, root), pythonProject(d, root), otherStacks(d, root));
  // One root package.json running a monorepo: keep the sub-apps, drop a duplicate root "app" guess.
  if (found.length > 1) found = found.filter((s) => !(s.cwd === '.' && s.stack === 'Node'));
  // Same port twice: keep the first.
  const seen = new Set();
  found = found.filter((s) => {
    const k = `${s.port}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
  const dc = compose(root);
  const notes = [];
  const logs = [];
  if (dc) {
    const dbs = dc.services.filter((s) => s.db);
    if (!found.length) {
      const web = dc.services.find((s) => !s.db && s.ports.length);
      found.push({ name: 'stack', role: 'fullstack', stack: `Docker Compose (${dc.file})`, cmd: 'docker compose up', cwd: '.', port: web?.ports[0] || 3000 });
    } else if (dbs.length) {
      for (const db of dbs) logs.push({ name: db.name, cmd: `docker compose logs -f --no-color --since 1s ${db.name}` });
      notes.push(`database/services in ${dc.file}: ${dbs.map((d) => d.name).join(', ')} (shipcheck will read their logs; start them yourself with docker compose up -d)`);
    }
  }
  const services = found.map((s) => ({ name: s.name, role: s.role, stack: s.stack, cmd: s.cmd, cwd: s.cwd, url: `http://localhost:${s.port}` }));
  const front = services.find((s) => /front|full/.test(s.role)) || services[0];
  return { services, logs, notes, appUrl: front?.url || 'http://localhost:3000' };
}

export function formatDetect(d) {
  const L = [];
  if (!d.services.length) L.push('could not tell how this app starts. Fill "services" in shipcheck.config.json by hand.');
  for (const s of d.services) L.push(`  ${s.role.padEnd(9)} ${s.name.padEnd(8)} ${s.stack.padEnd(26)} ${s.cmd || '(no start command found)'}  → ${s.url}${s.cwd !== '.' ? `  (in ${s.cwd})` : ''}`);
  for (const l of d.logs) L.push(`  logs      ${l.name.padEnd(8)} ${l.cmd}`);
  for (const n of d.notes) L.push(`  note: ${n}`);
  L.push(`  app url: ${d.appUrl}`);
  return L.join('\n');
}
