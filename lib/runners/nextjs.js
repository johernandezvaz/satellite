'use strict';

const { resolveNodeTool } = require('./resolve-bin');

const ERROR_PATTERNS = [
  /error:/i,
  /ECONNREFUSED/,
  /TypeError/,
  /SyntaxError/,
  /ReferenceError/,
  /UnhandledPromise/,
  /ENOENT/,
  /ETIMEDOUT/,
  /EADDRINUSE/,
  /failed to compile/i,
  /Build error/i,
  /Module not found/i,
  /Cannot find module/i,
  /Unhandled rejection/i,
  /Application error/i,
];

const IGNORE_PATTERNS = [
  /^\s*$/,
  /Compiling/,
  /[✓▶●]/,
  /^\s+at\s/,
  /^\s*\(http/,
];

function isNextErrorLine(line) {
  if (IGNORE_PATTERNS.some(p => p.test(line))) return false;
  return ERROR_PATTERNS.some(p => p.test(line));
}

const nextjs = {
  kind: 'nextjs',
  label: 'Next.js',
  readyPatterns: [/Ready in/i, /ready - started/i, /started server on/i],

  buildCommand(service, app, ctx) {
    const pm = service.packageManager === 'pnpm' ? 'pnpm' : 'npm';
    const { file, args } = resolveNodeTool(pm, ['run', 'serve'], ctx);
    return { file, args, cwd: ctx.resolveCwd(app, service), env: ctx.buildEnv(app, service) };
  },

  classifyLine(line) {
    return isNextErrorLine(line) ? 'error' : 'info';
  },

  // Igual que antes de los stacks: tras el git pull no se instalan dependencias de Next.
  postUpdateSteps() {
    return [];
  },
};

module.exports = { nextjs, isNextErrorLine };
