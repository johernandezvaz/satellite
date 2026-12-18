'use strict';

// Consola web: PowerShell en el navegador, apagada casi siempre.
//
// - Solo existe con SATELLITE_SHELL=1 en el .env. Al arrancar Satellite siempre está apagada.
// - Encenderla pide la contraseña en la misma petición y dura un tiempo fijo.
// - Al encenderla se entrega un pase aleatorio ligado a la sesión, que el socket debe presentar.
//   Las cookies no distinguen puertos: cualquier app de este servidor recibe la de Satellite,
//   así que la cookie sola nunca basta para abrir una consola.
// - Apagarla (a mano, por tiempo o al cerrar sesión) termina todas las consolas abiertas.

const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { findVenvPython } = require('./runners/python');
const { killTree } = require('./lifecycle');

const CONSOLE_PATH = '/ws/console';
const DURATIONS_MIN = [30, 60, 240];
const MAX_TERMINALS = 6;
const REPLAY_CHARS = 200_000;
const MAX_INPUT_CHARS = 256 * 1024;
const MAX_BUFFERED_BYTES = 8 * 1024 * 1024;
const AUTH_TIMEOUT_MS = 5000;

const clientIp = req => String(req.ip || req.socket?.remoteAddress || '').replace(/^::ffff:/, '');

/** El navegador siempre manda Origin en un WebSocket: debe ser la propia página de Satellite. */
function isSameOrigin(req) {
  try { return new URL(req.headers.origin).host === req.headers.host; } catch { return false; }
}

/** Equivale a activar el venv, sin depender de Activate.ps1. */
function withVenv(env, python) {
  const bin = path.dirname(python);
  const out = { ...env };
  const key = Object.keys(out).find(k => k.toUpperCase() === 'PATH') || 'PATH';
  out[key] = [bin, out[key]].filter(Boolean).join(path.delimiter);
  if (fs.existsSync(path.join(bin, '..', 'pyvenv.cfg'))) out.VIRTUAL_ENV = path.dirname(bin);
  return out;
}

function shellCommand(platform = process.platform) {
  // RemoteSigned solo para este proceso: con la política Restricted, npm y pnpm (.ps1) no corren.
  if (platform === 'win32') return { file: 'powershell.exe', args: ['-NoLogo', '-ExecutionPolicy', 'RemoteSigned'] };
  return { file: process.env.SHELL || '/bin/bash', args: [] };
}

/** Recorta por el principio en un salto de línea, para no empezar a mitad de una secuencia ANSI. */
function trimReplay(text, max = REPLAY_CHARS) {
  if (text.length <= max) return text;
  const tail = text.slice(-max);
  const nl = tail.indexOf('\n');
  return nl === -1 ? tail : tail.slice(nl + 1);
}

function createShellConsole({
  available, spawn, db, findApp, resolveServiceCwd, buildEnv, defaultCwd, broadcast, now = () => Date.now(),
}) {
  let grant = null; // { expiresAt, timer, passes: Map(pase -> { sessionID, userId }), userEmail, ip }
  const terminals = new Map();
  const clients = new Set();

  const isOn = () => Boolean(grant) && now() < grant.expiresAt;
  const state = () => ({ available, enabled: isOn(), expiresAt: isOn() ? grant.expiresAt : null });

  const audit = (who, action, detail = null) =>
    db.insertConsoleAudit({ userEmail: who.userEmail, ip: who.ip, action, detail });
  const auditSafe = (...args) => audit(...args).catch(err => console.error('[consola] bitácora:', err.message));

  function send(ws, msg) {
    if (ws.readyState !== 1) return;
    // Un navegador que no lee a tiempo se desconecta; al volver recibe lo último que se mostró.
    if (ws.bufferedAmount > MAX_BUFFERED_BYTES) { ws.terminate(); return; }
    ws.send(JSON.stringify(msg));
  }
  const sendAll = msg => { for (const ws of clients) send(ws, msg); };

  const publicTerminal = t => ({
    id: t.id, title: t.title, cwd: t.cwd, kind: t.kind, packageManager: t.packageManager, exited: t.exited,
  });

  // ── Encender / apagar ──

  async function enable({ sessionID, userId, userEmail, ip, minutes }) {
    await audit({ userEmail, ip }, 'enable', `${minutes} min`); // sin bitácora no se enciende
    const passes = grant?.passes || new Map();
    clearTimeout(grant?.timer);
    const pass = crypto.randomBytes(32).toString('hex');
    for (const [old, owner] of passes) if (owner.sessionID === sessionID) passes.delete(old);
    passes.set(pass, { sessionID, userId });
    const ms = minutes * 60_000;
    grant = { passes, userEmail, ip, expiresAt: now() + ms, timer: setTimeout(() => disable('expired'), ms) };
    grant.timer.unref?.();
    broadcast({ type: 'console', ...state() });
    sendAll({ type: 'state', expiresAt: grant.expiresAt });
    return { pass, expiresAt: grant.expiresAt };
  }

  /** reason: 'manual' | 'expired' | 'logout' */
  async function disable(reason, who = grant) {
    if (!grant) return;
    clearTimeout(grant.timer);
    grant = null;
    const open = [...terminals.values()];
    terminals.clear();
    sendAll({ type: 'off', reason });
    for (const ws of clients) ws.close(4003, 'Consola apagada');
    clients.clear();
    broadcast({ type: 'console', ...state() });
    auditSafe(who, 'disable', reason);
    await Promise.all(open.map(kill));
  }

  async function sessionClosed(sessionID) {
    const mine = grant && [...grant.passes.values()].some(o => o.sessionID === sessionID);
    if (mine) await disable('logout');
  }

  function validPass(pass, req) {
    if (!isOn() || typeof pass !== 'string') return false;
    const owner = grant.passes.get(pass);
    return Boolean(owner) && owner.sessionID === req.sessionID && owner.userId === req.session?.userId;
  }

  // ── Consolas ──

  async function kill(t) {
    if (t.exited) return;
    t.exited = true;
    await killTree(t.pty.pid);
    release(t);
  }

  /** Suelta la pseudoconsola; sin esto queda un proceso anfitrión por cada consola terminada. */
  function release(t) {
    if (t.released) return;
    t.released = true;
    try { t.pty.kill(); } catch { /* ya terminó */ }
    // node-pty 1.1.0 con su DLL solo cierra el hilo lector si llega salida después de kill();
    // sin esto quedaría un hilo vivo por consola. dispose() espera 1 s a vaciar lo pendiente.
    try { t.pty._agent?._conoutSocketWorker?.dispose(); } catch { /* ya cerrado */ }
  }

  /** Carpeta y entorno: servicio (con su venv), raíz del proyecto, o la carpeta general. */
  function resolveTarget({ appId, role }) {
    const env = buildEnv();
    if (!appId) return { title: 'General', cwd: defaultCwd, env, kind: null, packageManager: null };
    const appData = findApp(appId);
    if (!appData) throw new Error('App no encontrada');
    const service = role ? appData.services.find(s => s.role === role) : null;
    if (role && !service) throw new Error(`La app no tiene el servicio "${role}"`);
    // Si en la raíz vive un solo servicio, la consola del proyecto usa su entorno y sus comandos.
    const atRoot = appData.services.filter(s => resolveServiceCwd(appData, s) === path.resolve(appData.path));
    const svc = service || (atRoot.length === 1 ? atRoot[0] : null);
    const cwd = svc ? resolveServiceCwd(appData, svc) : path.resolve(appData.path);
    const isPython = svc && svc.kind !== 'nextjs';
    const python = isPython ? (svc.pythonPath || findVenvPython(cwd)) : null;
    return {
      title: service && appData.services.length > 1 ? `${appData.name} · ${role}` : appData.name,
      cwd,
      env: python ? withVenv(env, python) : env,
      kind: svc?.kind || null,
      packageManager: svc?.packageManager || null,
    };
  }

  const size = (v, min, max, def) => (Number.isInteger(v) ? Math.min(max, Math.max(min, v)) : def);

  function open(msg, who) {
    // Las ya terminadas no ocupan lugar.
    for (const t of terminals.values()) {
      if (!t.exited) continue;
      terminals.delete(t.id);
      sendAll({ type: 'closed', id: t.id });
    }
    if (terminals.size >= MAX_TERMINALS) throw new Error(`Máximo ${MAX_TERMINALS} consolas abiertas`);
    const target = resolveTarget(msg);
    if (!fs.existsSync(target.cwd)) throw new Error(`No existe la carpeta ${target.cwd}`);
    const { file, args } = shellCommand();
    const pty = spawn(file, args, {
      name: 'xterm-256color', cwd: target.cwd, env: target.env,
      cols: size(msg.cols, 20, 500, 100), rows: size(msg.rows, 5, 200, 30),
      useConptyDll: true, // la de node-pty cierra limpio; la del sistema deja avisos de AttachConsole
    });
    const t = {
      id: crypto.randomUUID(), pty, replay: '', exited: false, title: target.title, cwd: target.cwd,
      kind: target.kind, packageManager: target.packageManager,
    };
    terminals.set(t.id, t);
    pty.onData((data) => {
      t.replay = trimReplay(t.replay + data);
      if (terminals.has(t.id)) sendAll({ type: 'data', id: t.id, data });
    });
    pty.onExit(({ exitCode }) => {
      t.exited = true;
      release(t);
      if (terminals.has(t.id)) sendAll({ type: 'exit', id: t.id, code: exitCode });
    });
    auditSafe(who, 'open', t.cwd);
    return t;
  }

  function handle(ws, msg, who) {
    if (msg.type === 'open') {
      const t = open(msg, who);
      for (const c of clients) send(c, { type: 'opened', terminal: publicTerminal(t), mine: c === ws });
      return;
    }
    const t = terminals.get(msg.id);
    if (!t) return;
    if (msg.type === 'close') {
      terminals.delete(t.id);
      sendAll({ type: 'closed', id: t.id });
      auditSafe(who, 'close', t.cwd);
      kill(t);
    } else if (t.exited) {
      // nada que escribir
    } else if (msg.type === 'input' && typeof msg.data === 'string' && msg.data.length <= MAX_INPUT_CHARS) {
      t.pty.write(msg.data);
    } else if (msg.type === 'resize') {
      t.pty.resize(size(msg.cols, 20, 500, 100), size(msg.rows, 5, 200, 30));
    }
  }

  /** Socket ya con sesión válida; el primer mensaje debe traer el pase. */
  function onConnection(ws, req) {
    const who = { userEmail: req.session.userEmail, ip: clientIp(req) };
    const timer = setTimeout(() => ws.close(4001, 'Sin pase'), AUTH_TIMEOUT_MS);
    ws.on('error', () => { });
    ws.on('close', () => { clearTimeout(timer); clients.delete(ws); });
    ws.on('message', (raw) => {
      let msg;
      try { msg = JSON.parse(raw.toString()); } catch { return; }
      if (!msg || typeof msg !== 'object') return;
      if (!clients.has(ws)) {
        clearTimeout(timer);
        if (msg.type !== 'auth' || !validPass(msg.pass, req)) return ws.close(4001, 'Pase inválido');
        clients.add(ws);
        return send(ws, {
          type: 'ready', expiresAt: grant.expiresAt,
          build: process.platform === 'win32' ? Number(os.release().split('.')[2]) : null,
          terminals: [...terminals.values()].map(t => ({ ...publicTerminal(t), replay: t.replay })),
        });
      }
      if (!isOn()) return disable('expired');
      try { handle(ws, msg, who); } catch (err) { send(ws, { type: 'error', message: err.message }); }
    });
  }

  // ── Rutas ──

  function routes(app, { requireAuth, rateLimiter }) {
    const guard = (req, res, next) => (available ? next()
      : res.status(404).json({ success: false, message: 'La consola no está habilitada (SATELLITE_SHELL=1 en el .env de Satellite)' }));
    const wrap = fn => async (req, res) => {
      try { await fn(req, res); } catch (err) {
        console.error('[consola]', err.message);
        res.status(500).json({ success: false, message: 'Error interno de la consola' });
      }
    };

    app.post('/api/console/enable', requireAuth, guard, rateLimiter.middleware, wrap(async (req, res) => {
      const { password, minutes } = req.body || {};
      if (!DURATIONS_MIN.includes(minutes)) return res.status(400).json({ success: false, message: 'Duración inválida' });
      if (typeof password !== 'string' || !password) return res.status(400).json({ success: false, message: 'Falta la contraseña' });
      const who = { userEmail: req.session.userEmail, ip: clientIp(req) };
      const user = await db.getUserById(req.session.userId);
      if (!user || !(await db.verifyPassword(password, user.password_hash))) {
        await audit(who, 'denied');
        return res.status(403).json({ success: false, message: 'Contraseña incorrecta' });
      }
      const r = await enable({ ...who, sessionID: req.sessionID, userId: req.session.userId, minutes });
      res.json({ success: true, ...r });
    }));

    // Apagar nunca pide contraseña.
    app.post('/api/console/disable', requireAuth, guard, wrap(async (req, res) => {
      await disable('manual', { userEmail: req.session.userEmail, ip: clientIp(req) });
      res.json({ success: true });
    }));

    app.get('/api/console/audit', requireAuth, guard, wrap(async (req, res) => {
      res.json({ success: true, events: await db.getConsoleAudit(100) });
    }));
  }

  return {
    state, routes, onConnection, sessionClosed, disable,
    allowUpgrade: req => isOn() && isSameOrigin(req),
  };
}

module.exports = { createShellConsole, CONSOLE_PATH, DURATIONS_MIN, MAX_TERMINALS, isSameOrigin, withVenv, trimReplay, shellCommand };
