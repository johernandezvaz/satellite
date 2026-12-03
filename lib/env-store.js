'use strict';

// Escritura atómica y respaldos de archivos .env.
// Los respaldos viven en la carpeta de Satellite (no en el proyecto):
//   .satellite-env-backups/<appId>/<ruta-relativa-codificada>/<timestamp>.env

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const MAX_BACKUPS = 20;
const BACKUP_NAME_RE = /^\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z-\d{3}\.env$/;

/**
 * Escribe en un temporal de la misma carpeta y lo renombra sobre el destino.
 * Si algo falla, el archivo original queda intacto y el temporal se borra.
 */
function atomicWrite(file, data, { fsImpl = fs } = {}) {
  const dir = path.dirname(file);
  const tmp = path.join(dir, `.${path.basename(file)}.satellite-${crypto.randomBytes(6).toString('hex')}.tmp`);
  try {
    const fd = fsImpl.openSync(tmp, 'wx');
    try {
      fsImpl.writeFileSync(fd, data);
      fsImpl.fsyncSync(fd);
    } finally {
      fsImpl.closeSync(fd);
    }
    // En Windows un antivirus puede bloquear el rename un instante: se reintenta.
    let lastErr;
    for (let i = 0; i < 5; i++) {
      try { fsImpl.renameSync(tmp, file); return; } catch (err) {
        lastErr = err;
        if (!['EPERM', 'EBUSY', 'EACCES'].includes(err.code)) break;
        const until = Date.now() + 50 * (i + 1); while (Date.now() < until) { /* espera corta */ }
      }
    }
    throw lastErr;
  } catch (err) {
    try { fsImpl.unlinkSync(tmp); } catch { }
    throw err;
  }
}

function encodeRel(rel) {
  return encodeURIComponent(rel);
}

function createBackupStore(baseDir, { max = MAX_BACKUPS } = {}) {
  const dirFor = (appId, rel) => path.join(baseDir, encodeURIComponent(appId), encodeRel(rel));

  function list(appId, rel) {
    let names = [];
    try { names = fs.readdirSync(dirFor(appId, rel)).filter(n => BACKUP_NAME_RE.test(n)); } catch { }
    return names.sort().reverse().map((name) => {
      let size = null;
      try { size = fs.statSync(path.join(dirFor(appId, rel), name)).size; } catch { }
      const iso = name.replace(/-\d{3}\.env$/, '').replace(/T(\d{2})-(\d{2})-(\d{2})-(\d{3})Z/, 'T$1:$2:$3.$4Z');
      return { id: name, createdAt: iso, size };
    });
  }

  /** Copia el contenido actual (Buffer) como respaldo y rota a los últimos `max`. */
  function save(appId, rel, content) {
    const dir = dirFor(appId, rel);
    fs.mkdirSync(dir, { recursive: true });
    const stamp = new Date().toISOString().replace(/:/g, '-').replace('.', '-');
    // Sufijo de 3 dígitos para que el orden alfabético sea el cronológico aun en el mismo milisegundo.
    let seq = 0;
    const nameOf = n => `${stamp}-${String(n).padStart(3, '0')}.env`;
    while (fs.existsSync(path.join(dir, nameOf(seq)))) seq++;
    const name = nameOf(seq);
    fs.writeFileSync(path.join(dir, name), content, { flag: 'wx' });
    const all = fs.readdirSync(dir).filter(n => BACKUP_NAME_RE.test(n)).sort();
    for (const old of all.slice(0, Math.max(0, all.length - max))) {
      try { fs.unlinkSync(path.join(dir, old)); } catch { }
    }
    return name;
  }

  function read(appId, rel, id) {
    if (typeof id !== 'string' || !BACKUP_NAME_RE.test(id)) {
      const err = new Error('Respaldo inválido'); err.status = 400; throw err;
    }
    try { return fs.readFileSync(path.join(dirFor(appId, rel), id)); } catch {
      const err = new Error('No existe ese respaldo'); err.status = 404; throw err;
    }
  }

  return { list, save, read, dirFor };
}

module.exports = { atomicWrite, createBackupStore, MAX_BACKUPS, BACKUP_NAME_RE };
