'use strict';

// Punta a punta con un FastAPI y un Flask mínimos (fixtures).
// Requiere Postgres y SATELLITE_TEST_PYTHON apuntando al python de un venv con
// fastapi, uvicorn, flask y waitress. Si falta algo, se omite.

const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const H = require('../helpers/e2e');

const EMAIL = 'python.prueba@ejemplo.com';
const PASSWORD = 'Prueba-Python-Segura-1';
const PYTHON = process.env.SATELLITE_TEST_PYTHON;

let tmp = null, srv = null, api, ws;
let skipReason = null;

function pythonReady() {
  if (!PYTHON) return 'SATELLITE_TEST_PYTHON no definido';
  if (!fs.existsSync(PYTHON)) return `No existe ${PYTHON}`;
  const r = spawnSync(PYTHON, ['-c', 'import fastapi, uvicorn, flask, waitress'], { encoding: 'utf8' });
  return r.status === 0 ? null : 'El venv de SATELLITE_TEST_PYTHON no tiene fastapi/uvicorn/flask/waitress';
}

function git(cwd, ...args) {
  const r = spawnSync('git', ['-c', 'user.name=Satellite Test', '-c', 'user.email=satellite-test@example.com', ...args], { cwd, encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
}

/** Copia una fixture de stack y reemplaza su frontend por el servidor Node mínimo. */
function stackProject(name, webDir) {
  const root = H.copyFixture(name);
  const web = path.join(root, webDir);
  fs.rmSync(web, { recursive: true, force: true });
  fs.cpSync(path.join(H.ROOT, 'tests', 'fixtures', 'nextjs'), web, { recursive: true });
  return root;
}

/** Convierte el proyecto en un clon de un repo bare para probar /update. */
function withGitRemote(root) {
  const bare = `${root}-remote.git`;
  git(path.dirname(root), 'init', '--bare', '-b', 'main', bare);
  git(root, 'init', '-b', 'main');
  git(root, 'add', '-A');
  git(root, 'commit', '-m', 'inicial');
  git(root, 'remote', 'add', 'origin', bare);
  git(root, 'push', 'origin', 'main');
  return bare;
}

before(async () => {
  skipReason = pythonReady();
  if (skipReason) return;
  tmp = await H.createTempDb('satellite_py');
  if (!tmp) { skipReason = 'Postgres no disponible'; return; }
  srv = await H.startServer(tmp.url);
  await H.createUser(tmp.url, EMAIL, PASSWORD);
  const cookie = await H.login(srv.base, EMAIL, PASSWORD);
  api = H.apiClient(srv.base, cookie);
  ws = await H.wsCollector(srv.port, cookie);
});

after(async () => {
  if (ws) ws.close();
  if (api) {
    for (const id of ['comedor-fastapi', 'comedor-flask']) await api('POST', `/api/apps/${id}/stop`).catch(() => { });
  }
  if (srv) await H.stopServer(srv);
  if (tmp) await tmp.drop();
});

async function waitStatus(id, service, status) {
  return ws.waitFor(m => m.type === 'status' && m.id === id && m.service === service && m.status === status, 60000);
}

describe('Python de punta a punta (FastAPI y Flask)', () => {
  let fastRoot, ports;

  it('detecta un proyecto Next.js + FastAPI y propone puertos', async (t) => {
    if (skipReason) return t.skip(skipReason);
    fastRoot = stackProject('nextjs-fastapi', 'frontend');
    fs.writeFileSync(path.join(fastRoot, 'backend', '.env'), 'FIXTURE_VAR=api\nPOSTGRES_DB=comedor_api\nPOSTGRES_PASSWORD=PASSWORD\n');
    const r = await api('POST', '/api/apps/detect', { path: fastRoot });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.stack, 'nextjs+fastapi');
    assert.equal(r.body.services[1].entry, 'main:app');
    assert.ok(r.body.warnings.some(w => /entorno virtual/.test(w)));
    ports = r.body.services.map(s => s.port);
    assert.equal(new Set(ports).size, 2);
    assert.ok(ports.every(p => p >= 4551 && p !== 4570));
    assert.equal((await api('POST', '/api/apps/detect', { path: 'relativa' })).status, 400);
  });

  it('registra, arranca api antes que web y expone estados agregados', async (t) => {
    if (skipReason) return t.skip(skipReason);
    const [webPort, apiPort] = ports;
    const reg = await api('POST', '/api/apps', {
      name: 'Comedor FastAPI', path: fastRoot, stack: 'nextjs+fastapi',
      services: [
        { role: 'web', kind: 'nextjs', cwd: 'frontend', port: webPort, packageManager: 'npm' },
        { role: 'api', kind: 'fastapi', cwd: 'backend', port: apiPort, entry: 'main:app', pythonPath: PYTHON },
      ],
    });
    assert.equal(reg.status, 200, JSON.stringify(reg.body));
    const apiSvc = reg.body.app.services.find(s => s.role === 'api');
    assert.deepEqual(apiSvc.database, { type: 'PostgreSQL', name: 'comedor_api' });
    assert.ok(!JSON.stringify(reg.body).includes('PASSWORD'));

    ws.clear();
    const start = await api('POST', '/api/apps/comedor-fastapi/start');
    assert.equal(start.status, 200, JSON.stringify(start.body));
    await waitStatus('comedor-fastapi', 'api', 'running');
    await waitStatus('comedor-fastapi', 'web', 'running');
    await ws.waitFor(m => m.type === 'app_status' && m.id === 'comedor-fastapi' && m.status === 'running', 30000);
    const starts = ws.messages.filter(m => m.type === 'status' && m.id === 'comedor-fastapi' && m.status === 'starting').map(m => m.service);
    assert.deepEqual(starts, ['api', 'web'], 'api arranca primero');

    const info = await (await fetch(`http://127.0.0.1:${apiPort}/`)).json();
    assert.equal(info.port, apiPort);
    assert.equal(info.unbuffered, '1');
    assert.equal(info.encoding, 'utf-8');
    assert.equal(info.has_session_secret, false);
    assert.equal(info.fixture_var, 'api');
  });

  it('agrupa el traceback de FastAPI en un solo error y no trata INFO/WARNING como error', async (t) => {
    if (skipReason) return t.skip(skipReason);
    const apiPort = ports[1];
    const res = await fetch(`http://127.0.0.1:${apiPort}/boom`);
    assert.equal(res.status, 500);
    const evt = await ws.waitFor(m => m.type === 'error' && m.id === 'comedor-fastapi' && m.service === 'api' && /ValueError/.test(m.error.line), 15000);
    assert.equal(evt.error.multiline, true);
    assert.match(evt.error.line, /Traceback \(most recent call last\):/);
    assert.match(evt.error.line, /ValueError: fallo de prueba ñandú$/);

    const errs = await api('GET', '/api/apps/comedor-fastapi/errors?service=api');
    assert.equal(errs.status, 200);
    assert.equal(errs.body.errors.length, 1, JSON.stringify(errs.body.errors.map(e => e.line.split('\n')[0])));
    assert.ok(errs.body.errors.every(e => e.service === 'api'));
    assert.ok(!errs.body.errors.some(e => /aviso de arranque|Uvicorn running|Application startup/.test(e.line)));
    const all = await api('GET', '/api/apps/comedor-fastapi/errors');
    assert.ok(all.body.errors.some(e => e.service === 'web'));
  });

  it('detener solo api deja la app en partial; luego se detiene todo', async (t) => {
    if (skipReason) return t.skip(skipReason);
    const stop = await api('POST', '/api/apps/comedor-fastapi/stop?service=api');
    assert.equal(stop.status, 200, JSON.stringify(stop.body));
    await ws.waitFor(m => m.type === 'app_status' && m.id === 'comedor-fastapi' && m.status === 'partial');
    const list = await api('GET', '/api/apps');
    const app = list.body.find(a => a.id === 'comedor-fastapi');
    assert.equal(app.state.status, 'partial');
    assert.equal(app.services.find(s => s.role === 'api').state.status, 'stopped');
    const stopAll = await api('POST', '/api/apps/comedor-fastapi/stop');
    assert.equal(stopAll.status, 200, JSON.stringify(stopAll.body));
    await ws.waitFor(m => m.type === 'app_status' && m.id === 'comedor-fastapi' && m.status === 'stopped');
    // El puerto quedó libre (tree-kill mató al hijo del launcher del venv).
    let freed = false;
    try { await fetch(`http://127.0.0.1:${ports[1]}/`); } catch { freed = true; }
    assert.ok(freed, 'el puerto del api debería estar libre');
  });

  it('actualizar: git pull una vez y pip install si cambió requirements.txt', async (t) => {
    if (skipReason) return t.skip(skipReason);
    const bare = withGitRemote(fastRoot);
    const other = `${fastRoot}-otro`;
    git(path.dirname(fastRoot), 'clone', bare, other);
    fs.appendFileSync(path.join(other, 'backend', 'requirements.txt'), '# cambio de prueba\n');
    git(other, 'commit', '-am', 'requirements');
    git(other, 'push', 'origin', 'main');

    ws.clear();
    const r = await api('POST', '/api/apps/comedor-fastapi/update');
    assert.equal(r.status, 200);
    assert.equal(r.body.success, true, r.body.output);
    assert.deepEqual(r.body.changedFiles, ['backend/requirements.txt']);
    const steps = ws.messages.filter(m => m.type === 'update' && m.status === 'step');
    assert.deepEqual(steps.map(s => `${s.service}:${s.phase}:${s.label}`), [
      'api:start:pip install -r requirements.txt', 'api:done:pip install -r requirements.txt',
    ]);
    assert.ok(ws.messages.some(m => m.type === 'update' && m.status === 'success'));

    // Sin cambios en requirements no hay pasos de Python.
    ws.clear();
    const again = await api('POST', '/api/apps/comedor-fastapi/update');
    assert.equal(again.body.success, true);
    assert.equal(ws.messages.filter(m => m.type === 'update' && m.status === 'step').length, 0);
  });

  it('Flask con factory (waitress --call) y su traceback agrupado', async (t) => {
    if (skipReason) return t.skip(skipReason);
    const root = stackProject('nextjs-flask', 'web');
    const det = await api('POST', '/api/apps/detect', { path: root });
    assert.equal(det.body.stack, 'nextjs+flask');
    const [webPort, apiPort] = det.body.services.map(s => s.port);
    const reg = await api('POST', '/api/apps', {
      name: 'Comedor Flask', path: root, stack: 'nextjs+flask',
      services: [
        { role: 'web', kind: 'nextjs', cwd: 'web', port: webPort, packageManager: 'npm' },
        { role: 'api', kind: 'flask', cwd: 'api', port: apiPort, entry: 'app:create_app()', pythonPath: PYTHON },
      ],
    });
    assert.equal(reg.status, 200, JSON.stringify(reg.body));
    const start = await api('POST', '/api/apps/comedor-flask/start?service=api');
    assert.equal(start.status, 200, JSON.stringify(start.body));
    await waitStatus('comedor-flask', 'api', 'running');
    await ws.waitFor(m => m.type === 'app_status' && m.id === 'comedor-flask' && m.status === 'partial');
    const info = await (await fetch(`http://127.0.0.1:${apiPort}/`)).json();
    assert.equal(info.kind, 'flask-fixture');
    assert.equal(info.unbuffered, '1');

    assert.equal((await fetch(`http://127.0.0.1:${apiPort}/boom`)).status, 500);
    const evt = await ws.waitFor(m => m.type === 'error' && m.id === 'comedor-flask' && /RuntimeError/.test(m.error.line), 15000);
    assert.equal(evt.error.multiline, true);
    // La línea ERROR de Flask (con el formato de logging que deje waitress) queda unida al traceback.
    assert.match(evt.error.line, /^.*ERROR.*Exception on \/boom \[GET\]\nTraceback \(most recent call last\):/);
    assert.match(evt.error.line, /RuntimeError: fallo de prueba en flask$/);
    const errs = await api('GET', '/api/apps/comedor-flask/errors?service=api');
    assert.equal(errs.body.errors.length, 1);

    const stop = await api('POST', '/api/apps/comedor-flask/stop');
    assert.equal(stop.status, 200, JSON.stringify(stop.body));
  });

  it('sin venv ni intérprete: el servicio queda en error con mensaje claro', async (t) => {
    if (skipReason) return t.skip(skipReason);
    const root = stackProject('nextjs-fastapi', 'frontend');
    const [webPort, apiPort] = [await H.freePort(), await H.freePort()];
    const reg = await api('POST', '/api/apps', {
      name: 'Sin Venv', path: root, stack: 'nextjs+fastapi',
      services: [
        { role: 'web', kind: 'nextjs', cwd: 'frontend', port: webPort, packageManager: 'npm' },
        { role: 'api', kind: 'fastapi', cwd: 'backend', port: apiPort, entry: 'main:app', pythonPath: null },
      ],
    });
    assert.equal(reg.status, 200, JSON.stringify(reg.body));
    const start = await api('POST', '/api/apps/sin-venv/start');
    assert.equal(start.status, 400);
    assert.match(start.body.results.api.message, /No se encontró entorno virtual en/);
    assert.equal(start.body.results.web.success, true, 'web arranca aunque api falle');
    await ws.waitFor(m => m.type === 'app_status' && m.id === 'sin-venv' && m.status === 'error');
    await waitStatus('sin-venv', 'web', 'running');
    await api('POST', '/api/apps/sin-venv/stop');
  });
});
