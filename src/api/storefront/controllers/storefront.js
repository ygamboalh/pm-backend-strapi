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
  };
}

function mapEncargar(item, usdPrice) {
  const image = item.productImage;
  const usd = Number(usdPrice) || 0;
  const finalPrice = Number(item.finalPrice) || 0;
  const zelleRate = usd - 20;
  const priceZelle =
    zelleRate > 0 && finalPrice > 0
      ? Math.ceil(finalPrice / zelleRate)
      : null;

  return {
    id: item.documentId,
    encargarId: item.encargarId,
    name: item.productName || 'Producto por encargo',
    description: item.productDescription || '',
    category: item.category || '',
    shopName: item.shopName || '',
    link: item.productLink || '',
    image: mediaUrl(image),
    imageThumb: mediaThumbUrl(image),
    imageLarge: mediaLargeUrl(image),
    shopPrice: Number(item.shopPrice) || 0,
    finalPrice,
    priceZelle,
    weight: Number(item.weight) || 0,
    sentBy: item.sentBy || '',
    deliveredTime: Number(item.deliveredTime) || 0,
    postedDate: item.postedDate || null,
  };
}

module.exports = {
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
          isInStock(product) &&
          !hasActiveReservation(product),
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
        .map((item) => mapEncargar(item, configuration.usdPrice)),
    };
  },
};
