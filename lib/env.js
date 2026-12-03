'use strict';

// Qué archivos .env usa cada servicio y cómo se arma el entorno del proceso hijo.
//
// - Next.js carga sus propios .env (precedencia .env.production.local > .env.local > .env.production > .env).
//   Satellite NO los inyecta: solo pasa el entorno base filtrado + PORT.
// - Python (FastAPI/Flask/Django): Satellite carga e inyecta los .env del cwd del servicio. Por defecto
//   .env.local y .env (gana el primero); app_services.env_files permite otra lista ordenada.

const fs = require('fs');
const path = require('path');
const envfile = require('./envfile');

const NEXT_ENV_FILES = ['.env.production.local', '.env.local', '.env.production', '.env'];
const PYTHON_DEFAULT_ENV_FILES = ['.env.local', '.env'];

/** Variables de un archivo (la última aparición gana, como dotenv). {} si no existe. */
function parseEnvFile(filePath) {
  let text;
  try { text = fs.readFileSync(filePath, 'utf8'); } catch { return {}; }
  return envfile.toObject(envfile.parse(text));
}

/** Carga varios archivos de `dir` en orden de precedencia: el primero que define una clave gana. */
function loadEnvFiles(dir, files) {
  const vars = {};
  for (const file of [...files].reverse()) Object.assign(vars, parseEnvFile(path.join(dir, file)));
  return vars;
}

/**
 * Archivos que usa un servicio, relativos a su cwd, de mayor a menor precedencia.
 * injected: true si Satellite los inyecta (Python); false si el propio framework los lee (Next.js).
 */
function serviceEnvFiles(service) {
  if (!service) return { files: [], injected: false };
  if (service.kind === 'nextjs') return { files: NEXT_ENV_FILES, injected: false };
  const custom = Array.isArray(service.envFiles) && service.envFiles.length ? service.envFiles : null;
  return { files: custom || PYTHON_DEFAULT_ENV_FILES, injected: true };
}

/** Variables que verá el servicio desde sus .env (las que carga el framework o inyecta Satellite). */
function serviceEnvVars(dir, service) {
  return loadEnvFiles(dir, serviceEnvFiles(service).files);
}

/**
 * Entorno del hijo: baseEnv sin las claves del .env de Satellite, + los archivos `files` de `dir`
 * (precedencia: el primero gana), + extra.
 */
function buildChildEnv({ baseEnv = process.env, satelliteKeys = [], dir, files = [], extra = {} } = {}) {
  const env = { ...baseEnv };
  const drop = new Set(satelliteKeys.map(k => k.toUpperCase()));
  for (const key of Object.keys(env)) {
    if (drop.has(key.toUpperCase())) delete env[key];
  }
  if (dir && files.length) Object.assign(env, loadEnvFiles(dir, files));
  Object.assign(env, extra);
  return env;
}

module.exports = {
  NEXT_ENV_FILES, PYTHON_DEFAULT_ENV_FILES, parseEnvFile, loadEnvFiles, serviceEnvFiles, serviceEnvVars, buildChildEnv,
};
