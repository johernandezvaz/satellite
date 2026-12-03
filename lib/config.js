'use strict';

// Valores de configuración obligatorios de Satellite.

function requireSessionSecret(env = process.env) {
  const secret = typeof env.SESSION_SECRET === 'string' ? env.SESSION_SECRET.trim() : '';
  if (!secret) {
    throw new Error(
      'Falta SESSION_SECRET. Defínelo en el .env de Satellite con un valor aleatorio largo, por ejemplo:\n' +
      '  node -e "console.log(require(\'crypto\').randomBytes(48).toString(\'hex\'))"'
    );
  }
  return secret;
}

module.exports = { requireSessionSecret };
