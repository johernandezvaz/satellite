'use strict';

// Descubrimiento de archivos .env dentro de un proyecto y validación de rutas recibidas del cliente.

const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const { isEnvFileName, isTemplateName, EnvFileError } = require('./envfile');

const SKIP_DIRS = new Set([
  'node_modules', '.git', '.next', '.venv', 'venv', 'env', '__pycache__', 'dist', 'build', '.turbo', '.satellite-pids', '.satellite-env-backups',
]);
const MAX_DEPTH = 4;

function toPosix(p) {
  return p.split(path.sep).join('/');
}

function realInside(root, full) {
  try {
    const realRoot = fs.realpathSync.native(root);
    const real = fs.realpathSync.native(full);
    const rel = path.relative(realRoot, real);
    return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
  } catch { return false; }
}

/**
 * Busca .env y .env.* hasta MAX_DEPTH niveles de carpetas por debajo de root.
 * No sigue symlinks ni junctions; salta SKIP_DIRS. Devuelve rutas relativas (con /).
 */
function discoverEnvFiles(root, { maxDepth = MAX_DEPTH } = {}) {
  const found = [];
  const walk = (dir, depth) => {
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const ent of entries) {
      const full = path.join(dir, ent.name);
      if (ent.isSymbolicLink()) continue;
      let st;
      try { st = fs.lstatSync(full); } catch { continue; }
      if (st.isSymbolicLink()) continue;
      if (st.isDirectory()) {
        if (SKIP_DIRS.has(ent.name) || depth >= maxDepth) continue;
        if (!realInside(root, full)) continue; // junctions que no se reportan como symlink
        walk(full, depth + 1);
      } else if (st.isFile() && isEnvFileName(ent.name)) {
        if (!realInside(root, full)) continue;
        found.push(toPosix(path.relative(root, full)));
      }
    }
  };
  walk(path.resolve(root), 0);
  return found.sort((a, b) => a.split('/').length - b.split('/').length || a.localeCompare(b));
}

/**
 * Valida una ruta relativa recibida del cliente. Lanza EnvFileError(400) si es absoluta, tiene "..",
 * sale de root, pasa por carpetas saltadas, excede la profundidad o no es un nombre .env válido.
 * Devuelve { rel, full }.
 */
function resolveEnvPath(root, file) {
  if (typeof file !== 'string' || !file.trim()) throw new EnvFileError('Falta el archivo');
  const raw = file.trim();
  if (path.isAbsolute(raw) || path.win32.isAbsolute(raw) || /^[\\/]/.test(raw) || /^[A-Za-z]:/.test(raw)) {
    throw new EnvFileError('La ruta del archivo debe ser relativa al proyecto');
  }
  const parts = raw.split(/[\\/]+/).filter(Boolean);
  if (parts.some(p => p === '..' || p === '.')) throw new EnvFileError('La ruta no puede contener ".." ni "."');
  if (parts.slice(0, -1).some(p => SKIP_DIRS.has(p))) throw new EnvFileError('La ruta está en una carpeta excluida');
  if (parts.length - 1 > MAX_DEPTH) throw new EnvFileError(`La ruta excede ${MAX_DEPTH} niveles de profundidad`);
  const name = parts[parts.length - 1];
  if (!isEnvFileName(name)) throw new EnvFileError('Solo se permiten archivos .env o .env.*');
  const full = path.resolve(root, ...parts);
  const rel = path.relative(path.resolve(root), full);
  if (rel.startsWith('..') || path.isAbsolute(rel)) throw new EnvFileError('La ruta sale del proyecto');
  return { rel: parts.join('/'), full };
}

/** Como resolveEnvPath, pero exige que el archivo exista, sea regular, no sea symlink y esté dentro de root. */
function resolveExistingEnvFile(root, file) {
  const r = resolveEnvPath(root, file);
  let st;
  try { st = fs.lstatSync(r.full); } catch { throw new EnvFileError(`No existe el archivo ${r.rel}`, 404); }
  if (st.isSymbolicLink() || !st.isFile()) throw new EnvFileError('El archivo no es un archivo regular');
  if (!realInside(root, r.full)) throw new EnvFileError('La ruta sale del proyecto');
  // Ninguna carpeta intermedia puede ser symlink/junction.
  let dir = path.dirname(r.full);
  const top = path.resolve(root);
  while (dir.length > top.length) {
    try { if (fs.lstatSync(dir).isSymbolicLink()) throw new EnvFileError('La ruta pasa por un enlace simbólico'); } catch (e) { if (e instanceof EnvFileError) throw e; }
    dir = path.dirname(dir);
  }
  return r;
}

/**
 * git check-ignore para varias rutas. Devuelve Map(rel -> true/false), o null si no hay git
 * o la carpeta no es un repositorio.
 */
function gitIgnoredMap(root, rels) {
  return new Promise((resolve) => {
    if (!rels.length) return resolve(new Map());
    execFile('git', ['check-ignore', '--', ...rels], { cwd: root, windowsHide: true, timeout: 10000 }, (err, stdout) => {
      // 0: alguna ignorada; 1: ninguna; otro (128): no es repo o git no está.
      if (err && err.code !== 1) return resolve(null);
      const ignored = new Set(String(stdout || '').split(/\r?\n/).map(s => s.trim().replace(/\\/g, '/')).filter(Boolean));
      resolve(new Map(rels.map(r => [r, ignored.has(r)])));
    });
  });
}

module.exports = {
  SKIP_DIRS, MAX_DEPTH, discoverEnvFiles, resolveEnvPath, resolveExistingEnvFile, gitIgnoredMap, isTemplateName, toPosix,
};
