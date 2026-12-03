'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { createLoginRateLimiter } = require('../../lib/login-rate-limit');
const { requireSessionSecret } = require('../../lib/config');
const { validatePassword, validateEmail, MIN_LENGTH } = require('../../lib/password-input');

test('rate-limit: permite 5 intentos por minuto y bloquea el 6.º', () => {
  let t = 1_000_000;
  const rl = createLoginRateLimiter({ max: 5, windowMs: 60_000, now: () => t });
  for (let i = 1; i <= 5; i++) {
    assert.equal(rl.hit('1.2.3.4').allowed, true, `intento ${i}`);
    t += 1000;
  }
  const sixth = rl.hit('1.2.3.4');
  assert.equal(sixth.allowed, false);
  // El primer intento fue en t0; se libera en t0 + 60 s. Ahora t = t0 + 5 s → faltan 55 s.
  assert.equal(sixth.retryAfterSec, 55);
  rl.stop();
});

test('rate-limit: las IPs se cuentan por separado', () => {
  const rl = createLoginRateLimiter({ max: 5, windowMs: 60_000, now: () => 0 });
  for (let i = 0; i < 5; i++) rl.hit('a');
  assert.equal(rl.hit('a').allowed, false);
  assert.equal(rl.hit('b').allowed, true);
  rl.stop();
});

test('rate-limit: la ventana es deslizante', () => {
  let t = 0;
  const rl = createLoginRateLimiter({ max: 5, windowMs: 60_000, now: () => t });
  for (let i = 0; i < 5; i++) { rl.hit('ip'); t += 10_000; }  // intentos en 0,10,20,30,40 s
  t = 59_999;
  assert.equal(rl.hit('ip').allowed, false);
  t = 60_000;                                                    // expira el de 0 s
  assert.equal(rl.hit('ip').allowed, true);
  assert.equal(rl.hit('ip').allowed, false);
  rl.stop();
});

test('rate-limit: los intentos bloqueados no alargan el bloqueo', () => {
  let t = 0;
  const rl = createLoginRateLimiter({ max: 5, windowMs: 60_000, now: () => t });
  for (let i = 0; i < 5; i++) rl.hit('ip');
  for (let i = 0; i < 20; i++) { t += 1000; rl.hit('ip'); }
  t = 60_000;
  assert.equal(rl.hit('ip').allowed, true);
  rl.stop();
});

test('rate-limit: sweep libera memoria de IPs inactivas', () => {
  let t = 0;
  const rl = createLoginRateLimiter({ max: 5, windowMs: 60_000, now: () => t });
  rl.hit('x'); rl.hit('y');
  assert.equal(rl.size(), 2);
  t = 61_000;
  rl.sweep();
  assert.equal(rl.size(), 0);
  rl.stop();
});

test('rate-limit: el middleware responde 429 con Retry-After', () => {
  const rl = createLoginRateLimiter({ max: 1, windowMs: 60_000, now: () => 0 });
  const req = { ip: '9.9.9.9' };
  let nextCalls = 0;
  rl.middleware(req, {}, () => nextCalls++);
  const res = {
    headers: {}, statusCode: 200, body: null,
    set(k, v) { this.headers[k] = v; return this; },
    status(c) { this.statusCode = c; return this; },
    json(b) { this.body = b; return this; },
  };
  rl.middleware(req, res, () => nextCalls++);
  assert.equal(nextCalls, 1);
  assert.equal(res.statusCode, 429);
  assert.equal(res.headers['Retry-After'], '60');
  assert.equal(res.body.success, false);
  rl.stop();
});

test('config: SESSION_SECRET es obligatorio', () => {
  assert.throws(() => requireSessionSecret({}), /SESSION_SECRET/);
  assert.throws(() => requireSessionSecret({ SESSION_SECRET: '' }), /SESSION_SECRET/);
  assert.throws(() => requireSessionSecret({ SESSION_SECRET: '   ' }), /SESSION_SECRET/);
  assert.equal(requireSessionSecret({ SESSION_SECRET: 'abc' }), 'abc');
});

test('validación de contraseña y correo', () => {
  assert.match(validatePassword(''), /vacía/);
  assert.match(validatePassword('a'.repeat(MIN_LENGTH - 1)), /al menos/);
  assert.match(validatePassword(' ' + 'a'.repeat(MIN_LENGTH)), /espacios/);
  assert.equal(validatePassword('a'.repeat(MIN_LENGTH)), null);
  assert.equal(validateEmail('admin@empresa.com'), null);
  assert.match(validateEmail('no-es-correo'), /inválido/);
});
