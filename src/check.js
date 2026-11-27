import { clock, oneLine, short } from './util.js';

// Turn a list of events into problems, warnings and a short story of what happened.
function matcher(pattern) {
  const m = /^\/(.+)\/([a-z]*)$/.exec(pattern);
  if (m) return new RegExp(m[1], m[2].includes('i') ? m[2] : m[2] + 'i');
  return { test: (s) => s.toLowerCase().includes(pattern.toLowerCase()) };
}

// allowed: [{ pattern, reason }] — problems the tester said are expected (a 400 tested on purpose, a blocked request).
export function analyze(events, runIdShort, allowed = []) {
  const rules = allowed.map((a) => ({ ...a, re: matcher(a.pattern) }));
  const expected = [];
  const problems = [];
  const warnings = [];
  const api = [];
  let wsSent = 0;
  let wsRecv = 0;
  const paths = new Set();

  for (const e of events) {
    if (e.kind === 'net') {
      if (e.type !== 'document' || e.status >= 400 || e.fail) api.push(e);
      try {
        paths.add(new URL(e.url).pathname);
      } catch {
        /* ignore */
      }
    }
    if (e.kind === 'ws' && e.dir === 'sent') wsSent++;
    if (e.kind === 'ws' && e.dir === 'recv') wsRecv++;
  }

  for (let i = 0; i < events.length; i++) {
    const e = events[i];
    if (e.level !== 'error' && e.level !== 'warn') continue;
    const item = describe(e);
    if (e.kind === 'log' && e.level === 'error') {
      // pull the stack lines that follow
      const more = [];
      for (let j = i + 1; j < events.length && more.length < 8; j++) {
        const n = events[j];
        if (n.kind === 'log' && n.source === e.source && n.level === 'error-cont') more.push(n.text);
        else if (n.kind === 'log' && n.source === e.source) break;
      }
      if (more.length) item.more = more;
      const links = [];
      if (runIdShort && e.text.includes(runIdShort)) links.push('carries this run’s shipcheck id');
      for (const p of paths) if (p.length > 1 && e.text.includes(p)) links.push(`mentions ${p}`);
      if (links.length) item.link = links.slice(0, 2).join(', ');
    }
    const rule = rules.find((r) => r.re.test(`${item.where} ${item.text}`));
    if (rule) {
      item.reason = rule.reason;
      expected.push(item);
      continue;
    }
    (e.level === 'error' ? problems : warnings).push(item);
  }
  return { problems: dedupe(problems), warnings: dedupe(warnings), expected: dedupe(expected), api, wsSent, wsRecv };
}

function describe(e) {
  const at = clock(e.t);
  switch (e.kind) {
    case 'console':
      return { where: 'browser', at, text: `console.${e.type === 'warning' ? 'warn' : e.type}: ${oneLine(e.text, 400)}${e.where ? `  (${e.where})` : ''}` };
    case 'pageerror':
      return { where: 'browser', at, text: `uncaught error: ${oneLine(e.text, 400)}`, more: e.stack ? e.stack.split('\n').slice(1, 4).map((s) => s.trim()) : undefined };
    case 'net': {
      const what = e.fail ? `failed (${e.fail})` : e.slow && e.status < 400 ? `${e.status} but slow` : `→ ${e.status}`;
      const extra = [e.body ? `reply: ${e.body}` : '', e.sent ? `sent: ${e.sent}` : ''].filter(Boolean).join('  ');
      return { where: 'network', at, text: `${e.method} ${e.path} ${what} in ${e.ms} ms${extra ? `   ${short(extra, 400)}` : ''}` };
    }
    case 'ws':
      return { where: 'socket', at, text: e.text };
    case 'log':
      return { where: `backend:${e.source}`, at, text: oneLine(e.text, 500) };
    case 'proc-exit':
      return { where: `backend:${e.source}`, at, text: e.text };
    case 'dialog':
    case 'page':
      return { where: 'browser', at, text: e.text };
    case 'expect':
      return { where: 'expect', at, text: e.text };
    case 'action':
      return { where: 'action', at, text: e.text };
    default:
      return { where: e.kind, at, text: oneLine(e.text, 300) };
  }
}

function dedupe(items) {
  const out = [];
  const seen = new Map();
  for (const it of items) {
    const key = it.where + '|' + it.text.replace(/\d+ ms/, '');
    if (seen.has(key)) {
      seen.get(key).times = (seen.get(key).times || 1) + 1;
      continue;
    }
    seen.set(key, it);
    out.push(it);
  }
  return out;
}

export function formatCheck(run, stepNumbers, { pageUrl } = {}) {
  const events = run.eventsFor(stepNumbers);
  const a = analyze(events, run.id.slice(-4), run.allowed);
  const lines = [];
  const steps = run.steps.filter((s) => stepNumbers.includes(s.n));
  const head = steps.length === 1 ? `step ${steps[0].n} "${steps[0].name}"` : `steps ${stepNumbers[0]}–${stepNumbers[stepNumbers.length - 1]}`;
  lines.push(`${head}${pageUrl ? ` · now at ${pageUrl}` : ''}`);
  if (!a.problems.length) lines.push('✓ no problems found');
  else lines.push(`✗ ${a.problems.length} problem${a.problems.length > 1 ? 's' : ''}`);
  for (const p of a.problems) pushItem(lines, p);
  if (a.expected.length) lines.push(`expected (allowed, not counted): ${a.expected.length} — ${[...new Set(a.expected.map((x) => x.reason || 'allowed'))].join('; ')}`);
  if (a.warnings.length) {
    lines.push(`warnings (${a.warnings.length}):`);
    for (const w of a.warnings.slice(0, 6)) pushItem(lines, w);
    if (a.warnings.length > 6) lines.push(`  … ${a.warnings.length - 6} more (shipcheck report has all)`);
  }
  const apiLine = a.api
    .slice(-10)
    .map((e) => `${e.method} ${e.path} ${e.fail ? 'failed' : e.status} ${e.ms}ms`)
    .join(' · ');
  lines.push(`traffic: ${a.api.length} request${a.api.length === 1 ? '' : 's'}${apiLine ? ` (${apiLine})` : ''}${a.wsSent + a.wsRecv ? ` · socket ${a.wsSent} sent / ${a.wsRecv} received` : ''}`);
  const fails = run.expects.filter((x) => stepNumbers.includes(x.step) && !x.ok);
  if (fails.length) lines.push(`expectations failed: ${fails.map((f) => f.text).join('; ')}`);
  return { text: lines.join('\n'), analysis: a, failedExpects: fails.length };
}

function pushItem(lines, it) {
  lines.push(`  ${it.where.padEnd(14)} ${it.text}${it.times ? `  (×${it.times})` : ''}${it.link ? `   ← ${it.link}` : ''}`);
  for (const m of it.more || []) lines.push(`  ${''.padEnd(14)}   ${short(m.trim(), 200)}`);
}
