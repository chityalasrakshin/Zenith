import { createServer } from 'node:http';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';
import { tables } from './bank.js';
import { action, classify, mask } from './masking.js';

const digest = text => createHash('sha256').update(text).digest();
export const newToken = () => randomBytes(32).toString('hex');
export function makeCredentials() {
  const tokens = Object.fromEntries(['support', 'analyst', 'auditor'].map(role => [role, newToken()]));
  const hashes = Object.fromEntries(Object.entries(tokens).map(([role, token]) => [role, digest(token).toString('hex')]));
  return { tokens, config: { hashes, key: newToken() } };
}

export function openAudit(dir) {
  const audit = new DatabaseSync(join(dir, 'audit.sqlite'));
  audit.exec("CREATE TABLE IF NOT EXISTS events (id INTEGER PRIMARY KEY, at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, role TEXT, operation TEXT, resource TEXT, outcome TEXT, details TEXT)");
  return audit;
}

function reject(status, message) {
  throw Object.assign(Error(message), { status });
}

function numberParam(url, name, fallback, min, max) {
  const raw = url.searchParams.get(name) ?? String(fallback);
  const n = Number(raw);
  if (!/^\d+$/.test(raw) || !Number.isSafeInteger(n) || n < min || n > max) reject(400, 'Invalid ' + name);
  return n;
}

async function catalog(db, table, extra = []) {
  const columns = await db.columns(table);
  const sample = await db.rows('SELECT * FROM ' + table + ' ORDER BY id LIMIT 64');
  return columns.map(column => classify(column, [...sample, ...extra].map(row => row[column.name])));
}

export function createGateway(db, audit, config) {
  const begin = audit.prepare("INSERT INTO events(role,operation,resource,outcome) VALUES(?,?,?,'started')");
  const finish = audit.prepare('UPDATE events SET outcome=?, details=? WHERE id=?');
  return createServer(async (req, res) => {
    let id, status = 200, result, details = {};
    try {
      const token = /^Bearer ([0-9a-f]{64})$/.exec(req.headers.authorization ?? '')?.[1] ?? '';
      const role = Object.keys(config.hashes).find(r => timingSafeEqual(digest(token), Buffer.from(config.hashes[r], 'hex')));
      const url = new URL(req.url, 'http://localhost');
      const [, operation, table, ...rest] = url.pathname.split('/');
      const known = Object.hasOwn(tables, table);
      id = begin.run(role ?? 'anonymous', ['rows', 'catalog', 'audit'].includes(operation) ? operation : 'unknown', known ? table : null).lastInsertRowid;
      if (!role) reject(401, 'Valid bearer token required');
      if (req.method !== 'GET') reject(405, 'Use GET');
      if (rest.length) reject(404, 'Unknown route');
      if (operation === 'rows' && known) {
        const limit = numberParam(url, 'limit', 5, 1, 100);
        const offset = numberParam(url, 'offset', 0, 0, 2147483647);
        const rows = await db.rows('SELECT * FROM ' + table + ' ORDER BY id LIMIT ' + limit + ' OFFSET ' + offset);
        const fields = await catalog(db, table, rows);
        const methods = Object.fromEntries(fields.map(field => [field.name, action(role, field)]));
        details = { limit, offset, returned: rows.length, methods };
        result = rows.map(row => Object.fromEntries(fields.map(field =>
          [field.name, mask(row[field.name], methods[field.name], field, config.key)])));
      } else if (operation === 'catalog' && table === undefined) {
        result = {};
        for (const name of Object.keys(tables)) result[name] = await catalog(db, name);
        details = { tables: Object.keys(result).length };
      } else if (operation === 'audit' && table === undefined) {
        if (role !== 'auditor') reject(403, 'Auditor role required');
        const limit = numberParam(url, 'limit', 20, 1, 100);
        const offset = numberParam(url, 'offset', 0, 0, 2147483647);
        result = audit.prepare('SELECT * FROM events ORDER BY id DESC LIMIT ? OFFSET ?').all(limit, offset);
        details = { returned: result.length };
      } else reject(404, 'Unknown resource');
      finish.run('allowed', JSON.stringify(details), id);
    } catch (error) {
      status = error.status ?? 500;
      result = { error: error.status ? error.message : 'Request could not be completed' };
      if (id) {
        try { finish.run(status < 500 ? 'denied' : 'error', JSON.stringify({ status }), id); }
        catch { status = 500; result = { error: 'Audit unavailable' }; }
      }
    }
    res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify(result));
  });
}
