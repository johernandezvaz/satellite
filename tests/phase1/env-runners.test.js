'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { buildChildEnv, loadEnvFiles, serviceEnvFiles } = require('../../lib/env');
const { detectDatabase, parseConnectionString } = require('../../lib/detect-db');
const { resolveNodeTool, parseCmdShim, findOnPath } = require('../../lib/runners/resolve-bin');
const { nextjs } = require('../../lib/runners/nextjs');
const { lineSplitter, parseNetstatPid } = require('../../lib/lifecycle');

function tmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'satellite-test-'));
}

// Sistema de archivos falso para resolver binarios sin depender de la máquina.
function fakeFs(files) {
  const norm = p => path.win32.normalize(p).toLowerCase();
  const map = new Map(Object.entries(files).map(([k, v]) => [norm(k), v]));
  return {
    existsSync: p => map.has(norm(p)),
    readFileSync: p => { if (!map.has(norm(p))) throw new Error('ENOENT'); return map.get(norm(p)); },
  };
}

test('buildChildEnv: quita solo las claves del .env de Satellite y conserva PATH/SystemRoot', () => {
  const dir = tmpDir();
  fs.writeFileSync(path.join(dir, '.env'), 'APP_VAR=1\nDATABASE_URL=postgresql://u:password@h/app_db\n');
  fs.writeFileSync(path.join(dir, '.env.local'), 'APP_VAR=2\n');
  const env = buildChildEnv({
    baseEnv: { PATH: 'C:\\bin', SystemRoot: 'C:\\Windows', DATABASE_URL: 'postgresql://sat', SESSION_SECRET: 's', OTHER: 'x' },
    satelliteKeys: ['DATABASE_URL', 'SESSION_SECRET'],
    dir,
    files: ['.env.local', '.env'],
    extra: { PORT: '4551' },
  });
  assert.equal(env.PATH, 'C:\\bin');
  assert.equal(env.SystemRoot, 'C:\\Windows');
  assert.equal(env.OTHER, 'x');
  assert.equal(env.SESSION_SECRET, undefined);
  assert.equal(env.DATABASE_URL, 'postgresql://u:password@h/app_db', 'la de la app, no la de Satellite');
  assert.equal(env.APP_VAR, '2', '.env.local gana sobre .env');
  assert.equal(env.PORT, '4551');
});

test('buildChildEnv: sin .env propio no hereda DATABASE_URL de Satellite', () => {
  const env = buildChildEnv({
    baseEnv: { Path: 'C:\\bin', DATABASE_URL: 'postgresql://sat' },
    satelliteKeys: ['DATABASE_URL'],
    dir: tmpDir(),
  });
  assert.equal(env.DATABASE_URL, undefined);
  assert.equal(env.Path, 'C:\\bin');
});

test('loadEnvFiles: el primer archivo de la lista gana', () => {
  const dir = tmpDir();
  fs.writeFileSync(path.join(dir, '.env'), 'A=env\nB=env\nC=env');
  fs.writeFileSync(path.join(dir, '.env.local'), 'A=local');
  fs.writeFileSync(path.join(dir, '.env.development'), 'B=dev');
  assert.deepEqual(loadEnvFiles(dir, ['.env.local', '.env']), { A: 'local', B: 'env', C: 'env' });
  assert.deepEqual(loadEnvFiles(dir, ['.env.development', '.env.local', '.env']), { A: 'local', B: 'dev', C: 'env' });
});

test('serviceEnvFiles: Next.js no inyecta; Python usa .env.local, .env o env_files', () => {
  assert.deepEqual(serviceEnvFiles({ kind: 'nextjs' }), { files: ['.env.production.local', '.env.local', '.env.production', '.env'], injected: false });
  assert.deepEqual(serviceEnvFiles({ kind: 'fastapi' }), { files: ['.env.local', '.env'], injected: true });
  assert.deepEqual(serviceEnvFiles({ kind: 'django', envFiles: ['.env.production', '.env'] }), { files: ['.env.production', '.env'], injected: true });
  const dir = tmpDir();
  fs.writeFileSync(path.join(dir, '.env'), 'APP_VAR=1');
  const env = buildChildEnv({ baseEnv: { PATH: 'x' }, dir, files: [], extra: { PORT: '4551' } });
  assert.deepEqual(env, { PATH: 'x', PORT: '4551' }, 'sin lista no se inyecta nada');
});

test('detectDatabase no expone credenciales', () => {
  const dir = tmpDir();
  fs.writeFileSync(path.join(dir, '.env'), 'DATABASE_URL="postgresql://user:PASSWORD@db:5432/comedor?schema=public"');
  const r = detectDatabase(dir);
  assert.deepEqual(r, { type: 'PostgreSQL', name: 'comedor' });
  assert.ok(!JSON.stringify(r).includes("PASSWORD"));
  assert.deepEqual(parseConnectionString('file:./prisma/dev.db'), { type: 'SQLite', name: 'dev.db' });
  assert.deepEqual(detectDatabase(tmpDir()), { type: 'Unknown', name: 'No detectada' });
});

test('resolve-bin: npm usa el npm-cli.js que viene con node (Windows)', () => {
  const ffs = fakeFs({ 'C:\\node\\node_modules\\npm\\bin\\npm-cli.js': '' });
  const r = resolveNodeTool('npm', ['run', 'serve'], { platform: 'win32', execPath: 'C:\\node\\node.exe', env: { PATH: '' }, ...ffs });
  assert.equal(r.file, 'C:\\node\\node.exe');
  assert.deepEqual(r.args, ['C:\\node\\node_modules\\npm\\bin\\npm-cli.js', 'run', 'serve']);
});

test('resolve-bin: pnpm.exe standalone se lanza directo', () => {
  const ffs = fakeFs({ 'C:\\pnpm\\pnpm.exe': '' });
  const r = resolveNodeTool('pnpm', ['run', 'serve'], { platform: 'win32', execPath: 'C:\\node\\node.exe', env: { Path: 'C:\\other;C:\\pnpm' }, ...ffs });
  assert.deepEqual(r, { file: 'C:\\pnpm\\pnpm.exe', args: ['run', 'serve'] });
});

test('resolve-bin: pnpm.cmd de npm global resuelve el .cjs y lo corre con node', () => {
  const shim = '@IF EXIST "%~dp0\\node.exe" (\r\n  "%~dp0\\node.exe"  "%~dp0\\node_modules\\pnpm\\bin\\pnpm.cjs" %*\r\n) ELSE (\r\n  node  "%~dp0\\node_modules\\pnpm\\bin\\pnpm.cjs" %*\r\n)';
  const ffs = fakeFs({ 'C:\\npm\\pnpm.cmd': shim, 'C:\\npm\\node_modules\\pnpm\\bin\\pnpm.cjs': '' });
  const r = resolveNodeTool('pnpm', ['run', 'serve'], { platform: 'win32', execPath: 'C:\\node\\node.exe', env: { PATH: 'C:\\npm' }, ...ffs });
  assert.equal(r.file, 'C:\\node\\node.exe');
  assert.deepEqual(r.args, ['C:\\npm\\node_modules\\pnpm\\bin\\pnpm.cjs', 'run', 'serve']);
});

test('resolve-bin: shim de corepack', () => {
  const shim = '@SETLOCAL\r\n@IF EXIST "%dp0%\\node.exe" (SET "_prog=%dp0%\\node.exe") ELSE (SET "_prog=node")\r\n"%_prog%"  "%dp0%\\node_modules\\corepack\\dist\\pnpm.js" %*';
  const ffs = fakeFs({ 'C:\\node\\pnpm.cmd': shim, 'C:\\node\\node_modules\\corepack\\dist\\pnpm.js': '' });
  const r = resolveNodeTool('pnpm', [], { platform: 'win32', execPath: 'C:\\node\\node.exe', env: { PATH: 'C:\\node' }, ...ffs });
  assert.deepEqual(r.args, ['C:\\node\\node_modules\\corepack\\dist\\pnpm.js']);
});

test('resolve-bin: pnpm.cmd que apunta a un pnpm.exe (pnpm 10+)', () => {
  const shim = '@GOTO #_undefined_# 2>NUL || (TITLE %COMSPEC%) & "%~dp0\\..\\global\\v11\\abc\\node_modules\\pnpm\\pnpm.exe"  %*';
  assert.equal(parseCmdShim(shim, 'C:\\pnpm\\bin'), 'C:\\pnpm\\global\\v11\\abc\\node_modules\\pnpm\\pnpm.exe');
  const ffs = fakeFs({ 'C:\\pnpm\\bin\\pnpm.cmd': shim, 'C:\\pnpm\\global\\v11\\abc\\node_modules\\pnpm\\pnpm.exe': '' });
  const r = resolveNodeTool('pnpm', ['-v'], { platform: 'win32', execPath: 'C:\\node\\node.exe', env: { PATH: 'C:\\pnpm\\bin' }, ...ffs });
  assert.deepEqual(r, { file: 'C:\\pnpm\\global\\v11\\abc\\node_modules\\pnpm\\pnpm.exe', args: ['-v'] });
});

test('resolve-bin: error claro si no hay pnpm', () => {
  const ffs = fakeFs({});
  assert.throws(
    () => resolveNodeTool('pnpm', [], { platform: 'win32', execPath: 'C:\\node\\node.exe', env: { PATH: 'C:\\x' }, ...ffs }),
    /No se encontró pnpm.*corepack/,
  );
});

test('resolve-bin: en Linux se busca el binario en el PATH', () => {
  const files = new Set(['/usr/local/bin/pnpm']);
  const r = resolveNodeTool('pnpm', ['run', 'serve'], { platform: 'linux', env: { PATH: '/usr/bin:/usr/local/bin' }, existsSync: p => files.has(p) });
  assert.deepEqual(r, { file: '/usr/local/bin/pnpm', args: ['run', 'serve'] });
  assert.equal(findOnPath(['npm'], { platform: 'linux', env: { PATH: '/usr/bin' }, existsSync: () => false }), null);
});

test('runner nextjs: comando sin shell, cwd y env del servicio', () => {
  const ffs = fakeFs({ 'C:\\node\\node_modules\\npm\\bin\\npm-cli.js': '' });
  const ctx = {
    platform: 'win32', execPath: 'C:\\node\\node.exe', env: { PATH: '' }, ...ffs,
    resolveCwd: (app, s) => path.win32.resolve(app.path, s.cwd),
    buildEnv: () => ({ PORT: '4551' }),
  };
  const cmd = nextjs.buildCommand({ kind: 'nextjs', cwd: 'frontend', port: 4551, packageManager: 'npm' }, { path: 'C:\\apps\\x' }, ctx);
  assert.equal(cmd.file, 'C:\\node\\node.exe');
  assert.deepEqual(cmd.args.slice(1), ['run', 'serve']);
  assert.equal(cmd.cwd, 'C:\\apps\\x\\frontend');
  assert.deepEqual(nextjs.postUpdateSteps(), []);
  assert.equal(nextjs.classifyLine('Error: boom'), 'error');
  assert.equal(nextjs.classifyLine('  ✓ Ready in 2.1s'), 'info');
  assert.ok(nextjs.readyPatterns.some(p => p.test('✓ Ready in 812ms')));
});

test('lineSplitter une líneas partidas entre chunks', () => {
  const lines = [];
  const s = lineSplitter(l => lines.push(l));
  s.push('hola mu'); s.push('ndo\r\nsegunda\nter'); s.flush();
  assert.deepEqual(lines, ['hola mundo', 'segunda', 'ter']);
});

test('parseNetstatPid encuentra el PID en LISTENING', () => {
  const out = '  TCP    0.0.0.0:4551   0.0.0.0:0   LISTENING   1234\r\n  TCP    127.0.0.1:45510  0.0.0.0:0  LISTENING  999\r\n';
  assert.equal(parseNetstatPid(out, 4551), 1234);
  assert.equal(parseNetstatPid(out, 4552), null);
});
