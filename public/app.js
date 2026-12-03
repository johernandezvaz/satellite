'use strict';

let ws = null;
let appsMap = {};
let uptimeTimers = {};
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

    const userInfo = document.getElementById('userInfo');
    const userEmail = document.getElementById('userEmail');
    const logoutBtn = document.getElementById('logoutBtn');
    if (userInfo) userInfo.style.display = 'flex';
    if (userEmail) userEmail.textContent = data.email;
    if (logoutBtn) logoutBtn.style.display = 'inline-flex';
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
  const badge = document.getElementById('connBadge');
  const label = document.getElementById('connLabel');
  badge.className = `conn-badge${ok ? '' : ' disconnected'}`;
  label.textContent = ok ? 'Conectado' : 'Reconectando...';
}


function handleMsg(msg) {
  switch (msg.type) {

    case 'init':
      appsMap = {};
      msg.apps.forEach(a => { appsMap[a.id] = a; });
      renderAll();
      break;

    case 'apps': {
      const newIds = new Set(msg.apps.map(a => a.id));
      Object.keys(appsMap).forEach(id => {
        if (!newIds.has(id)) { delete appsMap[id]; removeCard(id); }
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
        refreshCard(msg.id);
        updateStats();
      }
      break;
    }

    case 'app_status':
      if (appsMap[msg.id]) {
        appsMap[msg.id].state = { ...appsMap[msg.id].state, status: msg.status };
        refreshCard(msg.id);
        updateStats();
      }
      break;

    case 'error': {
      const svc = findService(msg.id, msg.service);
      if (svc) {
        svc.state = { ...svc.state, errorCount: (svc.state?.errorCount || 0) + 1 };
        recomputeApp(msg.id);
        refreshCard(msg.id);
        updateStats();
        const filter = document.getElementById('errFilter')?.value || '';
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
        refreshCard(msg.id);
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

const KIND_ICONS = {
  nextjs: `<svg width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="7" cy="7" r="6"/><path d="M5 9.8V4.4l4.6 6.1"/><path d="M9.2 4.4v3.2"/></svg>`,
  fastapi: `<svg width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="7" cy="7" r="6"/><path d="M7.9 3.2L5 7.6h2.4L6.1 10.8 9 6.4H6.6z"/></svg>`,
  flask: `<svg width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5.2 1.5h3.6"/><path d="M5.8 1.5v4.2L2.4 11.4a1 1 0 00.86 1.6h7.48a1 1 0 00.86-1.6L8.2 5.7V1.5"/><path d="M3.9 9h6.2"/></svg>`,
  django: `<svg width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="1.5" y="1.5" width="11" height="11" rx="2.5"/><path d="M8.6 3.6v5.9a1.7 1.7 0 01-1.7 1.7h-.5a1.9 1.9 0 010-3.8h2.2"/></svg>`,
};

const ICON_PLAY = `<svg width="10" height="10" viewBox="0 0 10 10" fill="currentColor" aria-hidden="true"><path d="M2 1.5l7 4-7 4V1.5z"/></svg>`;
const ICON_STOP = `<svg width="9" height="9" viewBox="0 0 9 9" fill="currentColor" aria-hidden="true"><rect x="1" y="1" width="7" height="7" rx="1"/></svg>`;
const ICON_INFO = `<svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" aria-hidden="true"><circle cx="6" cy="6" r="5"/><path d="M6 5.5v3M6 3.5h.01"/></svg>`;
const ICON_DOWN = `<svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M6 1v8M3 6l3 3 3-3M1 11h10"/></svg>`;
const ICON_REFRESH_DB = `<svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M1 6A5 5 0 0110.5 3.5M11 6a5 5 0 01-9.5 2.5"/><path d="M9.5 1v3H11"/><path d="M1 9l1.5-1.5"/></svg>`;

const ICON_KEY = `<svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="4" cy="8" r="2.6"/><path d="M5.9 6.1L10.5 1.5M8.5 3.5l1.5 1.5M7.3 4.7l1.2 1.2"/></svg>`;

const STATUS_LABELS = {
  running: 'Corriendo',
  stopped: 'Detenida',
  starting: 'Iniciando',
  error: 'Error',
  partial: 'Parcial',
};
const SVC_STATUS_LABELS = {
  running: 'Corriendo',
  stopped: 'Detenido',
  starting: 'Iniciando',
  error: 'Error',
};


// ── Tarjetas ──

function renderAll() {
  const grid = document.getElementById('appsGrid');
  const empty = document.getElementById('emptyState');
  const apps = Object.values(appsMap);

  if (apps.length === 0) {
    grid.innerHTML = '';
    empty.style.display = 'block';
    updateStats();
    return;
  }
  empty.style.display = 'none';

  const existingIds = new Set(
    [...grid.querySelectorAll('.app-card')].map(el => el.dataset.id)
  );

  apps.forEach(app => {
    if (existingIds.has(app.id)) {
      refreshCard(app.id);
    } else {
      grid.appendChild(buildCard(app));
    }
    scheduleUptime(app.id);
  });

  updateStats();
}

function removeCard(id) {
  stopUptime(id);
  const el = document.querySelector(`.app-card[data-id="${id}"]`);
  if (el) el.remove();
}

function buildCard(app) {
  const div = document.createElement('div');
  div.className = `app-card s-${app.state?.status || 'stopped'}`;
  div.dataset.id = app.id;
  div.innerHTML = cardInnerHTML(app);
  return div;
}

function refreshCard(id) {
  const app = appsMap[id];
  const card = document.querySelector(`.app-card[data-id="${id}"]`);
  if (!app || !card) return;
  const status = app.state?.status || 'stopped';
  card.className = `app-card s-${status}`;
  // Conserva la salida de git/pasos mientras se re-renderiza la tarjeta.
  const out = card.querySelector('.git-output');
  const outState = out ? { text: out.textContent, display: out.style.display } : null;
  card.innerHTML = cardInnerHTML(app);
  if (outState) {
    const nextOut = card.querySelector('.git-output');
    if (nextOut) { nextOut.textContent = outState.text; nextOut.style.display = outState.display; }
  }
  if (updatingApps.has(id)) setUpdateBusy(id, true);
  scheduleUptime(id);
}

function dbText(database) {
  if (!database || !database.type || database.type === 'Unknown') return { type: 'Sin BD', name: 'No detectada' };
  return { type: database.type, name: database.name || '—' };
}

function serviceRowHTML(app, svc) {
  const st = svc.state || { status: 'stopped' };
  const status = st.status || 'stopped';
  const busy = status === 'running' || status === 'starting';
  const db = dbText(svc.database);
  const kindLabel = KIND_LABELS[svc.kind] || svc.kind;
  const role = esc(svc.role);
  const notices = (svc.notices || []).map(n =>
    `<div class="svc-notice">${ICON_INFO}<span>${esc(n)}</span></div>`).join('');
  const errs = st.errorCount || 0;
  return `
    <div class="svc-row" data-role="${role}">
      <span class="svc-icon" title="${esc(kindLabel)}">${KIND_ICONS[svc.kind] || ''}</span>
      <div class="svc-main">
        <div class="svc-title">
          <span class="svc-name">${esc(kindLabel)}</span>
          <span class="svc-role">${role}</span>
          <span class="badge badge-port">:${esc(svc.port)}</span>
          ${svc.packageManager ? `<span class="badge badge-pm">${esc(svc.packageManager)}</span>` : ''}
        </div>
        <div class="svc-sub" title="${esc(db.type)} · ${esc(db.name)}">
          <span class="svc-db">${esc(db.type)}</span><span class="svc-dbname">${esc(db.name)}</span>
          ${errs ? `<button class="svc-errs" onclick="openDrawer('${app.id}', '${role}')">${errs} error${errs !== 1 ? 'es' : ''}</button>` : ''}
        </div>
      </div>
      <span class="svc-status" title="${esc(SVC_STATUS_LABELS[status] || status)}">
        <span class="s-dot dot-${esc(status)}"></span>
        <span class="svc-status-lbl">${esc(SVC_STATUS_LABELS[status] || status)}</span>
      </span>
      <div class="svc-acts">
        <button class="btn-svc btn-svc-start" ${busy ? 'disabled' : ''} onclick="doStart('${app.id}', '${role}')"
          title="Iniciar ${esc(kindLabel)}" aria-label="Iniciar ${esc(kindLabel)}">${ICON_PLAY}</button>
        <button class="btn-svc btn-svc-stop" ${status === 'stopped' ? 'disabled' : ''} onclick="doStop('${app.id}', '${role}')"
          title="Detener ${esc(kindLabel)}" aria-label="Detener ${esc(kindLabel)}">${ICON_STOP}</button>
      </div>
    </div>
    ${notices}`;
}

function cardInnerHTML(app) {
  const st = app.state || { status: 'stopped', errorCount: 0 };
  const status = st.status || 'stopped';
  const services = app.services || [];
  const statuses = services.map(s => s.state?.status || 'stopped');
  const stopped = status === 'stopped';
  const errs = st.errorCount || 0;
  const label = STATUS_LABELS[status] || status;

  const uptimeVal = st.startTime && statuses.includes('running') ? fmtUptime(st.startTime) : '—';

  const errBadge = errs > 0
    ? `<button class="err-pill" onclick="openDrawer('${app.id}')" title="Ver errores">
         <svg width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round">
           <circle cx="5" cy="5" r="4.5"/>
           <path d="M5 3v2.5M5 7h.01"/>
         </svg>
         ${errs} error${errs !== 1 ? 'es' : ''}
       </button>`
    : '';

  const canStart = statuses.some(s => s === 'stopped' || s === 'error');
  const canStop = statuses.some(s => s !== 'stopped');
  const updateTitle = !stopped ? 'Detén la app primero' : 'git pull origin main';

  // Enlace: el servicio web; si no hay (Django), el api.
  const linkSvc = services.find(s => s.role === 'web') || services[0];
  const footerLeft = linkSvc && linkSvc.state?.status === 'running'
    ? `<a class="open-link" href="http://${location.hostname || 'localhost'}:${linkSvc.port}" target="_blank" rel="noopener">
         <svg width="11" height="11" viewBox="0 0 11 11" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">
           <path d="M4.5 1H1v9h9V7M7 1h3v3M10 1L5.5 5.5"/>
         </svg>
         Abrir (${linkSvc.port})
       </a>`
    : `<span></span>`;

  return `
    <div class="card-head">
      <div class="card-title-col">
        <div class="card-name" title="${esc(app.name)}">${esc(app.name)}</div>
        <div class="card-badges">
          <span class="badge badge-stack">${esc(STACK_LABELS[app.stack] || app.stack)}</span>
        </div>
      </div>
      <div class="status-pill pill-${esc(status)}">
        <span class="s-dot dot-${esc(status)}"></span>
        ${esc(label)}
      </div>
    </div>

    <div class="card-body">
      <div class="svc-list" aria-label="Servicios">
        ${services.map(s => serviceRowHTML(app, s)).join('')}
      </div>

      <div class="card-uptime">
        <span class="meta-label">Uptime</span>
        <span class="uptime-val" id="up-${app.id}">${uptimeVal}</span>
        ${errBadge ? `<span class="card-uptime-errs">${errBadge}</span>` : ''}
      </div>

      <div class="card-actions">
        <button class="btn btn-start"   id="bs-${app.id}" ${canStart ? '' : 'disabled'} onclick="doStart('${app.id}')">
          ${ICON_PLAY}
          Iniciar
        </button>
        <button class="btn btn-stop"    id="bx-${app.id}" ${canStop ? '' : 'disabled'} onclick="doStop('${app.id}')">
          ${ICON_STOP}
          Detener
        </button>
        <button class="btn btn-restart" id="br-${app.id}" ${stopped ? 'disabled' : ''} onclick="doRestart('${app.id}')">
          <svg width="11" height="11" viewBox="0 0 11 11" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">
            <path d="M9 2A5.5 5.5 0 102.5 7.5"/>
            <path d="M2.5 5V8H5.5"/>
          </svg>
          Reiniciar
        </button>
        <button class="btn btn-update"     id="bu-${app.id}" ${stopped ? '' : 'disabled'} onclick="doUpdate('${app.id}')" title="${updateTitle}">
          ${ICON_DOWN}
        </button>
        <button class="btn btn-db-refresh" id="bdb-${app.id}" onclick="doRefreshDB('${app.id}')" title="Re-detectar base de datos">
          ${ICON_REFRESH_DB}
        </button>
        <button class="btn btn-db-refresh" id="benv-${app.id}" onclick="openAppDetail('${app.id}')" title="Variables de entorno" aria-label="Variables de entorno de ${esc(app.name)}">
          ${ICON_KEY}
        </button>
      </div>
      <div class="git-output" id="go-${app.id}"></div>
    </div>

    <div class="card-foot">
      ${footerLeft}
      <div class="card-foot-acts">
        <button class="edit-btn" onclick="openEditModal('${app.id}')">Editar</button>
        <button class="del-btn" onclick="doDelete('${app.id}')">Eliminar</button>
      </div>
    </div>
  `;
}

function scheduleUptime(id) {
  stopUptime(id);
  const app = appsMap[id];
  if (!app?.state?.startTime) return;

  uptimeTimers[id] = setInterval(() => {
    const el = document.getElementById(`up-${id}`);
    if (!el) { stopUptime(id); return; }
    const st = appsMap[id]?.state;
    const anyRunning = (appsMap[id]?.services || []).some(s => s.state?.status === 'running');
    if (anyRunning && st?.startTime) {
      el.textContent = fmtUptime(st.startTime);
    } else {
      el.textContent = '—';
      stopUptime(id);
    }
  }, 1000);
}

function stopUptime(id) {
  if (uptimeTimers[id]) { clearInterval(uptimeTimers[id]); delete uptimeTimers[id]; }
}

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
  document.getElementById('statTotal').textContent = list.length;
  document.getElementById('statRunning').textContent = list.filter(a => ['running', 'partial'].includes(a.state?.status)).length;
  document.getElementById('statStopped').textContent = list.filter(a => ['stopped', 'error'].includes(a.state?.status)).length;
  document.getElementById('statErrors').textContent = list.filter(a => (a.state?.errorCount || 0) > 0).length;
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
  const r = await api('POST', `/api/apps/${id}/stop${serviceQuery(role)}`);
  if (!r) return;
  if (!r.success) toast(r.message || 'Error al detener', 'error');
}

async function doRestart(id, role) {
  toast(`Reiniciando ${targetName(id, role)}...`, 'info');
  setBtn(`br-${id}`, '<span class="spinner"></span>', true);
  const r = await api('POST', `/api/apps/${id}/restart${serviceQuery(role)}`);
  if (r && !r.success) toast(r.message || 'Error al reiniciar', 'error');
  refreshCard(id);
}

function showOutput(id, text) {
  const out = document.getElementById(`go-${id}`);
  if (!out) return;
  out.textContent = text;
  out.style.display = text ? 'block' : 'none';
  out.scrollTop = out.scrollHeight;
}

const updatingApps = new Set();

function setUpdateBusy(id, busy) {
  if (busy) updatingApps.add(id); else updatingApps.delete(id);
  const btn = document.getElementById(`bu-${id}`);
  if (!btn) return;
  btn.disabled = busy || appsMap[id]?.state?.status !== 'stopped';
  btn.innerHTML = busy ? '<span class="spinner"></span>' : ICON_DOWN;
}

async function doUpdate(id) {
  const app = appsMap[id];
  if (!app) return;
  if (app.state?.status !== 'stopped') {
    toast('Detén la app antes de actualizar', 'warning');
    return;
  }

  setUpdateBusy(id, true);
  showOutput(id, '');

  const r = await api('POST', `/api/apps/${id}/update`);
  setUpdateBusy(id, false);
  if (!r) return;

  if (r.success) {
    const warned = (r.warnings || []).length;
    toast(warned ? `${app.name} actualizada con avisos` : `${app.name} actualizada`, warned ? 'warning' : 'success');
    showOutput(id, r.output?.trim() || 'Already up to date.');
  } else {
    const firstLine = r.output?.split('\n').find(l => l.trim()) || r.message || 'Error desconocido';
    toast(firstLine, 'error');
    showOutput(id, r.output?.trim() || r.message || 'Error');
  }
}

async function doRefreshDB(id) {
  const btn = document.getElementById(`bdb-${id}`);
  if (btn) { btn.disabled = true; btn.innerHTML = '<span class="spinner"></span>'; }

  const r = await api('POST', `/api/apps/${id}/refresh-db`);

  if (btn) { btn.disabled = false; btn.innerHTML = ICON_REFRESH_DB; }

  if (!r) return;
  if (r.success && appsMap[id]) {
    for (const [role, database] of Object.entries(r.databases || {})) {
      const svc = findService(id, role);
      if (svc) svc.database = database;
    }
    refreshCard(id);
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
    toast('Detén la app antes de eliminarla', 'warning');
    return;
  }
  if (!confirm(`Eliminar "${app.name}" del panel?\n\nNo se borrarán archivos del disco.`)) return;
  const r = await api('DELETE', `/api/apps/${id}`);
  if (!r) return;
  if (!r.success) toast(r.message || 'Error al eliminar', 'error');
  else {
    delete appsMap[id];
    removeCard(id);
    updateStats();
    toast(`${app.name} eliminada del panel`, 'info');
  }
}

function setBtn(id, html, disabled) {
  const el = document.getElementById(id);
  if (el) { el.innerHTML = html; el.disabled = disabled; }
}


// ── Formulario de alta / edición ──

const $ = id => document.getElementById(id);

function renderStackFields() {
  const stack = $('inputStack').value;
  const services = STACK_SERVICES[stack] || [];
  const web = services.find(s => s.role === 'web');
  const apiSvc = services.find(s => s.role === 'api');
  $('webFields').style.display = web ? '' : 'none';
  $('apiFields').style.display = apiSvc ? '' : 'none';
  $('webLegendIcon').innerHTML = KIND_ICONS.nextjs;
  if (apiSvc) {
    $('apiLegendIcon').innerHTML = KIND_ICONS[apiSvc.kind];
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
  if (!warnings || !warnings.length) { box.style.display = 'none'; box.innerHTML = ''; return; }
  box.innerHTML = warnings.map(w => `<div class="form-warning">${TOAST_ICONS.warning}<span>${esc(w)}</span></div>`).join('');
  box.style.display = 'flex';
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
  renderStackFields();
}

function openAppModal(mode) {
  $('modalTitleText').textContent = mode === 'edit' ? 'Editar Aplicación' : 'Agregar Aplicación';
  $('appSubmitBtn').textContent = mode === 'edit' ? 'Guardar cambios' : 'Agregar';
  $('modalOverlay').style.display = 'block';
  $('appModal').classList.add('open');
}

function openAddModal() {
  resetAppForm();
  openAppModal('add');
  setTimeout(() => $('inputPath').focus(), 50);
}

function openEditModal(id) {
  const app = appsMap[id];
  if (!app) return;
  if (app.state?.status !== 'stopped') {
    toast('Detén la app antes de editar sus datos', 'warning');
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
  setTimeout(() => $('inputName').focus(), 50);
}

function closeAppModal() {
  $('modalOverlay').style.display = 'none';
  $('appModal').classList.remove('open');
  resetAppForm();
}

function folderName(p) {
  return p.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || '';
}

async function detectProject() {
  const path = $('inputPath').value.trim();
  if (!path) { toast('Escribe primero la ruta del proyecto', 'warning'); return; }
  const btn = $('detectBtn');
  const label = btn.innerHTML;
  btn.disabled = true;
  btn.innerHTML = '<span class="spinner"></span> Detectando...';
  const r = await api('POST', '/api/apps/detect', { path });
  btn.disabled = false;
  btn.innerHTML = label;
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

async function submitAppForm(e) {
  e.preventDefault();
  const id = $('formAppId').value;
  const body = collectAppForm();
  if (!body.name || !body.path) { toast('Nombre y ruta son obligatorios', 'warning'); return; }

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
    toast(id ? `Cambios guardados para ${body.name}` : `${body.name} agregada al panel`, 'success');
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
  filter.style.display = services.length > 1 ? '' : 'none';

  $('drawerOverlay').style.display = 'block';
  $('errorDrawer').classList.add('open');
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
    log.style.display = 'none';
    $('errEmpty').style.display = 'flex';
    return;
  }
  log.style.display = 'flex';
  $('errEmpty').style.display = 'none';
  errors.forEach(e => appendErrEntry(e, log, { silentCount: true }));
  log.scrollTop = log.scrollHeight;
}

function closeDrawer() {
  $('drawerOverlay').style.display = 'none';
  $('errorDrawer').classList.remove('open');
  currentDrawerApp = null;
}

function serviceTag(appId, role) {
  if (!role) return '';
  const svc = findService(appId, role);
  return `<span class="err-svc">${esc(KIND_LABELS[svc?.kind] || role)}</span>`;
}

function toggleTraceback(btn) {
  const entry = btn.closest('.err-entry');
  const open = entry.classList.toggle('expanded');
  btn.textContent = open ? 'Ocultar traceback' : btn.dataset.label;
  btn.setAttribute('aria-expanded', String(open));
}

function appendErrEntry(err, container, opts = {}) {
  const log = container || $('errLog');
  const empty = $('errEmpty');
  if (!log) return;
  if (empty) empty.style.display = 'none';
  log.style.display = 'flex';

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
      <button type="button" class="err-toggle" aria-expanded="false" data-label="${esc(label)}" onclick="toggleTraceback(this)">${esc(label)}</button>`;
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
  const r = await api('DELETE', `/api/apps/${id}/errors${serviceQuery(role)}`);
  if (!r || !r.success) { toast(r?.message || 'No se pudieron limpiar los errores', 'error'); return; }
  const app = appsMap[id];
  if (app) {
    for (const s of app.services || []) {
      if (!role || s.role === role) s.state = { ...s.state, errorCount: 0 };
    }
    recomputeApp(id);
    refreshCard(id);
    updateStats();
  }
  const log = $('errLog');
  log.innerHTML = '';
  log.style.display = 'none';
  $('errEmpty').style.display = 'flex';
  updateDrawerSub(0);
}


const TOAST_ICONS = {
  success: `<svg width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M2 7l4 4 6-6"/></svg>`,
  error: `<svg width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M1 1l12 12M13 1L1 13"/></svg>`,
  warning: `<svg width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M7 1L1 12h12L7 1zM7 5.5v3M7 10h.01"/></svg>`,
  info: `<svg width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><circle cx="7" cy="7" r="6"/><path d="M7 6v4M7 4h.01"/></svg>`,
};

function toast(msg, type = 'info') {
  const c = document.getElementById('toastContainer');
  const el = document.createElement('div');
  el.className = `toast toast-${type}`;
  el.innerHTML = `<span class="toast-icon">${TOAST_ICONS[type] || TOAST_ICONS.info}</span><span>${esc(msg)}</span>`;
  c.appendChild(el);
  setTimeout(() => {
    el.style.transition = 'opacity .25s, transform .25s';
    el.style.opacity = '0';
    el.style.transform = 'translateX(16px)';
    setTimeout(() => el.remove(), 280);
  }, 4500);
}


function esc(str = '') {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

document.addEventListener('keydown', e => {
  if (e.key === 'Escape') {
    closeDrawer();
    closeAppModal();
  }
});

(async () => {
  const ok = await checkAuth();
  if (ok) connectWS();
})();
