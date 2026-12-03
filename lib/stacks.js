'use strict';

const fs = require('fs');
const path = require('path');

const STACKS = {
  'nextjs': [{ role: 'web', kind: 'nextjs' }],
  'nextjs+fastapi': [{ role: 'web', kind: 'nextjs' }, { role: 'api', kind: 'fastapi' }],
  'nextjs+flask': [{ role: 'web', kind: 'nextjs' }, { role: 'api', kind: 'flask' }],
  'fastapi': [{ role: 'api', kind: 'fastapi' }],
  'flask': [{ role: 'api', kind: 'flask' }],
  'django': [{ role: 'api', kind: 'django' }],
};

const STACK_LABELS = {
  'nextjs': 'Next.js',
  'nextjs+fastapi': 'Next.js + FastAPI',
  'nextjs+flask': 'Next.js + Flask',
  'fastapi': 'FastAPI',
  'flask': 'Flask',
  'django': 'Django',
};

const PYTHON_KINDS = new Set(['fastapi', 'flask', 'django']);

const START_ORDER = ['api', 'web'];

const SATELLITE_PORT = 4570;

const ENTRY_RE = /^[A-Za-z_]\w*(\.[A-Za-z_]\w*)*:[A-Za-z_]\w*(\(\))?$/;
const DJANGO_ENTRY_RE = /^[A-Za-z_]\w*(\.[A-Za-z_]\w*)*\.wsgi:application$/;

function sortForStart(services) {
  return [...services].sort((a, b) => START_ORDER.indexOf(a.role) - START_ORDER.indexOf(b.role));
}

function isDir(p) {
  try { return fs.statSync(p).isDirectory(); } catch { return false; }
}
function isFile(p) {
  try { return fs.statSync(p).isFile(); } catch { return false; }
}

function resolveCwdInside(appPath, cwd) {
  const rel = (cwd == null || cwd === '') ? '.' : String(cwd).trim();
  if (path.isAbsolute(rel) || path.win32.isAbsolute(rel)) return null;
  const root = path.resolve(appPath);
  const full = path.resolve(root, rel);
  const r = path.relative(root, full);
  if (r === '' ) return full;
  if (r.startsWith('..') || path.isAbsolute(r)) return null;
  return full;
}

function parsePort(v) {
  const n = typeof v === 'number' ? v : (typeof v === 'string' && /^\d+$/.test(v.trim()) ? parseInt(v, 10) : NaN);
  return Number.isInteger(n) && n >= 1024 && n <= 65535 ? n : null;
}

function normalizeLegacyBody(body) {
  if (!body || body.stack || body.services) return body;
  if (body.port === undefined && body.packageManager === undefined) return body;
  return {
    name: body.name,
    path: body.path,
    stack: 'nextjs',
    services: [{ role: 'web', kind: 'nextjs', cwd: '.', port: body.port, packageManager: body.packageManager || 'npm' }],
  };
}

function validateAppInput(input, opts = {}) {
  const fail = message => ({ ok: false, message });
  const body = normalizeLegacyBody(input) || {};

  const name = typeof body.name === 'string' ? body.name.trim() : '';
  const appPath = typeof body.path === 'string' ? body.path.trim() : '';
  if (!name || !appPath) return fail('Faltan campos requeridos (nombre y ruta)');
  if (!path.isAbsolute(appPath)) return fail('La ruta del proyecto debe ser absoluta');
  if (!isDir(appPath)) return fail(`La ruta no existe o no es una carpeta: ${appPath}`);

  const stack = body.stack;
  const spec = STACKS[stack];
  if (!spec) {
    return fail(`Stack no soportado: "${stack ?? ''}". Opciones válidas: ${Object.keys(STACKS).join(', ')}`);
  }

  const services = Array.isArray(body.services) ? body.services : null;
  if (!services) return fail('Falta la lista de servicios');
  const expected = spec.map(s => `${s.role}:${s.kind}`).sort();
  const got = services.map(s => `${s?.role}:${s?.kind}`).sort();
  if (expected.length !== got.length || expected.some((e, i) => e !== got[i])) {
    return fail(`El stack ${stack} requiere exactamente los servicios ${expected.join(', ')}; se recibieron ${got.join(', ') || 'ninguno'}`);
  }

  const reserved = new Set([SATELLITE_PORT, opts.satellitePort].filter(Boolean).map(Number));
  const seenPorts = new Set();
  const out = [];

  for (const s of services) {
    const who = `Servicio ${s.role} (${s.kind})`;
    const port = parsePort(s.port);
    if (!port) return fail(`${who}: puerto inválido (1024–65535)`);
    if (reserved.has(port)) return fail(`${who}: el puerto ${port} está reservado para Satellite`);
    if (seenPorts.has(port)) return fail(`Los servicios de una app no pueden usar el mismo puerto (${port})`);
    seenPorts.add(port);

    const cwd = (s.cwd == null || String(s.cwd).trim() === '') ? '.' : String(s.cwd).trim().replace(/\\/g, '/');
    const full = resolveCwdInside(appPath, cwd);
    if (!full) return fail(`${who}: la carpeta "${cwd}" debe estar dentro de la ruta del proyecto`);
    if (!isDir(full)) return fail(`${who}: la carpeta "${cwd}" no existe dentro del proyecto`);

    const svc = {
      role: s.role, kind: s.kind, cwd, port,
      packageManager: null, pythonPath: null, entry: null,
    };

    if (s.kind === 'nextjs') {
      const pm = s.packageManager || 'npm';
      if (!['npm', 'pnpm'].includes(pm)) return fail(`${who}: gestor de paquetes inválido (npm o pnpm)`);
      svc.packageManager = pm;
    }

    if (PYTHON_KINDS.has(s.kind)) {
      const entry = typeof s.entry === 'string' ? s.entry.trim() : '';
      if (!entry) return fail(`${who}: falta el punto de entrada`);
      if (s.kind === 'django') {
        if (!DJANGO_ENTRY_RE.test(entry)) return fail(`${who}: entrada inválida "${entry}" (formato: proyecto.wsgi:application)`);
      } else if (!ENTRY_RE.test(entry)) {
        return fail(`${who}: entrada inválida "${entry}" (formato: modulo:objeto o modulo:funcion())`);
      }
      svc.entry = entry;

      const pp = typeof s.pythonPath === 'string' ? s.pythonPath.trim() : '';
      if (pp) {
        if (!path.isAbsolute(pp)) return fail(`${who}: la ruta del intérprete Python debe ser absoluta`);
        if (!isFile(pp)) return fail(`${who}: no existe el intérprete Python ${pp}`);
        svc.pythonPath = pp;
      }

      // Lista ordenada opcional de .env que Satellite inyecta (el primero gana).
      if (s.envFiles != null && s.envFiles !== '') {
        const list = Array.isArray(s.envFiles) ? s.envFiles : String(s.envFiles).split(',');
        const files = list.map(f => String(f).trim()).filter(Boolean);
        for (const f of files) {
          if (!/^.env(.[A-Za-z0-9_.-]+)?$/.test(f)) return fail(`${who}: archivo .env inválido "${f}" (solo nombres como .env o .env.local, en la carpeta del servicio)`);
        }
        if (new Set(files).size !== files.length) return fail(`${who}: la lista de archivos .env tiene repetidos`);
        if (files.length > 10) return fail(`${who}: máximo 10 archivos .env`);
        if (files.length) svc.envFiles = files;
      }
    }
    out.push(svc);
  }

  return { ok: true, value: { name, path: appPath, stack, services: sortForStart(out) } };
}

function aggregateStatus(statuses) {
  if (!statuses.length) return 'stopped';
  if (statuses.includes('error')) return 'error';
  if (statuses.includes('starting')) return 'starting';
  if (statuses.every(s => s === 'running')) return 'running';
  if (statuses.every(s => s === 'stopped')) return 'stopped';
  return 'partial';
}

module.exports = {
  STACKS, STACK_LABELS, PYTHON_KINDS, START_ORDER, SATELLITE_PORT, ENTRY_RE,
  validateAppInput, normalizeLegacyBody, resolveCwdInside, aggregateStatus, sortForStart, parsePort,
};
