# Satellite — Control Center & Process Manager

**Satellite** es un panel de control centralizado y gestor de procesos diseñado para administrar el ecosistema de aplicaciones de **Safe Demo**: Next.js, Next.js con backend FastAPI o Flask, y Django. Cada app tiene uno o dos servicios (`web` / `api`), cada uno con su propio proceso, puerto, estado, health check, errores y base de datos. Permite iniciar, detener, reiniciar (la app completa o un servicio), actualizar vía Git y monitorear todo en tiempo real.

---

## 📑 Tabla de Contenidos

1. [Arquitectura del Sistema](#-arquitectura-del-sistema)
   - [Stacks Soportados](#stacks-soportados)
2. [Guía de Diseño & Tokens Visuales (Light Theme)](#-guía-de-diseño--tokens-visuales)
3. [Base de Datos & Esquema](#-base-de-datos--esquema)
4. [Mecanismo de Detección de Bases de Datos](#-mecanismo-de-detección-de-bases-de-datos)
5. [Autenticación & Seguridad](#-autenticación--seguridad)
   - [Editor de variables de entorno](#editor-de-variables-de-entorno)
   - [Consola web](#consola-web)
6. [API REST & Comunicación WebSocket](#-api-rest--comunicación-websocket)
7. [Ciclo de Vida de Procesos & Health Check](#-ciclo-de-vida-de-procesos--health-check)
8. [Dependencias & Stack Tecnológico](#-dependencias--stack-tecnológico)
9. [Instalación & Puesta en Marcha](#-instalación--puesta-en-marcha)
10. [Instrucciones para Agentes & Desarrolladores](#-instrucciones-para-agentes--desarrolladores)

---

## 🏛️ Arquitectura del Sistema

```text
                         ┌─────────────────────────────────┐
                         │          Satellite UI           │
                         │    http://localhost:4570        │
                         │   Vanilla HTML5 / CSS3 / JS     │
                         └───────────────┬─────────────────┘
                                         │
                             REST API / WebSocket (ws://)
                                         │
                         ┌───────────────▼─────────────────┐
                         │        Satellite Server         │
                         │       Node.js + Express         │
                         │ Process Manager + Tree-Kill     │
                         └───────┬─────────────────┬───────┘
                                 │                 │
                    ┌────────────┘                 └─────────────┐
                    │                                            │
          ┌─────────▼──────────┐                       ┌─────────▼──────────┐
          │  PostgreSQL        │                       │   Managed Apps     │
          │  Database:         │                       │  web: Next.js      │
          │  `satellite`       │                       │  api: FastAPI /    │
          │                    │                       │       Flask/Django │
          │  - apps            │                       │  Ports: 4551–4561  │
          │  - app_services    │                       │  Own .env & DBs    │
          │  - users           │                       │  (Postgres, SQLite)│
          └────────────────────┘                       └────────────────────┘
```

### Stacks Soportados

| `stack` | Servicios que se levantan |
|---|---|
| `nextjs` | `web`: Next.js (npm o pnpm) |
| `nextjs+fastapi` | `web`: Next.js + `api`: FastAPI (uvicorn) |
| `nextjs+flask` | `web`: Next.js + `api`: Flask (waitress) |
| `fastapi` | `api`: FastAPI (uvicorn), sin Next.js |
| `flask` | `api`: Flask (waitress), sin Next.js |
| `django` | `api`: Django (waitress), sin Next.js |

Cualquier otra combinación se rechaza con `400` y un mensaje claro. El registro vive en `lib/stacks.js` (qué roles y tipos lleva cada stack) y `lib/runners/` (cómo se lanza cada tipo de servicio). Agregar un stack nuevo — así se agregaron `fastapi` y `flask` solos — es agregar una entrada en `STACKS` (y en el selector del formulario); el ciclo de vida (`lib/lifecycle.js`) no cambia.

| Módulo | Responsabilidad |
|---|---|
| `lib/stacks.js` | Registro de stacks, validación de `{ name, path, stack, services }`, estado agregado |
| `lib/runners/{nextjs,fastapi,flask,django}.js` | `buildCommand`, `preflight`, `readyPatterns`, `classifyLine`, `postUpdateSteps`, `notices` |
| `lib/runners/resolve-bin.js` | Resolución de `npm` / `pnpm` sin shell (`pnpm.exe`, shims `.cmd`, corepack) |
| `lib/lifecycle.js` | Arranque, paro (`tree-kill`), health check TCP, reconciliación, adopción y PIDs por servicio |
| `lib/log-classifier.js` | Clasificación de logs por contenido y agrupación de tracebacks |
| `lib/env.js` | Qué `.env` usa cada servicio y entorno de los procesos hijos |
| `lib/envfile.js` | Parser de `.env` que conserva el archivo byte a byte; aplica cambios por clave |
| `lib/env-discovery.js` / `lib/env-store.js` / `lib/env-routes.js` | Descubrimiento de `.env`, escritura atómica y respaldos, API del editor |
| `lib/shell-console.js` | Consola web: encendido con contraseña, pases, consolas `node-pty` y bitácora |
| `lib/detect-db.js` / `lib/detect-project.js` | Detección de BD por servicio y autodetección de stack |
| `lib/steps.js` | Pasos de actualización (git, pip, migrate) sin shell, con timeout |

> **Persistencia:** PostgreSQL (`satellite`) es la única fuente de verdad para las aplicaciones registradas y los usuarios de Satellite. `apps.json` se mantiene únicamente como referencia histórica / backup opcional.

---

## 🎨 Guía de Diseño & Tokens Visuales

Satellite utiliza **Light Theme como tema principal**. Su estética está inspirada en un centro de control de infraestructura profesional, limpio y moderno.

### Paleta Principal

| Nombre | Hex | Uso |
|---|---|---|
| **Blue** | `#1D559A` | Color primario de marca, botones principales, links y foco |
| **Navy** | `#0E254E` | Encabezados, títulos, tipografía principal y badges oscuros |
| **Gray** | `#DFE1E7` | Bordes principales, divisores y líneas de separación |
| **Background** | `#F0F4FA` | Fondo general de la aplicación |
| **White** | `#FFFFFF` | Superficie de tarjetas, modales y header |
| **Slate** | `#64748B` | Textos secundarios, labels y metadata |
| **Light Blue** | `#4F8FD9` | Estados hover, highlights y acentos de carga |
| **Pale Blue** | `#DCEBFA` | Fondos de badges de puerto y botones secundarios |

### Colores Semánticos (Estados Operativos)

| Estado | Color | Hex | Aplicación |
|---|---|---|---|
| **Running / Success** | Green | `#22A06B` | Proceso activo y escuchando en su puerto |
| **Starting / Warning**| Amber | `#D99A24` | Proceso en arranque o verificación |
| **Error** | Red | `#D64545` | Salida anormal, fallos de compilación o excepciones |
| **Information** | Cyan | `#2F9BC1` | Logs de Git y notificaciones del sistema |

> ⚠️ **Regla visual crítica:** **Sin emojis en la interfaz de usuario.** Toda la iconografía se renderiza mediante vectores **SVG minimalistas**.

---

## 🗄️ Base de Datos & Esquema

La base de datos central de Satellite se denomina `satellite` en PostgreSQL.

### Tabla: `apps`

Almacena la metadata de cada aplicación registrada.

```sql
CREATE TABLE IF NOT EXISTS apps (
  id              TEXT PRIMARY KEY,                  -- Slug único (ej. "gestion-comedor")
  name            TEXT NOT NULL,                     -- Nombre legible (ej. "Gestión de Comedor")
  path            TEXT NOT NULL,                     -- Ruta absoluta local al proyecto
  stack           TEXT NOT NULL DEFAULT 'nextjs',    -- 'nextjs' | 'nextjs+fastapi' | 'nextjs+flask' | 'django'
  port            INTEGER,                           -- Solo compatibilidad: ya no se lee
  package_manager TEXT DEFAULT 'npm',                -- Solo compatibilidad: ya no se lee
  db_type         TEXT,                              -- Solo compatibilidad: ver app_services
  db_name         TEXT,                              -- Solo compatibilidad: ver app_services
  created_at      TIMESTAMPTZ DEFAULT NOW()
);
```

### Tabla: `app_services`

Una app tiene 1 o 2 servicios. Es la fuente de verdad de puertos, gestor de paquetes y BD detectada.

```sql
CREATE TABLE IF NOT EXISTS app_services (
  id              SERIAL PRIMARY KEY,
  app_id          TEXT NOT NULL REFERENCES apps(id) ON DELETE CASCADE,
  role            TEXT NOT NULL CHECK (role IN ('web','api')),
  kind            TEXT NOT NULL CHECK (kind IN ('nextjs','fastapi','flask','django')),
  cwd             TEXT NOT NULL DEFAULT '.',      -- relativo a apps.path (ej. 'frontend', 'backend', '.')
  port            INTEGER NOT NULL UNIQUE,         -- único entre TODOS los servicios
  package_manager TEXT,                            -- 'npm' | 'pnpm' (solo nextjs)
  python_path     TEXT,                            -- python.exe del venv (solo python); null = autodetectar
  entry           TEXT,                            -- 'main:app', 'app:create_app()', 'miproyecto.wsgi:application'
  env_files       JSONB,                           -- solo python: .env que se inyectan, en orden (null = .env.local, .env)
  db_type         TEXT,
  db_name         TEXT,
  UNIQUE (app_id, role)
);
```

### Migración

`db.initDB()` aplica la migración de forma idempotente (se puede correr varias veces) dentro de una transacción con advisory lock:

1. `ALTER TABLE apps ADD COLUMN IF NOT EXISTS stack ...`; `apps.port` pierde `NOT NULL` y `UNIQUE` (una app Django no tiene puerto web).
2. `CREATE TABLE IF NOT EXISTS app_services ...`.
3. Cada app sin servicios pasa a un servicio `role='web'`, `kind='nextjs'`, `cwd='.'` con su `port`, `package_manager`, `db_type` y `db_name` actuales.

Los PID guardados como `.satellite-pids/<id>.pid` se renombran a `<id>.web.pid` al arrancar.

### Tabla: `env_audit`

Bitácora del editor de `.env`. **Nunca guarda valores**, solo qué clave se tocó.

```sql
CREATE TABLE IF NOT EXISTS env_audit (
  id          SERIAL PRIMARY KEY,
  user_email  TEXT,
  app_id      TEXT NOT NULL,
  file        TEXT NOT NULL,          -- ruta relativa a apps.path
  key         TEXT,                   -- clave; 'A -> B' en rename; '*' al abrir el texto crudo; null en create/restore
  action      TEXT NOT NULL CHECK (action IN ('reveal','set','delete','rename','create','restore')),
  created_at  TIMESTAMPTZ DEFAULT NOW()
);
```

### Tabla: `console_audit`

Bitácora de la consola web. **No guarda lo que se escribe ni la salida**, solo los eventos.

```sql
CREATE TABLE IF NOT EXISTS console_audit (
  id          SERIAL PRIMARY KEY,
  user_email  TEXT,
  ip          TEXT,
  action      TEXT NOT NULL CHECK (action IN ('enable','disable','denied','open','close')),
  detail      TEXT,                   -- duración, motivo del apagado o carpeta de la consola
  created_at  TIMESTAMPTZ DEFAULT NOW()
);
```

### Tabla: `users`

Almacena las credenciales de acceso administrativo al panel.

```sql
CREATE TABLE IF NOT EXISTS users (
  id            SERIAL PRIMARY KEY,
  email         TEXT NOT NULL UNIQUE,                -- Correo administrativo
  password_hash TEXT NOT NULL,                       -- Hash bcrypt (cost factor 12)
  created_at    TIMESTAMPTZ DEFAULT NOW()
);
```

---

## 🔍 Mecanismo de Detección de Bases de Datos

Satellite analiza el entorno de **cada servicio** sin ejecutar su código ni comprometer secretos. Lee **solo los `.env` que ese servicio carga de verdad**, en su `cwd`.

### Qué `.env` usa cada servicio (de mayor a menor precedencia)
| Servicio | Archivos | Quién los carga |
|---|---|---|
| Next.js | `.env.production.local` > `.env.local` > `.env.production` > `.env` | Next.js mismo. Satellite **no** los inyecta: solo pasa el entorno base filtrado + `PORT` |
| FastAPI / Flask / Django | `.env.local` > `.env` (o la lista de `env_files`, el primero gana) | Satellite los carga y los inyecta al proceso. `.env.development` y `.env.production` no se cargan salvo que estén en `env_files` |

Dentro de un archivo, si una clave se repite gana la última aparición (como dotenv y python-dotenv).

### Variables de Conexión Reconocidas
`DATABASE_URL`, `DIRECT_URL`, `POSTGRES_URL`, `POSTGRES_PRISMA_URL`, `DATABASE_URL_NON_POOLING`, `MYSQL_URL`, `MONGODB_URI`, `MONGO_URI`.

Para servicios Python, además, las variables sueltas (solo tipo y nombre): `POSTGRES_DB`, `MYSQL_DATABASE`, `DB_ENGINE` + `DB_NAME` (ej. `django.db.backends.postgresql` → PostgreSQL). Un servicio Django sin BD en `.env` reporta `db_type = null`: no se lee `settings.py`.

### Motores Soportados & Extracción de Nombre
- **PostgreSQL**: `postgresql://user:pass@host:5432/mi_db` $\rightarrow$ Tipo: `PostgreSQL`, Nombre: `mi_db`
- **SQLite**: `file:./prisma/dev.db`, `sqlite:///db.sqlite3` o `./data/database.db` $\rightarrow$ Tipo: `SQLite`, Nombre: `dev.db`
- **MySQL**: `mysql://user:pass@host:3306/tienda` $\rightarrow$ Tipo: `MySQL`, Nombre: `tienda`
- **MongoDB**: `mongodb://user:pass@host:27017/logs` $\rightarrow$ Tipo: `MongoDB`, Nombre: `logs`

El editor SQL usa la primera BD PostgreSQL encontrada entre los servicios (`api` primero, luego `web`).

> 🔒 **Seguridad estricta:** la detección solo muestra `db_type` y `db_name` por servicio, nunca contraseñas ni cadenas de conexión. Los valores de los `.env` siguen la regla de la sección [Autenticación & Seguridad](#-autenticación--seguridad).

---

## 🔐 Autenticación & Seguridad

- **Sesiones**: Gestionadas mediante `express-session` con cookies `httpOnly`. `SESSION_SECRET` es **obligatorio**: Satellite no arranca sin él.
- **Protección de Rutas**: Todas las rutas de `/api/apps/*` y `/api/sql/*` requieren sesión activa (`requireAuth`). Las peticiones no autorizadas retornan código `401 Unauthorized`.
- **WebSocket**: la sesión se valida en el upgrade; sin sesión válida se responde `401` y no se abre el socket. Al cerrar sesión se cierran los sockets de esa sesión.
- **Límite de login**: 5 intentos por minuto por IP (correctos o no); el siguiente recibe `429` con `Retry-After`.
- **Valores de `.env`**: los valores nunca viajan ni se muestran por defecto; solo se revelan uno por uno, con contraseña reciente, y todo queda auditado (sin valores). Detalle en [Editor de variables de entorno](#editor-de-variables-de-entorno).
- **Confirmación de contraseña**: `POST /api/auth/confirm { password }` marca la sesión como confirmada por 5 minutos (`session.reauthAt`). Comparte el límite de intentos del login. Las rutas que revelan o escriben valores responden `403 { reauth_required: true }` sin esa confirmación.
- **Usuarios**: no hay usuarios ni contraseñas por defecto en el código. Se administran con scripts (la contraseña se pide oculta, nunca como argumento; mínimo 12 caracteres, hash bcrypt cost 12):
  ```powershell
  node scripts/create-user.js correo@dominio.com
  node scripts/reset-password.js correo@dominio.com
  ```

### Editor de variables de entorno

Pestaña **Variables de entorno** del detalle de cada app (botón con icono de llave en la tarjeta), junto a la pestaña **Auditoría**.

- **Descubrimiento**: busca `.env` y `.env.*` hasta 4 niveles dentro de `apps.path`. Salta `node_modules`, `.git`, `.next`, `.venv`, `venv`, `env`, `__pycache__`, `dist`, `build`, `.turbo`, `.satellite-pids` y `.satellite-env-backups`. No sigue symlinks ni junctions y toda ruta resuelta debe quedar dentro de `apps.path`. Por archivo informa servicio dueño (el `cwd` más profundo que lo contiene), qué servicio lo carga y con qué precedencia, número de variables, tamaño, fecha, si es plantilla (`.example`, `.sample`, `.template`) y si git lo ignora (`git check-ignore`; `null` sin repositorio). La UI avisa si un `.env` con valores no está ignorado.
- **Enmascarado**: el contenido llega como `{ key, masked: '••••••', length, line, duplicated, effective, overriddenBy }`. Las claves que parecen secretas (`SECRET`, `PASSWORD`, `TOKEN`, `KEY`, `DATABASE_URL`, `*_URL`, …) no informan longitud. Van en claro solo `PORT`, `HOST`, `NODE_ENV`, `DEBUG`, `LOG_LEVEL`, `TZ`, `ALLOWED_HOSTS` y `NEXT_PUBLIC_*`.
- **Edición**: los cambios se acumulan en la tabla (valor, agregar, renombrar, eliminar) y "Guardar" muestra un resumen **sin valores** antes de confirmar. Solo se envían los cambios; un valor enmascarado nunca se escribe de vuelta. Un `set` de una clave existente reemplaza su valor en la misma línea (la aparición efectiva); una clave nueva va al final; `delete` y `rename` afectan todas las apariciones. Claves `^[A-Za-z_][A-Za-z0-9_]*$`. Los valores con espacios, `#`, comillas, `$` o saltos de línea se citan para que Node y Python los lean igual.
- **Archivo intacto**: el parser (`lib/envfile.js`) conserva comentarios, líneas en blanco, orden, `export `, comillas, multilínea, comentarios al final de línea, CRLF/LF y BOM; las líneas no tocadas quedan idénticas byte a byte.
- **Concurrencia**: cada lectura trae un `etag` (sha256 del archivo). Si el archivo cambió, la escritura responde `409` y la UI recarga y avisa.
- **Escritura atómica y respaldos**: se escribe a un temporal en la misma carpeta y se renombra. Antes de cada escritura se guarda el contenido anterior en `.satellite-env-backups/<appId>/<ruta-relativa-codificada>/<timestamp>.env` (carpeta de Satellite, ignorada por git); se conservan los últimos 20 por archivo. Restaurar también respalda el estado actual.
- **Texto crudo**: solo tras confirmar contraseña, con el mismo control de `etag`; conserva BOM y fin de línea del archivo.
- **Después de guardar**: si un servicio que carga el archivo está corriendo, la UI muestra "Requiere reinicio" con un botón para reiniciar solo ese servicio (no se reinicia solo). Si cambió una `NEXT_PUBLIC_*`, avisa que hace falta reconstruir (build). Se vuelve a detectar la BD (`db_update`) y se emite `env_update`.
- **Plantilla**: si junto al archivo hay `<archivo>.example` o `.env.example` (`.sample`, `.template`), muestra las claves que faltan (botón "agregar") y las extras (solo informativo).
- **No se borran archivos** desde Satellite.

### Consola web

PowerShell en el navegador (xterm.js + `node-pty`) para clonar repos, instalar dependencias o correr Prisma sin entrar al servidor. Ejecuta **cualquier comando** con la cuenta de Windows que corre Satellite.

- **Interruptor maestro**: solo existe con `SATELLITE_SHELL=1` en el `.env` de Satellite. Sin esa línea no hay botones y las rutas responden `404`.
- **Encendido**: siempre arranca apagada. Se enciende desde la vista **Consola** con la contraseña y una duración (30 min, 1 h o 4 h). Comparte el límite de intentos del login.
- **Apagado**: a mano (sin contraseña), al vencer el tiempo, al cerrar sesión o al reiniciar Satellite. Termina todas las consolas y sus procesos hijos.
- **Pase**: la cookie no basta, porque el navegador también la envía a las apps de otros puertos del mismo servidor. Al encender se entrega un pase aleatorio ligado a la sesión, que el cliente guarda en `sessionStorage` y manda como primer mensaje. El upgrade exige además `Origin` igual al `Host`.
- **Consolas**: hasta 6 a la vez. Sobreviven a recargar la página. "Consola aquí" abre en la carpeta del proyecto o del servicio; en servicios Python con el venv ya activo. Los botones de comandos solo escriben; se ejecutan con Enter.
- **Entorno**: no recibe las variables del `.env` de Satellite, pero quien la usa puede leer ese archivo como cualquier otro.
- **Política de ejecución**: se lanza con `-ExecutionPolicy RemoteSigned` solo para ese proceso, para que funcionen `npm` y `pnpm`. No cambia la configuración de Windows.
- **Red**: por HTTP el tráfico viaja sin cifrar, incluida la contraseña. Usarla en red confiable, VPN o detrás de HTTPS.

---

## 📡 API REST & Comunicación WebSocket

### Endpoints de Autenticación
| Método | Endpoint | Descripción |
|---|---|---|
| `GET` | `/api/auth/me` | Retorna `{ authenticated: boolean, email?: string }` |
| `POST` | `/api/auth/login` | Recibe `{ email, password }`, inicia sesión |
| `POST` | `/api/auth/logout` | Destruye la sesión del usuario |
| `POST` | `/api/auth/confirm` | Recibe `{ password }`; confirma la contraseña por 5 minutos. Mismo límite que el login |
| `GET` | `/api/auth/confirm` | `{ confirmed, expiresAt }` |

### Endpoints de Aplicaciones (Protegidos)
| Método | Endpoint | Descripción |
|---|---|---|
| `GET` | `/api/apps` | Lista las apps con sus `services` (cada uno con `state`) y el `state` agregado |
| `POST` | `/api/apps/detect` | Recibe `{ path }` y sugiere `{ stack, services, warnings }` con puertos libres. No ejecuta código del proyecto |
| `POST` | `/api/apps` | Registra una app (ver body abajo). Acepta el body viejo `{ name, path, port, packageManager }` como `stack: 'nextjs'` |
| `PUT` | `/api/apps/:id` | Edita una app detenida (mismo body; también acepta el body viejo y cambios parciales de `name` / `path`) |
| `DELETE` | `/api/apps/:id` | Elimina una app registrada del panel (no borra archivos en disco) |
| `POST` | `/api/apps/:id/start[?service=web\|api]` | Inicia la app completa (`api` y luego `web`) o un servicio |
| `POST` | `/api/apps/:id/stop[?service=web\|api]` | Detiene con `tree-kill` la app completa o un servicio |
| `POST` | `/api/apps/:id/restart[?service=web\|api]` | Detiene, espera 2.5 s y vuelve a iniciar |
| `POST` | `/api/apps/:id/update` | `git pull origin main` (una vez) + `postUpdateSteps` de cada servicio; re-detecta BD. Requiere la app detenida |
| `POST` | `/api/apps/:id/refresh-db` | Re-detecta la BD de cada servicio; devuelve `{ databases: { web, api } }` |
| `GET` | `/api/apps/:id/errors[?service=web\|api]` | Últimos 100 errores por servicio, cada uno con `service` |
| `DELETE` | `/api/apps/:id/errors[?service=web\|api]` | Limpia el historial de errores (botón "Limpiar" del panel) |

### Endpoints del editor de `.env` (Protegidos)
`file` es siempre una ruta relativa a `apps.path`; rutas absolutas, con `..`, en carpetas excluidas o que no sean `.env`/`.env.*` responden `400`. Las marcadas con *reauth* requieren `POST /api/auth/confirm` en los últimos 5 minutos (si no, `403 { reauth_required: true }`).

| Método | Endpoint | Descripción |
|---|---|---|
| `GET` | `/api/apps/:id/env-files` | Lista de archivos con servicio, `loadedBy`, conteo, tamaño, `mtime`, `template`, `gitIgnored`. Sin valores |
| `GET` | `/api/apps/:id/env-files/content?file=` | Variables enmascaradas, `etag`, `eol`, `bom`, `loadedBy` y comparación con la plantilla |
| `POST` | `/api/apps/:id/env-files/reveal` | *reauth*. `{ file, key, line? }` → el valor de **una** clave. Se audita |
| `PATCH` | `/api/apps/:id/env-files` | *reauth*. `{ file, etag, changes: [{ op: 'set'\|'delete'\|'rename', key, value?, newKey? }] }`. `409` si el etag no coincide. Devuelve `{ etag, restartRequired: [roles], rebuildRequired }` |
| `POST` | `/api/apps/:id/env-files/create` | *reauth*. `{ file, fromTemplate? }`. `409` si ya existe |
| `GET` | `/api/apps/:id/env-files/backups?file=` | Respaldos del archivo (más reciente primero) |
| `POST` | `/api/apps/:id/env-files/restore` | *reauth*. `{ file, backup }`; respalda el estado actual antes de restaurar |
| `GET` | `/api/apps/:id/env-files/raw?file=` | *reauth*. Texto crudo (LF, sin BOM) + `etag`. Se audita como `reveal` con clave `*` |
| `PUT` | `/api/apps/:id/env-files/raw` | *reauth*. `{ file, etag, content }`; conserva BOM y fin de línea originales; audita las claves que cambiaron |
| `GET` | `/api/apps/:id/env-audit` | Últimos 100 eventos de `env_audit` de la app |

Body de `POST /api/apps` y `PUT /api/apps/:id`:

```json
{
  "name": "Gestión de Comedor",
  "path": "C:\\apps\\comedor",
  "stack": "nextjs+fastapi",
  "services": [
    { "role": "web", "kind": "nextjs",  "cwd": "frontend", "port": 4552, "packageManager": "pnpm" },
    { "role": "api", "kind": "fastapi", "cwd": "backend",  "port": 4553, "entry": "main:app", "pythonPath": null }
  ]
}
```

Validaciones (todo se guarda en una transacción):
- `services` debe corresponder exactamente al `stack` (roles y tipos).
- Puertos entre 1024 y 65535, únicos entre **todos** los servicios registrados, distintos entre sí dentro de la app y nunca el 4570 (ni el `PORT` de Satellite).
- `cwd` relativo, existente y dentro de `path` (se rechaza `..` que salga de la carpeta o rutas absolutas).
- `entry`: `modulo:objeto` o `modulo:funcion()`; en Django `proyecto.wsgi:application`.
- `pythonPath` (opcional): ruta absoluta existente.
- `envFiles` (opcional, solo Python): nombres `.env` / `.env.*` de la carpeta del servicio, en orden de precedencia (el primero gana), máximo 10. Vacío = `.env.local`, `.env`.

Autodetección (`POST /api/apps/detect`): busca en la raíz y en `frontend`, `web`, `client`, `backend`, `api`, `server`. Next.js por `next` en `dependencies` (`pnpm-lock.yaml` → pnpm, `package-lock.json` → npm; avisa si falta el script `serve`); Django por `manage.py` (`DJANGO_SETTINGS_MODULE` → `<proyecto>.wsgi:application`); FastAPI / Flask por `requirements.txt` o `pyproject.toml`, con la entrada buscada en `main.py`, `app.py`, `app/main.py`, `src/main.py`, `wsgi.py` (`X = FastAPI(`, `X = Flask(` o `def create_app(`). Sin Next.js, FastAPI o Flask se sugieren como stack `fastapi` o `flask` (un solo servicio `api`). Reporta el venv encontrado o su ausencia. Los puertos propuestos son los siguientes libres de 4551–4561 (y desde 4562 si se agota).

### Endpoints de la consola (Protegidos)
Responden `404` sin `SATELLITE_SHELL=1`.

| Método | Ruta | Descripción |
|--------|------|-------------|
| `POST` | `/api/console/enable` | `{ password, minutes: 30\|60\|240 }` → `{ pass, expiresAt }`. Encendida, extiende el tiempo y da un pase nuevo |
| `POST` | `/api/console/disable` | Apaga y termina todas las consolas |
| `GET` | `/api/console/audit` | Últimos 100 eventos de `console_audit` |

`ws://localhost:4570/ws/console`: el cliente manda `auth { pass }` y luego `open { appId?, role?, cols, rows }`, `input`, `resize` y `close`; recibe `ready`, `opened`, `data`, `exit`, `closed`, `state`, `off { reason }` y `error`. Cierra con `4001` (pase inválido) o `4003` (consola apagada).

### Eventos WebSocket (`ws://localhost:4570`)
- `init`: Envía la lista completa de aplicaciones y estados al conectar.
- `apps`: Notifica cambios en la lista de aplicaciones registradas.
- `status`: `{ id, service, status }` — cambio de estado de un servicio (`running`, `starting`, `stopped`, `error`).
- `app_status`: `{ id, status }` — estado agregado de la app (incluye `partial`).
- `error`: `{ id, service, error: { ts, line, multiline? } }` — error capturado (un traceback completo llega como un solo error multilínea).
- `update`: progreso de la actualización: `pulling`, `step` (`{ service, label, phase: start|done|warn|fail, output? }`), `success` (con `warnings`) o `error`.
- `db_update`: `{ id, service, database }` — nueva metadata de BD de un servicio.
- `console`: `{ available, enabled, expiresAt }` — la consola web se encendió, extendió o apagó. `init` incluye el mismo estado.
- `env_update`: `{ appId, file }` — un `.env` de la app cambió desde el editor. Nunca lleva valores.

---

## ⚡ Ciclo de Vida de Procesos & Health Check

Cada servicio tiene su propio proceso, puerto, estado y errores. Estados por servicio: `running`, `starting`, `stopped`, `error`. Estado agregado de la app: `error` si alguno está en error; `starting` si alguno arranca; `running` si todos corren; `stopped` si todos están detenidos; `partial` si hay mezcla de `running` y `stopped`.

1. **Arranque (`startApp`)**:
   - Arranca `api` y luego `web`. Si `api` falla, `web` se arranca igual y el estado agregado lo refleja.
   - Cada servicio se lanza con `spawn(file, args, { cwd, env, shell: false, windowsHide: true })`.
   - Entorno del hijo: `process.env` **sin** las claves definidas en el `.env` de Satellite (las que parsea dotenv, p. ej. `DATABASE_URL`, `SESSION_SECRET`), más `PORT` con el puerto del servicio. A los servicios Python se les inyectan además sus `.env` (`.env.local` > `.env`, o `env_files`); a Next.js no, porque Next los carga solo (ver [Qué `.env` usa cada servicio](#qué-env-usa-cada-servicio-de-mayor-a-menor-precedencia)). `PATH`, `SystemRoot`, etc. sí llegan.
   - Detecta el arranque por `readyPatterns` y por sondeo TCP (`startHealthPoll`, cada 5 s) al puerto del servicio.
2. **Monitoreo (`reconcileAll`)**: cada 10 segundos, por servicio, comprueba su puerto. Adopta procesos que ya escuchaban en él (los marca `running` y guarda su PID) y marca `stopped` un servicio que no responde en 2 chequeos seguidos.
3. **Parada (`stopApp`)**: `tree-kill` sobre el árbol del proceso (`SIGTERM` / `SIGKILL`) y, si el puerto sigue ocupado, sobre el PID que lo escucha. Detiene `web` y luego `api`.
4. **Reinicio**: stop, 2.5 s, start.

### Runners

| Tipo | Comando | `readyPatterns` |
|---|---|---|
| `nextjs` | `npm run serve` / `pnpm run serve`, sin shell: npm vía `node npm-cli.js`; pnpm vía `pnpm.exe` (standalone) o el destino del shim `pnpm.cmd` (npm global, corepack o pnpm 10+) | `Ready in`, `ready - started` |
| `fastapi` | `python -m uvicorn <entry> --host 0.0.0.0 --port <port>` (`--factory` si `entry` termina en `()`). Sin `--reload` ni `--workers` | `Application startup complete`, `Uvicorn running on` |
| `flask` | `python -m waitress --host=0.0.0.0 --port=<port> <entry>` (`--call app:create_app` para factories) | `Serving on` |
| `django` | `python -m waitress --host=0.0.0.0 --port=<port> <proyecto>.wsgi:application` | `Serving on` |

Python:
- Intérprete: `python_path` o, si está vacío, el primer venv del `cwd`: `.venv\Scripts\python.exe`, `venv\Scripts\python.exe`, `env\Scripts\python.exe` (`bin/python` en Linux). **Nunca** el Python global: si no hay venv, el servicio queda en `error` con "No se encontró entorno virtual en <cwd>".
- Siempre se agregan `PYTHONUNBUFFERED=1` y `PYTHONIOENCODING=utf-8`.
- Antes de arrancar se comprueba `import uvicorn` / `import waitress` en el venv; si falta, el error incluye el comando exacto para instalarlo. No se instala nada al arrancar.
- Django con waitress no sirve estáticos: si el proyecto no usa WhiteNoise, la tarjeta muestra un aviso informativo.

### Clasificación de logs

Por contenido, no por stream (uvicorn y `logging` escriben INFO en stderr):
- **Error**: líneas que empiezan con `ERROR` o `CRITICAL` (con o sin marca de tiempo), `Traceback (most recent call last):`, y en Next.js los patrones de error existentes.
- Un traceback de Python se guarda como **un solo error multilínea**: desde `Traceback (most recent call last):` hasta la línea no indentada que lo cierra (`ValueError: ...`), incluidas las excepciones encadenadas. La línea `ERROR` que lo precede se une al mismo bloque.
- `WARNING` → warn; todo lo demás → info. Solo los errores van al historial.

### Actualizar vía Git (`/update`)

Con la app detenida: `git pull origin main` una vez en `apps.path`, luego los `postUpdateSteps` de cada servicio (sin shell, con timeout y salida capturada; si un paso falla se detiene la secuencia y se reporta):
- `nextjs`: ninguno (igual que antes).
- `fastapi` / `flask`: `python -m pip install -r requirements.txt` si `requirements.txt` cambió en el pull.
- `django`: lo anterior + `manage.py migrate --noinput` + `manage.py collectstatic --noinput` (solo si `STATIC_ROOT` está definido en settings; si falla se reporta como aviso, no aborta).

La app no se reinicia sola.

---

## 📦 Dependencias & Stack Tecnológico

- **Backend**: Node.js, Express 4, `ws` (WebSockets), `pg` (PostgreSQL client), `bcrypt` (hashing), `express-session`, `tree-kill`, `dotenv`.
- **Frontend**: HTML5 Semántico, CSS3 Puro (Variables CSS, Flexbox, Grid), JavaScript Vanilla (ES6+ Asíncrono).
- **Tipografía**: `Inter` (Google Fonts).

---

## 🚀 Instalación & Puesta en Marcha

### 1. Requisitos Previos
- Node.js (v18 o superior)
- PostgreSQL corriendo localmente
- `pnpm` o `npm`
- Para cada backend Python: un entorno virtual en su carpeta (`.venv`, `venv` o `env`, o indicar `pythonPath`) con sus dependencias y el servidor instalado: `uvicorn` para FastAPI, `waitress` para Flask y Django.

### 2. Configuración de Variables de Entorno (`.env`)
Copiar `.env.example` a `.env` en la raíz del proyecto y completarlo. `.env` **no se versiona**.

```env
DATABASE_URL=postgresql://postgres:TU_PASSWORD@localhost:5432/satellite
SESSION_SECRET=   # node -e "console.log(require('crypto').randomBytes(48).toString('hex'))"
# SATELLITE_SHELL=1   # opcional: habilita la consola web
```

### 3. Instalación de Dependencias
```bash
pnpm install
```

### 4. Crear el primer usuario
```bash
node scripts/create-user.js correo@dominio.com
```

### 5. Pruebas
```bash
pnpm test
```
Las pruebas de punta a punta crean y borran BD temporales `satellite_*` en el servidor de `DATABASE_URL`; se omiten si no hay Postgres. Las de FastAPI / Flask (`tests/phase1/python-e2e.test.js`) además necesitan `SATELLITE_TEST_PYTHON` apuntando al `python.exe` de un venv con `fastapi`, `uvicorn`, `flask` y `waitress`; sin él se omiten:
```powershell
$env:SATELLITE_TEST_PYTHON = 'C:\satellite-test-venv\Scripts\python.exe'; pnpm test
```
Las carpetas de ejemplo por stack están en `tests/fixtures/`. Las pruebas del editor de `.env` (`tests/env/`) no necesitan Postgres: montan las rutas reales en Express con una BD falsa en memoria. Las de la consola (`tests/console/`) tampoco; una de ellas abre una PowerShell real.

### 6. Iniciar Satellite
```bash
pnpm run serve
```
Acceder al panel en:
- Local: [http://localhost:4570](http://localhost:4570)
- Red Local: [http://[IP_ADDRESS]](http://[IP_ADDRESS])

---

## 🤖 Instrucciones para Agentes & Desarrolladores

Al modificar o extender Satellite, seguir estas pautas obligatorias:

1. **Consistencia de Diseño**: Mantener el **Light Theme** estricto utilizando las variables CSS de `:root`. Nunca reintroducir colores oscuros como fondo general ni utilizar emojis en el DOM.
2. **Valores de `.env` y credenciales**: los valores nunca viajan ni se muestran por defecto; solo se revelan uno por uno, con contraseña reciente, y todo queda auditado (sin valores). La detección de BD solo expone tipo y nombre. Ningún listado, evento WS, log ni fila de auditoría puede llevar valores.
3. **Procesos en Windows**: Al interactuar con procesos del sistema operativo, utilizar siempre `tree-kill` para evitar procesos huérfanos en segundo plano.
4. **Validación de Puertos y Slugs**: Al agregar o editar apps, validar unicidad de `id` y de los puertos de **todos** los servicios (y el 4570) antes de persistir en PostgreSQL.
5. **Sin shell**: los procesos administrados y los pasos de actualización se lanzan siempre con `shell: false` (la única excepción es la consola web, `lib/shell-console.js`). Para un tipo de servicio nuevo, agregar un runner en `lib/runners/`; para un stack nuevo, una entrada en `lib/stacks.js`. No tocar el ciclo de vida para eso.
6. **Entorno de los hijos**: nunca pasar a las apps administradas las variables del `.env` de Satellite.
