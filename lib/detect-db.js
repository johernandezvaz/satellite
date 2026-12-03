'use strict';

const path = require('path');
const { loadEnvFiles, serviceEnvVars, NEXT_ENV_FILES } = require('./env');

const DB_VARS = [
  'DATABASE_URL',
  'DIRECT_URL',
  'POSTGRES_URL',
  'POSTGRES_PRISMA_URL',
  'DATABASE_URL_NON_POOLING',
  'MYSQL_URL',
  'MONGODB_URI',
  'MONGO_URI',
];

const SQL_EDITOR_DB_VARS = ['DIRECT_URL', 'DATABASE_URL_NON_POOLING', ...DB_VARS];

const UNKNOWN = Object.freeze({ type: 'Unknown', name: 'No detectada' });

function parseConnectionString(url) {
  if (!url) return null;

  if (/^file:|\.db$|\.sqlite3?$/i.test(url)) {
    const fileName = path.basename(url.replace(/^file:/, '').split('?')[0]);
    return { type: 'SQLite', name: fileName };
  }

  try {
    const parsed = new URL(url);
    const protocol = parsed.protocol.replace(':', '').toLowerCase();
    const dbName = decodeURIComponent(parsed.pathname.replace(/^\//, '').split('?')[0]) || 'Unknown';

    let type = 'Unknown';
    if (/postgres|postgresql/.test(protocol)) type = 'PostgreSQL';
    else if (/mysql/.test(protocol)) type = 'MySQL';
    else if (/mongodb/.test(protocol)) type = 'MongoDB';
    else if (/sqlite/.test(protocol)) type = 'SQLite';
    else if (/mssql|sqlserver/.test(protocol)) type = 'SQL Server';

    return { type, name: dbName };
  } catch {
    return null;
  }
}

function detectFromVars(envVars) {
  for (const varName of DB_VARS) {
    const val = envVars[varName];
    if (val) {
      const result = parseConnectionString(val);
      if (result) return result;
    }
  }
  return null;
}

function detectDatabase(dir) {
  return detectFromVars(loadEnvFiles(dir, NEXT_ENV_FILES)) || { ...UNKNOWN };
}

const PYTHON_KINDS = new Set(['fastapi', 'flask', 'django']);

function engineType(engine) {
  const e = String(engine || '').toLowerCase();
  if (/postgres|psycopg/.test(e)) return 'PostgreSQL';
  if (/mysql|mariadb/.test(e)) return 'MySQL';
  if (/sqlite/.test(e)) return 'SQLite';
  if (/oracle/.test(e)) return 'Oracle';
  if (/mssql|sql_server|sqlserver/.test(e)) return 'SQL Server';
  if (/mongo/.test(e)) return 'MongoDB';
  return 'Unknown';
}

function detectFromLooseVars(envVars) {
  if (envVars.POSTGRES_DB) return { type: 'PostgreSQL', name: envVars.POSTGRES_DB };
  if (envVars.MYSQL_DATABASE) return { type: 'MySQL', name: envVars.MYSQL_DATABASE };
  if (envVars.DB_ENGINE || envVars.DB_NAME) {
    const type = engineType(envVars.DB_ENGINE);
    let name = envVars.DB_NAME || 'Unknown';
    if (type === 'SQLite' && envVars.DB_NAME) name = path.basename(envVars.DB_NAME);
    return { type, name };
  }
  return null;
}

// Usa solo los archivos que el servicio carga de verdad (ver lib/env.js).
function detectServiceDatabase(dir, kind, envFiles = null) {
  const envVars = serviceEnvVars(dir, { kind, envFiles });
  const found = detectFromVars(envVars) || (PYTHON_KINDS.has(kind) ? detectFromLooseVars(envVars) : null);
  if (found) return found;
  if (kind === 'django') return { type: null, name: null };
  return { ...UNKNOWN };
}

function getPostgresUrl(dir, service = { kind: 'nextjs' }) {
  const envVars = serviceEnvVars(dir, service);
  for (const varName of SQL_EDITOR_DB_VARS) {
    const val = envVars[varName];
    if (val && parseConnectionString(val)?.type === 'PostgreSQL') return val;
  }
  return null;
}

module.exports = {
  DB_VARS, UNKNOWN, parseConnectionString, detectFromVars, detectFromLooseVars, detectDatabase, detectServiceDatabase, getPostgresUrl,
};
