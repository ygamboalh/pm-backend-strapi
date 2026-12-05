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

1. Clic derecho en el servicio → **Attach Volume** (o `Ctrl/Cmd + K` → *Volume*).
2. **Mount path**: `/data`

Con esto queda:

```
/data/data.db      ← SQLite
/data/uploads/     ← media (equivalente a public/uploads)
```

### 3.3 Variables de entorno

En el servicio → **Variables** → **Raw Editor**, pega y sustituye los secretos:

```env
NODE_ENV=production
HOST=0.0.0.0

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

- **No definas `PORT`**: Railway lo inyecta y `config/server.js` lo lee.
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

> Hazlo con el servicio **parado**: si Strapi tiene la BD abierta mientras la
> reemplazas, el archivo puede quedar inconsistente. El volumen conserva el
> contenido entre despliegues, así que no pierdes nada al parar.

```powershell
npm i -g @railway/cli
railway login
railway link          # elige el proyecto y el servicio del backend

# 1. Deja el servicio parado (botón Pause en Railway, o:)
railway down

# 2. Sube la base de datos local
railway volume files upload .\.tmp\data.db /data.db

# 3. Sube las imágenes (1660 archivos, ~225 MB)
railway volume files upload .\public\uploads /uploads

# 4. Vuelve a arrancar (Redeploy desde el dashboard)
```

Las rutas del CLI son **relativas a la raíz del volumen**. Como el volumen está
montado en `/data`, `/data.db` y `/uploads` acaban exactamente donde Strapi los
busca (`/data/data.db` y `/data/uploads`).

Alternativa interactiva: `railway volume browse /` (permite subir y descargar
archivos y carpetas con un explorador).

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

- Revisa que `FRONTEND_URL` en Railway tenga el dominio **exacto** de Vercel
  (https, sin `/` final).
- Tras cambiarlo, Railway redeploya solo; espera a que termine.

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

- **Cambios de esquema**: se despliegan con el código (no se editan en
  producción). Cualquier cambio de content-type va por git → push → deploy.
