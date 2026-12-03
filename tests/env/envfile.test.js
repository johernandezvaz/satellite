'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const E = require('../../lib/envfile');

// Fixtures en línea (los archivos .env reales no se versionan).
const FIXTURES = {
  lf: '# comentario\nA=1\n\nB=dos\n',
  crlf: '# comentario\r\nA=1\r\n\r\nB=dos\r\n',
  bom: '﻿A=1\nB=2\n',
  bomCrlf: '﻿# x\r\nA=1\r\n',
  export: 'export A=1\nexport   B="dos"\n  export C=3\n',
  multiline: 'KEY="linea1\nlinea2\nlinea3"\nNEXT=1\n',
  multilineCrlf: 'KEY="linea1\r\nlinea2"\r\nNEXT=1\r\n',
  singleMulti: "PEM='-----BEGIN-----\nabc\n-----END-----'\nX=1\n",
  quotes: `A="doble"\nB='simple'\nC=\`back\`\nD="con \\" escape"\nE='# no es comentario'\n`,
  comments: 'A=1 # al final\nB="x" # tras comillas\nC=sin#hash\n#D=comentada\n   # sangrado\n',
  duplicated: 'A=1\nB=2\nA=3\n',
  noFinalNewline: 'A=1\nB=2',
  empty: '',
  blankOnly: '\n\n\r\n',
  weird: 'esto no es una variable\n=sin clave\nA = espaciado \nB=\n',
  unclosed: 'A="sin cerrar\nB=2\n',
};

test('envfile: ida y vuelta byte a byte con todos los fixtures', () => {
  for (const [name, text] of Object.entries(FIXTURES)) {
    assert.equal(E.serialize(E.parse(text)), text, `fixture ${name}`);
  }
});

test('envfile: detecta BOM, CRLF y valores', () => {
  const d = E.parse(FIXTURES.bomCrlf);
  assert.equal(d.bom, true);
  assert.equal(d.eol, '\r\n');
  assert.deepEqual(E.toObject(E.parse(FIXTURES.export)), { A: '1', B: 'dos', C: '3' });
  assert.equal(E.toObject(E.parse(FIXTURES.multiline)).KEY, 'linea1\nlinea2\nlinea3');
  assert.equal(E.toObject(E.parse(FIXTURES.multilineCrlf)).KEY, 'linea1\nlinea2');
  const q = E.toObject(E.parse(FIXTURES.quotes));
  assert.deepEqual(q, { A: 'doble', B: 'simple', C: 'back', D: 'con " escape', E: '# no es comentario' });
  const c = E.toObject(E.parse(FIXTURES.comments));
  assert.deepEqual(c, { A: '1', B: 'x', C: 'sin#hash' });
  assert.deepEqual(E.toObject(E.parse(FIXTURES.weird)), { A: 'espaciado', B: '' });
});

test('envfile: duplicadas — la última es la efectiva y se marcan', () => {
  const vars = E.variables(E.parse(FIXTURES.duplicated));
  assert.deepEqual(vars.map(v => [v.key, v.line, v.duplicated, v.effective]), [
    ['A', 1, true, false], ['B', 2, false, true], ['A', 3, true, true],
  ]);
  assert.equal(E.toObject(E.parse(FIXTURES.duplicated)).A, '3');
});

test('envfile: números de línea con multilínea', () => {
  const vars = E.variables(E.parse(FIXTURES.multiline));
  assert.deepEqual(vars.map(v => [v.key, v.line]), [['KEY', 1], ['NEXT', 4]]);
});

test('envfile: set reemplaza en su línea y conserva export, comentario y CRLF', () => {
  const d = E.parse('﻿export A=1 # nota\r\nB=2\r\n');
  const out = E.serialize(E.applyChanges(d, [{ op: 'set', key: 'A', value: 'nuevo valor' }]));
  assert.equal(out, "﻿export A='nuevo valor' # nota\r\nB=2\r\n");
});

test('envfile: set de clave nueva va al final (agrega salto si faltaba)', () => {
  const out = E.serialize(E.applyChanges(E.parse(FIXTURES.noFinalNewline), [{ op: 'set', key: 'C', value: '3' }]));
  assert.equal(out, 'A=1\nB=2\nC=3\n');
});

test('envfile: set de duplicada toca solo la efectiva; delete quita todas; rename renombra', () => {
  let out = E.serialize(E.applyChanges(E.parse(FIXTURES.duplicated), [{ op: 'set', key: 'A', value: '9' }]));
  assert.equal(out, 'A=1\nB=2\nA=9\n');
  out = E.serialize(E.applyChanges(E.parse(FIXTURES.duplicated), [{ op: 'delete', key: 'A' }]));
  assert.equal(out, 'B=2\n');
  out = E.serialize(E.applyChanges(E.parse('export A=1 # c\nB=2\n'), [{ op: 'rename', key: 'A', newKey: 'Z' }]));
  assert.equal(out, 'export Z=1 # c\nB=2\n');
  assert.throws(() => E.applyChanges(E.parse('A=1\nB=2\n'), [{ op: 'rename', key: 'A', newKey: 'B' }]), /Ya existe/);
});

test('envfile: set reemplaza un valor multilínea completo', () => {
  const out = E.serialize(E.applyChanges(E.parse(FIXTURES.multiline), [{ op: 'set', key: 'KEY', value: 'corto' }]));
  assert.equal(out, 'KEY="corto"\nNEXT=1\n');
});

test('envfile: cita valores con espacios, #, comillas y saltos de línea, y se leen igual', () => {
  const cases = ['con espacio', 'a#b', 'tiene "doble"', "it's", 'linea1\nlinea2', '$HOME', '', 'simple', 'x=y'];
  for (const value of cases) {
    const text = E.serialize(E.applyChanges(E.parse(''), [{ op: 'set', key: 'K', value }]));
    assert.equal(E.toObject(E.parse(text)).K, value, `valor ${JSON.stringify(value)} -> ${JSON.stringify(text)}`);
  }
  assert.equal(E.quoteValue('a b'), "'a b'");
  assert.equal(E.quoteValue("it's"), `"it's"`);
  assert.throws(() => E.quoteValue(`it's "x"`), /comilla/);
});

test('envfile: valida claves', () => {
  for (const key of ['1A', 'A-B', 'A B', '', 'A.B', '../x']) {
    assert.throws(() => E.applyChanges(E.parse(''), [{ op: 'set', key, value: '1' }]), /Clave inválida/, key);
  }
  assert.throws(() => E.applyChanges(E.parse('A=1'), [{ op: 'rename', key: 'A', newKey: 'B C' }]), /Clave inválida/);
  assert.throws(() => E.applyChanges(E.parse('A=1'), [{ op: 'nope', key: 'A' }]), /Operación inválida/);
});

test('envfile: clasificación de claves', () => {
  for (const k of ['PORT', 'HOST', 'NODE_ENV', 'DEBUG', 'LOG_LEVEL', 'TZ', 'ALLOWED_HOSTS', 'NEXT_PUBLIC_API_URL']) assert.equal(E.classifyKey(k), 'public', k);
  for (const k of ['DATABASE_URL', 'SECRET_KEY', 'API_TOKEN', 'DB_PASSWORD', 'STRIPE_KEY', 'REDIS_URL']) assert.equal(E.classifyKey(k), 'secret', k);
  assert.equal(E.classifyKey('APP_NAME'), 'other');
  assert.ok(E.isTemplateName('.env.example') && E.isTemplateName('.env.local.sample') && E.isTemplateName('.env.template'));
  assert.ok(!E.isTemplateName('.env') && !E.isTemplateName('.env.production'));
});
