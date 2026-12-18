'use strict';

// Sprite SVG único: icon('play') devuelve el marcado; en HTML estático se usa <use href="#i-play">.
// Retícula de 16 px, trazo de 1.5 px y currentColor (los estilos comunes están en .icon).

const ICON_SHAPES = {
  // Frameworks
  nextjs: '<circle cx="8" cy="8" r="6.5"/><path d="M5.8 11V5.2l5 6.6M10.3 5.2v3.6"/>',
  fastapi: '<circle cx="8" cy="8" r="6.5"/><path d="M8.9 4L5.8 8.6h2.5L7 12.1l3.3-4.8H7.8z"/>',
  flask: '<path d="M6 1.75h4M6.7 1.75V6.3L2.9 12.7a1 1 0 00.86 1.55h8.48a1 1 0 00.86-1.55L9.3 6.3V1.75M4.6 10h6.8"/>',
  django: '<rect x="1.75" y="1.75" width="12.5" height="12.5" rx="3"/><path d="M9.8 4.3v6.6a2 2 0 01-2 2h-.6M9.8 10.4H8a2.1 2.1 0 010-4.2h1.8"/>',
  generic: '<rect x="1.75" y="2.75" width="12.5" height="4.5" rx="1.25"/><rect x="1.75" y="8.75" width="12.5" height="4.5" rx="1.25"/><path d="M4.5 5h.01M4.5 11h.01"/>',

  // Navegación
  satellite: '<circle cx="8" cy="8" r="2.5"/><path d="M12.6 3.4c1.2 1.2-.1 4.4-3 7.3s-6.1 4.2-7.3 3c-1.2-1.2.1-4.4 3-7.3s6.1-4.2 7.3-3z"/>',
  grid: '<rect x="2" y="2" width="5" height="5" rx="1.25"/><rect x="9" y="2" width="5" height="5" rx="1.25"/><rect x="2" y="9" width="5" height="5" rx="1.25"/><rect x="9" y="9" width="5" height="5" rx="1.25"/>',
  database: '<ellipse cx="8" cy="3.75" rx="5.5" ry="2"/><path d="M2.5 3.75v8.5c0 1.1 2.46 2 5.5 2s5.5-.9 5.5-2v-8.5M2.5 8c0 1.1 2.46 2 5.5 2s5.5-.9 5.5-2"/>',
  terminal: '<rect x="1.75" y="2.5" width="12.5" height="11" rx="1.5"/><path d="M4.5 6l2.25 2-2.25 2M8.5 10.25h3"/>',
  menu: '<path d="M2.5 4.5h11M2.5 8h11M2.5 11.5h11"/>',
  user: '<circle cx="8" cy="5.25" r="2.75"/><path d="M2.5 14c0-3 2.46-4.75 5.5-4.75S13.5 11 13.5 14"/>',
  logout: '<path d="M10 2h2.5A1.5 1.5 0 0114 3.5v9a1.5 1.5 0 01-1.5 1.5H10M6.5 11l3-3-3-3M9.5 8H2"/>',
  external: '<path d="M6.5 3H3v10h10V9.5M9.5 2.5h4v4M13.5 2.5L7.5 8.5"/>',
  chevron: '<path d="M6 3.5L10.5 8 6 12.5"/>',

  // Acciones
  play: '<path d="M4.75 2.9v10.2L12.9 8z" fill="currentColor"/>',
  stop: '<rect x="3.75" y="3.75" width="8.5" height="8.5" rx="1.25" fill="currentColor"/>',
  restart: '<path d="M13.25 8a5.25 5.25 0 11-1.6-3.77M13.25 2v3h-3"/>',
  refresh: '<path d="M2.75 8a5.25 5.25 0 019-3.7l1.5 1.4M13.25 2.5v3.2H10M13.25 8a5.25 5.25 0 01-9 3.7l-1.5-1.4M2.75 13.5v-3.2H6"/>',
  download: '<path d="M8 2v8M4.75 7L8 10.25 11.25 7M2.5 13.5h11"/>',
  plus: '<path d="M8 3v10M3 8h10"/>',
  close: '<path d="M3.5 3.5l9 9M12.5 3.5l-9 9"/>',
  search: '<circle cx="7" cy="7" r="4.25"/><path d="M10.2 10.2L13.5 13.5"/>',
  edit: '<path d="M10.5 2.75l2.75 2.75L5.5 13.25H2.75V10.5z"/>',
  rename: '<path d="M2 5h7M2 11h4.5M12 2.75v10.5M10.25 2.75h3.5M10.25 13.25h3.5"/>',
  trash: '<path d="M2.5 4.25h11M6.25 4.25V2.5h3.5v1.75M4 4.25l.7 9.25h6.6l.7-9.25"/>',
  undo: '<path d="M5.5 3L2.5 6l3 3M2.5 6h6.75a3.75 3.75 0 010 7.5H6"/>',
  key: '<circle cx="5.25" cy="10.75" r="3"/><path d="M7.4 8.6l5.85-5.85M10.75 5.25l1.75 1.75M9 7l1.5 1.5"/>',
  eye: '<path d="M1.5 8S4 3.5 8 3.5 14.5 8 14.5 8 12 12.5 8 12.5 1.5 8 1.5 8z"/><circle cx="8" cy="8" r="2"/>',
  'eye-off': '<path d="M2.5 2.5l11 11M6.3 3.8A6.4 6.4 0 018 3.5c4 0 6.5 4.5 6.5 4.5a11 11 0 01-1.9 2.4M10.4 11.9a6 6 0 01-2.4.6C4 12.5 1.5 8 1.5 8a11 11 0 012.7-3.1M6.6 6.6a2 2 0 002.8 2.8"/>',
  history: '<path d="M2.6 9.2A5.5 5.5 0 102.9 6M2.25 3v3h3M8 5v3.25l2.25 1.25"/>',
  file: '<path d="M3.5 1.75h5.75L12.5 5v9.25h-9zM9 1.75V5.25h3.5"/>',
  code: '<path d="M5.25 4L1.5 8l3.75 4M10.75 4l3.75 4-3.75 4"/>',
  lock: '<rect x="3" y="7" width="10" height="7" rx="1.5"/><path d="M5.25 7V5a2.75 2.75 0 015.5 0v2"/>',

  // Estado
  check: '<path d="M3 8.5l3.25 3.25L13 4.75"/>',
  info: '<circle cx="8" cy="8" r="6.25"/><path d="M8 7.25v3.75M8 5h.01"/>',
  alert: '<path d="M8 2.25L1.75 13.25h12.5zM8 6.5v3M8 11.4h.01"/>',
  'x-circle': '<circle cx="8" cy="8" r="6.25"/><path d="M5.9 5.9l4.2 4.2M10.1 5.9l-4.2 4.2"/>',
};

function icon(name, size = 16) {
  const id = ICON_SHAPES[name] ? name : 'generic';
  return `<svg class="icon" width="${size}" height="${size}" aria-hidden="true"><use href="#i-${id}"/></svg>`;
}

document.body.insertAdjacentHTML('afterbegin',
  `<svg width="0" height="0" style="position:absolute" aria-hidden="true">${Object.entries(ICON_SHAPES)
    .map(([id, shape]) => `<symbol id="i-${id}" viewBox="0 0 16 16">${shape}</symbol>`).join('')}</svg>`);
