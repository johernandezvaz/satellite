'use strict';


const fs = require('fs');
const path = require('path');

const ENV_FILES = ['.env', '.env.local', '.env.production', '.env.development'];

function parseEnvFile(filePath) {
  const vars = {};
  let text;
  try { text = fs.readFileSync(filePath, 'utf8'); } catch { return vars; }
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eqIdx = trimmed.indexOf('=');
    if (eqIdx === -1) continue;
    const key = trimmed.slice(0, eqIdx).replace(/^export\s+/, '').trim();
    let val = trimmed.slice(eqIdx + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) ||
      (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    vars[key] = val;
  }
  return vars;
}

function loadEnvDir(dir) {
  const vars = {};
  for (const file of ENV_FILES) Object.assign(vars, parseEnvFile(path.join(dir, file)));
  return vars;
}


function buildChildEnv({ baseEnv = process.env, satelliteKeys = [], dir, extra = {} } = {}) {
  const env = { ...baseEnv };
  const drop = new Set(satelliteKeys.map(k => k.toUpperCase()));
  for (const key of Object.keys(env)) {
    if (drop.has(key.toUpperCase())) delete env[key];
  }
  if (dir) Object.assign(env, loadEnvDir(dir));
  Object.assign(env, extra);
  return env;
}

module.exports = { ENV_FILES, parseEnvFile, loadEnvDir, buildChildEnv };
