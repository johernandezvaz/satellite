'use strict';

const dotenvResult = require('dotenv').config();
// Claves definidas en el .env de Satellite: no deben llegar a los procesos hijos.
const SATELLITE_ENV_KEYS = Object.keys(dotenvResult.parsed || {});

const express = require('express');
const http = require('http');
const WebSocket = require('ws');
const { execFile } = require('child_process');
const fs = require('fs');
const path = require('path');
const session = require('express-session');
const db = require('./db');
const sqlEditor = require('./sql-editor');
const { requireSessionSecret } = require('./lib/config');
const { createLoginRateLimiter } = require('./lib/login-rate-limit');
const { createAuthenticatedWss } = require('./lib/ws-auth');
const { buildChildEnv, serviceEnvFiles } = require('./lib/env');
const { createEnvRoutes } = require('./lib/env-routes');
const { createBackupStore } = require('./lib/env-store');
const { detectServiceDatabase, getPostgresUrl, parseConnectionString } = require('./lib/detect-db');
const { validateAppInput, normalizeLegacyBody, resolveCwdInside, aggregateStatus, sortForStart, SATELLITE_PORT } = require('./lib/stacks');
const { runStep, runSteps } = require('./lib/steps');
const { getRunner, RUNNERS } = require('./lib/runners');
const { createLifecycle, isPortInUse } = require('./lib/lifecycle');
const { detectProject, suggestPorts } = require('./lib/detect-project');
const { createGrouper } = require('./lib/log-classifier');
const { createShellConsole, CONSOLE_PATH } = require('./lib/shell-console');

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

const { wss, extraWss: consoleWss, closeSession: closeSessionSockets } = createAuthenticatedWss(server, sessionMiddleware, {
  path: CONSOLE_PATH,
  allow: req => shellConsole.allowUpgrade(req),
  maxPayload: 1024 * 1024,
});
const loginRateLimiter = createLoginRateLimiter({ max: 5, windowMs: 60_000 });

const PORT = process.env.PORT || 4570;
const HOST = process.env.HOST || '0.0.0.0';


const PIDS_DIR = path.join(__dirname, '.satellite-pids');
const RECONCILE_MS = 10000;
const RESTART_DELAY_MS = 2500;

let apps = [];

function broadcast(data) {
  const msg = JSON.stringify(data);
  wss.clients.forEach(ws => {
    if (ws.readyState === WebSocket.OPEN) ws.send(msg);
  });
}

async function loadApps() {
  apps = await db.getApps();
}

function findApp(id) {
  return apps.find(a => a.id === id);
}

function resolveServiceCwd(appData, service) {
  return resolveCwdInside(appData.path, service.cwd) || path.resolve(appData.path);
}

function makeRunnerCtx() {
  return {
    platform: process.platform,
    env: process.env,
    execPath: process.execPath,
    resolveCwd: resolveServiceCwd,
    // Entorno del hijo: process.env sin las claves del .env de Satellite + extra (PORT...).
    // Next.js lee sus propios .env; a Python se le inyectan los suyos (ver lib/env.js).
    buildEnv: (appData, service, extra = {}) => buildChildEnv({
      baseEnv: process.env,
      satelliteKeys: SATELLITE_ENV_KEYS,
      dir: resolveServiceCwd(appData, service),
      files: serviceEnvFiles(service).injected ? serviceEnvFiles(service).files : [],
      extra: { PORT: String(service.port), ...extra },
    }),
  };
}

const serviceKey = (appId, role) => `${appId}.${role}`;

function unitsOf(appData) {
  return sortForStart(appData.services).map(service => ({ key: serviceKey(appData.id, service.role), service }));
}

function serviceState(appData, service) {
  return lifecycle.getState(serviceKey(appData.id, service.role));
}

function appState(appData) {
  const states = appData.services.map(s => serviceState(appData, s));
  const running = states.filter(s => s.status === 'running' && s.startTime).map(s => s.startTime);
  return {
    status: aggregateStatus(states.map(s => s.status)),
    errorCount: states.reduce((n, s) => n + (s.errorCount || 0), 0),
    startTime: running.length ? Math.min(...running) : null,
  };
}

function serviceNotices(appData, service) {
  try {
    const runner = getRunner(service.kind);
    return runner.notices ? runner.notices(service, appData, makeRunnerCtx()) : [];
  } catch { return []; }
}

function publicApp(appData) {
  const services = appData.services.map(s => {
    const { errors, ...state } = serviceState(appData, s);
    return { ...s, label: RUNNERS[s.kind]?.label || s.kind, notices: serviceNotices(appData, s), state };
  });
  const web = appData.services.find(s => s.role === 'web') || appData.services[0];
  // El editor SQL usa la primera BD PostgreSQL (api primero), igual que resolveSqlTarget.
  const pg = sortForStart(appData.services).find(s => s.database?.type === 'PostgreSQL');
  return {
    id: appData.id,
    name: appData.name,
    path: appData.path,
    stack: appData.stack,
    services,
    state: appState(appData),
    // Compatibilidad con clientes anteriores (servicio principal).
    port: web?.port ?? null,
    packageManager: web?.packageManager ?? null,
    database: (pg || web)?.database ?? null,
  };
}

function publicApps() {
  return apps.map(publicApp);
}

const lastAppStatus = {};
function emitAppStatus(appData) {
  const status = appState(appData).status;
  if (lastAppStatus[appData.id] === status) return;
  lastAppStatus[appData.id] = status;
  broadcast({ type: 'app_status', id: appData.id, status });
}

const lifecycle = createLifecycle({
  pidsDir: PIDS_DIR,
  unitsOf,
  getRunner,
  createGrouper,
  makeCtx: makeRunnerCtx,
  hooks: {
    onStatus: (appData, service, status) => {
      broadcast({ type: 'status', id: appData.id, service: service.role, status });
      emitAppStatus(appData);
    },
    onError: (appData, service, error) => broadcast({ type: 'error', id: appData.id, service: service.role, error }),
  },
});

// Consola web (lib/shell-console.js). node-pty es nativo: solo se carga si la función está habilitada.
function loadPty() {
  if (process.env.SATELLITE_SHELL !== '1') return null;
  try { return require('node-pty'); } catch (err) {
    console.error(`  [consola] No disponible, no se pudo cargar node-pty: ${err.message}`);
    return null;
  }
}
const pty = loadPty();
const shellConsole = createShellConsole({
  available: Boolean(pty),
  spawn: (...args) => pty.spawn(...args),
  db,
  findApp,
  resolveServiceCwd,
  buildEnv: () => buildChildEnv({
    baseEnv: process.env,
    satelliteKeys: [...SATELLITE_ENV_KEYS, 'DATABASE_URL', 'SESSION_SECRET'],
  }),
  defaultCwd: path.dirname(__dirname), // donde está Satellite, junto a los demás repos
  broadcast,
});
consoleWss.on('connection', shellConsole.onConnection);

async function reconcileAll() {
  for (const appData of apps) {
    for (const unit of unitsOf(appData)) {
      const r = await lifecycle.reconcileUnit(appData, unit);
      if (r?.adopted) {
        console.log(`    ↩  ${appData.name} [${unit.service.role}] detectada en el puerto ${unit.service.port} (PID ${r.pid || 'desconocido'})`);
      }
    }
  }
}

/** Unidades a operar: todas o solo la del rol pedido. Devuelve { units } o { error }. */
function selectUnits(appData, role) {
  const units = unitsOf(appData);
  if (role === undefined || role === null || role === '') return { units };
  const unit = units.find(u => u.service.role === role);
  if (!unit) return { error: `La app no tiene el servicio "${role}" (servicios: ${units.map(u => u.service.role).join(', ')})` };
  return { units: [unit] };
}

function combineResults(results) {
  const entries = Object.entries(results);
  const failed = entries.filter(([, r]) => !r.success);
  const msgs = entries.filter(([, r]) => r.message).map(([role, r]) => `${role}: ${r.message}`);
  return {
    success: failed.length === 0,
    results,
    adopted: entries.some(([, r]) => r.adopted) || undefined,
    message: msgs.length ? msgs.join(' | ') : undefined,
  };
}

// Arranca api y luego web. Si api falla, web se arranca igual; el estado lo refleja.
async function startApp(id, role) {
  const appData = findApp(id);
  if (!appData) return { success: false, status: 404, message: 'App no encontrada' };
  const sel = selectUnits(appData, role);
  if (sel.error) return { success: false, message: sel.error };

  const pending = sel.units.filter(u => !['running', 'starting'].includes(lifecycle.getState(u.key).status));
  if (!pending.length) {
    return { success: false, message: role ? `El servicio ${role} ya está corriendo` : 'La app ya está corriendo' };
  }
  const results = {};
  for (const unit of pending) results[unit.service.role] = await lifecycle.startUnit(appData, unit);
  return combineResults(results);
}

async function stopApp(id, role) {
  const appData = findApp(id);
  if (!appData) return { success: false, status: 404, message: 'App no encontrada' };
  const sel = selectUnits(appData, role);
  if (sel.error) return { success: false, message: sel.error };
  const results = {};
  for (const unit of [...sel.units].reverse()) results[unit.service.role] = await lifecycle.stopUnit(appData, unit);
  return combineResults(results);
}

async function restartApp(id, role) {
  const stopped = await stopApp(id, role);
  if (!stopped.success) return stopped;
  await new Promise(r => setTimeout(r, RESTART_DELAY_MS));
  return startApp(id, role);
}

function detectServiceDb(appData, service) {
  return detectServiceDatabase(resolveServiceCwd(appData, service), service.kind, service.envFiles);
}

async function refreshDatabases(appData) {
  const out = {};
  for (const service of appData.services) {
    const database = detectServiceDb(appData, service);
    out[service.role] = database;
    if (database.type !== service.database?.type || database.name !== service.database?.name) {
      service.database = database;
      await db.updateServiceDB(appData.id, service.role, database.type, database.name);
    }
    broadcast({ type: 'db_update', id: appData.id, service: service.role, database });
  }
  return out;
}

// Los PID de antes de los servicios se guardaban como <id>.pid: pasan a <id>.web.pid.
function migratePidFiles() {
  for (const appData of apps) {
    const oldFile = path.join(PIDS_DIR, `${appData.id}.pid`);
    const web = appData.services.find(s => s.role === 'web');
    if (!web || !fs.existsSync(oldFile)) continue;
    try { fs.renameSync(oldFile, path.join(PIDS_DIR, `${serviceKey(appData.id, 'web')}.pid`)); } catch { }
  }
}

app.use(express.json());

app.use(sessionMiddleware);

app.use(express.static(path.join(__dirname, 'public'), { index: false }));
// Fuentes y CodeMirror locales (sin CDN). No piden sesión: el login también los usa.
for (const [route, dir] of [
  ['inter', '@fontsource/inter/files'],
  ['instrument-serif', '@fontsource/instrument-serif/files'],
  ['jetbrains-mono', '@fontsource/jetbrains-mono/files'],
  ['codemirror', 'codemirror'],
  ['xterm', '@xterm/xterm'],
  ['xterm-fit', '@xterm/addon-fit'],
]) {
  app.use(`/vendor/${route}`, express.static(path.join(__dirname, 'node_modules', dir), { index: false }));
}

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
  shellConsole.sessionClosed(sid).catch(err => console.error('[consola]', err.message));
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


// Editor de archivos .env (lib/env-routes.js).
createEnvRoutes({
  app,
  requireAuth,
  rateLimiter: loginRateLimiter,
  db,
  findApp,
  resolveServiceCwd,
  serviceStatus: (appData, role) => {
    const service = appData.services.find(s => s.role === role);
    return service ? serviceState(appData, service).status : 'stopped';
  },
  broadcast,
  refreshDatabases,
  backups: createBackupStore(path.join(__dirname, '.satellite-env-backups')),
});

shellConsole.routes(app, { requireAuth, rateLimiter: loginRateLimiter });

app.get('/api/apps', requireAuth, (req, res) => {
  res.json(publicApps());
});

function broadcastApps() {
  broadcast({ type: 'apps', apps: publicApps() });
}

function slugify(name) {
  return name.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '')
    .replace(/\s+/g, '-').replace(/[^a-z0-9-]/g, '').replace(/-+/g, '-').replace(/^-|-$/g, '');
}

/** Valida puertos contra los servicios de las demás apps. Devuelve mensaje de error o null. */
async function checkPortsFree(services, excludeAppId) {
  const used = await db.portsInUse(excludeAppId);
  const clash = services.find(s => used.has(s.port));
  return clash ? `El puerto ${clash.port} ya está en uso por otro servicio` : null;
}

function isUniqueViolation(err) {
  return err && err.code === '23505';
}

function withDetectedDatabases(value) {
  return {
    ...value,
    services: value.services.map(s => ({ ...s, database: detectServiceDb(value, s) })),
  };
}

// Sugerencia de stack/servicios para el formulario. No ejecuta código del proyecto.
// Debe ir antes de las rutas /api/apps/:id.
app.post('/api/apps/detect', requireAuth, async (req, res) => {
  const root = typeof req.body?.path === 'string' ? req.body.path.trim() : '';
  if (!root || !path.isAbsolute(root)) {
    return res.status(400).json({ success: false, message: 'Indica una ruta absoluta' });
  }
  if (!fs.existsSync(root) || !fs.statSync(root).isDirectory()) {
    return res.status(400).json({ success: false, message: `La ruta no existe o no es una carpeta: ${root}` });
  }
  const result = detectProject(root);
  const used = await db.portsInUse();
  const reserved = [SATELLITE_PORT, Number(PORT)];
  for (const svc of result.services) {
    // Siguiente puerto libre: no registrado y sin nadie escuchando.
    for (;;) {
      const [port] = suggestPorts(1, used, { reserved });
      used.add(port);
      if (!(await isPortInUse(port))) { svc.port = port; break; }
    }
  }
  res.json({ success: true, ...result });
});

app.post('/api/apps', requireAuth, async (req, res) => {
  const v = validateAppInput(req.body, { satellitePort: Number(PORT) });
  if (!v.ok) return res.status(400).json({ success: false, message: v.message });

  const id = slugify(v.value.name);
  if (!id) return res.status(400).json({ success: false, message: 'El nombre debe contener letras o números' });
  if (await db.idExists(id)) {
    return res.status(400).json({ success: false, message: 'Ya existe una app con ese nombre' });
  }
  const portErr = await checkPortsFree(v.value.services);
  if (portErr) return res.status(400).json({ success: false, message: portErr });

  const newApp = { id, ...withDetectedDatabases(v.value) };
  try {
    await db.createApp(newApp);
  } catch (err) {
    if (isUniqueViolation(err)) return res.status(400).json({ success: false, message: 'El nombre o alguno de los puertos ya está en uso' });
    throw err;
  }
  await loadApps();
  broadcastApps();
  res.json({ success: true, app: publicApp(findApp(id)) });
});

app.put('/api/apps/:id', requireAuth, async (req, res) => {
  const { id } = req.params;
  const appData = findApp(id);
  if (!appData) return res.status(404).json({ success: false, message: 'App no encontrada' });

  if (appState(appData).status !== 'stopped') {
    return res.status(400).json({ success: false, message: 'Detén la app antes de editar sus datos' });
  }

  const body = req.body || {};
  const legacy = !body.stack && !body.services && (body.port !== undefined || body.packageManager !== undefined);
  let services = body.services;
  let stack = body.stack;
  if (legacy) {
    if (appData.stack !== 'nextjs') {
      return res.status(400).json({ success: false, message: `Esta app es ${appData.stack}: envía stack y services para editarla` });
    }
    const web = appData.services.find(s => s.role === 'web');
    stack = 'nextjs';
    services = [{ ...web, port: body.port ?? web.port, packageManager: body.packageManager ?? web.packageManager }];
  }
  const candidate = {
    name: body.name?.trim() || appData.name,
    path: body.path?.trim() || appData.path,
    stack: stack || appData.stack,
    services: services || appData.services,
  };
  const v = validateAppInput(candidate, { satellitePort: Number(PORT) });
  if (!v.ok) return res.status(400).json({ success: false, message: v.message });

  const portErr = await checkPortsFree(v.value.services, id);
  if (portErr) return res.status(400).json({ success: false, message: portErr });

  const updated = withDetectedDatabases(v.value);
  try {
    await db.updateApp(id, updated);
  } catch (err) {
    if (isUniqueViolation(err)) return res.status(400).json({ success: false, message: 'Alguno de los puertos ya está en uso' });
    throw err;
  }
  for (const s of appData.services) lifecycle.deleteState(serviceKey(id, s.role));
  await loadApps();
  broadcastApps();
  res.json({ success: true, app: publicApp(findApp(id)) });
});

app.delete('/api/apps/:id', requireAuth, async (req, res) => {
  const { id } = req.params;
  const appData = findApp(id);
  if (!appData) return res.status(404).json({ success: false, message: 'App no encontrada' });
  if (appState(appData).status !== 'stopped') {
    return res.status(400).json({ success: false, message: 'Detén la app antes de eliminarla' });
  }
  await db.deleteApp(id);
  for (const s of appData.services) lifecycle.deleteState(serviceKey(id, s.role));
  delete lastAppStatus[id];
  apps = apps.filter(a => a.id !== id);
  broadcastApps();
  res.json({ success: true });
});

function sendResult(res, result) {
  const { status, ...body } = result;
  res.status(status || (result.success ? 200 : 400)).json(body);
}

app.post('/api/apps/:id/start', requireAuth, async (req, res) => {
  sendResult(res, await startApp(req.params.id, req.query.service));
});

app.post('/api/apps/:id/stop', requireAuth, async (req, res) => {
  sendResult(res, await stopApp(req.params.id, req.query.service));
});

app.post('/api/apps/:id/restart', requireAuth, async (req, res) => {
  sendResult(res, await restartApp(req.params.id, req.query.service));
});

const updating = new Set();
const STEP_OUTPUT_MAX = 4000;

function gitStep(appData, args, timeoutMs = 15000) {
  return {
    label: `git ${args.join(' ')}`,
    file: 'git',
    args,
    cwd: appData.path,
    env: buildChildEnv({ baseEnv: process.env, satelliteKeys: SATELLITE_ENV_KEYS }),
    timeoutMs,
  };
}

// git pull una vez en apps.path y luego los postUpdateSteps de cada servicio.
// La app debe estar detenida (igual que antes); no se reinicia sola.
app.post('/api/apps/:id/update', requireAuth, async (req, res) => {
  const { id } = req.params;
  const appData = findApp(id);
  if (!appData) return res.status(404).json({ success: false, message: 'App no encontrada' });

  if (appState(appData).status !== 'stopped') {
    return res.status(403).json({ success: false, message: 'La app debe estar detenida para actualizar' });
  }
  if (updating.has(id)) {
    return res.status(409).json({ success: false, message: 'Ya hay una actualización en curso' });
  }
  updating.add(id);
  try {
    broadcast({ type: 'update', id, status: 'pulling' });

    const before = await runStep(gitStep(appData, ['rev-parse', 'HEAD']));
    const pull = await runStep(gitStep(appData, ['pull', 'origin', 'main'], 60000));
    if (!pull.ok) {
      const output = pull.output || 'git pull falló';
      broadcast({ type: 'update', id, status: 'error', output });
      return res.json({ success: false, output });
    }
    const pullOutput = pull.output || 'Already up to date.';

    let changedFiles = [];
    const after = await runStep(gitStep(appData, ['rev-parse', 'HEAD']));
    if (before.ok && after.ok && before.output !== after.output) {
      const diff = await runStep(gitStep(appData, ['diff', '--name-only', '--relative', before.output, after.output]));
      if (diff.ok) changedFiles = diff.output.split(/\r?\n/).map(f => f.trim()).filter(Boolean);
    }

    const ctx = makeRunnerCtx();
    const steps = [];
    for (const { service } of unitsOf(appData)) {
      const runner = getRunner(service.kind);
      let serviceSteps;
      try {
        serviceSteps = runner.postUpdateSteps(service, appData, ctx, { changedFiles }) || [];
      } catch (err) {
        const output = `${pullOutput}\n\n${service.role}: ${err.message}`;
        broadcast({ type: 'update', id, status: 'error', output, service: service.role });
        return res.json({ success: false, output });
      }
      for (const step of serviceSteps) steps.push({ ...step, service: service.role });
    }

    const result = await runSteps(steps, (evt) => {
      broadcast({
        type: 'update', id, status: 'step', phase: evt.phase,
        service: evt.step.service, label: evt.step.label,
        output: evt.result ? evt.result.output.slice(-STEP_OUTPUT_MAX) : undefined,
      });
    });

    await refreshDatabases(appData);

    if (!result.ok) {
      const output = `${pullOutput}\n\nFalló "${result.failed.label}" (${result.failed.service}):\n${result.result.output.slice(-STEP_OUTPUT_MAX)}`;
      broadcast({ type: 'update', id, status: 'error', output, service: result.failed.service, step: result.failed.label });
      return res.json({ success: false, output, failedStep: { service: result.failed.service, label: result.failed.label } });
    }

    const warnings = result.results
      .filter(r => !r.result.ok)
      .map(r => ({ service: r.step.service, label: r.step.label, output: r.result.output.slice(-STEP_OUTPUT_MAX) }));
    const done = result.results.map(r => `${r.step.service}: ${r.step.label}${r.result.ok ? '' : ' (aviso)'}`);
    const output = done.length ? `${pullOutput}\n\n${done.join('\n')}` : pullOutput;
    broadcast({ type: 'update', id, status: 'success', output, warnings });
    res.json({ success: true, output, warnings, changedFiles });
  } finally {
    updating.delete(id);
  }
});

app.post('/api/apps/:id/refresh-db', requireAuth, async (req, res) => {
  const appData = findApp(req.params.id);
  if (!appData) return res.status(404).json({ success: false, message: 'App no encontrada' });
  const databases = await refreshDatabases(appData);
  const main = appData.services.find(s => s.role === 'web') || appData.services[0];
  res.json({ success: true, databases, database: databases[main.role] });
});

app.get('/api/apps/:id/errors', requireAuth, (req, res) => {
  const appData = findApp(req.params.id);
  if (!appData) return res.status(404).json({ success: false, message: 'App no encontrada' });
  const role = req.query.service;
  if (role && !appData.services.some(s => s.role === role)) {
    return res.status(400).json({ success: false, message: `La app no tiene el servicio "${role}"` });
  }
  const errors = appData.services
    .filter(s => !role || s.role === role)
    .flatMap(s => (serviceState(appData, s).errors || []).map(e => ({ ...e, service: s.role })))
    .sort((a, b) => a.ts.localeCompare(b.ts));
  res.json({ errors });
});

app.delete('/api/apps/:id/errors', requireAuth, (req, res) => {
  const appData = findApp(req.params.id);
  if (!appData) return res.status(404).json({ success: false, message: 'App no encontrada' });
  const role = req.query.service;
  if (role && !appData.services.some(s => s.role === role)) {
    return res.status(400).json({ success: false, message: `La app no tiene el servicio "${role}"` });
  }
  for (const s of appData.services) {
    if (!role || s.role === role) lifecycle.clearErrors(serviceKey(appData.id, s.role));
  }
  res.json({ success: true });
});


// Editor SQL: primera BD PostgreSQL entre los servicios (api primero, luego web).
function resolveSqlTarget(req, res) {
  const appData = findApp(req.params.id);
  if (!appData) {
    res.status(404).json({ success: false, message: 'App no encontrada' });
    return null;
  }
  let url = null;
  for (const { service } of unitsOf(appData)) {
    url = getPostgresUrl(resolveServiceCwd(appData, service), service);
    if (url) break;
  }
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
    apps: publicApps(),
    console: shellConsole.state(),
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


    for (const appData of apps) await refreshDatabases(appData);
    migratePidFiles();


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
