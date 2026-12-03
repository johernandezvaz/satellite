'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { discoverEnvFiles, resolveEnvPath, resolveExistingEnvFile, gitIgnoredMap } = require('../../lib/env-discovery');
const { atomicWrite, createBackupStore } = require('../../lib/env-store');

function tmpDir(prefix = 'satellite-envf-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}
function put(root, rel, content = 'A=1\n') {
  const full = path.join(root, ...rel.split('/'));
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, content);
}

test('descubrimiento: encuentra .env y .env.*, salta carpetas excluidas y respeta 4 niveles', () => {
  const root = tmpDir();
  put(root, '.env');
  put(root, '.env.local');
  put(root, '.env.example');
  put(root, 'backend/.env');
  put(root, 'a/b/c/d/.env'); // 4 niveles: sí
  put(root, 'a/b/c/d/e/.env'); // 5 niveles: no
  put(root, 'environment.txt');
  put(root, '.envrc');
  put(root, 'x.env');
  for (const skip of ['node_modules', '.git', '.next', '.venv', 'venv', 'env', '__pycache__', 'dist', 'build', '.turbo', '.satellite-pids']) {
    put(root, `${skip}/.env`);
    put(root, `sub/${skip}/.env`);
  }
  assert.deepEqual(discoverEnvFiles(root), ['.env', '.env.example', '.env.local', 'backend/.env', 'a/b/c/d/.env']);
});

test('descubrimiento: no sigue enlaces a carpetas fuera del proyecto', (t) => {
  const root = tmpDir();
  const outside = tmpDir('satellite-outside-');
  put(outside, '.env', 'SECRETO=fuera\n');
  put(root, '.env');
  let linked = false;
  try { fs.symlinkSync(outside, path.join(root, 'enlace'), 'junction'); linked = true; } catch { }
  try { fs.symlinkSync(path.join(outside, '.env'), path.join(root, '.env.link'), 'file'); linked = true; } catch { }
  if (!linked) return t.skip('el sistema no permite crear enlaces');
  assert.deepEqual(discoverEnvFiles(root), ['.env']);
  assert.throws(() => resolveExistingEnvFile(root, 'enlace/.env'), e => e.status === 400);
  if (fs.existsSync(path.join(root, '.env.link'))) {
    assert.throws(() => resolveExistingEnvFile(root, '.env.link'), e => e.status === 400);
  }
});

test('rutas: ".." o absolutas dan 400', () => {
  const root = tmpDir();
  put(root, '.env');
  for (const bad of ['../.env', 'a/../../.env', '/etc/.env', 'C:\\x\\.env', 'C:/x/.env', '\\\\srv\\share\\.env', './.env',
    'node_modules/.env', 'archivo.txt', 'a/b/c/d/e/.env', '', null, 42]) {
    assert.throws(() => resolveEnvPath(root, bad), e => e.status === 400, String(bad));
  }
  assert.deepEqual(resolveEnvPath(root, 'backend\\.env.local').rel, 'backend/.env.local');
  assert.throws(() => resolveExistingEnvFile(root, '.env.nope'), e => e.status === 404);
});

test('git check-ignore: null sin repositorio', async () => {
  const root = tmpDir();
  put(root, '.env');
  assert.equal(await gitIgnoredMap(root, ['.env']), null);
});

test('git check-ignore: marca ignorados y no ignorados', async (t) => {
  const root = tmpDir();
  const { execFileSync } = require('node:child_process');
  try { execFileSync('git', ['init', '-q'], { cwd: root, windowsHide: true }); } catch { return t.skip('git no disponible'); }
  put(root, '.gitignore', '.env\n');
  put(root, '.env');
  put(root, 'backend/.env.local');
  const m = await gitIgnoredMap(root, ['.env', 'backend/.env.local']);
  assert.equal(m.get('.env'), true);
  assert.equal(m.get('backend/.env.local'), false);
});

test('escritura atómica: si falla, el original queda intacto y no queda temporal', () => {
  const dir = tmpDir();
  const file = path.join(dir, '.env');
  fs.writeFileSync(file, 'ORIGINAL=1\n');
  const failing = { ...fs, renameSync: () => { const e = new Error('falla'); e.code = 'EIO'; throw e; } };
  assert.throws(() => atomicWrite(file, 'NUEVO=1\n', { fsImpl: failing }), /falla/);
  assert.equal(fs.readFileSync(file, 'utf8'), 'ORIGINAL=1\n');
  assert.deepEqual(fs.readdirSync(dir), ['.env']);

  const failWrite = { ...fs, writeFileSync: () => { throw new Error('disco lleno'); } };
  assert.throws(() => atomicWrite(file, 'NUEVO=1\n', { fsImpl: failWrite }), /disco lleno/);
  assert.equal(fs.readFileSync(file, 'utf8'), 'ORIGINAL=1\n');
  assert.deepEqual(fs.readdirSync(dir), ['.env']);

  const seen = [];
  const spy = { ...fs, renameSync: (a, b) => { seen.push([path.dirname(a), path.basename(b)]); return fs.renameSync(a, b); } };
  atomicWrite(file, 'NUEVO=1\n', { fsImpl: spy });
  assert.equal(fs.readFileSync(file, 'utf8'), 'NUEVO=1\n');
  assert.deepEqual(seen, [[dir, '.env']], 'el temporal está en la misma carpeta');
  assert.deepEqual(fs.readdirSync(dir), ['.env']);
});

test('respaldos: guarda, lista, lee y rota a los últimos 20', () => {
  const base = tmpDir();
  const store = createBackupStore(base);
  const names = [];
  for (let i = 0; i < 25; i++) names.push(store.save('mi-app', 'backend/.env', Buffer.from(`V=${i}\n`)));
  const list = store.list('mi-app', 'backend/.env');
  assert.equal(list.length, 20);
  assert.equal(store.read('mi-app', 'backend/.env', list[0].id).toString(), 'V=24\n', 'el primero es el más reciente');
  assert.equal(store.read('mi-app', 'backend/.env', list[19].id).toString(), 'V=5\n');
  assert.ok(fs.existsSync(path.join(base, 'mi-app', encodeURIComponent('backend/.env'))));
  assert.ok(!Number.isNaN(Date.parse(list[0].createdAt)));
  assert.throws(() => store.read('mi-app', 'backend/.env', '../../x.env'), e => e.status === 400);
  assert.throws(() => store.read('mi-app', 'backend/.env', '2020-01-01T00-00-00-000Z-000.env'), e => e.status === 404);
});
