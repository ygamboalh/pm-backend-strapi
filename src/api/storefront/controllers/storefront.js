'use strict';

function isInStock(product) {
  const vendor = (product.takenByVendor || '').trim();
  return !vendor || vendor === 'En stock' || vendor === 'No asignado';
}

function hasActiveReservation(product) {
  if (!product.reservedUntil) return false;

  const reservedUntil = new Date(product.reservedUntil).getTime();
  return Number.isFinite(reservedUntil) && reservedUntil > Date.now();
}

function mediaUrl(media) {
  if (!media) return null;
  return (
    media.formats?.small?.url ||
    media.formats?.thumbnail?.url ||
    media.url ||
    null
  );
}

function mediaLargeUrl(media) {
  if (!media) return null;
  return (
    media.formats?.large?.url ||
    media.url ||
    media.formats?.medium?.url ||
    media.formats?.small?.url ||
    null
  );
}

function mediaThumbUrl(media) {
  if (!media) return null;
  return (
    media.formats?.thumbnail?.url ||
    media.formats?.small?.url ||
    media.url ||
    null
  );
}

function mapProduct(product, status, usdPrice) {
  const usd = Number(usdPrice) || 0;
  const shopPrice = Number(product.shopPrice) || 0;
  const poundPrice = Number(product.poundPrice) || 0;
  const weight = Number(product.weight) || 0;
  const gainPercent = Number(product.gainPercent) || 0;
  const sellPrice = Number(product.sellPrice) || 0;

  const cost = Math.round(shopPrice * usd * 1.12 + weight * poundPrice * usd);
  // gainPercent es el margen sobre el precio de venta: precio = coste / (1 - margen).
  const suggested =
    cost > 0 && gainPercent < 100
      ? Math.round(cost / (1 - gainPercent / 100))
      : 0;
  const rounded = Math.round(suggested / 1000) * 1000;
  // La tienda muestra el precio de venta definido en el producto; solo si no
  // existe se calcula con el USD actual.
  const price = sellPrice > 0 ? sellPrice : rounded > 0 ? rounded : suggested;

  const zelleRate = usd - 20;
  const priceZelle =
    zelleRate > 0 && price > 0 ? Math.ceil(price / zelleRate) : null;

  const rawDiscount = Number(product.discountAplicable) || 0;
  const discountPercent =
    status === 'available' &&
    Boolean(product.isInDiscount) &&
    rawDiscount > 0
      ? Math.min(100, Math.max(0, rawDiscount))
      : 0;

  return {
    id: product.documentId,
    publicCode: product.publicCode || null,
    description: product.productDescription || 'Producto',
    longDescription: product.longDescription || null,
    category: product.category || 'Otros',
    condition: product.condition || null,
    price,
    outPrice: Number(product.outPrice) || null,
    priceZelle,
    image: mediaUrl(product.productImage?.[0]),
    imageThumb: mediaThumbUrl(product.productImage?.[0]),
    imageLarge: mediaLargeUrl(product.productImage?.[0]),
    videoUrl: product.videoUrl || null,
    status,
    discountPercent,
    inDiscount: discountPercent > 0,
    freeShipping: Boolean(product.freeShipping),
    reserved: hasActiveReservation(product),
  };
}

function mapEncargar(item) {
  const image = item.productImage;

  return {
    id: item.documentId,
    publicCode: item.publicCode || null,
    encargarId: item.encargarId,
    name: item.productName || 'Producto por encargo',
    description: item.productDescription || '',
    category: item.category || '',
    shopName: item.shopName || '',
    link: item.productLink || '',
    image: mediaUrl(image),
    imageThumb: mediaThumbUrl(image),
    imageLarge: mediaLargeUrl(image),
    weight: Number(item.weight) || 0,
    sentBy: item.sentBy || '',
    deliveredTime: Number(item.deliveredTime) || 0,
    postedDate: item.postedDate || null,
  };
}

function productShareStatus(product) {
  if (!product) return 'unavailable';

  if (
    isInStock(product) &&
    ['Recibido', 'Disponible'].includes(product.deliveredStatus)
  ) {
    return 'available';
  }

  if (
    ['Comprado', 'Enviado'].includes(product.deliveredStatus) &&
    !hasActiveReservation(product)
  ) {
    return 'coming';
  }

  return 'unavailable';
}

function absoluteMediaUrl(ctx, media) {
  const path = mediaLargeUrl(media) || mediaUrl(media);
  if (!path) return null;
  if (/^https?:\/\//i.test(path)) return path;

  const base = strapi.config.get('server.url') || ctx.request.origin;

  return `${String(base).replace(/\/+$/, '')}${path.startsWith('/') ? '' : '/'}${path}`;
}

function productShareDescription(product, status) {
  const category = product.category || 'Otros';
  const label =
    status === 'available'
      ? 'Disponible ahora'
      : status === 'coming'
        ? 'Próximamente'
        : 'No disponible';

  return `${category} · ${label}`;
}

async function findShareableProduct(strapi, product) {
  if (productShareStatus(product) !== 'unavailable') return product;

  // La unidad compartida pudo venderse mientras otras idénticas siguen
  // disponibles. En ese caso se enlaza a la primera que aún se pueda mostrar.
  const siblings = await strapi.documents('api::product.product').findMany({
    status: 'published',
    filters: {
      category: product.category || 'Otros',
      productDescription: product.productDescription || 'Producto',
    },
    populate: ['productImage'],
    sort: ['productCreatedAt:desc'],
    limit: 200,
  });

  return (
    (siblings || []).find(
      (item) =>
        item.documentId !== product.documentId &&
        productShareStatus(item) !== 'unavailable',
    ) || null
  );
}

const STORE_PUBLIC_URL = (
  process.env.STORE_PUBLIC_URL || 'https://www.pm-niquero.com'
).replace(/\/+$/, '');

const FALLBACK_OG_IMAGE =
  'https://pm-backend-strapi-production.up.railway.app/uploads/og_image_4585d28e96.png';

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function renderSharePage(data, rawCode) {
  const available = Boolean(data?.available);
  const title = data?.title || 'Producto no disponible';
  const description =
    data?.description ||
    'Este producto ya no está disponible. Mira el catálogo actualizado en Primera Mano.';
  const image = data?.image || FALLBACK_OG_IMAGE;
  const shareUrl = `${STORE_PUBLIC_URL}/p/${encodeURIComponent(rawCode)}`;
  const target = data?.storePath
    ? `${STORE_PUBLIC_URL}${data.storePath}`
    : `${STORE_PUBLIC_URL}/tienda-online`;

  const safeTitle = escapeHtml(title);
  const safeMetaTitle = escapeHtml('Primera Mano Niquero');
  const safeDescription = escapeHtml(description);
  const safeImage = escapeHtml(image);
  const safeShareUrl = escapeHtml(shareUrl);
  const safeTarget = escapeHtml(target);

  return `<!doctype html>
<html lang="es">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>${safeMetaTitle}</title>
    <meta name="description" content="${safeDescription}" />

    <meta property="og:type" content="website" />
    <meta property="og:site_name" content="Primera Mano Niquero" />
    <meta property="og:title" content="${safeMetaTitle}" />
    <meta property="og:description" content="${safeDescription}" />
    <meta property="og:image" content="${safeImage}" />
    <meta property="og:image:secure_url" content="${safeImage}" />
    <meta property="og:url" content="${safeShareUrl}" />
    <meta property="og:locale" content="es_ES" />

    <meta name="twitter:card" content="summary_large_image" />
    <meta name="twitter:title" content="${safeMetaTitle}" />
    <meta name="twitter:description" content="${safeDescription}" />
    <meta name="twitter:image" content="${safeImage}" />

    ${
      available
        ? `<script>window.location.replace(${JSON.stringify(target)});</script>`
        : '<meta name="robots" content="noindex" />'
    }
    <style>
      * { box-sizing: border-box; }
      body { margin: 0; min-height: 100vh; display: flex; align-items: center; justify-content: center; padding: 24px; background: #f6f4ef; color: #1f2937; font-family: system-ui, -apple-system, Segoe UI, sans-serif; }
      main { width: 100%; max-width: 420px; overflow: hidden; border-radius: 24px; background: #fff; border: 1px solid #e5e1d8; box-shadow: 0 20px 40px -30px rgba(15, 23, 42, .45); }
      .image { width: 100%; aspect-ratio: 4 / 3; object-fit: cover; background: #efece4; display: block; }
      .content { padding: 20px; }
      .eyebrow { margin: 0; font-size: 11px; font-weight: 700; letter-spacing: .08em; text-transform: uppercase; color: #8a8271; }
      h1 { margin: 6px 0 0; font-size: 20px; line-height: 1.3; }
      p { margin: 8px 0 0; font-size: 14px; color: #5b6472; }
      a.button { display: flex; align-items: center; justify-content: center; height: 44px; margin-top: 18px; border-radius: 12px; background: #1d4ed8; color: #fff; font-size: 14px; font-weight: 600; text-decoration: none; }
    </style>
  </head>
  <body>
    <main>
      <img class="image" src="${safeImage}" alt="${safeTitle}" />
      <div class="content">
        <p class="eyebrow">Primera Mano Niquero</p>
        <h1>${safeTitle}</h1>
        <p>${safeDescription}</p>
        <a class="button" href="${safeTarget}">
          ${available ? 'Abrir en la tienda' : 'Ver otros productos'}
        </a>
      </div>
    </main>
  </body>
</html>`;
}

async function resolveShareData(ctx, rawCode) {
  const code = String(rawCode || '')
    .trim()
    .toLowerCase();

  if (!/^[a-z0-9]{6,16}$/.test(code)) return null;

  const [product] = await strapi
    .documents('api::product.product')
    .findMany({
      status: 'published',
      filters: { publicCode: code },
      populate: ['productImage'],
      limit: 1,
    });

  if (product) {
    const shareable = await findShareableProduct(strapi, product);
    const target = shareable || product;
    const status = shareable ? productShareStatus(shareable) : 'unavailable';

    return {
      type: 'product',
      status,
      available: Boolean(shareable),
      title: target.productDescription || 'Producto',
      category: target.category || 'Otros',
      description: productShareDescription(target, status),
      image: absoluteMediaUrl(ctx, target.productImage?.[0]),
      storePath: `/tienda-online/producto/${target.documentId}`,
    };
  }

  const [encargo] = await strapi
    .documents('api::encargar.encargar')
    .findMany({
      status: 'published',
      filters: { publicCode: code },
      populate: ['productImage'],
      limit: 1,
    });

  if (encargo) {
    const available = encargo.isActive !== false;
    const category = encargo.category || 'Por encargo';

    return {
      type: 'encargo',
      status: available ? 'available' : 'unavailable',
      available,
      title: encargo.productName || 'Producto por encargo',
      category,
      description: available
        ? `${category} · Producto por encargo`
        : `${category} · No disponible`,
      image: absoluteMediaUrl(ctx, encargo.productImage),
      storePath: `/tienda-online?tab=encargar&item=${encodeURIComponent(
        code,
      )}`,
    };
  }

  return null;
}

module.exports = {
  async share(ctx) {
    const data = await resolveShareData(ctx, ctx.params.code);

    if (!data) {
      ctx.status = 404;
      ctx.body = {
        data: null,
        error: { message: 'Producto no disponible' },
      };
      return;
    }

    ctx.body = { data };
  },

  async page(ctx) {
    const data = await resolveShareData(ctx, ctx.params.code);

    ctx.set('Content-Type', 'text/html; charset=utf-8');
    // Strapi aplica una CSP global que bloquea scripts inline. Esta página
    // solo usa un script propio para redirigir, así que se permite aquí.
    ctx.set(
      'Content-Security-Policy',
      "default-src 'none'; img-src https: data:; style-src 'unsafe-inline'; script-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
    );
    ctx.set(
      'Cache-Control',
      'public, max-age=0, s-maxage=300, stale-while-revalidate=86400',
    );
    ctx.status = 200;
    ctx.body = renderSharePage(data, ctx.params.code);
  },

  async index(ctx) {
    const [configurations, products, types, encargars] = await Promise.all([
      strapi.documents('api::configuration.configuration').findMany({
        status: 'published',
        sort: ['configCreatedAt:desc'],
        limit: 1,
      }),
      strapi.documents('api::product.product').findMany({
        status: 'published',
        populate: ['productImage'],
        sort: ['productCreatedAt:desc'],
        limit: 1000,
      }),
      strapi.documents('api::types.types').findMany({
        status: 'published',
        sort: ['typeId:asc'],
        limit: 100,
      }),
      strapi.documents('api::encargar.encargar').findMany({
        status: 'published',
        populate: ['productImage'],
        sort: ['postedDate:desc'],
        limit: 200,
      }),
    ]);

    const configuration = configurations[0] || {};
    const visibleProducts = (products || []).filter(
      (product) => product.category !== 'Conjunto',
    );

    const resourceFolders = await strapi.db
      .query('plugin::upload.folder')
      .findMany({
        where: { name: { $in: ['resource', 'resources'] } },
        select: ['path'],
      });
    const resourcePaths = (resourceFolders || []).map((folder) => folder.path);
    const resourceFiles =
      resourcePaths.length > 0
        ? await strapi.db.query('plugin::upload.file').findMany({
            where: { folderPath: { $in: resourcePaths } },
            orderBy: { name: 'asc' },
          })
        : [];

    const available = visibleProducts
      .filter(
        (product) =>
          ['Recibido', 'Disponible'].includes(product.deliveredStatus) &&
          isInStock(product),
      )
      .map((product) => mapProduct(product, 'available', configuration.usdPrice));

    const coming = visibleProducts
      .filter(
        (product) =>
          // "Comprado" (aún sin enviar) y "Enviado" (en tránsito) se muestran
          // igual en la tienda: como productos que están por llegar.
          ['Comprado', 'Enviado'].includes(product.deliveredStatus) &&
          !hasActiveReservation(product),
      )
      .sort((left, right) => {
        const leftDate = new Date(
          left.buyDate || left.productCreatedAt || 0,
        ).getTime();
        const rightDate = new Date(
          right.buyDate || right.productCreatedAt || 0,
        ).getTime();
        return (leftDate || 0) - (rightDate || 0);
      })
      .map((product) => mapProduct(product, 'coming', configuration.usdPrice));

    const categories = (types || [])
      .map((type) => type.description)
      .filter(Boolean)
      .filter((description) => description !== 'Conjunto');

    ctx.body = {
      whatsappNumber: configuration.contactPhone || '',
      generalMessage: configuration.generalMessage || '',
      transferPercent: Number(configuration.transferPercent) || 0,
      localDeliveryTax: Number(configuration.localDeliveryTax) || 0,
      localFarDeliveryTax: Number(configuration.localFarDeliveryTax) || 0,
      farDeliveryTax: Number(configuration.farDeliveryTax) || 0,
      categories,
      resources: (resourceFiles || []).map((file) => ({
        name: file.name,
        url: mediaLargeUrl(file) || file.url,
        thumb: mediaThumbUrl(file) || file.url,
      })),
      available,
      coming,
      encargar: (encargars || [])
        .filter((item) => item.isActive !== false)
        .map((item) => mapEncargar(item)),
    };
  },
};
