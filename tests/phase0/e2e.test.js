'use strict';

// Prueba de punta a punta de la Fase 0 contra una BD temporal.
// Crea satellite_test_<pid>_<ts> en el servidor de DATABASE_URL y la borra al terminar.
// Se omite si no hay Postgres accesible.

const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const net = require('node:net');
const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..', '..');
require('dotenv').config({ path: path.join(ROOT, '.env'), quiet: true });

const { Client } = require('pg');
const bcrypt = require('bcrypt');
const WebSocket = require('ws');

const EMAIL = 'admin.prueba@ejemplo.com';
const PASSWORD = 'Prueba-Fase0-Segura-1';
const NEW_PASSWORD = 'Prueba-Fase0-Nueva-22';
const SESSION_SECRET = 'secreto-solo-para-pruebas-' + Date.now();

let adminUrl, testUrl, testDbName;

function urlWithDb(base, db) {
  const u = new URL(base);
  u.pathname = '/' + db;
  return u.toString();
}

async function withClient(url, fn) {
  const c = new Client({ connectionString: url });
  await c.connect();
  try { return await fn(c); } finally { await c.end(); }
}

function run(file, args, { input, env = {}, cwd = ROOT } = {}) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [file, ...args], {
      cwd, env: { ...process.env, DATABASE_URL: testUrl, ...env }, stdio: ['pipe', 'pipe', 'pipe'],
    });
    let stdout = '', stderr = '';
    child.stdout.on('data', d => { stdout += d; });
    child.stderr.on('data', d => { stderr += d; });
    child.on('close', code => resolve({ code, stdout, stderr }));
    if (input !== undefined) child.stdin.end(input); else child.stdin.end();
  });
}

const script = name => path.join(ROOT, 'scripts', name);

function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); });
    s.on('error', reject);
  });
}

async function startServer() {
  const port = await freePort();
  const child = spawn(process.execPath, [path.join(ROOT, 'server.js')], {
    cwd: ROOT,
    env: { ...process.env, DATABASE_URL: testUrl, SESSION_SECRET, PORT: String(port), HOST: '127.0.0.1' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  child.stdout.on('data', d => { output += d; });
  child.stderr.on('data', d => { output += d; });
  const base = `http://127.0.0.1:${port}`;
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error('El servidor terminó al arrancar:\n' + output);
    try { const r = await fetch(base + '/api/auth/me'); if (r.ok) return { child, base, port }; } catch { }
    await new Promise(r => setTimeout(r, 200));
  }
  child.kill();
  throw new Error('El servidor no respondió a tiempo:\n' + output);
}

function stopServer(srv) {
  return new Promise((resolve) => {
    if (!srv || srv.child.exitCode !== null) return resolve();
    srv.child.once('exit', () => resolve());
    srv.child.kill();
  });
}

async function login(base, email, password) {
  const res = await fetch(base + '/api/auth/login', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password }),
  });
  const cookie = (res.headers.get('set-cookie') || '').split(';')[0];
  return { status: res.status, retryAfter: res.headers.get('retry-after'), body: await res.json(), cookie };
}

function wsConnect(port, cookie) {
  return new Promise((resolve) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}`, { headers: cookie ? { Cookie: cookie } : {} });
    ws.on('unexpected-response', (_req, res) => resolve({ status: res.statusCode }));
    ws.on('error', () => resolve({ status: 'error' }));
    ws.once('message', (data) => resolve({ status: 101, ws, first: JSON.parse(data.toString()) }));
  });
}

async function storedHash() {
  return withClient(testUrl, async c =>
    (await c.query('SELECT password_hash FROM users WHERE email = $1', [EMAIL])).rows[0]?.password_hash);
}

let available = false;

before(async () => {
  if (!process.env.DATABASE_URL) return;
  adminUrl = urlWithDb(process.env.DATABASE_URL, 'postgres');
  testDbName = `satellite_test_${process.pid}_${Date.now()}`;
  try {
    await withClient(adminUrl, c => c.query(`CREATE DATABASE "${testDbName}"`));
    testUrl = urlWithDb(process.env.DATABASE_URL, testDbName);
    available = true;
  } catch { /* sin Postgres: se omiten */ }
});

after(async () => {
  if (!available) return;
  await withClient(adminUrl, c => c.query(`DROP DATABASE IF EXISTS "${testDbName}" WITH (FORCE)`));
});

describe('Fase 0 (punta a punta)', () => {
  let srv;
  after(() => stopServer(srv));

  it('create-user rechaza la contraseña como argumento y no la muestra', async (t) => {
    if (!available) return t.skip('Postgres no disponible');
    const r = await run(script('create-user.js'), [EMAIL, PASSWORD]);
    assert.equal(r.code, 2);
    assert.match(r.stderr, /no se acepta como argumento/);
    assert.ok(!(r.stdout + r.stderr).includes(PASSWORD));
  });

  it('create-user crea el usuario leyendo la contraseña de stdin, sin mostrarla', async (t) => {
    if (!available) return t.skip('Postgres no disponible');
    const r = await run(script('create-user.js'), [EMAIL], { input: PASSWORD + '\n' });
    assert.equal(r.code, 0, r.stderr);
    assert.match(r.stdout, /Usuario creado/);
    assert.ok(!(r.stdout + r.stderr).includes(PASSWORD));
    assert.ok(await bcrypt.compare(PASSWORD, await storedHash()));
  });

  it('create-user rechaza duplicados y contraseñas cortas', async (t) => {
    if (!available) return t.skip('Postgres no disponible');
    const dup = await run(script('create-user.js'), [EMAIL], { input: PASSWORD + '\n' });
    assert.equal(dup.code, 1);
    assert.match(dup.stderr, /ya existe/);
    const short = await run(script('create-user.js'), ['otro@ejemplo.com'], { input: 'corta\n' });
    assert.equal(short.code, 2);
    assert.match(short.stderr, /al menos/);
  });

  it('login funciona y el WebSocket exige sesión', async (t) => {
    if (!available) return t.skip('Postgres no disponible');
    srv = await startServer();

    const anon = await wsConnect(srv.port, null);
    assert.equal(anon.status, 401);
    const forged = await wsConnect(srv.port, 'connect.sid=s%3Afalsa.firma');
    assert.equal(forged.status, 401);

    const ok = await login(srv.base, EMAIL, PASSWORD);
    assert.equal(ok.status, 200);
    assert.ok(ok.cookie.startsWith('connect.sid='));

    const authed = await wsConnect(srv.port, ok.cookie);
    assert.equal(authed.status, 101);
    assert.equal(authed.first.type, 'init');

    // logout cierra los sockets de esa sesión y el cookie deja de servir
    const closed = new Promise(r => authed.ws.once('close', code => r(code)));
    await fetch(srv.base + '/api/auth/logout', { method: 'POST', headers: { Cookie: ok.cookie } });
    assert.equal(await closed, 4001);
    assert.equal((await wsConnect(srv.port, ok.cookie)).status, 401);
  });

  it('reiniciar Satellite no cambia la contraseña', async (t) => {
    if (!available) return t.skip('Postgres no disponible');
    const before = await storedHash();
    await stopServer(srv);
    srv = await startServer();
    assert.equal(await storedHash(), before);
    assert.equal((await login(srv.base, EMAIL, PASSWORD)).status, 200);
  });

  it('el 6.º intento de login en un minuto desde la misma IP recibe 429', async (t) => {
    if (!available) return t.skip('Postgres no disponible');
    // Servidor recién reiniciado: el login del test anterior fue el intento 1.
    for (let i = 2; i <= 5; i++) {
      assert.equal((await login(srv.base, EMAIL, 'incorrecta-' + i)).status, 401, `intento ${i}`);
    }
    const sixth = await login(srv.base, EMAIL, PASSWORD);
    assert.equal(sixth.status, 429);
    const ra = Number(sixth.retryAfter);
    assert.ok(ra >= 1 && ra <= 60, `Retry-After=${sixth.retryAfter}`);
    assert.match(sixth.body.message, /Demasiados intentos/);
  });

  it('reset-password cambia la contraseña sin mostrarla', async (t) => {
    if (!available) return t.skip('Postgres no disponible');
    const missing = await run(script('reset-password.js'), ['nadie@ejemplo.com'], { input: NEW_PASSWORD + '\n' });
    assert.equal(missing.code, 1);
    const r = await run(script('reset-password.js'), [EMAIL], { input: NEW_PASSWORD + '\n' });
    assert.equal(r.code, 0, r.stderr);
    assert.ok(!(r.stdout + r.stderr).includes(NEW_PASSWORD));
    const hash = await storedHash();
    assert.ok(await bcrypt.compare(NEW_PASSWORD, hash));
    assert.ok(!(await bcrypt.compare(PASSWORD, hash)));
  });

  it('Satellite no arranca sin SESSION_SECRET', async (t) => {
    if (!available) return t.skip('Postgres no disponible');
    // cwd temporal sin .env para que dotenv no aporte el secreto
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'satellite-nosecret-'));
    try {
      const env = { ...process.env, DATABASE_URL: testUrl, PORT: String(await freePort()), HOST: '127.0.0.1' };
      delete env.SESSION_SECRET;
      for (const variant of [undefined, '   ']) {
        const e = { ...env };
        if (variant !== undefined) e.SESSION_SECRET = variant;
        const r = await new Promise((resolve) => {
          const child = spawn(process.execPath, [path.join(ROOT, 'server.js')], { cwd: tmp, env: e });
          let out = '';
          child.stdout.on('data', d => { out += d; });
          child.stderr.on('data', d => { out += d; });
          const timer = setTimeout(() => child.kill(), 10_000);
          child.on('close', code => { clearTimeout(timer); resolve({ code, out }); });
        });
        assert.equal(r.code, 1, r.out);
        assert.match(r.out, /Falta SESSION_SECRET/);
      }
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
