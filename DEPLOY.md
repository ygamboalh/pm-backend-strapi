# Despliegue en producción (Railway + Vercel)

Arquitectura:

```
Navegador
   │
   ├─► Frontend (Vite/React)  → Vercel (estático, CDN)
   │
   └─► API (Strapi 5)         → Railway (contenedor + volumen /data)
                                 │
                                 └─ SQLite  → /data/data.db
                                    Media   → /data/uploads
```

Este documento describe **qué subir y en qué orden** para dejar el proyecto en
producción. El código ya está preparado: no hace falta editar nada más.

---

## 1. Cambios ya aplicados en el código

### Backend (`pm-backend-strapi`)

| Archivo | Cambio | Motivo |
|---|---|---|
| `config/server.js` | `url` desde `PUBLIC_URL` / `RAILWAY_PUBLIC_DOMAIN`, `proxy.koa`, `dirs.public` configurable y creación automática de `uploads/` | Strapi detrás de un proxy TLS + media en volumen persistente |
| `config/middlewares.js` | CORS con orígenes desde `FRONTEND_URL` y `credentials: true` | El front está en otro dominio y se envían cookies |
| `config/plugins.js` | Cookie del refresh `SameSite=None; Secure` en producción | La cookie httpOnly debe viajar entre Vercel y Railway |
| `config/database.js` | `DATABASE_FILENAME` acepta rutas absolutas | La BD vive en el volumen `/data` |
| `package.json` | `engines.node: "22.x"` | Evita que Railway elija otra versión |
| `railway.json` | Build, start y healthcheck declarados | Despliegue reproducible |
| `.env.example` | Variables documentadas | Referencia para configurar Railway |

### Frontend (`front-pm`)

| Archivo | Cambio | Motivo |
|---|---|---|
| `vercel.json` | Rewrite SPA a `/index.html` | Evita 404 al recargar `/tienda-online/producto/:id` |
| `src/shared/api/strapiClient.js` | Timeout 60 s + reintento ante cold start (solo GET) | El servicio de Railway duerme y el primer request puede dar 502 |
| `.env.example` | Documenta `VITE_API_URL` de producción | Referencia |

### Comprobaciones ya ejecutadas

- `npm run build` (backend) → OK, admin compilado.
- `npm run build` (frontend) → OK.
- Arranque en modo producción con `PUBLIC_DIR` y `DATABASE_FILENAME` apuntando a
  un directorio externo → OK (BD y `uploads/` creados en la ruta indicada).

---

## 2. Antes de subir: commit y push

Ambos repos tienen cambios sin commitear. **El deploy de Railway se dispara con el
push**, así que es obligatorio.

### Backend

```powershell
cd D:\Work\Proyectos\pm-backend-strapi

git add config/ package.json railway.json .env.example
# product-model estaba sin trackear y el esquema de producción lo necesita
git add src/api/product-model
git add types/generated/contentTypes.d.ts

git commit -m "Prepara despliegue en Railway: proxy, CORS, cookies y media persistente"
git push origin main
```

### Frontend

```powershell
cd D:\Work\Proyectos\front-pm

git add vercel.json src/shared/api/strapiClient.js .env.example
git commit -m "Prepara despliegue en Vercel: rewrite SPA, timeout y reintento de cold start"
git push origin main
```

> Ajusta `main` si tu rama se llama distinto (`git branch --show-current`).

---

## 3. Backend en Railway

### 3.1 Crear el proyecto

1. Entra en <https://railway.com> → **New Project**.
2. **Deploy from GitHub repo** → autoriza GitHub si es la primera vez → elige
   `pm-backend-strapi`.
3. Railway detecta Node y lee `railway.json` (build/start/healthcheck).

### 3.2 Añadir el volumen

> ⚠️ **Sin volumen no hay persistencia.** Es el error más caro: la app arranca,
> funciona, y al redeployar desaparece todo. Railway borra el sistema de
> archivos del contenedor en cada despliegue.

1. Clic derecho en el servicio → **Attach Volume** (o `Ctrl/Cmd + K` → *Volume*).
2. **Mount path**: `/data`

Con esto queda:

```
/data/data.db      ← SQLite
/data/uploads/     ← media (equivalente a public/uploads)
```

**Cómo comprobar que de verdad se montó** (dentro del contenedor):

```bash
findmnt -T /data
df -h /data
```

- ✅ Aparece `/data` como `TARGET` con un tamaño acotado (~500M en Free).
- ❌ Muestra `/` con 25G → **no hay volumen**, solo una carpeta del contenedor.

El arranque de Strapi también lo avisa en los logs:

```
[persistencia] DATABASE_FILENAME="/data/data.db" NO está sobre un volumen montado...
```

Si ves ese mensaje, los datos se perderán en el próximo despliegue.

### 3.3 Variables de entorno

En el servicio → **Variables** → **Raw Editor**, pega y sustituye los secretos:

```env
NODE_ENV=production
HOST=0.0.0.0

# Debe coincidir con el "target port" del dominio (1337 por defecto aquí).
PORT=1337

PUBLIC_DIR=/data
DATABASE_CLIENT=sqlite
DATABASE_FILENAME=/data/data.db

FRONTEND_URL=https://TU-FRONT.vercel.app,http://localhost:5173

APP_KEYS=CAMBIA_1,CAMBIA_2,CAMBIA_3,CAMBIA_4
API_TOKEN_SALT=CAMBIA_5
ADMIN_JWT_SECRET=CAMBIA_6
JWT_SECRET=CAMBIA_7
TRANSFER_TOKEN_SALT=CAMBIA_8
ENCRYPTION_KEY=CAMBIA_9
```

- **`PORT` y el target port del dominio deben ser el MISMO número.** Aquí se fija
  `PORT=1337` y el dominio viene en 1337 por defecto: coinciden. Si prefieres no
  fijar `PORT`, entonces debes cambiar el target port del dominio al valor que
  Railway inyecte (mira el log `[server] Escuchando en ...`). Mezclar ambos
  valores es la causa del 502.
- **No definas `PUBLIC_URL`**: se deduce de `RAILWAY_PUBLIC_DOMAIN`. Solo hace
  falta si usas dominio propio.
- **No reutilices** los secretos de tu `.env` local.

Generar los secretos en PowerShell:

```powershell
1..9 | ForEach-Object {
  $b = New-Object byte[] 32
  [Security.Cryptography.RandomNumberGenerator]::Fill($b)
  [Convert]::ToBase64String($b)
}
```

Copia las 9 líneas: las 4 primeras son `APP_KEYS` (separadas por comas) y el
resto, una por variable.

### 3.4 Generar dominio y desplegar

1. **Settings → Networking → Generate Domain**.
2. Anota la URL: `https://<algo>.up.railway.app`.
3. **Deploy** (o espera al build automático del push).

El contenedor queda escuchando en el `PORT` que Railway asigna y el healthcheck
`/_health` debe responder **204**.

---

## 4. Frontend en Vercel

1. <https://vercel.com> → **Add New → Project**.
2. Importa `front-pm`.
3. Framework preset: **Vite** (autodetectado).
   - Build Command: `npm run build`
   - Output Directory: `dist`
   - Root Directory: `./`
4. **Environment Variables** (Production y Preview):

   ```
   VITE_API_URL=https://<tu-servicio>.up.railway.app
   VITE_APP_NAME=Primera Mano
   ```

   > `VITE_API_URL` se **incrusta en el build**. Si la cambias, hay que
   > redeployar (no basta con guardar la variable).

5. **Deploy** → obtén `https://<proyecto>.vercel.app`.
6. Vuelve a Railway y **actualiza `FRONTEND_URL`** con ese dominio exacto
   (sin barra final). Sin esto, el navegador bloqueará las peticiones por CORS.

---

## 5. Migrar los datos locales

Tienes dos rutas. La directa suele ser más rápida porque la BD local pesa ~3 MB.

### Opción A — copiar SQLite y uploads directamente (recomendada)

`railway volume files` escribe **directamente en el volumen**, no a través del
contenedor. No hace falta parar el servicio; basta con **reiniciarlo después**
para que Strapi abra el archivo nuevo (mantiene el descriptor abierto del
anterior y no vería los datos hasta reiniciar).

```powershell
npm i -g @railway/cli
railway login
railway link          # elige el proyecto y el servicio del backend

# 1. Sube la base de datos local
railway volume files upload .\.tmp\data.db /data.db

# 2. Sube las imágenes (1660 archivos, ~225 MB)
railway volume files upload .\public\uploads /uploads

# 3. Reinicia el servicio para que Strapi abra la BD nueva
railway service restart
# (equivalente en el dashboard: Deployments → ⋯ → Restart)
```

> ⚠️ **`railway down` NO pausa: elimina el deployment** (*"Remove the most
> recent deployment"*). No borra el volumen ni el servicio, pero deja el
> contenedor inexistente hasta el siguiente despliegue. Si prefieres detenerlo
> de verdad antes de subir, usa `railway scale <region>=0` o el menú
> **⋯ → Remove** del deployment activo, y luego **Deploy** para arrancar.


Las rutas del CLI son **relativas a la raíz del volumen**. Como el volumen está
montado en `/data`, `/data.db` y `/uploads` acaban exactamente donde Strapi los
busca (`/data/data.db` y `/data/uploads`).

Alternativa interactiva: `railway volume browse /` (permite subir y descargar
archivos y carpetas con un explorador).

### Qué viaja dentro de la BD (y no hay que configurar aparte)

Al copiar `data.db` se migran **también**:

- Los **85 permisos de API** de `users-permissions` (61 `authenticated`, 8 `client`, 16 `public`) y los 226 permisos de admin.
- Los **roles** (`Public`, `Authenticated`, `Client`) y la asignación de cada usuario.
- Los **usuarios clientes** y el **usuario administrador** (con su contraseña).
- La configuración de plugins (`users-permissions`, i18n, upload).
- El `default_role`, fijado en **`client`** (el `register` de la tienda ya lo forzaba).

Los **API tokens** viajan como registro, pero su clave deja de validar porque el
hash depende de `API_TOKEN_SALT`, que en producción es distinto. Si usas alguno
fuera de Strapi, **regenéralo** en el admin tras la migración.

### Verificación tras la migración

| Comprobación | Esperado |
|---|---|
| `/admin` | Dice *"Welcome back"* (el admin ya existe) y entra con tu contraseña local |
| Content Manager → Products | 1336 registros |
| `/api/storefront` | 13 categorías, ~70 disponibles, ~73 próximos |
| Imagen de producto (`/uploads/...`) | 200 |
| Users & Permissions → Roles | 61 / 8 / 16 permisos |
| Settings → Users & Permissions → Advanced | Default role = `Client` |


### Opción B — export/import de Strapi

```powershell
# en local, apuntando a la BD local
npx strapi export --file backup-pm

# con el .env apuntando a producción (o desde Railway), importar
npx strapi import -f backup-pm.tar.gz
```

Importante: en la opción B, si subes un `.env` local con
`DATABASE_FILENAME=.tmp/data.db`, estarás importando contra tu propia BD. Hazlo
con variables de entorno apuntando a `/data/data.db` del entorno de producción.

---

## 5.1. Diagnóstico: "Application failed to respond" (502)

Es el error más común. Railway's edge devuelve **502** y el log del contenedor
no registra **ningún** request HTTP. Significa que el tráfico nunca llega a
Strapi: el dominio está apuntando a un puerto donde no hay nada escuchando.

### Cómo confirmarlo en 5 segundos

```powershell
curl.exe -s -D - -o NUL -H "X-Railway-Debug: 1" https://<tu-dominio>.up.railway.app/_health
```

Un 502 **instantáneo** (< 1 s) y `x-railway-fallback: true` = el edge no alcanza
el contenedor. Un arranque en frío, en cambio, tarda 10-60 s.

Y en **Deploy Logs** debe aparecer esta línea (la añade `src/index.js`):

```
[server] Escuchando en http://0.0.0.0:XXXX (PORT=XXXX).
```

Si el puerto de ese log **no coincide** con el *target port* del dominio, ese es
el problema.

### Solución: alinear el puerto

Hay dos caminos. **Elige uno, no ambos.**

### Opción 1 — Fijar `PORT` en 1337 (más rápida, tu dominio ya está en 1337)

En Railway → servicio → **Variables** → añade:

```env
PORT=1337
```

Railway usa el valor de `PORT` también para el healthcheck, así que app, dominio
y healthcheck quedan alineados en 1337. Redeploya y listo.

#### Opción 2 — Dejar que Railway decida y mover el dominio (más idiomática)

1. Deja el servicio **sin** variable `PORT`.
2. Redeploya y copia el número de la línea `[server] Escuchando en ...`.
3. Servicio → **Settings → Networking → Public Networking** → editar el dominio
   → pon **ese** número como target port.

> ⚠️ **Nunca mezcles**: si fijas `PORT=8080` y el dominio apunta a `1337`, vuelve
> el 502. Los dos valores deben ser idénticos.

### Cómo saber cuál es el puerto real

El log de arranque es la fuente de verdad:

```
[server] Escuchando en http://0.0.0.0:8080 (PORT=8080).
```

- Si dice `8080` y el dominio apunta a `1337` → ese es el 502.
- Si dice `1337` y el dominio apunta a `1337` → el problema es otro (ver tabla).

### Otras comprobaciones

| Síntoma | Causa probable |
|---|---|
| 502 instantáneo, sin requests en el log | Target port distinto al `PORT` de la app |
| 502 tras 10-60 s, y luego 204 | Cold start normal del plan Free |
| 502 en `/admin` pero 204 en `/_health` | El admin no se reconstruyó tras cambiar `config/server.js` |
| `Strapi started successfully` y aun así 502 | El proceso salió justo después; revisa **Deploy Logs** completos |

> **Importante:** si cambias `config/server.js`, hay que **reconstruir**. En
> Railway el build ya lo hace en cada push, pero un cambio solo de variables no
> requiere rebuild: basta con redeploy.

---

## 6. Verificación
| Comprobación | Resultado esperado |
|---|---|
| `https://<api>.up.railway.app/_health` | `204 No Content` |
| `https://<api>.up.railway.app/admin` | Carga el panel; crea tu usuario admin |
| Login en el front | Entra sin error de CORS / 401 |
| Recargar `/tienda-online/producto/<id>` | Carga la página (no 404) |
| Subir un producto con imagen y **redeployar** | La imagen sigue visible → volumen OK |
| `https://<api>.up.railway.app/uploads/<archivo>` | Devuelve la imagen |
| Dejar 10 min sin tráfico y volver a entrar | El primer request tarda; el segundo ya es rápido |

Si el login falla con error de CORS:

```
Access to fetch at 'https://<api>.up.railway.app/api/...' from origin
'https://<front>.vercel.app' has been blocked by CORS policy:
No 'Access-Control-Allow-Origin' header is present...
```

Significa que el origen del front **no está en la lista permitida**. El
`config/middlewares.js` imprime al arrancar la lista efectiva:

```
[cors] Orígenes permitidos: https://<front>.vercel.app, http://localhost:5173, ...
```

Si tu dominio no aparece ahí, `FRONTEND_URL` no llegó al contenedor.

**Cómo diagnosticarlo desde fuera, sin adivinar:**

```powershell
curl.exe -s -D - -o NUL -H "Origin: https://tu-front.vercel.app" `
  https://tu-api.up.railway.app/api/storefront | Select-String "access-control"
```

- Devuelve `access-control-allow-origin` → CORS correcto.
- **No** devuelve nada → ese origen está bloqueado.

**Solución:**

1. Railway → Variables → `FRONTEND_URL` = tu dominio exacto de Vercel.
2. Vale con o sin `https://` y con o sin `/` final: el middleware lo normaliza.
3. Para cubrir también las previews de Vercel, usa un comodín:

   ```env
   FRONTEND_URL=https://tu-front.vercel.app,https://*.vercel.app
   ```

   El comodín **no** es un `*` abierto: solo casa con subdominios de
   `vercel.app` (`vercel.app.evil.com` y `notvercel.app` se rechazan).
4. Guarda y espera el redeploy automático.

> Tras cambiar variables de entorno, Railway **reinicia** el servicio. Si el
> log `[cors] Orígenes permitidos:` sigue sin mostrar tu dominio, la variable no
> se guardó en el servicio correcto.

Si el panel `/admin` no carga:

- Revisa que `PUBLIC_URL`/`RAILWAY_PUBLIC_DOMAIN` sea HTTPS.
- Strapi ≥ 5.24 exige HTTPS para las cookies del admin.

---

## 7. Operación

- **El servicio duerme** a los 5-10 min sin tráfico (plan Free de Railway). El
  primer request tarda; el front ya reintenta una vez ante 502/503/504.
- **Crédito**: 5 USD/mes. Si se agota, el servicio se detiene hasta el mes
  siguiente. Para uso continuo, el plan Hobby (5 USD/mes) lo mantiene siempre
  encendido y permite dominio propio.
- **Respaldos**: el volumen es persistente pero no tiene backups automáticos.
  Descarga `data.db` periódicamente:

  ```powershell
  railway volume files download /data.db .\backups\data-$(Get-Date -f yyyyMMdd).db
  ```

  La carpeta `backups/` está en `.gitignore` porque estas copias contienen datos
  personales (emails, hashes de contraseñas) y no deben acabar en el repositorio.

- **Cambios de esquema**: se despliegan con el código (no se editan en
  producción). Cualquier cambio de content-type va por git → push → deploy.
