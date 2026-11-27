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

// Folders listed in package.json "workspaces" or pnpm-workspace.yaml (simple globs: dir/*, dir/**, exact paths).
function workspaceDirs(root) {
  const pkg = readJSON(path.join(root, 'package.json')) || {};
  let pats = Array.isArray(pkg.workspaces) ? pkg.workspaces : pkg.workspaces?.packages || [];
  const pnpm = readText(path.join(root, 'pnpm-workspace.yaml'));
  for (const m of pnpm.matchAll(/^\s*-\s*['"]?([^'"#\n]+?)['"]?\s*$/gm)) pats.push(m[1]);
  const out = [];
  for (let pat of pats) {
    if (pat.startsWith('!')) continue;
    pat = pat.replace(/\/+$/, '');
    const star = pat.search(/\*/);
    if (star < 0) {
      if (fs.existsSync(path.join(root, pat, 'package.json'))) out.push(path.join(root, pat));
      continue;
    }
    const base = path.join(root, pat.slice(0, star).replace(/\/+$/, ''));
    const deep = pat.includes('**');
    const walk = (dir, depth) => {
      let entries = [];
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const e of entries) {
        if (!e.isDirectory() || e.name === 'node_modules' || e.name.startsWith('.')) continue;
        const p = path.join(dir, e.name);
        if (fs.existsSync(path.join(p, 'package.json'))) out.push(p);
        if (deep && depth < 3) walk(p, depth + 1);
      }
    };
    walk(base, 0);
  }
  return out;
}

// Stacks that ignore the PORT variable and need a --port flag instead.
const PORT_FLAG = { Vite: '--port', SvelteKit: '--port', Astro: '--port', Angular: '--port', 'Vue CLI': '--port', Gatsby: '-p', 'Expo (web)': '--port' };

function withPort(cmd, stack, port) {
  const flag = PORT_FLAG[stack];
  if (!cmd || !flag) return cmd; // Next.js, Nuxt, CRA and most Node servers read PORT, which shipcheck sets
  return /^(npm|pnpm|bun) /.test(cmd) ? `${cmd} -- ${flag} ${port}` : `${cmd} ${flag} ${port}`;
}

export function parseEnvFile(file) {
  const out = {};
  for (const line of readText(file).split(/\r?\n/)) {
    const m = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(line);
    if (!m) continue;
    let v = m[2].trim();
    if (/^(['"]).*\1$/.test(v)) v = v.slice(1, -1);
    else v = v.replace(/\s+#.*$/, '');
    out[m[1]] = v;
  }
  return out;
}

const ENV_FILES = ['.env', '.env.local', '.env.development', '.env.development.local'];

// Missing .env next to a .env.example, and local URLs in env files that point at services outside this repo.
function envFacts(root, dirs, knownPorts) {
  const notes = [];
  const external = [];
  for (const dir of [...new Set(dirs)]) {
    const rel = path.relative(root, dir) || '.';
    const example = ['.env.example', '.env.sample', '.env.template'].map((f) => path.join(dir, f)).find((f) => fs.existsSync(f));
    const real = ENV_FILES.map((f) => path.join(dir, f)).filter((f) => fs.existsSync(f));
    if (example) {
      const want = Object.keys(parseEnvFile(example));
      if (!real.length) notes.push(`${rel}: no .env file (there is ${path.basename(example)} with ${want.length} settings). Copy it to .env.local and fill it in, or the app may not start.`);
      else {
        const have = new Set(real.flatMap((f) => Object.keys(parseEnvFile(f))));
        const missing = want.filter((k) => !have.has(k));
        if (missing.length) notes.push(`${rel}: ${missing.length} setting(s) from ${path.basename(example)} are not set: ${missing.slice(0, 8).join(', ')}${missing.length > 8 ? ', …' : ''}`);
      }
    }
    for (const f of real) {
      for (const [k, v] of Object.entries(parseEnvFile(f))) {
        const m = /^(https?|wss?):\/\/(localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\]):(\d{2,5})/.exec(v);
        if (!m || knownPorts.has(+m[3]) || external.some((x) => x.port === +m[3])) continue;
        if (/^(DATABASE|DB|POSTGRES|PG|MYSQL|REDIS|MONGO)/i.test(k)) continue; // databases are not HTTP services
        external.push({ name: k.toLowerCase().replace(/_(base_)?url$|_api_url$|_host$/, '').replace(/^next_public_/, '').replace(/_/g, '-') || 'backend', port: +m[3], from: `${k} in ${path.relative(root, f)}` });
      }
    }
  }
  return { notes, external };
}

// Database connection strings in env files (values are never printed).
function dbFacts(root, dirs) {
  const out = [];
  for (const dir of [...new Set(dirs)]) {
    for (const f of ENV_FILES.map((x) => path.join(dir, x)).filter((x) => fs.existsSync(x))) {
      for (const [k, v] of Object.entries(parseEnvFile(f))) {
        if (!/(DATABASE_URL|DB_URL|POSTGRES_URL|MYSQL_URL)$/i.test(k) || !/^(postgres(ql)?|mysql|mariadb|sqlite|file):/i.test(v)) continue;
        if (out.some((d) => d.url === `\${${k}}`)) continue;
        out.push({ name: out.length ? `db${out.length + 1}` : 'db', url: `\${${k}}`, envFile: path.relative(root, f) });
      }
    }
  }
  return out;
}

export function detect(root) {
  let found = [];
  const dirs = [root];
  for (const d of SUBDIRS) if (fs.existsSync(path.join(root, d))) dirs.push(path.join(root, d));
  for (const group of ['apps', 'packages', 'services', 'clients']) {
    const g = path.join(root, group);
    if (fs.existsSync(g)) for (const e of fs.readdirSync(g, { withFileTypes: true })) if (e.isDirectory()) dirs.push(path.join(g, e.name));
  }
  for (const w of workspaceDirs(root)) if (!dirs.includes(w)) dirs.push(w);
  for (const d of dirs) found = found.concat(nodeProject(d, root), pythonProject(d, root), otherStacks(d, root));
  // One root package.json running a monorepo: keep the sub-apps, drop a duplicate root "app" guess.
  if (found.length > 1) found = found.filter((s) => !(s.cwd === '.' && s.stack === 'Node'));
  const notes = [];
  // Main app first: "web"/"app"/"frontend" before admin panels, docs, storybooks and mobile apps.
  const rank = (s) => (/^(web|app|frontend|client|site|www|ui)$/i.test(s.name) ? 0 : /admin|dashboard|backoffice|docs|storybook|playground|example|demo/i.test(s.name) ? 2 : /mobile|native|expo/i.test(s.name + s.stack) ? 3 : 1);
  found.sort((a, b) => rank(a) - rank(b));
  for (const s of found) if (/Expo/.test(s.stack)) s.role = 'mobile';
  // Start only the main app and the backends by default; other frontends stay off until you switch them on.
  let mainSet = false;
  for (const s of found) {
    if (s.role === 'backend') s.start = 'auto';
    else if (!mainSet && s.role !== 'mobile') {
      s.start = 'auto';
      mainSet = true;
    } else s.start = 'never';
  }
  const off = found.filter((s) => s.start === 'never').map((s) => s.name);
  if (off.length) notes.push(`not started by default: ${off.join(', ')} (set "start": "auto" in the config to test them too)`);
  // Two apps on the same port (e.g. two Next.js apps on 3000): move the later ones to the next free port.
  const used = new Set();
  for (const s of found) {
    if (used.has(s.port)) {
      const was = s.port;
      while (used.has(s.port)) s.port++;
      s.cmd = withPort(s.cmd, s.stack, s.port);
      notes.push(`${s.name} also wanted port ${was}; shipcheck runs it on ${s.port} instead`);
    }
    used.add(s.port);
  }
  const dc = compose(root);
  const logs = [];
  if (dc) {
    const dbs = dc.services.filter((s) => s.db);
    const byPort = {};
    for (const s of dc.services) for (const p of s.ports) (byPort[p] ||= []).push(s.name);
    for (const [p, names] of Object.entries(byPort)) if (names.length > 1) notes.push(`${dc.file}: ${names.join(' and ')} both publish port ${p}; they cannot run at the same time`);
    if (!found.length) {
      const web = dc.services.find((s) => !s.db && s.ports.length);
      found.push({ name: 'stack', role: 'fullstack', stack: `Docker Compose (${dc.file})`, cmd: 'docker compose up', cwd: '.', port: web?.ports[0] || 3000 });
    } else if (dbs.length) {
      for (const db of dbs) logs.push({ name: db.name, cmd: `docker compose logs -f --no-color --since 1s ${db.name}` });
      notes.push(`database/services in ${dc.file}: ${dbs.map((d) => d.name).join(', ')} (shipcheck will read their logs; start them yourself with docker compose up -d)`);
    }
  }
  const appDirs = [root, ...found.map((s) => path.join(root, s.cwd))];
  const env = envFacts(root, appDirs, new Set(found.map((s) => s.port)));
  notes.push(...env.notes);
  const services = found.map((s) => ({ name: s.name, role: s.role, stack: s.stack, cmd: s.cmd, cwd: s.cwd, url: `http://localhost:${s.port}`, start: s.start || 'auto' }));
  for (const x of env.external) {
    services.push({ name: x.name, role: 'backend', stack: `outside this repo (${x.from})`, cmd: null, cwd: '.', url: `http://localhost:${x.port}`, start: 'never', external: true });
    notes.push(`${x.name}: the app talks to a local service on port ${x.port} (${x.from}) that is not in this repo. shipcheck checks it is up; to see its logs add a "logs" entry, or give it a "cmd" and "cwd" so shipcheck starts it`);
  }
  const db = dbFacts(root, appDirs);
  const front = services.find((s) => /front|full/.test(s.role) && s.start !== 'never') || services.find((s) => /front|full/.test(s.role)) || services[0];
  return { services, logs, notes, db, appUrl: front?.url || 'http://localhost:3000' };
}

export function formatDetect(d) {
  const L = [];
  if (!d.services.length) L.push('could not tell how this app starts. Fill "services" in shipcheck.config.json by hand.');
  for (const s of d.services) L.push(`  ${s.role.padEnd(9)} ${s.name.padEnd(9)} ${s.external ? 'outside this repo' : s.stack}: ${s.cmd || (s.external ? 'attach only' : '(no start command found)')} → ${s.url}${s.cwd !== '.' ? ` (in ${s.cwd})` : ''}${s.start === 'never' && !s.external ? '  [off]' : ''}`);
  for (const l of d.logs) L.push(`  logs      ${l.name.padEnd(8)} ${l.cmd}`);
  for (const x of d.db || []) L.push(`  database  ${x.name.padEnd(8)} from ${x.url} in ${x.envFile} (read-only checks with: shipcheck db "select …")`);
  for (const n of d.notes) L.push(`  note: ${n}`);
  L.push(`  app url: ${d.appUrl}`);
  return L.join('\n');
}
