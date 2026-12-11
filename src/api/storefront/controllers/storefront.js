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
  const suggested =
    cost > 0 ? Math.round(cost * (1 + gainPercent / 100)) : 0;
  const rounded = Math.round(suggested / 1000) * 1000;
  // La tienda muestra el precio de venta definido en el producto; solo si no
  // existe se calcula con el USD actual.
  const price = sellPrice > 0 ? sellPrice : rounded > 0 ? rounded : suggested;

  const zelleRate = usd - 20;
  const priceZelle =
    zelleRate > 0 && price > 0 ? Math.ceil(price / zelleRate) : null;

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
    discountPercent: product.isInDiscount
      ? Number(product.discountAplicable) || 0
      : 0,
    inDiscount: Boolean(product.isInDiscount),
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

module.exports = {
  async share(ctx) {
    const code = String(ctx.params.code || '')
      .trim()
      .toLowerCase();

    if (!/^[a-z0-9]{6,16}$/.test(code)) {
      return ctx.notFound('Enlace no válido');
    }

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

      ctx.body = {
        data: {
          type: 'product',
          status,
          available: Boolean(shareable),
          title: target.productDescription || 'Producto',
          category: target.category || 'Otros',
          description: productShareDescription(target, status),
          image: absoluteMediaUrl(ctx, target.productImage?.[0]),
          storePath: `/tienda-online/producto/${target.documentId}`,
        },
      };
      return;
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

      ctx.body = {
        data: {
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
        },
      };
      return;
    }

    ctx.status = 404;
    ctx.body = {
      data: null,
      error: { message: 'Producto no disponible' },
    };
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
