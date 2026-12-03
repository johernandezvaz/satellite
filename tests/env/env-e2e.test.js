'use strict';

// Editor de .env de punta a punta con Postgres real: migración, reauth, PATCH, WS env_update y
// búsqueda del valor de prueba en toda la tabla env_audit. Se omite si no hay Postgres.

const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const H = require('../helpers/e2e');

const EMAIL = 'env.prueba@ejemplo.com';
const PASSWORD = 'Prueba-Env-Segura-12345';
const SECRET = 'Valor-Secreto-E2E-9f3k2';
const NEW_SECRET = 'Nuevo-Secreto-E2E-x81mq';

let tmp = null;
let srv = null;
let api, ws, dir, appId;

before(async () => {
  tmp = await H.createTempDb('satellite_env');
  if (!tmp) return;
  dir = H.copyFixture('nextjs-fastapi');
  fs.writeFileSync(path.join(dir, 'frontend', '.env'), `NEXT_PUBLIC_API=http://x\r\nAPI_TOKEN=${SECRET}\r\n`);
  fs.writeFileSync(path.join(dir, 'backend', '.env'), `DATABASE_URL=postgresql://u:` + SECRET + `@localhost:5432/env_db\n`);
  srv = await H.startServer(tmp.url);
  await H.createUser(tmp.url, EMAIL, PASSWORD);
  const cookie = await H.login(srv.base, EMAIL, PASSWORD);
  api = H.apiClient(srv.base, cookie);
  ws = await H.wsCollector(srv.port, cookie);
  const [p1, p2] = [await H.freePort(), await H.freePort()];
  const r = await api('POST', '/api/apps', {
    name: 'Env E2E', path: dir, stack: 'nextjs+fastapi',
    services: [
      { role: 'web', kind: 'nextjs', cwd: 'frontend', port: p1, packageManager: 'npm' },
      { role: 'api', kind: 'fastapi', cwd: 'backend', port: p2, entry: 'main:app', envFiles: ['.env.local', '.env'] },
    ],
  });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  appId = r.body.app.id;
});

after(async () => {
  if (ws) ws.close();
  if (srv) await H.stopServer(srv);
  if (tmp) await tmp.drop();
  if (appId) fs.rmSync(path.join(H.ROOT, '.satellite-env-backups', encodeURIComponent(appId)), { recursive: true, force: true });
});

describe('Editor de .env (punta a punta)', () => {
  it('migra env_audit y env_files; env_files se guarda por servicio', async (t) => {
    if (!srv) return t.skip('Postgres no disponible');
    const cols = await H.withClient(tmp.url, c => c.query(
      `SELECT table_name, column_name FROM information_schema.columns WHERE table_name IN ('env_audit','app_services')`));
    const names = cols.rows.map(r => `${r.table_name}.${r.column_name}`);
    for (const c of ['env_audit.user_email', 'env_audit.key', 'env_audit.action', 'app_services.env_files']) assert.ok(names.includes(c), c);
    const apps = (await api('GET', '/api/apps')).body;
    const svc = apps.find(a => a.id === appId).services.find(s => s.role === 'api');
    assert.deepEqual(svc.envFiles, ['.env.local', '.env']);
  });

  it('listado y contenido sin secretos; reveal y PATCH sin confirmación dan 403', async (t) => {
    if (!srv) return t.skip('Postgres no disponible');
    const list = await api('GET', `/api/apps/${appId}/env-files`);
    assert.equal(list.status, 200);
    assert.ok(!JSON.stringify(list.body).includes(SECRET));
    assert.deepEqual(list.body.files.map(f => [f.file, f.service]).sort(), [['backend/.env', 'api'], ['frontend/.env', 'web']]);
    const c = await api('GET', `/api/apps/${appId}/env-files/content?file=frontend/.env`);
    assert.ok(!JSON.stringify(c.body).includes(SECRET));
    const r1 = await api('POST', `/api/apps/${appId}/env-files/reveal`, { file: 'frontend/.env', key: 'API_TOKEN' });
    assert.equal(r1.status, 403);
    assert.equal(r1.body.reauth_required, true);
    const r2 = await api('PATCH', `/api/apps/${appId}/env-files`, { file: 'frontend/.env', etag: c.body.etag, changes: [{ op: 'delete', key: 'API_TOKEN' }] });
    assert.equal(r2.status, 403);
    assert.equal((await api('GET', `/api/apps/${appId}/env-files/content?file=../.env`)).status, 400);
  });

  it('con confirmación: reveal, PATCH, env_update y env_audit sin valores', async (t) => {
    if (!srv) return t.skip('Postgres no disponible');
    assert.equal((await api('POST', '/api/auth/confirm', { password: 'incorrecta' })).status, 401);
    assert.equal((await api('POST', '/api/auth/confirm', { password: PASSWORD })).status, 200);
    const rev = await api('POST', `/api/apps/${appId}/env-files/reveal`, { file: 'frontend/.env', key: 'API_TOKEN' });
    assert.equal(rev.body.value, SECRET);

    const { etag } = (await api('GET', `/api/apps/${appId}/env-files/content?file=frontend/.env`)).body;
    const p = await api('PATCH', `/api/apps/${appId}/env-files`, {
      file: 'frontend/.env', etag, changes: [{ op: 'set', key: 'API_TOKEN', value: NEW_SECRET }, { op: 'set', key: 'NEXT_PUBLIC_API', value: 'http://y' }],
    });
    assert.equal(p.status, 200, JSON.stringify(p.body));
    assert.equal(p.body.rebuildRequired, true);
    assert.equal(fs.readFileSync(path.join(dir, 'frontend', '.env'), 'utf8'), `NEXT_PUBLIC_API=http://y\r\nAPI_TOKEN=${NEW_SECRET}\r\n`);
    const evt = await ws.waitFor(m => m.type === 'env_update' && m.appId === appId, 5000);
    assert.deepEqual(evt, { type: 'env_update', appId, file: 'frontend/.env' });
    assert.ok(!ws.messages.some(m => JSON.stringify(m).includes(NEW_SECRET) || JSON.stringify(m).includes(SECRET)));
    assert.equal((await api('PATCH', `/api/apps/${appId}/env-files`, { file: 'frontend/.env', etag, changes: [{ op: 'delete', key: 'API_TOKEN' }] })).status, 409);

    const rows = await H.withClient(tmp.url, c => c.query('SELECT * FROM env_audit'));
    const dump = JSON.stringify(rows.rows);
    for (const v of [SECRET, NEW_SECRET, 'http://y']) assert.ok(!dump.includes(v), `env_audit no contiene ${v}`);
    assert.deepEqual(rows.rows.map(r => [r.action, r.key, r.user_email]).sort(), [
      ['reveal', 'API_TOKEN', EMAIL], ['set', 'API_TOKEN', EMAIL], ['set', 'NEXT_PUBLIC_API', EMAIL],
    ].sort());
    const audit = await api('GET', `/api/apps/${appId}/env-audit`);
    assert.equal(audit.body.events.length, 3);
  });
});
