import fs from 'node:fs';
import path from 'node:path';
import { ensureDir, randHex } from './util.js';

const MAX_EVENTS = 60000;

// One test session: steps, actions and every event from the browser and the backend, on one timeline.
export class Run {
  constructor(stateDir, name = 'shipcheck run') {
    const d = new Date();
    const stamp = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}-${String(d.getHours()).padStart(2, '0')}${String(d.getMinutes()).padStart(2, '0')}${String(d.getSeconds()).padStart(2, '0')}`;
    this.id = `${stamp}-${randHex(4)}`;
    this.name = name;
    this.startedAt = Date.now();
    this.dir = ensureDir(path.join(stateDir, 'runs', this.id));
    this.events = [];
    this.steps = [{ n: 0, name: 'setup', t0: Date.now(), t1: null }];
    this.actions = []; // { step, code, text }
    this.shots = []; // { step, file, name }
    this.expects = []; // { step, ok, text, code }
    this.allowed = []; // { pattern, reason }
    this.file = fs.createWriteStream(path.join(this.dir, 'events.jsonl'), { flags: 'a' });
  }

  get cur() {
    return this.steps[this.steps.length - 1];
  }

  currentId() {
    return `${this.id.slice(-4)}.${this.cur.n}`;
  }

  add(ev) {
    ev.t ??= Date.now();
    if (this.scrub) for (const k of ['text', 'data', 'body', 'sent', 'url', 'path', 'stack', 'where']) if (typeof ev[k] === 'string') ev[k] = this.scrub(ev[k]);
    ev.step = this.cur.n;
    this.events.push(ev);
    if (this.events.length > MAX_EVENTS) this.events.splice(0, 10000);
    this.file.write(JSON.stringify(ev) + '\n');
    return ev;
  }

  step(name) {
    const c = this.cur;
    c.t1 = Date.now();
    this.steps.push({ n: c.n + 1, name: name || `step ${c.n + 1}`, t0: Date.now(), t1: null });
    return this.cur;
  }

  eventsFor(stepNumbers) {
    const set = new Set(stepNumbers);
    return this.events.filter((e) => set.has(e.step));
  }

  close() {
    this.cur.t1 ??= Date.now();
    this.file.end();
  }
}
