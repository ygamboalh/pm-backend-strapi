const allowedMediaTypes = [
  'image/*',
  'video/*',
  'audio/*',
  'application/pdf',
  'application/msword',
  'application/vnd.openxmlformats-officedocument.*',
  'text/plain',
  'text/csv',
];

const deniedTypes = [
  'image/svg+xml',
  'application/vnd.microsoft.portable-executable',
  'application/x-msdownload',
  'application/x-msdos-program',
  'application/x-executable',
  'application/x-dosexec',
  'application/x-sh',
  'text/x-shellscript',
  'application/x-mach-binary',
];

module.exports = ({ env }) => {
  const isProduction = env('NODE_ENV') === 'production';

  // Front (Vercel) y API (Railway) viven en dominios distintos. Para que el
  // navegador envíe la cookie httpOnly del refresh token, en producción debe
  // ser SameSite=None + Secure. En local (HTTP) SameSite=None no funciona.
  const refreshCookie = isProduction
    ? { sameSite: 'none', secure: true }
    : { sameSite: 'lax', secure: false };

  return {
    'users-permissions': {
      config: {
        jwtManagement: 'refresh',
        sessions: {
          httpOnly: true,
          cookie: refreshCookie,
        },
      },
    },
    upload: {
      config: {
        security: {
          allowedTypes: allowedMediaTypes,
          deniedTypes,
        },
      },
    },
  };
};
