'use strict';

const crypto = require('crypto');
const { Pool } = require('pg');

const STATEMENT_TIMEOUT_MS = 30000;
const PENDING_TX_TTL_MS = 90000;
const MAX_ROWS = 1000;

const TX_CONTROL = /^(BEGIN|COMMIT|ROLLBACK|END|ABORT|START\s+TRANSACTION|SAVEPOINT|RELEASE|PREPARE\s+TRANSACTION|COMMIT\s+PREPARED|ROLLBACK\s+PREPARED)\b/i;

const pools = {};
const pendingTx = {};


function getPool(connectionString) {
  if (!pools[connectionString]) {
    const pool = new Pool({ connectionString, max: 3, idleTimeoutMillis: 60000 });
    pool.on('error', () => { });
    pools[connectionString] = pool;
  }
  return pools[connectionString];
}


function stripLiterals(sql) {
  let out = '';
  let i = 0;
  while (i < sql.length) {
    const ch = sql[i];
    const next = sql[i + 1];

    if (ch === '-' && next === '-') {
      while (i < sql.length && sql[i] !== '\n') i++;
      out += ' ';
    } else if (ch === '/' && next === '*') {
      let depth = 1;
      i += 2;
      while (i < sql.length && depth > 0) {
        if (sql[i] === '/' && sql[i + 1] === '*') { depth++; i += 2; }
        else if (sql[i] === '*' && sql[i + 1] === '/') { depth--; i += 2; }
        else i++;
      }
      out += ' ';
    } else if (ch === "'" || ch === '"') {
      i++;
      while (i < sql.length) {
        if (sql[i] === ch && sql[i + 1] === ch) { i += 2; continue; }
        if (sql[i] === ch) break;
        i++;
      }
      i++;
      out += ch === "'" ? "''" : '"x"';
    } else if (ch === '$') {
      const m = sql.slice(i).match(/^\$([A-Za-z_][A-Za-z0-9_]*)?\$/);
      if (m) {
        const tag = m[0];
        const end = sql.indexOf(tag, i + tag.length);
        i = end === -1 ? sql.length : end + tag.length;
        out += "''";
      } else {
        out += ch;
        i++;
      }
    } else {
      out += ch;
      i++;
    }
  }
  return out;
}

function splitStatements(sql) {
  return stripLiterals(sql)
    .split(';')
    .map(s => s.trim().replace(/\s+/g, ' '))
    .filter(Boolean);
}

function analyze(sql) {
  const statements = splitStatements(sql);
  const blocked = [];
  const dangerous = [];

  for (const stmt of statements) {
    if (TX_CONTROL.test(stmt)) {
      blocked.push(stmt.split(' ').slice(0, 2).join(' '));
      continue;
    }
    if (/^(DROP|TRUNCATE|ALTER)\b/i.test(stmt)) {
      dangerous.push(stmt.split(' ').slice(0, 2).join(' ').toUpperCase());
    } else if (/^(WITH\b.*\b)?(UPDATE|DELETE)\b/i.test(stmt) && !/\bWHERE\b/i.test(stmt)) {
      dangerous.push(`${stmt.match(/\b(UPDATE|DELETE)\b/i)[1].toUpperCase()} sin WHERE`);
    }
  }

  return { count: statements.length, blocked, dangerous };
}


function formatResults(raw) {
  const list = Array.isArray(raw) ? raw : [raw];
  return list
    .filter(r => r && r.command)
    .map(r => {
      const rows = r.rows || [];
      return {
        command: r.command,
        rowCount: r.rowCount,
        columns: (r.fields || []).map(f => f.name),
        rows: rows.slice(0, MAX_ROWS).map(row => (r.fields || []).map(f => serializeValue(row[f.name]))),
        truncated: rows.length > MAX_ROWS,
      };
    });
}

function serializeValue(v) {
  if (v === null || v === undefined) return null;
  if (v instanceof Date) return v.toISOString();
  if (Buffer.isBuffer(v)) return `\\x${v.toString('hex').slice(0, 200)}`;
  if (typeof v === 'object') return JSON.stringify(v);
  return v;
}

function affectedRows(results) {
  return results
    .filter(r => ['INSERT', 'UPDATE', 'DELETE', 'MERGE'].includes(r.command))
    .reduce((n, r) => n + (r.rowCount || 0), 0);
}


async function runRead(connectionString, sql) {
  const client = await getPool(connectionString).connect();
  try {
    await client.query('BEGIN READ ONLY');
    await client.query(`SET LOCAL statement_timeout = ${STATEMENT_TIMEOUT_MS}`);
    const raw = await client.query(sql);
    return formatResults(raw);
  } finally {
    await client.query('ROLLBACK').catch(() => { });
    client.release();
  }
}

async function runWrite(connectionString, sql, owner, onExpire) {

  const previous = Object.values(pendingTx).find(t => t.owner.userId === owner.userId);
  if (previous) await finishTx(previous.id, 'rollback', 'replaced');

  const client = await getPool(connectionString).connect();
  let raw;
  try {
    await client.query('BEGIN READ WRITE');
    await client.query(`SET LOCAL statement_timeout = ${STATEMENT_TIMEOUT_MS}`);
    raw = await client.query(sql);
  } catch (err) {
    await client.query('ROLLBACK').catch(() => { });
    client.release(true);
    throw err;
  }

  const id = crypto.randomUUID();
  const expiresAt = Date.now() + PENDING_TX_TTL_MS;
  pendingTx[id] = {
    id,
    client,
    owner,
    expiresAt,
    timer: setTimeout(() => {
      finishTx(id, 'rollback', 'expired').then(tx => tx && onExpire && onExpire(tx)).catch(() => { });
    }, PENDING_TX_TTL_MS),
  };

  return { txId: id, expiresAt, results: formatResults(raw) };
}

function getPendingTx(id) {
  return pendingTx[id] || null;
}

async function finishTx(id, action, reason = null) {
  const tx = pendingTx[id];
  if (!tx) return null;
  delete pendingTx[id];
  clearTimeout(tx.timer);
  try {
    await tx.client.query(action === 'commit' ? 'COMMIT' : 'ROLLBACK');
  } finally {
    tx.client.release(true);
  }
  return { ...tx, action, reason };
}


async function getSchema(connectionString) {
  const client = await getPool(connectionString).connect();
  try {
    const res = await client.query(`
      SELECT c.table_schema, c.table_name, t.table_type, c.column_name, c.data_type
      FROM information_schema.columns c
      JOIN information_schema.tables t
        ON t.table_schema = c.table_schema AND t.table_name = c.table_name
      WHERE c.table_schema NOT IN ('pg_catalog', 'information_schema')
        AND c.table_schema NOT LIKE 'pg_toast%'
      ORDER BY c.table_schema, c.table_name, c.ordinal_position
    `);
    const tables = {};
    for (const r of res.rows) {
      const key = `${r.table_schema}.${r.table_name}`;
      if (!tables[key]) {
        tables[key] = {
          schema: r.table_schema,
          name: r.table_name,
          isView: r.table_type === 'VIEW',
          columns: [],
        };
      }
      tables[key].columns.push({ name: r.column_name, type: r.data_type });
    }
    return Object.values(tables);
  } finally {
    client.release();
  }
}


module.exports = {
  MAX_ROWS,
  PENDING_TX_TTL_MS,
  analyze,
  affectedRows,
  runRead,
  runWrite,
  getPendingTx,
  finishTx,
  getSchema,
};
