const DEFAULT_FRONTEND_ORIGINS = ['http://localhost:5173', 'http://localhost:4173'];

/**
 * Normaliza un origen/patrón para que `front-pm.vercel.app`,
 * `https://front-pm.vercel.app/` y `https://front-pm.vercel.app` sean
 * equivalentes. Evita el fallo más común al configurar FRONTEND_URL a mano.
 */
function normalizeOrigin(value) {
  const raw = String(value ?? '').trim();
  if (!raw) return '';

  const withProtocol = /^https?:\/\//i.test(raw) ? raw : `https://${raw}`;

  return withProtocol.replace(/\/+$/, '');
}

/**
 * Convierte un patrón con `*` en una expresión regular. Permite cubrir las
 * previews de Vercel (`https://*.vercel.app`) sin listar cada despliegue.
 */
function patternToRegex(pattern) {
  const escaped = pattern
    .replace(/[.+?^${}()|[\]\\]/g, '\\$&')
    .replace(/\*/g, '[^/]+');

  return new RegExp(`^${escaped}$`, 'i');
}

/**
 * Devuelve la función `origin` que espera Strapi. Recibe el contexto de Koa y
 * debe devolver el origen permitido (o cadena vacía para bloquearlo).
 */
function buildOriginMatcher(env) {
  const configured = env('FRONTEND_URL');

  const patterns = [
    ...(configured ? String(configured).split(',') : []),
    ...DEFAULT_FRONTEND_ORIGINS,
  ]
    .map(normalizeOrigin)
    .filter(Boolean);

  const matchers = [...new Set(patterns)].map((pattern) => ({
    pattern,
    regex: patternToRegex(pattern),
  }));

  // Solo en producción, para no ensuciar la consola en desarrollo.
  if (env('NODE_ENV') === 'production') {
    console.log(
      `[cors] Orígenes permitidos: ${matchers.map((m) => m.pattern).join(', ') || '(ninguno)'}`,
    );
  }

  return (ctx) => {
    const requestOrigin = ctx.get('Origin');

    if (!requestOrigin) return '';

    const allowed = matchers.some(({ regex }) => regex.test(requestOrigin));

    // Strapi compara el valor devuelto contra el Origin de la petición; devolver
    // el propio origen equivale a "permitido".
    return allowed ? requestOrigin : '';
  };
}

module.exports = ({ env }) => [
  'strapi::logger',
  'strapi::errors',
  {
    name: 'strapi::security',
    config: {
      contentSecurityPolicy: {
        useDefaults: true,
        directives: {
          'connect-src': ["'self'", 'https:'],
          'img-src': ["'self'", 'data:', 'blob:', 'https:'],
          'media-src': ["'self'", 'data:', 'blob:', 'https:'],
          upgradeInsecureRequests: null,
        },
      },
    },
  },
  {
    name: 'strapi::cors',
    config: {
      // El frontend (Vercel) y la API (Railway) están en dominios distintos, así
      // que el origen no puede ser '*' cuando se envían cookies.
      origin: buildOriginMatcher(env),
      credentials: true,
      methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'],
      headers: ['Content-Type', 'Authorization', 'Origin', 'Accept'],
      keepHeadersOnError: true,
    },
  },
  'strapi::poweredBy',
  'strapi::query',
  'strapi::body',
  'strapi::session',
  'strapi::favicon',
  'strapi::public',
];
