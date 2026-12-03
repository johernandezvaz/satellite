'use strict';

// Utilidades compartidas por las pruebas de punta a punta: BD temporal, servidor, login y WS.

const { spawn } = require('node:child_process');
const net = require('node:net');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.join(__dirname, '..', '..');
require('dotenv').config({ path: path.join(ROOT, '.env'), quiet: true });

const { Client } = require('pg');
const bcrypt = require('bcrypt');
const WebSocket = require('ws');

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

/** Crea una BD temporal. Devuelve null si no hay Postgres. */
async function createTempDb(prefix = 'satellite_test') {
  if (!process.env.DATABASE_URL) return null;
  const adminUrl = urlWithDb(process.env.DATABASE_URL, 'postgres');
  const name = `${prefix}_${process.pid}_${Date.now()}`;
  try {
    await withClient(adminUrl, c => c.query(`CREATE DATABASE "${name}"`));
  } catch { return null; }
  return {
    name,
    url: urlWithDb(process.env.DATABASE_URL, name),
    drop: () => withClient(adminUrl, c => c.query(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`)),
  };
}

function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); });
    s.on('error', reject);
  });
}

async function startServer(dbUrl, extraEnv = {}) {
  const port = await freePort();
  const child = spawn(process.execPath, [path.join(ROOT, 'server.js')], {
    cwd: ROOT,
    env: { ...process.env, DATABASE_URL: dbUrl, SESSION_SECRET: 'secreto-pruebas-' + Date.now(), PORT: String(port), HOST: '127.0.0.1', ...extraEnv },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  child.stdout.on('data', d => { output += d; });
  child.stderr.on('data', d => { output += d; });
  const base = `http://127.0.0.1:${port}`;
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error('El servidor terminó al arrancar:\n' + output);
    try { const r = await fetch(base + '/api/auth/me'); if (r.ok) return { child, base, port, output: () => output }; } catch { }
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

async function createUser(dbUrl, email, password) {
  const hash = await bcrypt.hash(password, 4);
  await withClient(dbUrl, c => c.query('INSERT INTO users (email, password_hash) VALUES ($1, $2)', [email, hash]));
}

async function login(base, email, password) {
  const res = await fetch(base + '/api/auth/login', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password }),
  });
  return (res.headers.get('set-cookie') || '').split(';')[0];
}

function apiClient(base, cookie) {
  return async (method, url, body) => {
    const res = await fetch(base + url, {
      method,
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    let json = null;
    try { json = await res.json(); } catch { }
    return { status: res.status, body: json };
  };
}

/** WebSocket que acumula mensajes; waitFor(pred, ms) espera uno que cumpla pred. */
function wsCollector(port, cookie) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}`, { headers: { Cookie: cookie } });
    const messages = [];
    const waiters = [];
    ws.on('message', (data) => {
      const msg = JSON.parse(data.toString());
      messages.push(msg);
      for (const w of [...waiters]) {
        if (w.pred(msg)) { waiters.splice(waiters.indexOf(w), 1); clearTimeout(w.timer); w.resolve(msg); }
      }
    });
    ws.on('error', reject);
    ws.on('open', () => resolve({
      ws,
      messages,
      waitFor(pred, ms = 30000) {
        const hit = messages.find(pred);
        if (hit) return Promise.resolve(hit);
        return new Promise((res, rej) => {
          const w = { pred, resolve: res };
          w.timer = setTimeout(() => { waiters.splice(waiters.indexOf(w), 1); rej(new Error('Tiempo agotado esperando mensaje WS')); }, ms);
          waiters.push(w);
        });
      },
      clear() { messages.length = 0; },
      close() { ws.close(); },
    }));
  });
}

/** Copia una fixture a una carpeta temporal (para escribir .env sin versionarlos). */
function copyFixture(name) {
  const src = path.join(ROOT, 'tests', 'fixtures', name);
  const dest = fs.mkdtempSync(path.join(os.tmpdir(), `satellite-fx-${name.replace(/[^a-z0-9]/gi, '')}-`));
  fs.cpSync(src, dest, { recursive: true });
  return dest;
}

module.exports = {
  ROOT, withClient, createTempDb, freePort, startServer, stopServer, createUser, login, apiClient, wsCollector, copyFixture,
};
