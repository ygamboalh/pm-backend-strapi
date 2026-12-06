const fs = require('fs');
const path = require('path');

const appRoot = path.join(__dirname, '..');

/** Ruta absoluta de la carpeta pública (media) configurada por entorno. */
function resolvePublicDir(env) {
  const configured = env('PUBLIC_DIR', 'public');
  return path.isAbsolute(configured) ? configured : path.join(appRoot, configured);
}

module.exports = ({ env }) => {
  const publicDir = resolvePublicDir(env);

  // Strapi (y el provider local de media) exigen que `uploads` exista al
  // arrancar. En producción vive dentro de un volumen persistente, que puede
  // estar vacío en el primer despliegue.
  try {
    fs.mkdirSync(path.join(publicDir, 'uploads'), { recursive: true });
  } catch (error) {
    // En un sistema de solo lectura (por ejemplo durante el build en un PaaS)
    // no debe romper la compilación del panel de administración.
    console.warn(`[server] No se pudo crear ${publicDir}/uploads: ${error.message}`);
  }

  // URL pública con la que Strapi construye enlaces absolutos (media, emails,
  // providers). Railway expone el dominio del servicio en RAILWAY_PUBLIC_DOMAIN.
  const railwayDomain = env('RAILWAY_PUBLIC_DOMAIN');
  const publicUrl = env('PUBLIC_URL') || (railwayDomain ? `https://${railwayDomain}` : '');

  return {
    host: env('HOST', '0.0.0.0'),
    // Railway inyecta PORT. Se fija 1337 como respaldo porque es el "target
    // port" que trae el dominio por defecto: si ambos no coinciden, el edge
    // devuelve 502. El log de arranque (src/index.js) imprime el valor real.
    port: env.int('PORT', 1337),
    url: publicUrl,
    // Railway está detrás de un proxy TLS: hay que confiar en las cabeceras
    // X-Forwarded-* para que las cookies `secure` y las IPs reales funcionen.
    proxy: {
      koa: true,
    },
    dirs: {
      public: publicDir,
    },
    app: {
      keys: env.array('APP_KEYS'),
    },
    webhooks: {
      populateRelations: env.bool('WEBHOOKS_POPULATE_RELATIONS', false),
    },
  };
};
