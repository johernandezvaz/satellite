'use strict';

let ws = null;
let appsMap = {};
let currentDrawerApp = null;


async function checkAuth() {
  try {
    const res = await fetch('/api/auth/me');
    if (res.status === 401 || !res.ok) {
      location.href = '/login';
      return false;
    }
    const data = await res.json();
    if (!data.authenticated) {
      location.href = '/login';
      return false;
    }

    $('userEmail').textContent = data.email;
    $('userInfo').hidden = false;
    $('logoutBtn').hidden = false;
    return true;
  } catch {
    location.href = '/login';
    return false;
  }
}

async function doLogout() {
  await fetch('/api/auth/logout', { method: 'POST' }).catch(() => { });
  location.href = '/login';
}


function connectWS() {
  const protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
  ws = new WebSocket(`${protocol}//${location.host}`);

  ws.onopen = () => setConn(true);
  // Si la sesión expiró, el servidor rechaza el WebSocket (401): checkAuth redirige a /login.
  ws.onclose = () => {
    setConn(false);
    setTimeout(async () => { if (await checkAuth()) connectWS(); }, 3500);
  };
  ws.onerror = () => ws.close();

  ws.onmessage = ({ data }) => {
    try { handleMsg(JSON.parse(data)); } catch { }
  };
}

function setConn(ok) {
  $('connBadge').dataset.state = ok ? 'connected' : 'disconnected';
  $('connLabel').textContent = ok ? 'Conectado' : 'Reconectando…';
}


// ── Navegación ──

function showView(name) {
  for (const [view, nav] of [['panel', 'navPanel'], ['sql', 'navSql'], ['console', 'navConsole']]) {
    $(`${view}View`).hidden = view !== name;
    if (view === name) $(nav).setAttribute('aria-current', 'page');
    else $(nav).removeAttribute('aria-current');
  }
}

function closeSidebar() {
  closeLayer($('sidebar'));
}

/** Vuelve a la vista de proyectos; false si el editor SQL tiene una transacción abierta. */
function goToPanel() {
  closeSidebar();
  if (!$('sqlView').hidden) return closeSqlView();
  showView('panel');
  return true;
}

function goToProject(id) {
  if (!goToPanel()) return;
  const card = cardOf(id);
  if (!card) return;
  card.scrollIntoView({ block: 'center' });
  card.focus({ preventScroll: true });
}


function handleMsg(msg) {
  switch (msg.type) {

    case 'init':
      appsMap = {};
      msg.apps.forEach(a => { appsMap[a.id] = a; });
      renderAll();
      setConsoleState(msg.console);
      break;

    case 'console':
      setConsoleState(msg);
      break;

    case 'apps': {
      const newIds = new Set(msg.apps.map(a => a.id));
      Object.keys(appsMap).forEach(id => {
        if (!newIds.has(id)) delete appsMap[id];
      });
      msg.apps.forEach(a => { appsMap[a.id] = a; });
      renderAll();
      break;
    }

    case 'status': {
      const svc = findService(msg.id, msg.service);
      if (svc) {
        const prev = svc.state || {};
        const startTime = msg.status === 'running' ? (prev.startTime || Date.now())
          : msg.status === 'starting' ? Date.now() : null;
        svc.state = { ...prev, status: msg.status, startTime };
        if (msg.status === 'starting') svc.state.errorCount = 0;
        recomputeApp(msg.id);
        patchCard(msg.id);
        updateStats();
      }
      break;
    }

    case 'app_status':
      if (appsMap[msg.id]) {
        appsMap[msg.id].state = { ...appsMap[msg.id].state, status: msg.status };
        patchCard(msg.id);
        updateStats();
      }
      break;

    case 'error': {
      const svc = findService(msg.id, msg.service);
      if (svc) {
        svc.state = { ...svc.state, errorCount: (svc.state?.errorCount || 0) + 1 };
        recomputeApp(msg.id);
        patchCard(msg.id);
        updateStats();
        const filter = $('errFilter').value;
        if (currentDrawerApp === msg.id && (!filter || filter === msg.service)) {
          appendErrEntry({ ...msg.error, service: msg.service });
        }
      }
      break;
    }

    case 'update':
      handleUpdateMsg(msg);
      break;

    case 'env_update':
      if (typeof handleEnvUpdate === 'function') handleEnvUpdate(msg);
      break;

    case 'db_update': {
      const svc = findService(msg.id, msg.service);
      if (svc) {
        svc.database = msg.database;
        patchCard(msg.id);
      }
      break;
    }
  }
}

function findService(appId, role) {
  return appsMap[appId]?.services?.find(s => s.role === role) || null;
}

// Estado agregado calculado en el cliente (el servidor también lo envía con app_status).
function aggregateStatus(statuses) {
  if (!statuses.length) return 'stopped';
  if (statuses.includes('error')) return 'error';
  if (statuses.includes('starting')) return 'starting';
  if (statuses.every(s => s === 'running')) return 'running';
  if (statuses.every(s => s === 'stopped')) return 'stopped';
  return 'partial';
}

function recomputeApp(id) {
  const app = appsMap[id];
  if (!app) return;
  const states = app.services.map(s => s.state || { status: 'stopped' });
  const times = states.filter(s => s.status === 'running' && s.startTime).map(s => s.startTime);
  app.state = {
    ...app.state,
    status: aggregateStatus(states.map(s => s.status)),
    errorCount: states.reduce((n, s) => n + (s.errorCount || 0), 0),
    startTime: times.length ? Math.min(...times) : null,
  };
}


// ── Iconos y etiquetas ──

const KIND_LABELS = { nextjs: 'Next.js', fastapi: 'FastAPI', flask: 'Flask', django: 'Django' };
const STACK_LABELS = {
  'nextjs': 'Next.js',
  'nextjs+fastapi': 'Next.js + FastAPI',
  'nextjs+flask': 'Next.js + Flask',
  'fastapi': 'FastAPI',
  'flask': 'Flask',
  'django': 'Django',
};
const STACK_SERVICES = {
  'nextjs': [{ role: 'web', kind: 'nextjs' }],
  'nextjs+fastapi': [{ role: 'web', kind: 'nextjs' }, { role: 'api', kind: 'fastapi' }],
  'nextjs+flask': [{ role: 'web', kind: 'nextjs' }, { role: 'api', kind: 'flask' }],
  'fastapi': [{ role: 'api', kind: 'fastapi' }],
  'flask': [{ role: 'api', kind: 'flask' }],
  'django': [{ role: 'api', kind: 'django' }],
};
const ENTRY_PLACEHOLDERS = {
  fastapi: ['main:app', 'modulo:objeto o modulo:funcion()'],
  flask: ['app:create_app()', 'modulo:objeto o modulo:funcion() (factory)'],
  django: ['miproyecto.wsgi:application', 'proyecto.wsgi:application'],
};

// Estado que emite el backend → variante de state-pill y etiqueta.
// "partial" (unos servicios corren y otros no) usa el estilo de degraded.
const STATUS_PILLS = {
  stopped: ['stopped', 'Detenido'],
  starting: ['starting', 'Iniciando'],
  running: ['running', 'En ejecución'],
  error: ['crashed', 'Caído'],
  partial: ['degraded', 'Parcial'],
};
const PILL_ICONS = { crashed: 'x-circle', degraded: 'alert' };

function pillInfo(status) {
  return STATUS_PILLS[status] || ['stopped', status];
}

/** Punto o icono del estado: la señal que no depende del color. */
function stateMark(variant) {
  return PILL_ICONS[variant] ? icon(PILL_ICONS[variant], 12) : '<span class="dot"></span>';
}

function pillHTML(status) {
  const [variant, label] = pillInfo(status);
  return `<span class="state-pill state-${variant}" data-status="${esc(status)}">${stateMark(variant)}${esc(label)}</span>`;
}


// ── Tarjetas ──
// Cada tarjeta se pinta una vez; los cambios de estado solo tocan los nodos afectados (patchCard),
// así no se pierde el foco ni la salida de git. Si cambia la configuración se vuelve a pintar.

function cardOf(id) {
  return document.querySelector(`.project-card[data-id="${CSS.escape(id)}"]`);
}

function cardSignature(app) {
  return JSON.stringify([app.name, app.stack, (app.services || []).map(({ state, ...svc }) => svc)]);
}

function renderAll() {
  const grid = $('appsGrid');
  const apps = Object.values(appsMap);
  $('emptyState').hidden = apps.length > 0;

  grid.querySelectorAll('.project-card').forEach(el => { if (!appsMap[el.dataset.id]) el.remove(); });
  apps.forEach(app => {
    if (cardOf(app.id)) patchCard(app.id);
    else {
      const card = document.createElement('article');
      card.className = 'project-card';
      card.dataset.id = app.id;
      card.tabIndex = -1;
      grid.appendChild(card);
      patchCard(app.id);
    }
  });

  renderSidebarProjects(apps);
  updateStats();
}

function removeCard(id) {
  const card = cardOf(id);
  const hadFocus = card?.contains(document.activeElement);
  card?.remove();
  if (hadFocus) $('addAppBtn').focus();
  renderSidebarProjects(Object.values(appsMap));
  $('emptyState').hidden = Object.keys(appsMap).length > 0;
}

function renderSidebarProjects(apps) {
  const focused = $('sidebarProjects').contains(document.activeElement) ? document.activeElement.dataset.id : null;
  $('sidebarProjects').innerHTML = apps.map(app => {
    const [variant, label] = pillInfo(app.state?.status || 'stopped');
    return `<button type="button" class="sidebar-item" data-action="nav-project" data-id="${esc(app.id)}" title="${esc(app.name)} · ${esc(label)}">
      <span class="sidebar-mark state-${variant}">${stateMark(variant)}</span><span>${esc(app.name)}</span><span class="sr-only">, ${esc(label)}</span>
    </button>`;
  }).join('');
  if (focused) $('sidebarProjects').querySelector(`[data-id="${CSS.escape(focused)}"]`)?.focus();
}

function dbText(database) {
  if (!database || !database.type || database.type === 'Unknown') return { type: 'Sin BD', name: 'No detectada' };
  return { type: database.type, name: database.name || '—' };
}

function plural(n, one, many) {
  return `${n} ${n === 1 ? one : many}`;
}

function serviceRowHTML(app, svc) {
  const db = dbText(svc.database);
  const kind = esc(KIND_LABELS[svc.kind] || svc.kind);
  const role = esc(svc.role);
  const meta = [svc.packageManager, db.type, db.name].filter(Boolean).map(esc).join(' · ');
  const target = `data-id="${esc(app.id)}" data-role="${role}"`;
  return `
    <div class="service-row" data-role="${role}" role="group" aria-label="${kind} (${role})">
      <span class="service-icon">${icon(ICON_SHAPES[svc.kind] ? svc.kind : 'generic', 20)}</span>
      <div class="service-main">
        <div class="service-id"><span class="service-key" title="${kind}">${kind}</span><span class="service-role">${role}</span></div>
        <div class="service-meta" title="${meta}">${meta}</div>
      </div>
      <button type="button" class="tag tag-error tag-btn" data-action="errors-open" ${target} data-slot="errors" hidden></button>
      <span data-slot="pill"></span>
      <span class="service-metric mono-sm" title="Puerto">:${esc(svc.port)}</span>
      <span class="service-metric service-uptime" data-slot="uptime" title="Tiempo en ejecución">—</span>
      <span class="service-acts">
        <button type="button" class="icon-btn icon-btn-sm console-only" data-action="console-here" ${target} data-tip="Consola aquí" aria-label="Consola en la carpeta de ${kind}">${icon('terminal')}</button>
        <button type="button" class="icon-btn icon-btn-sm" data-action="app-start" ${target} data-slot="start" data-tip="Iniciar" aria-label="Iniciar ${kind}">${icon('play')}</button>
        <button type="button" class="icon-btn icon-btn-sm icon-btn-danger" data-action="app-stop" ${target} data-slot="stop" data-tip="Detener" aria-label="Detener ${kind}">${icon('stop')}</button>
      </span>
    </div>
    ${(svc.notices || []).map(n => `<div class="service-notice">${icon('info')}<span>${esc(n)}</span></div>`).join('')}`;
}

function cardInnerHTML(app) {
  const id = `data-id="${esc(app.id)}"`;
  const name = esc(app.name);
  const tool = (action, slot, name_, tip, extra = '') =>
    `<button type="button" class="icon-btn icon-btn-sm ${extra}" data-action="${action}" ${id} data-slot="${slot}" data-tip="${tip}" aria-label="${tip}: ${name}">${icon(name_)}</button>`;
  return `
    <header class="project-head">
      <h2 class="project-name" title="${name}">${name}</h2>
      <span data-slot="pill"></span>
      <div class="project-acts">
        <button type="button" class="btn btn-ghost btn-sm" data-action="app-restart" ${id} data-slot="restart">${icon('restart')}Reiniciar</button>
        <button type="button" class="btn btn-danger btn-sm" data-action="app-stop" ${id} data-slot="stop">${icon('stop')}Detener</button>
        <button type="button" class="btn btn-primary btn-sm" data-action="app-start" ${id} data-slot="start">${icon('play')}Iniciar</button>
      </div>
    </header>
    <div class="service-list">${(app.services || []).map(svc => serviceRowHTML(app, svc)).join('')}</div>
    <pre class="project-output" data-slot="output" tabindex="0" aria-label="Salida de la actualización" hidden></pre>
    <footer class="project-foot">
      <span class="tag">${esc(STACK_LABELS[app.stack] || app.stack)}</span>
      <a class="project-link" data-slot="link" target="_blank" rel="noopener" hidden></a>
      <button type="button" class="tag tag-error tag-btn" data-action="errors-open" ${id} data-slot="errors" hidden></button>
      <span class="project-tools">
        ${tool('app-update', 'update', 'download', 'Actualizar')}
        ${tool('app-refresh-db', 'db', 'database', 'Volver a detectar la BD')}
        ${tool('console-here', 'console', 'terminal', 'Consola aquí', 'console-only')}
        ${tool('env-open', 'env', 'key', 'Variables de entorno')}
        ${tool('app-edit', 'edit', 'edit', 'Editar')}
        ${tool('app-delete', 'delete', 'trash', 'Eliminar', 'icon-btn-danger')}
      </span>
    </footer>`;
}

/** Slot propio de la tarjeta (no el de sus filas). */
function cardSlot(id, name) {
  return cardOf(id)?.querySelector(`:scope > [data-slot="${name}"], .project-head [data-slot="${name}"], .project-foot [data-slot="${name}"]`) || null;
}

function setPill(slot, status) {
  if (slot.firstElementChild?.dataset.status !== status) slot.innerHTML = pillHTML(status);
}

function setErrors(btn, n) {
  btn.hidden = n === 0;
  btn.textContent = plural(n, 'error', 'errores');
}

function patchCard(id) {
  const app = appsMap[id];
  const card = cardOf(id);
  if (!app || !card) return;

  const signature = cardSignature(app);
  if (card.signature !== signature) {
    const active = card.contains(document.activeElement) ? document.activeElement : null;
    const output = card.querySelector('[data-slot="output"]')?.textContent || '';
    card.innerHTML = cardInnerHTML(app);
    card.signature = signature;
    if (output) showOutput(id, output);
    if (active && active !== card) restoreFocus(active);
  }

  const services = app.services || [];
  const statuses = services.map(s => s.state?.status || 'stopped');
  const status = app.state?.status || 'stopped';
  const focused = card.contains(document.activeElement) ? document.activeElement : null;

  setPill(cardSlot(id, 'pill'), status);
  // Con un solo servicio, el contador de su fila ya es el total.
  setErrors(cardSlot(id, 'errors'), services.length > 1 ? app.state?.errorCount || 0 : 0);
  showIf(cardSlot(id, 'start'), statuses.some(s => s === 'stopped' || s === 'error'));
  showIf(cardSlot(id, 'stop'), statuses.some(s => s !== 'stopped'));
  showIf(cardSlot(id, 'restart'), status !== 'stopped');

  const update = cardSlot(id, 'update');
  setBusy(update, updatingApps.has(id));
  if (status !== 'stopped') update.disabled = true;
  update.dataset.tip = status === 'stopped' ? 'Actualizar (git pull origin main)' : 'Detén el proyecto para actualizar';

  // Enlace: el servicio web; si no hay (Django), el api.
  const linkSvc = services.find(s => s.role === 'web') || services[0];
  const link = cardSlot(id, 'link');
  link.hidden = linkSvc?.state?.status !== 'running';
  if (!link.hidden) {
    link.href = `http://${location.hostname || 'localhost'}:${linkSvc.port}`;
    link.innerHTML = `${icon('external')}Abrir <span class="mono-sm">:${esc(linkSvc.port)}</span>`;
  }

  card.querySelectorAll('.service-row').forEach((row, i) => {
    const slot = name => row.querySelector(`[data-slot="${name}"]`);
    const st = services[i].state || {};
    setPill(slot('pill'), statuses[i]);
    setErrors(slot('errors'), st.errorCount || 0);
    showIf(slot('start'), statuses[i] === 'stopped' || statuses[i] === 'error');
    showIf(slot('stop'), statuses[i] !== 'stopped');
    slot('uptime').textContent = uptimeText(st);
  });

  // Si el botón enfocado dejó de aplicar (Iniciar → Detener), el foco pasa al que lo sustituye.
  if (focused && focused !== card && (focused.hidden || focused.disabled)) {
    const group = focused.closest('.service-acts, .project-acts');
    (group && focusablesIn(group)[0] || card).focus();
  }

  patchSidebarProject(app, status);
}

function showIf(btn, visible) {
  btn.hidden = !visible && !btn.busyIcon;
}

function patchSidebarProject(app, status) {
  const item = $('sidebarProjects').querySelector(`[data-id="${CSS.escape(app.id)}"]`);
  if (!item) return;
  const [variant, label] = pillInfo(status);
  const mark = item.querySelector('.sidebar-mark');
  if (mark.classList.contains(`state-${variant}`)) return;
  mark.className = `sidebar-mark state-${variant}`;
  mark.innerHTML = stateMark(variant);
  item.title = `${app.name} · ${label}`;
  item.querySelector('.sr-only').textContent = `, ${label}`;
}

function uptimeText(state) {
  return state?.status === 'running' && state.startTime ? fmtUptime(state.startTime) : '—';
}

setInterval(() => {
  document.querySelectorAll('.service-row').forEach(row => {
    const svc = findService(row.closest('.project-card').dataset.id, row.dataset.role);
    const el = row.querySelector('[data-slot="uptime"]');
    const text = uptimeText(svc?.state);
    if (el.textContent !== text) el.textContent = text;
  });
}, 1000);

function fmtUptime(ts) {
  const s = Math.floor((Date.now() - ts) / 1000);
  const m = Math.floor(s / 60);
  const h = Math.floor(m / 60);
  const d = Math.floor(h / 24);
  if (d > 0) return `${d}d ${h % 24}h ${m % 60}m`;
  if (h > 0) return `${h}h ${m % 60}m`;
  if (m > 0) return `${m}m ${s % 60}s`;
  return `${s}s`;
}

function updateStats() {
  const list = Object.values(appsMap);
  $('statTotal').textContent = list.length;
  $('statRunning').textContent = list.filter(a => ['running', 'partial'].includes(a.state?.status)).length;
  $('statStopped').textContent = list.filter(a => ['stopped', 'error'].includes(a.state?.status)).length;
  $('statErrors').textContent = list.filter(a => (a.state?.errorCount || 0) > 0).length;
}

async function api(method, url, body) {
  const res = await fetch(url, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : {},
    body: body ? JSON.stringify(body) : undefined,
  });
  if (res.status === 401) { location.href = '/login'; return null; }
  return res.json();
}

function serviceQuery(role) {
  return role ? `?service=${encodeURIComponent(role)}` : '';
}

function targetName(id, role) {
  const app = appsMap[id];
  if (!role) return app?.name || id;
  const svc = findService(id, role);
  return `${app?.name || id} (${KIND_LABELS[svc?.kind] || role})`;
}

async function doStart(id, role) {
  const r = await api('POST', `/api/apps/${id}/start${serviceQuery(role)}`);
  if (!r) return;
  if (!r.success) toast(r.message || 'Error al iniciar', 'error');
  else if (r.adopted) toast(r.message, 'info');
  else toast(`Iniciando ${targetName(id, role)}...`, 'info');
}

async function doStop(id, role) {
  const app = appsMap[id];
  if (!app) return;
  const affected = app.services.filter(s => (!role || s.role === role) && (s.state?.status || 'stopped') !== 'stopped');
  const ok = await confirmDialog({
    title: `Detener ${targetName(id, role)}`,
    html: `<p>Se terminará el proceso de:</p>
      <ul class="confirm-data">${affected.map(s => `<li>${esc(KIND_LABELS[s.kind] || s.kind)} (${esc(s.role)}) :${esc(s.port)}</li>`).join('')}</ul>`,
    confirmLabel: 'Detener',
    danger: true,
  });
  if (!ok) return;
  const r = await api('POST', `/api/apps/${id}/stop${serviceQuery(role)}`);
  if (!r) return;
  if (!r.success) toast(r.message || 'Error al detener', 'error');
}

async function doRestart(id, role) {
  toast(`Reiniciando ${targetName(id, role)}...`, 'info');
  setBusy(cardSlot(id, 'restart'), true);
  const r = await api('POST', `/api/apps/${id}/restart${serviceQuery(role)}`);
  if (r && !r.success) toast(r.message || 'Error al reiniciar', 'error');
  setBusy(cardSlot(id, 'restart'), false);
  patchCard(id);
}

function showOutput(id, text) {
  const out = cardSlot(id, 'output');
  if (!out) return;
  out.textContent = text;
  out.hidden = !text;
  out.scrollTop = out.scrollHeight;
}

const updatingApps = new Set();

function setUpdateBusy(id, busy) {
  if (busy) updatingApps.add(id); else updatingApps.delete(id);
  patchCard(id);
}

async function doUpdate(id) {
  const app = appsMap[id];
  if (!app) return;
  if (app.state?.status !== 'stopped') {
    toast('Detén el proyecto antes de actualizar', 'warning');
    return;
  }

  setUpdateBusy(id, true);
  showOutput(id, '');

  const r = await api('POST', `/api/apps/${id}/update`);
  setUpdateBusy(id, false);
  if (!r) return;

  if (r.success) {
    const warned = (r.warnings || []).length;
    toast(warned ? `${app.name}: actualizado con avisos` : `${app.name}: actualizado`, warned ? 'warning' : 'success');
    showOutput(id, r.output?.trim() || 'Already up to date.');
  } else {
    const firstLine = r.output?.split('\n').find(l => l.trim()) || r.message || 'Error desconocido';
    toast(firstLine, 'error');
    showOutput(id, r.output?.trim() || r.message || 'Error');
  }
}

async function doRefreshDB(id) {
  setBusy(cardSlot(id, 'db'), true);
  const r = await api('POST', `/api/apps/${id}/refresh-db`);
  setBusy(cardSlot(id, 'db'), false);

  if (!r) return;
  if (r.success && appsMap[id]) {
    for (const [role, database] of Object.entries(r.databases || {})) {
      const svc = findService(id, role);
      if (svc) svc.database = database;
    }
    patchCard(id);
    const parts = Object.entries(r.databases || {}).map(([role, d]) => {
      const t = dbText(d);
      return `${role}: ${t.type}${t.name !== 'No detectada' ? ` · ${t.name}` : ''}`;
    });
    toast(`BD detectada — ${parts.join(' | ')}`, 'info');
  }
}

// Progreso de /update: git pull y luego los pasos de cada servicio.
const updateLogs = {};
function handleUpdateMsg(msg) {
  if (msg.status === 'pulling') {
    updateLogs[msg.id] = ['git pull origin main...'];
    setUpdateBusy(msg.id, true);
  } else if (msg.status === 'step') {
    const log = updateLogs[msg.id] || (updateLogs[msg.id] = []);
    const tag = `${msg.service} · ${msg.label}`;
    if (msg.phase === 'start') log.push(`${tag}...`);
    else {
      const suffix = { done: 'listo', warn: 'aviso', fail: 'falló' }[msg.phase] || msg.phase;
      const idx = log.lastIndexOf(`${tag}...`);
      const line = `${tag}: ${suffix}`;
      if (idx >= 0) log[idx] = line; else log.push(line);
      if (msg.phase !== 'done' && msg.output) log.push(msg.output.split('\n').slice(-6).join('\n'));
    }
  } else {
    setUpdateBusy(msg.id, false);
    delete updateLogs[msg.id];
    if (msg.output) showOutput(msg.id, msg.output.trim());
    return;
  }
  showOutput(msg.id, updateLogs[msg.id].join('\n'));
}

async function doDelete(id) {
  const app = appsMap[id];
  if (!app) return;
  if (app.state?.status !== 'stopped') {
    toast('Detén el proyecto antes de eliminarlo', 'warning');
    return;
  }
  const ok = await confirmDialog({
    title: `Eliminar ${app.name} del panel`,
    html: '<p>Deja de aparecer en Satellite. No se borrarán archivos del disco.</p>',
    confirmLabel: 'Eliminar',
    danger: true,
  });
  if (!ok) return;
  const r = await api('DELETE', `/api/apps/${id}`);
  if (!r) return;
  if (!r.success) toast(r.message || 'Error al eliminar', 'error');
  else {
    delete appsMap[id];
    removeCard(id);
    updateStats();
    toast(`${app.name}: eliminado del panel`, 'info');
  }
}


// ── Formulario de alta / edición ──

function renderStackFields() {
  const stack = $('inputStack').value;
  const services = STACK_SERVICES[stack] || [];
  const web = services.find(s => s.role === 'web');
  const apiSvc = services.find(s => s.role === 'api');
  $('webFields').hidden = !web;
  $('apiFields').hidden = !apiSvc;
  if (apiSvc) {
    $('apiLegendIcon').innerHTML = icon(apiSvc.kind, 20);
    $('apiLegendText').textContent = `Backend · ${KIND_LABELS[apiSvc.kind]}`;
    const [ph, hint] = ENTRY_PLACEHOLDERS[apiSvc.kind];
    $('apiEntry').placeholder = ph;
    $('apiEntryHint').textContent = hint;
    // Sin Next.js el backend suele estar en la raíz.
    $('apiCwd').placeholder = web ? 'backend' : '.';
  }
}

function showFormWarnings(warnings) {
  const box = $('formWarnings');
  box.innerHTML = (warnings || []).map(w => `<div class="banner banner-warn">${icon('alert')}<span>${esc(w)}</span></div>`).join('');
  box.hidden = !warnings?.length;
}

// Muestra u oculta el error de un campo obligatorio; devuelve true si tiene valor.
function checkRequired(inputId, errorId, show = true) {
  const input = $(inputId);
  const ok = input.value.trim() !== '';
  const invalid = show && !ok;
  $(errorId).hidden = !invalid;
  input.toggleAttribute('aria-invalid', false);
  if (invalid) input.setAttribute('aria-invalid', 'true');
  return ok;
}

function fillServiceFields(services) {
  const web = services.find(s => s.role === 'web');
  const apiSvc = services.find(s => s.role === 'api');
  $('webCwd').value = web?.cwd ?? '';
  $('webPort').value = web?.port ?? '';
  $('webPm').value = web?.packageManager || 'npm';
  $('apiCwd').value = apiSvc?.cwd ?? '';
  $('apiPort').value = apiSvc?.port ?? '';
  $('apiEntry').value = apiSvc?.entry ?? '';
  $('apiPython').value = apiSvc?.pythonPath ?? '';
  $('apiEnvFiles').value = (apiSvc?.envFiles || []).join(', ');
}

function resetAppForm() {
  $('appForm').reset();
  $('formAppId').value = '';
  showFormWarnings([]);
  checkRequired('inputPath', 'errPath', false);
  checkRequired('inputName', 'errName', false);
  renderStackFields();
}

function openAppModal(mode) {
  $('modalTitleText').textContent = mode === 'edit' ? 'Editar proyecto' : 'Agregar proyecto';
  $('appSubmitBtn').textContent = mode === 'edit' ? 'Guardar cambios' : 'Agregar';
  openLayer($('appModal'), { close: closeAppModal, focus: $(mode === 'edit' ? 'inputName' : 'inputPath') });
}

function openAddModal() {
  resetAppForm();
  openAppModal('add');
}

function openEditModal(id) {
  const app = appsMap[id];
  if (!app) return;
  if (app.state?.status !== 'stopped') {
    toast('Detén el proyecto antes de editar sus datos', 'warning');
    return;
  }
  resetAppForm();
  $('formAppId').value = app.id;
  $('inputName').value = app.name || '';
  $('inputPath').value = app.path || '';
  $('inputStack').value = app.stack || 'nextjs';
  fillServiceFields(app.services || []);
  renderStackFields();
  openAppModal('edit');
}

function closeAppModal() {
  closeLayer($('appModal'));
  resetAppForm();
}

function folderName(p) {
  return p.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || '';
}

async function detectProject() {
  const path = $('inputPath').value.trim();
  if (!checkRequired('inputPath', 'errPath')) { $('inputPath').focus(); return; }
  setBusy($('detectBtn'), true);
  $('detectLabel').textContent = 'Detectando...';
  const r = await api('POST', '/api/apps/detect', { path });
  setBusy($('detectBtn'), false);
  $('detectLabel').textContent = 'Detectar';
  if (!r) return;
  if (!r.success) { toast(r.message || 'No se pudo detectar', 'error'); return; }

  if (r.stack) $('inputStack').value = r.stack;
  // En edición se conservan los puertos actuales si el servicio ya existía.
  const editing = $('formAppId').value && appsMap[$('formAppId').value];
  const services = (r.services || []).map(s => {
    const current = editing?.services?.find(c => c.role === s.role);
    return current ? { ...s, port: current.port } : s;
  });
  fillServiceFields(services);
  if (!$('inputName').value.trim()) $('inputName').value = folderName(path);
  checkRequired('inputName', 'errName', false);
  renderStackFields();
  showFormWarnings(r.warnings);
  if (r.stack) toast(`Detectado: ${STACK_LABELS[r.stack]}`, 'info');
}

function intOrNull(v) {
  const n = parseInt(v, 10);
  return Number.isFinite(n) ? n : null;
}

function collectAppForm() {
  const stack = $('inputStack').value;
  const services = (STACK_SERVICES[stack] || []).map(({ role, kind }) => {
    if (role === 'web') {
      return { role, kind, cwd: $('webCwd').value.trim() || '.', port: intOrNull($('webPort').value), packageManager: $('webPm').value };
    }
    return {
      role, kind,
      cwd: $('apiCwd').value.trim() || '.',
      port: intOrNull($('apiPort').value),
      entry: $('apiEntry').value.trim(),
      pythonPath: $('apiPython').value.trim() || null,
      envFiles: $('apiEnvFiles').value.split(',').map(s => s.trim()).filter(Boolean),
    };
  });
  return { name: $('inputName').value.trim(), path: $('inputPath').value.trim(), stack, services };
}

async function submitAppForm() {
  const id = $('formAppId').value;
  const body = collectAppForm();
  const pathOk = checkRequired('inputPath', 'errPath');
  const nameOk = checkRequired('inputName', 'errName');
  if (!pathOk || !nameOk) { $(pathOk ? 'inputName' : 'inputPath').focus(); return; }

  const btn = $('appSubmitBtn');
  const idle = id ? 'Guardar cambios' : 'Agregar';
  btn.disabled = true;
  btn.innerHTML = `<span class="spinner"></span> ${id ? 'Guardando...' : 'Agregando...'}`;

  const r = id ? await api('PUT', `/api/apps/${id}`, body) : await api('POST', '/api/apps', body);

  btn.disabled = false;
  btn.textContent = idle;
  if (!r) return;

  if (r.success) {
    closeAppModal();
    toast(id ? `Cambios guardados para ${body.name}` : `${body.name}: agregado al panel`, 'success');
    if (r.app) {
      appsMap[r.app.id] = r.app;
      renderAll();
    }
  } else {
    toast(r.message || 'Error al guardar', 'error');
  }
}


// ── Panel de errores ──

function openDrawer(id, role = '') {
  currentDrawerApp = id;
  const app = appsMap[id];
  $('drawerTitle').textContent = `Errores — ${app?.name || id}`;

  const filter = $('errFilter');
  const services = app?.services || [];
  filter.innerHTML = `<option value="">Todos los servicios</option>` +
    services.map(s => `<option value="${esc(s.role)}">${esc(KIND_LABELS[s.kind] || s.kind)} (${esc(s.role)})</option>`).join('');
  filter.value = role;
  filter.hidden = services.length < 2;

  openLayer($('errorDrawer'), { close: closeDrawer, focus: $('errorDrawer').querySelector('[data-action="errors-close"]') });
  loadDrawerErrors();
}

async function loadDrawerErrors() {
  const id = currentDrawerApp;
  if (!id) return;
  const role = $('errFilter').value;
  const log = $('errLog');
  log.innerHTML = '';
  const r = await api('GET', `/api/apps/${id}/errors${serviceQuery(role)}`);
  if (!r || currentDrawerApp !== id || $('errFilter').value !== role) return;
  const errors = r.errors || [];
  log.innerHTML = '';
  updateDrawerSub(errors.length);
  if (errors.length === 0) {
    showErrEmpty(true);
    return;
  }
  showErrEmpty(false);
  errors.forEach(e => appendErrEntry(e, log, { silentCount: true }));
  log.scrollTop = log.scrollHeight;
}

function showErrEmpty(empty) {
  $('errLog').hidden = empty;
  $('errEmpty').hidden = !empty;
  $('clearErrBtn').disabled = empty;
}

function closeDrawer() {
  closeLayer($('errorDrawer'));
  currentDrawerApp = null;
}

function serviceTag(appId, role) {
  if (!role) return '';
  const svc = findService(appId, role);
  return `<span class="tag">${esc(KIND_LABELS[svc?.kind] || role)}</span>`;
}

function toggleTraceback(btn) {
  const entry = btn.closest('.err-entry');
  const open = entry.classList.toggle('expanded');
  btn.textContent = open ? 'Ocultar traceback' : btn.dataset.label;
  btn.setAttribute('aria-expanded', String(open));
}

function appendErrEntry(err, container, opts = {}) {
  const log = container || $('errLog');
  showErrEmpty(false);

  const text = String(err.line || '');
  const lines = text.split('\n');
  const multiline = lines.length > 1;
  const div = document.createElement('div');
  div.className = `err-entry${multiline ? ' err-multiline' : ''}`;
  const head = `<div class="err-ts">${serviceTag(currentDrawerApp, err.service)}${new Date(err.ts).toLocaleString('es-MX')}</div>`;
  if (multiline) {
    // Colapsado a la última línea (la excepción); expandible al traceback completo.
    const last = lines.filter(l => l.trim()).pop() || lines[lines.length - 1];
    const label = `Ver traceback (${lines.length} líneas)`;
    div.innerHTML = `${head}
      <div class="err-line err-summary">${esc(last)}</div>
      <pre class="err-trace">${esc(text)}</pre>
      <button type="button" class="err-toggle" aria-expanded="false" data-label="${esc(label)}" data-action="traceback">${esc(label)}</button>`;
  } else {
    div.innerHTML = `${head}<div class="err-line">${esc(text)}</div>`;
  }
  log.appendChild(div);
  log.scrollTop = log.scrollHeight;
  if (!opts.silentCount) updateDrawerSub(log.children.length);
}

function updateDrawerSub(n) {
  const sub = $('drawerSub');
  if (sub) sub.textContent = `${n} error${n !== 1 ? 'es' : ''} capturado${n !== 1 ? 's' : ''}`;
}

async function clearErrors() {
  const id = currentDrawerApp;
  if (!id) return;
  const role = $('errFilter').value;
  const ok = await confirmDialog({
    title: 'Limpiar errores',
    html: `<p>Se borrarán los errores capturados de <b>${esc(targetName(id, role))}</b>. No se pueden recuperar.</p>`,
    confirmLabel: 'Limpiar',
    danger: true,
  });
  if (!ok) return;
  const r = await api('DELETE', `/api/apps/${id}/errors${serviceQuery(role)}`);
  if (!r || !r.success) { toast(r?.message || 'No se pudieron limpiar los errores', 'error'); return; }
  const app = appsMap[id];
  if (app) {
    for (const s of app.services || []) {
      if (!role || s.role === role) s.state = { ...s.state, errorCount: 0 };
    }
    recomputeApp(id);
    patchCard(id);
    updateStats();
  }
  $('errLog').innerHTML = '';
  showErrEmpty(true);
  updateDrawerSub(0);
}


registerActions({
  'logout': () => doLogout(),
  'open-sidebar': () => openLayer($('sidebar'), { close: closeSidebar }),
  'nav-panel': () => goToPanel(),
  'nav-sql': () => { closeSidebar(); openSqlView(); },
  'nav-project': el => goToProject(el.dataset.id),

  'app-start': el => doStart(el.dataset.id, el.dataset.role),
  'app-stop': el => doStop(el.dataset.id, el.dataset.role),
  'app-restart': el => doRestart(el.dataset.id),
  'app-update': el => doUpdate(el.dataset.id),
  'app-refresh-db': el => doRefreshDB(el.dataset.id),
  'app-delete': el => doDelete(el.dataset.id),

  'app-add': () => openAddModal(),
  'app-edit': el => openEditModal(el.dataset.id),
  'app-cancel': () => closeAppModal(),
  'app-save': () => submitAppForm(),
  'app-detect': () => detectProject(),
  'app-stack': () => renderStackFields(),
  'app-field': el => checkRequired(el.id, el.getAttribute('aria-describedby'), false),

  'errors-open': el => openDrawer(el.dataset.id, el.dataset.role),
  'errors-close': () => closeDrawer(),
  'errors-clear': () => clearErrors(),
  'errors-filter': () => loadDrawerErrors(),
  'traceback': el => toggleTraceback(el),
});

(async () => {
  const ok = await checkAuth();
  if (ok) connectWS();
})();
