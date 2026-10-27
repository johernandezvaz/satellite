'use strict';

let sqlEditor = null;
let sqlMode = 'read';
let sqlAppId = null;
let sqlSchema = [];
let sqlResults = [];
let sqlActiveResult = 0;
let sqlPending = null;
let sqlPendingTimer = null;
let sqlRunning = false;


function openSqlView() {
  document.querySelector('.stats-wrap').style.display = 'none';
  document.querySelector('.main').style.display = 'none';
  document.getElementById('sqlView').style.display = 'block';
  document.getElementById('addAppBtn').style.display = 'none';
  document.getElementById('sqlBtn').style.display = 'none';
  document.getElementById('panelBtn').style.display = 'inline-flex';
  initSqlEditor();
  populateSqlApps();
  sqlEditor?.refresh?.();
  sqlEditor?.focus();
}

function closeSqlView() {
  if (sqlPending) {
    toast('Confirma o revierte la transacción abierta antes de salir', 'warning');
    return;
  }
  document.querySelector('.stats-wrap').style.display = '';
  document.querySelector('.main').style.display = '';
  document.getElementById('sqlView').style.display = 'none';
  document.getElementById('addAppBtn').style.display = '';
  document.getElementById('sqlBtn').style.display = '';
  document.getElementById('panelBtn').style.display = 'none';
}


function initSqlEditor() {
  if (sqlEditor) return;
  const textarea = document.getElementById('sqlInput');

  if (window.CodeMirror) {
    const cm = CodeMirror.fromTextArea(textarea, {
      mode: 'text/x-pgsql',
      lineNumbers: true,
      indentUnit: 2,
      smartIndent: true,
      matchBrackets: true,
      extraKeys: {
        'Ctrl-Enter': () => runSql(),
        'Cmd-Enter': () => runSql(),
        'Ctrl-Space': 'autocomplete',
      },
      hintOptions: { completeSingle: false, tables: {} },
    });
    cm.on('change', () => saveSqlDraft());
    sqlEditor = {
      getValue: () => cm.getValue(),
      getSelection: () => cm.getSelection(),
      setValue: v => cm.setValue(v),
      insert: v => cm.replaceSelection(v),
      focus: () => cm.focus(),
      refresh: () => cm.refresh(),
      setTables: t => { cm.setOption('hintOptions', { completeSingle: false, tables: t }); },
    };
  } else {
    // Sin CDN: textarea simple
    textarea.addEventListener('keydown', e => {
      if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') { e.preventDefault(); runSql(); }
    });
    textarea.addEventListener('input', () => saveSqlDraft());
    sqlEditor = {
      getValue: () => textarea.value,
      getSelection: () => textarea.value.slice(textarea.selectionStart, textarea.selectionEnd),
      setValue: v => { textarea.value = v; },
      insert: v => textarea.setRangeText(v, textarea.selectionStart, textarea.selectionEnd, 'end'),
      focus: () => textarea.focus(),
      setTables: () => { },
    };
  }
}

function saveSqlDraft() {
  if (!sqlAppId) return;
  try { localStorage.setItem(`satellite.sql.${sqlAppId}`, sqlEditor.getValue()); } catch { }
}

function loadSqlDraft(id) {
  try { return localStorage.getItem(`satellite.sql.${id}`) || ''; } catch { return ''; }
}


function populateSqlApps() {
  const select = document.getElementById('sqlApp');
  const apps = Object.values(appsMap);
  const current = sqlAppId;

  select.innerHTML = '<option value="">Selecciona una app...</option>' + apps.map(a => {
    const isPg = a.database?.type === 'PostgreSQL';
    const label = isPg ? `${a.name} · ${a.database.name}` : `${a.name} · ${a.database?.type || 'Sin BD'} (no soportada)`;
    return `<option value="${esc(a.id)}" ${isPg ? '' : 'disabled'}>${esc(label)}</option>`;
  }).join('');

  if (current && appsMap[current]) select.value = current;
}

async function selectSqlApp(id) {
  if (sqlPending) {
    toast('Confirma o revierte la transacción abierta antes de cambiar de app', 'warning');
    document.getElementById('sqlApp').value = sqlAppId || '';
    return;
  }
  sqlAppId = id || null;
  setSqlMode('read');
  clearSqlResults();
  sqlEditor.setValue(id ? loadSqlDraft(id) : '');
  await loadSqlSchema();
}


async function loadSqlSchema() {
  const list = document.getElementById('sqlSchemaList');
  const sub = document.getElementById('sqlSchemaSub');
  sqlSchema = [];

  if (!sqlAppId) {
    list.innerHTML = '<div class="sql-side-empty">Selecciona una app para ver sus tablas</div>';
    sub.textContent = '—';
    return;
  }

  list.innerHTML = '<div class="sql-side-empty"><span class="spinner"></span></div>';
  const r = await api('GET', `/api/sql/${sqlAppId}/schema`);
  if (!r) return;
  if (!r.success) {
    list.innerHTML = `<div class="sql-side-empty sql-side-error">${esc(r.message)}</div>`;
    sub.textContent = '—';
    return;
  }

  sqlSchema = r.tables;
  sub.textContent = `${r.dbName} · ${r.tables.length} tabla${r.tables.length !== 1 ? 's' : ''}`;

  const hints = {};
  r.tables.forEach(t => {
    const cols = t.columns.map(c => c.name);
    hints[t.name] = cols;
    if (t.schema !== 'public') hints[`${t.schema}.${t.name}`] = cols;
  });
  sqlEditor.setTables(hints);
  renderSqlSchema();
}

function renderSqlSchema() {
  const list = document.getElementById('sqlSchemaList');
  const filter = document.getElementById('sqlSchemaFilter').value.trim().toLowerCase();
  const tables = sqlSchema.filter(t => !filter || t.name.toLowerCase().includes(filter));

  if (tables.length === 0) {
    list.innerHTML = '<div class="sql-side-empty">Sin tablas</div>';
    return;
  }

  list.innerHTML = tables.map((t, i) => `
    <div class="sql-table" data-idx="${sqlSchema.indexOf(t)}">
      <div class="sql-table-row">
        <button class="sql-table-name" onclick="toggleSqlTable(this)" title="${esc(t.schema)}.${esc(t.name)}">
          <svg class="sql-caret" width="8" height="8" viewBox="0 0 8 8" fill="currentColor"><path d="M2 1l4 3-4 3z"/></svg>
          ${t.isView ? '<span class="sql-view-tag">vista</span>' : ''}
          ${t.schema !== 'public' ? `<span class="sql-schema-tag">${esc(t.schema)}.</span>` : ''}${esc(t.name)}
        </button>
        <button class="sql-table-query" onclick="insertSelect(${sqlSchema.indexOf(t)})" title="SELECT * ... LIMIT 100">SELECT</button>
      </div>
      <div class="sql-cols">
        ${t.columns.map(c => `<div class="sql-col" onclick="sqlEditor.insert('${esc(quoteIdent(c.name)).replace(/'/g, "\\'")}')"><span>${esc(c.name)}</span><span class="sql-col-type">${esc(c.type)}</span></div>`).join('')}
      </div>
    </div>
  `).join('');
}

function toggleSqlTable(btn) {
  btn.closest('.sql-table').classList.toggle('open');
}

function quoteIdent(name) {
  return /^[a-z_][a-z0-9_]*$/.test(name) ? name : `"${name.replace(/"/g, '""')}"`;
}

function insertSelect(idx) {
  const t = sqlSchema[idx];
  if (!t) return;
  const ref = t.schema === 'public' ? quoteIdent(t.name) : `${quoteIdent(t.schema)}.${quoteIdent(t.name)}`;
  sqlEditor.setValue(`SELECT * FROM ${ref} LIMIT 100;`);
  sqlEditor.focus();
  runSql();
}


function setSqlMode(mode) {
  if (mode === sqlMode) return;
  if (mode === 'write') {
    const app = appsMap[sqlAppId];
    if (!app) { toast('Selecciona una app primero', 'warning'); return; }
    const ok = confirm(
      `Activar MODO ESCRITURA sobre "${app.database?.name}" (${app.name})?\n\n` +
      'Las consultas podrán modificar datos. Cada ejecución queda en una transacción ' +
      'que debes confirmar (COMMIT) o revertir, y todo se registra en la bitácora.'
    );
    if (!ok) return;
  }
  sqlMode = mode;
  document.querySelectorAll('.sql-mode-btn').forEach(b => b.classList.toggle('active', b.dataset.mode === mode));
  document.getElementById('sqlView').classList.toggle('write-mode', mode === 'write');
  document.getElementById('sqlRunLabel').textContent = mode === 'write' ? 'Ejecutar en transacción' : 'Ejecutar';
}


async function runSql(confirmDangerous) {
  if (sqlRunning || sqlPending) return;
  if (!sqlAppId) { toast('Selecciona una app', 'warning'); return; }

  const sql = (sqlEditor.getSelection() || sqlEditor.getValue()).trim();
  if (!sql) { toast('Escribe una consulta', 'warning'); return; }

  setSqlRunning(true);
  const res = await fetch(`/api/sql/${sqlAppId}/execute`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ sql, mode: sqlMode, confirmDangerous }),
  }).catch(() => null);
  setSqlRunning(false);

  if (!res) { showSqlError('No se pudo contactar al servidor'); return; }
  if (res.status === 401) { location.href = '/login'; return; }
  const r = await res.json();

  if (r.needsConfirmation) {
    const typed = prompt(
      `⚠ Operación peligrosa: ${r.dangerous.join(', ')}\n\n` +
      `Para continuar escribe el nombre de la base de datos:\n${r.dbName}`
    );
    if (typed === null) return;
    if (typed.trim() !== r.dbName) { toast('El nombre no coincide. No se ejecutó nada.', 'error'); return; }
    return runSql(typed.trim());
  }

  if (!r.success) { showSqlError(r.message); return; }

  sqlResults = r.results;
  sqlActiveResult = Math.max(0, r.results.map(x => x.columns.length > 0).lastIndexOf(true));
  renderSqlResults(r.durationMs);

  if (r.txId) startPendingTx(r);
}

function setSqlRunning(running) {
  sqlRunning = running;
  const btn = document.getElementById('sqlRunBtn');
  btn.disabled = running;
  document.getElementById('sqlRunIcon').innerHTML = running
    ? '<span class="spinner"></span>'
    : '<svg width="10" height="10" viewBox="0 0 10 10" fill="currentColor"><path d="M2 1.5l7 4-7 4V1.5z"/></svg>';
}


function startPendingTx(r) {
  sqlPending = { txId: r.txId, expiresAt: r.expiresAt, rowsAffected: r.rowsAffected };
  document.getElementById('sqlRunBtn').disabled = true;
  document.getElementById('sqlApp').disabled = true;
  document.getElementById('sqlTxRows').textContent =
    `${r.rowsAffected} fila${r.rowsAffected !== 1 ? 's' : ''} afectada${r.rowsAffected !== 1 ? 's' : ''}`;
  document.getElementById('sqlTxBanner').style.display = 'flex';

  const tick = () => {
    const left = Math.max(0, Math.ceil((sqlPending.expiresAt - Date.now()) / 1000));
    document.getElementById('sqlTxCountdown').textContent = `${left}s`;
    if (left <= 0) {
      endPendingTx();
      toast('La transacción expiró y se revirtió automáticamente', 'warning');
    }
  };
  tick();
  sqlPendingTimer = setInterval(tick, 1000);
}

function endPendingTx() {
  clearInterval(sqlPendingTimer);
  sqlPending = null;
  document.getElementById('sqlTxBanner').style.display = 'none';
  document.getElementById('sqlRunBtn').disabled = false;
  document.getElementById('sqlApp').disabled = false;
}

async function finishSqlTx(action) {
  if (!sqlPending) return;
  if (action === 'commit' && !confirm(`Confirmar los cambios (${sqlPending.rowsAffected} filas afectadas)? Esto es permanente.`)) return;

  const r = await api('POST', `/api/sql/tx/${sqlPending.txId}/${action}`);
  endPendingTx();
  if (!r) return;
  if (!r.success) { toast(r.message, 'error'); return; }
  toast(action === 'commit' ? 'Cambios confirmados (COMMIT)' : 'Cambios revertidos (ROLLBACK)', action === 'commit' ? 'success' : 'info');
  if (action === 'commit') loadSqlSchema();
}


function clearSqlResults() {
  sqlResults = [];
  document.getElementById('sqlResultTabs').innerHTML = '';
  document.getElementById('sqlResultMeta').textContent = '';
  document.getElementById('sqlCsvBtn').style.display = 'none';
  document.getElementById('sqlResultBody').innerHTML =
    '<div class="sql-placeholder">Ejecuta una consulta con <kbd>Ctrl</kbd> + <kbd>Enter</kbd></div>';
}

function showSqlError(message) {
  sqlResults = [];
  document.getElementById('sqlResultTabs').innerHTML = '';
  document.getElementById('sqlResultMeta').textContent = '';
  document.getElementById('sqlCsvBtn').style.display = 'none';
  document.getElementById('sqlResultBody').innerHTML = `<div class="sql-error">${esc(message)}</div>`;
}

function renderSqlResults(durationMs) {
  const tabs = document.getElementById('sqlResultTabs');
  tabs.innerHTML = sqlResults.length > 1
    ? sqlResults.map((r, i) => `<button class="sql-tab ${i === sqlActiveResult ? 'active' : ''}" onclick="showSqlResult(${i})">${i + 1}. ${esc(r.command)}</button>`).join('')
    : '';
  if (durationMs !== undefined) tabs.dataset.duration = durationMs;
  showSqlResult(sqlActiveResult);
}

function showSqlResult(i) {
  sqlActiveResult = i;
  document.querySelectorAll('.sql-tab').forEach((t, idx) => t.classList.toggle('active', idx === i));

  const r = sqlResults[i];
  const body = document.getElementById('sqlResultBody');
  const meta = document.getElementById('sqlResultMeta');
  const duration = document.getElementById('sqlResultTabs').dataset.duration;
  const csvBtn = document.getElementById('sqlCsvBtn');

  if (!r) { clearSqlResults(); return; }

  const hasRows = r.columns.length > 0;
  const count = hasRows ? r.rows.length : r.rowCount;
  meta.textContent = `${r.command} · ${count ?? 0} fila${count !== 1 ? 's' : ''}` +
    (r.truncated ? ' (mostrando las primeras 1000)' : '') +
    (duration ? ` · ${duration} ms` : '');
  csvBtn.style.display = hasRows && r.rows.length ? 'inline-flex' : 'none';

  if (!hasRows) {
    body.innerHTML = `<div class="sql-placeholder">${esc(r.command)} ejecutado · ${r.rowCount ?? 0} fila${r.rowCount !== 1 ? 's' : ''} afectada${r.rowCount !== 1 ? 's' : ''}</div>`;
    return;
  }
  if (r.rows.length === 0) {
    body.innerHTML = `<div class="sql-placeholder">Sin resultados</div>`;
    return;
  }

  body.innerHTML = `
    <table class="sql-table-grid">
      <thead><tr><th class="sql-rownum">#</th>${r.columns.map(c => `<th>${esc(c)}</th>`).join('')}</tr></thead>
      <tbody>${r.rows.map((row, n) => `<tr><td class="sql-rownum">${n + 1}</td>${row.map(cell =>
    cell === null ? '<td class="sql-null">NULL</td>' : `<td title="${esc(cell)}">${esc(cell)}</td>`).join('')}</tr>`).join('')}</tbody>
    </table>`;
}

function exportSqlCsv() {
  const r = sqlResults[sqlActiveResult];
  if (!r || !r.columns.length) return;
  const cell = v => {
    if (v === null) return '';
    const s = String(v);
    return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const csv = [r.columns.map(cell).join(','), ...r.rows.map(row => row.map(cell).join(','))].join('\r\n');
  const blob = new Blob(['\ufeff' + csv], { type: 'text/csv;charset=utf-8' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `${sqlAppId || 'query'}-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}.csv`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}


const AUDIT_STATUS = {
  ok: ['Lectura', 'info'],
  pending: ['Pendiente', 'warning'],
  committed: ['COMMIT', 'success'],
  rolled_back: ['Revertida', 'muted'],
  expired: ['Expirada', 'muted'],
  replaced: ['Revertida', 'muted'],
  error: ['Error', 'error'],
};

async function openAuditDrawer() {
  document.getElementById('auditOverlay').style.display = 'block';
  document.getElementById('auditDrawer').classList.add('open');
  const log = document.getElementById('auditLog');
  log.innerHTML = '<div class="sql-side-empty"><span class="spinner"></span></div>';

  const qs = sqlAppId ? `?appId=${encodeURIComponent(sqlAppId)}` : '';
  const r = await api('GET', `/api/sql/audit${qs}`);
  if (!r) return;
  document.getElementById('auditSub').textContent =
    `${sqlAppId ? appsMap[sqlAppId]?.name || sqlAppId : 'Todas las apps'} · ${r.entries?.length || 0} registros`;

  if (!r.success || r.entries.length === 0) {
    log.innerHTML = `<div class="sql-side-empty">${esc(r.message || 'Sin registros')}</div>`;
    return;
  }

  log.innerHTML = r.entries.map(e => {
    const [label, cls] = AUDIT_STATUS[e.status] || [e.status, 'muted'];
    return `
      <div class="audit-entry">
        <div class="audit-head">
          <span class="audit-status audit-${cls}">${esc(label)}</span>
          <span class="audit-mode">${e.mode === 'write' ? 'Escritura' : 'Lectura'}</span>
          <span class="audit-app">${esc(e.appId)} · ${esc(e.dbName || '')}</span>
        </div>
        <pre class="audit-sql">${esc(e.sql)}</pre>
        ${e.error ? `<div class="audit-error">${esc(e.error)}</div>` : ''}
        <div class="audit-foot">
          ${esc(e.userEmail || '—')} · ${new Date(e.createdAt).toLocaleString('es-MX')}
          ${e.mode === 'write' && e.rowsAffected !== null ? ` · ${e.rowsAffected} filas` : ''}
          ${e.durationMs !== null ? ` · ${e.durationMs} ms` : ''}
        </div>
      </div>`;
  }).join('');
}

function closeAuditDrawer() {
  document.getElementById('auditOverlay').style.display = 'none';
  document.getElementById('auditDrawer').classList.remove('open');
}

document.addEventListener('keydown', e => {
  if (e.key === 'Escape') closeAuditDrawer();
});

window.addEventListener('beforeunload', e => {
  if (sqlPending) { e.preventDefault(); e.returnValue = ''; }
});
