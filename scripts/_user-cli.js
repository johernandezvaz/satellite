'use strict';

const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '..', '.env'), quiet: true });

const { validateEmail, validatePassword, askNewPassword, MIN_LENGTH } = require('../lib/password-input');

async function runUserCli({ scriptName, action }) {
  const args = process.argv.slice(2);

  if (args.length === 0 || args.includes('-h') || args.includes('--help')) {
    console.error(`Uso: node scripts/${scriptName} <correo>`);
    console.error(`La contraseña (mínimo ${MIN_LENGTH} caracteres) se pide de forma oculta,`);
    console.error('o se lee de la primera línea de stdin si está redirigido.');
    process.exitCode = args.length === 0 ? 2 : 0;
    return;
  }
  if (args.length > 1) {
    console.error('Error: la contraseña no se acepta como argumento (quedaría en el historial de la consola).');
    console.error(`Uso: node scripts/${scriptName} <correo>`);
    process.exitCode = 2;
    return;
  }

  const email = args[0].trim().toLowerCase();
  const emailErr = validateEmail(email);
  if (emailErr) { console.error(`Error: ${emailErr}`); process.exitCode = 2; return; }

  if (!process.env.DATABASE_URL) {
    console.error('Error: falta DATABASE_URL (en el .env de Satellite o en el entorno).');
    process.exitCode = 1;
    return;
  }

  const db = require('../db');
  try {
    let password;
    try {
      password = await askNewPassword();
    } catch (err) {
      console.error(`Error: ${err.message}`);
      process.exitCode = 1;
      return;
    }
    const pwErr = validatePassword(password);
    if (pwErr) { console.error(`Error: ${pwErr}`); process.exitCode = 2; return; }

    const code = await action({ db, email, password });
    process.exitCode = code;
  } catch (err) {
    console.error(`Error: ${err.message}`);
    process.exitCode = 1;
  } finally {
    await db.close().catch(() => { });
  }
}

module.exports = { runUserCli };
