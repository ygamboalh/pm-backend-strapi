'use strict';

const crypto = require('crypto');

const USER_UID = 'plugin::users-permissions.user';
const ORDER_UID = 'api::order.order';
const PRODUCT_UID = 'api::product.product';
const RESERVATION_HOURS = 24;
const ORDER_STATUSES = ['Pendiente', 'Confirmada', 'Cancelada', 'Entregada'];

function normalizeText(value) {
  return String(value ?? '').trim();
}

function firstMedia(value) {
  return Array.isArray(value) ? value[0] ?? null : value ?? null;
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

function buildOrderCode() {
  return `PED-${Date.now().toString(36).toUpperCase()}-${crypto
    .randomBytes(2)
    .toString('hex')
    .toUpperCase()}`;
}

function computeStorePrice(product, configuration) {
  const sellPrice = Number(product.sellPrice) || 0;

  // Se usa el precio de venta normal del producto. El cálculo con el USD
  // actual solo aplica cuando el producto no tiene precio definido.
  if (sellPrice > 0) return sellPrice;

  const usd = Number(configuration?.usdPrice) || 0;
  const shopPrice = Number(product.shopPrice) || 0;
  const poundPrice = Number(product.poundPrice) || 0;
  const weight = Number(product.weight) || 0;
  const gainPercent = Number(product.gainPercent) || 0;

  const cost = Math.round(shopPrice * usd * 1.12 + weight * poundPrice * usd);
  const suggested =
    cost > 0 ? Math.round(cost * (1 + gainPercent / 100)) : 0;
  const rounded = Math.round(suggested / 1000) * 1000;

  return rounded > 0 ? rounded : suggested;
}

function mapOrder(order) {  return {
    id: order.documentId,
    code: order.orderCode,
    status: order.status,
    clientDocumentId: order.clientDocumentId,
    clientName: order.clientName || '',
    clientPhoneNumber: order.clientPhoneNumber || '',
    productDocumentId: order.productDocumentId,
    productName: order.productName || 'Producto',
    productCategory: order.productCategory || '',
    productPrice: Number(order.productPrice) || 0,
    basePrice: Number(order.basePrice) || 0,
    discountPercent: Number(order.discountPercent) || 0,
    discountAmount: Number(order.discountAmount) || 0,
    discountLabel: order.discountLabel || '',
    pointsEarned: Number(order.pointsEarned) || 0,
    image: mediaUrl(firstMedia(order.productImage)),
    note: order.note || '',
    deliveryAddress: order.deliveryAddress || '',
    reservationExpiresAt: order.reservationExpiresAt || null,
    confirmedAt: order.confirmedAt || null,
    deliveredAt: order.deliveredAt || null,
    cancelledAt: order.cancelledAt || null,
    createdAt: order.createdAt || null,
    updatedAt: order.updatedAt || null,
  };
}

async function getAuthUser(ctx) {
  const authUser = ctx.state.user;

  if (!authUser) {
    ctx.throw(401, 'Inicia sesión para continuar');
  }

  const user = await strapi.db.query(USER_UID).findOne({
    where: { id: authUser.id },
  });

  if (!user) {
    ctx.throw(404, 'No se encontró tu cuenta');
  }

  return user;
}

async function releaseExpiredReservations() {
  const now = new Date().toISOString();

  await strapi.db.query(PRODUCT_UID).updateMany({
    where: { reservedUntil: { $lt: now } },
    data: { reservedUntil: null, reservedForOrder: null },
  });
}

function hasActiveReservation(product) {
  if (!product?.reservedUntil) return false;

  const reservedUntil = new Date(product.reservedUntil).getTime();
  return Number.isFinite(reservedUntil) && reservedUntil > Date.now();
}

async function expireStaleOrders() {
  const now = new Date().toISOString();
  const expired = await strapi.db.query(ORDER_UID).findMany({
    where: {
      status: 'Pendiente',
      reservationExpiresAt: { $lt: now },
    },
    limit: 200,
  });

  for (const order of expired || []) {
    await releaseProductReservation(order);
    await strapi.db.query(ORDER_UID).update({
      where: { documentId: order.documentId },
      data: { status: 'Cancelada', cancelledAt: now },
    });
  }
}

async function releaseReservation(orderCode) {
  await strapi.db.query(PRODUCT_UID).updateMany({
    where: { reservedForOrder: orderCode },
    data: { reservedUntil: null, reservedForOrder: null },
  });
}

async function releaseProductReservation(order) {
  await strapi.db.query(PRODUCT_UID).updateMany({
    where: {
      documentId: order.productDocumentId,
      reservedForOrder: order.orderCode,
    },
    data: { reservedUntil: null, reservedForOrder: null },
  });
}

async function registerDeliveredSale(order) {
  const product = await strapi
    .documents(PRODUCT_UID)
    .findOne({ documentId: order.productDocumentId, status: 'published' });

  const now = new Date().toISOString();
  const price = Number(order.productPrice) || 0;
  const totalCost = Number(product?.totalCost) || 0;

  await strapi.db.query(PRODUCT_UID).updateMany({
    where: { documentId: order.productDocumentId },
    data: {
      deliveredStatus: 'Vendido',
      soldDate: now,
      soldPrice: price,
      soldToClient: order.clientPhoneNumber,
      gainReal: price - totalCost,
      reservedUntil: null,
      reservedForOrder: null,
    },
  });

  if (price > 0 && order.productCategory !== 'Conjunto') {
    const cashQuery = strapi.db.query('api::cash.cash');
    const previous = await cashQuery.findMany({
      orderBy: { movementDate: 'desc' },
      limit: 1,
    });
    const previousBalance = Number(previous?.[0]?.resto) || 0;

    await cashQuery.create({
      data: {
        gasto: 0,
        ganancia: price,
        resto: previousBalance + price,
        motivoGasto: '',
        motivoGanancia: `Venta-${order.productCategory || 'Producto'}-${order.productName || ''}`,
        movementDate: now,
      },
    });
  }
}

function resolveClientDiscount(user) {
  const options = [
    {
      percent: Number(user?.firstDiscount) || 0,
      label: 'Descuento primera compra',
    },
    {
      percent: Number(user?.bronceDiscount) || 0,
      label: 'Descuento Bronce',
    },
    {
      percent: Number(user?.silverDiscount) || 0,
      label: 'Descuento Plata',
    },
    {
      percent: Number(user?.goldDiscount) || 0,
      label: 'Descuento Oro',
    },
  ];

  return options.reduce(
    (best, option) => (option.percent > best.percent ? option : best),
    { percent: 0, label: '' },
  );
}

async function applyLoyaltyOnDelivery(order) {
  const user = await strapi.db.query(USER_UID).findOne({
    where: { documentId: order.clientDocumentId },
  });

  if (!user) return 0;

  const price = Number(order.productPrice) || 0;
  const points = Math.floor(price / 100);
  const totalPurchases = (Number(user.clientTotalPurchases) || 0) + 1;
  const earnedPoints = (Number(user.earnedPoints) || 0) + points;
  const currentCategory = normalizeText(user.clientCategory);
  const usedDiscount = normalizeText(order.discountLabel).toLowerCase();
  const wasRegistered =
    !currentCategory || currentCategory.toLowerCase() === 'registrado';

  let category = currentCategory || 'Registrado';
  let bronceDiscount = Number(user.bronceDiscount) || 0;
  let silverDiscount = Number(user.silverDiscount) || 0;
  let goldDiscount = Number(user.goldDiscount) || 0;

  if (wasRegistered) {
    category = 'Bronce';
    bronceDiscount = Math.max(bronceDiscount, 2);
  } else if (
    category.toLowerCase() === 'bronce' &&
    earnedPoints >= 1000
  ) {
    category = 'Plata';
    silverDiscount = Math.max(silverDiscount, 5);
  } else if (
    category.toLowerCase() === 'plata' &&
    earnedPoints >= 2000
  ) {
    category = 'Oro';
    goldDiscount = Math.max(goldDiscount, 10);
  }

  if (usedDiscount.includes('bronce')) bronceDiscount = 0;
  if (usedDiscount.includes('plata')) silverDiscount = 0;
  if (usedDiscount.includes('oro')) goldDiscount = 0;

  await strapi.db.query(USER_UID).update({
    where: { id: user.id },
    data: {
      clientTotalPurchases: totalPurchases,
      clientCategory: category,
      firstDiscount: 0,
      bronceDiscount,
      silverDiscount,
      goldDiscount,
      earnedPoints,
    },
  });

  const referalCode = normalizeText(user.referalCode);
  if (referalCode) {
    const referrer = await strapi.db.query(USER_UID).findOne({
      where: { givenReferalCode: referalCode },
    });

    if (referrer && referrer.id !== user.id) {
      await strapi.db.query(USER_UID).update({
        where: { id: referrer.id },
        data: {
          earnedPoints: (Number(referrer.earnedPoints) || 0) + points,
        },
      });
    }
  }

  return points;
}

async function findOrder(documentId) {
  return strapi.db.query(ORDER_UID).findOne({
    where: { documentId },
    populate: ['productImage'],
  });
}

module.exports = {
  async create(ctx) {
    const user = await getAuthUser(ctx);
    const body = ctx.request.body?.data ?? ctx.request.body ?? {};
    const productDocumentId = normalizeText(body.productDocumentId);
    const deliveryAddress = normalizeText(body.deliveryAddress);
    const phone =
      normalizeText(body.phone) || normalizeText(user.clientPhoneNumber);

    if (!productDocumentId) {
      ctx.throw(400, 'Selecciona un producto');
    }

    if (deliveryAddress.length < 5) {
      ctx.throw(400, 'Escribe tu dirección de entrega');
    }

    if (!phone) {
      ctx.throw(400, 'Añade tu teléfono en el perfil antes de comprar');
    }

    await releaseExpiredReservations();
    await expireStaleOrders();

    const product = await strapi.documents(PRODUCT_UID).findOne({
      documentId: productDocumentId,
      status: 'published',
      populate: ['productImage'],
    });

    if (!product) {
      ctx.throw(404, 'El producto ya no está disponible');
    }

    const vendor = normalizeText(product.takenByVendor);
    const available =
      ['Recibido', 'Disponible'].includes(product.deliveredStatus) &&
      (!vendor || vendor === 'En stock' || vendor === 'No asignado');

    if (!available) {
      ctx.throw(409, 'El producto ya no está disponible');
    }

    const configurations = await strapi
      .documents('api::configuration.configuration')
      .findMany({
        status: 'published',
        sort: ['configCreatedAt:desc'],
        limit: 1,
      });
    const configuration = configurations?.[0] ?? null;
    const basePrice = computeStorePrice(product, configuration);

    if (basePrice <= 0) {
      ctx.throw(400, 'El producto todavía no tiene un precio de venta');
    }

    const activeDiscounts = await strapi.db.query(ORDER_UID).count({
      where: {
        clientDocumentId: user.documentId || String(user.id),
        status: { $in: ['Pendiente', 'Confirmada'] },
        discountPercent: { $gt: 0 },
      },
    });
    const clientDiscount = resolveClientDiscount(user);
    const discountPercent =
      clientDiscount.percent > 0 && !activeDiscounts
        ? clientDiscount.percent
        : 0;
    const discountLabel =
      discountPercent > 0 ? clientDiscount.label : null;
    const discountAmount = Math.round((basePrice * discountPercent) / 100);
    const price = Math.max(0, basePrice - discountAmount);

    const orderCode = buildOrderCode();
    const reservationExpiresAt = new Date(
      Date.now() + RESERVATION_HOURS * 60 * 60 * 1000,
    ).toISOString();

    const reservation = await strapi.db.query(PRODUCT_UID).updateMany({
      where: {
        documentId: productDocumentId,
        deliveredStatus: { $in: ['Recibido', 'Disponible'] },
        takenByVendor: { $in: ['', 'En stock', 'No asignado'] },
        reservedUntil: { $null: true },
      },
      data: {
        reservedUntil: reservationExpiresAt,
        reservedForOrder: orderCode,
      },
    });
    const reservedCount =
      typeof reservation === 'number'
        ? reservation
        : Number(reservation?.count) || 0;

    if (!reservedCount) {
      ctx.throw(409, 'Ese producto acaba de ser reservado por otro cliente');
    }

    const image = firstMedia(product.productImage);

    try {
      const created = await strapi.db.query(ORDER_UID).create({
        data: {
          orderCode,
          status: 'Pendiente',
          clientDocumentId: user.documentId || String(user.id),
          clientName: user.clientName || user.username || 'Cliente',
          clientPhoneNumber: phone,
          productDocumentId,
          productName: product.productDescription || 'Producto',
          productCategory: product.category || '',
          productPrice: price,
          basePrice,
          discountPercent,
          discountAmount,
          discountLabel,
          ...(image?.id ? { productImage: image.id } : {}),
          note: normalizeText(body.note).slice(0, 500) || null,
          deliveryAddress,
          reservationExpiresAt,
        },
      });

      const order = await strapi.db.query(ORDER_UID).findOne({
        where: { documentId: created.documentId },
        populate: ['productImage'],
      });

      ctx.body = { data: mapOrder(order) };
    } catch (error) {
      await releaseReservation(orderCode);
      throw error;
    }
  },

  async reserve(ctx) {
    const user = await getAuthUser(ctx);
    const body = ctx.request.body?.data ?? ctx.request.body ?? {};
    const productDocumentId = normalizeText(body.productDocumentId);
    const deliveryAddress =
      normalizeText(body.deliveryAddress) || 'Por determinar';
    const phone =
      normalizeText(body.phone) || normalizeText(user.clientPhoneNumber);

    if (!productDocumentId) {
      ctx.throw(400, 'Selecciona un producto');
    }

    if (!phone) {
      ctx.throw(400, 'Añade tu teléfono en el perfil antes de reservar');
    }

    await releaseExpiredReservations();

    const product = await strapi.documents(PRODUCT_UID).findOne({
      documentId: productDocumentId,
      status: 'published',
      populate: ['productImage'],
    });

    if (!product) {
      ctx.throw(404, 'El producto ya no está disponible');
    }

    if (product.deliveredStatus !== 'Comprado') {
      ctx.throw(409, 'Este producto ya está disponible para comprar');
    }

    if (hasActiveReservation(product)) {
      ctx.throw(409, 'Ese producto acaba de ser reservado por otro cliente');
    }

    const orderCode = buildOrderCode();
    // Las reservas de productos en camino no vencen: se mantienen hasta que
    // el artículo llegue y el administrador gestione la reserva.
    const reservationExpiresAt = new Date(
      Date.now() + 5 * 365 * 24 * 60 * 60 * 1000,
    ).toISOString();

    const reservation = await strapi.db.query(PRODUCT_UID).updateMany({
      where: {
        documentId: productDocumentId,
        deliveredStatus: 'Comprado',
        reservedUntil: { $null: true },
      },
      data: {
        reservedUntil: reservationExpiresAt,
        reservedForOrder: orderCode,
      },
    });
    const reservedCount =
      typeof reservation === 'number'
        ? reservation
        : Number(reservation?.count) || 0;

    if (!reservedCount) {
      ctx.throw(409, 'Ese producto acaba de ser reservado por otro cliente');
    }

    const image = firstMedia(product.productImage);

    try {
      const created = await strapi.db.query(ORDER_UID).create({
        data: {
          orderCode,
          status: 'Reservado',
          clientDocumentId: user.documentId || String(user.id),
          clientName: user.clientName || user.username || 'Cliente',
          clientPhoneNumber: phone,
          productDocumentId,
          productName: product.productDescription || 'Producto',
          productCategory: product.category || '',
          productPrice: 0,
          basePrice: 0,
          discountPercent: 0,
          discountAmount: 0,
          ...(image?.id ? { productImage: image.id } : {}),
          note: normalizeText(body.note).slice(0, 500) || null,
          deliveryAddress,
          reservationExpiresAt: null,
        },
      });

      const order = await strapi.db.query(ORDER_UID).findOne({
        where: { documentId: created.documentId },
        populate: ['productImage'],
      });

      ctx.body = { data: mapOrder(order) };
    } catch (error) {
      await releaseReservation(orderCode);
      throw error;
    }
  },

  async mine(ctx) {
    const user = await getAuthUser(ctx);
    await expireStaleOrders();

    const orders = await strapi.db.query(ORDER_UID).findMany({
      where: { clientDocumentId: user.documentId || String(user.id) },
      populate: ['productImage'],
      orderBy: { createdAt: 'desc' },
      limit: 100,
    });

    ctx.body = { data: (orders || []).map(mapOrder) };
  },

  async find(ctx) {
    const user = await getAuthUser(ctx);
    await expireStaleOrders();
    const status = normalizeText(ctx.query.status);
    const where = status ? { status } : {};

    const orders = await strapi.db.query(ORDER_UID).findMany({
      where,
      populate: ['productImage'],
      orderBy: { createdAt: 'desc' },
      limit: 200,
    });

    ctx.body = {
      data: (orders || []).map(mapOrder),
      meta: {
        total: orders?.length ?? 0,
        userRole: user.role?.type || '',
      },
    };
  },

  async updateStatus(ctx) {
    await getAuthUser(ctx);
    await expireStaleOrders();

    const documentId = normalizeText(ctx.params.documentId);
    const body = ctx.request.body?.data ?? ctx.request.body ?? {};
    const status = normalizeText(body.status);

    if (!ORDER_STATUSES.includes(status) || status === 'Pendiente') {
      ctx.throw(400, 'Estado no válido');
    }

    const order = await strapi.db.query(ORDER_UID).findOne({
      where: { documentId },
      populate: ['productImage'],
    });

    if (!order) {
      ctx.throw(404, 'No se encontró el pedido');
    }

    if (['Entregada', 'Cancelada'].includes(order.status)) {
      ctx.throw(400, 'Este pedido ya está cerrado');
    }

    if (order.status === 'Reservado') {
      if (status === 'Confirmada') {
        if (!(Number(order.productPrice) > 0)) {
          ctx.throw(
            400,
            'La reserva todavía no tiene precio. Marca el producto como recibido primero',
          );
        }
      } else if (status !== 'Cancelada') {
        ctx.throw(
          400,
          'La reserva se gestionará cuando el producto llegue a la tienda',
        );
      }
    }

    if (order.status === status) {
      ctx.body = { data: mapOrder(order) };
      return;
    }

    const now = new Date().toISOString();

    if (status === 'Cancelada') {
      await releaseProductReservation(order);
      await strapi.db.query(ORDER_UID).update({
        where: { documentId },
        data: { status, cancelledAt: now },
      });
      ctx.body = { data: mapOrder(await findOrder(documentId)) };
      return;
    }

    if (status === 'Entregada') {
      await registerDeliveredSale(order);
      const pointsEarned = await applyLoyaltyOnDelivery(order);
      await strapi.db.query(ORDER_UID).update({
        where: { documentId },
        data: { status, deliveredAt: now, pointsEarned },
      });
      ctx.body = { data: mapOrder(await findOrder(documentId)) };
      return;
    }

    await strapi.db.query(ORDER_UID).update({
      where: { documentId },
      data: { status, confirmedAt: now },
    });

    ctx.body = { data: mapOrder(await findOrder(documentId)) };
  },
};
