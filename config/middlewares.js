const DEFAULT_FRONTEND_ORIGINS = ['http://localhost:5173', 'http://localhost:4173'];

/**
 * Orígenes permitidos para el frontend. Se configuran con FRONTEND_URL
 * (acepta una lista separada por comas).
 */
function resolveOrigins(env) {
  const configured = env('FRONTEND_URL');
  const origins = configured
    ? configured
        .split(',')
        .map((value) => value.trim())
        .filter(Boolean)
    : [];

  return [...new Set([...origins, ...DEFAULT_FRONTEND_ORIGINS])];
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
      origin: resolveOrigins(env),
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
