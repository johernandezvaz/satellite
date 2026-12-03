'use strict';

const py = require('./python');

// python -m uvicorn <entry> --host 0.0.0.0 --port <port>
// Sin --reload ni --workers: un solo proceso, tree-kill lo termina limpio.
const fastapi = {
  kind: 'fastapi',
  label: 'FastAPI',
  tracebacks: true,
  serverModule: 'uvicorn',
  readyPatterns: [/Application startup complete/, /Uvicorn running on/],

  preflight: py.makePreflight('uvicorn'),

  buildCommand(service, app, ctx) {
    const python = py.resolvePython(service, app, ctx);
    const { target, factory } = py.parseEntry(service.entry);
    const args = ['-m', 'uvicorn', target, '--host', '0.0.0.0', '--port', String(service.port)];
    if (factory) args.push('--factory');
    return { file: python, args, cwd: ctx.resolveCwd(app, service), env: py.pythonEnv(service, app, ctx) };
  },

  classifyLine: py.classifyPythonLine,

  postUpdateSteps(service, app, ctx, { changedFiles = [] } = {}) {
    if (!py.requirementsChanged(service, app, ctx, changedFiles)) return [];
    return [py.pipInstallStep(py.resolvePython(service, app, ctx), service, app, ctx)];
  },
};

module.exports = { fastapi };
