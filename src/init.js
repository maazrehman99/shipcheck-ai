import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { detect, formatDetect } from './detect.js';
import { CONFIG_NAME, readJSON, writeJSON, readText, ensureDir } from './util.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const TEMPLATES = path.join(HERE, '..', 'templates');
const SELF = path.join(HERE, '..', 'bin', 'shipcheck.js');

// How an agent should call shipcheck from this project.
export function binCommand(root) {
  const rel = path.relative(path.join(root, 'node_modules'), SELF);
  if (!rel.startsWith('..') && !path.isAbsolute(rel)) return 'npx shipcheck-ai'; // never bare `npx shipcheck`: that npm name belongs to another project
  const self = SELF.replace(/\\/g, '/');
  return `node ${/\s/.test(self) ? `"${self}"` : self}`;
}

function onPath(cmd) {
  try {
    execFileSync(process.platform === 'win32' ? 'where' : 'which', [cmd], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

function fill(name, bin) {
  const loop = readText(path.join(TEMPLATES, 'loop.md')).replaceAll('{{BIN}}', bin);
  return readText(path.join(TEMPLATES, name)).replace('{{LOOP}}', loop.trim()).replaceAll('{{BIN}}', bin);
}

export function init(root, flags = {}) {
  const out = [];
  const cfgPath = path.join(root, CONFIG_NAME);
  const d = detect(root);
  out.push('found:', formatDetect(d));
  if (fs.existsSync(cfgPath) && !flags.force) out.push(`kept your ${CONFIG_NAME} (use --force to write a new one)`);
  else {
    writeJSON(cfgPath, {
      $comment: 'shipcheck settings. services: how your app starts (start: auto = use it if already running, else start it). logs: extra log files or commands (docker compose logs -f, kubectl logs -f, ssh host tail -f ...).',
      app: { url: d.appUrl },
      services: d.services.map(({ name, role, cmd, cwd, url, start, external }) => ({ name, role, cmd, cwd, url, start: start || 'auto', ...(external ? { external: true } : {}) })),
      db: d.db || [],
      logs: d.logs,
      browser: { headless: true, viewport: 'desktop' },
      safety: { allowHosts: [] },
      hook: 'remind',
    });
    out.push(`wrote ${CONFIG_NAME}: check it once, especially the start commands`);
  }

  const bin = binCommand(root);
  const wantClaude = flags.claude || (!flags.codex && (fs.existsSync(path.join(root, '.claude')) || fs.existsSync(path.join(root, 'CLAUDE.md')) || onPath('claude')));
  const wantCodex = flags.codex || (!flags.claude && (fs.existsSync(path.join(root, 'AGENTS.md')) || onPath('codex')));

  if (wantClaude) {
    const skillDir = ensureDir(path.join(root, '.claude', 'skills', 'shipcheck'));
    fs.writeFileSync(path.join(skillDir, 'SKILL.md'), fill('skill.md', bin));
    const agentDir = ensureDir(path.join(root, '.claude', 'agents'));
    fs.writeFileSync(path.join(agentDir, 'shipcheck.md'), fill('agent.md', bin));
    out.push('Claude Code: added the shipcheck skill (.claude/skills/shipcheck) and QA subagent (.claude/agents/shipcheck.md)');
    if (!flags['no-hook']) {
      const sp = path.join(root, '.claude', 'settings.json');
      const settings = readJSON(sp, {}) || {};
      settings.hooks ||= {};
      const stop = (settings.hooks.Stop ||= []);
      const cmd = `${bin} hook`;
      const has = stop.some((g) => (g.hooks || []).some((h) => /shipcheck/.test(h.command || '')));
      if (has) for (const g of stop) for (const h of g.hooks || []) if (/shipcheck/.test(h.command || '')) h.command = cmd;
      if (!has) stop.push({ hooks: [{ type: 'command', command: cmd, timeout: 30 }] });
      writeJSON(sp, settings);
      out.push('Claude Code: added a Stop hook — when Claude finishes and app files changed since the last check, it is reminded to test them (turn off: "hook": "off" in the config)');
    }
  }
  if (wantCodex) {
    const ap = path.join(root, 'AGENTS.md');
    let text = readText(ap);
    const section = fill('agents-section.md', bin).trim();
    if (/<!-- shipcheck:start -->[\s\S]*<!-- shipcheck:end -->/.test(text)) text = text.replace(/<!-- shipcheck:start -->[\s\S]*<!-- shipcheck:end -->/, section);
    else text = (text ? text.replace(/\s*$/, '\n\n') : '# Agent notes\n\n') + section + '\n';
    fs.writeFileSync(ap, text);
    out.push('Codex (and other agents that read AGENTS.md): added the shipcheck section to AGENTS.md');
  }
  if (!wantClaude && !wantCodex) out.push('no Claude Code or Codex found: run again with --claude or --codex');

  const gi = path.join(root, '.gitignore');
  const g = readText(gi);
  if (!/^\.shipcheck\/?$/m.test(g)) {
    fs.writeFileSync(gi, (g && !g.endsWith('\n') ? g + '\n' : g) + '.shipcheck/\n');
    out.push('added .shipcheck/ to .gitignore (runs, screenshots and the browser sign-in stay local)');
  }
  out.push('', 'next: ask your agent "test my change with shipcheck", or try it yourself:', `  ${bin} up`, `  ${bin} look`);
  return out.join('\n');
}
