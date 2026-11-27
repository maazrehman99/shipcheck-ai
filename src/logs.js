import { spawn } from 'node:child_process';
import fs from 'node:fs';
import { stripAnsi, short, sleep, isWindows } from './util.js';

const HTTP_5XX = /\b(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\b.*?(?:\s|"|=)5\d\d\b/;
const HTTP_4XX = /\b(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\b.*?(?:\s|"|=)4\d\d\b/;
const ERROR_WORDS = /\b(error|errors|exception|traceback|fatal|panic|panicked|unhandled|uncaught|critical|segfault|ECONNREFUSED|EADDRINUSE|ENOENT|EACCES|failed|failure)\b|\b\w+(Error|Exception):/i;
const NOT_ERROR = /\b(0|no|zero|without) (errors?|failures?)\b|\berror(s)?: 0\b|\bfailed: 0\b/i;
const WARN_WORDS = /\b(warn|warning|deprecated|deprecation)\b|\w+Warning\b/i;
// Lines that continue a stack trace (Node, Python, Java, Go, Ruby).
const CONTINUATION = /^\s+(at\s|File\s"|\.\.\.|\^|~)|^\s{2,}\S|^(Caused by|During handling|The above exception|goroutine \d|Traceback)|^\s*\|/;

export function levelOf(text, stream = 'stdout') {
  if (HTTP_5XX.test(text)) return 'error';
  if (!NOT_ERROR.test(text) && ERROR_WORDS.test(text)) return 'error';
  if (HTTP_4XX.test(text)) return 'warn';
  if (WARN_WORDS.test(text)) return 'warn';
  return stream === 'stderr' ? 'stderr' : 'info';
}

// Collects lines from the processes shipcheck starts and from log files / log commands.
export class LogHub {
  constructor(onEvent, ignore = []) {
    this.onEvent = onEvent;
    this.ignore = ignore;
    this.procs = [];
    this.tails = [];
    this.last = new Map();
  }

  line(source, stream, raw) {
    const text = stripAnsi(raw).replace(/\r$/, '');
    if (!text.trim()) return;
    if (this.ignore.some((r) => r.test(text))) return;
    let level = levelOf(text, stream);
    const prev = this.last.get(source);
    if (level !== 'error' && prev && prev.level === 'error' && Date.now() - prev.t < 1500 && CONTINUATION.test(text)) level = 'error-cont';
    const ev = { kind: 'log', source, stream, level, text: short(text, 2000), t: Date.now() };
    if (level !== 'error-cont') this.last.set(source, ev);
    else prev.t = ev.t; // keep the stack together
    this.onEvent(ev);
  }

  attach(source, stream, name) {
    let buf = '';
    stream.setEncoding('utf8');
    stream.on('data', (d) => {
      buf += d;
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        this.line(source, name, buf.slice(0, i));
        buf = buf.slice(i + 1);
      }
      if (buf.length > 16384) {
        this.line(source, name, buf);
        buf = '';
      }
    });
    stream.on('end', () => buf && this.line(source, name, buf));
  }

  // Start a command (dev server, `docker compose logs -f`, `kubectl logs -f`, `ssh host tail -f`...).
  run(source, cmd, { cwd, env = {} } = {}) {
    const child = spawn(cmd, {
      shell: true,
      cwd,
      env: { ...process.env, FORCE_COLOR: '0', NO_COLOR: '1', PYTHONUNBUFFERED: '1', ...env },
      detached: !isWindows(),
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    this.attach(source, child.stdout, 'stdout');
    this.attach(source, child.stderr, 'stderr');
    child.on('exit', (code, signal) => this.onEvent({ kind: 'proc-exit', source, level: code ? 'error' : 'info', code, signal, text: `${source} exited (${signal || 'code ' + code})`, t: Date.now() }));
    child.on('error', (e) => this.onEvent({ kind: 'log', source, stream: 'stderr', level: 'error', text: `shipcheck could not start "${cmd}": ${e.message}`, t: Date.now() }));
    this.procs.push({ source, child });
    return child;
  }

  // Follow a log file. Polling works the same on Windows, macOS and Linux.
  tail(source, file) {
    let pos = fs.existsSync(file) ? fs.statSync(file).size : 0;
    let buf = '';
    const tick = () => {
      try {
        const st = fs.statSync(file);
        if (st.size < pos) pos = 0; // rotated or truncated
        if (st.size > pos) {
          const len = Math.min(st.size - pos, 1 << 20);
          const b = Buffer.alloc(len);
          const fd = fs.openSync(file, 'r');
          fs.readSync(fd, b, 0, len, pos);
          fs.closeSync(fd);
          pos += len;
          buf += b.toString('utf8');
          let i;
          while ((i = buf.indexOf('\n')) >= 0) {
            this.line(source, 'file', buf.slice(0, i));
            buf = buf.slice(i + 1);
          }
        }
      } catch {
        /* file not there yet */
      }
    };
    this.tails.push(setInterval(tick, 250));
  }

  async stopAll() {
    for (const t of this.tails) clearInterval(t);
    for (const { child } of this.procs) killTree(child, 'SIGTERM');
    const until = Date.now() + 4000;
    while (Date.now() < until && this.procs.some(({ child }) => child.exitCode === null && child.signalCode === null)) await sleep(100);
    for (const { child } of this.procs) if (child.exitCode === null && child.signalCode === null) killTree(child, 'SIGKILL');
  }
}

export function killTree(child, signal = 'SIGTERM') {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  try {
    if (isWindows()) spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
    else process.kill(-child.pid, signal); // the whole process group (npm -> node -> ...)
  } catch {
    try {
      child.kill(signal);
    } catch {
      /* already gone */
    }
  }
}

// Wait until a URL answers anything (any HTTP status counts as up).
export async function waitForUrl(url, timeoutMs, isDead = () => false) {
  const until = Date.now() + timeoutMs;
  while (Date.now() < until) {
    if (await urlAnswers(url)) return true;
    if (isDead()) return false;
    await sleep(400);
  }
  return false;
}

export async function urlAnswers(url) {
  try {
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), 1500);
    await fetch(url, { signal: ctl.signal, redirect: 'manual' });
    clearTimeout(t);
    return true;
  } catch {
    return false;
  }
}
