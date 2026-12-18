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


// Migración idempotente a apps con servicios. Se puede correr varias veces.
async function migrateServices() {
  await transaction(async (client) => {
    await client.query('SELECT pg_advisory_xact_lock(4570001)');
    await client.query(`ALTER TABLE apps ADD COLUMN IF NOT EXISTS stack TEXT NOT NULL DEFAULT 'nextjs'`);
    // apps.port / package_manager ya no son la fuente de verdad (una app Django no tiene puerto web).
    await client.query('ALTER TABLE apps ALTER COLUMN port DROP NOT NULL');
    await client.query('ALTER TABLE apps DROP CONSTRAINT IF EXISTS apps_port_key');
    await client.query('ALTER TABLE apps ALTER COLUMN package_manager DROP NOT NULL');
    await client.query(`
      CREATE TABLE IF NOT EXISTS app_services (
        id              SERIAL PRIMARY KEY,
        app_id          TEXT NOT NULL REFERENCES apps(id) ON DELETE CASCADE,
        role            TEXT NOT NULL CHECK (role IN ('web','api')),
        kind            TEXT NOT NULL CHECK (kind IN ('nextjs','fastapi','flask','django')),
        cwd             TEXT NOT NULL DEFAULT '.',
        port            INTEGER NOT NULL UNIQUE,
        package_manager TEXT,
        python_path     TEXT,
        entry           TEXT,
        db_type         TEXT,
        db_name         TEXT,
        UNIQUE (app_id, role)
      )
    `);
    // Lista ordenada de .env que Satellite inyecta a un servicio Python (null = .env.local, .env).
    await client.query('ALTER TABLE app_services ADD COLUMN IF NOT EXISTS env_files JSONB');
    // Cada app vieja (sin servicios) pasa a un servicio web Next.js con su puerto y gestor actuales.
    await client.query(`
      INSERT INTO app_services (app_id, role, kind, cwd, port, package_manager, db_type, db_name)
      SELECT a.id, 'web', 'nextjs', '.', a.port, COALESCE(a.package_manager, 'npm'), a.db_type, a.db_name
      FROM apps a
      WHERE a.port IS NOT NULL
        AND NOT EXISTS (SELECT 1 FROM app_services s WHERE s.app_id = a.id)
      ON CONFLICT DO NOTHING
    `);
  });
}

async function initDB() {

  await query(`
    CREATE TABLE IF NOT EXISTS apps (
      id            TEXT PRIMARY KEY,
      name          TEXT NOT NULL,
      path          TEXT NOT NULL,
      port          INTEGER,
      package_manager TEXT DEFAULT 'npm',
      db_type       TEXT,
      db_name       TEXT,
      created_at    TIMESTAMPTZ DEFAULT NOW()
    )
  `);

  await migrateServices();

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

  // Auditoría del editor de .env: nunca guarda valores, solo qué clave se tocó.
  await query(`
    CREATE TABLE IF NOT EXISTS env_audit (
      id          SERIAL PRIMARY KEY,
      user_email  TEXT,
      app_id      TEXT NOT NULL,
      file        TEXT NOT NULL,
      key         TEXT,
      action      TEXT NOT NULL CHECK (action IN ('reveal','set','delete','rename','create','restore')),
      created_at  TIMESTAMPTZ DEFAULT NOW()
    )
  `);
  await query('CREATE INDEX IF NOT EXISTS env_audit_app_idx ON env_audit (app_id, created_at DESC)');

  // Bitácora de la consola web: encendidos, apagados y consolas abiertas. No guarda lo que se escribe.
  await query(`
    CREATE TABLE IF NOT EXISTS console_audit (
      id          SERIAL PRIMARY KEY,
      user_email  TEXT,
      ip          TEXT,
      action      TEXT NOT NULL CHECK (action IN ('enable','disable','denied','open','close')),
      detail      TEXT,
      created_at  TIMESTAMPTZ DEFAULT NOW()
    )
  `);

  // Los usuarios se administran solo con scripts/create-user.js y scripts/reset-password.js.
}



// ── Apps y servicios ──
// Una app tiene 1 o 2 servicios (web / api). apps.port y apps.package_manager quedan solo por
// compatibilidad: la fuente de verdad es app_services.

const SERVICE_COLS = `id, app_id AS "appId", role, kind, cwd, port, package_manager AS "packageManager",
  python_path AS "pythonPath", entry, env_files AS "envFiles", db_type AS "dbType", db_name AS "dbName"`;

function rowToService(row) {
  return {
    id: row.id,
    role: row.role,
    kind: row.kind,
    cwd: row.cwd,
    port: row.port,
    packageManager: row.packageManager || null,
    pythonPath: row.pythonPath || null,
    entry: row.entry || null,
    envFiles: Array.isArray(row.envFiles) && row.envFiles.length ? row.envFiles : null,
    database: { type: row.dbType ?? null, name: row.dbName ?? null },
  };
}

async function getApps() {
  const appsRes = await query(`SELECT id, name, path, stack FROM apps ORDER BY created_at ASC, id ASC`);
  const svcRes = await query(`SELECT ${SERVICE_COLS} FROM app_services ORDER BY app_id, role DESC`);
  const byApp = new Map();
  for (const row of svcRes.rows) {
    if (!byApp.has(row.appId)) byApp.set(row.appId, []);
    byApp.get(row.appId).push(rowToService(row));
  }
  return appsRes.rows.map(a => ({
    id: a.id, name: a.name, path: a.path, stack: a.stack,
    services: byApp.get(a.id) || [],
  }));
}

async function insertServices(client, appId, services) {
  for (const s of services) {
    await client.query(`
      INSERT INTO app_services (app_id, role, kind, cwd, port, package_manager, python_path, entry, db_type, db_name, env_files)
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
    `, [appId, s.role, s.kind, s.cwd || '.', s.port, s.packageManager || null, s.pythonPath || null,
      s.entry || null, s.database?.type ?? null, s.database?.name ?? null,
      s.envFiles?.length ? JSON.stringify(s.envFiles) : null]);
  }
}

async function transaction(fn) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const r = await fn(client);
    await client.query('COMMIT');
    return r;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => { });
    throw err;
  } finally {
    client.release();
  }
}

/** Crea app + servicios en una transacción. */
async function createApp(app) {
  await transaction(async (client) => {
    await client.query(
      'INSERT INTO apps (id, name, path, stack) VALUES ($1, $2, $3, $4)',
      [app.id, app.name, app.path, app.stack],
    );
    await insertServices(client, app.id, app.services);
  });
}

/** Reemplaza metadata y servicios de una app en una transacción. */
async function updateApp(id, app) {
  await transaction(async (client) => {
    await client.query('UPDATE apps SET name = $1, path = $2, stack = $3 WHERE id = $4',
      [app.name, app.path, app.stack, id]);
    await client.query('DELETE FROM app_services WHERE app_id = $1', [id]);
    await insertServices(client, id, app.services);
  });
}

async function updateServiceDB(appId, role, dbType, dbName) {
  await query('UPDATE app_services SET db_type = $1, db_name = $2 WHERE app_id = $3 AND role = $4',
    [dbType, dbName, appId, role]);
}

async function deleteApp(id) {
  await query('DELETE FROM apps WHERE id = $1', [id]);
}

/** Puertos ocupados por servicios de otras apps. */
async function portsInUse(excludeAppId = null) {
  const res = await query('SELECT port FROM app_services WHERE ($1::text IS NULL OR app_id <> $1)', [excludeAppId]);
  return new Set(res.rows.map(r => r.port));
}

async function idExists(id) {
  const res = await query('SELECT 1 FROM apps WHERE id = $1', [id]);
  return res.rows.length > 0;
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


/** Registra una acción del editor de .env. Nunca recibe valores. */
async function insertEnvAudit({ userEmail, appId, file, key = null, action }, client = null) {
  await (client || { query }).query('INSERT INTO env_audit (user_email, app_id, file, key, action) VALUES ($1, $2, $3, $4, $5)',
    [userEmail || null, appId, file, key, action]);
}

async function getEnvAudit(appId, limit = 100) {
  const res = await query(`
    SELECT id, user_email AS "userEmail", app_id AS "appId", file, key, action, created_at AS "createdAt"
    FROM env_audit WHERE app_id = $1 ORDER BY created_at DESC, id DESC LIMIT $2
  `, [appId, Math.min(parseInt(limit) || 100, 500)]);
  return res.rows;
}

async function insertConsoleAudit({ userEmail, ip, action, detail = null }) {
  await query('INSERT INTO console_audit (user_email, ip, action, detail) VALUES ($1, $2, $3, $4)',
    [userEmail || null, ip || null, action, detail]);
}

async function getConsoleAudit(limit = 100) {
  const res = await query(`
    SELECT id, user_email AS "userEmail", ip, action, detail, created_at AS "createdAt"
    FROM console_audit ORDER BY created_at DESC, id DESC LIMIT $1
  `, [limit]);
  return res.rows;
}

async function getUserById(id) {
  const res = await query('SELECT id, email, password_hash FROM users WHERE id = $1', [id]);
  return res.rows[0] || null;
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
  migrateServices,
  createApp,
  updateApp,
  updateServiceDB,
  deleteApp,
  portsInUse,
  idExists,
  getUserByEmail,
  verifyPassword,
  insertSqlAudit,
  updateSqlAuditStatus,
  getSqlAudit,
  insertEnvAudit,
  getEnvAudit,
  insertConsoleAudit,
  getConsoleAudit,
  getUserById,
  transaction,
};
