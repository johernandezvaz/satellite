'use strict';

require('dotenv').config();
const { Pool } = require('pg');
const bcrypt = require('bcrypt');

const pool = new Pool({ connectionString: process.env.DATABASE_URL });


async function query(text, params) {
  const client = await pool.connect();
  try {
    return await client.query(text, params);
  } finally {
    client.release();
  }
}


async function initDB() {

  await query(`
    CREATE TABLE IF NOT EXISTS apps (
      id            TEXT PRIMARY KEY,
      name          TEXT NOT NULL,
      path          TEXT NOT NULL,
      port          INTEGER NOT NULL UNIQUE,
      package_manager TEXT NOT NULL DEFAULT 'npm',
      db_type       TEXT,
      db_name       TEXT,
      created_at    TIMESTAMPTZ DEFAULT NOW()
    )
  `);

  await query(`
    CREATE TABLE IF NOT EXISTS users (
      id            SERIAL PRIMARY KEY,
      email         TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL,
      created_at    TIMESTAMPTZ DEFAULT NOW()
    )
  `);

  await query(`
    CREATE TABLE IF NOT EXISTS sql_audit (
      id            SERIAL PRIMARY KEY,
      user_id       INTEGER,
      user_email    TEXT,
      app_id        TEXT NOT NULL,
      db_name       TEXT,
      mode          TEXT NOT NULL,
      sql_text      TEXT NOT NULL,
      status        TEXT NOT NULL,
      rows_affected INTEGER,
      error         TEXT,
      duration_ms   INTEGER,
      tx_id         TEXT,
      created_at    TIMESTAMPTZ DEFAULT NOW()
    )
  `);

  // Los usuarios se administran solo con scripts/create-user.js y scripts/reset-password.js.
}



async function getApps() {
  const res = await query(`
    SELECT id, name, path, port, package_manager AS "packageManager",
           db_type AS "dbType", db_name AS "dbName"
    FROM apps ORDER BY created_at ASC
  `);
  return res.rows.map(rowToApp);
}

async function upsertApp(app) {
  await query(`
    INSERT INTO apps (id, name, path, port, package_manager, db_type, db_name)
    VALUES ($1, $2, $3, $4, $5, $6, $7)
    ON CONFLICT (id) DO UPDATE SET
      name            = EXCLUDED.name,
      path            = EXCLUDED.path,
      port            = EXCLUDED.port,
      package_manager = EXCLUDED.package_manager,
      db_type         = EXCLUDED.db_type,
      db_name         = EXCLUDED.db_name
  `, [app.id, app.name, app.path, app.port, app.packageManager,
  app.database?.type ?? null, app.database?.name ?? null]);
}

async function updateAppDetails(id, { name, path, port, packageManager }) {
  await query(`
    UPDATE apps
    SET name = COALESCE($1, name),
        path = COALESCE($2, path),
        port = COALESCE($3, port),
        package_manager = COALESCE($4, package_manager)
    WHERE id = $5
  `, [name, path, port, packageManager, id]);
}

async function updateAppDB(id, dbType, dbName) {
  await query(
    'UPDATE apps SET db_type = $1, db_name = $2 WHERE id = $3',
    [dbType, dbName, id]
  );
}

async function deleteApp(id) {
  await query('DELETE FROM apps WHERE id = $1', [id]);
}

async function portExists(port, excludeId = null) {
  const res = excludeId
    ? await query('SELECT 1 FROM apps WHERE port = $1 AND id != $2', [port, excludeId])
    : await query('SELECT 1 FROM apps WHERE port = $1', [port]);
  return res.rows.length > 0;
}

async function idExists(id) {
  const res = await query('SELECT 1 FROM apps WHERE id = $1', [id]);
  return res.rows.length > 0;
}

function rowToApp(row) {
  return {
    id: row.id,
    name: row.name,
    path: row.path,
    port: row.port,
    packageManager: row.packageManager,
    database: {
      type: row.dbType || 'Unknown',
      name: row.dbName || 'No detectada',
    },
  };
}


async function insertSqlAudit(entry) {
  const res = await query(`
    INSERT INTO sql_audit (user_id, user_email, app_id, db_name, mode, sql_text, status,
                           rows_affected, error, duration_ms, tx_id)
    VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
    RETURNING id
  `, [entry.userId, entry.userEmail, entry.appId, entry.dbName, entry.mode, entry.sql,
  entry.status, entry.rowsAffected ?? null, entry.error ?? null, entry.durationMs ?? null,
  entry.txId ?? null]);
  return res.rows[0].id;
}

async function updateSqlAuditStatus(txId, status) {
  await query('UPDATE sql_audit SET status = $1 WHERE tx_id = $2', [status, txId]);
}

async function getSqlAudit({ appId, limit = 100 } = {}) {
  const res = await query(`
    SELECT id, user_email AS "userEmail", app_id AS "appId", db_name AS "dbName", mode,
           sql_text AS "sql", status, rows_affected AS "rowsAffected", error,
           duration_ms AS "durationMs", created_at AS "createdAt"
    FROM sql_audit
    WHERE ($1::text IS NULL OR app_id = $1)
    ORDER BY created_at DESC
    LIMIT $2
  `, [appId || null, Math.min(parseInt(limit) || 100, 500)]);
  return res.rows;
}


async function getUserByEmail(email) {
  const clean = (email || '').trim().toLowerCase();
  const res = await query('SELECT id, email, password_hash FROM users WHERE LOWER(TRIM(email)) = $1', [clean]);
  return res.rows[0] || null;
}

async function verifyPassword(plainText, hash) {
  return bcrypt.compare(plainText, hash);
}

const BCRYPT_COST = 12;

async function hashPassword(plainText) {
  return bcrypt.hash(plainText, BCRYPT_COST);
}

async function createUser(email, passwordHash) {
  const res = await query(
    'INSERT INTO users (email, password_hash) VALUES ($1, $2) RETURNING id',
    [email.trim().toLowerCase(), passwordHash]
  );
  return res.rows[0].id;
}

async function setPasswordHash(email, passwordHash) {
  const res = await query(
    'UPDATE users SET password_hash = $1 WHERE LOWER(TRIM(email)) = $2',
    [passwordHash, email.trim().toLowerCase()]
  );
  return res.rowCount;
}

async function close() {
  await pool.end();
}

module.exports = {
  query,
  close,
  initDB,
  hashPassword,
  createUser,
  setPasswordHash,
  getApps,
  upsertApp,
  updateAppDetails,
  updateAppDB,
  deleteApp,
  portExists,
  idExists,
  getUserByEmail,
  verifyPassword,
  insertSqlAudit,
  updateSqlAuditStatus,
  getSqlAudit,
};
