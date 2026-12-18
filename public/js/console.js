'use strict';

// Vista Consola: PowerShell en el navegador (xterm.js) sobre /ws/console.
// El servidor entrega un pase al encenderla con contraseña; se guarda en sessionStorage para
// sobrevivir a una recarga de esta pestaña. Las consolas viven en el servidor hasta que se apaga.

const CONSOLE_PASS_KEY = 'satellite.console.pass';
const CONSOLE_WARN_MS = 5 * 60_000;
const CONSOLE_OFF_TEXT = {
  manual: 'Consola apagada',
  expired: 'La consola se apagó: terminó el tiempo',
  logout: 'La consola se apagó: se cerró la sesión',
};

const shell = {
  available: false, enabled: false, expiresAt: null,
  ws: null, ready: false, retry: null, build: null,
  terms: new Map(), // id -> { info, term, fit, host, opened, replaying }
  active: null,
  wanted: null,     // consola pedida antes de encender o conectar: { appId, role }
  warned: false,
};

const consolePass = {
  get() { try { return sessionStorage.getItem(CONSOLE_PASS_KEY); } catch { return null; } },
  set(v) { try { sessionStorage.setItem(CONSOLE_PASS_KEY, v); } catch { } },
  clear() { try { sessionStorage.removeItem(CONSOLE_PASS_KEY); } catch { } },
};

const cssVar = name => getComputedStyle(document.documentElement).getPropertyValue(name).trim();


// ── Estado (llega por el WebSocket principal: init y console) ──

function setConsoleState(state) {
  if (!state) return;
  if (state.expiresAt !== shell.expiresAt) shell.warned = false;
  shell.available = state.available;
  shell.enabled = state.enabled;
  shell.expiresAt = state.expiresAt;
  document.body.toggleAttribute('data-console', shell.available);
  if (!shell.enabled) {
    consolePass.clear();
    dropConsoleSocket();
    clearTerminals();
  }
  renderConsole();
  if (consoleVisible()) connectConsole();
}

const consoleVisible = () => !$('consoleView').hidden;
const consoleUnlocked = () => shell.enabled && Boolean(consolePass.get());

function remainingText() {
  const min = Math.max(1, Math.ceil((shell.expiresAt - Date.now()) / 60_000));
  return min > 60 ? `${Math.floor(min / 60)} h ${min % 60} min` : `${min} min`;
}

function tickConsole() {
  if (!shell.enabled) return;
  $('consoleBadgeText').textContent = `Consola encendida · ${remainingText()}`;
  $('consoleRemaining').textContent = `Se apaga sola en ${remainingText()}`;
  if (!shell.warned && shell.expiresAt - Date.now() <= CONSOLE_WARN_MS) {
    shell.warned = true;
    toast(`La consola se apaga en ${remainingText()}. Usa "Extender" si necesitas más tiempo.`, 'warning');
  }
}
setInterval(tickConsole, 5000);

function renderConsole() {
  const open = consoleUnlocked();
  $('consoleBadge').hidden = !shell.enabled;
  $('consoleGate').hidden = open;
  $('consoleWork').hidden = !open;
  $('consoleRemaining').hidden = !shell.enabled;
  $('consoleExtend').hidden = !open;
  $('consoleOff').hidden = !shell.enabled;
  $('consoleGateTitle').textContent = shell.enabled ? 'Consola encendida en otra ventana' : 'La consola está apagada';
  $('consoleGateText').textContent = shell.enabled
    ? 'Confirma tu contraseña para usarla también aquí. Las consolas abiertas se conservan.'
    : 'Enciéndela solo mientras la necesites. Se apaga sola y cada encendido queda en la bitácora.';
  $('consoleGateBtn').textContent = shell.enabled ? 'Usar aquí' : 'Encender consola';
  tickConsole();
  renderConsoleTabs();
}


// ── Navegación ──

/** target { appId, role }: además abre una consola en esa carpeta. */
function openConsoleView(target = null) {
  if (!shell.available) return;
  if (!$('sqlView').hidden && !closeSqlView()) return;
  closeSidebar();
  showView('console');
  shell.wanted = target;
  populateConsoleTargets();
  renderConsole();
  if (!consoleUnlocked()) {
    if (target) openConsoleModal();
    return;
  }
  connectConsole();
  openWanted();
  activateTerminal(shell.active);
}

function populateConsoleTargets() {
  const opts = ['<option value="" selected disabled>Nueva consola en…</option>', '<option value="|">Carpeta general</option>'];
  for (const app of Object.values(appsMap)) {
    opts.push(`<option value="${esc(app.id)}|">${esc(app.name)}</option>`);
    if (app.services.length < 2) continue;
    for (const s of app.services) {
      opts.push(`<option value="${esc(app.id)}|${esc(s.role)}">${esc(app.name)} · ${esc(KIND_LABELS[s.kind] || s.kind)} (${esc(s.role)})</option>`);
    }
  }
  $('consoleTarget').innerHTML = opts.join('');
}


// ── Encender, extender, apagar ──

function openConsoleModal() {
  const extend = consoleUnlocked();
  $('consolePassword').value = '';
  $('consoleError').textContent = '';
  $('consoleModalTitle').textContent = extend ? 'Extender la consola' : 'Encender la consola';
  $('consoleSubmit').textContent = extend ? 'Extender' : 'Encender';
  openLayer($('consoleModal'), { close: closeConsoleModal, focus: $('consolePassword') });
}

function closeConsoleModal() {
  $('consolePassword').value = '';
  closeLayer($('consoleModal'));
}

async function submitConsoleModal() {
  const password = $('consolePassword').value;
  if (!password) {
    $('consoleError').textContent = 'Escribe tu contraseña';
    $('consolePassword').focus();
    return;
  }
  const btn = $('consoleSubmit');
  setBusy(btn, true);
  const r = await api('POST', '/api/console/enable', { password, minutes: Number($('consoleMinutes').value) }).catch(() => ({}));
  setBusy(btn, false);
  if (!r) return;
  if (!r.success) {
    $('consoleError').textContent = r.message || 'No se pudo encender la consola';
    $('consolePassword').value = '';
    $('consolePassword').focus();
    return;
  }
  closeConsoleModal();
  consolePass.set(r.pass);
  dropConsoleSocket(); // el pase anterior de esta sesión dejó de valer
  setConsoleState({ available: true, enabled: true, expiresAt: r.expiresAt });
}

async function turnConsoleOff() {
  const ok = await confirmDialog({
    title: 'Apagar la consola',
    html: '<p>Se cerrarán todas las consolas abiertas y se terminará lo que estén ejecutando.</p>',
    confirmLabel: 'Apagar',
    danger: true,
  });
  if (!ok) return;
  const r = await api('POST', '/api/console/disable').catch(() => ({}));
  if (r && !r.success) toast(r.message || 'No se pudo apagar la consola', 'error');
}


// ── Socket ──

function dropConsoleSocket() {
  clearTimeout(shell.retry);
  const ws = shell.ws;
  shell.ws = null;
  shell.ready = false;
  if (ws) { ws.onclose = null; ws.close(); }
}

function connectConsole() {
  if (shell.ws || !consoleUnlocked()) return;
  const ws = new WebSocket(`${location.protocol === 'https:' ? 'wss:' : 'ws:'}//${location.host}/ws/console`);
  shell.ws = ws;
  ws.onopen = () => ws.send(JSON.stringify({ type: 'auth', pass: consolePass.get() }));
  ws.onmessage = ({ data }) => handleConsoleMsg(JSON.parse(data));
  ws.onclose = ({ code }) => {
    shell.ws = null;
    shell.ready = false;
    if (code === 4001) { // pase inválido: hay que confirmar la contraseña otra vez
      consolePass.clear();
      clearTerminals();
      renderConsole();
      return;
    }
    clearTimeout(shell.retry);
    shell.retry = setTimeout(connectConsole, 2000);
  };
}

function consoleSend(msg) {
  if (!shell.ready) return false;
  shell.ws.send(JSON.stringify(msg));
  return true;
}

function handleConsoleMsg(msg) {
  const t = shell.terms.get(msg.id);
  switch (msg.type) {
    case 'ready': {
      const active = shell.active;
      shell.build = msg.build;
      clearTerminals();
      shell.ready = true;
      msg.terminals.forEach(info => addTerminal(info, info.replay));
      activateTerminal(active);
      openWanted();
      break;
    }
    case 'opened':
      addTerminal(msg.terminal);
      activateTerminal(msg.mine ? msg.terminal.id : shell.active);
      break;
    case 'data':
      t?.term.write(msg.data);
      break;
    case 'exit':
      if (!t) break;
      t.info.exited = true;
      t.term.write(`\r\n\x1b[2mLa consola terminó (código ${Number(msg.code)}).\x1b[0m\r\n`);
      renderConsoleTabs();
      break;
    case 'closed':
      removeTerminal(msg.id);
      break;
    case 'off':
      toast(CONSOLE_OFF_TEXT[msg.reason] || 'Consola apagada', msg.reason === 'manual' ? 'info' : 'warning');
      break;
    case 'error':
      toast(msg.message, 'error');
      break;
  }
}

function openWanted() {
  if (!shell.wanted || !shell.ready) return;
  const { appId, role } = shell.wanted;
  shell.wanted = null;
  const t = shell.terms.get(shell.active);
  consoleSend({ type: 'open', appId, role, cols: t?.term.cols, rows: t?.term.rows });
}


// ── Terminales ──

function consoleTheme() {
  return {
    background: cssVar('--canvas'), foreground: cssVar('--ink-soft'), cursor: cssVar('--ink'), cursorAccent: cssVar('--canvas'),
    selectionBackground: cssVar('--selection'),
    black: cssVar('--surface-raised'), brightBlack: cssVar('--ink-muted'),
    red: cssVar('--red-ink'), brightRed: cssVar('--red-ink'),
    green: cssVar('--green-ink'), brightGreen: cssVar('--green-ink'),
    yellow: cssVar('--amber-ink'), brightYellow: cssVar('--amber-ink'),
    blue: cssVar('--accent'), brightBlue: cssVar('--accent'),
    magenta: cssVar('--accent-soft'), brightMagenta: cssVar('--accent-soft'),
    cyan: cssVar('--cyan-ink'), brightCyan: cssVar('--cyan-ink'),
    white: cssVar('--ink-soft'), brightWhite: cssVar('--ink-bright'),
  };
}

function addTerminal(info, replay = '') {
  if (shell.terms.has(info.id)) return;
  const host = document.createElement('div');
  host.className = 'console-term';
  host.id = `term-${info.id}`;
  host.setAttribute('role', 'tabpanel');
  host.setAttribute('aria-label', info.title);
  host.hidden = true;
  $('consoleTerms').appendChild(host);

  const term = new Terminal({
    fontFamily: cssVar('--font-mono'),
    fontSize: 13,
    lineHeight: 1.3,
    theme: consoleTheme(),
    minimumContrastRatio: 4.5,
    cursorBlink: !matchMedia('(prefers-reduced-motion: reduce)').matches,
    scrollback: 5000,
    ...(shell.build ? { windowsPty: { backend: 'conpty', buildNumber: shell.build } } : {}),
  });
  const fit = new FitAddon.FitAddon();
  term.loadAddon(fit);
  const t = { info, term, fit, host, opened: false, replaying: Boolean(replay) };
  shell.terms.set(info.id, t);

  // Ctrl+C con selección copia y Ctrl+V pega con los eventos del navegador:
  // navigator.clipboard no existe en páginas HTTP.
  term.attachCustomKeyEventHandler((e) => {
    if (!e.ctrlKey || e.altKey || e.shiftKey) return true;
    const key = e.key.toLowerCase();
    return !(key === 'v' || (key === 'c' && term.hasSelection()));
  });
  // Al repetir lo ya mostrado, xterm contestaría consultas viejas y ensuciaría la línea de comandos.
  term.onData((data) => { if (!t.replaying) consoleSend({ type: 'input', id: info.id, data }); });
  term.onResize(({ cols, rows }) => consoleSend({ type: 'resize', id: info.id, cols, rows }));
  if (replay) term.write(replay, () => { t.replaying = false; });
}

/** Muestra la consola pedida; si ya no existe, la última abierta. */
async function activateTerminal(id) {
  shell.active = shell.terms.has(id) ? id : [...shell.terms.keys()].at(-1) || null;
  for (const [key, x] of shell.terms) x.host.hidden = key !== shell.active;
  renderConsoleTabs();
  const t = shell.terms.get(shell.active);
  if (!t || !consoleVisible()) return;
  if (!t.opened) {
    t.opened = true;
    // Sin la fuente cargada, xterm mide mal el ancho de las celdas.
    await document.fonts.load(`13px ${cssVar('--font-mono')}`).catch(() => { });
    if (shell.terms.get(t.info.id) !== t) return;
    t.term.open(t.host);
  }
  if (shell.active !== t.info.id || !t.term.element) return;
  fitActive();
  consoleSend({ type: 'resize', id: t.info.id, cols: t.term.cols, rows: t.term.rows });
  if (!layers.length) t.term.focus();
}

function fitActive() {
  const t = shell.terms.get(shell.active);
  if (t?.term.element && t.host.clientWidth > 0) t.fit.fit();
}
new ResizeObserver(fitActive).observe($('consoleTerms'));

function removeTerminal(id) {
  const t = shell.terms.get(id);
  if (!t) return;
  shell.terms.delete(id);
  t.term.dispose();
  t.host.remove();
  activateTerminal(shell.active);
}

function clearTerminals() {
  for (const t of shell.terms.values()) {
    t.term.dispose();
    t.host.remove();
  }
  shell.terms.clear();
  shell.active = null;
}

async function closeTerminal(id) {
  const t = shell.terms.get(id);
  if (!t) return;
  if (!t.info.exited) {
    const ok = await confirmDialog({
      title: 'Cerrar consola',
      html: `<p>Se terminará <b>${esc(t.info.title)}</b> y lo que esté ejecutando en:</p><p class="confirm-data">${esc(t.info.cwd)}</p>`,
      confirmLabel: 'Cerrar consola',
      danger: true,
    });
    if (!ok) return;
  }
  if (!consoleSend({ type: 'close', id })) toast('Sin conexión con la consola. Reintentando…', 'warning');
}


// ── Pestañas y comandos ──

function renderConsoleTabs() {
  $('consoleTabs').innerHTML = [...shell.terms.values()].map(({ info }) => {
    const id = esc(info.id);
    const selected = info.id === shell.active;
    return `<div class="console-tab" role="presentation">
      <button type="button" class="console-tab-name" role="tab" id="tab-${id}" aria-controls="term-${id}" aria-selected="${selected}"
        tabindex="${selected ? 0 : -1}" data-action="console-tab" data-id="${id}" title="${esc(info.cwd)}">${esc(info.title)}${info.exited ? ' (terminada)' : ''}</button>
      <button type="button" class="icon-btn icon-btn-sm" data-action="console-close" data-id="${id}" aria-label="Cerrar consola ${esc(info.title)}">${icon('close', 12)}</button>
    </div>`;
  }).join('');
  const t = shell.terms.get(shell.active);
  const commands = t && !t.info.exited ? consoleCommands(t.info) : [];
  $('consoleEmpty').hidden = Boolean(t);
  $('consoleTerms').hidden = !t;
  $('consoleCwd').hidden = !t;
  $('consoleCwd').textContent = t?.info.cwd || '';
  $('consoleCommands').hidden = !commands.length;
  $('consoleCommandList').innerHTML = commands.map(c =>
    `<button type="button" class="btn btn-ghost btn-sm" data-action="console-command" data-command="${esc(c)}">${esc(c.trim())}</button>`).join('');
}

function consoleCommands({ kind, packageManager }) {
  if (kind === 'nextjs') {
    const pm = packageManager === 'pnpm' ? 'pnpm' : 'npm';
    const prisma = pm === 'pnpm' ? 'pnpm exec prisma' : 'npx prisma';
    return ['git pull', `${pm} install`, `${pm} run build`, `${prisma} generate`, `${prisma} migrate deploy`, `${prisma} db push`];
  }
  if (kind) {
    return ['git pull', 'python -m venv .venv', 'python -m pip install -r requirements.txt',
      ...(kind === 'django' ? ['python manage.py migrate'] : [])];
  }
  return ['git clone ', 'git pull', 'git status', 'npm install -g pnpm@latest', 'npm install -g npm@latest'];
}

/** Escribe el comando sin ejecutarlo: se revisa y se confirma con Enter. */
function typeCommand(data) {
  const t = shell.terms.get(shell.active);
  if (!t) return;
  consoleSend({ type: 'input', id: t.info.id, data });
  t.term.focus();
}

$('consoleTabs').addEventListener('keydown', async (e) => {
  if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
  const ids = [...shell.terms.keys()];
  if (!ids.length) return;
  e.preventDefault();
  const next = ids[(ids.indexOf(shell.active) + (e.key === 'ArrowRight' ? 1 : -1) + ids.length) % ids.length];
  await activateTerminal(next);
  $(`tab-${next}`)?.focus();
});


// ── Bitácora ──

const CONSOLE_AUDIT_LABELS = {
  enable: 'Encendida', disable: 'Apagada', denied: 'Contraseña incorrecta', open: 'Consola abierta', close: 'Consola cerrada',
};
const CONSOLE_OFF_REASONS = { manual: 'a mano', expired: 'terminó el tiempo', logout: 'cierre de sesión' };

async function openConsoleAudit() {
  openLayer($('consoleAudit'), { close: () => closeLayer($('consoleAudit')) });
  const list = $('consoleAuditList');
  list.innerHTML = '<p class="console-audit-note"><span class="spinner"></span></p>';
  const r = await api('GET', '/api/console/audit').catch(() => ({}));
  if (!r) return;
  if (!r.success) {
    list.innerHTML = `<p class="console-audit-note">${esc(r.message || 'No se pudo leer la bitácora')}</p>`;
    return;
  }
  list.innerHTML = r.events.map((e) => {
    const detail = e.action === 'disable' ? CONSOLE_OFF_REASONS[e.detail] || e.detail : e.detail;
    return `<div class="console-audit-row">
      <span class="tag ${e.action === 'denied' ? 'tag-error' : ''}">${esc(CONSOLE_AUDIT_LABELS[e.action] || e.action)}</span>
      <span class="mono-sm">${esc(new Date(e.createdAt).toLocaleString('es-MX'))} · ${esc(e.ip || '—')}</span>
      ${detail ? `<span class="console-audit-detail mono-sm">${esc(detail)}</span>` : ''}
    </div>`;
  }).join('') || '<p class="console-audit-note">Sin registros</p>';
}


registerActions({
  'nav-console': () => openConsoleView(),
  'console-here': el => openConsoleView({ appId: el.dataset.id, role: el.dataset.role }),
  'console-unlock': () => openConsoleModal(),
  'console-cancel': () => closeConsoleModal(),
  'console-submit': () => submitConsoleModal(),
  'console-off': () => turnConsoleOff(),
  'console-target': (el) => {
    const [appId, role] = el.value.split('|');
    el.selectedIndex = 0;
    shell.wanted = { appId: appId || undefined, role: role || undefined };
    openWanted();
  },
  'console-new': () => { shell.wanted = {}; openWanted(); },
  'console-tab': el => activateTerminal(el.dataset.id),
  'console-close': el => closeTerminal(el.dataset.id),
  'console-command': el => typeCommand(el.dataset.command),
  'console-audit': () => openConsoleAudit(),
  'console-audit-close': () => closeLayer($('consoleAudit')),
});
