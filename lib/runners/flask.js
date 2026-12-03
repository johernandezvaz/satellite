'use strict';

const py = require('./python');

function waitressArgs(service, entry) {
  const { target, factory } = py.parseEntry(entry);
  const args = ['-m', 'waitress', '--host=0.0.0.0', `--port=${service.port}`];
  if (factory) args.push('--call');
  args.push(target);
  return args;
}

const flask = {
  kind: 'flask',
  label: 'Flask',
  tracebacks: true,
  serverModule: 'waitress',
  readyPatterns: [/Serving on/],

  preflight: py.makePreflight('waitress'),

  buildCommand(service, app, ctx) {
    const python = py.resolvePython(service, app, ctx);
    return { file: python, args: waitressArgs(service, service.entry), cwd: ctx.resolveCwd(app, service), env: py.pythonEnv(service, app, ctx) };
  },

  classifyLine: py.classifyPythonLine,

  postUpdateSteps(service, app, ctx, { changedFiles = [] } = {}) {
    if (!py.requirementsChanged(service, app, ctx, changedFiles)) return [];
    return [py.pipInstallStep(py.resolvePython(service, app, ctx), service, app, ctx)];
  },
};

module.exports = { flask, waitressArgs };
