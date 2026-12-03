'use strict';


const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');

const VENV_DIRS = ['.venv', 'venv', 'env'];

function venvCandidates(cwd, platform = process.platform) {
  const p = platform === 'win32' ? path.win32 : path.posix;
  return VENV_DIRS.map(d => (platform === 'win32'
    ? p.join(cwd, d, 'Scripts', 'python.exe')
    : p.join(cwd, d, 'bin', 'python')));
}

function findVenvPython(cwd, { platform = process.platform, existsSync = fs.existsSync } = {}) {
  return venvCandidates(cwd, platform).find(c => existsSync(c)) || null;
}

function resolvePython(service, app, ctx) {
  const existsSync = ctx.existsSync || fs.existsSync;
  const cwd = ctx.resolveCwd(app, service);
  if (service.pythonPath) {
    if (!existsSync(service.pythonPath)) throw new Error(`No existe el intérprete Python configurado: ${service.pythonPath}`);
    return service.pythonPath;
  }
  const found = findVenvPython(cwd, { platform: ctx.platform, existsSync });
  if (!found) {
    throw new Error(`No se encontró entorno virtual en ${cwd} (se buscó ${VENV_DIRS.join(', ')}). Crea uno con "python -m venv .venv" o indica el intérprete.`);
  }
  return found;
}

const PYTHON_ENV = { PYTHONUNBUFFERED: '1', PYTHONIOENCODING: 'utf-8' };

function pythonEnv(service, app, ctx) {
  return ctx.buildEnv(app, service, PYTHON_ENV);
}

function checkModule(python, moduleName, { cwd, env, pipName = moduleName, run = execFile } = {}) {
  return new Promise((resolve) => {
    run(python, ['-c', `import ${moduleName}`], { cwd, env, windowsHide: true, timeout: 30000 }, (err) => {
      if (!err) return resolve({ ok: true });
      resolve({
        ok: false,
        message: `Falta "${pipName}" en el entorno virtual (${python}). Instálalo con:\n"${python}" -m pip install ${pipName}`,
      });
    });
  });
}

function makePreflight(moduleName) {
  return async (service, app, ctx) => {
    const python = resolvePython(service, app, ctx);
    return checkModule(python, moduleName, {
      cwd: ctx.resolveCwd(app, service),
      env: pythonEnv(service, app, ctx),
      run: ctx.execFile,
    });
  };
}

const LEVEL_PREFIX = /^(?:\[[^\]]*\]\s*)?(?:\d{4}-\d{2}-\d{2}[ T][\d:,.]+\s*)?(?:-\s*)?/;

function classifyPythonLine(line) {
  const rest = line.replace(LEVEL_PREFIX, '');
  if (/^(ERROR|CRITICAL)\b/.test(rest)) return 'error';
  if (/^Traceback \(most recent call last\):/.test(line)) return 'error';
  if (/^(WARNING|WARN)\b/.test(rest)) return 'warn';
  return 'info';
}

function toPosix(p) { return p.split(path.sep).join('/').replace(/\\/g, '/'); }

function requirementsChanged(service, app, ctx, changedFiles = []) {
  const reqAbs = path.join(ctx.resolveCwd(app, service), 'requirements.txt');
  const rel = toPosix(path.relative(path.resolve(app.path), reqAbs));
  return changedFiles.some(f => toPosix(f).toLowerCase() === rel.toLowerCase());
}

function pipInstallStep(python, service, app, ctx) {
  return {
    label: 'pip install -r requirements.txt',
    file: python,
    args: ['-m', 'pip', 'install', '-r', 'requirements.txt'],
    cwd: ctx.resolveCwd(app, service),
    env: pythonEnv(service, app, ctx),
    timeoutMs: 10 * 60 * 1000,
  };
}

function parseEntry(entry) {
  const factory = /\(\)$/.test(entry);
  return { target: factory ? entry.slice(0, -2) : entry, factory };
}

module.exports = {
  VENV_DIRS, venvCandidates, findVenvPython, resolvePython, pythonEnv, PYTHON_ENV, checkModule, makePreflight,
  classifyPythonLine, requirementsChanged, pipInstallStep, parseEntry,
};
