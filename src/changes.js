import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { sha1 } from './util.js';

const DOCS = /(^|\/)(docs?|documentation)\/|\.(md|mdx|txt|rst|adoc)$|(^|\/)(LICENSE|CHANGELOG|AUTHORS|CODEOWNERS)(\.\w+)?$/i;
const TESTS = /(^|\/)(tests?|__tests__|spec|e2e|cypress|playwright)\/|\.(test|spec)\.[a-z]+$|_test\.(go|py)$|(^|\/)test_[^/]+\.py$/i;
const SHIPCHECK = /(^|\/)(\.shipcheck\/|shipcheck\.config\.json$|\.claude\/|AGENTS\.md$|CLAUDE\.md$)/;
const CONFIG = /(^|\/)(package\.json|package-lock\.json|pnpm-lock\.yaml|yarn\.lock|bun\.lockb?|requirements[^/]*\.txt|pyproject\.toml|poetry\.lock|Pipfile(\.lock)?|go\.(mod|sum)|Cargo\.(toml|lock)|Gemfile(\.lock)?|composer\.(json|lock)|pom\.xml|build\.gradle(\.kts)?|docker-compose[^/]*\.ya?ml|compose\.ya?ml|Dockerfile[^/]*|\.env[^/]*|[^/]*\.config\.(js|cjs|mjs|ts)|tsconfig[^/]*\.json|vite\.config\.[a-z]+|next\.config\.[a-z]+|nuxt\.config\.[a-z]+)$/i;
const FRONT_DIR = /(^|\/)(public|static|assets|client|frontend|web|ui|www|src\/(components|pages|views|app|routes|layouts|styles|hooks|stores?)|app\/(components|routes)|components|pages|views|layouts|styles|templates)\//i;
const FRONT_EXT = /\.(html?|css|scss|sass|less|styl|vue|svelte|astro|jsx|tsx|erb|blade\.php|hbs|ejs|pug|twig|jinja2?|j2)$/i;
const BACK_DIR = /(^|\/)(server|backend|api|routes|routers|controllers|handlers|services|models|migrations|db|database|prisma|schema|jobs|workers|queues|lib\/server|src\/server|app\/(api|models|controllers|services|jobs))\//i;
const BACK_EXT = /\.(py|go|rb|php|java|kt|cs|rs|ex|exs|sql|prisma|graphql|gql)$/i;
const BACK_FILE = /(^|\/)(server|app|main|index|api|wsgi|asgi|manage|urls|views|routes)\.(m?js|cjs|ts|py)$/i;

export function classify(file) {
  const f = file.replace(/\\/g, '/');
  if (SHIPCHECK.test(f)) return 'tooling';
  if (DOCS.test(f)) return 'docs';
  if (TESTS.test(f)) return 'test';
  if (CONFIG.test(f)) return 'config';
  if (BACK_DIR.test(f) || BACK_EXT.test(f)) return 'backend';
  if (FRONT_EXT.test(f) || FRONT_DIR.test(f)) return 'frontend';
  if (BACK_FILE.test(f)) return 'backend';
  if (/\.(m?js|cjs|ts|mts)$/i.test(f)) return 'app';
  if (/\.(png|jpe?g|gif|svg|webp|ico|woff2?|ttf|otf)$/i.test(f)) return 'frontend';
  return 'other';
}

export const RELEVANT = new Set(['frontend', 'backend', 'app', 'config']);

function git(root, args) {
  return execFileSync('git', args, { cwd: root, encoding: 'utf8', maxBuffer: 64 << 20, stdio: ['ignore', 'pipe', 'ignore'] });
}

// What changed in the working tree compared with the last commit (staged, unstaged and new files).
export function changedFiles(root, { base = 'HEAD' } = {}) {
  let out;
  try {
    out = git(root, ['status', '--porcelain', '-uall', '--no-renames']);
  } catch {
    return { git: false, files: [] };
  }
  const files = [];
  for (const line of out.split('\n')) {
    if (!line.trim()) continue;
    const code = line.slice(0, 2);
    const file = line.slice(3).replace(/^"|"$/g, '');
    files.push({ file, status: code.includes('?') ? 'new' : code.includes('D') ? 'deleted' : 'changed', kind: classify(file) });
  }
  if (base !== 'HEAD') {
    try {
      for (const f of git(root, ['diff', '--name-only', `${base}...HEAD`]).split('\n').filter(Boolean)) {
        if (!files.some((x) => x.file === f)) files.push({ file: f, status: 'committed', kind: classify(f) });
      }
    } catch {
      /* unknown base */
    }
  }
  return { git: true, files };
}

// A fingerprint of the app-relevant changes, so the hook knows if they were already checked.
export function fingerprint(root, files) {
  const rel = files.filter((f) => RELEVANT.has(f.kind)).map((f) => f.file).sort();
  if (!rel.length) return null;
  let diff = '';
  try {
    diff = git(root, ['diff', 'HEAD', '--', ...rel]);
  } catch {
    /* no HEAD yet */
  }
  for (const f of files.filter((x) => x.status === 'new' && RELEVANT.has(x.kind))) {
    try {
      diff += '\n' + f.file + '\n' + sha1(fs.readFileSync(path.join(root, f.file)));
    } catch {
      /* gone */
    }
  }
  return sha1(rel.join('\n') + '\n' + diff);
}

export function formatChanges(res) {
  if (!res.git) return 'not a git repository: shipcheck cannot see what changed. Test what the user asked for.';
  if (!res.files.length) return 'no changes since the last commit.';
  const groups = {};
  for (const f of res.files) (groups[f.kind] ||= []).push(f);
  const order = ['frontend', 'backend', 'app', 'config', 'test', 'docs', 'other', 'tooling'];
  const lines = [];
  for (const k of order) {
    if (!groups[k]) continue;
    lines.push(`${k} (${groups[k].length}):`);
    for (const f of groups[k].slice(0, 25)) lines.push(`  ${f.status.padEnd(8)} ${f.file}`);
    if (groups[k].length > 25) lines.push(`  … ${groups[k].length - 25} more`);
  }
  const rel = res.files.filter((f) => RELEVANT.has(f.kind));
  lines.push(rel.length ? `→ ${rel.length} app file(s) changed: test them like a user. Read the diff (git diff) to see what the feature does.` : '→ no app files changed: a user test is probably not needed.');
  return lines.join('\n');
}
