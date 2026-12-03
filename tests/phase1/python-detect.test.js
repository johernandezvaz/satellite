'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { RUNNERS } = require('../../lib/runners');
const py = require('../../lib/runners/python');
const { createGrouper } = require('../../lib/log-classifier');
const { detectProject, suggestPorts } = require('../../lib/detect-project');
const { detectServiceDatabase } = require('../../lib/detect-db');
const { copyFixture } = require('../helpers/e2e');

// ── Contexto falso para construir comandos sin tocar disco ──
function ctxFor(platform, files = []) {
  const p = platform === 'win32' ? path.win32 : path.posix;
  const set = new Set(files.map(f => p.normalize(f)));
  return {
    platform,
    existsSync: f => set.has(p.normalize(f)),
    resolveCwd: (app, s) => p.resolve(app.path, s.cwd),
    buildEnv: (app, s, extra = {}) => ({ PORT: String(s.port), ...extra }),
  };
}

const WIN_APP = { path: 'C:\\apps\\comedor' };
const NIX_APP = { path: '/srv/comedor' };

test('venv: orden .venv, venv, env y rutas por plataforma', () => {
  assert.deepEqual(py.venvCandidates('C:\\a', 'win32'), [
    'C:\\a\\.venv\\Scripts\\python.exe', 'C:\\a\\venv\\Scripts\\python.exe', 'C:\\a\\env\\Scripts\\python.exe',
  ]);
  assert.deepEqual(py.venvCandidates('/a', 'linux'), ['/a/.venv/bin/python', '/a/venv/bin/python', '/a/env/bin/python']);
  const files = ['C:\\a\\venv\\Scripts\\python.exe', 'C:\\a\\env\\Scripts\\python.exe'];
  assert.equal(py.findVenvPython('C:\\a', { platform: 'win32', existsSync: f => files.includes(f) }), 'C:\\a\\venv\\Scripts\\python.exe');
  assert.equal(py.findVenvPython('C:\\a', { platform: 'win32', existsSync: () => false }), null);
});

test('venv: sin entorno virtual se marca error claro (no usa el Python global)', () => {
  const svc = { role: 'api', kind: 'fastapi', cwd: 'backend', port: 4553, entry: 'main:app' };
  assert.throws(() => RUNNERS.fastapi.buildCommand(svc, WIN_APP, ctxFor('win32')), /No se encontró entorno virtual en C:\\apps\\comedor\\backend/);
  assert.throws(
    () => RUNNERS.flask.buildCommand({ ...svc, kind: 'flask', pythonPath: 'C:\\no\\python.exe' }, WIN_APP, ctxFor('win32')),
    /No existe el intérprete/,
  );
});

test('fastapi: uvicorn sin --reload ni --workers (Windows y Linux)', () => {
  const svc = { role: 'api', kind: 'fastapi', cwd: 'backend', port: 4553, entry: 'main:app' };
  const win = RUNNERS.fastapi.buildCommand(svc, WIN_APP, ctxFor('win32', ['C:\\apps\\comedor\\backend\\.venv\\Scripts\\python.exe']));
  assert.equal(win.file, 'C:\\apps\\comedor\\backend\\.venv\\Scripts\\python.exe');
  assert.deepEqual(win.args, ['-m', 'uvicorn', 'main:app', '--host', '0.0.0.0', '--port', '4553']);
  assert.equal(win.cwd, 'C:\\apps\\comedor\\backend');
  assert.equal(win.env.PYTHONUNBUFFERED, '1');
  assert.equal(win.env.PYTHONIOENCODING, 'utf-8');
  assert.equal(win.env.PORT, '4553');

  const nix = RUNNERS.fastapi.buildCommand({ ...svc, entry: 'app.main:create_app()' }, NIX_APP, ctxFor('linux', ['/srv/comedor/backend/venv/bin/python']));
  assert.equal(nix.file, '/srv/comedor/backend/venv/bin/python');
  assert.deepEqual(nix.args, ['-m', 'uvicorn', 'app.main:create_app', '--host', '0.0.0.0', '--port', '4553', '--factory']);
  assert.ok(!nix.args.includes('--reload') && !nix.args.includes('--workers'));
});

test('flask y django: waitress (con --call para factories)', () => {
  const ctx = ctxFor('win32', ['C:\\apps\\comedor\\api\\venv\\Scripts\\python.exe', 'C:\\apps\\comedor\\.venv\\Scripts\\python.exe']);
  const flask = RUNNERS.flask.buildCommand({ role: 'api', kind: 'flask', cwd: 'api', port: 4554, entry: 'app:app' }, WIN_APP, ctx);
  assert.deepEqual(flask.args, ['-m', 'waitress', '--host=0.0.0.0', '--port=4554', 'app:app']);
  const factory = RUNNERS.flask.buildCommand({ role: 'api', kind: 'flask', cwd: 'api', port: 4554, entry: 'app:create_app()' }, WIN_APP, ctx);
  assert.deepEqual(factory.args, ['-m', 'waitress', '--host=0.0.0.0', '--port=4554', '--call', 'app:create_app']);
  const dj = RUNNERS.django.buildCommand({ role: 'api', kind: 'django', cwd: '.', port: 4555, entry: 'miproyecto.wsgi:application' }, WIN_APP, ctx);
  assert.equal(dj.file, 'C:\\apps\\comedor\\.venv\\Scripts\\python.exe');
  assert.deepEqual(dj.args, ['-m', 'waitress', '--host=0.0.0.0', '--port=4555', 'miproyecto.wsgi:application']);
  const nix = RUNNERS.django.buildCommand({ role: 'api', kind: 'django', cwd: '.', port: 4555, entry: 'miproyecto.wsgi:application' }, NIX_APP, ctxFor('linux', ['/srv/comedor/env/bin/python']));
  assert.equal(nix.file, '/srv/comedor/env/bin/python');
  assert.ok(RUNNERS.flask.readyPatterns.some(r => r.test('INFO:waitress:Serving on http://0.0.0.0:4554')));
  assert.ok(RUNNERS.fastapi.readyPatterns.some(r => r.test('INFO:     Application startup complete.')));
});

test('preflight: falta el paquete servidor → error con el comando exacto', async () => {
  const ctx = {
    ...ctxFor('win32', ['C:\\apps\\comedor\\backend\\.venv\\Scripts\\python.exe']),
    execFile: (file, args, opts, cb) => { assert.deepEqual(args, ['-c', 'import uvicorn']); cb(new Error('ModuleNotFoundError')); },
  };
  const r = await RUNNERS.fastapi.preflight({ role: 'api', kind: 'fastapi', cwd: 'backend', port: 4553, entry: 'main:app' }, WIN_APP, ctx);
  assert.equal(r.ok, false);
  assert.match(r.message, /Falta "uvicorn"/);
  assert.ok(r.message.includes('"C:\\apps\\comedor\\backend\\.venv\\Scripts\\python.exe" -m pip install uvicorn'));
  const ok = await RUNNERS.flask.preflight({ role: 'api', kind: 'flask', cwd: 'backend', port: 4553, entry: 'app:app' }, WIN_APP,
    { ...ctx, execFile: (f, a, o, cb) => { assert.deepEqual(a, ['-c', 'import waitress']); cb(null); } });
  assert.equal(ok.ok, true);
});

test('clasificación de logs Python por contenido', () => {
  const c = py.classifyPythonLine;
  assert.equal(c('INFO:     Uvicorn running on http://0.0.0.0:4553'), 'info');
  assert.equal(c('INFO:     127.0.0.1:5000 - "GET / HTTP/1.1" 200 OK'), 'info');
  assert.equal(c('ERROR:    Exception in ASGI application'), 'error');
  assert.equal(c('CRITICAL:root:se cayó'), 'error');
  assert.equal(c('[2026-12-03 10:00:00,123] ERROR in app: Exception on /boom [GET]'), 'error');
  assert.equal(c('2026-12-03 10:00:00,123 ERROR django.request: Internal Server Error'), 'error');
  assert.equal(c('WARNING:  StatReload detected changes'), 'warn');
  assert.equal(c('WARNING:fixture:aviso de arranque de prueba'), 'warn');
  assert.equal(c('Traceback (most recent call last):'), 'error');
  assert.equal(c('el valor de error: no es error de nivel'), 'info');
});

test('traceback de Python se agrupa como un solo error multilínea', () => {
  const g = createGrouper(RUNNERS.fastapi);
  const out = [];
  const lines = [
    'INFO:     127.0.0.1:5000 - "GET /boom HTTP/1.1" 500 Internal Server Error',
    'ERROR:    Exception in ASGI application',
    'Traceback (most recent call last):',
    '  File "C:\\x\\main.py", line 30, in boom',
    '    raise ValueError("fallo")',
    '',
    'During handling of the above exception, another exception occurred:',
    '',
    'Traceback (most recent call last):',
    '  File "C:\\x\\otro.py", line 3, in <module>',
    'ValueError: fallo',
    'INFO:     127.0.0.1:5001 - "GET / HTTP/1.1" 200 OK',
    'WARNING:  algo raro',
  ];
  for (const l of lines) out.push(...g.feed(l));
  out.push(...g.flush());
  const errors = out.filter(e => e.level === 'error');
  assert.equal(errors.length, 1);
  assert.equal(errors[0].multiline, true);
  assert.ok(errors[0].text.startsWith('ERROR:    Exception in ASGI application\nTraceback'));
  assert.ok(errors[0].text.endsWith('ValueError: fallo'));
  assert.ok(errors[0].text.includes('During handling'));
  assert.deepEqual(out.filter(e => e.level !== 'error').map(e => e.level), ['info', 'info', 'warn']);
});

test('traceback: línea de log no indentada corta un traceback incompleto y ERROR suelto se emite', () => {
  const g = createGrouper(RUNNERS.flask);
  const out = [];
  for (const l of ['Traceback (most recent call last):', '  File "a.py", line 1', 'INFO:waitress:Serving on http://0.0.0.0:1']) out.push(...g.feed(l));
  assert.equal(out.length, 2);
  assert.equal(out[0].level, 'error');
  assert.equal(out[1].level, 'info');
  out.length = 0;
  out.push(...g.feed('ERROR:root:fallo sin traceback'));
  assert.equal(g.hasPending(), true);
  out.push(...g.flush());
  assert.deepEqual(out, [{ level: 'error', text: 'ERROR:root:fallo sin traceback' }]);
});

test('Next.js no retiene errores (sin tracebacks) y conserva sus patrones', () => {
  const g = createGrouper(RUNNERS.nextjs);
  assert.deepEqual(g.feed('Error: Cannot find module x'), [{ level: 'error', text: 'Error: Cannot find module x' }]);
  assert.equal(g.hasPending(), false);
});

test('postUpdateSteps: pip solo si cambió requirements.txt; django migrate y collectstatic', () => {
  const root = copyFixture('django');
  const venvPy = path.join(root, '.venv', process.platform === 'win32' ? 'Scripts' : 'bin', process.platform === 'win32' ? 'python.exe' : 'python');
  fs.mkdirSync(path.dirname(venvPy), { recursive: true });
  fs.writeFileSync(venvPy, '');
  const ctx = {
    platform: process.platform,
    resolveCwd: (app, s) => path.resolve(app.path, s.cwd),
    buildEnv: (app, s, extra = {}) => ({ ...extra }),
  };
  const app = { path: root };
  const svc = { role: 'api', kind: 'django', cwd: '.', port: 4555, entry: 'miproyecto.wsgi:application' };
  let steps = RUNNERS.django.postUpdateSteps(svc, app, ctx, { changedFiles: ['miproyecto/urls.py'] });
  assert.deepEqual(steps.map(s => s.label), ['manage.py migrate --noinput', 'manage.py collectstatic --noinput']);
  assert.equal(steps[1].onFail, 'warn');
  assert.equal(steps[0].onFail, undefined);
  steps = RUNNERS.django.postUpdateSteps(svc, app, ctx, { changedFiles: ['requirements.txt'] });
  assert.equal(steps[0].label, 'pip install -r requirements.txt');
  assert.deepEqual(steps[0].args, ['-m', 'pip', 'install', '-r', 'requirements.txt']);
  assert.equal(steps[0].file, venvPy);

  // Sin STATIC_ROOT no hay collectstatic.
  const settings = path.join(root, 'miproyecto', 'settings.py');
  fs.writeFileSync(settings, fs.readFileSync(settings, 'utf8').replace(/^STATIC_ROOT.*$/m, ''));
  steps = RUNNERS.django.postUpdateSteps(svc, app, ctx, {});
  assert.deepEqual(steps.map(s => s.label), ['manage.py migrate --noinput']);
  // Aviso de WhiteNoise (informativo).
  assert.match(RUNNERS.django.notices(svc, app, ctx)[0], /WhiteNoise/);

  // FastAPI con requirements en subcarpeta.
  const fx = copyFixture('nextjs-fastapi');
  const fxPy = path.join(fx, 'backend', '.venv', process.platform === 'win32' ? 'Scripts' : 'bin', process.platform === 'win32' ? 'python.exe' : 'python');
  fs.mkdirSync(path.dirname(fxPy), { recursive: true });
  fs.writeFileSync(fxPy, '');
  const api = { role: 'api', kind: 'fastapi', cwd: 'backend', port: 4553, entry: 'main:app' };
  assert.deepEqual(RUNNERS.fastapi.postUpdateSteps(api, { path: fx }, ctx, { changedFiles: ['requirements.txt'] }), []);
  assert.equal(RUNNERS.fastapi.postUpdateSteps(api, { path: fx }, ctx, { changedFiles: ['backend/requirements.txt'] }).length, 1);
  assert.deepEqual(RUNNERS.nextjs.postUpdateSteps(), []);
});

test('autodetección: una carpeta de ejemplo por stack', () => {
  const fx = copyFixture('nextjs-fastapi');
  fs.mkdirSync(path.join(fx, 'backend', '.venv', 'Scripts'), { recursive: true });
  fs.writeFileSync(path.join(fx, 'backend', '.venv', 'Scripts', 'python.exe'), '');
  let r = detectProject(fx, { platform: 'win32' });
  assert.equal(r.stack, 'nextjs+fastapi');
  assert.deepEqual(r.services, [
    { role: 'web', kind: 'nextjs', cwd: 'frontend', packageManager: 'pnpm' },
    { role: 'api', kind: 'fastapi', cwd: 'backend', entry: 'main:app', pythonPath: null, venv: path.join('.venv', 'Scripts', 'python.exe') },
  ]);
  assert.deepEqual(r.warnings, []);

  r = detectProject(copyFixture('nextjs-flask'), { platform: 'win32' });
  assert.equal(r.stack, 'nextjs+flask');
  assert.equal(r.services[0].packageManager, 'npm');
  assert.equal(r.services[1].entry, 'app:create_app()');
  assert.equal(r.services[1].cwd, 'api');
  assert.equal(r.services[1].venv, null);
  assert.ok(r.warnings.some(w => /script "serve"/.test(w)));
  assert.ok(r.warnings.some(w => /No se encontró entorno virtual en "api"/.test(w)));

  r = detectProject(copyFixture('django'), { platform: 'win32' });
  assert.equal(r.stack, 'django');
  assert.deepEqual(r.services.map(s => [s.role, s.kind, s.cwd, s.entry]), [['api', 'django', '.', 'miproyecto.wsgi:application']]);

  r = detectProject(copyFixture('nextjs'), { platform: 'win32' });
  assert.equal(r.stack, 'nextjs');
  assert.deepEqual(r.services, [{ role: 'web', kind: 'nextjs', cwd: '.', packageManager: 'npm' }]);

  // FastAPI sin Next.js: stack "fastapi" con un solo servicio api.
  const solo = copyFixture('nextjs-fastapi');
  fs.rmSync(path.join(solo, 'frontend'), { recursive: true });
  r = detectProject(solo, { platform: 'win32' });
  assert.equal(r.stack, 'fastapi');
  assert.deepEqual(r.services.map(s => [s.role, s.kind, s.cwd, s.entry]), [['api', 'fastapi', 'backend', 'main:app']]);
  assert.ok(!r.warnings.some(w => /no soporta/.test(w)));

  // Flask sin Next.js: stack "flask".
  const soloFlask = copyFixture('nextjs-flask');
  for (const d of fs.readdirSync(soloFlask)) if (d !== 'api') fs.rmSync(path.join(soloFlask, d), { recursive: true });
  r = detectProject(soloFlask, { platform: 'win32' });
  assert.equal(r.stack, 'flask');
  assert.deepEqual(r.services.map(s => [s.role, s.kind, s.cwd, s.entry]), [['api', 'flask', 'api', 'app:create_app()']]);

  r = detectProject(fs.mkdtempSync(path.join(os.tmpdir(), 'satellite-vacio-')));
  assert.equal(r.stack, null);
  assert.ok(r.warnings[0].includes('No se reconoció'));
});

test('autodetección: puertos sugeridos desde 4551, saltando ocupados y el 4570', () => {
  assert.deepEqual(suggestPorts(2, new Set([4551, 4553])), [4552, 4554]);
  const all = new Set(); for (let p = 4551; p <= 4561; p++) all.add(p);
  assert.deepEqual(suggestPorts(2, all), [4562, 4563]);
  for (let p = 4562; p <= 4569; p++) all.add(p);
  assert.deepEqual(suggestPorts(1, all), [4571]);
});

test('BD por servicio: variables sueltas de Python y Django sin BD → null', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'satellite-db-'));
  fs.writeFileSync(path.join(dir, '.env'), 'DB_ENGINE=django.db.backends.postgresql\nDB_NAME=comedor\nDB_PASSWORD=PASSWORD\n');
  assert.deepEqual(detectServiceDatabase(dir, 'django'), { type: 'PostgreSQL', name: 'comedor' });
  assert.deepEqual(detectServiceDatabase(dir, 'nextjs'), { type: 'Unknown', name: 'No detectada' }, 'las sueltas solo aplican a Python');
  fs.writeFileSync(path.join(dir, '.env'), 'POSTGRES_DB=api_db\nPOSTGRES_PASSWORD=PASSWORD\n');
  assert.deepEqual(detectServiceDatabase(dir, 'fastapi'), { type: 'PostgreSQL', name: 'api_db' });
  fs.writeFileSync(path.join(dir, '.env'), 'MYSQL_DATABASE=tienda\n');
  assert.deepEqual(detectServiceDatabase(dir, 'flask'), { type: 'MySQL', name: 'tienda' });
  fs.writeFileSync(path.join(dir, '.env'), 'DATABASE_URL=sqlite:///./data/app.sqlite3\n');
  assert.deepEqual(detectServiceDatabase(dir, 'fastapi'), { type: 'SQLite', name: 'app.sqlite3' });
  fs.writeFileSync(path.join(dir, '.env'), 'DEBUG=1\n');
  assert.deepEqual(detectServiceDatabase(dir, 'django'), { type: null, name: null });
  for (const kind of ['django', 'fastapi']) {
    assert.ok(!JSON.stringify(detectServiceDatabase(dir, kind)).includes('PASSWORD'));
  }
});
