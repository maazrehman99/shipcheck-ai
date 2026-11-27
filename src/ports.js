// Who is listening on a port? Used so shipcheck never tests some other project's server by mistake.
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';

function run(cmd, args) {
  try {
    return execFileSync(cmd, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 4000 });
  } catch {
    return '';
  }
}

function linuxOwner(port) {
  const inodes = new Set();
  for (const f of ['/proc/net/tcp', '/proc/net/tcp6']) {
    let text = '';
    try {
      text = fs.readFileSync(f, 'utf8');
    } catch {
      continue;
    }
    for (const line of text.split('\n').slice(1)) {
      const p = line.trim().split(/\s+/);
      if (p.length < 10 || p[3] !== '0A') continue; // 0A = LISTEN
      if (parseInt(p[1].split(':')[1], 16) === port) inodes.add(p[9]);
    }
  }
  if (!inodes.size) return null;
  let pids = [];
  try {
    pids = fs.readdirSync('/proc').filter((d) => /^\d+$/.test(d));
  } catch {
    return null;
  }
  for (const pid of pids) {
    let fds = [];
    try {
      fds = fs.readdirSync(`/proc/${pid}/fd`);
    } catch {
      continue; // not ours (root, docker): can't see it
    }
    for (const fd of fds) {
      let link = '';
      try {
        link = fs.readlinkSync(`/proc/${pid}/fd/${fd}`);
      } catch {
        continue;
      }
      const m = /^socket:\[(\d+)\]$/.exec(link);
      if (m && inodes.has(m[1])) {
        const read = (f) => {
          try {
            return f === 'cmdline' ? fs.readFileSync(`/proc/${pid}/cmdline`, 'utf8').replace(/\0/g, ' ').trim() : fs.readlinkSync(`/proc/${pid}/${f}`);
          } catch {
            return null;
          }
        };
        const out = (n) => {
          try {
            return fs.readlinkSync(`/proc/${pid}/fd/${n}`);
          } catch {
            return null;
          }
        };
        return { pid: +pid, cwd: read('cwd'), cmd: read('cmdline'), stdout: out(1), stderr: out(2) };
      }
    }
  }
  return { pid: null, cwd: null, cmd: null, hidden: true }; // something listens, but it belongs to another user (often Docker)
}

function macOwner(port) {
  const pid = run('lsof', ['-nP', `-iTCP:${port}`, '-sTCP:LISTEN', '-t']).trim().split('\n')[0];
  if (!pid) return null;
  const cwd = (run('lsof', ['-a', '-p', pid, '-d', 'cwd', '-Fn']).split('\n').find((l) => l.startsWith('n')) || '').slice(1) || null;
  return { pid: +pid, cwd, cmd: run('ps', ['-o', 'command=', '-p', pid]).trim() || null };
}

function windowsOwner(port) {
  const line = run('netstat', ['-ano', '-p', 'tcp'])
    .split('\n')
    .find((l) => /LISTENING/i.test(l) && new RegExp(`:${port}\\s`).test(l));
  if (!line) return null;
  const pid = line.trim().split(/\s+/).pop();
  const task = run('tasklist', ['/FI', `PID eq ${pid}`, '/FO', 'CSV', '/NH']).split(',')[0]?.replace(/"/g, '');
  return { pid: +pid, cwd: null, cmd: task || null }; // Windows does not tell us the folder
}

export function portOwner(port) {
  if (process.platform === 'linux') return linuxOwner(port);
  if (process.platform === 'darwin') return macOwner(port);
  if (process.platform === 'win32') return windowsOwner(port);
  return null;
}

// A log file the process writes its output to (Linux only: when stdout/stderr are redirected to a file).
export function ownerLogFiles(owner) {
  const files = [];
  for (const t of [owner?.stdout, owner?.stderr]) {
    if (t && t.startsWith('/') && !t.startsWith('/dev/') && !files.includes(t)) {
      try {
        if (fs.statSync(t).isFile()) files.push(t);
      } catch {
        /* gone */
      }
    }
  }
  return files;
}

export function inside(dir, parent) {
  if (!dir || !parent) return false;
  const a = dir.replace(/[\\/]+$/, '');
  const b = parent.replace(/[\\/]+$/, '');
  return a === b || a.startsWith(b + '/') || a.startsWith(b + '\\');
}
