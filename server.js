'use strict';

require('dotenv').config();

const express = require('express');
const http = require('http');
const WebSocket = require('ws');
const { spawn, exec } = require('child_process');
const net = require('net');
const fs = require('fs');
const path = require('path');
const treeKill = require('tree-kill');
const session = require('express-session');
const db = require('./db');
const sqlEditor = require('./sql-editor');
const { requireSessionSecret } = require('./lib/config');
const { createLoginRateLimiter } = require('./lib/login-rate-limit');
const { createAuthenticatedWss } = require('./lib/ws-auth');

let SESSION_SECRET;
try {
  SESSION_SECRET = requireSessionSecret(process.env);
} catch (err) {
  console.error(`\n  [ERROR] ${err.message}\n`);
  process.exit(1);
}

const app = express();
const server = http.createServer(app);

const sessionMiddleware = session({
  secret: SESSION_SECRET,
  resave: false,
  saveUninitialized: false,
  cookie: {
    secure: false,
    httpOnly: true,
    maxAge: 8 * 60 * 60 * 1000,
  },
});

const { wss, closeSession: closeSessionSockets } = createAuthenticatedWss(server, sessionMiddleware);
const loginRateLimiter = createLoginRateLimiter({ max: 5, windowMs: 60_000 });

const PORT = process.env.PORT || 4570;
const HOST = process.env.HOST || '0.0.0.0';


const ERROR_PATTERNS = [
  /error:/i,
  /ECONNREFUSED/,
  /TypeError/,
  /SyntaxError/,
  /ReferenceError/,
  /UnhandledPromise/,
  /ENOENT/,
  /ETIMEDOUT/,
  /EADDRINUSE/,
  /failed to compile/i,
  /Build error/i,
  /Module not found/i,
  /Cannot find module/i,
  /Unhandled rejection/i,
  /Application error/i,
];

const IGNORE_PATTERNS = [
  /^\s*$/,
  /Compiling/,
  /[\u2713\u25b6\u25cf]/,
  /^\s+at\s/,
  /^\s*\(http/,
];


let apps = [];
const procState = {};
const childProcs = {};
const polls = {};
const busy = new Set();
const RECONCILE_MS = 10000;
const missedChecks = {};

const ENV_FILES = ['.env', '.env.local', '.env.production', '.env.development'];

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

const PIDS_DIR = path.join(__dirname, '.satellite-pids');

function savePid(id, pid) {
  try {
    fs.mkdirSync(PIDS_DIR, { recursive: true });
    fs.writeFileSync(path.join(PIDS_DIR, `${id}.pid`), String(pid), 'utf8');
  } catch { }
}

function loadPid(id) {
  try {
    const raw = fs.readFileSync(path.join(PIDS_DIR, `${id}.pid`), 'utf8').trim();
    return parseInt(raw, 10) || null;
  } catch { return null; }
}

function clearPid(id) {
  try { fs.unlinkSync(path.join(PIDS_DIR, `${id}.pid`)); } catch { }
}

function isProcessAlive(pid) {
  try { process.kill(pid, 0); return true; } catch { return false; }
}

function isPortInUse(port) {
  return new Promise((resolve) => {
    const s = new net.Socket();
    s.setTimeout(500);
    s.on('connect', () => { s.destroy(); resolve(true); });
    s.on('error', () => resolve(false));
    s.on('timeout', () => { s.destroy(); resolve(false); });
    try { s.connect(port, '127.0.0.1'); } catch { resolve(false); }
  });
}

function getPidFromPort(port) {
  return new Promise((resolve) => {
    const cmd = process.platform === 'win32'
      ? `netstat -ano | findstr :${port}`
      : `lsof -ti :${port} -sTCP:LISTEN`;
    exec(cmd, { shell: true }, (err, stdout) => {
      if (err || !stdout.trim()) return resolve(null);
      if (process.platform === 'win32') {
        for (const line of stdout.split('\n')) {
          const cols = line.trim().split(/\s+/);
          if (cols.length >= 5 && cols[3] === 'LISTENING' && cols[1].endsWith(`:${port}`)) {
            const pid = parseInt(cols[4], 10);
            if (pid) return resolve(pid);
          }
        }
        return resolve(null);
      }
      resolve(parseInt(stdout.trim().split('\n')[0], 10) || null);
    });
  });
}

function parseEnvFile(filePath) {
  const vars = {};
  try {
    const lines = fs.readFileSync(filePath, 'utf8').split(/\r?\n/);
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      const eqIdx = trimmed.indexOf('=');
      if (eqIdx === -1) continue;
      const key = trimmed.slice(0, eqIdx).trim();
      let val = trimmed.slice(eqIdx + 1).trim();

      if ((val.startsWith('"') && val.endsWith('"')) ||
        (val.startsWith("'") && val.endsWith("'"))) {
        val = val.slice(1, -1);
      }
      vars[key] = val;
    }
  } catch { /* file not accessible */ }
  return vars;
}


function parseConnectionString(url) {
  if (!url) return null;

  if (/^file:|\.db$|\.sqlite$/i.test(url)) {
    const fileName = path.basename(url.replace(/^file:/, ''));
    return { type: 'SQLite', name: fileName };
  }

  try {
    const parsed = new URL(url);
    const protocol = parsed.protocol.replace(':', '').toLowerCase();
    const dbName = parsed.pathname.replace(/^\//, '').split('?')[0] || 'Unknown';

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


function detectDatabase(appPath) {
  const envVars = {};

  for (const file of ENV_FILES) {
    const full = path.join(appPath, file);
    Object.assign(envVars, parseEnvFile(full));
  }

  for (const varName of DB_VARS) {
    const val = envVars[varName];
    if (val) {
      const result = parseConnectionString(val);
      if (result) return result;
    }
  }

  return { type: 'Unknown', name: 'No detectada' };
}

const SQL_EDITOR_DB_VARS = ['DIRECT_URL', 'DATABASE_URL_NON_POOLING', ...DB_VARS];

function getPostgresUrl(appPath) {
  const envVars = {};
  for (const file of ENV_FILES) {
    Object.assign(envVars, parseEnvFile(path.join(appPath, file)));
  }
  for (const varName of SQL_EDITOR_DB_VARS) {
    const val = envVars[varName];
    if (val && parseConnectionString(val)?.type === 'PostgreSQL') return val;
  }
  return null;
}


async function loadApps() {
  apps = await db.getApps();
}

function broadcast(data) {
  const msg = JSON.stringify(data);
  wss.clients.forEach(ws => {
    if (ws.readyState === WebSocket.OPEN) ws.send(msg);
  });
}


function getState(id) {
  return procState[id] || { status: 'stopped', pid: null, startTime: null, errorCount: 0, errors: [] };
}

function setState(id, patch) {
  procState[id] = { ...getState(id), ...patch };
}

function isErrorLine(line) {
  if (IGNORE_PATTERNS.some(p => p.test(line))) return false;
  return ERROR_PATTERNS.some(p => p.test(line));
}

function pushError(id, line) {
  const st = getState(id);
  const error = { ts: new Date().toISOString(), line: line.trim() };
  const errors = [...(st.errors || []), error].slice(-100);
  setState(id, { errorCount: (st.errorCount || 0) + 1, errors });
  broadcast({ type: 'error', id, error });
}

function clearPoll(key) {
  if (polls[key]) { clearInterval(polls[key]); delete polls[key]; }
}

function startHealthPoll(id, port) {
  clearPoll(id);
  let attempts = 0;
  const MAX = 80;

  polls[id] = setInterval(() => {
    attempts++;
    const st = getState(id);
    if (st.status === 'stopped' || st.status === 'error') { clearPoll(id); return; }
    if (attempts > MAX) { clearPoll(id); return; }

    const socket = new net.Socket();
    socket.setTimeout(2000);
    socket.on('connect', () => {
      socket.destroy();
      const current = getState(id);
      if (current.status === 'starting') {
        setState(id, { status: 'running' });
        broadcast({ type: 'status', id, status: 'running' });
        clearPoll(id);
      }
    });
    socket.on('error', () => socket.destroy());
    socket.on('timeout', () => socket.destroy());
    try { socket.connect(port, '127.0.0.1'); } catch { }
  }, 5000);
}

async function adoptRunning(appData) {
  let pid = loadPid(appData.id);
  if (!pid || !isProcessAlive(pid)) pid = await getPidFromPort(appData.port);

  if (pid) {
    if (!childProcs[appData.id]) childProcs[appData.id] = { pid };
    savePid(appData.id, pid);
  }
  const st = getState(appData.id);
  setState(appData.id, { status: 'running', pid: pid || null, startTime: st.startTime || null });
  missedChecks[appData.id] = 0;
  broadcast({ type: 'status', id: appData.id, status: 'running' });
  return pid;
}

async function reconcileAll() {
  for (const appData of apps) {
    const { id } = appData;
    if (busy.has(id)) continue;
    const st = getState(id);
    if (st.status === 'starting') continue;

    const inUse = await isPortInUse(appData.port);
    if (inUse && st.status !== 'running') {
      const pid = await adoptRunning(appData);
      console.log(`    ↩  ${appData.name} detectada en el puerto ${appData.port} (PID ${pid || 'desconocido'})`);
    } else if (!inUse && st.status === 'running') {
      missedChecks[id] = (missedChecks[id] || 0) + 1;
      if (missedChecks[id] >= 2 && !childProcs[id]?.kill) {
        missedChecks[id] = 0;
        delete childProcs[id];
        clearPid(id);
        setState(id, { status: 'stopped', pid: null });
        broadcast({ type: 'status', id, status: 'stopped' });
      }
    } else {
      missedChecks[id] = 0;
    }
  }
}

function waitForPortFree(port, timeoutMs) {
  return new Promise((resolve) => {
    const started = Date.now();
    const tick = async () => {
      if (!(await isPortInUse(port))) return resolve(true);
      if (Date.now() - started > timeoutMs) return resolve(false);
      setTimeout(tick, 500);
    };
    tick();
  });
}

function killTree(pid) {
  return new Promise((resolve) => {
    treeKill(pid, 'SIGTERM', (err) => {
      if (!err) return resolve();
      treeKill(pid, 'SIGKILL', () => resolve());
    });
  });
}


async function startApp(id) {
  const appData = apps.find(a => a.id === id);
  if (!appData) return { success: false, message: 'App no encontrada' };

  const st = getState(id);
  if (st.status === 'running' || st.status === 'starting') {
    return { success: false, message: 'La app ya está corriendo' };
  }

  if (await isPortInUse(appData.port)) {
    const pid = await adoptRunning(appData);
    return {
      success: true,
      adopted: true,
      message: `Ya había un proceso escuchando en el puerto ${appData.port} (PID ${pid || 'desconocido'}). Se marcó como corriendo; detenla para reiniciarla.`,
    };
  }

  const cmd = appData.packageManager === 'pnpm' ? 'pnpm' : 'npm';

  setState(id, { status: 'starting', startTime: Date.now(), errorCount: 0, errors: [] });
  broadcast({ type: 'status', id, status: 'starting' });

  const childEnv = { ...process.env };
  for (const file of ENV_FILES) {
    const full = path.join(appData.path, file);
    const appVars = parseEnvFile(full);
    Object.assign(childEnv, appVars);
  }

  let proc;
  try {
    proc = spawn(cmd, ['run', 'serve'], {
      cwd: appData.path,
      env: childEnv,
      shell: true,
      windowsHide: true,
    });
  } catch (err) {
    setState(id, { status: 'error', pid: null });
    broadcast({ type: 'status', id, status: 'error' });
    pushError(id, err.message);
    return { success: false, message: err.message };
  }

  childProcs[id] = proc;
  setState(id, { pid: proc.pid });
  savePid(id, proc.pid);

  const handleOutput = (data) => {
    const lines = data.toString().split('\n');
    lines.forEach(line => {
      if (!line.trim()) return;
      if (/Ready in|ready - started|started server on/i.test(line)) {
        const current = getState(id);
        if (current.status === 'starting') {
          setState(id, { status: 'running' });
          broadcast({ type: 'status', id, status: 'running' });
          clearPoll(id);
        }
      }
      if (isErrorLine(line)) pushError(id, line);
    });
  };

  proc.stdout.on('data', handleOutput);
  proc.stderr.on('data', handleOutput);

  proc.on('close', (code) => {
    if (childProcs[id] !== proc) return; 
    clearPid(id);
    const current = getState(id);
    if (current.status !== 'stopped') {
      const newStatus = (code === 0 || code === null) ? 'stopped' : 'error';
      setState(id, { status: newStatus, pid: null });
      broadcast({ type: 'status', id, status: newStatus });
      if (newStatus === 'error') {
        pushError(id, `Proceso terminó inesperadamente (código ${code})`);
      }
    }
    delete childProcs[id];
    clearPoll(id);
  });

  proc.on('error', (err) => {
    if (childProcs[id] !== proc) return;
    setState(id, { status: 'error', pid: null });
    broadcast({ type: 'status', id, status: 'error' });
    pushError(id, err.message);
    delete childProcs[id];
    clearPoll(id);
  });

  startHealthPoll(id, appData.port);
  return { success: true };
}

async function stopApp(id) {
  const appData = apps.find(a => a.id === id);
  if (!appData) return { success: false, message: 'App no encontrada' };

  busy.add(id);
  try {
    clearPoll(id);

    const proc = childProcs[id];
    delete childProcs[id];
    if (proc && proc.pid) await killTree(proc.pid);

    for (let i = 0; i < 3 && await isPortInUse(appData.port); i++) {
      const pid = await getPidFromPort(appData.port);
      if (pid) await killTree(pid);
      if (await waitForPortFree(appData.port, 4000)) break;
    }
    clearPid(id);

    if (await isPortInUse(appData.port)) {
      const pid = await getPidFromPort(appData.port);
      setState(id, { status: 'running', pid: pid || null });
      broadcast({ type: 'status', id, status: 'running' });
      return {
        success: false,
        message: `No se pudo liberar el puerto ${appData.port} (PID ${pid || 'desconocido'}). Puede requerir permisos de administrador.`,
      };
    }

    setState(id, { status: 'stopped', pid: null });
    broadcast({ type: 'status', id, status: 'stopped' });
    return { success: true };
  } finally {
    busy.delete(id);
  }
}

app.use(express.json());

app.use(sessionMiddleware);

app.use(express.static(path.join(__dirname, 'public'), { index: false }));
app.use('/assets', express.static(path.join(__dirname, 'assets')));

function requireAuth(req, res, next) {
  if (req.session && req.session.userId) return next();
  res.status(401).json({ success: false, message: 'No autenticado' });
}


app.post('/api/auth/login', loginRateLimiter.middleware, async (req, res) => {
  const { email, password } = req.body || {};
  if (!email || !password) {
    return res.status(400).json({ success: false, message: 'Credenciales requeridas' });
  }
  const user = await db.getUserByEmail(email.toLowerCase().trim());
  if (!user) {
    return res.status(401).json({ success: false, message: 'Credenciales incorrectas' });
  }
  const valid = await db.verifyPassword(password, user.password_hash);
  if (!valid) {
    return res.status(401).json({ success: false, message: 'Credenciales incorrectas' });
  }
  req.session.userId = user.id;
  req.session.userEmail = user.email;
  res.json({ success: true, email: user.email });
});

app.post('/api/auth/logout', (req, res) => {
  const sid = req.sessionID;
  req.session.destroy(() => {
    closeSessionSockets(sid);
    res.json({ success: true });
  });
});

app.get('/api/auth/me', (req, res) => {
  if (req.session && req.session.userId) {
    return res.json({ authenticated: true, email: req.session.userEmail });
  }
  res.json({ authenticated: false });
});


app.get('/api/apps', requireAuth, (req, res) => {
  res.json(apps.map(a => ({ ...a, state: getState(a.id) })));
});

app.post('/api/apps', requireAuth, async (req, res) => {
  const { name, path: appPath, port, packageManager } = req.body;
  if (!name || !appPath || !port || !packageManager) {
    return res.status(400).json({ success: false, message: 'Faltan campos requeridos' });
  }
  const id = name.toLowerCase().replace(/\s+/g, '-').replace(/[^a-z0-9-]/g, '');
  const portNum = parseInt(port);

  if (await db.idExists(id)) {
    return res.status(400).json({ success: false, message: 'Ya existe una app con ese nombre' });
  }
  if (await db.portExists(portNum)) {
    return res.status(400).json({ success: false, message: `El puerto ${portNum} ya está en uso` });
  }


  const database = detectDatabase(appPath);

  const newApp = { id, name, path: appPath, port: portNum, packageManager, database };
  await db.upsertApp(newApp);
  apps.push(newApp);
  broadcast({ type: 'apps', apps: apps.map(a => ({ ...a, state: getState(a.id) })) });
  res.json({ success: true, app: newApp });
});

app.put('/api/apps/:id', requireAuth, async (req, res) => {
  const { id } = req.params;
  const { name, path: appPath, port, packageManager } = req.body;
  const appData = apps.find(a => a.id === id);
  if (!appData) return res.status(404).json({ success: false, message: 'App no encontrada' });

  const st = getState(id);
  if (st.status !== 'stopped') {
    return res.status(400).json({ success: false, message: 'Detén la app antes de editar sus datos' });
  }

  const portNum = port ? parseInt(port) : appData.port;
  if (portNum !== appData.port && await db.portExists(portNum, id)) {
    return res.status(400).json({ success: false, message: `El puerto ${portNum} ya está en uso` });
  }

  const updatedName = name?.trim() || appData.name;
  const updatedPath = appPath?.trim() || appData.path;
  const updatedPm = packageManager || appData.packageManager;

  const database = detectDatabase(updatedPath);

  await db.updateAppDetails(id, {
    name: updatedName,
    path: updatedPath,
    port: portNum,
    packageManager: updatedPm
  });
  await db.updateAppDB(id, database.type, database.name);

  appData.name = updatedName;
  appData.path = updatedPath;
  appData.port = portNum;
  appData.packageManager = updatedPm;
  appData.database = database;

  broadcast({ type: 'apps', apps: apps.map(a => ({ ...a, state: getState(a.id) })) });
  res.json({ success: true, app: appData });
});

app.delete('/api/apps/:id', requireAuth, async (req, res) => {
  const { id } = req.params;
  const st = getState(id);
  if (st.status !== 'stopped') {
    return res.status(400).json({ success: false, message: 'Detén la app antes de eliminarla' });
  }
  await db.deleteApp(id);
  apps = apps.filter(a => a.id !== id);
  delete procState[id];
  broadcast({ type: 'apps', apps: apps.map(a => ({ ...a, state: getState(a.id) })) });
  res.json({ success: true });
});

app.post('/api/apps/:id/start', requireAuth, async (req, res) => {
  const result = await startApp(req.params.id);
  res.status(result.success ? 200 : 400).json(result);
});

app.post('/api/apps/:id/stop', requireAuth, async (req, res) => {
  const result = await stopApp(req.params.id);
  res.status(result.success ? 200 : 400).json(result);
});

app.post('/api/apps/:id/restart', requireAuth, async (req, res) => {
  const { id } = req.params;
  const stopped = await stopApp(id);
  if (!stopped.success) return res.status(400).json(stopped);
  const result = await startApp(id);
  res.status(result.success ? 200 : 400).json(result);
});

app.post('/api/apps/:id/update', requireAuth, (req, res) => {
  const { id } = req.params;
  const appData = apps.find(a => a.id === id);
  if (!appData) return res.status(404).json({ success: false, message: 'App no encontrada' });

  const st = getState(id);
  if (st.status !== 'stopped') {
    return res.status(403).json({
      success: false,
      message: 'La app debe estar detenida para actualizar',
    });
  }

  broadcast({ type: 'update', id, status: 'pulling' });

  exec('git pull origin main', { cwd: appData.path, timeout: 60000 }, async (error, stdout, stderr) => {
    if (error) {
      const output = stderr?.trim() || error.message;
      broadcast({ type: 'update', id, status: 'error', output });
      return res.json({ success: false, output });
    }
    const output = stdout?.trim() || 'Already up to date.';


    const database = detectDatabase(appData.path);
    appData.database = database;
    await db.updateAppDB(id, database.type, database.name);
    broadcast({ type: 'db_update', id, database });

    broadcast({ type: 'update', id, status: 'success', output });
    res.json({ success: true, output });
  });
});

app.post('/api/apps/:id/refresh-db', requireAuth, async (req, res) => {
  const { id } = req.params;
  const appData = apps.find(a => a.id === id);
  if (!appData) return res.status(404).json({ success: false, message: 'App no encontrada' });

  const database = detectDatabase(appData.path);
  appData.database = database;
  await db.updateAppDB(id, database.type, database.name);
  broadcast({ type: 'db_update', id, database });
  res.json({ success: true, database });
});

app.get('/api/apps/:id/errors', requireAuth, (req, res) => {
  res.json({ errors: getState(req.params.id).errors || [] });
});


function resolveSqlTarget(req, res) {
  const appData = apps.find(a => a.id === req.params.id);
  if (!appData) {
    res.status(404).json({ success: false, message: 'App no encontrada' });
    return null;
  }
  const url = getPostgresUrl(appData.path);
  if (!url) {
    res.status(400).json({
      success: false,
      message: 'Esta app no tiene una base de datos PostgreSQL detectada. Por ahora el editor solo soporta PostgreSQL.',
    });
    return null;
  }
  return { appData, url, dbName: parseConnectionString(url)?.name || null };
}

function auditOwner(req) {
  return { userId: req.session.userId, userEmail: req.session.userEmail };
}

app.get('/api/sql/:id/schema', requireAuth, async (req, res) => {
  const target = resolveSqlTarget(req, res);
  if (!target) return;
  try {
    const tables = await sqlEditor.getSchema(target.url);
    res.json({ success: true, dbName: target.dbName, tables });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

app.post('/api/sql/:id/execute', requireAuth, async (req, res) => {
  const target = resolveSqlTarget(req, res);
  if (!target) return;

  const { sql, mode, confirmDangerous } = req.body || {};
  if (!sql || !sql.trim()) {
    return res.status(400).json({ success: false, message: 'La consulta está vacía' });
  }
  if (!['read', 'write'].includes(mode)) {
    return res.status(400).json({ success: false, message: 'Modo inválido' });
  }

  const analysis = sqlEditor.analyze(sql);
  if (analysis.blocked.length) {
    return res.status(400).json({
      success: false,
      message: `No se permiten instrucciones de control de transacción (${analysis.blocked.join(', ')}). Satellite maneja la transacción por ti.`,
    });
  }
  if (mode === 'write' && analysis.dangerous.length && confirmDangerous !== target.dbName) {
    return res.status(409).json({
      success: false,
      needsConfirmation: true,
      dangerous: analysis.dangerous,
      dbName: target.dbName,
      message: `La consulta contiene operaciones peligrosas: ${analysis.dangerous.join(', ')}`,
    });
  }

  const owner = auditOwner(req);
  const auditBase = { ...owner, appId: target.appData.id, dbName: target.dbName, mode, sql };
  const started = Date.now();

  try {
    if (mode === 'read') {
      const results = await sqlEditor.runRead(target.url, sql);
      const durationMs = Date.now() - started;
      await db.insertSqlAudit({ ...auditBase, status: 'ok', rowsAffected: 0, durationMs });
      return res.json({ success: true, mode, durationMs, results });
    }

    const tx = await sqlEditor.runWrite(target.url, sql, owner, (expired) => {
      db.updateSqlAuditStatus(expired.id, 'expired').catch(() => { });
    });
    const durationMs = Date.now() - started;
    const rowsAffected = sqlEditor.affectedRows(tx.results);
    await db.insertSqlAudit({ ...auditBase, status: 'pending', rowsAffected, durationMs, txId: tx.txId });
    res.json({
      success: true,
      mode,
      durationMs,
      results: tx.results,
      rowsAffected,
      txId: tx.txId,
      expiresAt: tx.expiresAt,
    });
  } catch (err) {
    const durationMs = Date.now() - started;
    await db.insertSqlAudit({ ...auditBase, status: 'error', error: err.message, durationMs }).catch(() => { });
    res.status(400).json({ success: false, message: err.message, position: err.position || null });
  }
});

app.post('/api/sql/tx/:txId/:action', requireAuth, async (req, res) => {
  const { txId, action } = req.params;
  if (!['commit', 'rollback'].includes(action)) {
    return res.status(400).json({ success: false, message: 'Acción inválida' });
  }
  const tx = sqlEditor.getPendingTx(txId);
  if (!tx || tx.owner.userId !== req.session.userId) {
    return res.status(404).json({
      success: false,
      message: 'La transacción ya no existe (pudo haber expirado y revertirse automáticamente)',
    });
  }
  try {
    await sqlEditor.finishTx(txId, action);
    await db.updateSqlAuditStatus(txId, action === 'commit' ? 'committed' : 'rolled_back');
    res.json({ success: true, action });
  } catch (err) {
    await db.updateSqlAuditStatus(txId, 'error').catch(() => { });
    res.status(500).json({ success: false, message: err.message });
  }
});

app.get('/api/sql/audit', requireAuth, async (req, res) => {
  try {
    const entries = await db.getSqlAudit({ appId: req.query.appId, limit: req.query.limit });
    res.json({ success: true, entries });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});


app.get(['/login', '/login/'], (req, res) => {
  if (req.session && req.session.userId) {
    return res.redirect('/');
  }
  res.sendFile(path.join(__dirname, 'public', 'login.html'));
});


app.get('/', (req, res) => {
  if (!req.session || !req.session.userId) {
    return res.redirect('/login');
  }
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

app.get('*', (req, res) => {
  if (req.path.startsWith('/api/')) return res.status(404).json({ message: 'Not found' });
  if (!req.session || !req.session.userId) {
    return res.redirect('/login');
  }
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});


wss.on('connection', (ws) => {
  ws.send(JSON.stringify({
    type: 'init',
    apps: apps.map(a => ({ ...a, state: getState(a.id) })),
  }));
});


async function bootstrap() {
  try {
    console.log('\n  Satellite — iniciando...');
    console.log('  Conectando a PostgreSQL...');
    await db.initDB();
    console.log('  Base de datos lista.');

    await loadApps();
    console.log(`  ${apps.length} app(s) cargadas.`);


    for (const appData of apps) {
      const database = detectDatabase(appData.path);
      if (database.type !== appData.database?.type || database.name !== appData.database?.name) {
        appData.database = database;
        await db.updateAppDB(appData.id, database.type, database.name);
      }
    }


    console.log('  Verificando apps en ejecución...');
    await reconcileAll();
    setInterval(() => { reconcileAll().catch(() => { }); }, RECONCILE_MS);

    server.listen(PORT, HOST, () => {
      console.log(`\n  🛰️  Satellite corriendo en:`);
      console.log(`     Local:   \x1b[36mhttp://localhost:${PORT}\x1b[0m`);
      console.log(`     Red:     \x1b[36mhttp://10.33.31.90:${PORT}\x1b[0m\n`);
    });
  } catch (err) {
    console.error('\n  [ERROR] No se pudo iniciar Satellite:', err.message);
    console.error('  Verifica que PostgreSQL esté disponible y DATABASE_URL sea correcta.\n');
    process.exit(1);
  }
}

bootstrap();
