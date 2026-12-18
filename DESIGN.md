# Satellite — Sistema de diseño

> Lenguaje visual de la fase 5 de [docs/REDESIGN.md](docs/REDESIGN.md) (revisión 3). Toda la paleta sale de los colores que Satellite ya usaba (`--navy`, `--blue`, `--light-blue`, `--pale-blue`, `--slate`, `--gray`, `--bg`, `--border-md`, `--border-hi`, `--green`, `--amber`, `--red`, `--cyan`, `#B83232`, `#1A8055`): se invierten los papeles para un lienzo oscuro y lo que faltaba se deriva por mezcla u opacidad de esos mismos colores. La implementación vive en `public/css/tokens.css` (ver [Mapeo a tokens.css](#mapeo-a-tokenscss)).

## Overview

Satellite es una sala de control con la luz baja. Cada pantalla se apoya en `{colors.canvas}` (#040C19), un casi-negro teñido con el navy de siempre, y casi nada sobre él tiene color salvo lo que está pasando: el estado de cada servicio, el nivel de cada línea de log, un incidente abierto. El texto es `{colors.ink}` (#F0F4FA), el antiguo fondo de página convertido en tinta fría, nunca blanco puro; la única acción principal de cada vista es una píldora de ese mismo tono con texto navy, de modo que la interfaz se retira y el operador ve primero qué está verde, qué está ámbar y qué se cayó.

Es una herramienta densa, no una portada. Inter hace todo el trabajo funcional entre 12 y 20px; una mono self-hosted carga logs, tracebacks, rutas, PIDs, SHAs y el editor SQL. Solo tres lugares hablan en voz alta, con Instrument Serif: el login, el título del proyecto y los estados vacíos. El color llega en dos formas: como señal (puntos, píldoras y etiquetas de nivel, siempre acompañados de texto o icono) y, una sola vez por pantalla como mucho, como atmósfera: un aura de navy y azul detrás del encabezado del proyecto y detrás del formulario de login.

El producto es un shell: barra superior, sidebar con Proyectos / Incidentes / SQL, y un panel sobre el lienzo donde viven las tarjetas de proyecto, el detalle con pestañas, el asistente y el visor de logs.

**Características clave:**
- Lienzo casi negro teñido de navy; tinta marfil fría (#F0F4FA) en lugar de blanco
- Una sola píldora `{colors.primary}` por vista para la acción principal
- Los estados de servicio y los niveles de log aportan casi todo el color cromático
- Profundidad con luz y superficies escalonadas de navy, nunca con sombras
- Bordes como hairlines translúcidos de `--gray`, nunca grises sólidos
- Tags diminutos: 20px de alto, tinte al 14 %, texto en su tinta de estado
- Inter para la UI, Instrument Serif solo para display, mono para todo lo que es máquina
- El estado jamás se comunica solo con color: siempre etiqueta o icono SVG

## Colors

### Brand & Accent
- **Ivory Ink / Primary** (`{colors.primary}` #F0F4FA): la píldora de la acción principal (Iniciar proyecto, Guardar, Siguiente, Entrar) y el indicador del sidebar activo.
- **Navy Label** (`{colors.on-primary}` #0E254E): texto e iconos sobre `{colors.primary}` (13.7:1).
- **Signal Blue** (`{colors.accent}` #4F8FD9): anillo de foco, enlaces, pestaña activa, paso actual del asistente, selección de texto (al 30 %). 5.8:1 sobre canvas.
- **Pale Blue** (`{colors.accent-soft}` #DCEBFA): texto sobre `{colors.surface-selected}` (tag "adoptado", fila seleccionada).
- **Brand Blue** (`{colors.blue}` #1D559A): solo dentro del aura y como relleno de selección del editor SQL. Nunca texto ni borde (2.6:1).
- **Navy** (`{colors.navy}` #0E254E): núcleo del aura, `{colors.surface-selected}`, `{colors.on-primary}`.

### Surface
- **Canvas** (`{colors.canvas}` #040C19, navy al 32 % sobre negro): página, top-nav, panel principal, visor de logs.
- **Surface** (`{colors.surface}` #071225, navy al 48 %): tarjetas de proyecto, sidebar, tablas, checklist.
- **Surface Raised** (`{colors.surface-raised}` #091833, navy al 66 %): modal, menús, toasts, inputs, banner de transacción.
- **Surface Selected** (`{colors.surface-selected}` #0E254E, navy tal cual): fila de servicio o de log seleccionada, tag "adoptado".
- **Surface Hover** (`{colors.surface-hover}` rgba(223,225,231,.05)): hover de filas, items del sidebar, icon-buttons.
- **Surface Active** (`{colors.surface-active}` rgba(223,225,231,.10)): item activo del sidebar.
- **Scrim** (`{colors.scrim}` rgba(4,12,25,.72), canvas al 72 %): detrás de modales.
- **Hairline Soft** (`{colors.hairline-soft}` `--gray` al 8 %): separadores entre filas de servicio, filas de tabla, reglas de log.
- **Hairline** (`{colors.hairline}` `--gray` al 12 %): contorno de tarjetas, inputs, botones ghost.
- **Hairline Strong** (`{colors.hairline-strong}` `--gray` al 20 %): modal, menús, toasts, input en hover.

### Text
- **Ink** (`{colors.ink}` #F0F4FA, antes `--bg`): títulos, nombres de servicio, valores, mensajes warn/error/fatal. 17.7:1.
- **Ink Bright** (`{colors.ink-bright}` #FFFFFF): solo display serif y cifras grandes del encabezado del proyecto, y texto sobre rellenos sólidos de estado.
- **Ink Soft** (`{colors.ink-soft}` #C3CEDF, antes `--border-md`): texto secundario, cuerpo de ayudas, mensajes de log `info`. 12.3:1.
- **Ink Muted** (`{colors.ink-muted}` #9AB0CB, antes `--border-hi`): metadatos (puerto, uptime, latencia), etiquetas de campo, items inactivos del sidebar, categoría `http`, etiqueta y mensajes `debug`, hora de los logs, rótulos overline, placeholder, números de línea del gutter, comentarios SQL y `NULL`. 8.8:1.
- **Ink Faint** (`{colors.ink-faint}` #64748B, `--slate`): **solo** controles deshabilitados, bordes punteados (no soportado, incidente ignorado), iconos decorativos y puntos de estado (`stopped`). 4.1:1: **nunca** para texto que haya que leer.

### Semantic (bases)
Las cuatro bases conservan su valor de siempre y se usan para puntos, bordes y tintes; para texto se usa su versión `-ink`.

| Base | Valor | Tinte (`-tint`, 14 %) | Línea (`-line`, 28 %) | Tinta (`-ink`, base 75 % + `{colors.ink}` 25 %) |
|---|---|---|---|---|
| `{colors.green}` | #22A06B | rgba(34,160,107,.14) | rgba(34,160,107,.28) | `{colors.green-ink}` #56B58F (7.8:1) |
| `{colors.amber}` | #D99A24 | rgba(217,154,36,.14) | rgba(217,154,36,.28) | `{colors.amber-ink}` #DFB15A (9.9:1) |
| `{colors.red}` | #D64545 | rgba(214,69,69,.14) | rgba(214,69,69,.28) | `{colors.red-ink}` #DD7172 (6.2:1) |
| `{colors.cyan}` | #2F9BC1 | rgba(47,155,193,.14) | rgba(47,155,193,.28) | `{colors.cyan-ink}` #5FB1CF (8.1:1) |
| `{colors.accent}` | #4F8FD9 | rgba(79,143,217,.14) | rgba(79,143,217,.28) | — (ya es 5.8:1) |

Las tintas pasan AA también sobre su propio tinte en canvas, surface y surface-raised (5.0:1 la más baja, `{colors.red-ink}` sobre raised). Todo tinte con texto en píldoras, tags y contadores se compone sobre una base opaca `{colors.surface}`, para que el contraste no baje cuando la fila está en hover o seleccionada (sin ella, `{colors.red-ink}` caería a 4.4:1). El `{colors.red}` base da 4.48:1 sobre canvas: por eso nunca es texto.

**Rellenos sólidos** (los dos únicos, ambos hex que ya existían):
- **Red Ink Strong** (`{colors.red-ink-strong}` #B83232) con `{colors.on-strong}` #FFFFFF (5.9:1): botón de peligro ya confirmado y badge `fatal`.
- **Green Strong** (`{colors.green-strong}` #1A8055) con `{colors.on-strong}` (4.9:1): "Confirmar" de la transacción SQL pendiente.

### Service States
| Token | Valor | Origen | Señal no cromática |
|---|---|---|---|
| `{colors.state-preparing}` | #4F8FD9 | `--light-blue` | etiqueta "Preparando" + punto hueco |
| `{colors.state-starting}` | #2F9BC1 | `--cyan` | etiqueta "Iniciando" + punto con pulso |
| `{colors.state-running}` | #22A06B | `--green` | etiqueta "En ejecución" + punto sólido |
| `{colors.state-degraded}` | #D99A24 | `--amber` | etiqueta "Degradado" + icono `alert` |
| `{colors.state-crashed}` | #D64545 | `--red` | etiqueta "Caído" + icono `x-circle` |
| `{colors.state-stopping}` | #AAB4C3 | `--slate` 50 % + `{colors.ink}` 50 % | etiqueta "Deteniendo" + punto con pulso |
| `{colors.state-stopped}` | #64748B | `--slate` | etiqueta "Detenido" + punto hueco |

Starting es cyan (no ámbar como en la UI anterior) para que el ámbar signifique solo "algo no está bien" (degraded, warn, preflight `warn`).

**Marcas de servicio** (no son estados de la máquina, se muestran junto a la píldora):
- **Adoptado** (`tag-adopted`): relleno `{colors.surface-selected}`, texto `{colors.accent-soft}`, borde 1px punteado `{colors.accent}` al 40 %, icono `link`, texto "adoptado · sin logs".
- **No soportado** (`tag-unsupported`): sin relleno, borde 1px punteado `{colors.ink-faint}`, texto `{colors.ink-muted}`, icono `slash`.

### Log Levels
| Nivel | Etiqueta | Mensaje | Fondo de fila |
|---|---|---|---|
| `debug` | `{colors.log-debug}` = `{colors.ink-muted}` | `{colors.ink-muted}` | — |
| `info` | `{colors.log-info}` = `{colors.cyan-ink}` | `{colors.ink-soft}` | — |
| `warn` | `{colors.log-warn}` = `{colors.amber-ink}` | `{colors.ink}` | — |
| `error` | `{colors.log-error}` = `{colors.red-ink}` | `{colors.ink}` | `{colors.log-error-row}` rgba(214,69,69,.06) |
| `fatal` | badge `{colors.red-ink-strong}` + `{colors.on-strong}` | `{colors.ink}` | `{colors.log-error-row}` |
| categoría `http` | método y ruta en `{colors.log-http}` = `{colors.ink-muted}` | status coloreado por nivel (2xx/3xx `{colors.ink-muted}`, 4xx `{colors.amber-ink}`, 5xx `{colors.red-ink}`) | — |
| marcador `log.gap` | `{colors.amber-ink}` | `{colors.ink-muted}` | rayado de `{colors.amber-tint}` |

### Aura
Una luz, no un degradado decorativo: `radial-gradient(60% 80% at 15% 0%, rgba(29,85,154,.35), rgba(14,37,78,.50) 40%, transparent 72%)` (`{colors.blue}` hacia `{colors.navy}` hacia canvas). Se usa **solo** en dos lugares: detrás del encabezado del detalle de proyecto y detrás de la tarjeta de login. Ningún botón lleva degradado.

## Typography

### Font Family
Todas las fuentes son libres, se instalan por npm y Express las sirve desde `/vendor`; ninguna petición sale a un CDN.

| Rol | Familia | Paquete npm | Ruta servida | Pesos |
|---|---|---|---|---|
| UI | Inter | `@fontsource/inter` | `/vendor/inter/` | 400, 500, 600 |
| Display | Instrument Serif | `@fontsource/instrument-serif` | `/vendor/instrument-serif/` | 400 (y 400 italic) |
| Mono | JetBrains Mono | `@fontsource/jetbrains-mono` | `/vendor/jetbrains-mono/` | 400, 500 |

Pilas: `{typography.font-sans}` `'Inter', system-ui, 'Segoe UI', sans-serif` · `{typography.font-display}` `'Instrument Serif', Georgia, serif` · `{typography.font-mono}` `'JetBrains Mono', 'Cascadia Code', Consolas, monospace`. Las cifras de métricas (puerto, latencia, uptime, reinicios, conteos) usan `font-variant-numeric: tabular-nums`.

### Hierarchy

| Token | Familia | Size | Weight | Line Height | Letter Spacing | Use |
|---|---|---|---|---|---|---|
| `{typography.display-lg}` | Display | 44px | 400 | 48px | -0.88px | Título del login |
| `{typography.display}` | Display | 32px | 400 | 36px | -0.48px | Título del proyecto, estados vacíos |
| `{typography.heading-lg}` | Sans | 24px | 600 | 32px | -0.36px | Título de vista ("Proyectos", "Incidentes", "SQL") |
| `{typography.heading}` | Sans | 18px | 600 | 24px | -0.18px | Título de modal, paso del asistente, sección de Configuración |
| `{typography.title}` | Sans | 16px | 600 | 24px | -0.08px | Nombre de proyecto en tarjeta, título de incidente |
| `{typography.body}` | Sans | 14px | 400 | 20px | 0 | Texto corrido, ayudas, detalle de checklist |
| `{typography.body-strong}` | Sans | 14px | 500 | 20px | 0 | Key del servicio, valores de métricas |
| `{typography.button}` | Sans | 14px | 500 | 20px | 0 | Botones de 36px |
| `{typography.button-sm}` | Sans | 13px | 500 | 16px | 0 | Botones de 28px, pestañas |
| `{typography.nav}` | Sans | 14px | 500 | 20px | 0 | Items del sidebar y de la top-nav |
| `{typography.label}` | Sans | 13px | 500 | 16px | 0 | Etiquetas de campo, encabezados de columna |
| `{typography.caption}` | Sans | 12px | 400 | 16px | 0 | Metadatos (rol, uptime, first/last seen), hint de campo |
| `{typography.tag}` | Sans | 12px | 500 | 16px | 0.12px | state-pill, tags, contadores |
| `{typography.overline}` | Sans | 11px | 600 | 16px | 0.66px | Rótulos en mayúsculas de grupo del sidebar y de tabla (único tamaño bajo 12px) |
| `{typography.mono}` | Mono | 13px | 400 | 20px | 0 | Logs, tracebacks, editor SQL, salida de tareas |
| `{typography.mono-sm}` | Mono | 12px | 400 | 16px | 0 | Puertos, PIDs, SHAs, rutas en filas y tags |
| `{typography.mono-strong}` | Mono | 13px | 500 | 20px | 0 | Etiqueta de nivel de log, nombre de excepción |

### Principles
La serif es siempre 400, grande y ajustada, y nunca aparece en un control: si se puede hacer clic, es Inter 500. El salto de jerarquía es deliberado: de 32–44px de display se baja directo a 12–24px funcionales. El texto corrido usa `{colors.ink-soft}`; los metadatos, `{colors.ink-muted}`. Todo lo que copia o lee una máquina (ruta, PID, SHA, comando, puerto, traceback, SQL) va en mono, para que se distinga de la prosa a simple vista.

## Layout

### Spacing System
- **Tokens**: `{spacing.xxs}` 4px · `{spacing.xs}` 8px · `{spacing.sm}` 12px · `{spacing.md}` 16px · `{spacing.lg}` 20px · `{spacing.xl}` 24px · `{spacing.xxl}` 32px · `{spacing.section}` 48px.
- Ritmo de 8px con medios pasos de 4px para la densidad: fila de servicio 12px por 20px (10px por 20px a dos líneas), fila de log 2px por 12px, tarjeta 20px, modal 24px, gap entre tarjetas 16px, separación entre bloques del panel 32px, y 48px solo arriba de los estados vacíos.

### Product Shell
```
┌───────────────────────────── top-nav 56px ──────────────────────────────┐
├── app-sidebar 232px ──┬──────────────── panel (canvas) ─────────────────┤
│ Proyectos             │ encabezado de vista (aura solo en detalle)      │
│ Incidentes   (badge)  │ contenido: grid de project-card / pestañas      │
│ SQL                   │ max-width 1440px, padding 24px 32px             │
│ ── proyectos ──       │                                                 │
│ · proyecto A (punto)  │                                                 │
└───────────────────────┴─────────────────────────────────────────────────┘
```
- Sidebar sobre `{colors.surface}` con hairline derecho; el panel sobre `{colors.canvas}`.
- Vista Proyectos: grid de tarjetas con `minmax(560px, 1fr)` (una o dos columnas); cada tarjeta lista sus servicios en filas, no en sub-tarjetas.
- Detalle: encabezado con aura, pestañas debajo; Logs ocupa todo el alto disponible (`100vh` menos nav, encabezado y pestañas).
- Asistente: columna de 720px centrada con wizard-steps arriba.
- SQL: esquema 264px a la izquierda, editor y resultados a la derecha.

### Whitespace Philosophy
El aire está entre bloques, no dentro de ellos. Las filas de servicio y de log son compactas para que un proyecto de cinco servicios o cien líneas de log quepan sin scroll; la separación entre tarjetas y secciones es lo que da calma.

### Responsive Strategy

#### Breakpoints
| Name | Width | Key Changes |
|---|---|---|
| Wide | ≥ 1440px | Panel a 1440px centrado, grid de proyectos a dos columnas |
| Desktop | 1200–1439px | Panel fluido, sidebar 232px, una o dos columnas según el ancho |
| Compact | 960–1199px | Sidebar colapsa a riel de 64px (solo iconos con tooltip), una columna; la fila de servicio oculta uptime |
| Narrow | < 960px | Sidebar como drawer sobre scrim; fila de servicio en dos líneas; SQL apila esquema sobre editor. Soportado, no optimizado |

#### Touch Targets
Satellite se usa con ratón y teclado. Botones de 36px (28px en filas densas), icon-buttons de 32px (28px en filas), items del sidebar de 36px. El área de clic nunca baja de 24 × 24px.

#### Collapsing Strategy
Las métricas de la fila de servicio se ocultan en este orden: uptime, latencia, reinicios. Puerto y estado nunca se ocultan. Las pestañas del detalle hacen scroll horizontal antes de partirse.

## Elevation & Depth

| Level | Treatment | Use |
|---|---|---|
| 0 | `{colors.canvas}` plano | Página, top-nav, panel, visor de logs |
| 1 | `{colors.surface}`, sin sombra | Sidebar, project-card, incident-card, tablas |
| 2 | 1px `{colors.hairline}` | Contorno de tarjetas, inputs, botones ghost |
| 3 | `{colors.surface-raised}` + 1px `{colors.hairline-strong}` | Modal, menús, toasts, tooltips |
| 4 | `{colors.scrim}` | Detrás del modal y del drawer del sidebar |
| 5 | `{colors.aura}` | Encabezado del proyecto y login (únicamente) |

### Decorative Depth
La profundidad viene de la luz y del escalón de navy, no de sombras: cada nivel es el navy un poco más presente (32 → 48 → 66 → 100 %). Los menús y el modal pueden usar `backdrop-filter: blur(12px)` sobre `{colors.surface-raised}` al 92 %. El único "brillo" permitido además del aura es el halo del punto de estado en `starting` y `stopping` (pulso de opacidad, 1.6s), que se desactiva con `prefers-reduced-motion`.

### Focus
Todo control enfocable muestra `outline: 2px solid {colors.accent}` con `outline-offset: 2px` en `:focus-visible`. Sobre `{colors.primary}` el offset deja ver el canvas entre píldora y anillo. Nunca `outline: none` sin reemplazo.

## Shapes

### Border Radius Scale

| Token | Value | Use |
|---|---|---|
| `{rounded.none}` | 0px | Filas de log, filas de tabla, celdas de resultados SQL |
| `{rounded.xs}` | 4px | Etiqueta de nivel de log, `kbd`, resaltado de texto |
| `{rounded.sm}` | 6px | Tags, checkbox, bloques de código inline |
| `{rounded.md}` | 8px | Inputs, selects, item del sidebar, fila de servicio en hover, traceback expandido |
| `{rounded.lg}` | 12px | project-card, incident-card, toast, banner, editor SQL, paneles |
| `{rounded.xl}` | 16px | Modal, tarjeta de login |
| `{rounded.full}` | 9999px | Botones, state-pill, toggle, contadores, icon-buttons |

Los radios bajan conforme sube la densidad: lo que se lee en bloque (logs, tablas) es recto; lo que se agarra (botones, píldoras) es redondo.

### Iconography
Un único sprite SVG (`public/js/icons.js`): un icono por framework (`nextjs`, `node`, `fastapi`, `flask`, `django`) más `generic` para adaptadores sin icono, y los de UI (`play`, `stop`, `restart`, `alert`, `x-circle`, `check`, `link`, `slash`, `git-branch`, `terminal`, `database`, `chevron`, `pause`, `follow`). Trazo 1.5px, `currentColor`, 16px en filas y 20px en el sidebar. Cero emojis en el DOM.

## Components

### Navigation

**`top-nav`** — barra de 56px sobre `{colors.canvas}` con hairline inferior `{colors.hairline-soft}`. Izquierda: marca (icono 24px en `{colors.ink}` y "Satellite" en `{typography.title}`). Derecha: indicador de conexión WebSocket (punto + "Conectado" / "Reconectando…" en `{typography.caption}`, `{colors.green-ink}` o `{colors.amber-ink}`), usuario y `icon-button` de salir.

**`app-sidebar`** — 232px, `{colors.surface}`, hairline derecho `{colors.hairline-soft}`, padding 12px. Grupo principal (Proyectos, Incidentes, SQL) y debajo un `{typography.overline}` "PROYECTOS" en `{colors.ink-muted}` con la lista de proyectos, cada uno con el punto de su estado derivado.

**`sidebar-item`** — 36px de alto, padding 0 12px, `{rounded.md}`, icono 20px + `{typography.nav}` en `{colors.ink-muted}`. Hover: `{colors.surface-hover}` y texto `{colors.ink}`. Contador opcional a la derecha (píldora de 20px, `{typography.tag}`; en Incidentes usa `{colors.red-tint}` y `{colors.red-ink}` cuando hay abiertos).

**`sidebar-item-active`** — fondo `{colors.surface-active}`, texto `{colors.ink}`, y una barra de 3px por 16px en `{colors.primary}` pegada al borde izquierdo con `{rounded.full}`. `aria-current="page"`.

### Cards & Containers

**`project-card`** — `{colors.surface}`, 1px `{colors.hairline}`, `{rounded.lg}`, sin sombra. Cabecera de 56px (padding 16px 20px): nombre en `{typography.title}`, state-pill del estado derivado, y a la derecha `button-primary` de 28px ("Iniciar" o "Detener" según el estado) más `icon-button` de menú. Debajo, N `service-row` separados por `{colors.hairline-soft}`. Pie opcional de 36px con la rama git y el último "Actualizar" en `{typography.caption}`. Hover de la tarjeta: borde a `{colors.hairline-strong}`; el clic en el nombre abre el detalle.

**`service-row`** — grid de 44px de alto mínimo, padding 12px 20px, columnas: icono del framework (20px, `{colors.ink-soft}`) · key en `{typography.body-strong}` `{colors.ink}` y rol en `{typography.caption}` `{colors.ink-muted}` (disposición en la regla de abajo) · `state-pill` · puerto `:4551` en `{typography.mono-sm}` · latencia `38 ms` · uptime `2h 14m` · reinicios (icono `restart` + `3`) (en `{colors.amber-ink}` si > 0) · acciones (icon-buttons de 28px, visibles en hover o foco). Métricas en `{colors.ink-muted}` con `tabular-nums`; un guion `—` cuando no aplica. Hover: `{colors.surface-hover}`. Seleccionada: `{colors.surface-selected}`. Si el servicio está adoptado o no soportado, el tag correspondiente va junto a la píldora. El motivo de un `crashed` ("puerto ocupado por PID 9312 (node.exe)") se muestra en una línea adicional a todo el ancho en `{typography.caption}` `{colors.red-ink}`, y la fila crece lo necesario.

> **Regla key/rol:** si key + 8px + rol caben completos en su columna, van en línea y la fila mide 44px. Si no caben, el rol pasa debajo de la key y la fila usa `min-height: 56px` con padding 10px 20px (20px de key + 16px de rol + 20px de padding). El rol nunca se trunca para forzar una sola línea; la key solo se trunca con elipsis si no cabe ni estando sola en su línea, y entonces muestra el valor completo en `title`. La decisión es por fila y las demás columnas quedan centradas en vertical.

**`incident-card`** — `{colors.surface}`, 1px `{colors.hairline}`, `{rounded.lg}`, padding 16px 20px, borde izquierdo de 3px en `{colors.red}` si está `open`, punteado en `{colors.ink-faint}` si `ignored`, `{colors.green}` si `resolved`. Línea 1: tipo de excepción en `{typography.mono-strong}` `{colors.ink}` y contador `×128` (píldora `{colors.red-tint}`/`{colors.red-ink}`). Línea 2: mensaje normalizado en `{typography.mono}` `{colors.ink-soft}`, una línea con elipsis. Línea 3: servicio, "primera vez" y "última vez" en `{typography.caption}` `{colors.ink-muted}`. Acciones: `button-ghost` 28px "Resolver" e "Ignorar"; "Ver traceback" expande un bloque de log-viewer.

**`git-preview`** — una sección por repo (monorepo = una; repos separados = varias en la misma vista, mismo `batch_id`). Cabecera: icono `git-branch`, ruta del repo en `{typography.mono-sm}`, `rama · HEAD abc1234 → def5678` con SHAs en mono, y los servicios afectados como tags. Cuerpo en dos columnas: commits (`{typography.mono-sm}` SHA en `{colors.ink-muted}` + mensaje en `{typography.body}`) y archivos (letra de estado `M/A/D/R` en `{colors.amber-ink}`/`{colors.green-ink}`/`{colors.red-ink}`/`{colors.cyan-ink}` + ruta en mono). **Blockers** (cambios trackeados sin commit, rama divergente): banner `{colors.red-tint}`, borde `{colors.red-line}`, icono `x-circle`, texto `{colors.ink}`; deshabilita "Aplicar". **Deps cambiadas** (`package.json`, `requirements.txt`…): banner `{colors.amber-tint}` con icono `alert` y "se reinstalarán dependencias". Archivos sin versionar: nota en `{colors.ink-muted}`, no bloquean.

**`task-progress`** — tarjeta `{colors.surface}`, `{rounded.lg}`. Lista vertical de pasos de 32px: icono de estado (punto hueco pendiente, spinner en `{colors.accent}` en curso, `check` en `{colors.green-ink}`, `x-circle` en `{colors.red-ink}`) + nombre en `{typography.body}` + duración en `{typography.caption}`. El paso en curso despliega su salida en vivo en un bloque de log-viewer de máx. 240px con follow automático. Barra de 2px en `{colors.accent}` arriba de la tarjeta que avanza `step/steps`.

**`checklist-item`** — fila de 40px mínimo, padding 10px 16px, separada por `{colors.hairline-soft}`. Icono 16px: `check` en `{colors.green-ink}` (ok), `alert` en `{colors.amber-ink}` (warn), `x-circle` en `{colors.red-ink}` (fail), siempre con texto oculto para lector ("Correcto", "Advertencia", "Error"). Label en `{typography.body-strong}`, servicio como tag, detalle en `{typography.caption}` `{colors.ink-muted}` (rutas en mono). Si trae `fix`, a la derecha `button-ghost` 28px con el nombre del arreglo ("Crear venv", "Instalar waitress"); al pulsarlo se convierte en un task-progress en línea. Las filas `fail` ordenan primero.

**`empty-state`** — centrado, 48px de aire arriba. Icono decorativo de 32px en `{colors.ink-faint}` (`aria-hidden`), título en `{typography.display}` `{colors.ink-bright}` ("Aún no hay proyectos", "Sin incidentes abiertos"), una línea de `{typography.body}` `{colors.ink-soft}` y, si hay acción, un único `button-primary`.

### Buttons

**`button-primary`** — la única acción principal visible por vista o tarjeta: `{colors.primary}` fill, `{colors.on-primary}` label en `{typography.button}`, 36px, padding 0 16px, `{rounded.full}`, icono opcional de 16px. Hover: fill `{colors.ink-bright}`. Active: fill `{colors.ink-soft}`. Focus: anillo `{colors.accent}`. Disabled: fill rgba(240,244,250,.24), label `{colors.canvas}` al 60 %, `cursor: not-allowed`. Cargando: spinner 14px en `{colors.on-primary}` reemplaza el icono y el label se mantiene. Variante `-sm` de 28px con `{typography.button-sm}` para la cabecera de project-card.

**`button-ghost`** — acciones secundarias (Cancelar, Reiniciar, Ver logs, Resolver): transparente, 1px `{colors.hairline}`, label `{colors.ink}` en `{typography.button}`, 36px (o 28px), `{rounded.full}`. Hover: `{colors.surface-hover}` y borde `{colors.hairline-strong}`. Disabled: label `{colors.ink-faint}`, borde `{colors.hairline-soft}`.

**`button-danger`** — Detener, Terminar proceso ajeno, Descartar transacción, Eliminar proyecto. En reposo es un ghost con label `{colors.red-ink}` y borde `{colors.red-line}`; hover: fill `{colors.red-tint}`. **Nunca actúa en un clic**: abre el `modal-confirm`, cuyo botón final es la variante `button-danger-solid`: fill `{colors.red-ink-strong}`, label `{colors.on-strong}`, hover: mismo fill con borde 1px `{colors.red-ink}` (blanco sobre `{colors.red}` da 4.4:1, no pasa AA). Para "Terminar proceso ajeno" el modal muestra PID, nombre y línea de comandos en mono y exige escribir el PID para habilitar el botón.

**`button-confirm`** — solo en el banner de transacción SQL: fill `{colors.green-strong}`, label `{colors.on-strong}`, 32px, `{rounded.full}`; hover: fill `{colors.green}` con label `{colors.on-primary}`.

**`icon-button`** — 32px (28px en filas), circular, transparente, icono 16px en `{colors.ink-muted}`. Hover: `{colors.surface-hover}` e icono `{colors.ink}`. Siempre con `aria-label` y tooltip (`{colors.surface-raised}`, `{typography.caption}`, `{rounded.sm}`, aparece a los 400ms). Variante de peligro con icono `{colors.red-ink}`.

### Tabs & Steps

**`tabs`** — Servicios, Logs, Incidentes, Git, Configuración. Fila de 40px con hairline inferior `{colors.hairline-soft}`; cada pestaña padding 0 12px, `{typography.button-sm}` en `{colors.ink-muted}`. Activa: texto `{colors.ink}` y subrayado de 2px en `{colors.accent}`. Contador opcional (Incidentes abiertos) como píldora `{colors.red-tint}`. Navegación con flechas izquierda/derecha según el patrón ARIA `tablist`.

**`wizard-steps`** — Carpeta → Detección → Preflight → Confirmar. Cuatro pasos en fila unidos por una línea de 1px `{colors.hairline}`. Cada paso: círculo de 24px con número en `{typography.tag}` + nombre en `{typography.label}`. Pendiente: borde `{colors.hairline-strong}`, texto `{colors.ink-muted}`. Actual: borde 2px `{colors.accent}`, número y nombre en `{colors.ink}`, `aria-current="step"`. Hecho: fill `{colors.accent-tint}`, icono `check` en `{colors.accent}`, nombre `{colors.ink-soft}` y clicable para volver. Con error (preflight con `fail`): icono `x-circle` en `{colors.red-ink}`. El pie del asistente lleva "Atrás" (`button-ghost`) a la izquierda y "Siguiente" o "Registrar proyecto" (`button-primary`) a la derecha.

### Status

**`state-pill`** — 22px de alto, padding 0 8px 0 6px, `{rounded.full}`, `{typography.tag}`. Punto de 6px a la izquierda y la etiqueta en español. Relleno = tinte del estado al 14 % sobre base opaca `{colors.surface}`, borde 1px = línea al 28 %, texto = tinta del estado.

| Variante | Punto | Texto | Relleno / borde | Extra |
|---|---|---|---|---|
| `state-pill-preparing` | `{colors.state-preparing}` hueco | `{colors.accent}` | `{colors.accent-tint}` / `{colors.accent-line}` | — |
| `state-pill-starting` | `{colors.state-starting}` | `{colors.cyan-ink}` | `{colors.cyan-tint}` / `{colors.cyan-line}` | pulso |
| `state-pill-running` | `{colors.state-running}` | `{colors.green-ink}` | `{colors.green-tint}` / `{colors.green-line}` | — |
| `state-pill-degraded` | icono `alert` 12px | `{colors.amber-ink}` | `{colors.amber-tint}` / `{colors.amber-line}` | — |
| `state-pill-crashed` | icono `x-circle` 12px | `{colors.red-ink}` | `{colors.red-tint}` / `{colors.red-line}` | — |
| `state-pill-stopping` | `{colors.state-stopping}` | `{colors.ink-soft}` | `{colors.hairline-soft}` / `{colors.hairline}` | pulso |
| `state-pill-stopped` | `{colors.state-stopped}` hueco | `{colors.ink-muted}` | transparente / `{colors.hairline}` | — |

El `title` de la píldora lleva el `reason` y el "desde" de la transición.

**`tag`** — 20px, padding 0 6px, `{rounded.sm}`, `{typography.tag}`; neutro con `{colors.hairline-soft}` y `{colors.ink-muted}` (rol, servicio, rama); semántico con tinte + tinta. Incluye `tag-adopted` y `tag-unsupported` (ver Colors).

**`toast`** — esquina inferior derecha, 360px, `{colors.surface-raised}`, 1px `{colors.hairline-strong}`, `{rounded.lg}`, padding 12px 16px. Barra izquierda de 3px en la base del tipo (`{colors.green}`, `{colors.red}`, `{colors.amber}`, `{colors.cyan}`) más su icono; título `{typography.body-strong}` `{colors.ink}`, detalle `{typography.caption}` `{colors.ink-soft}`. 5s (errores: hasta cerrarlo), máximo 3 apilados, `role="status"` (`role="alert"` para errores).

**`modal-confirm`** — sobre `{colors.scrim}`, 440px, `{colors.surface-raised}`, 1px `{colors.hairline-strong}`, `{rounded.xl}`, padding 24px. Título en `{typography.heading}`, consecuencia en `{typography.body}` `{colors.ink-soft}` (qué se detiene, qué dependientes quedan sin su dependencia), datos técnicos en un bloque mono. Pie: "Cancelar" (`button-ghost`, foco inicial) y la acción (`button-danger-solid` o `button-primary`). Esc cierra; el foco queda atrapado y vuelve al disparador.

### Inputs & Forms

**`service-form`** — generado desde `configSchema` del adaptador (`GET /api/adapters`): una columna de 560px máx., campos separados 16px, agrupados en secciones con `{typography.heading}`. Un adaptador nuevo no requiere CSS nuevo.

- **`input`** — 36px, padding 0 12px, `{colors.surface-raised}`, 1px `{colors.hairline}`, `{rounded.md}`, texto `{typography.body}` `{colors.ink}`, placeholder `{colors.ink-muted}`. Rutas, entry (`app:create_app()`), puertos y comandos en `{typography.mono}`. Hover: borde `{colors.hairline-strong}`. Focus: borde `{colors.accent}` + anillo de foco. Disabled: fondo transparente, texto `{colors.ink-faint}`. Error: borde `{colors.red-line}`.
- **`select`** — igual que input (también el placeholder en `{colors.ink-muted}`), con chevron 16px en `{colors.ink-muted}`; el selector de framework muestra el icono SVG del adaptador.
- **`toggle`** — pista de 32 × 18px `{rounded.full}`: apagada `{colors.hairline-strong}` con perilla `{colors.ink-muted}`; encendida `{colors.accent}` con perilla `{colors.ink-bright}`. Label a la derecha en `{typography.body}`; el estado también se anuncia con `role="switch"` y `aria-checked`.
- **`field-label`** — `{typography.label}` `{colors.ink-soft}`, 6px sobre el control; requerido con " *" en `{colors.ink-muted}`.
- **`field-help`** — `{typography.caption}` `{colors.ink-muted}`, 6px bajo el control.
- **`field-error`** — reemplaza la ayuda: icono `x-circle` 12px + `{typography.caption}` `{colors.red-ink}`, enlazado con `aria-describedby`.

**`login`** — página sola sobre `{colors.canvas}` con `{colors.aura}` detrás de la tarjeta. Tarjeta de 380px, `{colors.surface}`, 1px `{colors.hairline}`, `{rounded.xl}`, padding 32px. Marca arriba, "Satellite" en `{typography.display-lg}` `{colors.ink-bright}`, una línea en `{colors.ink-muted}`, inputs de usuario y contraseña, `button-primary` de ancho completo "Entrar". Error en un banner `{colors.red-tint}` con icono y `{colors.ink}`. Usa `css/tokens.css`; ningún `:root` propio.

### Logs & SQL

**`log-viewer`** — contenedor `{colors.canvas}` (aun dentro de una tarjeta, el log va sobre canvas), 1px `{colors.hairline}`, `{rounded.lg}`, virtualizado.
- **Barra de herramientas** (44px, `{colors.surface}`): filtros por servicio (tags con el color por servicio de la vista combinada), nivel (chips con su color + texto), categoría, búsqueda (input mono), y a la derecha el control follow/pausa.
- **`log-row`** — `{typography.mono}`, padding 2px 12px, `{rounded.none}`, columnas: hora `HH:mm:ss.SSS` en `{colors.ink-muted}` · servicio (solo en vista combinada, tag de 16px) · `log-level` · mensaje. Hover: `{colors.surface-hover}`. Seleccionada: `{colors.surface-selected}`. Las filas `error`/`fatal` llevan `{colors.log-error-row}`.
- **`log-level`** — 5 caracteres fijos (`DEBUG`, `INFO `, `WARN `, `ERROR`, `FATAL`) en `{typography.mono-strong}` con el color de la tabla Log Levels; `FATAL` como badge `{rounded.xs}` sobre `{colors.red-ink-strong}`. El texto del nivel siempre está presente: el color es redundante.
- **`log-row-http`** — atenuada: método, ruta y duración en `{colors.log-http}`; solo el status toma color (4xx `{colors.amber-ink}`, 5xx `{colors.red-ink}`).
- **`traceback`** — una entrada multilínea se muestra colapsada con su última línea (`ValueError: …`) y un chevron "+N líneas"; expandida, abre un bloque indentado 24px con borde izquierdo 2px `{colors.red-line}`, frames en `{colors.ink-soft}`, frames del proyecto (no de site-packages/node_modules) en `{colors.ink}`, rutas y números de línea en `{colors.ink-muted}`. Enter o clic alterna.
- **`log-gap`** — fila de 28px a ancho completo con rayado diagonal de `{colors.amber-tint}`, icono `alert` y "Se omitieron entradas 18 204–18 990 · Recuperar" en `{typography.caption}`; "Recuperar" es un enlace `{colors.accent}` que pide el rango por REST.
- **`follow-toggle`** — píldora de 28px: en seguimiento, icono `follow` y "En vivo" con punto `{colors.green}`; en pausa, icono `pause` y "Pausado · 312 nuevas" en `{colors.amber-ink}`. Hacer scroll hacia arriba pausa; el botón "Ir al final" retoma.

**`sql-editor`** — vista SQL con selector de servicio arriba (`select` con icono de framework y `servicio · base de datos detectada`; por defecto el servicio Python). Interruptor de modo Lectura/Escritura como control segmentado de 32px: en Escritura el segmento activo usa `{colors.red-tint}`/`{colors.red-ink}`, el borde del editor pasa a `{colors.red-line}` y aparece una nota fija con icono. Editor CodeMirror self-hosted: fondo `{colors.canvas}`, `{typography.mono}`, números de línea del gutter en `{colors.ink-muted}` y el de la línea activa en `{colors.ink}`, palabras clave `{colors.accent}`, cadenas `{colors.green-ink}`, números `{colors.amber-ink}`, comentarios `{colors.ink-muted}`, selección `{colors.blue}` al 30 %, cursor `{colors.ink}`. Ejecutar: `button-primary` (Ctrl+Enter); en Escritura se vuelve `button-danger` y confirma si hay operaciones peligrosas. Resultados en tabla `{rounded.none}`, encabezados `{typography.label}` sobre `{colors.surface}`, celdas mono, `NULL` en `{colors.ink-muted}` itálica.

**`sql-tx-banner`** — transacción de escritura pendiente: banner sobre el editor, `{colors.amber-tint}`, 1px `{colors.amber-line}`, `{rounded.lg}`, padding 12px 16px, `role="alert"`. Icono `alert` + "Transacción pendiente · 3 filas afectadas" en `{typography.body-strong}` `{colors.ink}` y cuenta atrás del TTL (90s) en `{typography.mono-sm}` `{colors.amber-ink}`. Acciones: `button-confirm` "Confirmar" y `button-danger` "Descartar". Al quedar 15s, la cuenta pasa a `{colors.red-ink}`.

## Do's and Don'ts

### Do
- Mantén todo sobre `{colors.canvas}` y deja que los estados y los logs pongan el color.
- Usa una sola píldora `{colors.primary}` por vista o tarjeta para la acción principal; el resto es ghost.
- Escribe texto con las tintas: `{colors.ink}`, `{colors.ink-soft}`, `{colors.ink-muted}` y las `-ink` de estado; las bases (`--green`, `--red`…) son para puntos, bordes y tintes.
- Acompaña cada estado con su etiqueta o su icono SVG; el color es redundante, nunca la única señal.
- Pon en mono todo lo que es máquina: rutas, PIDs, SHAs, puertos, comandos, logs, SQL.
- Dibuja bordes con hairlines translúcidos de `--gray` (`{colors.hairline-soft}` / `{colors.hairline}` / `{colors.hairline-strong}`).
- Mantén los tags diminutos: 20–22px, tinte al 14 %, texto en la tinta del estado.
- Muestra un foco visible (`{colors.accent}`, 2px, offset 2px) y haz cada flujo navegable con teclado: Tab, flechas en pestañas y listas, Enter para expandir, Esc para cerrar.
- Verifica contraste AA (4.5:1) de todo texto de log sobre `{colors.canvas}` y sobre `{colors.log-error-row}`.
- Pide confirmación explícita para detener, terminar procesos ajenos, descartar o eliminar.
- Respeta `prefers-reduced-motion: reduce`: con esa preferencia activa, los pulsos se desactivan (el punto queda fijo) y todas las transiciones bajan a ≤150ms.

### Don't
- No escribas ningún hex, `rgb()` ni `rgba()` fuera de `public/css/tokens.css`; los demás CSS solo usan `var(--…)`.
- No le des a `login.html` su propio `:root`: enlaza `css/tokens.css` como el resto.
- No uses emojis en el DOM, ni en logs renderizados ni en etiquetas: iconos del sprite SVG.
- No cargues nada desde un CDN (fuentes, CodeMirror, iconos); todo sale de `/vendor` o de `public/`.
- No uses blanco puro para texto corrido; `{colors.ink-bright}` es solo para display y rellenos sólidos.
- No uses `{colors.ink-faint}` ni `{colors.blue}` para texto que haya que leer.
- No uses las bases de estado como color de texto (`{colors.red}` sobre canvas no llega a AA).
- No pongas sombras en tarjetas ni botones; la profundidad es escalón de navy, hairline y aura.
- No pongas degradados en botones ni en texto; el aura solo va en el encabezado del proyecto y en el login.
- No uses la serif en controles, tablas, logs ni por debajo de 32px.
- No rellenes tarjetas o bandas enteras con color de estado; el estado vive en la píldora, el punto y un borde de 3px.
- No cuadres los botones: toda acción es `{rounded.full}`. Y no redondees las filas de log ni de tabla.
- No uses `{colors.red-ink-strong}` fuera del botón ya confirmado y del badge `fatal`, ni `{colors.green-strong}` fuera de "Confirmar" transacción.

## Mapeo a tokens.css

Lista exacta de variables que debe declarar `public/css/tokens.css` en la fase 5. Es la única fuente de `:root`; `css/base.css`, `css/components.css`, `css/views/*.css` y `login.html` solo la consumen (estructura de §2.1 de [docs/REDESIGN.md](docs/REDESIGN.md)). La notación `{colors.x}` de este documento corresponde a `--x`.

### Paleta base (heredada)
| Variable | Valor | Uso |
|---|---|---|
| `--navy` | `#0E254E` | Núcleo del aura, `--surface-selected`, `--on-primary` |
| `--blue` | `#1D559A` | Aura y selección del editor SQL; nunca texto |
| `--light-blue` | `#4F8FD9` | Fuente de `--accent` y `--state-preparing` |
| `--pale-blue` | `#DCEBFA` | Fuente de `--accent-soft` |
| `--slate` | `#64748B` | Fuente de `--ink-faint` y `--state-stopped` |
| `--gray` | `#DFE1E7` | Fuente de hairlines y hover |
| `--white` | `#FFFFFF` | Fuente de `--ink-bright` y `--on-strong` |
| `--green` | `#22A06B` | Base éxito: punto, tinte, línea |
| `--amber` | `#D99A24` | Base advertencia |
| `--red` | `#D64545` | Base error |
| `--cyan` | `#2F9BC1` | Base info / transición |

### Superficies y líneas
| Variable | Valor | Uso |
|---|---|---|
| `--canvas` | `#040C19` | Página, top-nav, panel, logs, editor (navy 32 % + negro) |
| `--surface` | `#071225` | Sidebar, tarjetas, tablas (navy 48 %) |
| `--surface-raised` | `#091833` | Modal, menús, toasts, inputs (navy 66 %) |
| `--surface-selected` | `var(--navy)` | Fila seleccionada, tag adoptado |
| `--surface-hover` | `rgba(223, 225, 231, .05)` | Hover de filas e items |
| `--surface-active` | `rgba(223, 225, 231, .10)` | Item activo del sidebar |
| `--hairline-soft` | `rgba(223, 225, 231, .08)` | Separadores de fila |
| `--hairline` | `rgba(223, 225, 231, .12)` | Contorno de tarjetas, inputs, ghost |
| `--hairline-strong` | `rgba(223, 225, 231, .20)` | Modal, menús, toast, hover de input |
| `--scrim` | `rgba(4, 12, 25, .72)` | Detrás de modal y drawer |
| `--aura` | `radial-gradient(60% 80% at 15% 0%, rgba(29, 85, 154, .35), rgba(14, 37, 78, .50) 40%, transparent 72%)` | Encabezado de proyecto y login |

### Texto y acción
| Variable | Valor | Uso |
|---|---|---|
| `--ink` | `#F0F4FA` | Texto principal (17.7:1) |
| `--ink-bright` | `var(--white)` | Display y texto sobre rellenos sólidos |
| `--ink-soft` | `#C3CEDF` | Texto secundario, log info (12.3:1) |
| `--ink-muted` | `#9AB0CB` | Metadatos, http, debug, hora de log, overline, placeholder, gutter, comentarios SQL, `NULL` (8.8:1) |
| `--ink-faint` | `var(--slate)` | Solo disabled, bordes punteados, iconos decorativos y puntos de estado (4.1:1, nunca texto legible) |
| `--primary` | `var(--ink)` | Píldora de acción principal |
| `--on-primary` | `var(--navy)` | Texto sobre primary (13.7:1) |
| `--accent` | `var(--light-blue)` | Foco, enlaces, pestaña y paso activos |
| `--accent-soft` | `var(--pale-blue)` | Texto sobre `--surface-selected` |
| `--accent-tint` | `rgba(79, 143, 217, .14)` | Paso hecho, píldora preparing |
| `--accent-line` | `rgba(79, 143, 217, .28)` | Borde de píldora preparing |
| `--focus-ring` | `2px solid var(--accent)` | `:focus-visible` (offset 2px) |
| `--selection` | `rgba(79, 143, 217, .30)` | `::selection`, siempre con `color: var(--ink)` |
| `--on-strong` | `var(--white)` | Texto sobre `--red-ink-strong` y `--green-strong` |

### Semánticos
| Variable | Valor | Uso |
|---|---|---|
| `--green-ink` | `#56B58F` | Texto de éxito (green 75 % + ink) |
| `--amber-ink` | `#DFB15A` | Texto de advertencia |
| `--red-ink` | `#DD7172` | Texto de error |
| `--cyan-ink` | `#5FB1CF` | Texto info |
| `--red-ink-strong` | `#B83232` | Relleno del botón de peligro confirmado y badge fatal |
| `--green-strong` | `#1A8055` | Relleno de "Confirmar" transacción |
| `--green-tint` | `rgba(34, 160, 107, .14)` | Relleno de píldora/tag/banner |
| `--amber-tint` | `rgba(217, 154, 36, .14)` | Ídem |
| `--red-tint` | `rgba(214, 69, 69, .14)` | Ídem |
| `--cyan-tint` | `rgba(47, 155, 193, .14)` | Ídem |
| `--green-line` | `rgba(34, 160, 107, .28)` | Borde de píldora/tag/banner |
| `--amber-line` | `rgba(217, 154, 36, .28)` | Ídem |
| `--red-line` | `rgba(214, 69, 69, .28)` | Ídem; borde del editor en modo escritura |
| `--cyan-line` | `rgba(47, 155, 193, .28)` | Ídem |

### Estados de servicio
| Variable | Valor | Uso |
|---|---|---|
| `--state-preparing` | `var(--light-blue)` | Punto hueco |
| `--state-starting` | `var(--cyan)` | Punto con pulso |
| `--state-running` | `var(--green)` | Punto sólido |
| `--state-degraded` | `var(--amber)` | Icono alert |
| `--state-crashed` | `var(--red)` | Icono x-circle |
| `--state-stopping` | `#AAB4C3` | Punto con pulso (slate 50 % + ink) |
| `--state-stopped` | `var(--slate)` | Punto hueco |

### Logs
| Variable | Valor | Uso |
|---|---|---|
| `--log-debug` | `var(--ink-muted)` | Etiqueta DEBUG |
| `--log-info` | `var(--cyan-ink)` | Etiqueta INFO |
| `--log-warn` | `var(--amber-ink)` | Etiqueta WARN, marcador log.gap |
| `--log-error` | `var(--red-ink)` | Etiqueta ERROR, status 5xx |
| `--log-fatal` | `var(--red-ink-strong)` | Badge FATAL |
| `--log-http` | `var(--ink-muted)` | Método, ruta y duración http |
| `--log-error-row` | `rgba(214, 69, 69, .06)` | Fondo de filas error/fatal |

### Tipografía
| Variable | Valor | Uso |
|---|---|---|
| `--font-sans` | `'Inter', system-ui, 'Segoe UI', sans-serif` | Toda la UI |
| `--font-display` | `'Instrument Serif', Georgia, serif` | Login, título de proyecto, estados vacíos |
| `--font-mono` | `'JetBrains Mono', 'Cascadia Code', Consolas, monospace` | Logs, SQL, rutas, PIDs, SHAs |
| `--text-display-lg` | `44px/48px` | `{typography.display-lg}` |
| `--text-display` | `32px/36px` | `{typography.display}` |
| `--text-heading-lg` | `24px/32px` | `{typography.heading-lg}` |
| `--text-heading` | `18px/24px` | `{typography.heading}` |
| `--text-title` | `16px/24px` | `{typography.title}` |
| `--text-body` | `14px/20px` | body, body-strong, button, nav |
| `--text-sm` | `13px/16px` | button-sm, label |
| `--text-caption` | `12px/16px` | caption, tag |
| `--text-overline` | `11px/16px` | overline |
| `--text-mono` | `13px/20px` | mono, mono-strong |
| `--text-mono-sm` | `12px/16px` | mono-sm |

Las `@font-face` viven en `tokens.css` apuntando a `/vendor/inter/`, `/vendor/instrument-serif/` y `/vendor/jetbrains-mono/` (woff2, `font-display: swap`).

### Espaciado, radios y movimiento
| Variable | Valor | Uso |
|---|---|---|
| `--space-xxs` | `4px` | `{spacing.xxs}` |
| `--space-xs` | `8px` | `{spacing.xs}` |
| `--space-sm` | `12px` | `{spacing.sm}` |
| `--space-md` | `16px` | `{spacing.md}` |
| `--space-lg` | `20px` | `{spacing.lg}` |
| `--space-xl` | `24px` | `{spacing.xl}` |
| `--space-xxl` | `32px` | `{spacing.xxl}` |
| `--space-section` | `48px` | `{spacing.section}` |
| `--r-xs` | `4px` | `{rounded.xs}` |
| `--r-sm` | `6px` | `{rounded.sm}` |
| `--r-md` | `8px` | `{rounded.md}` |
| `--r-lg` | `12px` | `{rounded.lg}` |
| `--r-xl` | `16px` | `{rounded.xl}` |
| `--r-full` | `9999px` | `{rounded.full}` |
| `--nav-h` | `56px` | Alto de top-nav |
| `--sidebar-w` | `232px` | Ancho del sidebar |
| `--sidebar-rail-w` | `64px` | Sidebar colapsado (Compact) |
| `--dur-fast` | `120ms` | Hover y foco |
| `--dur-pulse` | `1.6s` | Pulso de starting/stopping |

### Se retiran
`--bg`, `--surface-2`, `--text-1`, `--text-2`, `--text-3`, `--border`, `--border-md`, `--border-hi`, `--shadow`, `--shadow-md`, `--shadow-lg`, `--shadow-card` y `--r` (sustituido por `--r-lg`). Sus valores útiles sobreviven como `--ink`, `--ink-soft` e `--ink-muted`. También desaparecen los hex que solo servían sobre fondo claro: `#1A6B46`, `#922525`, `#7A5410`, `#1E6E8C`, `#A57318` y `#C0392B`.

## Pendientes para la fase 5

- [ ] **Radios: revisar cada uso de `--r`, `--r-sm` y `--r-xs`.** `--r` desaparece, y `--r-sm` y `--r-xs` conservan el nombre pero cambian de valor, así que un uso sin migrar no falla: solo se ve distinto. Para conservar el radio actual:

  | Hoy | Valor actual | Valor nuevo con el mismo nombre | Equivalente | Dónde se usa hoy |
  |---|---|---|---|---|
  | `--r` | 12px | no existe | `--r-lg` | `style.css`, `sql.css`, `login.html` |
  | `--r-sm` | 8px | 6px | `--r-md` | `style.css`, `sql.css`, `env.css`, `login.html` |
  | `--r-xs` | 6px | 4px | `--r-sm` | `style.css`, `sql.css` |

- [ ] **Color de `starting`: ámbar → cyan.** Pasar a `--state-starting`, `--cyan-ink`, `--cyan-tint` y `--cyan-line` lo que hoy pintan en ámbar `.app-card.s-starting` (y su `::before`), `.pill-starting` y `.dot-starting` en `style.css`. El ámbar queda para `degraded`, `warn` y advertencias.
