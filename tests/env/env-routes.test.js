'use strict';

// Rutas del editor de .env en proceso: Express real, sesión y BD falsas (no requiere Postgres).

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const express = require('express');

const { createEnvRoutes } = require('../../lib/env-routes');
const { createBackupStore } = require('../../lib/env-store');
const { createLoginRateLimiter } = require('../../lib/login-rate-limit');

const SECRET_VALUE = 'Sup3rS3cr3t-Valor-De-Prueba';
const NEW_SECRET = 'Otro-Valor-Nuevo-Secreto-77';

function tmpDir(prefix = 'satellite-envr-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

async function setup({ status = 'stopped' } = {}) {
  const root = tmpDir();
  fs.mkdirSync(path.join(root, 'backend'));
  fs.writeFileSync(path.join(root, '.env'), `\uFEFF# web\r\nPORT=3000\r\nNEXT_PUBLIC_API=http://x\r\nAPI_TOKEN=${SECRET_VALUE}\r\nAPP_NAME=demo\r\n`);
  fs.writeFileSync(path.join(root, '.env.local'), `API_TOKEN=${SECRET_VALUE}-local\n`);
  fs.writeFileSync(path.join(root, '.env.example'), 'PORT=\nAPI_TOKEN=\nFALTANTE=\n');
  fs.writeFileSync(path.join(root, 'backend', '.env'), `DATABASE_URL=postgresql://u:` + SECRET_VALUE + `@h:5432/api_db\nDEBUG=1\n`);

  const appData = {
    id: 'demo', name: 'Demo', path: root, stack: 'nextjs+fastapi',
    services: [
      { role: 'web', kind: 'nextjs', cwd: '.', port: 4551 },
      { role: 'api', kind: 'fastapi', cwd: 'backend', port: 4552 },
    ],
  };
  const auditRows = [];
  const events = [];
  const refreshed = [];
  const session = { userId: 1, userEmail: 'admin@example.test' };
  const fakeDb = {
    getUserById: async id => (id === 1 ? { id: 1, email: session.userEmail, password_hash: 'clave-correcta' } : null),
    verifyPassword: async (pw, hash) => pw === hash,
    insertEnvAudit: async (row) => { auditRows.push({ ...row, id: auditRows.length + 1, createdAt: new Date().toISOString() }); },
    getEnvAudit: async appId => auditRows.filter(r => r.appId === appId).reverse(),
    transaction: async (fn) => {
      const snapshot = auditRows.length;
      try { return await fn({}); } catch (err) { auditRows.length = snapshot; throw err; }
    },
  };
  const app = express();
  app.use(express.json());
  app.use((req, res, next) => { req.session = session; next(); });
  const requireAuth = (req, res, next) => (req.session.userId ? next() : res.status(401).json({}));
  const backupsDir = tmpDir('satellite-envb-');
  const limiter = createLoginRateLimiter({ max: 5, windowMs: 60_000 });
  createEnvRoutes({
    app, requireAuth, rateLimiter: limiter, db: fakeDb,
    findApp: id => (id === appData.id ? appData : null),
    resolveServiceCwd: (a, s) => path.resolve(a.path, s.cwd),
    serviceStatus: () => status,
    broadcast: m => events.push(m),
    refreshDatabases: async a => { refreshed.push(a.id); },
    backups: createBackupStore(backupsDir),
  });
  const server = await new Promise(r => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
  const base = `http://127.0.0.1:${server.address().port}`;
  const api = async (method, url, body) => {
    const res = await fetch(base + url, {
      method, headers: body ? { 'content-type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    let json = null; try { json = JSON.parse(text); } catch { }
    return { status: res.status, body: json, text };
  };
  const confirm = () => api('POST', '/api/auth/confirm', { password: 'clave-correcta' });
  const close = () => { limiter.stop(); return new Promise(r => server.close(r)); };
  return { root, appData, api, confirm, close, auditRows, events, refreshed, session, backupsDir };
}

test('listado y contenido nunca devuelven valores secretos', async (t) => {
  const ctx = await setup();
  t.after(ctx.close);
  const list = await ctx.api('GET', '/api/apps/demo/env-files');
  assert.equal(list.status, 200);
  assert.ok(!list.text.includes(SECRET_VALUE));
  const byFile = Object.fromEntries(list.body.files.map(f => [f.file, f]));
  assert.deepEqual(Object.keys(byFile).sort(), ['.env', '.env.example', '.env.local', 'backend/.env']);
  assert.equal(byFile['.env'].service, 'web');
  assert.equal(byFile['backend/.env'].service, 'api');
  assert.equal(byFile['.env'].count, 4);
  assert.equal(byFile['.env.example'].template, true);
  assert.equal(byFile['.env'].gitIgnored, null, 'sin git');
  assert.deepEqual(byFile['.env'].loadedBy.map(l => [l.role, l.precedence, l.injected]), [['web', 3, false]]);
  assert.deepEqual(byFile['backend/.env'].loadedBy.map(l => [l.role, l.precedence, l.injected]), [['api', 1, true]]);
  assert.deepEqual(byFile['.env.example'].loadedBy, []);

  for (const file of ['.env', '.env.local', 'backend/.env']) {
    const c = await ctx.api('GET', `/api/apps/demo/env-files/content?file=${encodeURIComponent(file)}`);
    assert.equal(c.status, 200, c.text);
    assert.ok(!c.text.includes(SECRET_VALUE), `contenido de ${file} sin secretos`);
    assert.match(c.body.etag, /^[0-9a-f]{64}$/);
  }
  const c = (await ctx.api('GET', '/api/apps/demo/env-files/content?file=.env')).body;
  const v = Object.fromEntries(c.variables.map(x => [x.key, x]));
  assert.equal(v.PORT.value, '3000', 'PORT va en claro');
  assert.equal(v.NEXT_PUBLIC_API.value, 'http://x');
  assert.equal(v.API_TOKEN.value, undefined);
  assert.equal(v.API_TOKEN.masked, '••••••');
  assert.equal(v.API_TOKEN.length, null, 'secreto sin longitud real');
  assert.equal(v.APP_NAME.length, 4);
  assert.deepEqual(v.API_TOKEN.overriddenBy, [{ role: 'web', file: '.env.local' }]);
  assert.deepEqual(v.APP_NAME.overriddenBy, []);
  assert.equal(c.bom, true);
  assert.equal(c.eol, 'CRLF');
  assert.deepEqual(c.template, { file: '.env.example', missing: ['FALTANTE'], extra: ['NEXT_PUBLIC_API', 'APP_NAME'] });
  assert.equal(ctx.auditRows.length, 0, 'leer enmascarado no se audita');
});

test('reveal y PATCH sin confirmación dan 403 reauth_required', async (t) => {
  const ctx = await setup();
  t.after(ctx.close);
  const etag = (await ctx.api('GET', '/api/apps/demo/env-files/content?file=.env')).body.etag;
  const calls = [
    ['POST', '/api/apps/demo/env-files/reveal', { file: '.env', key: 'API_TOKEN' }],
    ['PATCH', '/api/apps/demo/env-files', { file: '.env', etag, changes: [{ op: 'set', key: 'APP_NAME', value: 'x' }] }],
    ['POST', '/api/apps/demo/env-files/create', { file: 'backend/.env.local' }],
    ['POST', '/api/apps/demo/env-files/restore', { file: '.env', backup: '2020-01-01T00-00-00-000Z-000.env' }],
    ['GET', '/api/apps/demo/env-files/raw?file=.env'],
    ['PUT', '/api/apps/demo/env-files/raw', { file: '.env', etag, content: 'A=1' }],
  ];
  for (const [m, url, body] of calls) {
    const r = await ctx.api(m, url, body);
    assert.equal(r.status, 403, `${m} ${url}`);
    assert.equal(r.body.reauth_required, true);
    assert.ok(!r.text.includes(SECRET_VALUE));
  }
  assert.ok(fs.readFileSync(path.join(ctx.root, '.env'), 'utf8').includes('APP_NAME=demo'), 'no se escribió nada');
  assert.ok(!fs.existsSync(path.join(ctx.root, 'backend', '.env.local')));

  // La confirmación caduca a los 5 minutos.
  assert.equal((await ctx.confirm()).status, 200);
  ctx.session.reauthAt -= 5 * 60 * 1000 + 1;
  assert.equal((await ctx.api('POST', '/api/apps/demo/env-files/reveal', { file: '.env', key: 'API_TOKEN' })).status, 403);
});

test('confirmación: contraseña incorrecta 401 y límite de intentos como el login', async (t) => {
  const ctx = await setup();
  t.after(ctx.close);
  assert.equal((await ctx.api('POST', '/api/auth/confirm', { password: 'mala' })).status, 401);
  assert.equal((await ctx.api('GET', '/api/auth/confirm')).body.confirmed, false);
  for (let i = 0; i < 4; i++) await ctx.api('POST', '/api/auth/confirm', { password: 'mala' });
  const limited = await ctx.api('POST', '/api/auth/confirm', { password: 'clave-correcta' });
  assert.equal(limited.status, 429);
});

test('reveal devuelve una sola clave y se audita sin valor', async (t) => {
  const ctx = await setup();
  t.after(ctx.close);
  await ctx.confirm();
  const r = await ctx.api('POST', '/api/apps/demo/env-files/reveal', { file: '.env', key: 'API_TOKEN' });
  assert.equal(r.status, 200);
  assert.deepEqual(Object.keys(r.body).sort(), ['key', 'line', 'success', 'value']);
  assert.equal(r.body.value, SECRET_VALUE);
  assert.equal((await ctx.api('POST', '/api/apps/demo/env-files/reveal', { file: '.env', key: 'NOPE' })).status, 404);
  assert.deepEqual(ctx.auditRows.map(a => [a.action, a.key, a.file, a.userEmail]), [['reveal', 'API_TOKEN', '.env', 'admin@example.test']]);
});

test('PATCH escribe solo lo indicado, respalda, audita sin valores y emite env_update', async (t) => {
  const ctx = await setup({ status: 'running' });
  t.after(ctx.close);
  await ctx.confirm();
  const before = fs.readFileSync(path.join(ctx.root, '.env'), 'utf8');
  const etag = (await ctx.api('GET', '/api/apps/demo/env-files/content?file=.env')).body.etag;
  const r = await ctx.api('PATCH', '/api/apps/demo/env-files', {
    file: '.env', etag,
    changes: [
      { op: 'set', key: 'API_TOKEN', value: NEW_SECRET },
      { op: 'set', key: 'NUEVA', value: 'con espacio # y hash' },
      { op: 'rename', key: 'APP_NAME', newKey: 'APP_TITLE' },
      { op: 'set', key: 'NEXT_PUBLIC_API', value: 'http://y' },
    ],
  });
  assert.equal(r.status, 200, r.text);
  assert.ok(!r.text.includes(NEW_SECRET));
  const after = fs.readFileSync(path.join(ctx.root, '.env'), 'utf8');
  assert.equal(after, `\uFEFF# web\r\nPORT=3000\r\nNEXT_PUBLIC_API=http://y\r\nAPI_TOKEN=${NEW_SECRET}\r\nAPP_TITLE=demo\r\nNUEVA='con espacio # y hash'\r\n`);
  assert.notEqual(r.body.etag, etag);
  assert.deepEqual(r.body.restartRequired, ['web']);
  assert.equal(r.body.rebuildRequired, true);
  assert.deepEqual(ctx.events, [{ type: 'env_update', appId: 'demo', file: '.env' }]);
  assert.deepEqual(ctx.refreshed, ['demo']);

  const backups = (await ctx.api('GET', '/api/apps/demo/env-files/backups?file=.env')).body.backups;
  assert.equal(backups.length, 1);
  const backupFile = fs.readdirSync(path.join(ctx.backupsDir, 'demo', '.env'))[0];
  assert.equal(fs.readFileSync(path.join(ctx.backupsDir, 'demo', '.env', backupFile), 'utf8'), before, 'el respaldo es el contenido anterior');

  assert.deepEqual(ctx.auditRows.map(a => [a.action, a.key]), [
    ['set', 'API_TOKEN'], ['set', 'NUEVA'], ['rename', 'APP_NAME -> APP_TITLE'], ['set', 'NEXT_PUBLIC_API'],
  ]);
  const auditText = JSON.stringify(ctx.auditRows);
  for (const v of [SECRET_VALUE, NEW_SECRET, 'con espacio']) assert.ok(!auditText.includes(v), `la auditoría no contiene ${v}`);

  // Python: backend/.env lo carga la api.
  const e2 = (await ctx.api('GET', '/api/apps/demo/env-files/content?file=backend/.env')).body.etag;
  const r2 = await ctx.api('PATCH', '/api/apps/demo/env-files', { file: 'backend/.env', etag: e2, changes: [{ op: 'delete', key: 'DEBUG' }] });
  assert.deepEqual(r2.body.restartRequired, ['api']);
  assert.equal(r2.body.rebuildRequired, false);
  assert.equal(fs.readFileSync(path.join(ctx.root, 'backend', '.env'), 'utf8'), `DATABASE_URL=postgresql://u:` + SECRET_VALUE + `@h:5432/api_db\n`);
});

test('PATCH con etag viejo da 409 y no escribe; datos inválidos dan 400', async (t) => {
  const ctx = await setup();
  t.after(ctx.close);
  await ctx.confirm();
  const etag = (await ctx.api('GET', '/api/apps/demo/env-files/content?file=.env')).body.etag;
  fs.appendFileSync(path.join(ctx.root, '.env'), 'EXTERNO=1\r\n');
  const snapshot = fs.readFileSync(path.join(ctx.root, '.env'), 'utf8');
  const r = await ctx.api('PATCH', '/api/apps/demo/env-files', { file: '.env', etag, changes: [{ op: 'set', key: 'APP_NAME', value: 'x' }] });
  assert.equal(r.status, 409);
  assert.equal(fs.readFileSync(path.join(ctx.root, '.env'), 'utf8'), snapshot);
  assert.equal(ctx.auditRows.length, 0);
  assert.equal((await ctx.api('GET', '/api/apps/demo/env-files/backups?file=.env')).body.backups.length, 0);

  const fresh = (await ctx.api('GET', '/api/apps/demo/env-files/content?file=.env')).body.etag;
  const bad = [
    [{ op: 'set', key: '1MALA', value: 'x' }],
    [{ op: 'set', key: 'A B', value: 'x' }],
    [{ op: 'set', key: 'API_TOKEN', value: '••••••' }],
    [{ op: 'set', key: 'X' }],
    [{ op: 'rename', key: 'APP_NAME', newKey: 'PORT' }],
    [{ op: 'delete', key: 'NO_EXISTE' }],
    [{ op: 'drop', key: 'PORT' }],
    [],
  ];
  for (const changes of bad) {
    const x = await ctx.api('PATCH', '/api/apps/demo/env-files', { file: '.env', etag: fresh, changes });
    assert.equal(x.status, 400, JSON.stringify(changes));
  }
  assert.equal(fs.readFileSync(path.join(ctx.root, '.env'), 'utf8'), snapshot);
  assert.equal(ctx.auditRows.length, 0);
});

test('rutas con ".." o absolutas dan 400 en todos los endpoints', async (t) => {
  const ctx = await setup();
  t.after(ctx.close);
  await ctx.confirm();
  const outside = path.join(path.dirname(ctx.root), '.env');
  for (const file of ['../.env', 'backend/../../.env', outside, '/etc/.env', 'C:\\Windows\\.env', 'node_modules/.env', 'package.json']) {
    const q = encodeURIComponent(file);
    const rs = [
      await ctx.api('GET', `/api/apps/demo/env-files/content?file=${q}`),
      await ctx.api('GET', `/api/apps/demo/env-files/backups?file=${q}`),
      await ctx.api('GET', `/api/apps/demo/env-files/raw?file=${q}`),
      await ctx.api('POST', '/api/apps/demo/env-files/reveal', { file, key: 'A' }),
      await ctx.api('PATCH', '/api/apps/demo/env-files', { file, etag: 'x', changes: [{ op: 'set', key: 'A', value: '1' }] }),
      await ctx.api('POST', '/api/apps/demo/env-files/create', { file }),
      await ctx.api('POST', '/api/apps/demo/env-files/restore', { file, backup: 'x' }),
      await ctx.api('PUT', '/api/apps/demo/env-files/raw', { file, etag: 'x', content: '' }),
    ];
    for (const r of rs) assert.equal(r.status, 400, `${file}: ${r.text}`);
  }
  assert.ok(!fs.existsSync(outside));
});

test('crear desde plantilla, rotación a 20 respaldos y restaurar', async (t) => {
  const ctx = await setup();
  t.after(ctx.close);
  await ctx.confirm();
  const c = await ctx.api('POST', '/api/apps/demo/env-files/create', { file: 'backend/.env.local', fromTemplate: '.env.example' });
  assert.equal(c.status, 200, c.text);
  assert.equal(fs.readFileSync(path.join(ctx.root, 'backend', '.env.local'), 'utf8'), 'PORT=\nAPI_TOKEN=\nFALTANTE=\n');
  assert.equal((await ctx.api('POST', '/api/apps/demo/env-files/create', { file: 'backend/.env.local' })).status, 409);
  assert.equal((await ctx.api('POST', '/api/apps/demo/env-files/create', { file: 'no-existe/.env' })).status, 400);

  let etag = c.body.etag;
  for (let i = 0; i < 22; i++) {
    const r = await ctx.api('PATCH', '/api/apps/demo/env-files', { file: 'backend/.env.local', etag, changes: [{ op: 'set', key: 'N', value: String(i) }] });
    assert.equal(r.status, 200, r.text);
    etag = r.body.etag;
  }
  const list = (await ctx.api('GET', '/api/apps/demo/env-files/backups?file=backend/.env.local')).body.backups;
  assert.equal(list.length, 20);

  const oldest = list[list.length - 1]; // contenido con N=1
  const r = await ctx.api('POST', '/api/apps/demo/env-files/restore', { file: 'backend/.env.local', backup: oldest.id });
  assert.equal(r.status, 200, r.text);
  assert.match(fs.readFileSync(path.join(ctx.root, 'backend', '.env.local'), 'utf8'), /^N=1$/m);
  const after = (await ctx.api('GET', '/api/apps/demo/env-files/backups?file=backend/.env.local')).body.backups;
  assert.equal(after.length, 20);
  assert.equal(after[0].id > list[0].id, true, 'restaurar respaldó el estado actual');
  assert.deepEqual(ctx.auditRows.filter(a => ['create', 'restore'].includes(a.action)).map(a => a.action), ['create', 'restore']);
  const audit = (await ctx.api('GET', '/api/apps/demo/env-audit')).body.events;
  assert.equal(audit[0].action, 'restore');
});

test('modo crudo: conserva BOM y CRLF, respeta etag y audita solo claves', async (t) => {
  const ctx = await setup();
  t.after(ctx.close);
  await ctx.confirm();
  const raw = await ctx.api('GET', '/api/apps/demo/env-files/raw?file=.env');
  assert.equal(raw.status, 200);
  assert.ok(!raw.body.content.includes('\r') && !raw.body.content.startsWith('\uFEFF'));
  const content = raw.body.content.replace('APP_NAME=demo', 'APP_NAME=otra').concat(`EXTRA=${NEW_SECRET}\n`);
  const r = await ctx.api('PUT', '/api/apps/demo/env-files/raw', { file: '.env', etag: raw.body.etag, content });
  assert.equal(r.status, 200, r.text);
  const disk = fs.readFileSync(path.join(ctx.root, '.env'), 'utf8');
  assert.ok(disk.startsWith('\uFEFF# web\r\n') && disk.endsWith(`EXTRA=${NEW_SECRET}\r\n`) && !/[^\r]\n/.test(disk));
  assert.equal((await ctx.api('PUT', '/api/apps/demo/env-files/raw', { file: '.env', etag: raw.body.etag, content })).status, 409);
  assert.deepEqual(ctx.auditRows.map(a => [a.action, a.key]), [['reveal', '*'], ['set', 'APP_NAME'], ['set', 'EXTRA']]);
  assert.ok(!JSON.stringify(ctx.auditRows).includes(NEW_SECRET));
  assert.ok(!JSON.stringify(ctx.auditRows).includes(SECRET_VALUE));
});
