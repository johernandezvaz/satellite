'use strict';

const fs = require('fs');
const path = require('path');
const py = require('./python');
const { waitressArgs } = require('./flask');

function readText(file) {
  try { return fs.readFileSync(file, 'utf8'); } catch { return null; }
}

/** Módulo de settings declarado en manage.py (p. ej. "miproyecto.settings"), o null. Solo lee texto. */
function settingsModuleFromManage(cwd) {
  const text = readText(path.join(cwd, 'manage.py'));
  if (!text) return null;
  const m = text.match(/DJANGO_SETTINGS_MODULE['"]\s*,\s*['"]([\w.]+)['"]/);
  return m ? m[1] : null;
}

/** Archivos .py de settings (módulo o paquete). Solo se leen como texto, nunca se ejecutan. */
function settingsFiles(cwd, entry) {
  const mod = settingsModuleFromManage(cwd) || `${String(entry || '').split('.wsgi:')[0]}.settings`;
  const base = path.join(cwd, ...mod.split('.'));
  if (fs.existsSync(`${base}.py`)) return [`${base}.py`];
  try {
    return fs.readdirSync(base).filter(f => f.endsWith('.py')).map(f => path.join(base, f));
  } catch { return []; }
}

function settingsText(cwd, entry) {
  return settingsFiles(cwd, entry).map(readText).filter(Boolean).join('\n');
}

function definesStaticRoot(cwd, entry) {
  return /^\s*STATIC_ROOT\s*=/m.test(settingsText(cwd, entry));
}

function usesWhiteNoise(cwd, entry) {
  const sources = [
    readText(path.join(cwd, 'requirements.txt')),
    readText(path.join(cwd, 'pyproject.toml')),
    settingsText(cwd, entry),
  ];
  return sources.some(t => t && /whitenoise/i.test(t));
}

// python -m waitress --host=0.0.0.0 --port=<port> <proyecto>.wsgi:application
const django = {
  kind: 'django',
  label: 'Django',
  tracebacks: true,
  serverModule: 'waitress',
  readyPatterns: [/Serving on/],

  preflight: py.makePreflight('waitress'),

  buildCommand(service, app, ctx) {
    const python = py.resolvePython(service, app, ctx);
    return { file: python, args: waitressArgs(service, service.entry), cwd: ctx.resolveCwd(app, service), env: py.pythonEnv(service, app, ctx) };
  },

  classifyLine: py.classifyPythonLine,

  notices(service, app, ctx) {
    const cwd = ctx.resolveCwd(app, service);
    if (usesWhiteNoise(cwd, service.entry)) return [];
    return ['Con waitress, Django no sirve archivos estáticos por sí solo. El proyecto no parece usar WhiteNoise: los CSS/JS de /static/ (incluido el admin) pueden no cargar.'];
  },

  postUpdateSteps(service, app, ctx, { changedFiles = [] } = {}) {
    const python = py.resolvePython(service, app, ctx);
    const cwd = ctx.resolveCwd(app, service);
    const env = py.pythonEnv(service, app, ctx);
    const steps = [];
    if (py.requirementsChanged(service, app, ctx, changedFiles)) steps.push(py.pipInstallStep(python, service, app, ctx));
    steps.push({
      label: 'manage.py migrate --noinput',
      file: python, args: ['manage.py', 'migrate', '--noinput'], cwd, env, timeoutMs: 5 * 60 * 1000,
    });
    if (definesStaticRoot(cwd, service.entry)) {
      steps.push({
        label: 'manage.py collectstatic --noinput',
        file: python, args: ['manage.py', 'collectstatic', '--noinput'], cwd, env, timeoutMs: 5 * 60 * 1000,
        onFail: 'warn',
      });
    }
    return steps;
  },
};

module.exports = { django, settingsModuleFromManage, definesStaticRoot, usesWhiteNoise };
