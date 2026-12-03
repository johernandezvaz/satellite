'use strict';

// Parser de archivos .env que conserva el archivo tal cual.
// El documento es una lista de nodos; cada nodo guarda su texto original (`raw`, con su fin de
// línea). Serializar = BOM + concatenar `raw`. Los nodos que no se tocan quedan idénticos byte a
// byte; solo se regenera el texto de las líneas modificadas.
//
// Soporta: comentarios, líneas en blanco, orden, prefijo `export `, comillas simples/dobles/backtick,
// valores multilínea entre comillas, comentarios al final de la línea, CRLF/LF y BOM.

const crypto = require('crypto');

const BOM = '\uFEFF';
const LINE_RE = /^([ \t]*)(export[ \t]+)?([A-Za-z_][A-Za-z0-9_.-]*)[ \t]*=[ \t]*/;
const KEY_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;

class EnvFileError extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}

function etagOf(textOrBuffer) {
  return crypto.createHash('sha256').update(textOrBuffer).digest('hex');
}

function lineEnding(raw) {
  if (raw.endsWith('\r\n')) return '\r\n';
  if (raw.endsWith('\n')) return '\n';
  return '';
}

/** Busca la comilla de cierre a partir de `from`. En comillas dobles, \" no cierra. */
function findClosingQuote(text, from, quote) {
  for (let i = from; i < text.length; i++) {
    const c = text[i];
    if (quote === '"' && c === '\\') { i++; continue; }
    if (c === quote) return i;
  }
  return -1;
}

function unescapeDouble(inner) {
  return inner.replace(/\\(n|r|t|"|\\)/g, (_, c) => ({ n: '\n', r: '\r', t: '\t', '"': '"', '\\': '\\' }[c]));
}

/**
 * Parsea el texto (string). Devuelve { bom, eol, nodes }.
 * Nodo variable: { type: 'var', raw, key, value, quote, indent, exportPrefix, trailing, line }
 * Otro nodo:     { type: 'other', raw, line }
 */
function parse(input) {
  let text = String(input);
  const bom = text.startsWith(BOM);
  if (bom) text = text.slice(1);
  const eol = text.includes('\r\n') ? '\r\n' : '\n';

  const nodes = [];
  let pos = 0;
  let line = 1;
  while (pos < text.length) {
    const nl = text.indexOf('\n', pos);
    const lineEnd = nl === -1 ? text.length : nl + 1;
    const rawLine = text.slice(pos, lineEnd);
    const content = rawLine.replace(/\r?\n$/, '');
    const m = content.match(LINE_RE);

    if (!m || content.trimStart().startsWith('#')) {
      nodes.push({ type: 'other', raw: rawLine, line });
      pos = lineEnd;
      line++;
      continue;
    }

    const [prefix, indent, exportPrefix = '', key] = m;
    const valueStart = pos + prefix.length;
    const first = text[valueStart];
    let node = null;

    if (first === '"' || first === "'" || first === '`') {
      const close = findClosingQuote(text, valueStart + 1, first);
      if (close !== -1) {
        const closeLineEnd = (() => { const n = text.indexOf('\n', close); return n === -1 ? text.length : n + 1; })();
        const after = text.slice(close + 1, closeLineEnd).replace(/\r?\n$/, '');
        // Tras la comilla de cierre solo puede haber espacios y un comentario opcional.
        if (/^[ \t]*(#.*)?$/.test(after)) {
          const inner = text.slice(valueStart + 1, close);
          const raw = text.slice(pos, closeLineEnd);
          let value = inner.replace(/\r\n/g, '\n');
          if (first === '"') value = unescapeDouble(value);
          node = { type: 'var', raw, key, value, quote: first, indent, exportPrefix, trailing: after, line };
          const lines = raw.split('\n').length - (raw.endsWith('\n') ? 1 : 0);
          nodes.push(node);
          pos = closeLineEnd;
          line += Math.max(lines, 1);
          continue;
        }
      }
    }

    // Sin comillas (o comillas sin cerrar): hasta " #" o fin de línea.
    const rest = content.slice(prefix.length);
    const hash = rest.search(/[ \t]#/);
    const valuePart = hash === -1 ? rest : rest.slice(0, hash);
    const trailing = hash === -1 ? '' : rest.slice(hash);
    const value = valuePart.trim();
    const trailingSpace = valuePart.slice(value.length + (valuePart.length - valuePart.trimStart().length));
    nodes.push({
      type: 'var', raw: rawLine, key, value, quote: '', indent, exportPrefix,
      trailing: trailingSpace + trailing, line,
    });
    pos = lineEnd;
    line++;
  }
  return { bom, eol, nodes };
}

function serialize(doc) {
  return (doc.bom ? BOM : '') + doc.nodes.map(n => n.raw).join('');
}

/** Variables en orden. La última aparición de una clave es la efectiva (como dotenv / python-dotenv). */
function variables(doc) {
  const vars = doc.nodes.filter(n => n.type === 'var');
  const count = new Map();
  const last = new Map();
  vars.forEach((n, i) => { count.set(n.key, (count.get(n.key) || 0) + 1); last.set(n.key, i); });
  return vars.map((n, i) => ({
    key: n.key,
    value: n.value,
    line: n.line,
    duplicated: count.get(n.key) > 1,
    effective: last.get(n.key) === i,
  }));
}

/** Mapa clave -> valor efectivo. */
function toObject(doc) {
  const out = {};
  for (const n of doc.nodes) if (n.type === 'var') out[n.key] = n.value;
  return out;
}

/**
 * Cita un valor para que lo lean igual Node (dotenv) y Python (python-dotenv).
 * - Sin caracteres especiales: tal cual.
 * - Con espacios, #, comillas, $ o saltos de línea: comillas simples (literal en ambos).
 * - Si contiene comilla simple: comillas dobles (solo si no tiene ", \ ni $, que se interpretan distinto).
 */
function quoteValue(value, preferred = '') {
  const v = String(value);
  if (v.includes('\0')) throw new EnvFileError('El valor no puede contener el carácter nulo');
  const special = /[\s#"'`$]/.test(v);
  const doubleOk = !/["\\$]/.test(v);
  const singleOk = !v.includes("'");
  if (preferred === '"' && doubleOk && v !== '') return `"${v}"`;
  if (preferred === "'" && singleOk && v !== '') return `'${v}'`;
  if (!special) return v;
  if (singleOk) return `'${v}'`;
  if (doubleOk) return `"${v}"`;
  throw new EnvFileError('El valor combina comilla simple con comilla doble, \\ o $: no se puede escribir de forma que Node y Python lo lean igual');
}

function renderVar(node, key, value, eol) {
  const quoted = quoteValue(value, node?.quote || '');
  const indent = node?.indent || '';
  const exportPrefix = node?.exportPrefix || '';
  let trailing = node?.trailing || '';
  // Un comentario al final debe ir separado por espacio si el valor no lleva comillas.
  if (trailing && !/^[ \t]/.test(trailing)) trailing = ` ${trailing}`;
  return `${indent}${exportPrefix}${key}=${quoted}${trailing}${eol}`;
}

function validateKey(key) {
  if (typeof key !== 'string' || !KEY_RE.test(key)) {
    throw new EnvFileError(`Clave inválida: "${key}" (debe cumplir ^[A-Za-z_][A-Za-z0-9_]*$)`);
  }
}

function lastIndexOfKey(doc, key) {
  for (let i = doc.nodes.length - 1; i >= 0; i--) {
    if (doc.nodes[i].type === 'var' && doc.nodes[i].key === key) return i;
  }
  return -1;
}

/**
 * Aplica cambios sobre una copia del documento.
 * changes: [{ op: 'set' | 'delete' | 'rename', key, value?, newKey? }]
 * - set de una clave existente: reemplaza su valor en su misma línea (la aparición efectiva).
 * - set de una clave nueva: se agrega al final.
 * - delete: quita todas las apariciones.
 * - rename: renombra todas las apariciones (falla si newKey ya existe).
 */
function applyChanges(doc, changes) {
  if (!Array.isArray(changes) || !changes.length) throw new EnvFileError('No hay cambios');
  const out = { bom: doc.bom, eol: doc.eol, nodes: doc.nodes.map(n => ({ ...n })) };

  for (const ch of changes) {
    if (!ch || typeof ch !== 'object') throw new EnvFileError('Cambio inválido');
    validateKey(ch.key);
    if (ch.op === 'set') {
      if (typeof ch.value !== 'string') throw new EnvFileError(`Falta el valor de ${ch.key}`);
      const idx = lastIndexOfKey(out, ch.key);
      if (idx !== -1) {
        const node = out.nodes[idx];
        const raw = renderVar(node, ch.key, ch.value, lineEnding(node.raw));
        out.nodes[idx] = { ...node, raw, value: ch.value };
      } else {
        const lastNode = out.nodes[out.nodes.length - 1];
        if (lastNode && !lineEnding(lastNode.raw)) lastNode.raw += out.eol;
        out.nodes.push({ type: 'var', key: ch.key, value: ch.value, quote: '', indent: '', exportPrefix: '', trailing: '', raw: renderVar(null, ch.key, ch.value, out.eol) });
      }
    } else if (ch.op === 'delete') {
      if (lastIndexOfKey(out, ch.key) === -1) throw new EnvFileError(`No existe la clave ${ch.key}`);
      out.nodes = out.nodes.filter(n => !(n.type === 'var' && n.key === ch.key));
    } else if (ch.op === 'rename') {
      validateKey(ch.newKey);
      if (lastIndexOfKey(out, ch.key) === -1) throw new EnvFileError(`No existe la clave ${ch.key}`);
      if (ch.newKey !== ch.key && lastIndexOfKey(out, ch.newKey) !== -1) throw new EnvFileError(`Ya existe la clave ${ch.newKey}`);
      out.nodes = out.nodes.map((n) => {
        if (n.type !== 'var' || n.key !== ch.key) return n;
        const start = n.indent.length + n.exportPrefix.length;
        return { ...n, key: ch.newKey, raw: n.raw.slice(0, start) + ch.newKey + n.raw.slice(start + n.key.length) };
      });
    } else {
      throw new EnvFileError(`Operación inválida: ${ch.op}`);
    }
  }
  // Recalcula los números de línea.
  let line = 1;
  for (const n of out.nodes) {
    n.line = line;
    line += Math.max(n.raw.split('\n').length - (n.raw.endsWith('\n') ? 1 : 0), 1);
  }
  return out;
}

// ── Clasificación de claves ──

const NON_SECRET_KEYS = new Set(['PORT', 'HOST', 'NODE_ENV', 'DEBUG', 'LOG_LEVEL', 'TZ', 'ALLOWED_HOSTS']);
const SECRET_HINT = /(SECRET|PASSW|PASS$|PWD|TOKEN|KEY|PRIVATE|CREDENTIAL|AUTH|COOKIE|SALT|SIGNATURE|CERT|DSN|DATABASE_URL|_URL$|_URI$|CONNECTION)/i;

/** 'public' (se envía en claro), 'secret' (enmascarado sin longitud) u 'other' (enmascarado con longitud). */
function classifyKey(key) {
  if (NON_SECRET_KEYS.has(key) || key.startsWith('NEXT_PUBLIC_')) return 'public';
  if (SECRET_HINT.test(key)) return 'secret';
  return 'other';
}

const ENV_NAME_RE = /^\.env(\..+)?$/;
const TEMPLATE_RE = /\.(example|sample|template)(\.|$)/i;

function isEnvFileName(name) {
  return ENV_NAME_RE.test(name);
}

function isTemplateName(name) {
  return TEMPLATE_RE.test(name.slice(4));
}

module.exports = {
  BOM, KEY_RE, EnvFileError, parse, serialize, variables, toObject, applyChanges, quoteValue, etagOf,
  classifyKey, isEnvFileName, isTemplateName, NON_SECRET_KEYS,
};
