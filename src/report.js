import fs from 'node:fs';
import path from 'node:path';
import { analyze } from './check.js';
import { clock, short } from './util.js';

export function buildModel(run, extra = {}) {
  const steps = run.steps
    .map((s) => {
      const events = run.eventsFor([s.n]);
      const a = analyze(events, run.id.slice(-4), run.allowed);
      const expects = run.expects.filter((x) => x.step === s.n);
      const failed = expects.filter((x) => !x.ok);
      return {
        n: s.n,
        name: s.name,
        ms: (s.t1 || Date.now()) - s.t0,
        actions: run.actions.filter((x) => x.step === s.n && !x.expect).map((x) => x.text),
        expects,
        shots: run.shots.filter((x) => x.step === s.n),
        problems: a.problems,
        warnings: a.warnings,
        expected: a.expected,
        api: a.api.map((e) => `${e.method} ${e.path} ${e.fail ? 'failed' : e.status} ${e.ms}ms`),
        ok: !a.problems.length && !failed.length,
        empty: !events.length && !expects.length,
      };
    })
    .filter((s) => !(s.n === 0 && s.empty));
  const bad = steps.filter((s) => !s.ok);
  return {
    id: run.id,
    name: run.name,
    started: new Date(run.startedAt).toISOString(),
    appUrl: extra.appUrl,
    services: extra.services || [],
    verdict: bad.length ? 'problems' : 'pass',
    steps,
    bad: bad.length,
    notes: extra.notes || '',
  };
}

export function writeReport(run, extra) {
  const m = buildModel(run, extra);
  fs.writeFileSync(path.join(run.dir, 'report.md'), toMarkdown(m));
  fs.writeFileSync(path.join(run.dir, 'report.html'), toHtml(m));
  fs.writeFileSync(path.join(run.dir, 'summary.json'), JSON.stringify(m, null, 2));
  return m;
}

function toMarkdown(m) {
  const L = [];
  L.push(`# shipcheck: ${m.name}`, '');
  L.push(`- Run: \`${m.id}\` · ${m.started}`);
  if (m.appUrl) L.push(`- App: ${m.appUrl}`);
  for (const s of m.services) L.push(`- ${s}`);
  L.push(`- **Verdict: ${m.verdict === 'pass' ? 'PASS ✓' : `PROBLEMS ✗ (${m.bad} of ${m.steps.length} steps)`}**`, '');
  if (m.notes) L.push(m.notes, '');
  L.push('| # | Step | Result | Problems | Warnings |', '|---|---|---|---|---|');
  for (const s of m.steps) L.push(`| ${s.n} | ${esc(s.name)} | ${s.ok ? '✓' : '✗'} | ${s.problems.length + s.expects.filter((x) => !x.ok).length} | ${s.warnings.length} |`);
  L.push('');
  for (const s of m.steps) {
    L.push(`## ${s.ok ? '✓' : '✗'} Step ${s.n}: ${s.name}`, '');
    if (s.actions.length) L.push('**Did:**', ...s.actions.map((a) => `- ${a}`), '');
    if (s.expects.length) L.push('**Expected:**', ...s.expects.map((x) => `- ${x.ok ? '✓' : '✗'} ${x.text}`), '');
    if (s.problems.length) {
      L.push('**Problems:**');
      for (const p of s.problems) {
        L.push(`- \`${p.where}\` ${p.at} ${p.text}${p.times ? ` (×${p.times})` : ''}${p.link ? ` ← ${p.link}` : ''}`);
        if (p.more?.length) L.push('  ```', ...p.more.map((x) => '  ' + short(x, 300)), '  ```');
      }
      L.push('');
    }
    if (s.expected.length) L.push('**Expected (allowed by the tester):**', ...s.expected.slice(0, 20).map((w) => `- \`${w.where}\` ${w.text}${w.reason ? ` — ${w.reason}` : ''}`), '');
    if (s.warnings.length) L.push('**Warnings:**', ...s.warnings.slice(0, 20).map((w) => `- \`${w.where}\` ${w.text}`), '');
    if (s.api.length) L.push(`**Requests:** ${s.api.slice(0, 30).join(' · ')}`, '');
    for (const sh of s.shots) L.push(`![${esc(sh.name)}](${sh.file})`, '');
  }
  return L.join('\n');
}

const h = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const esc = (s) => String(s).replace(/\|/g, '\\|');

function toHtml(m) {
  const step = (s) => `
<section class="step ${s.ok ? 'ok' : 'bad'}">
  <h2><span class="mark">${s.ok ? '✓' : '✗'}</span> Step ${s.n}: ${h(s.name)} <small>${(s.ms / 1000).toFixed(1)} s</small></h2>
  ${s.actions.length ? `<h3>Did</h3><ol>${s.actions.map((a) => `<li>${h(a)}</li>`).join('')}</ol>` : ''}
  ${s.expects.length ? `<h3>Expected</h3><ul class="exp">${s.expects.map((x) => `<li class="${x.ok ? 'ok' : 'bad'}">${x.ok ? '✓' : '✗'} ${h(x.text)}</li>`).join('')}</ul>` : ''}
  ${s.problems.length ? `<h3>Problems</h3><ul class="items">${s.problems.map((p) => `<li><b>${h(p.where)}</b> <time>${h(p.at)}</time> ${h(p.text)}${p.times ? ` <i>×${p.times}</i>` : ''}${p.link ? ` <em>← ${h(p.link)}</em>` : ''}${p.more?.length ? `<pre>${h(p.more.join('\n'))}</pre>` : ''}</li>`).join('')}</ul>` : ''}
  ${s.expected.length ? `<details><summary>Expected, allowed by the tester (${s.expected.length})</summary><ul class="items">${s.expected.map((w) => `<li><b>${h(w.where)}</b> ${h(w.text)}${w.reason ? ` <em>— ${h(w.reason)}</em>` : ''}</li>`).join('')}</ul></details>` : ''}
  ${s.warnings.length ? `<details><summary>Warnings (${s.warnings.length})</summary><ul class="items">${s.warnings.map((w) => `<li><b>${h(w.where)}</b> ${h(w.text)}</li>`).join('')}</ul></details>` : ''}
  ${s.api.length ? `<details><summary>Requests (${s.api.length})</summary><p class="mono">${s.api.map(h).join('<br>')}</p></details>` : ''}
  ${s.shots.map((sh) => `<figure><img src="${h(sh.file)}" alt="${h(sh.name)}" loading="lazy"><figcaption>${h(sh.name)}</figcaption></figure>`).join('')}
</section>`;
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>shipcheck · ${h(m.name)}</title>
<style>
:root{--bg:#fff;--fg:#1d2433;--mute:#5b6476;--line:#e3e6ec;--ok:#1a7f37;--bad:#c62828;--card:#f7f8fa}
@media (prefers-color-scheme:dark){:root{--bg:#14171c;--fg:#e6e9ef;--mute:#9aa3b2;--line:#2a2f38;--ok:#4cc56b;--bad:#ff6b6b;--card:#1b1f26}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--fg);font:15px/1.5 system-ui,-apple-system,Segoe UI,Roboto,sans-serif}
main{max-width:980px;margin:0 auto;padding:24px 16px 64px}h1{font-size:22px;margin:0 0 4px}.meta{color:var(--mute);font-size:13px}
.verdict{display:inline-block;margin:14px 0;padding:6px 12px;border-radius:8px;font-weight:600}.verdict.pass{background:color-mix(in srgb,var(--ok) 15%,transparent);color:var(--ok)}.verdict.problems{background:color-mix(in srgb,var(--bad) 15%,transparent);color:var(--bad)}
.tbl{overflow-x:auto;margin:8px 0 20px}table{border-collapse:collapse;width:100%;font-size:14px}td,th{border-bottom:1px solid var(--line);padding:6px 8px;text-align:left}
.step{border:1px solid var(--line);border-left:4px solid var(--ok);border-radius:10px;padding:12px 16px;margin:14px 0;background:var(--card)}.step.bad{border-left-color:var(--bad)}
.step h2{font-size:17px;margin:2px 0 8px}.step h2 small{color:var(--mute);font-weight:400;font-size:12px}.mark{color:var(--ok)}.bad .mark{color:var(--bad)}
h3{font-size:13px;text-transform:uppercase;letter-spacing:.04em;color:var(--mute);margin:12px 0 4px}ul,ol{margin:4px 0;padding-left:22px}
.items li{margin:4px 0}.items b{font-family:ui-monospace,monospace;font-size:12px;padding:1px 6px;border-radius:4px;background:var(--line)}time{color:var(--mute);font-size:12px}em{color:var(--mute)}
.exp .bad{color:var(--bad)}pre,.mono{font:12px/1.45 ui-monospace,SFMono-Regular,Menlo,monospace;white-space:pre-wrap;overflow-wrap:anywhere}pre{background:var(--bg);border:1px solid var(--line);border-radius:6px;padding:8px;margin:4px 0}
figure{margin:10px 0}img{max-width:100%;border:1px solid var(--line);border-radius:6px}figcaption{color:var(--mute);font-size:12px}summary{cursor:pointer;color:var(--mute);margin-top:8px}
</style></head><body><main>
<h1>shipcheck: ${h(m.name)}</h1>
<div class="meta">Run ${h(m.id)} · ${h(m.started)}${m.appUrl ? ` · ${h(m.appUrl)}` : ''}${m.services.length ? '<br>' + m.services.map(h).join('<br>') : ''}</div>
<div class="verdict ${m.verdict}">${m.verdict === 'pass' ? 'PASS ✓' : `PROBLEMS ✗ · ${m.bad} of ${m.steps.length} steps`}</div>
${m.notes ? `<p>${h(m.notes)}</p>` : ''}
<div class="tbl"><table><thead><tr><th>#</th><th>Step</th><th>Result</th><th>Problems</th><th>Warnings</th></tr></thead><tbody>
${m.steps.map((s) => `<tr><td>${s.n}</td><td>${h(s.name)}</td><td>${s.ok ? '✓' : '✗'}</td><td>${s.problems.length + s.expects.filter((x) => !x.ok).length}</td><td>${s.warnings.length}</td></tr>`).join('')}
</tbody></table></div>
${m.steps.map(step).join('')}
<p class="meta">Made by shipcheck at ${h(clock(Date.now()))}. Raw timeline: events.jsonl</p>
</main></body></html>`;
}
