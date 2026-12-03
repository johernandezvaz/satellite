'use strict';

// Comprueba que el índice de git (lo que se versiona) no contiene secretos.
// Nunca imprime valores secretos: solo nombres de archivo.

const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..', '..');

function trackedFiles() {
  return execFileSync('git', ['ls-files', '-z'], { cwd: ROOT, encoding: 'utf8' })
    .split('\0').filter(Boolean);
}

function readTrackedText(file) {
  const full = path.join(ROOT, file);
  if (!fs.existsSync(full)) return null;
  const buf = fs.readFileSync(full);
  if (buf.includes(0)) return null; // binario
  return buf.toString('utf8');
}

test('archivos sensibles o ajenos no están versionados', () => {
  const files = trackedFiles();
  const forbidden = files.filter(f =>
    f === '.env' || (/^\.env\./.test(f) && f !== '.env.example') ||
    f === 'satellite.sql' || f.endsWith('.dump') || f === 'apps.json' || f.startsWith('build/'));
  assert.deepEqual(forbidden, []);
  assert.ok(files.includes('.env.example'), '.env.example debe estar versionado');
});

test('.gitignore cubre los archivos sensibles', () => {
  for (const f of ['.env', 'satellite.sql', 'apps.json', 'build/x']) {
    // check-ignore sale con código 1 (lanza) si el archivo NO está ignorado.
    const out = execFileSync('git', ['check-ignore', '--no-index', f], { cwd: ROOT, encoding: 'utf8' });
    assert.equal(out.trim(), f, `${f} debería estar ignorado`);
  }
  const out = (() => {
    try { return execFileSync('git', ['check-ignore', '--no-index', '.env.example'], { cwd: ROOT, encoding: 'utf8' }); }
    catch { return ''; }
  })();
  assert.equal(out.trim(), '', '.env.example no debe ignorarse');
});

test('ningún archivo versionado contiene hashes bcrypt ni credenciales reales', () => {
  const offenders = [];
  const placeholders = new Set(['TU_PASSWORD', 'CAMBIA_ESTA_CONTRASENA', 'pass', 'password', 'PASSWORD']);
  for (const f of trackedFiles()) {
    if (f === 'pnpm-lock.yaml') continue;
    const text = readTrackedText(f);
    if (text == null) continue;
    if (/\$2[aby]\$\d{2}\$[./A-Za-z0-9]{53}/.test(text)) offenders.push(`${f}: hash bcrypt`);
    for (const m of text.matchAll(/(?:postgres(?:ql)?|mysql|mongodb(?:\+srv)?):\/\/[^:\s/@]+:([^@\s]+)@/g)) {
      if (!placeholders.has(m[1])) offenders.push(`${f}: URL de conexión con contraseña`);
    }
  }
  assert.deepEqual(offenders, []);
});

test('los valores del .env local no aparecen en archivos versionados', (t) => {
  const envPath = path.join(ROOT, '.env');
  if (!fs.existsSync(envPath)) return t.skip('no hay .env local');
  const dotenv = require('dotenv');
  const env = dotenv.parse(fs.readFileSync(envPath));
  const secrets = [];
  if (env.SESSION_SECRET && env.SESSION_SECRET.length >= 8) secrets.push(['SESSION_SECRET', env.SESSION_SECRET]);
  if (env.DATABASE_URL) {
    try {
      const pw = decodeURIComponent(new URL(env.DATABASE_URL).password);
      if (pw.length >= 4) secrets.push(['contraseña de DATABASE_URL', pw]);
    } catch { }
  }
  const offenders = [];
  for (const f of trackedFiles()) {
    const text = readTrackedText(f);
    if (text == null) continue;
    for (const [name, value] of secrets) if (text.includes(value)) offenders.push(`${f}: ${name}`);
  }
  assert.deepEqual(offenders, []);
});

test('db.js ya no siembra ni sobrescribe usuarios', () => {
  const src = fs.readFileSync(path.join(ROOT, 'db.js'), 'utf8');
  const initBody = src.slice(src.indexOf('async function initDB'), src.indexOf('async function getApps'));
  assert.doesNotMatch(initBody, /INSERT INTO users|UPDATE users/);
  assert.doesNotMatch(src, /seedPassword|seedEmails/);
});

test('server.js no tiene fallback de SESSION_SECRET', () => {
  const src = fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8');
  assert.doesNotMatch(src, /SESSION_SECRET\s*\|\|/);
  assert.doesNotMatch(src, /secret-fallback/);
});
