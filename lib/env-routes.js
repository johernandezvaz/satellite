'use strict';

// API del editor de archivos .env.
// Regla: los valores nunca viajan ni se muestran por defecto; solo se revelan uno por uno, con
// contraseña reciente, y todo queda auditado (sin valores).

const fs = require('fs');
const path = require('path');
const envfile = require('./envfile');
const { EnvFileError } = envfile;
const { discoverEnvFiles, resolveEnvPath, resolveExistingEnvFile, gitIgnoredMap, toPosix } = require('./env-discovery');
const { atomicWrite } = require('./env-store');
const { serviceEnvFiles } = require('./env');

const REAUTH_MS = 5 * 60 * 1000;
const MASK = '••••••';
const MAX_VALUE_LENGTH = 64 * 1024;
const MAX_FILE_BYTES = 512 * 1024;
const TEMPLATE_CANDIDATES = ['.env.example', '.env.sample', '.env.template'];

function reauthState(req) {
  const at = req.session?.reauthAt || 0;
  const left = at + REAUTH_MS - Date.now();
  return left > 0 ? { confirmed: true, expiresAt: at + REAUTH_MS } : { confirmed: false, expiresAt: null };
}

function requireRecentAuth(req, res, next) {
  if (reauthState(req).confirmed) return next();
  res.status(403).json({
    success: false, reauth_required: true,
    message: 'Confirma tu contraseña para continuar (vale 5 minutos).',
  });
}

/** Lee el archivo como texto UTF-8 y exige que la ida y vuelta sea exacta. */
function readEnv(full) {
  const buf = fs.readFileSync(full);
  if (buf.length > MAX_FILE_BYTES) throw new EnvFileError('El archivo es demasiado grande para el editor (máx. 512 KB)', 413);
  const text = buf.toString('utf8');
  const utf8 = Buffer.from(text, 'utf8').equals(buf);
  const doc = envfile.parse(text);
  return { buf, text, doc, utf8, etag: envfile.etagOf(buf) };
}

function changedKeys(beforeObj, afterObj) {
  const keys = new Set([...Object.keys(beforeObj), ...Object.keys(afterObj)]);
  return [...keys].filter(k => beforeObj[k] !== afterObj[k]);
}

function createEnvRoutes(deps) {
  const {
    app, requireAuth, rateLimiter, db, findApp, resolveServiceCwd, serviceStatus, broadcast,
    refreshDatabases, backups, now = () => Date.now(),
  } = deps;

  // Serializa las escrituras sobre un mismo archivo.
  const locks = new Map();
  async function withFileLock(key, fn) {
    const prev = locks.get(key) || Promise.resolve();
    let release;
    const mine = new Promise(r => { release = r; });
    const chain = prev.then(() => mine);
    locks.set(key, chain);
    await prev;
    try { return await fn(); } finally {
      release();
      if (locks.get(key) === chain) locks.delete(key);
    }
  }

  const wrap = fn => async (req, res) => {
    try { await fn(req, res); } catch (err) {
      const status = err instanceof EnvFileError || err.status ? (err.status || 400) : 500;
      if (status === 500) console.error('[env]', err);
      res.status(status).json({ success: false, message: status === 500 ? 'Error interno del editor de .env' : err.message });
    }
  };

  function getApp(req) {
    const appData = findApp(req.params.id);
    if (!appData) throw new EnvFileError('App no encontrada', 404);
    return { appData, root: path.resolve(appData.path) };
  }

  const audit = (req, appData, file, action, key = null, client = null) =>
    db.insertEnvAudit({ userEmail: req.session.userEmail, appId: appData.id, file, key, action }, client);

  /** cwd de cada servicio relativo a la raíz ('' = raíz). */
  function serviceDirs(appData, root) {
    return appData.services.map(s => ({ service: s, dir: toPosix(path.relative(root, resolveServiceCwd(appData, s))) }));
  }

  const dirOf = rel => (rel.includes('/') ? rel.slice(0, rel.lastIndexOf('/')) : '');
  const baseOf = rel => rel.slice(rel.lastIndexOf('/') + 1);
  const joinRel = (dir, name) => (dir ? `${dir}/${name}` : name);

  /** Servicio del cwd más profundo que contiene la carpeta del archivo. */
  function ownerOf(dirs, rel) {
    const d = dirOf(rel);
    let best = null;
    for (const x of dirs) {
      const inside = x.dir === '' || d === x.dir || d.startsWith(`${x.dir}/`);
      if (inside && (!best || x.dir.length > best.dir.length)) best = x;
    }
    return best ? best.service.role : null;
  }

  /** Servicios que cargan el archivo, con su posición en la lista de precedencia (0 = gana). */
  function loadersOf(dirs, rel) {
    const out = [];
    for (const { service, dir } of dirs) {
      if (dirOf(rel) !== dir) continue;
      const { files, injected } = serviceEnvFiles(service);
      const idx = files.indexOf(baseOf(rel));
      if (idx !== -1) out.push({ role: service.role, kind: service.kind, precedence: idx, injected, files: files.map(f => joinRel(dir, f)) });
    }
    return out;
  }

  function templateFor(root, rel) {
    if (envfile.isTemplateName(baseOf(rel))) return null;
    const dir = dirOf(rel);
    for (const name of [`${baseOf(rel)}.example`, ...TEMPLATE_CANDIDATES]) {
      const cand = joinRel(dir, name);
      try { if (fs.lstatSync(path.join(root, cand)).isFile()) return cand; } catch { }
    }
    return null;
  }

  function afterWrite(appData, root, rel, before, after) {
    const keys = changedKeys(before, after);
    const loaders = loadersOf(serviceDirs(appData, root), rel);
    const restartRequired = loaders
      .filter(l => ['running', 'starting', 'partial'].includes(serviceStatus(appData, l.role)))
      .map(l => l.role);
    const rebuildRequired = keys.some(k => k.startsWith('NEXT_PUBLIC_'));
    broadcast({ type: 'env_update', appId: appData.id, file: rel });
    Promise.resolve(refreshDatabases(appData)).catch(err => console.error('[env] refreshDatabases', err.message));
    return { restartRequired, rebuildRequired, changedKeys: keys };
  }

  // ── Confirmación de contraseña ──

  app.post('/api/auth/confirm', requireAuth, rateLimiter.middleware, wrap(async (req, res) => {
    const { password } = req.body || {};
    if (typeof password !== 'string' || !password) throw new EnvFileError('Falta la contraseña');
    const user = await db.getUserById(req.session.userId);
    if (!user || !(await db.verifyPassword(password, user.password_hash))) {
      return res.status(401).json({ success: false, message: 'Contraseña incorrecta' });
    }
    req.session.reauthAt = now();
    res.json({ success: true, ...reauthState(req) });
  }));

  app.get('/api/auth/confirm', requireAuth, (req, res) => res.json({ success: true, ...reauthState(req) }));

  // ── Descubrimiento ──

  app.get('/api/apps/:id/env-files', requireAuth, wrap(async (req, res) => {
    const { appData, root } = getApp(req);
    const dirs = serviceDirs(appData, root);
    const rels = discoverEnvFiles(root);
    const ignored = await gitIgnoredMap(root, rels);
    const files = rels.map((rel) => {
      const full = path.join(root, rel);
      let st = null; let count = 0; let hasValues = false; let readable = true;
      try {
        st = fs.statSync(full);
        const vars = envfile.variables(readEnv(full).doc);
        count = new Set(vars.map(v => v.key)).size;
        hasValues = vars.some(v => v.value !== '');
      } catch { readable = false; }
      const template = envfile.isTemplateName(baseOf(rel));
      const gitIgnored = ignored ? ignored.get(rel) : null;
      return {
        file: rel,
        service: ownerOf(dirs, rel),
        count,
        size: st ? st.size : null,
        mtime: st ? st.mtime.toISOString() : null,
        template,
        gitIgnored,
        readable,
        loadedBy: loadersOf(dirs, rel).map(({ role, kind, precedence, injected }) => ({ role, kind, precedence, injected })),
        notIgnoredWarning: !template && hasValues && gitIgnored === false,
      };
    });
    res.json({
      success: true,
      git: ignored !== null,
      services: dirs.map(({ service, dir }) => ({ role: service.role, kind: service.kind, cwd: dir || '.', files: serviceEnvFiles(service).files, injected: serviceEnvFiles(service).injected })),
      files,
    });
  }));

  // ── Contenido enmascarado ──

  app.get('/api/apps/:id/env-files/content', requireAuth, wrap(async (req, res) => {
    const { appData, root } = getApp(req);
    const { rel, full } = resolveExistingEnvFile(root, req.query.file);
    const { doc, etag, utf8 } = readEnv(full);
    const dirs = serviceDirs(appData, root);
    const loaders = loadersOf(dirs, rel);

    // Claves definidas por archivos de mayor precedencia, por servicio que carga este archivo.
    const higher = [];
    for (const l of loaders) {
      for (const other of l.files.slice(0, l.precedence)) {
        try {
          const o = resolveExistingEnvFile(root, other);
          higher.push({ role: l.role, file: other, keys: new Set(Object.keys(envfile.toObject(readEnv(o.full).doc))) });
        } catch { /* no existe */ }
      }
    }

    const variables = envfile.variables(doc).map((v) => {
      const cls = envfile.classifyKey(v.key);
      const item = {
        key: v.key, masked: MASK, length: cls === 'secret' ? null : v.value.length, line: v.line,
        duplicated: v.duplicated, effective: v.effective, sensitivity: cls,
        overriddenBy: higher.filter(h => h.keys.has(v.key)).map(h => ({ role: h.role, file: h.file })),
      };
      if (cls === 'public') { item.value = v.value; item.masked = null; }
      return item;
    });

    let template = null;
    const tplRel = templateFor(root, rel);
    if (tplRel) {
      try {
        const tplKeys = Object.keys(envfile.toObject(readEnv(path.join(root, tplRel)).doc));
        const mine = new Set(variables.map(v => v.key));
        template = { file: tplRel, missing: tplKeys.filter(k => !mine.has(k)), extra: [...mine].filter(k => !tplKeys.includes(k)) };
      } catch { template = null; }
    }

    res.json({
      success: true, file: rel, etag, eol: doc.eol === '\r\n' ? 'CRLF' : 'LF', bom: doc.bom, editable: utf8,
      service: ownerOf(dirs, rel),
      loadedBy: loaders.map(({ role, kind, precedence, injected }) => ({ role, kind, precedence, injected })),
      variables, template,
    });
  }));

  // ── Revelar una clave ──

  app.post('/api/apps/:id/env-files/reveal', requireAuth, requireRecentAuth, wrap(async (req, res) => {
    const { appData, root } = getApp(req);
    const { file, key, line } = req.body || {};
    const { rel, full } = resolveExistingEnvFile(root, file);
    if (typeof key !== 'string' || !key) throw new EnvFileError('Falta la clave');
    const vars = envfile.variables(readEnv(full).doc).filter(v => v.key === key);
    const v = line != null ? vars.find(x => x.line === Number(line)) : vars.find(x => x.effective);
    if (!v) throw new EnvFileError(`No existe la clave ${key}`, 404);
    await audit(req, appData, rel, 'reveal', key);
    res.json({ success: true, key, line: v.line, value: v.value });
  }));

  // ── Cambios por clave ──

  app.patch('/api/apps/:id/env-files', requireAuth, requireRecentAuth, wrap(async (req, res) => {
    const { appData, root } = getApp(req);
    const { file, etag, changes } = req.body || {};
    const { rel, full } = resolveExistingEnvFile(root, file);
    if (typeof etag !== 'string' || !etag) throw new EnvFileError('Falta el etag');
    if (!Array.isArray(changes) || !changes.length) throw new EnvFileError('No hay cambios');
    if (changes.length > 500) throw new EnvFileError('Demasiados cambios en una sola petición');
    for (const ch of changes) {
      if (ch?.op === 'set') {
        if (typeof ch.value !== 'string') throw new EnvFileError(`Falta el valor de ${ch.key}`);
        if (ch.value === MASK) throw new EnvFileError(`El valor de ${ch.key} es la máscara: no se escribe de vuelta`);
        if (ch.value.length > MAX_VALUE_LENGTH) throw new EnvFileError(`El valor de ${ch.key} es demasiado largo`);
      }
    }

    const result = await withFileLock(full, async () => {
      const cur = readEnv(full);
      if (cur.etag !== etag) {
        const err = new EnvFileError('El archivo cambió desde que lo abriste. Se recargó: revisa y vuelve a aplicar tus cambios.', 409);
        throw err;
      }
      if (!cur.utf8) throw new EnvFileError('El archivo no es UTF-8 válido: edítalo fuera de Satellite');
      const next = envfile.applyChanges(cur.doc, changes);
      const out = Buffer.from(envfile.serialize(next), 'utf8');
      await db.transaction(async (client) => {
        for (const ch of changes) {
          const key = ch.op === 'rename' ? `${ch.key} -> ${ch.newKey}` : ch.key;
          await audit(req, appData, rel, ch.op, key, client);
        }
        backups.save(appData.id, rel, cur.buf);
        atomicWrite(full, out);
      });
      return { before: envfile.toObject(cur.doc), after: envfile.toObject(next), etag: envfile.etagOf(out) };
    });
    res.json({ success: true, file: rel, etag: result.etag, ...afterWrite(appData, root, rel, result.before, result.after) });
  }));

  // ── Crear (sin endpoint para borrar) ──

  app.post('/api/apps/:id/env-files/create', requireAuth, requireRecentAuth, wrap(async (req, res) => {
    const { appData, root } = getApp(req);
    const { file, fromTemplate } = req.body || {};
    const { rel, full } = resolveEnvPath(root, file);
    let content = Buffer.alloc(0);
    if (fromTemplate) {
      const tpl = resolveExistingEnvFile(root, fromTemplate);
      content = readEnv(tpl.full).buf;
    }
    // La carpeta debe existir y ser real (sin enlaces) dentro del proyecto.
    const dir = path.dirname(full);
    let realDir;
    try { realDir = fs.realpathSync.native(dir); } catch { throw new EnvFileError('La carpeta no existe dentro del proyecto'); }
    const r = path.relative(fs.realpathSync.native(root), realDir);
    if (r.startsWith('..') || path.isAbsolute(r)) throw new EnvFileError('La ruta sale del proyecto');
    for (let d = dir; d.length > root.length; d = path.dirname(d)) {
      if (fs.lstatSync(d).isSymbolicLink()) throw new EnvFileError('La ruta pasa por un enlace simbólico');
    }
    await withFileLock(full, async () => {
      if (fs.existsSync(full)) throw new EnvFileError(`Ya existe ${rel}`, 409);
      await db.transaction(async (client) => {
        await audit(req, appData, rel, 'create', null, client);
        fs.writeFileSync(full, content, { flag: 'wx' });
      });
    });
    const { etag } = readEnv(full);
    broadcast({ type: 'env_update', appId: appData.id, file: rel });
    res.json({ success: true, file: rel, etag });
  }));

  // ── Respaldos ──

  app.get('/api/apps/:id/env-files/backups', requireAuth, wrap(async (req, res) => {
    const { appData, root } = getApp(req);
    const { rel } = resolveEnvPath(root, req.query.file);
    res.json({ success: true, file: rel, backups: backups.list(appData.id, rel) });
  }));

  app.post('/api/apps/:id/env-files/restore', requireAuth, requireRecentAuth, wrap(async (req, res) => {
    const { appData, root } = getApp(req);
    const { file, backup } = req.body || {};
    const { rel, full } = resolveExistingEnvFile(root, file);
    const data = backups.read(appData.id, rel, backup);
    const result = await withFileLock(full, async () => {
      const cur = readEnv(full);
      await db.transaction(async (client) => {
        await audit(req, appData, rel, 'restore', null, client);
        backups.save(appData.id, rel, cur.buf); // restaurar también respalda el estado actual
        atomicWrite(full, data);
      });
      return {
        before: envfile.toObject(cur.doc),
        after: envfile.toObject(envfile.parse(data.toString('utf8'))),
        etag: envfile.etagOf(data),
      };
    });
    res.json({ success: true, file: rel, etag: result.etag, ...afterWrite(appData, root, rel, result.before, result.after) });
  }));

  // ── Texto crudo (requiere confirmación) ──

  app.get('/api/apps/:id/env-files/raw', requireAuth, requireRecentAuth, wrap(async (req, res) => {
    const { appData, root } = getApp(req);
    const { rel, full } = resolveExistingEnvFile(root, req.query.file);
    const cur = readEnv(full);
    if (!cur.utf8) throw new EnvFileError('El archivo no es UTF-8 válido: edítalo fuera de Satellite');
    await audit(req, appData, rel, 'reveal', '*');
    const content = (cur.doc.bom ? cur.text.slice(1) : cur.text).replace(/\r\n/g, '\n');
    res.json({ success: true, file: rel, etag: cur.etag, content });
  }));

  app.put('/api/apps/:id/env-files/raw', requireAuth, requireRecentAuth, wrap(async (req, res) => {
    const { appData, root } = getApp(req);
    const { file, etag, content } = req.body || {};
    const { rel, full } = resolveExistingEnvFile(root, file);
    if (typeof etag !== 'string' || !etag) throw new EnvFileError('Falta el etag');
    if (typeof content !== 'string') throw new EnvFileError('Falta el contenido');
    if (content.includes('\0')) throw new EnvFileError('El contenido no puede tener caracteres nulos');
    const result = await withFileLock(full, async () => {
      const cur = readEnv(full);
      if (cur.etag !== etag) throw new EnvFileError('El archivo cambió desde que lo abriste. Se recargó: revisa y vuelve a aplicar tus cambios.', 409);
      if (!cur.utf8) throw new EnvFileError('El archivo no es UTF-8 válido: edítalo fuera de Satellite');
      // Conserva BOM y fin de línea del archivo original.
      let text = content.replace(/^﻿/, '').replace(/\r\n/g, '\n');
      if (cur.doc.eol === '\r\n') text = text.replace(/\n/g, '\r\n');
      if (cur.doc.bom) text = `﻿${text}`;
      const out = Buffer.from(text, 'utf8');
      if (out.length > MAX_FILE_BYTES) throw new EnvFileError('El contenido es demasiado grande (máx. 512 KB)', 413);
      const before = envfile.toObject(cur.doc);
      const after = envfile.toObject(envfile.parse(text));
      if (!out.equals(cur.buf)) {
        await db.transaction(async (client) => {
          for (const k of changedKeys(before, after)) await audit(req, appData, rel, k in after ? 'set' : 'delete', k, client);
          backups.save(appData.id, rel, cur.buf);
          atomicWrite(full, out);
        });
      }
      return { before, after, etag: envfile.etagOf(out) };
    });
    res.json({ success: true, file: rel, etag: result.etag, ...afterWrite(appData, root, rel, result.before, result.after) });
  }));

  // ── Auditoría ──

  app.get('/api/apps/:id/env-audit', requireAuth, wrap(async (req, res) => {
    const { appData } = getApp(req);
    res.json({ success: true, events: await db.getEnvAudit(appData.id, 100) });
  }));
}

module.exports = { createEnvRoutes, requireRecentAuth, REAUTH_MS, MASK };
