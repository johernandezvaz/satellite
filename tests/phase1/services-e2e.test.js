'use strict';

// Punta a punta de apps con servicios: migración, validación de registro, ciclo de vida y eventos WS.
// Se omite si no hay Postgres.

const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const H = require('../helpers/e2e');

const EMAIL = 'servicios.prueba@ejemplo.com';
const PASSWORD = 'Prueba-Servicios-Segura-1';

let tmp = null;
let srv = null;
let api, ws;
let fixtureDir;
let legacyPort, webPort;

function initDbTwice(url) {
  return spawnSync(process.execPath, ['-e',
    "const db=require('./db');db.initDB().then(()=>db.initDB()).then(()=>db.close()).then(()=>process.exit(0),e=>{console.error(e.message);process.exit(1)})"],
  { cwd: H.ROOT, env: { ...process.env, DATABASE_URL: url }, encoding: 'utf8' });
}

before(async () => {
  tmp = await H.createTempDb('satellite_svc');
  if (!tmp) return;
  fixtureDir = H.copyFixture('nextjs');
  fs.writeFileSync(path.join(fixtureDir, '.env'), 'FIXTURE_VAR=desde-env\nDATABASE_URL=postgresql://usuario:password@localhost:5432/fixture_next\n');
  legacyPort = await H.freePort();
  webPort = await H.freePort();

  // Esquema anterior a los servicios, con una app registrada.
  await H.withClient(tmp.url, async (c) => {
    await c.query(`CREATE TABLE apps (
      id TEXT PRIMARY KEY, name TEXT NOT NULL, path TEXT NOT NULL,
      port INTEGER NOT NULL UNIQUE, package_manager TEXT NOT NULL DEFAULT 'npm',
      db_type TEXT, db_name TEXT, created_at TIMESTAMPTZ DEFAULT NOW())`);
    await c.query(`INSERT INTO apps (id, name, path, port, package_manager, db_type, db_name)
      VALUES ('vieja', 'App Vieja', $1, $2, 'pnpm', 'PostgreSQL', 'vieja_db')`, [fixtureDir, legacyPort]);
  });
});

after(async () => {
  if (ws) ws.close();
  if (srv) {
    await api('POST', '/api/apps/nueva/stop').catch(() => { });
    await H.stopServer(srv);
  }
  if (tmp) await tmp.drop();
});

describe('Apps con servicios (punta a punta)', () => {
  it('la migración se puede aplicar varias veces', async (t) => {
    if (!tmp) return t.skip('Postgres no disponible');
    const r = initDbTwice(tmp.url);
    assert.equal(r.status, 0, r.stderr);
    const rows = await H.withClient(tmp.url, c => c.query('SELECT app_id, role, kind, cwd, port, package_manager, db_type, db_name FROM app_services'));
    assert.deepEqual(rows.rows, [{
      app_id: 'vieja', role: 'web', kind: 'nextjs', cwd: '.', port: legacyPort,
      package_manager: 'pnpm', db_type: 'PostgreSQL', db_name: 'vieja_db',
    }]);
    const stack = await H.withClient(tmp.url, c => c.query("SELECT stack FROM apps WHERE id = 'vieja'"));
    assert.equal(stack.rows[0].stack, 'nextjs');
    // Una tercera vez (al arrancar el servidor) tampoco duplica.
    assert.equal(initDbTwice(tmp.url).status, 0);
    const count = await H.withClient(tmp.url, c => c.query('SELECT COUNT(*)::int AS n FROM app_services'));
    assert.equal(count.rows[0].n, 1);
  });

  it('arranca el servidor e inicia sesión', async (t) => {
    if (!tmp) return t.skip('Postgres no disponible');
    srv = await H.startServer(tmp.url);
    await H.createUser(tmp.url, EMAIL, PASSWORD);
    const cookie = await H.login(srv.base, EMAIL, PASSWORD);
    assert.ok(cookie);
    api = H.apiClient(srv.base, cookie);
    ws = await H.wsCollector(srv.port, cookie);
    const init = await ws.waitFor(m => m.type === 'init');
    const vieja = init.apps.find(a => a.id === 'vieja');
    assert.equal(vieja.stack, 'nextjs');
    assert.equal(vieja.services[0].port, legacyPort);
    assert.equal(vieja.state.status, 'stopped');
  });

  it('rechaza stacks y servicios inválidos con 400', async (t) => {
    if (!srv) return t.skip('Postgres no disponible');
    const base = { name: 'Mala', path: fixtureDir };
    const web = { role: 'web', kind: 'nextjs', cwd: '.', port: webPort, packageManager: 'npm' };
    const cases = [
      [{ ...base, stack: 'fastapi', services: [] }, /Stack no soportado/],
      [{ ...base, stack: 'nextjs+fastapi', services: [web] }, /requiere exactamente/],
      [{ ...base, stack: 'nextjs', services: [{ ...web, kind: 'flask' }] }, /requiere exactamente/],
      [{ ...base, stack: 'nextjs', services: [{ ...web, cwd: '../afuera' }] }, /dentro de la ruta/],
      [{ ...base, stack: 'nextjs', services: [{ ...web, cwd: 'no-existe' }] }, /no existe/],
      [{ ...base, stack: 'nextjs', services: [{ ...web, port: 4570 }] }, /reservado/],
      [{ ...base, stack: 'nextjs', services: [{ ...web, port: legacyPort }] }, /ya está en uso/],
      [{ ...base, stack: 'django', services: [{ role: 'api', kind: 'django', cwd: '.', port: webPort, entry: 'main:app' }] }, /proyecto\.wsgi:application/],
      [{ ...base, stack: 'nextjs+fastapi', services: [web, { role: 'api', kind: 'fastapi', cwd: '.', port: webPort, entry: 'main:app' }] }, /mismo puerto/],
      [{ ...base, stack: 'nextjs+fastapi', services: [web, { role: 'api', kind: 'fastapi', cwd: '.', port: webPort + 1, entry: 'main app' }] }, /entrada inválida/],
    ];
    for (const [body, re] of cases) {
      const r = await api('POST', '/api/apps', body);
      assert.equal(r.status, 400, JSON.stringify(body));
      assert.match(r.body.message, re);
    }
  });

  it('acepta el body viejo { name, path, port, packageManager } como stack nextjs', async (t) => {
    if (!srv) return t.skip('Postgres no disponible');
    const r = await api('POST', '/api/apps', { name: 'Nueva', path: fixtureDir, port: webPort, packageManager: 'npm' });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.app.id, 'nueva');
    assert.equal(r.body.app.stack, 'nextjs');
    assert.equal(r.body.app.services.length, 1);
    assert.deepEqual(r.body.app.services[0].database, { type: 'PostgreSQL', name: 'fixture_next' });
    assert.ok(!JSON.stringify(r.body).includes('password@'), 'no expone credenciales');
  });

  it('inicia y detiene un servicio con eventos status (con service) y app_status', async (t) => {
    if (!srv) return t.skip('Postgres no disponible');
    ws.clear();
    const r = await api('POST', '/api/apps/nueva/start');
    assert.equal(r.status, 200, JSON.stringify(r.body));
    await ws.waitFor(m => m.type === 'status' && m.id === 'nueva' && m.service === 'web' && m.status === 'running');
    await ws.waitFor(m => m.type === 'app_status' && m.id === 'nueva' && m.status === 'running');
    await ws.waitFor(m => m.type === 'error' && m.id === 'nueva' && m.service === 'web');

    // El hijo recibe PORT y PATH, pero no las claves del .env de Satellite. Satellite no inyecta el .env
    // a Next.js (Next lo carga por su cuenta; este fixture no es Next, así que no lo ve).
    const info = await (await fetch(`http://127.0.0.1:${webPort}/`)).json();
    assert.equal(info.port, webPort);
    assert.equal(info.fixtureVar, null);
    assert.equal(info.hasPath, true);
    assert.equal(info.hasSessionSecret, false);

    const errs = await api('GET', '/api/apps/nueva/errors?service=web');
    assert.ok(errs.body.errors.some(e => e.service === 'web' && /línea de error de prueba/.test(e.line)));
    assert.equal((await api('GET', '/api/apps/nueva/errors?service=api')).status, 400);
    assert.equal((await api('POST', '/api/apps/nueva/start?service=api')).status, 400);

    const edit = await api('PUT', '/api/apps/nueva', { name: 'Nueva editada' });
    assert.equal(edit.status, 400, 'no se edita corriendo');

    const stop = await api('POST', '/api/apps/nueva/stop?service=web');
    assert.equal(stop.status, 200, JSON.stringify(stop.body));
    await ws.waitFor(m => m.type === 'app_status' && m.id === 'nueva' && m.status === 'stopped');
    const list = await api('GET', '/api/apps');
    assert.equal(list.body.find(a => a.id === 'nueva').state.status, 'stopped');
  });

  it('edita con la app detenida y mantiene unicidad de puertos', async (t) => {
    if (!srv) return t.skip('Postgres no disponible');
    const clash = await api('PUT', '/api/apps/nueva', { port: legacyPort });
    assert.equal(clash.status, 400);
    const ok = await api('PUT', '/api/apps/nueva', { name: 'Nueva editada', packageManager: 'pnpm' });
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
    assert.equal(ok.body.app.name, 'Nueva editada');
    assert.equal(ok.body.app.services[0].packageManager, 'pnpm');
    assert.equal(ok.body.app.services[0].port, webPort);
  });
});
