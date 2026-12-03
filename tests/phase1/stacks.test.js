'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { validateAppInput, aggregateStatus, resolveCwdInside, STACKS } = require('../../lib/stacks');

function project(...dirs) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'satellite-stack-'));
  for (const d of dirs) fs.mkdirSync(path.join(root, d), { recursive: true });
  return root;
}

const web = (o = {}) => ({ role: 'web', kind: 'nextjs', cwd: 'frontend', port: 4552, packageManager: 'pnpm', ...o });
const api = (kind, o = {}) => ({ role: 'api', kind, cwd: 'backend', port: 4553, entry: 'main:app', pythonPath: null, ...o });

test('stacks: los 6 stacks válidos se aceptan', () => {
  const root = project('frontend', 'backend');
  const ok = [
    { stack: 'nextjs', services: [web()] },
    { stack: 'nextjs+fastapi', services: [web(), api('fastapi')] },
    { stack: 'nextjs+flask', services: [web(), api('flask', { entry: 'app:create_app()' })] },
    { stack: 'fastapi', services: [api('fastapi')] },
    { stack: 'flask', services: [api('flask', { cwd: '.', entry: 'app:create_app()' })] },
    { stack: 'django', services: [api('django', { entry: 'miproyecto.wsgi:application' })] },
  ];
  for (const body of ok) {
    const r = validateAppInput({ name: 'X', path: root, ...body });
    assert.equal(r.ok, true, `${body.stack}: ${r.message}`);
  }
  assert.deepEqual(Object.keys(STACKS).sort(), ['django', 'fastapi', 'flask', 'nextjs', 'nextjs+fastapi', 'nextjs+flask']);
});

test('stacks: el orden de servicios queda api primero', () => {
  const root = project('frontend', 'backend');
  const r = validateAppInput({ name: 'X', path: root, stack: 'nextjs+fastapi', services: [web(), api('fastapi')] });
  assert.deepEqual(r.value.services.map(s => s.role), ['api', 'web']);
});

test('stacks: combinaciones inválidas se rechazan', () => {
  const root = project('frontend', 'backend');
  const bad = [
    [{ stack: 'fastapi+django', services: [api('fastapi')] }, /Stack no soportado/],
    [{ stack: 'fastapi', services: [web(), api('fastapi')] }, /requiere exactamente/],
    [{ stack: 'flask', services: [api('fastapi')] }, /requiere exactamente/],
    [{ stack: 'nextjs+django', services: [web(), api('django')] }, /Stack no soportado/],
    [{ stack: 'nextjs', services: [web(), api('fastapi')] }, /requiere exactamente/],
    [{ stack: 'nextjs+fastapi', services: [web(), api('flask')] }, /requiere exactamente/],
    [{ stack: 'nextjs+fastapi', services: [web(), web({ port: 4554 })] }, /requiere exactamente/],
    [{ stack: 'django', services: [] }, /requiere exactamente/],
    [{ stack: 'nextjs' }, /Falta la lista/],
  ];
  for (const [body, re] of bad) {
    const r = validateAppInput({ name: 'X', path: root, ...body });
    assert.equal(r.ok, false, JSON.stringify(body));
    assert.match(r.message, re);
  }
});

test('stacks: puertos, cwd, entry y gestor de paquetes', () => {
  const root = project('frontend', 'backend');
  const v = (stack, services) => validateAppInput({ name: 'X', path: root, stack, services });
  assert.match(v('nextjs+fastapi', [web({ port: 4553 }), api('fastapi')]).message, /mismo puerto/);
  assert.match(v('nextjs', [web({ port: 4570 })]).message, /reservado/);
  assert.match(v('nextjs', [web({ port: 80 })]).message, /puerto inválido/);
  assert.match(v('nextjs', [web({ cwd: '..' })]).message, /dentro de la ruta/);
  assert.match(v('nextjs', [web({ cwd: 'frontend/../../x' })]).message, /dentro de la ruta/);
  assert.match(v('nextjs', [web({ cwd: 'C:\\otra' })]).message, /dentro de la ruta/);
  assert.match(v('nextjs', [web({ packageManager: 'yarn' })]).message, /gestor/);
  assert.match(v('nextjs+fastapi', [web(), api('fastapi', { entry: 'main' })]).message, /entrada inválida/);
  assert.match(v('nextjs+fastapi', [web(), api('fastapi', { entry: '' })]).message, /falta el punto de entrada/);
  assert.match(v('nextjs+flask', [web(), api('flask', { pythonPath: 'C:\\no\\existe\\python.exe' })]).message, /intérprete/);
  assert.equal(v('nextjs+fastapi', [web(), api('fastapi', { entry: 'app.main:create_app()' })]).ok, true);
  assert.match(validateAppInput({ name: 'X', path: path.join(root, 'nope'), stack: 'nextjs', services: [web()] }).message, /no existe/);
});

test('stacks: el body viejo se trata como nextjs', () => {
  const root = project();
  const r = validateAppInput({ name: 'X', path: root, port: '4551', packageManager: 'pnpm' });
  assert.equal(r.ok, true, r.message);
  assert.equal(r.value.stack, 'nextjs');
  assert.deepEqual(r.value.services[0], {
    role: 'web', kind: 'nextjs', cwd: '.', port: 4551, packageManager: 'pnpm', pythonPath: null, entry: null,
  });
});

test('resolveCwdInside', () => {
  const root = path.resolve(os.tmpdir(), 'app');
  assert.equal(resolveCwdInside(root, '.'), root);
  assert.equal(resolveCwdInside(root, 'backend'), path.join(root, 'backend'));
  assert.equal(resolveCwdInside(root, '../x'), null);
  assert.equal(resolveCwdInside(root, '/etc'), null);
});

test('estado agregado', () => {
  assert.equal(aggregateStatus(['running', 'running']), 'running');
  assert.equal(aggregateStatus(['stopped', 'stopped']), 'stopped');
  assert.equal(aggregateStatus(['running', 'stopped']), 'partial');
  assert.equal(aggregateStatus(['running', 'starting']), 'starting');
  assert.equal(aggregateStatus(['running', 'error']), 'error');
  assert.equal(aggregateStatus(['starting', 'error']), 'error');
  assert.equal(aggregateStatus(['running']), 'running');
});
