'use strict';

// Detalle de app: pestañas "Variables de entorno" y "Auditoría".
// Los valores nunca llegan por defecto: solo se revelan uno por uno tras confirmar la contraseña.

const ENV_ICONS = {
  key: icon('key', 12),
  eye: icon('eye'),
  eyeOff: icon('eye-off'),
  edit: icon('edit'),
  rename: icon('rename'),
  trash: icon('trash'),
  undo: icon('undo'),
  plus: icon('plus', 12),
  file: icon('file'),
  history: icon('history'),
  code: icon('code'),
  lock: icon('lock', 20),
  restart: icon('restart', 12),
  close: icon('close'),
};

const ENV_ACTION_LABELS = {
  reveal: 'Reveló', set: 'Cambió', delete: 'Eliminó', rename: 'Renombró', create: 'Creó', restore: 'Restauró',
};

const envState = {
  appId: null,
  tab: 'vars',
  list: null,          // respuesta de /env-files
  file: null,          // ruta relativa seleccionada
  content: null,       // respuesta de /content
  revealed: {},        // key -> valor revelado (solo en memoria, se borra al cambiar de archivo)
  pending: [],         // [{ op, key, value?, newKey? }]
  editing: null,       // { key, field: 'value' | 'key' } o { add: true }
  raw: null,           // { content, etag } en modo texto crudo
  backupsOpen: false,
  backups: [],
  notices: null,       // { restartRequired, rebuildRequired }
  reauthUntil: 0,
  lastEtag: null,
};

// ── HTTP ──

async function envApi(method, url, body) {
  const res = await fetch(url, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : {},
    body: body ? JSON.stringify(body) : undefined,
  });
  if (res.status === 401) { location.href = '/login'; return { status: 401, body: {} }; }
  let data = {};
  try { data = await res.json(); } catch { }
  return { status: res.status, body: data };
}

/** Llama a un endpoint protegido; si falta la confirmación pide la contraseña y reintenta una vez. */
async function envProtected(method, url, body) {
  if (Date.now() >= envState.reauthUntil && !(await ensureReauth())) return null;
  let r = await envApi(method, url, body);
  if (r.status === 403 && r.body.reauth_required) {
    envState.reauthUntil = 0;
    if (!(await ensureReauth())) return null;
    r = await envApi(method, url, body);
  }
  return r;
}

// ── Confirmación de contraseña ──

let reauthResolver = null;

function ensureReauth() {
  if (Date.now() < envState.reauthUntil) return Promise.resolve(true);
  return new Promise((resolve) => {
    reauthResolver = resolve;
    $('reauthPassword').value = '';
    $('reauthError').textContent = '';
    openLayer($('reauthModal'), { close: () => closeReauth(false), focus: $('reauthPassword') });
  });
}

function closeReauth(ok) {
  closeLayer($('reauthModal'));
  $('reauthPassword').value = '';
  if (reauthResolver) { const r = reauthResolver; reauthResolver = null; r(ok); }
}

async function submitReauth() {
  const password = $('reauthPassword').value;
  if (!password) return;
  const btn = $('reauthSubmit');
  btn.disabled = true;
  const r = await envApi('POST', '/api/auth/confirm', { password });
  btn.disabled = false;
  $('reauthPassword').value = '';
  if (r.status === 200 && r.body.success) {
    envState.reauthUntil = (r.body.expiresAt || Date.now() + 5 * 60 * 1000) - 5000;
    closeReauth(true);
  } else {
    $('reauthError').textContent = r.body.message || 'No se pudo confirmar';
    $('reauthPassword').focus();
  }
}

// ── Abrir / cerrar ──

function openAppDetail(id, tab = 'vars') {
  const app = appsMap[id];
  if (!app) return;
  Object.assign(envState, {
    appId: id, tab, list: null, file: null, content: null, revealed: {}, pending: [], editing: null,
    raw: null, backupsOpen: false, backups: [], notices: null, lastEtag: null,
  });
  $('envTitle').textContent = app.name;
  $('envSub').textContent = `${STACK_LABELS[app.stack] || app.stack} · ${app.path}`;
  openLayer($('envDrawer'), {
    close: () => (envState.editing ? envCancelEdit() : closeAppDetail()),
  });
  setEnvTab(tab);
}

async function closeAppDetail(force = false) {
  if (!envState.appId) return;
  if (!force && envState.pending.length) {
    const ok = await confirmDialog({
      title: 'Descartar cambios',
      html: `<p>Hay ${envState.pending.length} cambio(s) sin guardar en <b>${esc(envState.file)}</b>. ¿Cerrar y descartarlos?</p>`,
      confirmLabel: 'Descartar y cerrar', danger: true,
    });
    if (!ok) return;
  }
  closeLayer($('envDrawer'));
  envState.appId = null;
  envState.revealed = {};
  envState.raw = null;
  envState.pending = [];
}

function setEnvTab(tab) {
  envState.tab = tab;
  document.querySelectorAll('#envDrawer .env-tab').forEach(b => {
    const on = b.dataset.tab === tab;
    b.classList.toggle('active', on);
    b.setAttribute('aria-selected', on ? 'true' : 'false');
  });
  $('envVarsPane').style.display = tab === 'vars' ? '' : 'none';
  $('envAuditPane').style.display = tab === 'audit' ? '' : 'none';
  if (tab === 'vars') loadEnvFiles();
  else loadEnvAudit();
}

// ── Lista de archivos ──

async function loadEnvFiles(keepSelection = true) {
  const id = envState.appId;
  $('envFileList').innerHTML = `<div class="env-muted env-pad">Buscando archivos .env...</div>`;
  const r = await envApi('GET', `/api/apps/${id}/env-files`);
  if (envState.appId !== id) return;
  if (r.status !== 200) {
    $('envFileList').innerHTML = `<div class="env-muted env-pad">${esc(r.body.message || 'No se pudo leer la carpeta')}</div>`;
    return;
  }
  envState.list = r.body;
  renderEnvFileList();
  // El encabezado del editor usa tamaño y estado de git de la lista.
  if (envState.content && !envState.editing && !envState.raw) renderEnvEditor();
  const files = r.body.files;
  const still = keepSelection && envState.file && files.some(f => f.file === envState.file);
  if (still) return;
  const first = files.find(f => !f.template && f.loadedBy.length) || files.find(f => !f.template) || files[0];
  if (first) selectEnvFile(first.file);
  else renderEnvEditor();
}

function serviceLabel(role) {
  const app = appsMap[envState.appId];
  const svc = app?.services?.find(s => s.role === role);
  return svc ? `${KIND_LABELS[svc.kind] || svc.kind} (${role})` : role;
}

function renderEnvFileList() {
  const { files, services, git } = envState.list;
  const groups = services.map(s => ({ role: s.role, title: serviceLabel(s.role), sub: `carpeta ${s.cwd}`, files: [] }));
  const none = { role: null, title: 'Sin servicio', sub: 'fuera de las carpetas de los servicios', files: [] };
  for (const f of files) (groups.find(g => g.role === f.service) || none).files.push(f);
  if (none.files.length) groups.push(none);

  const item = (f) => {
    const badges = [];
    if (f.loadedBy.length) {
      badges.push(...f.loadedBy.map(l => `<span class="env-badge env-badge-ok" title="${l.injected ? 'Satellite lo inyecta' : 'El framework lo lee'} (precedencia ${l.precedence + 1})">cargado por ${esc(l.role)}</span>`));
    } else if (f.template) {
      badges.push('<span class="env-badge env-badge-info">plantilla</span>');
    } else {
      badges.push('<span class="env-badge env-badge-muted">no lo carga ningún servicio</span>');
    }
    if (f.notIgnoredWarning) badges.push('<span class="env-badge env-badge-warn" title="Tiene valores y git no lo ignora: podría subirse al repositorio">no ignorado por git</span>');
    return `
      <button class="env-file ${f.file === envState.file ? 'active' : ''}" data-file="${esc(f.file)}" onclick="selectEnvFile(this.dataset.file)">
        <span class="env-file-name">${ENV_ICONS.file}<span>${esc(f.file)}</span></span>
        <span class="env-file-meta">${f.count} variable${f.count === 1 ? '' : 's'} · ${fmtBytes(f.size)}</span>
        <span class="env-file-badges">${badges.join('')}</span>
      </button>`;
  };

  $('envFileList').innerHTML = `
    ${groups.map(g => `
      <div class="env-group">
        <div class="env-group-head"><span class="env-group-title">${esc(g.title)}</span><span class="env-group-sub">${esc(g.sub)}</span></div>
        ${g.files.length ? g.files.map(item).join('') : '<div class="env-muted env-group-empty">Sin archivos .env</div>'}
      </div>`).join('')}
    ${git ? '' : '<div class="env-muted env-pad">La carpeta no es un repositorio git: no se puede saber qué archivos se ignoran.</div>'}
    <button class="btn btn-ghost env-new-file" onclick="createEnvFilePrompt()">${ENV_ICONS.plus} Nuevo archivo .env</button>`;
}

async function selectEnvFile(file) {
  if (file !== envState.file && envState.pending.length) {
    const ok = await confirmDialog({
      title: 'Descartar cambios',
      html: `<p>Hay ${envState.pending.length} cambio(s) sin guardar en <b>${esc(envState.file)}</b>. ¿Cambiar de archivo y descartarlos?</p>`,
      confirmLabel: 'Descartar', danger: true,
    });
    if (!ok) return;
  }
  if (file !== envState.file) {
    envState.revealed = {};
    envState.pending = [];
    envState.editing = null;
    envState.raw = null;
    envState.backupsOpen = false;
    envState.notices = null;
  }
  envState.file = file;
  if (envState.list) renderEnvFileList();
  await loadEnvContent();
}

async function loadEnvContent() {
  const { appId, file } = envState;
  if (!file) return renderEnvEditor();
  const r = await envApi('GET', `/api/apps/${appId}/env-files/content?file=${encodeURIComponent(file)}`);
  if (envState.appId !== appId || envState.file !== file) return;
  if (r.status !== 200) {
    envState.content = null;
    toast(r.body.message || 'No se pudo leer el archivo', 'error');
    return renderEnvEditor();
  }
  envState.content = r.body;
  envState.lastEtag = r.body.etag;
  renderEnvEditor();
  if (envState.backupsOpen) loadEnvBackups();
}

// ── Editor ──

function fmtBytes(n) {
  if (n == null) return '—';
  if (n < 1024) return `${n} B`;
  return `${(n / 1024).toFixed(1)} KB`;
}

function pendingFor(key) {
  return {
    set: envState.pending.find(p => p.op === 'set' && p.key === key),
    del: envState.pending.find(p => p.op === 'delete' && p.key === key),
    ren: envState.pending.find(p => p.op === 'rename' && p.key === key),
  };
}

function renderEnvEditor() {
  const box = $('envEditor');
  const c = envState.content;
  if (!envState.file || !c) {
    box.innerHTML = `<div class="env-empty">${ENV_ICONS.file}<p>${envState.list && !envState.list.files.length ? 'Este proyecto no tiene archivos .env.' : 'Selecciona un archivo'}</p></div>`;
    return;
  }
  const meta = envState.list?.files.find(f => f.file === c.file);
  const loaded = c.loadedBy.length
    ? c.loadedBy.map(l => `<span class="env-badge env-badge-ok">cargado por ${esc(serviceLabel(l.role))}${l.injected ? ' · inyectado por Satellite' : ' · lo lee Next.js'}</span>`).join('')
    : '<span class="env-badge env-badge-muted">no lo carga ningún servicio</span>';

  const banners = [];
  if (meta?.notIgnoredWarning) {
    banners.push(`<div class="env-banner env-banner-warn">${icon('alert')}<span>Este archivo tiene valores y <b>git no lo ignora</b>: agrégalo a <code>.gitignore</code> para no subir secretos al repositorio.</span></div>`);
  }
  if (!c.editable) {
    banners.push(`<div class="env-banner env-banner-warn">${icon('alert')}<span>El archivo no es UTF-8 válido: Satellite no lo edita para no dañarlo.</span></div>`);
  }
  const n = envState.notices;
  if (n?.restartRequired?.length) {
    banners.push(`<div class="env-banner env-banner-info">${icon('info')}<span>Requiere reinicio para aplicar los cambios.</span>
      <span class="env-banner-acts">${n.restartRequired.map(role => `<button class="btn btn-ghost btn-sm env-mini" onclick="envRestart('${esc(role)}')">${ENV_ICONS.restart} Reiniciar ${esc(serviceLabel(role))}</button>`).join('')}</span></div>`);
  }
  if (n?.rebuildRequired) {
    banners.push(`<div class="env-banner env-banner-warn">${icon('alert')}<span>Cambió una variable <code>NEXT_PUBLIC_*</code>: Next.js la incrusta al compilar, así que requiere reconstruir (build), no solo reiniciar.</span></div>`);
  }
  if (c.template && (c.template.missing.length || c.template.extra.length)) {
    const missing = c.template.missing.filter(k => !envState.pending.some(p => p.op === 'set' && p.key === k));
    banners.push(`<div class="env-banner env-banner-tpl">
      <div class="env-tpl-title">Comparado con <code>${esc(c.template.file)}</code></div>
      ${missing.length ? `<div class="env-tpl-row"><span class="env-tpl-label">Faltan</span>${missing.map(k => `<button class="env-chip" onclick="envAddFromTemplate('${esc(k)}')" title="Agregar ${esc(k)}">${ENV_ICONS.plus}${esc(k)}</button>`).join('')}</div>` : ''}
      ${c.template.extra.length ? `<div class="env-tpl-row"><span class="env-tpl-label">Extras</span>${c.template.extra.map(k => `<span class="env-chip env-chip-muted">${esc(k)}</span>`).join('')}<span class="env-muted">no están en la plantilla (solo informativo)</span></div>` : ''}
    </div>`);
  }

  const head = `
    <div class="env-editor-head">
      <div class="env-editor-title">
        <div class="env-editor-file">${ENV_ICONS.file}<span>${esc(c.file)}</span></div>
        <div class="env-editor-meta">${c.variables.length} línea(s) con variables · ${c.eol}${c.bom ? ' · BOM' : ''} · ${fmtBytes(meta?.size)}${meta?.gitIgnored === true ? ' · ignorado por git' : ''}</div>
        <div class="env-file-badges">${loaded}</div>
      </div>
      <div class="env-editor-acts">
        <button class="btn btn-ghost btn-sm env-mini ${envState.backupsOpen ? 'active' : ''}" onclick="toggleEnvBackups()">${ENV_ICONS.history} Respaldos</button>
        <button class="btn btn-ghost btn-sm env-mini" onclick="openEnvRaw()" ${c.editable ? '' : 'disabled'}>${ENV_ICONS.code} Texto crudo</button>
      </div>
    </div>`;

  if (envState.raw) {
    box.innerHTML = `${head}${banners.join('')}
      <div class="env-raw">
        <div class="env-raw-note">${ENV_ICONS.lock}<span>Modo texto crudo: los valores están visibles. Se guarda con el mismo control de versión (etag); se conservan BOM y fin de línea del archivo.</span></div>
        <textarea id="envRawText" class="env-raw-text" spellcheck="false" autocomplete="off"></textarea>
        <div class="env-raw-acts">
          <button class="btn btn-ghost" onclick="closeEnvRaw()">Cancelar</button>
          <button class="btn btn-primary" id="envRawSave" onclick="saveEnvRaw()">Guardar texto</button>
        </div>
      </div>
      ${envState.backupsOpen ? '<div class="env-backups" id="envBackups"></div>' : ''}`;
    $('envRawText').value = envState.raw.content;
    if (envState.backupsOpen) renderEnvBackups();
    return;
  }

  const rows = c.variables.map(v => envRowHTML(v)).join('');
  const adds = envState.pending.filter(p => p.op === 'set' && !c.variables.some(v => v.key === p.key));
  const addRows = adds.map(p => `
    <tr class="env-row env-row-new">
      <td class="env-key"><span class="env-key-text">${esc(p.key)}</span><span class="env-badge env-badge-ok">nueva</span></td>
      <td class="env-val"><span class="env-mask">${p.value === '' ? '<span class="env-muted">(vacío)</span>' : '••••••'}</span></td>
      <td class="env-line">—</td>
      <td class="env-acts"><button class="icon-btn icon-btn-sm" title="Quitar" aria-label="Quitar ${esc(p.key)}" onclick="envUndo('${esc(p.key)}')">${ENV_ICONS.undo}</button></td>
    </tr>`).join('');
  const addForm = envState.editing?.add ? `
    <tr class="env-row env-row-edit">
      <td class="env-key"><input id="envNewKey" class="input mono env-input" placeholder="NUEVA_CLAVE"
        onkeydown="if(event.key==='Enter')envConfirmAdd();if(event.key==='Escape')envCancelEdit()" autocomplete="off" spellcheck="false" value="${esc(envState.editing.key || '')}"></td>
      <td class="env-val"><input id="envNewVal" class="input mono env-input" placeholder="valor" autocomplete="off" spellcheck="false" type="password"
        onkeydown="if(event.key==='Enter')envConfirmAdd();if(event.key==='Escape')envCancelEdit()"></td>
      <td class="env-line">—</td>
      <td class="env-acts"><button class="btn btn-primary btn-sm env-mini" onclick="envConfirmAdd()">Agregar</button><button class="icon-btn icon-btn-sm" title="Cancelar" onclick="envCancelEdit()">${ENV_ICONS.close}</button></td>
    </tr>` : '';

  const pendingBar = envState.pending.length ? `
    <div class="env-pending">
      <span><b>${envState.pending.length}</b> cambio(s) sin guardar</span>
      <span class="env-pending-acts">
        <button class="btn btn-ghost btn-sm env-mini" onclick="envDiscard()">Descartar</button>
        <button class="btn btn-primary btn-sm env-mini" onclick="envSave()">Guardar</button>
      </span>
    </div>` : '';

  box.innerHTML = `${head}${banners.join('')}
    <div class="env-table-wrap">
      <table class="env-table">
        <thead><tr><th>Clave</th><th>Valor</th><th class="env-line">Línea</th><th class="env-acts-h"></th></tr></thead>
        <tbody>${rows}${addRows}${addForm}</tbody>
      </table>
      ${!c.variables.length && !adds.length && !addForm ? '<div class="env-muted env-pad">El archivo no tiene variables.</div>' : ''}
    </div>
    <div class="env-table-foot">
      <button class="btn btn-ghost btn-sm env-mini" onclick="envStartAdd()" ${c.editable ? '' : 'disabled'}>${ENV_ICONS.plus} Agregar variable</button>
    </div>
    ${pendingBar}
    ${envState.backupsOpen ? '<div class="env-backups" id="envBackups"></div>' : ''}`;

  if (envState.backupsOpen) renderEnvBackups();
  // Foco inmediato en el campo que se está editando.
  const ed = envState.editing;
  if (ed) {
    const el = $(ed.add ? (ed.key ? 'envNewVal' : 'envNewKey') : 'envEditInput');
    if (el) { el.focus(); if (el.select && !ed.add) el.select(); }
  }
}

function envRowHTML(v) {
  const c = envState.content;
  const p = pendingFor(v.key);
  const k = esc(v.key);
  const editingVal = envState.editing && envState.editing.key === v.key && envState.editing.field === 'value' && v.effective;
  const editingKey = envState.editing && envState.editing.key === v.key && envState.editing.field === 'key' && v.effective;
  const revealed = envState.revealed[`${v.key}@${v.line}`];

  let valueHTML;
  if (editingVal) {
    valueHTML = `<input id="envEditInput" class="input mono env-input" type="${revealed !== undefined || v.value !== undefined ? 'text' : 'password'}" autocomplete="off" spellcheck="false"
      placeholder="Nuevo valor" value="${esc(p.set ? '' : (revealed ?? v.value ?? ''))}"
      onkeydown="if(event.key==='Enter')envConfirmEdit();if(event.key==='Escape')envCancelEdit()">`;
  } else if (p.del) {
    valueHTML = '<span class="env-muted">se eliminará</span>';
  } else if (p.set && v.effective) {
    valueHTML = '<span class="env-mask">••••••</span><span class="env-badge env-badge-ok">valor nuevo</span>';
  } else if (v.value !== undefined) {
    valueHTML = v.value === '' ? '<span class="env-muted">(vacío)</span>' : `<span class="env-plain">${esc(v.value)}</span>`;
  } else if (revealed !== undefined) {
    valueHTML = revealed === '' ? '<span class="env-muted">(vacío)</span>' : `<span class="env-plain env-revealed">${esc(revealed)}</span>`;
  } else {
    valueHTML = `<span class="env-mask" title="${v.length == null ? 'Clave sensible: longitud oculta' : `${v.length} caracteres`}">${v.masked}</span>${v.length != null ? `<span class="env-len">${v.length}</span>` : ''}`;
  }

  const notes = [];
  if (v.duplicated) notes.push(`<span class="env-badge env-badge-warn" title="La clave aparece más de una vez; gana la última">${v.effective ? 'duplicada · efectiva' : 'duplicada · ignorada'}</span>`);
  if (v.overriddenBy.length) {
    notes.push(...v.overriddenBy.map(o => `<span class="env-badge env-badge-muted" title="Un archivo de mayor precedencia define la misma clave">sobrescrita por ${esc(o.file)} (${esc(o.role)})</span>`));
  }
  if (p.ren) notes.push(`<span class="env-badge env-badge-ok">se renombra a ${esc(p.ren.newKey)}</span>`);

  const keyHTML = editingKey
    ? `<input id="envEditInput" class="input mono env-input" value="${k}" autocomplete="off" spellcheck="false"
        onkeydown="if(event.key==='Enter')envConfirmEdit();if(event.key==='Escape')envCancelEdit()">`
    : `<span class="env-key-text">${k}</span>`;

  const canEdit = c.editable && v.effective;
  const hasPending = p.set || p.del || p.ren;
  let acts;
  if (editingVal || editingKey) {
    acts = `<button class="btn btn-primary btn-sm env-mini" onclick="envConfirmEdit()">Aceptar</button><button class="icon-btn icon-btn-sm" title="Cancelar" onclick="envCancelEdit()">${ENV_ICONS.close}</button>`;
  } else {
    const eye = v.value === undefined
      ? (revealed !== undefined
        ? `<button class="icon-btn icon-btn-sm" title="Ocultar" aria-label="Ocultar ${k}" onclick="envHide('${k}', ${v.line})">${ENV_ICONS.eyeOff}</button>`
        : `<button class="icon-btn icon-btn-sm" title="Revelar (pide contraseña)" aria-label="Revelar ${k}" onclick="envReveal('${k}', ${v.line})">${ENV_ICONS.eye}</button>`)
      : '';
    acts = `${eye}
      ${canEdit && !p.del ? `<button class="icon-btn icon-btn-sm" title="Editar valor" aria-label="Editar ${k}" onclick="envStartEdit('${k}', 'value')">${ENV_ICONS.edit}</button>` : ''}
      ${canEdit && !p.del ? `<button class="icon-btn icon-btn-sm" title="Renombrar" aria-label="Renombrar ${k}" onclick="envStartEdit('${k}', 'key')">${ENV_ICONS.rename}</button>` : ''}
      ${canEdit && !p.del ? `<button class="icon-btn icon-btn-sm env-del" title="Eliminar" aria-label="Eliminar ${k}" onclick="envDelete('${k}')">${ENV_ICONS.trash}</button>` : ''}
      ${hasPending && v.effective ? `<button class="icon-btn icon-btn-sm" title="Deshacer" aria-label="Deshacer cambios de ${k}" onclick="envUndo('${k}')">${ENV_ICONS.undo}</button>` : ''}`;
  }

  return `
    <tr class="env-row ${v.effective ? '' : 'env-row-shadowed'} ${p.del ? 'env-row-deleted' : ''} ${hasPending && v.effective ? 'env-row-changed' : ''}">
      <td class="env-key">${keyHTML}${notes.length ? `<div class="env-notes">${notes.join('')}</div>` : ''}</td>
      <td class="env-val">${valueHTML}</td>
      <td class="env-line">${v.line}</td>
      <td class="env-acts">${acts}</td>
    </tr>`;
}

// ── Revelar ──

async function envReveal(key, line) {
  const { appId, file } = envState;
  const r = await envProtected('POST', `/api/apps/${appId}/env-files/reveal`, { file, key, line });
  if (!r) return;
  if (r.status !== 200) return toast(r.body.message || 'No se pudo revelar', 'error');
  if (envState.appId !== appId || envState.file !== file) return;
  envState.revealed[`${key}@${line}`] = r.body.value;
  renderEnvEditor();
}

function envHide(key, line) {
  delete envState.revealed[`${key}@${line}`];
  renderEnvEditor();
}

// ── Cambios pendientes ──

const ENV_KEY_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;

function envStartEdit(key, field) {
  envState.editing = { key, field };
  renderEnvEditor();
}

function envStartAdd(key = '') {
  envState.editing = { add: true, key };
  renderEnvEditor();
}

function envCancelEdit() {
  envState.editing = null;
  renderEnvEditor();
}

function upsertPending(change) {
  const p = envState.pending;
  if (change.op === 'set') {
    const i = p.findIndex(x => x.op === 'set' && x.key === change.key);
    if (i !== -1) p[i] = change; else p.push(change);
  } else {
    p.push(change);
  }
}

function envConfirmEdit() {
  const ed = envState.editing;
  if (!ed) return;
  const input = $('envEditInput');
  if (ed.field === 'value') {
    const value = input.value;
    if (value === '••••••') return toast('Escribe el valor real; la máscara no se guarda', 'warning');
    const ren = pendingFor(ed.key).ren;
    upsertPending({ op: 'set', key: ed.key, value });
    if (ren) { // el set debe aplicarse antes del rename
      envState.pending = envState.pending.filter(x => x !== ren);
      envState.pending.push(ren);
    }
  } else {
    const newKey = input.value.trim();
    if (!ENV_KEY_RE.test(newKey)) return toast('Clave inválida: letras, números y guion bajo; no puede empezar con número', 'warning');
    if (newKey !== ed.key) {
      if (envState.content.variables.some(v => v.key === newKey) || envState.pending.some(x => x.key === newKey || x.newKey === newKey)) {
        return toast(`Ya existe la clave ${newKey}`, 'warning');
      }
      envState.pending = envState.pending.filter(x => !(x.op === 'rename' && x.key === ed.key));
      envState.pending.push({ op: 'rename', key: ed.key, newKey });
    }
  }
  envState.editing = null;
  renderEnvEditor();
}

function envConfirmAdd() {
  const key = $('envNewKey').value.trim();
  const value = $('envNewVal').value;
  if (!ENV_KEY_RE.test(key)) return toast('Clave inválida: letras, números y guion bajo; no puede empezar con número', 'warning');
  if (envState.content.variables.some(v => v.key === key) || envState.pending.some(x => x.key === key || x.newKey === key)) {
    return toast(`La clave ${key} ya existe: edítala en su fila`, 'warning');
  }
  upsertPending({ op: 'set', key, value });
  envState.editing = null;
  renderEnvEditor();
}

function envAddFromTemplate(key) {
  envStartAdd(key);
}

function envDelete(key) {
  envState.pending = envState.pending.filter(x => x.key !== key);
  envState.pending.push({ op: 'delete', key });
  renderEnvEditor();
}

function envUndo(key) {
  envState.pending = envState.pending.filter(x => x.key !== key);
  renderEnvEditor();
}

function envDiscard() {
  envState.pending = [];
  envState.editing = null;
  renderEnvEditor();
}

function changeSummary(ch) {
  const isNew = ch.op === 'set' && !envState.content.variables.some(v => v.key === ch.key);
  if (ch.op === 'set') return isNew ? `Agregar <code>${esc(ch.key)}</code>` : `Cambiar el valor de <code>${esc(ch.key)}</code>`;
  if (ch.op === 'delete') return `Eliminar <code>${esc(ch.key)}</code>`;
  return `Renombrar <code>${esc(ch.key)}</code> a <code>${esc(ch.newKey)}</code>`;
}

async function envSave() {
  const { appId, file, content } = envState;
  if (!envState.pending.length) return;
  const changes = envState.pending.map(ch => ({ ...ch }));
  const ok = await confirmDialog({
    title: `Guardar cambios en ${file}`,
    html: `<p>Se aplicarán estos cambios (los valores no se muestran):</p>
      <ul class="env-summary">${changes.map(ch => `<li>${changeSummary(ch)}</li>`).join('')}</ul>
      <p class="env-muted">Antes de escribir se guarda un respaldo del archivo actual.</p>`,
    confirmLabel: 'Guardar',
  });
  if (!ok) return;
  const r = await envProtected('PATCH', `/api/apps/${appId}/env-files`, { file, etag: content.etag, changes });
  if (!r) return;
  if (r.status === 409) {
    toast(r.body.message || 'El archivo cambió en disco; se recargó', 'warning');
    await loadEnvContent();
    return;
  }
  if (r.status !== 200) return toast(r.body.message || 'No se pudo guardar', 'error');
  envState.lastEtag = r.body.etag;
  envState.pending = [];
  envState.revealed = {};
  envState.notices = { restartRequired: r.body.restartRequired, rebuildRequired: r.body.rebuildRequired };
  toast(`Guardado ${file}`, 'success');
  await Promise.all([loadEnvContent(), loadEnvFiles()]);
}

async function envRestart(role) {
  await doRestart(envState.appId, role);
  if (envState.notices) {
    envState.notices.restartRequired = envState.notices.restartRequired.filter(r => r !== role);
    renderEnvEditor();
  }
}

// ── Texto crudo ──

async function openEnvRaw() {
  const { appId, file } = envState;
  if (envState.pending.length) return toast('Guarda o descarta los cambios pendientes antes de abrir el texto crudo', 'warning');
  const r = await envProtected('GET', `/api/apps/${appId}/env-files/raw?file=${encodeURIComponent(file)}`);
  if (!r) return;
  if (r.status !== 200) return toast(r.body.message || 'No se pudo abrir', 'error');
  if (envState.appId !== appId || envState.file !== file) return;
  envState.raw = { content: r.body.content, etag: r.body.etag };
  renderEnvEditor();
  setTimeout(() => $('envRawText')?.focus(), 0);
}

function closeEnvRaw() {
  envState.raw = null;
  renderEnvEditor();
}

async function saveEnvRaw() {
  const { appId, file } = envState;
  const content = $('envRawText').value;
  const r = await envProtected('PUT', `/api/apps/${appId}/env-files/raw`, { file, etag: envState.raw.etag, content });
  if (!r) return;
  if (r.status === 409) {
    toast(r.body.message || 'El archivo cambió en disco; se recargó', 'warning');
    envState.raw = null;
    await openEnvRaw();
    return;
  }
  if (r.status !== 200) return toast(r.body.message || 'No se pudo guardar', 'error');
  envState.lastEtag = r.body.etag;
  envState.raw = null;
  envState.notices = { restartRequired: r.body.restartRequired, rebuildRequired: r.body.rebuildRequired };
  toast(`Guardado ${file}`, 'success');
  await Promise.all([loadEnvContent(), loadEnvFiles()]);
}

// ── Respaldos ──

function toggleEnvBackups() {
  envState.backupsOpen = !envState.backupsOpen;
  renderEnvEditor();
  if (envState.backupsOpen) loadEnvBackups();
}

async function loadEnvBackups() {
  const { appId, file } = envState;
  const r = await envApi('GET', `/api/apps/${appId}/env-files/backups?file=${encodeURIComponent(file)}`);
  if (envState.appId !== appId || envState.file !== file) return;
  envState.backups = r.status === 200 ? r.body.backups : [];
  renderEnvBackups();
}

function fmtDateTime(iso) {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '—' : d.toLocaleString('es-MX', { dateStyle: 'medium', timeStyle: 'medium' });
}

function renderEnvBackups() {
  const box = $('envBackups');
  if (!box) return;
  const list = envState.backups;
  box.innerHTML = `
    <div class="env-backups-head">${ENV_ICONS.history}<span>Respaldos de ${esc(envState.file)}</span><span class="env-muted">se conservan los últimos 20</span></div>
    ${list.length ? `<ul class="env-backup-list">${list.map(b => `
      <li class="env-backup">
        <span>${esc(fmtDateTime(b.createdAt))}</span>
        <span class="env-muted">${fmtBytes(b.size)}</span>
        <button class="btn btn-ghost btn-sm env-mini" onclick="restoreEnvBackup('${esc(b.id)}')">Restaurar</button>
      </li>`).join('')}</ul>` : '<div class="env-muted env-pad">Aún no hay respaldos: se crean antes de cada escritura.</div>'}`;
}

async function restoreEnvBackup(id) {
  const { appId, file } = envState;
  const b = envState.backups.find(x => x.id === id);
  const ok = await confirmDialog({
    title: 'Restaurar respaldo',
    html: `<p>Se reemplazará <b>${esc(file)}</b> con el respaldo del ${esc(fmtDateTime(b?.createdAt))}.</p>
      <p class="env-muted">El contenido actual se respalda antes de restaurar.</p>`,
    confirmLabel: 'Restaurar',
  });
  if (!ok) return;
  const r = await envProtected('POST', `/api/apps/${appId}/env-files/restore`, { file, backup: id });
  if (!r) return;
  if (r.status !== 200) return toast(r.body.message || 'No se pudo restaurar', 'error');
  envState.lastEtag = r.body.etag;
  envState.pending = [];
  envState.revealed = {};
  envState.raw = null;
  envState.notices = { restartRequired: r.body.restartRequired, rebuildRequired: r.body.rebuildRequired };
  toast(`Restaurado ${file}`, 'success');
  await Promise.all([loadEnvContent(), loadEnvFiles()]);
}

// ── Crear archivo ──

async function createEnvFilePrompt() {
  const list = envState.list;
  const dirs = [...new Set(list.services.map(s => (s.cwd === '.' ? '' : s.cwd)))];
  const templates = list.files.filter(f => f.template);
  const ok = await confirmDialog({
    title: 'Nuevo archivo .env',
    html: `
      <div class="field">
        <label class="field-label" for="envNewFile">Ruta relativa al proyecto</label>
        <input id="envNewFile" class="input mono" value="${esc(dirs[0] ? `${dirs[0]}/.env.local` : '.env.local')}" autocomplete="off" spellcheck="false">
        <span class="field-help">Solo nombres <code>.env</code> o <code>.env.*</code>, dentro de una carpeta existente.</span>
      </div>
      <div class="field">
        <label class="field-label" for="envNewTpl">Copiar de una plantilla</label>
        <select id="envNewTpl" class="input">
          <option value="">Archivo vacío</option>
          ${templates.map(t => `<option value="${esc(t.file)}">${esc(t.file)}</option>`).join('')}
        </select>
      </div>`,
    confirmLabel: 'Crear',
  });
  if (!ok) return;
  const file = $('envNewFile').value.trim();
  const fromTemplate = $('envNewTpl').value || undefined;
  const r = await envProtected('POST', `/api/apps/${envState.appId}/env-files/create`, { file, fromTemplate });
  if (!r) return;
  if (r.status !== 200) return toast(r.body.message || 'No se pudo crear', 'error');
  toast(`Creado ${r.body.file}`, 'success');
  await loadEnvFiles();
  selectEnvFile(r.body.file);
}

// ── Auditoría ──

async function loadEnvAudit() {
  const id = envState.appId;
  const box = $('envAuditList');
  box.innerHTML = '<div class="env-muted env-pad">Cargando...</div>';
  const r = await envApi('GET', `/api/apps/${id}/env-audit`);
  if (envState.appId !== id) return;
  const events = r.status === 200 ? r.body.events : [];
  if (!events.length) {
    box.innerHTML = '<div class="env-muted env-pad">Sin eventos. Aquí aparece cada vez que alguien revela, cambia, crea o restaura variables (nunca los valores).</div>';
    return;
  }
  box.innerHTML = `
    <table class="env-table env-audit-table">
      <thead><tr><th>Fecha</th><th>Usuario</th><th>Acción</th><th>Archivo</th><th>Clave</th></tr></thead>
      <tbody>${events.map(e => `
        <tr>
          <td class="env-nowrap">${esc(fmtDateTime(e.createdAt))}</td>
          <td>${esc(e.userEmail || '—')}</td>
          <td><span class="env-badge env-act-${esc(e.action)}">${esc(ENV_ACTION_LABELS[e.action] || e.action)}</span></td>
          <td class="mono">${esc(e.file)}</td>
          <td class="mono">${e.key === '*' ? '<span class="env-muted">archivo completo</span>' : esc(e.key || '—')}</td>
        </tr>`).join('')}</tbody>
    </table>
    <div class="env-muted env-pad">Últimos ${events.length} eventos.</div>`;
}

// ── WebSocket ──

function handleEnvUpdate(msg) {
  if (!envState.appId || msg.appId !== envState.appId) return;
  if (envState.tab === 'audit') return loadEnvAudit();
  loadEnvFiles();
  if (msg.file === envState.file && !envState.raw) {
    envApi('GET', `/api/apps/${msg.appId}/env-files/content?file=${encodeURIComponent(msg.file)}`).then((r) => {
      if (r.status !== 200 || envState.file !== msg.file || r.body.etag === envState.lastEtag) return;
      envState.content = r.body;
      envState.lastEtag = r.body.etag;
      envState.revealed = {};
      renderEnvEditor();
      toast(`${msg.file} cambió en otra sesión; se recargó`, 'info');
    });
  }
}

registerActions({
  'env-open': el => openAppDetail(el.dataset.id),
  'env-close': () => closeAppDetail(),
  'env-tab': el => setEnvTab(el.dataset.tab),
  'reauth-cancel': () => closeReauth(false),
  'reauth-submit': () => submitReauth(),
});
