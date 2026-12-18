'use strict';

// Utilidades compartidas: escape, delegación de eventos, capas (foco y Esc), confirmación y toasts.

const $ = id => document.getElementById(id);

function esc(str = '') {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}


// ── Delegación de eventos ──
// data-action (click), data-change, data-input y data-submit nombran una función registrada.

const ACTIONS = {};

function registerActions(map) {
  Object.assign(ACTIONS, map);
}

for (const [event, attr] of [['click', 'action'], ['change', 'change'], ['input', 'input'], ['submit', 'submit']]) {
  document.addEventListener(event, e => {
    const el = e.target.closest?.(`[data-${attr}]`);
    if (!el) return;
    if (event === 'submit') e.preventDefault();
    ACTIONS[el.dataset[attr]]?.(el, e);
  });
}


// ── Capas: modales y drawers ──
// Esc y el clic fuera actúan solo sobre la capa superior; el foco queda dentro y vuelve al disparador.

const layers = [];
const FOCUSABLE = 'a[href], button:not(:disabled), input:not(:disabled):not([type="hidden"]), select:not(:disabled), textarea:not(:disabled), [tabindex="0"]';

function focusablesIn(panel) {
  return [...panel.querySelectorAll(FOCUSABLE)].filter(el => el.getClientRects().length > 0);
}

function openLayer(panel, { close, focus } = {}) {
  if (layers.some(l => l.panel === panel)) return;
  const scrim = document.createElement('div');
  scrim.className = 'scrim';
  const depth = 100 + layers.length * 10;
  scrim.style.zIndex = depth;
  panel.style.zIndex = depth + 1;
  const layer = { panel, scrim, close, opener: document.activeElement };
  scrim.addEventListener('click', () => layer.close());
  panel.before(scrim);
  layers.push(layer);
  panel.classList.add('open');
  const target = focus || focusablesIn(panel)[0];
  if (target) target.focus();
  else { panel.tabIndex = -1; panel.focus(); }
}

function closeLayer(panel) {
  const i = layers.findIndex(l => l.panel === panel);
  if (i === -1) return;
  const [layer] = layers.splice(i, 1);
  layer.scrim.remove();
  panel.classList.remove('open');
  panel.style.zIndex = '';
  restoreFocus(layer.opener);
}

// Si el disparador se volvió a pintar, se busca su equivalente; si no existe, el foco queda en la capa de abajo.
function restoreFocus(opener) {
  let el = opener;
  if (el && !el.isConnected && el.dataset?.action) {
    const { action, id, role } = el.dataset;
    el = [...document.querySelectorAll(`[data-action="${CSS.escape(action)}"]`)]
      .find(x => x.dataset.id === id && x.dataset.role === role);
  }
  if (el?.isConnected && el !== document.body && el.getClientRects().length > 0) { el.focus(); return; }
  const below = layers[layers.length - 1]?.panel;
  if (below) (focusablesIn(below)[0] || below).focus();
}

// En captura: así un campo dentro de la capa no maneja el mismo Esc dos veces.
document.addEventListener('keydown', e => {
  const layer = layers[layers.length - 1];
  if (!layer) return;
  if (e.key === 'Escape') {
    e.preventDefault();
    e.stopPropagation();
    layer.close();
    return;
  }
  if (e.key !== 'Tab') return;
  const items = focusablesIn(layer.panel);
  if (!items.length) { e.preventDefault(); return; }
  const first = items[0];
  const last = items[items.length - 1];
  const inside = layer.panel.contains(document.activeElement);
  if (e.shiftKey && (!inside || document.activeElement === first || document.activeElement === layer.panel)) {
    e.preventDefault();
    last.focus();
  } else if (!e.shiftKey && (!inside || document.activeElement === last)) {
    e.preventDefault();
    first.focus();
  }
}, true);


// ── Confirmación (modal-confirm) ──

let confirmResolver = null;

/** html ya debe venir escapado. Con requireText hay que escribir ese texto para habilitar la acción. */
function confirmDialog({ title, html = '', confirmLabel = 'Confirmar', danger = false, requireText = null }) {
  closeConfirm(false);
  return new Promise(resolve => {
    confirmResolver = resolve;
    $('confirmTitle').textContent = title;
    $('confirmBody').innerHTML = html + (requireText === null ? '' : `
      <div class="field">
        <label class="field-label" for="confirmText">Escribe <code>${esc(requireText)}</code> para continuar</label>
        <input id="confirmText" class="input mono" autocomplete="off" spellcheck="false" />
      </div>`);
    const ok = $('confirmOk');
    ok.textContent = confirmLabel;
    ok.className = `btn ${danger ? 'btn-danger-solid' : 'btn-primary'}`;
    ok.disabled = requireText !== null;
    if (requireText !== null) {
      $('confirmText').addEventListener('input', e => { ok.disabled = e.target.value.trim() !== requireText; });
    }
    openLayer($('confirmModal'), {
      close: () => closeConfirm(false),
      focus: $('confirmBody').querySelector('input') || $('confirmCancel'),
    });
  });
}

function closeConfirm(ok) {
  if (!confirmResolver) return;
  const resolve = confirmResolver;
  confirmResolver = null;
  closeLayer($('confirmModal'));
  resolve(ok);
}

registerActions({
  'confirm-cancel': () => closeConfirm(false),
  'confirm-submit': () => { if (!$('confirmOk').disabled) closeConfirm(true); },
});


// ── Toasts ──

const TOAST_ICONS = { success: 'check', error: 'x-circle', warning: 'alert', info: 'info' };
const TOAST_MS = 5000;
const TOAST_MAX = 3;

function toast(msg, type = 'info') {
  const box = $('toastContainer');
  while (box.children.length >= TOAST_MAX) box.firstElementChild.remove();
  const el = document.createElement('div');
  el.className = `toast toast-${type}`;
  el.setAttribute('role', type === 'error' ? 'alert' : 'status');
  el.innerHTML = `${icon(TOAST_ICONS[type] || 'info')}<span class="toast-msg">${esc(msg)}</span>
    <button type="button" class="icon-btn icon-btn-sm" data-action="toast-close" aria-label="Cerrar aviso">${icon('close')}</button>`;
  box.appendChild(el);
  // Los errores se quedan hasta que se cierran.
  if (type !== 'error') setTimeout(() => el.remove(), TOAST_MS);
}

registerActions({ 'toast-close': el => el.closest('.toast').remove() });


// ── Botones ocupados ──

function setBusy(btn, busy) {
  if (!btn) return;
  if (busy && !btn.busyIcon) {
    const svg = btn.querySelector('svg');
    const spinner = document.createElement('span');
    spinner.className = 'spinner';
    if (svg) svg.replaceWith(spinner); else btn.prepend(spinner);
    btn.busyIcon = svg || true;
  } else if (!busy && btn.busyIcon) {
    const spinner = btn.querySelector('.spinner');
    if (btn.busyIcon === true) spinner?.remove(); else spinner?.replaceWith(btn.busyIcon);
    btn.busyIcon = null;
  }
  btn.disabled = busy;
}
