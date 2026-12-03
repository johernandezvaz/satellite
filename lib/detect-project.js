'use strict';

const fs = require('fs');
const path = require('path');
const { findVenvPython } = require('./runners/python');
const { SATELLITE_PORT } = require('./stacks');

const SUBDIRS = ['frontend', 'web', 'client', 'backend', 'api', 'server'];
const ENTRY_FILES = ['main.py', 'app.py', 'app/main.py', 'src/main.py', 'wsgi.py'];
const PORT_RANGE = { from: 4551, to: 4561 };

function readText(file) {
  try { return fs.readFileSync(file, 'utf8'); } catch { return null; }
}
function exists(file) {
  try { fs.accessSync(file); return true; } catch { return false; }
}
function isDir(p) {
  try { return fs.statSync(p).isDirectory(); } catch { return false; }
}

function detectNext(dir, cwd, warnings) {
  const text = readText(path.join(dir, 'package.json'));
  if (!text) return null;
  let pkg;
  try { pkg = JSON.parse(text); } catch {
    warnings.push(`${cwd}/package.json no es JSON válido`);
    return null;
  }
  if (!pkg.dependencies || !pkg.dependencies.next) return null;
  let packageManager = 'npm';
  if (exists(path.join(dir, 'pnpm-lock.yaml'))) packageManager = 'pnpm';
  else if (!exists(path.join(dir, 'package-lock.json'))) {
    warnings.push(`No se encontró pnpm-lock.yaml ni package-lock.json en "${cwd}"; se sugiere npm.`);
  }
  if (!pkg.scripts || !pkg.scripts.serve) {
    warnings.push(`El package.json de "${cwd}" no tiene el script "serve"; Satellite ejecuta "${packageManager} run serve".`);
  }
  return { role: 'web', kind: 'nextjs', cwd, packageManager };
}

function pythonDeps(dir) {
  const req = readText(path.join(dir, 'requirements.txt')) || '';
  const pyproject = readText(path.join(dir, 'pyproject.toml')) || '';
  const has = (name) => new RegExp(`^\\s*${name}\\b`, 'im').test(req) ||
    new RegExp(`["']${name}\\b|^\\s*${name}\\s*=`, 'im').test(pyproject);
  return { fastapi: has('fastapi'), flask: has('flask'), django: has('django'), any: Boolean(req || pyproject) };
}

function findEntry(dir, ctor) {
  const assign = new RegExp(`^(\\w+)\\s*(?::\\s*[\\w.\\[\\]]+\\s*)?=\\s*(?:\\w+\\.)?${ctor}\\(`, 'm');
  const factory = /^def\s+create_app\s*\(/m;
  let factoryHit = null;
  for (const rel of ENTRY_FILES) {
    const text = readText(path.join(dir, ...rel.split('/')));
    if (!text) continue;
    const mod = rel.replace(/\.py$/, '').split('/').join('.');
    const m = text.match(assign);
    if (m) return `${mod}:${m[1]}`;
    if (!factoryHit && factory.test(text)) factoryHit = `${mod}:create_app()`;
  }
  return factoryHit;
}

function detectDjango(dir, cwd, warnings) {
  const manage = readText(path.join(dir, 'manage.py'));
  if (manage === null) return null;
  const m = manage.match(/DJANGO_SETTINGS_MODULE['"]\s*,\s*['"]([\w.]+)['"]/);
  let entry = null;
  if (m) {
    const parts = m[1].split('.');
    const idx = parts.indexOf('settings');
    const project = (idx > 0 ? parts.slice(0, idx) : parts.slice(0, -1)).join('.');
    if (project) {
      entry = `${project}.wsgi:application`;
      if (!exists(path.join(dir, ...project.split('.'), 'wsgi.py'))) {
        warnings.push(`No se encontró ${project.split('.').join('/')}/wsgi.py en "${cwd}"; revisa la entrada.`);
      }
    }
  }
  if (!entry) warnings.push(`No se pudo leer DJANGO_SETTINGS_MODULE de manage.py en "${cwd}"; indica la entrada (proyecto.wsgi:application).`);
  return { role: 'api', kind: 'django', cwd, entry, pythonPath: null };
}

function detectPythonApi(dir, cwd, warnings) {
  const deps = pythonDeps(dir);
  let kind = null;
  if (deps.fastapi) kind = 'fastapi';
  else if (deps.flask) kind = 'flask';
  if (!kind) return null;
  if (deps.fastapi && deps.flask) warnings.push(`"${cwd}" menciona FastAPI y Flask; se sugiere FastAPI.`);
  const entry = findEntry(dir, kind === 'fastapi' ? 'FastAPI' : 'Flask');
  if (!entry) warnings.push(`No se encontró la app ${kind === 'fastapi' ? 'FastAPI' : 'Flask'} en ${ENTRY_FILES.join(', ')} de "${cwd}"; indica la entrada.`);
  return { role: 'api', kind, cwd, entry, pythonPath: null };
}

function attachVenv(svc, dir, warnings, platform) {
  const python = findVenvPython(dir, { platform });
  svc.venv = python ? path.relative(dir, python) : null;
  if (!python) warnings.push(`No se encontró entorno virtual en "${svc.cwd}" (.venv, venv o env). Créalo e instala ${svc.kind === 'fastapi' ? 'uvicorn' : 'waitress'} antes de iniciar.`);
}

function detectProject(root, { platform = process.platform } = {}) {
  const warnings = [];
  const dirs = ['.', ...SUBDIRS].filter(d => isDir(path.join(root, d)));

  let web = null;
  let django = null;
  let pyApi = null;
  for (const cwd of dirs) {
    const dir = path.join(root, cwd);
    web = web || detectNext(dir, cwd, warnings);
    django = django || detectDjango(dir, cwd, warnings);
    pyApi = pyApi || detectPythonApi(dir, cwd, warnings);
  }

  const api = django || pyApi;
  if (api) attachVenv(api, path.join(root, api.cwd), warnings, platform);

  let stack = null;
  let services = [];
  if (web && pyApi && !django) {
    stack = `nextjs+${pyApi.kind}`;
    services = [web, pyApi];
  } else if (django && !web) {
    stack = 'django';
    services = [django];
  } else if (web && !api) {
    stack = 'nextjs';
    services = [web];
  } else if (web && django) {
    warnings.push('Se detectó Next.js + Django, combinación que Satellite aún no soporta.');
    services = [web, django];
  } else if (api) {
    warnings.push(`Se detectó ${api.kind === 'fastapi' ? 'FastAPI' : 'Flask'} sin Next.js, combinación que Satellite aún no soporta.`);
    services = [api];
  } else {
    warnings.push('No se reconoció Next.js, FastAPI, Flask ni Django en la raíz ni en frontend, web, client, backend, api o server.');
  }
  return { stack, services, warnings };
}

function suggestPorts(count, used, { reserved = [SATELLITE_PORT] } = {}) {
  const taken = new Set([...used, ...reserved].map(Number));
  const out = [];
  for (let p = PORT_RANGE.from; out.length < count && p <= 65535; p++) {
    if (!taken.has(p)) { out.push(p); taken.add(p); }
  }
  return out;
}

module.exports = { detectProject, suggestPorts, findEntry, SUBDIRS, PORT_RANGE };
