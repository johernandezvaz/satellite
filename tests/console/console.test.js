'use strict';

// Consola web en proceso: Express, sesión y WebSocket reales, BD falsa (no requiere Postgres).
// Las pruebas de seguridad usan un pty falso; la última abre la consola del sistema de verdad.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const express = require('express');
const session = require('express-session');
const WebSocket = require('ws');

const { createAuthenticatedWss } = require('../../lib/ws-auth');
const { createLoginRateLimiter } = require('../../lib/login-rate-limit');
const { createShellConsole, CONSOLE_PATH, MAX_TERMINALS, withVenv, trimReplay } = require('../../lib/shell-console');

const PASSWORD = 'clave-correcta';

function fakeSpawn(log) {
  return (file, args, opts) => {
    const p = {
      pid: 2 ** 30, opts, written: [], killed: false, // PID inexistente: killTree no toca nada
      onData(fn) { p.emit = fn; }, onExit(fn) { p.exit = fn; },
      write(d) { p.written.push(d); }, resize(c, r) { p.size = [c, r]; }, kill() { p.killed = true; },
    };
    log.push(p);
    return p;
  };
}

async function setup(t, { available = true, spawn, now } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'satellite-con-'));
  fs.mkdirSync(path.join(root, 'backend'));
  const appData = {
    id: 'demo', name: 'Demo', path: root,
    services: [
      { role: 'web', kind: 'nextjs', cwd: '.', packageManager: 'pnpm' },
      { role: 'api', kind: 'fastapi', cwd: 'backend' },
    ],
  };
  const ptys = [];
  const audit = [];
  const events = [];
  const db = {
    getUserById: async id => ({ id, password_hash: PASSWORD }),
    verifyPassword: async (pw, hash) => pw === hash,
    insertConsoleAudit: async (row) => { audit.push(row); },
    getConsoleAudit: async () => audit,
  };
  const app = express();
  const server = http.createServer(app);
  const sessionMw = session({ secret: 'prueba', resave: false, saveUninitialized: false });
  app.use(express.json());
  app.use(sessionMw);
  app.post('/login', (req, res) => { req.session.userId = 1; req.session.userEmail = 'a@example.test'; res.json({}); });
  const { wss, extraWss } = createAuthenticatedWss(server, sessionMw, { path: CONSOLE_PATH, allow: r => con.allowUpgrade(r), maxPayload: 1024 * 1024 });
  const con = createShellConsole({
    available, db, now, spawn: spawn || fakeSpawn(ptys),
    findApp: id => (id === 'demo' ? appData : null),
    resolveServiceCwd: (a, s) => path.resolve(a.path, s.cwd),
    buildEnv: () => ({ ...process.env }),
    defaultCwd: root,
    broadcast: m => events.push(m),
  });
  extraWss.on('connection', con.onConnection);
  const requireAuth = (req, res, next) => (req.session.userId ? next() : res.status(401).json({}));
  const rateLimiter = createLoginRateLimiter({ max: 5, windowMs: 60_000 });
  con.routes(app, { requireAuth, rateLimiter });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const host = `127.0.0.1:${server.address().port}`;

  async function login() {
    const res = await fetch(`http://${host}/login`, { method: 'POST' });
    return res.headers.get('set-cookie').split(';')[0];
  }
  async function post(url, body, cookie) {
    const res = await fetch(`http://${host}${url}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: cookie || '' }, body: JSON.stringify(body || {}),
    });
    return { status: res.status, body: await res.json() };
  }
  /** Devuelve { status } si se rechaza el upgrade, o un cliente con next(tipo) y closed. */
  function connect(cookie, { origin = `http://${host}`, pass } = {}) {
    return new Promise((resolve) => {
      const ws = new WebSocket(`ws://${host}${CONSOLE_PATH}`, { headers: { Cookie: cookie }, ...(origin ? { origin } : {}) });
      const queue = []; const waiters = [];
      const client = {
        ws, messages: queue,
        send: m => ws.send(JSON.stringify(m)),
        closed: new Promise(r => ws.on('close', code => r(code))),
        next(type, pred = () => true, ms = 15000) {
          const match = m => m.type === type && pred(m);
          const hit = queue.find(match);
          if (hit) { queue.splice(queue.indexOf(hit), 1); return Promise.resolve(hit); }
          return new Promise((ok, fail) => {
            const timer = setTimeout(() => fail(new Error(`sin mensaje ${type}`)), ms);
            waiters.push({ match, ok: (m) => { clearTimeout(timer); ok(m); } });
          });
        },
      };
      ws.on('message', (raw) => {
        const m = JSON.parse(raw.toString());
        const i = waiters.findIndex(w => w.match(m));
        if (i === -1) queue.push(m); else waiters.splice(i, 1)[0].ok(m);
      });
      ws.on('error', () => { });
      ws.on('unexpected-response', (req, res) => { req.destroy(); resolve({ status: res.statusCode }); });
      ws.on('open', () => { if (pass) client.send({ type: 'auth', pass }); resolve(client); });
    });
  }
  t.after(async () => {
    await con.disable('manual');
    rateLimiter.stop();
    wss.clients.forEach(c => c.terminate()); extraWss.clients.forEach(c => c.terminate());
    server.closeAllConnections();
    await new Promise(r => server.close(r));
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  });
  return { con, root, ptys, audit, events, login, post, connect };
}

const enable = (s, cookie, extra) => s.post('/api/console/enable', { password: PASSWORD, minutes: 30, ...extra }, cookie);

test('sin SATELLITE_SHELL no se puede encender', async (t) => {
  const s = await setup(t, { available: false });
  const cookie = await s.login();
  assert.equal((await enable(s, cookie)).status, 404);
  assert.equal((await s.connect(cookie)).status, 403);
  assert.deepEqual(s.con.state(), { available: false, enabled: false, expiresAt: null });
});

test('encender exige sesión, contraseña correcta y una duración válida', async (t) => {
  const s = await setup(t);
  const cookie = await s.login();
  assert.equal((await enable(s, null)).status, 401);
  assert.equal((await enable(s, cookie, { password: 'otra' })).status, 403);
  assert.equal((await enable(s, cookie, { password: undefined })).status, 400);
  assert.equal((await enable(s, cookie, { minutes: 99999 })).status, 400);
  assert.equal(s.con.state().enabled, false);
  assert.deepEqual(s.audit.map(a => a.action), ['denied']);
  const ok = await enable(s, cookie);
  assert.equal(ok.status, 200);
  assert.match(ok.body.pass, /^[0-9a-f]{64}$/);
  assert.deepEqual(s.audit.map(a => a.action), ['denied', 'enable']);
  assert.equal(JSON.stringify([s.audit, s.events]).includes(ok.body.pass), false, 'el pase no se difunde ni se registra');
});

test('los intentos de contraseña tienen límite', async (t) => {
  const s = await setup(t);
  const cookie = await s.login();
  for (let i = 0; i < 5; i++) await enable(s, cookie, { password: 'otra' });
  assert.equal((await enable(s, cookie)).status, 429);
});

test('el socket se rechaza apagado, sin sesión o desde otro origen', async (t) => {
  const s = await setup(t);
  const cookie = await s.login();
  assert.equal((await s.connect(cookie)).status, 403, 'apagada');
  await enable(s, cookie);
  assert.equal((await s.connect('')).status, 401, 'sin sesión');
  assert.equal((await s.connect(cookie, { origin: 'http://127.0.0.1:4551' })).status, 403, 'otra app del mismo servidor');
  assert.equal((await s.connect(cookie, { origin: null })).status, 403, 'sin Origin');
});

test('la cookie no basta: hace falta el pase de esa misma sesión', async (t) => {
  const s = await setup(t);
  const cookie = await s.login();
  const { pass } = (await enable(s, cookie)).body;

  const noPass = await s.connect(cookie);
  noPass.send({ type: 'open' });
  assert.equal(await noPass.closed, 4001);
  const wrong = await s.connect(cookie, { pass: 'f'.repeat(64) });
  assert.equal(await wrong.closed, 4001);
  const otherSession = await s.connect(await s.login(), { pass });
  assert.equal(await otherSession.closed, 4001);
  assert.equal(s.ptys.length, 0);

  const good = await s.connect(cookie, { pass });
  assert.deepEqual((await good.next('ready')).terminals, []);
});

test('abre en la carpeta del servicio, transmite y conserva la salida al reconectar', async (t) => {
  const s = await setup(t);
  const cookie = await s.login();
  const { pass } = (await enable(s, cookie)).body;
  const a = await s.connect(cookie, { pass });
  a.send({ type: 'open', appId: 'demo', role: 'api', cols: 120, rows: 40 });
  const { terminal, mine } = await a.next('opened');
  assert.equal(mine, true);
  assert.equal(terminal.cwd, path.join(s.root, 'backend'));
  const [p] = s.ptys;
  a.send({ type: 'open', appId: 'demo' });
  const rootTerm = (await a.next('opened')).terminal;
  assert.deepEqual([rootTerm.cwd, rootTerm.kind, rootTerm.packageManager], [s.root, 'nextjs', 'pnpm'], 'raíz: comandos del servicio que vive ahí');
  assert.deepEqual([p.opts.cols, p.opts.rows], [120, 40]);

  p.emit('hola');
  assert.equal((await a.next('data')).data, 'hola');
  a.send({ type: 'input', id: terminal.id, data: 'dir\r' });
  a.send({ type: 'resize', id: terminal.id, cols: 1e9, rows: 'x' });
  a.send({ type: 'open', appId: 'no-existe' });
  assert.match((await a.next('error')).message, /no encontrada/);
  assert.deepEqual(p.written, ['dir\r']);
  assert.deepEqual(p.size, [500, 30], 'tamaños acotados');

  a.ws.close();
  await a.closed;
  const b = await s.connect(cookie, { pass });
  assert.equal((await b.next('ready')).terminals[0].replay, 'hola');
  assert.equal(p.killed, false);
});

test('hay un máximo de consolas y cerrarlas libera el lugar', async (t) => {
  const s = await setup(t);
  const cookie = await s.login();
  const { pass } = (await enable(s, cookie)).body;
  const c = await s.connect(cookie, { pass });
  let last;
  for (let i = 0; i < MAX_TERMINALS; i++) { c.send({ type: 'open' }); last = await c.next('opened'); }
  c.send({ type: 'open' });
  assert.match((await c.next('error')).message, /Máximo/);
  c.send({ type: 'close', id: last.terminal.id });
  await c.next('closed');
  c.send({ type: 'open' });
  await c.next('opened');
});

test('apagar termina las consolas, expulsa los sockets e invalida el pase', async (t) => {
  const s = await setup(t);
  const cookie = await s.login();
  const { pass } = (await enable(s, cookie)).body;
  const c = await s.connect(cookie, { pass });
  c.send({ type: 'open' });
  await c.next('opened');
  assert.equal((await s.post('/api/console/disable', {}, cookie)).status, 200);
  assert.equal((await c.next('off')).reason, 'manual');
  assert.equal(await c.closed, 4003);
  assert.equal(s.ptys[0].killed, true);
  assert.equal((await s.connect(cookie, { pass })).status, 403);
  await enable(s, cookie);
  assert.equal(await (await s.connect(cookie, { pass })).closed, 4001, 'el pase viejo no revive');
});

test('cerrar sesión apaga; una sesión sin pase no', async (t) => {
  const s = await setup(t);
  await enable(s, await s.login());
  await s.con.sessionClosed('otra-sesion');
  assert.equal(s.con.state().enabled, true);
  const sid = new Promise((resolve) => {
    const orig = s.con.allowUpgrade;
    s.con.allowUpgrade = (req) => { resolve(req.sessionID); return orig(req); };
  });
  const cookie = await s.login();
  const { pass } = (await enable(s, cookie)).body;
  const c = await s.connect(cookie, { pass });
  await c.next('ready');
  await s.con.sessionClosed(await sid);
  assert.equal((await c.next('off')).reason, 'logout');
  assert.equal(s.con.state().enabled, false);
});

test('al vencer el tiempo el pase deja de valer aunque el temporizador se retrase', async (t) => {
  let clock = 1_000_000;
  const s = await setup(t, { now: () => clock });
  const cookie = await s.login();
  const { pass } = (await enable(s, cookie)).body;
  const c = await s.connect(cookie, { pass });
  await c.next('ready');
  clock += 30 * 60_000;
  assert.equal(s.con.state().enabled, false);
  assert.equal((await s.connect(cookie, { pass })).status, 403);
  c.send({ type: 'open' });
  assert.equal((await c.next('off')).reason, 'expired');
  assert.equal(s.ptys.length, 0);
});

test('withVenv antepone el venv al PATH y trimReplay corta en un salto de línea', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'satellite-venv-'));
  const bin = path.join(dir, 'Scripts');
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(dir, 'pyvenv.cfg'), '');
  const env = withVenv({ Path: 'C:\\x' }, path.join(bin, 'python.exe'));
  assert.equal(env.Path, `${bin}${path.delimiter}C:\\x`);
  assert.equal(env.VIRTUAL_ENV, dir);
  fs.rmSync(dir, { recursive: true });
  assert.equal(trimReplay('abc\ndef\nghi', 6), 'ghi');
  assert.equal(trimReplay('abc', 6), 'abc');
});

test('consola real: ejecuta un comando y apagar termina también sus procesos hijos', async (t) => {
  const s = await setup(t, { spawn: require('node-pty').spawn });
  const cookie = await s.login();
  const { pass } = (await enable(s, cookie)).body;
  const c = await s.connect(cookie, { pass });
  c.send({ type: 'open' });
  const { terminal } = await c.next('opened');
  // El hijo escribe su PID en un archivo y se queda vivo.
  fs.writeFileSync(path.join(s.root, 'hijo.js'), "require('fs').writeFileSync('pid.txt', String(process.pid)); setInterval(() => {}, 1000);");
  await c.next('data');
  c.send({ type: 'input', id: terminal.id, data: 'node hijo.js\r' });
  const pidFile = path.join(s.root, 'pid.txt');
  let pid = null;
  for (let i = 0; i < 150 && !pid; i++) {
    await new Promise(r => setTimeout(r, 200));
    try { pid = Number(fs.readFileSync(pidFile, 'utf8')); } catch { }
  }
  assert.ok(pid, 'el comando debe ejecutarse');
  const alive = () => { try { process.kill(pid, 0); return true; } catch { return false; } };
  assert.equal(alive(), true);
  await s.con.disable('manual');
  for (let i = 0; i < 25 && alive(); i++) await new Promise(r => setTimeout(r, 200));
  assert.equal(alive(), false, 'el hijo debe terminar');
});
