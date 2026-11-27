// Read-only database checks: "was the row really saved?" Postgres, MySQL/MariaDB and SQLite.
// Every query runs in a read-only transaction (or a read-only file handle) with a time limit and is rolled back.
import path from 'node:path';
import { createRequire } from 'node:module';
import { parseEnvFile } from './detect.js';
import { short } from './util.js';

const require = createRequire(import.meta.url);
const READ_START = /^\s*(select|with|show|explain|table|values|describe|desc|pragma)\b/i;
const WRITE_WORD = /\b(insert|update|delete|merge|upsert|drop|alter|create|truncate|grant|revoke|vacuum|reindex|attach|detach|copy|call|lock|refresh|cluster|set\s+role)\b/i;
const SENSITIVE_COL = /pass(word)?|secret|token|hash|salt|api_?key|private|otp|session|cookie|refresh/i;

function stripSql(q) {
  return q
    .replace(/--[^\n]*/g, ' ')
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/'(?:[^']|'')*'/g, "''")
    .replace(/"(?:[^"]|"")*"/g, '""');
}

// Refuse anything that is not one plain read query. The read-only transaction is the real guard; this gives a clear message first.
export function checkReadOnly(q) {
  const bare = stripSql(q).trim().replace(/;\s*$/, '');
  if (!bare) throw new Error('empty query');
  if (bare.includes(';')) throw new Error('one query at a time');
  if (!READ_START.test(bare)) throw new Error('shipcheck only runs read queries (select, with, show, explain)');
  if (/^\s*pragma\b/i.test(bare) && /=/.test(bare)) throw new Error('pragma that changes settings is not allowed');
  if (WRITE_WORD.test(bare.replace(/^\s*explain\b/i, ''))) throw new Error('this query looks like it changes data; shipcheck only reads');
  return q.trim().replace(/;\s*$/, ''); // the real query, with its text values intact
}

// Expand ${VAR} from the env file the config points at (and the process env). The URL itself is never printed.
export function resolveUrl(dbCfg, root) {
  const vars = { ...process.env, ...(dbCfg.envFile ? parseEnvFile(path.resolve(root, dbCfg.envFile)) : {}) };
  const url = String(dbCfg.url || '').replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g, (_, k) => {
    if (vars[k] === undefined) throw new Error(`database "${dbCfg.name}": ${k} is not set${dbCfg.envFile ? ` in ${dbCfg.envFile}` : ''}`);
    return vars[k];
  });
  if (!url) throw new Error(`database "${dbCfg.name}" has no url`);
  return url;
}

export const safeUrl = (u) => String(u).replace(/\/\/([^:@/]+):[^@/]*@/, '//$1:•••@');

function kind(url) {
  if (/^postgres(ql)?:/i.test(url)) return 'postgres';
  if (/^(mysql|mariadb):/i.test(url)) return 'mysql';
  if (/^(sqlite|file):/i.test(url) || /\.(db|sqlite3?)$/i.test(url)) return 'sqlite';
  throw new Error('unknown database type (use postgres://, mysql://, sqlite:// or a .db file)');
}

export async function readQuery(dbCfg, root, query, { timeoutMs = 5000, maxRows = 200 } = {}) {
  const q = checkReadOnly(query);
  const url = resolveUrl(dbCfg, root);
  const type = kind(url);
  const t0 = Date.now();
  let rows = [];
  let fields = [];
  if (type === 'postgres') {
    let pg;
    try {
      pg = require('pg');
    } catch {
      throw new Error('Postgres support needs the pg package: npm install -D pg');
    }
    const client = new pg.Client({ connectionString: url, connectionTimeoutMillis: timeoutMs, statement_timeout: timeoutMs, query_timeout: timeoutMs + 1000, application_name: 'shipcheck-readonly' });
    await client.connect();
    try {
      await client.query('BEGIN TRANSACTION READ ONLY');
      await client.query(`SET LOCAL statement_timeout = ${Number(timeoutMs)}`);
      const r = await client.query(q);
      rows = r.rows.slice(0, maxRows);
      fields = (r.fields || []).map((f) => f.name);
    } finally {
      await client.query('ROLLBACK').catch(() => {});
      await client.end().catch(() => {});
    }
  } else if (type === 'mysql') {
    let mysql;
    try {
      mysql = require('mysql2/promise');
    } catch {
      throw new Error('MySQL support needs the mysql2 package: npm install -D mysql2');
    }
    const conn = await mysql.createConnection({ uri: url.replace(/^mariadb:/i, 'mysql:'), connectTimeout: timeoutMs });
    try {
      await conn.query('SET SESSION TRANSACTION READ ONLY');
      await conn.query(`SET SESSION max_execution_time = ${Number(timeoutMs)}`).catch(() => {}); // MariaDB names it differently
      await conn.query('START TRANSACTION READ ONLY');
      const [r, f] = await conn.query({ sql: q, timeout: timeoutMs });
      rows = (Array.isArray(r) ? r : []).slice(0, maxRows);
      fields = (f || []).map((x) => x.name);
    } finally {
      await conn.query('ROLLBACK').catch(() => {});
      await conn.end().catch(() => {});
    }
  } else {
    const file = path.resolve(root, url.replace(/^sqlite:(\/\/)?/i, '').replace(/^file:(\/\/)?/i, ''));
    const { DatabaseSync } = await import('node:sqlite');
    const db = new DatabaseSync(file, { readOnly: true });
    try {
      rows = db.prepare(q).all().slice(0, maxRows);
      fields = rows.length ? Object.keys(rows[0]) : [];
    } finally {
      db.close();
    }
  }
  if (!fields.length && rows.length) fields = Object.keys(rows[0]);
  return { type, rows, fields, ms: Date.now() - t0, where: safeUrl(url) };
}

const cell = (col, v) => {
  if (v === null || v === undefined) return 'NULL';
  if (SENSITIVE_COL.test(col)) return '•••';
  if (v instanceof Date) return v.toISOString();
  if (typeof v === 'object') v = JSON.stringify(v);
  return short(String(v).replace(/\s+/g, ' '), 60);
};

export function formatRows({ rows, fields, ms }, max = 25) {
  if (!rows.length) return `(no rows, ${ms} ms)`;
  const shown = rows.slice(0, max).map((r) => fields.map((f) => cell(f, r[f])));
  const w = fields.map((f, i) => Math.min(60, Math.max(f.length, ...shown.map((r) => r[i].length))));
  const line = (vals) => vals.map((v, i) => v.padEnd(w[i])).join(' │ ');
  return [line(fields), w.map((n) => '─'.repeat(n)).join('─┼─'), ...shown.map(line), `${rows.length} row${rows.length === 1 ? '' : 's'}${rows.length > max ? ` (showing ${max})` : ''}, ${ms} ms`].join('\n');
}

export function firstValue({ rows, fields }) {
  if (!rows.length) return null;
  const v = rows[0][fields[0]];
  return v === null || v === undefined ? null : v instanceof Date ? v.toISOString() : String(v);
}
