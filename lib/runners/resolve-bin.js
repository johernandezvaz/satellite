'use strict';

const fs = require('fs');
const path = require('path');

function getPathVar(env) {
  const key = Object.keys(env).find(k => k.toUpperCase() === 'PATH');
  return key ? env[key] || '' : '';
}

function pathApi(platform) {
  return platform === 'win32' ? path.win32 : path.posix;
}

function findOnPath(names, { env = process.env, platform = process.platform, existsSync = fs.existsSync } = {}) {
  const p = pathApi(platform);
  const sep = platform === 'win32' ? ';' : ':';
  for (const rawDir of getPathVar(env).split(sep)) {
    const dir = rawDir.trim().replace(/^"(.*)"$/, '$1');
    if (!dir) continue;
    for (const name of names) {
      const full = p.join(dir, name);
      if (existsSync(full)) return { dir, name, full };
    }
  }
  return null;
}

function parseCmdShim(text, shimDir, platform = 'win32') {
  const p = pathApi(platform);
  const re = /"([^"]*%~?dp0%?[^"]*?\.(?:exe|cjs|mjs|js))"/gi;
  const found = [];
  let m;
  while ((m = re.exec(text))) {
    const rel = m[1].replace(/%~dp0\\?|%dp0%\\?/gi, '');
    const full = p.resolve(shimDir, rel);
    if (/^node(\.exe)?$/i.test(p.basename(full))) continue;
    found.push(full);
  }
  return found.length ? found[found.length - 1] : null;
}

function nodeTarget(execPath, script, args) {
  return { file: execPath, args: [script, ...args] };
}

class ResolveError extends Error { }

function resolveNodeTool(tool, args, ctx = {}) {
  const platform = ctx.platform || process.platform;
  const env = ctx.env || process.env;
  const execPath = ctx.execPath || process.execPath;
  const existsSync = ctx.existsSync || fs.existsSync;
  const readFileSync = ctx.readFileSync || fs.readFileSync;
  const p = pathApi(platform);

  if (platform !== 'win32') {
    const hit = findOnPath([tool], { env, platform, existsSync });
    if (!hit) throw new ResolveError(`No se encontró "${tool}" en el PATH.`);
    return { file: hit.full, args };
  }

  if (tool === 'npm') {
    const bundled = p.join(p.dirname(execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js');
    if (existsSync(bundled)) return nodeTarget(execPath, bundled, args);
  }

  const hit = findOnPath([`${tool}.exe`, `${tool}.cmd`], { env, platform, existsSync });
  if (!hit) {
    throw new ResolveError(tool === 'pnpm'
      ? 'No se encontró pnpm en el PATH (pnpm.exe o pnpm.cmd). Instálalo con "npm i -g pnpm", con el instalador standalone o habilita corepack ("corepack enable").'
      : `No se encontró ${tool} en el PATH.`);
  }
  if (/\.exe$/i.test(hit.name)) return { file: hit.full, args };

  const candidates = [];
  try {
    const target = parseCmdShim(readFileSync(hit.full, 'utf8'), hit.dir, platform);
    if (target) candidates.push(target);
  } catch { /* se prueban rutas conocidas */ }
  candidates.push(
    p.join(hit.dir, 'node_modules', tool, 'bin', `${tool}.cjs`),
    p.join(hit.dir, 'node_modules', tool, 'bin', `${tool}.js`),
    p.join(hit.dir, 'node_modules', 'corepack', 'dist', `${tool}.js`),
  );
  for (const c of candidates) {
    if (!existsSync(c)) continue;
    if (/\.exe$/i.test(c)) return { file: c, args };
    return nodeTarget(execPath, c, args);
  }
  throw new ResolveError(`Se encontró ${hit.full}, pero no se pudo resolver el programa al que apunta. ` +
    `Reinstala ${tool} o usa el instalador standalone.`);
}

module.exports = { findOnPath, parseCmdShim, resolveNodeTool, ResolveError, getPathVar };
