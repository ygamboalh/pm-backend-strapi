'use strict';

const crypto = require('crypto');
const {
  notifyNewOrder,
  notifyOrderStatus,
  notifyMessengerAssigned,
} = require('../../../utils/notifications');

const USER_UID = 'plugin::users-permissions.user';
const ORDER_UID = 'api::order.order';
const PRODUCT_UID = 'api::product.product';
const GESTOR_SALE_UID = 'api::gestor-sale.gestor-sale';
const RESERVATION_HOURS = 12;
const ORDER_STATUSES = ['Pendiente', 'Confirmada', 'En camino', 'Cancelada', 'Entregada'];
const ORDER_TRANSITIONS = {
  Pendiente: ['Confirmada', 'Cancelada'],
  Reservado: ['Confirmada', 'Cancelada'],
  Confirmada: ['En camino', 'Cancelada'],
  'En camino': ['Entregada', 'Cancelada'],
  Entregada: [],
  Cancelada: [],
};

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
  // gainPercent es el margen sobre el precio de venta: precio = coste / (1 - margen).
  const suggested =
    cost > 0 && gainPercent < 100
      ? Math.round(cost / (1 - gainPercent / 100))
      : 0;
  const rounded = Math.round(suggested / 1000) * 1000;

  return rounded > 0 ? rounded : suggested;
}

/**
 * La rebaja del producto se calcula sobre el precio más alto (precio local)
 * y reemplaza cualquier otro descuento en esa línea.
 */
function computeProductPricing(product, configuration) {
  const appPrice = computeStorePrice(product, configuration);
  const rawPercent = Number(product.discountAplicable) || 0;
  const discountPercent = product.isInDiscount
    ? Math.min(100, Math.max(0, rawPercent))
    : 0;
  const rawReference = Number(product.outPrice) || 0;
  const hasReference = rawReference > appPrice && appPrice > 0;
  const referencePrice = hasReference ? rawReference : appPrice;
  const hasDiscount = discountPercent > 0;
  const basePrice = hasDiscount ? referencePrice : appPrice;
  const price = hasDiscount
    ? Math.max(0, Math.round((basePrice * (100 - discountPercent)) / 100))
    : appPrice;
  const productDiscountAmount = hasDiscount
    ? Math.max(0, basePrice - price)
    : 0;
  const localDiscount =
    !hasDiscount && hasReference ? rawReference - appPrice : 0;

  return {
    appPrice,
    basePrice,
    referencePrice,
    discountPercent,
    price,
    productDiscountAmount,
    localDiscount,
    hasDiscount,
  };
}

function normalizeItems(value) {
  if (Array.isArray(value)) return value;

  if (typeof value === 'string') {
    try {
      const parsed = JSON.parse(value);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }

  return [];
}

function mapOrder(order, options = {}) {
  const items = normalizeItems(order.items).map((item) => ({
    productDocumentId: item.productDocumentId || '',
    unitIds: Array.isArray(item.unitIds) ? item.unitIds : [],
    productName: item.productName || 'Producto',
    productCategory: item.productCategory || '',
    image: item.image || null,
    quantity: Number(item.quantity) || 1,
    basePrice: Number(item.basePrice) || 0,
    referencePrice:
      Number(item.referencePrice) || Number(item.basePrice) || 0,
    localDiscount: Number(item.localDiscount) || 0,
    price: Number(item.price) || 0,
    discountPercent: Number(item.discountPercent) || 0,
    discountAmount: Number(item.discountAmount) || 0,
    clientDiscount: Number(item.clientDiscount) || 0,
    lineTotal:
      item.lineTotal === null || item.lineTotal === undefined
        ? (Number(item.price) || 0) * (Number(item.quantity) || 1)
        : Number(item.lineTotal) || 0,
    agotado: Boolean(item.agotado),
    stockStatus: item.agotado ? 'Agotado' : '',
  }));

  const deliveryTax = Number(order.deliveryTax) || 0;
  const productPrice = Number(order.productPrice) || 0;
  const discountAmount = Number(order.discountAmount) || 0;

  const mapped = {
    id: order.documentId,
    code: order.orderCode,
    status: order.status,
    clientDocumentId: order.clientDocumentId,
    clientName: order.clientName || '',
    clientPhoneNumber: order.clientPhoneNumber || '',
    productDocumentId: order.productDocumentId,
    productName: order.productName || 'Producto',
    productCategory: order.productCategory || '',
    productPrice,
    basePrice: Number(order.basePrice) || 0,
    discountPercent: Number(order.discountPercent) || 0,
    discountAmount,
    discountLabel: order.discountLabel || '',
    pointsEarned: Number(order.pointsEarned) || 0,
    image: mediaUrl(firstMedia(order.productImage)),
    note: order.note || '',
    deliveryAddress: order.deliveryAddress || '',
    deliveryTax,
    deliveryZone: order.deliveryZone || '',
    total:
      order.total === null || order.total === undefined
        ? Math.max(0, productPrice)
        : Number(order.total) || 0,
    items,
    reservationExpiresAt: order.reservationExpiresAt || null,
    confirmedAt: order.confirmedAt || null,
    deliveredAt: order.deliveredAt || null,
    cancelledAt: order.cancelledAt || null,
    createdAt: order.createdAt || null,
    updatedAt: order.updatedAt || null,
    messengerDocumentId: order.messengerDocumentId || '',
    messengerName: order.messengerName || '',
    messengerPhone: order.messengerPhone || '',
    assignedAt: order.assignedAt || null,
    messengerSeenAt: order.messengerSeenAt || null,
    messengerPaid: Boolean(order.messengerPaid),
    messengerPaidAt: order.messengerPaidAt || null,
    deliveredByDocumentId: order.deliveredByDocumentId || '',
    saleClosed: Boolean(order.saleClosed),
    saleClosedAt: order.saleClosedAt || null,
    saleClosedByDocumentId: order.saleClosedByDocumentId || '',
    orderType: order.orderType || 'store',
    gestorSaleDocumentId: order.gestorSaleDocumentId || '',
  };

  if (options.includeMessengerFee) {
    mapped.messengerFee = Number(order.messengerFee) || 0;
  }

  return mapped;
}

function roleType(user) {
  return typeof user?.role === 'string' ? user.role : user?.role?.type || '';
}

function isAdminRole(user) {
  return ['authenticated', 'admin'].includes(roleType(user));
}

function isMessengerRole(user) {
  return roleType(user) === 'mensajero';
}

function requireAdmin(user) {
  if (!isAdminRole(user)) {
    const error = new Error('Solo administradores');
    error.status = 403;
    throw error;
  }
}

function requireMessenger(user) {
  if (!isMessengerRole(user)) {
    const error = new Error('Solo mensajeros');
    error.status = 403;
    throw error;
  }
}

async function getAuthUser(ctx) {
  const authUser = ctx.state.user;

  if (!authUser) {
    ctx.throw(401, 'Inicia sesión para continuar');
  }

  const user = await strapi.db.query(USER_UID).findOne({
    where: { id: authUser.id },
    populate: ['role'],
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

function isSellable(product) {
  if (!product) return false;

  const vendor = normalizeText(product.takenByVendor);
  return (
    ['Recibido', 'Disponible'].includes(product.deliveredStatus) &&
    (!vendor || vendor === 'En stock' || vendor === 'No asignado') &&
    !hasActiveReservation(product)
  );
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
    await releaseReservation(order.orderCode);
    await strapi.db.query(ORDER_UID).update({
      where: { documentId: order.documentId },
      data: { status: 'Cancelada', cancelledAt: now },
    });
  }
}

async function releaseReservation(orderCode) {
  if (!orderCode) return;

  await strapi.db.query(PRODUCT_UID).updateMany({
    where: { reservedForOrder: orderCode },
    data: { reservedUntil: null, reservedForOrder: null },
  });
}

async function releaseProductReservation(order) {
  // Un pedido puede apartar varias unidades; se liberan todas por su código.
  await releaseReservation(order?.orderCode);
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

async function registerDeliveredItems(order, items) {
  const now = new Date().toISOString();
  const cashQuery = strapi.db.query('api::cash.cash');

  const prepared = items
    .filter((item) => !item.agotado)
    .map((item) => {
      const quantity = Number(item.quantity) || 1;
      const unitPrice = Number(item.price) || 0;
      return { item, quantity, unitPrice, gross: unitPrice * quantity };
    });
  const grossTotal = prepared.reduce((sum, line) => sum + line.gross, 0);
  const netTotal = Number(order.productPrice) || grossTotal;
  const ratio =
    grossTotal > 0 ? Math.max(0, Math.min(1, netTotal / grossTotal)) : 1;
  let allocated = 0;

  for (let index = 0; index < prepared.length; index += 1) {
    const { item, unitPrice, gross } = prepared[index];
    const isLast = index === prepared.length - 1;
    // El descuento de cliente se reparte entre las líneas para que la caja
    // registre exactamente lo que pagó el cliente.
    const lineCash = isLast
      ? Math.max(0, netTotal - allocated)
      : Math.round(gross * ratio);
    allocated += lineCash;
    const soldUnitPrice = Math.round(unitPrice * ratio);

    const unitIds =
      Array.isArray(item.unitIds) && item.unitIds.length > 0
        ? item.unitIds
        : item.productDocumentId
          ? [item.productDocumentId]
          : [];

    if (unitIds.length > 0) {
      const products = await strapi.db.query(PRODUCT_UID).findMany({
        where: { documentId: { $in: unitIds } },
      });
      const productById = new Map(
        (products || []).map((product) => [product.documentId, product]),
      );

      for (const unitId of unitIds) {
        const product = productById.get(unitId);
        if (!product) continue;

        const totalCost = Number(product.totalCost) || 0;

        await strapi.db.query(PRODUCT_UID).updateMany({
          where: { documentId: unitId },
          data: {
            deliveredStatus: 'Vendido',
            soldDate: now,
            soldPrice: soldUnitPrice,
            soldToClient: order.clientPhoneNumber,
            gainReal: soldUnitPrice - totalCost,
            reservedUntil: null,
            reservedForOrder: null,
          },
        });
      }
    }

    if (lineCash > 0 && item.productCategory !== 'Conjunto') {
      const previous = await cashQuery.findMany({
        orderBy: { movementDate: 'desc' },
        limit: 1,
      });
      const previousBalance = Number(previous?.[0]?.resto) || 0;

      await cashQuery.create({
        data: {
          gasto: 0,
          ganancia: lineCash,
          resto: previousBalance + lineCash,
          motivoGasto: '',
          motivoGanancia: `Venta-${item.productCategory || 'Producto'}-${
            item.productName || ''
          }`,
          movementDate: now,
        },
      });
    }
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

async function collectOrderUnitIds(order) {
  const items = normalizeItems(order.items);
  const ids = new Set();

  for (const item of items) {
    if (item.agotado) continue;
    const units =
      Array.isArray(item.unitIds) && item.unitIds.length > 0
        ? item.unitIds
        : item.productDocumentId
          ? [item.productDocumentId]
          : [];
    for (const unitId of units) {
      const value = normalizeText(unitId);
      if (value) ids.add(value);
    }
  }

  if (items.length === 0 && order.productDocumentId) {
    const value = normalizeText(order.productDocumentId);
    if (value) ids.add(value);
  }

  return [...ids];
}

async function removeOrderCashMovements(order) {
  const deliveredTime = order.deliveredAt
    ? new Date(order.deliveredAt).getTime()
    : NaN;
  if (!Number.isFinite(deliveredTime)) return;

  const items = normalizeItems(order.items);
  const motives = new Set();

  if (items.length > 0) {
    for (const item of items) {
      if (item.agotado) continue;
      if (normalizeText(item.productCategory).toLowerCase() === 'conjunto') {
        continue;
      }
      motives.add(
        `Venta-${item.productCategory || 'Producto'}-${item.productName || ''}`,
      );
    }
  } else if (
    normalizeText(order.productCategory).toLowerCase() !== 'conjunto'
  ) {
    motives.add(
      `Venta-${order.productCategory || 'Producto'}-${order.productName || ''}`,
    );
  }

  if (motives.size === 0) return;

  const cashQuery = strapi.db.query('api::cash.cash');
  const movements = await cashQuery.findMany({
    orderBy: { movementDate: 'asc' },
    limit: 10000,
  });

  const toDelete = (movements || []).filter((movement) => {
    const time = new Date(movement.movementDate).getTime();
    if (!Number.isFinite(time)) return false;
    if (time < deliveredTime - 10000 || time > deliveredTime + 2000) {
      return false;
    }
    const motive = normalizeText(movement.motivoGanancia);
    return motive.startsWith('Venta-') && motives.has(motive);
  });

  if (toDelete.length === 0) return;

  for (const movement of toDelete) {
    await cashQuery.delete({ where: { id: movement.id } });
  }

  const remaining = await cashQuery.findMany({
    orderBy: { movementDate: 'asc' },
    limit: 10000,
  });
  const first = remaining?.[0];
  let balance = first
    ? (Number(first.resto) || 0) -
      ((Number(first.ganancia) || 0) - (Number(first.gasto) || 0))
    : 0;

  for (const movement of remaining || []) {
    balance += (Number(movement.ganancia) || 0) - (Number(movement.gasto) || 0);
    if (Number(movement.resto) !== balance) {
      await cashQuery.update({
        where: { id: movement.id },
        data: { resto: balance },
      });
    }
  }
}

async function reverseOrderLoyalty(order) {
  const user = await strapi.db.query(USER_UID).findOne({
    where: { documentId: order.clientDocumentId },
  });
  if (!user) return;

  const points = Math.max(0, Number(order.pointsEarned) || 0);
  const totalPurchases = Math.max(
    0,
    (Number(user.clientTotalPurchases) || 0) - 1,
  );
  const data = {
    clientTotalPurchases: totalPurchases,
    earnedPoints: Math.max(0, (Number(user.earnedPoints) || 0) - points),
  };

  if (totalPurchases === 0) {
    data.clientCategory = 'Registrado';
    data.firstDiscount = 3;
    data.bronceDiscount = 0;
    data.silverDiscount = 0;
    data.goldDiscount = 0;
  } else {
    const label = normalizeText(order.discountLabel).toLowerCase();
    if (label.includes('primera compra')) {
      data.firstDiscount = Math.max(Number(user.firstDiscount) || 0, 3);
    }
    if (label.includes('bronce')) {
      data.bronceDiscount = Math.max(Number(user.bronceDiscount) || 0, 2);
    }
    if (label.includes('plata')) {
      data.silverDiscount = Math.max(Number(user.silverDiscount) || 0, 5);
    }
    if (label.includes('oro')) {
      data.goldDiscount = Math.max(Number(user.goldDiscount) || 0, 10);
    }
  }

  await strapi.db.query(USER_UID).update({
    where: { id: user.id },
    data,
  });

  const referalCode = normalizeText(user.referalCode);
  if (referalCode && points > 0) {
    const referrer = await strapi.db.query(USER_UID).findOne({
      where: { givenReferalCode: referalCode },
    });
    if (referrer && referrer.id !== user.id) {
      await strapi.db.query(USER_UID).update({
        where: { id: referrer.id },
        data: {
          earnedPoints: Math.max(
            0,
            (Number(referrer.earnedPoints) || 0) - points,
          ),
        },
      });
    }
  }
}

async function reverseDeliveredOrder(order) {
  const unitIds = await collectOrderUnitIds(order);
  if (unitIds.length > 0) {
    await strapi.db.query(PRODUCT_UID).updateMany({
      where: {
        documentId: { $in: unitIds },
        deliveredStatus: 'Vendido',
      },
      data: {
        deliveredStatus: 'Recibido',
        soldDate: null,
        soldPrice: 0,
        soldToClient: null,
        soldToClientName: null,
        soldToClientDocumentId: null,
        gainReal: 0,
        reservedUntil: null,
        reservedForOrder: null,
      },
    });
  }

  await removeOrderCashMovements(order);
  await reverseOrderLoyalty(order);
}

function mapMessengerUser(user) {
  return {
    id: user.documentId || String(user.id),
    documentId: user.documentId || String(user.id),
    name:
      normalizeText(user.clientName) ||
      normalizeText(user.username) ||
      normalizeText(user.email) ||
      'Mensajero',
    username: normalizeText(user.username),
    email: normalizeText(user.email),
    phone: normalizeText(user.clientPhoneNumber),
    role: roleType(user) || 'mensajero',
    blocked: Boolean(user.blocked),
    confirmed: Boolean(user.confirmed),
    createdAt: user.createdAt || null,
  };
}

async function registerOrderSale(order) {
  const items = normalizeItems(order.items);

  if (items.length > 0) {
    await registerDeliveredItems(order, items);
  } else {
    await registerDeliveredSale(order);
  }

  return applyLoyaltyOnDelivery(order);
}

async function holdOrderReservation(order, until) {
  if (!order?.orderCode) return;

  await strapi.db.query(PRODUCT_UID).updateMany({
    where: { reservedForOrder: order.orderCode },
    data: { reservedUntil: until },
  });
}

async function deliverOrder(order, options = {}) {
  const now = new Date().toISOString();

  if (order.orderType === 'gestor_delivery') {
    const deliveryData = {
      status: 'Entregada',
      deliveredAt: now,
      pointsEarned: 0,
      saleClosed: true,
      saleClosedAt: now,
      saleClosedByDocumentId: options.deliveredByDocumentId || '',
    };
    if (options.deliveredByDocumentId) {
      deliveryData.deliveredByDocumentId = options.deliveredByDocumentId;
    }
    await strapi.db.query(ORDER_UID).update({
      where: { documentId: order.documentId },
      data: deliveryData,
    });
    if (order.gestorSaleDocumentId) {
      await strapi.db.query(GESTOR_SALE_UID).update({
        where: { documentId: order.gestorSaleDocumentId },
        data: { deliveryStatus: 'Entregada' },
      });
    }
    const updatedDeliveryOrder = await findOrder(order.documentId);
    await notifyOrderStatus(updatedDeliveryOrder, 'Entregada');
    return updatedDeliveryOrder;
  }

  const closeSale = options.closeSale !== false;
  const pointsEarned = closeSale ? await registerOrderSale(order) : 0;
  const data = {
    status: 'Entregada',
    deliveredAt: now,
    pointsEarned,
    saleClosed: closeSale,
    saleClosedAt: closeSale ? now : null,
    saleClosedByDocumentId: closeSale
      ? options.saleClosedByDocumentId || ''
      : '',
  };

  if (options.deliveredByDocumentId) {
    data.deliveredByDocumentId = options.deliveredByDocumentId;
  }

  await strapi.db.query(ORDER_UID).update({
    where: { documentId: order.documentId },
    data,
  });

  if (!closeSale) {
    const holdUntil = new Date(
      Date.now() + 7 * 24 * 60 * 60 * 1000,
    ).toISOString();
    await holdOrderReservation(order, holdUntil);
  }

  const updatedOrder = await findOrder(order.documentId);
  await notifyOrderStatus(updatedOrder, 'Entregada');
  return updatedOrder;
}

module.exports = {
  async createManual(ctx) {
    const user = await getAuthUser(ctx);
    requireAdmin(user);

    const body = ctx.request.body?.data ?? ctx.request.body ?? {};
    const rawItems = Array.isArray(body.items) ? body.items : [];
    const deliveryAddress = normalizeText(body.deliveryAddress);
    const note = normalizeText(body.note).slice(0, 500);
    const zoneFields = {
      local: 'localDeliveryTax',
      localFar: 'localFarDeliveryTax',
      far: 'farDeliveryTax',
    };
    const zoneRaw = normalizeText(body.deliveryZone);
    const deliveryZone = zoneFields[zoneRaw]
      ? zoneRaw
      : zoneRaw
        ? 'Personalizada'
        : '';

    if (rawItems.length === 0) {
      ctx.throw(400, 'Agrega al menos un producto al pedido');
    }

    if (deliveryAddress.length < 5) {
      ctx.throw(400, 'Escribe una dirección de entrega válida');
    }

    let selectedClient = null;
    const clientDocumentId = normalizeText(body.clientDocumentId);
    if (clientDocumentId) {
      const foundClient = await strapi.db.query(USER_UID).findOne({
        where: { documentId: clientDocumentId },
        populate: ['role'],
      });
      if (!foundClient || roleType(foundClient) !== 'client') {
        ctx.throw(400, 'No se encontró el cliente seleccionado');
      }
      selectedClient = foundClient;
    }

    const clientName =
      normalizeText(body.clientName) ||
      normalizeText(selectedClient?.clientName) ||
      normalizeText(selectedClient?.username) ||
      '';
    const clientPhone =
      normalizeText(body.clientPhone) ||
      normalizeText(selectedClient?.clientPhoneNumber) ||
      '';

    if (clientName.length < 2) {
      ctx.throw(400, 'Escribe el nombre del cliente');
    }

    if (String(clientPhone).replace(/\D/g, '').length < 6) {
      ctx.throw(400, 'Escribe un teléfono de cliente válido');
    }

    const configurations = await strapi
      .documents('api::configuration.configuration')
      .findMany({
        status: 'published',
        sort: ['configCreatedAt:desc'],
        limit: 1,
      });
    const configuration = configurations?.[0] ?? null;

    const catalogItems = rawItems.filter(
      (item) => normalizeText(item?.productDocumentId),
    );
    const catalogIds = [
      ...new Set(catalogItems.map((item) => normalizeText(item.productDocumentId))),
    ];

    if (catalogIds.length > 0 && catalogIds.length !== catalogItems.length) {
      ctx.throw(400, 'No repitas la misma unidad del inventario en el pedido');
    }

    const catalogProducts =
      catalogIds.length > 0
        ? await strapi.db.query(PRODUCT_UID).findMany({
            where: {
              documentId: { $in: catalogIds },
              publishedAt: { $notNull: true },
            },
            populate: ['productImage'],
          })
        : [];
    const productById = new Map(
      (catalogProducts || []).map((product) => [product.documentId, product]),
    );

    const preparedLines = rawItems.map((raw, index) => {
      const productDocumentId = normalizeText(raw?.productDocumentId);
      let product = null;

      if (productDocumentId) {
        product = productById.get(productDocumentId) || null;
        if (!product) {
          ctx.throw(404, 'Uno de los productos del inventario ya no existe');
        }
        if (!isSellable(product)) {
          ctx.throw(
            409,
            `El producto "${product.productDescription || 'Producto'}" ya no está disponible`,
          );
        }
      }

      const name = product
        ? product.productDescription || 'Producto'
        : normalizeText(raw?.productName);
      const category = product
        ? product.category || ''
        : normalizeText(raw?.productCategory) || 'Producto';

      if (name.length < 2) {
        ctx.throw(
          400,
          `Escribe el nombre del producto en la línea ${index + 1}`,
        );
      }

      const rawPrice = Number(raw?.price);
      const fallbackPrice = product
        ? Number(product.sellPrice) || Number(product.outPrice) || 0
        : NaN;
      const price = Number.isFinite(rawPrice) ? rawPrice : fallbackPrice;

      if (!Number.isFinite(price) || price < 0) {
        ctx.throw(400, `El precio de "${name}" no es válido`);
      }

      const quantity = product
        ? 1
        : Math.min(999, Math.max(1, Math.floor(Number(raw?.quantity) || 1)));
      const image = product ? firstMedia(product.productImage) : null;

      return {
        productDocumentId: productDocumentId || '',
        unitIds: productDocumentId ? [productDocumentId] : [],
        productName: name,
        productCategory: category,
        image: mediaUrl(image),
        imageId: image?.id || null,
        quantity,
        basePrice: Math.round(price),
        referencePrice: Math.round(price),
        localDiscount: 0,
        price: Math.round(price),
        discountPercent: 0,
        discountAmount: 0,
        hasDiscount: false,
        freeShipping: false,
      };
    });

    const subtotal = preparedLines.reduce(
      (sum, line) => sum + line.price * line.quantity,
      0,
    );

    if (subtotal <= 0) {
      ctx.throw(400, 'El total de los productos debe ser mayor que 0');
    }

    const rawDiscount = Number(body.discountAmount) || 0;
    const discountAmount = Math.min(
      subtotal,
      Math.max(0, Math.round(rawDiscount)),
    );
    const discountPercent =
      subtotal > 0
        ? Number(((discountAmount / subtotal) * 100).toFixed(2))
        : 0;
    const deliveryTax =
      body.deliveryTax === undefined ||
      body.deliveryTax === null ||
      body.deliveryTax === ''
        ? Math.max(
            0,
            Math.round(Number(configuration?.[zoneFields[zoneRaw]]) || 0),
          )
        : Math.round(Number(body.deliveryTax));

    if (!Number.isFinite(deliveryTax) || deliveryTax < 0) {
      ctx.throw(400, 'El costo de envío no es válido');
    }

    const productPrice = Math.max(0, subtotal - discountAmount);
    const total = productPrice + deliveryTax;
    let allocatedDiscount = 0;
    const jsonItems = preparedLines.map((line, index) => {
      const { imageId, ...rest } = line;
      const lineGross = line.price * line.quantity;
      let clientDiscount = 0;

      if (discountAmount > 0) {
        const isLast = index === preparedLines.length - 1;
        clientDiscount = isLast
          ? Math.max(0, discountAmount - allocatedDiscount)
          : Math.round(
              discountAmount * (subtotal > 0 ? lineGross / subtotal : 0),
            );
        allocatedDiscount += clientDiscount;
      }

      return {
        ...rest,
        clientDiscount,
        lineTotal: Math.max(0, lineGross - clientDiscount),
      };
    });

    let messenger = null;
    let messengerFee = 0;
    const messengerDocumentId = normalizeText(body.messengerDocumentId);
    if (messengerDocumentId) {
      messenger = await strapi.db.query(USER_UID).findOne({
        where: { documentId: messengerDocumentId },
        populate: ['role'],
      });
      if (!messenger || !isMessengerRole(messenger)) {
        ctx.throw(404, 'No se encontró el mensajero');
      }
      if (messenger.blocked) {
        ctx.throw(400, 'El mensajero está bloqueado');
      }
      const rawFee =
        body.messengerFee === undefined ||
        body.messengerFee === null ||
        body.messengerFee === ''
          ? deliveryTax
          : Number(body.messengerFee);
      if (!Number.isFinite(rawFee) || rawFee < 0) {
        ctx.throw(400, 'La tarifa del mensajero no es válida');
      }
      messengerFee = Math.round(rawFee);
    }

    const status = messenger
      ? 'En camino'
      : normalizeText(body.status) === 'Pendiente'
        ? 'Pendiente'
        : 'Confirmada';
    const now = new Date().toISOString();
    const reservationExpiresAt =
      catalogIds.length > 0
        ? new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString()
        : null;
    const orderCode = buildOrderCode();
    const firstLine = preparedLines[0];
    const imageLine = preparedLines.find((line) => line.imageId);
    const productName =
      preparedLines.length === 1
        ? `${firstLine.productName}${
            firstLine.quantity > 1 ? ` x${firstLine.quantity}` : ''
          }`
        : `${preparedLines.length} productos`;

    if (catalogIds.length > 0) {
      const reservation = await strapi.db.query(PRODUCT_UID).updateMany({
        where: {
          documentId: { $in: catalogIds },
          deliveredStatus: { $in: ['Recibido', 'Disponible'] },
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

      if (reservedCount < catalogIds.length) {
        await releaseReservation(orderCode);
        ctx.throw(
          409,
          'Alguna unidad acaba de ser reservada. Actualiza e inténtalo de nuevo',
        );
      }
    }

    try {
      const created = await strapi.db.query(ORDER_UID).create({
        data: {
          orderCode,
          status,
          clientDocumentId: selectedClient?.documentId || 'manual',
          clientName,
          clientPhoneNumber: clientPhone,
          productDocumentId: firstLine.productDocumentId || 'manual',
          productName,
          productCategory: firstLine.productCategory || '',
          productPrice,
          basePrice: subtotal,
          discountPercent,
          discountAmount,
          discountLabel:
            discountAmount > 0
              ? normalizeText(body.discountLabel).slice(0, 120) ||
                'Descuento manual'
              : null,
          ...(imageLine?.imageId ? { productImage: imageLine.imageId } : {}),
          note: note || null,
          deliveryAddress,
          deliveryTax,
          deliveryZone,
          total,
          items: jsonItems,
          reservationExpiresAt,
          confirmedAt: status !== 'Pendiente' ? now : null,
          ...(messenger
            ? {
                messengerDocumentId: messenger.documentId,
                messengerName:
                  normalizeText(messenger.clientName) ||
                  normalizeText(messenger.username) ||
                  normalizeText(messenger.email) ||
                  'Mensajero',
                messengerPhone: normalizeText(messenger.clientPhoneNumber),
                messengerFee,
                assignedAt: now,
                messengerSeenAt: null,
                messengerPaid: false,
              }
            : {}),
        },
      });

      const order = await strapi.db.query(ORDER_UID).findOne({
        where: { documentId: created.documentId },
        populate: ['productImage'],
      });

      if (messenger) {
        await notifyMessengerAssigned(order, messenger);
      }
      if (selectedClient && status !== 'Pendiente') {
        await notifyOrderStatus(order, status);
      }

      ctx.body = {
        data: mapOrder(order, { includeMessengerFee: true }),
      };
    } catch (error) {
      await releaseReservation(orderCode);
      throw error;
    }
  },

  async createCart(ctx) {
    const user = await getAuthUser(ctx);
    const body = ctx.request.body?.data ?? ctx.request.body ?? {};
    const deliveryAddress = normalizeText(body.deliveryAddress);
    const phone =
      normalizeText(body.phone) || normalizeText(user.clientPhoneNumber);

    const requestedItems = Array.isArray(body.items) ? body.items : [];
    const items = requestedItems
      .map((item) => ({
        unitIds: Array.isArray(item?.unitIds)
          ? [...new Set(item.unitIds.map(normalizeText).filter(Boolean))]
          : [],
        quantity: Math.max(1, Math.floor(Number(item?.quantity) || 0)),
      }))
      .filter((item) => item.unitIds.length > 0 && item.quantity > 0);

    if (items.length === 0) {
      ctx.throw(400, 'Agrega al menos un producto al carrito');
    }

    if (deliveryAddress.length < 5) {
      ctx.throw(400, 'Escribe tu dirección de entrega');
    }

    if (!phone) {
      ctx.throw(400, 'Añade tu teléfono en el perfil antes de comprar');
    }

    await releaseExpiredReservations();
    await expireStaleOrders();

    const configurations = await strapi
      .documents('api::configuration.configuration')
      .findMany({
        status: 'published',
        sort: ['configCreatedAt:desc'],
        limit: 1,
      });
    const configuration = configurations?.[0] ?? null;

    const allIds = [...new Set(items.flatMap((item) => item.unitIds))];
    const products = await strapi.db.query(PRODUCT_UID).findMany({
      where: {
        documentId: { $in: allIds },
        publishedAt: { $notNull: true },
      },
      populate: ['productImage'],
    });
    const productById = new Map(
      (products || []).map((product) => [product.documentId, product]),
    );

    const lines = [];

    for (const item of items) {
      const available = item.unitIds
        .map((unitId) => productById.get(unitId))
        .filter(isSellable);
      const reference = available[0] || productById.get(item.unitIds[0]);
      const name = reference?.productDescription || 'Producto';

      if (available.length < item.quantity) {
        ctx.throw(409, `Solo quedan ${available.length} unidades de "${name}"`);
      }

      const selected = available.slice(0, item.quantity);
      const product = selected[0];
      const pricing = computeProductPricing(product, configuration);

      if (pricing.price <= 0) {
        ctx.throw(400, `"${name}" todavía no tiene un precio de venta`);
      }

      const image = firstMedia(product.productImage);

      lines.push({
        productDocumentId: product.documentId,
        unitIds: selected.map((unit) => unit.documentId),
        productName: name,
        productCategory: product.category || '',
        image: mediaUrl(image),
        imageId: image?.id || null,
        quantity: item.quantity,
        basePrice: pricing.basePrice,
        referencePrice: pricing.referencePrice,
        localDiscount: pricing.localDiscount * item.quantity,
        price: pricing.price,
        discountPercent: pricing.discountPercent,
        discountAmount: pricing.productDiscountAmount,
        hasDiscount: pricing.hasDiscount,
        freeShipping: Boolean(product.freeShipping),
      });
    }

    const baseTotal = lines.reduce(
      (sum, line) => sum + line.referencePrice * line.quantity,
      0,
    );
    const subtotal = lines.reduce(
      (sum, line) => sum + line.price * line.quantity,
      0,
    );
    const productDiscountTotal = lines.reduce(
      (sum, line) =>
        sum + (line.basePrice - line.price) * line.quantity,
      0,
    );
    const localDiscountTotal = lines.reduce(
      (sum, line) => sum + line.localDiscount,
      0,
    );

    const activeDiscounts = await strapi.db.query(ORDER_UID).count({
      where: {
        clientDocumentId: user.documentId || String(user.id),
        status: { $in: ['Pendiente', 'Confirmada', 'En camino'] },
        discountPercent: { $gt: 0 },
      },
    });
    const clientDiscount = resolveClientDiscount(user);
    const clientPercent =
      clientDiscount.percent > 0 && !activeDiscounts
        ? clientDiscount.percent
        : 0;
    const eligibleSubtotal = lines.reduce(
      (sum, line) =>
        line.hasDiscount ? sum : sum + line.price * line.quantity,
      0,
    );
    const clientDiscountAmount = Math.round(
      (eligibleSubtotal * clientPercent) / 100,
    );
    const productPrice = Math.max(0, subtotal - clientDiscountAmount);

    const zoneFields = {
      local: 'localDeliveryTax',
      localFar: 'localFarDeliveryTax',
      far: 'farDeliveryTax',
    };
    const deliveryZone = zoneFields[body.deliveryZone]
      ? body.deliveryZone
      : 'local';
    const requiresShipping = lines.some((line) => !line.freeShipping);
    const deliveryTax = requiresShipping
      ? Math.max(0, Number(configuration?.[zoneFields[deliveryZone]]) || 0)
      : 0;
    const total = productPrice + deliveryTax;

    const orderCode = buildOrderCode();
    const reservationExpiresAt = new Date(
      Date.now() + RESERVATION_HOURS * 60 * 60 * 1000,
    ).toISOString();
    const selectedIds = lines.flatMap((line) => line.unitIds);

    const reservation = await strapi.db.query(PRODUCT_UID).updateMany({
      where: {
        documentId: { $in: selectedIds },
        deliveredStatus: { $in: ['Recibido', 'Disponible'] },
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

    if (reservedCount < selectedIds.length) {
      await releaseReservation(orderCode);
      ctx.throw(
        409,
        'Algunas unidades acaban de ser reservadas por otro cliente',
      );
    }

    const first = lines[0];
    const summaryName =
      lines.length === 1
        ? `${first.productName}${first.quantity > 1 ? ` x${first.quantity}` : ''}`
        : `${lines.length} productos`;
    let allocatedClientDiscount = 0;
    const eligibleLineIndexes = lines
      .map((line, index) => (line.hasDiscount ? -1 : index))
      .filter((index) => index >= 0);
    const lastEligibleLineIndex =
      eligibleLineIndexes[eligibleLineIndexes.length - 1];
    const jsonItems = lines.map((line, index) => {
      const { imageId, ...rest } = line;
      const lineGross = line.price * line.quantity;
      let clientDiscount = 0;

      if (clientDiscountAmount > 0 && !line.hasDiscount) {
        clientDiscount =
          index === lastEligibleLineIndex
            ? Math.max(0, clientDiscountAmount - allocatedClientDiscount)
            : Math.round(
                clientDiscountAmount *
                  (eligibleSubtotal > 0 ? lineGross / eligibleSubtotal : 0),
              );
        allocatedClientDiscount += clientDiscount;
      }

      return {
        ...rest,
        clientDiscount,
        lineTotal: Math.max(0, lineGross - clientDiscount),
      };
    });

    const discountLabel =
      clientPercent > 0
        ? clientDiscount.label
        : productDiscountTotal > 0
          ? 'Rebajas aplicadas'
          : localDiscountTotal > 0
            ? 'Ahorro vs. precio local'
            : null;

    try {
      const created = await strapi.db.query(ORDER_UID).create({
        data: {
          orderCode,
          status: 'Pendiente',
          clientDocumentId: user.documentId || String(user.id),
          clientName: user.clientName || user.username || 'Cliente',
          clientPhoneNumber: phone,
          productDocumentId: first.productDocumentId,
          productName: summaryName,
          productCategory: first.productCategory,
          productPrice,
          basePrice: baseTotal,
          discountPercent: clientPercent,
          discountAmount:
            localDiscountTotal + productDiscountTotal + clientDiscountAmount,
          discountLabel,
          ...(first.imageId ? { productImage: first.imageId } : {}),
          note: normalizeText(body.note).slice(0, 500) || null,
          deliveryAddress,
          deliveryTax,
          deliveryZone,
          total,
          items: jsonItems,
          reservationExpiresAt,
        },
      });

      const order = await strapi.db.query(ORDER_UID).findOne({
        where: { documentId: created.documentId },
        populate: ['productImage'],
      });

      await notifyNewOrder(order);
      ctx.body = { data: mapOrder(order) };
    } catch (error) {
      await releaseReservation(orderCode);
      throw error;
    }
  },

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
    const pricing = computeProductPricing(product, configuration);

    if (pricing.price <= 0) {
      ctx.throw(400, 'El producto todavía no tiene un precio de venta');
    }

    const activeDiscounts = await strapi.db.query(ORDER_UID).count({
      where: {
        clientDocumentId: user.documentId || String(user.id),
        status: { $in: ['Pendiente', 'Confirmada', 'En camino'] },
        discountPercent: { $gt: 0 },
      },
    });
    const clientDiscount = resolveClientDiscount(user);
    const clientPercent =
      !pricing.hasDiscount &&
      clientDiscount.percent > 0 &&
      !activeDiscounts
        ? clientDiscount.percent
        : 0;
    const clientDiscountAmount = Math.round(
      (pricing.price * clientPercent) / 100,
    );
    const price = Math.max(0, pricing.price - clientDiscountAmount);
    const discountLabel =
      clientPercent > 0
        ? clientDiscount.label
        : pricing.hasDiscount
          ? `Rebaja producto ${pricing.discountPercent}%`
          : pricing.localDiscount > 0
            ? 'Ahorro vs. precio local'
            : null;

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
          basePrice: pricing.referencePrice,
          discountPercent: clientPercent,
          discountAmount:
            pricing.productDiscountAmount + pricing.localDiscount + clientDiscountAmount,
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

      await notifyNewOrder(order);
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
    requireAdmin(user);
    await expireStaleOrders();
    const status = normalizeText(ctx.query.status);
    const messengerDocumentId = normalizeText(ctx.query.messengerDocumentId);
    const where = {
      ...(status ? { status } : {}),
      ...(messengerDocumentId ? { messengerDocumentId } : {}),
    };

    const orders = await strapi.db.query(ORDER_UID).findMany({
      where,
      populate: ['productImage'],
      orderBy: { createdAt: 'desc' },
      limit: 200,
    });

    ctx.body = {
      data: (orders || []).map((order) =>
        mapOrder(order, { includeMessengerFee: true }),
      ),
      meta: {
        total: orders?.length ?? 0,
        userRole: roleType(user),
      },
    };
  },

  async deleteOrder(ctx) {
    const user = await getAuthUser(ctx);
    requireAdmin(user);

    const documentId = normalizeText(ctx.params.documentId);
    const order = await strapi.db.query(ORDER_UID).findOne({
      where: { documentId },
      populate: ['productImage'],
    });

    if (!order) {
      ctx.throw(404, 'No se encontró el pedido');
    }

    if (order.orderType === 'gestor_delivery') {
      if (order.gestorSaleDocumentId) {
        await strapi.db.query(GESTOR_SALE_UID).update({
          where: { documentId: order.gestorSaleDocumentId },
          data: {
            deliveryOrderDocumentId: '',
            deliveryStatus: 'Por asignar',
          },
        });
      }
    } else {
      await releaseProductReservation(order);

      if (order.status === 'Entregada' && order.saleClosed) {
        await reverseDeliveredOrder(order);
      }
    }

    await strapi.db.query(ORDER_UID).delete({
      where: { documentId },
    });

    ctx.body = { data: { ok: true, documentId } };
  },

  async closeSale(ctx) {
    const user = await getAuthUser(ctx);
    requireAdmin(user);

    const documentId = normalizeText(ctx.params.documentId);
    const order = await strapi.db.query(ORDER_UID).findOne({
      where: { documentId },
      populate: ['productImage'],
    });

    if (!order) {
      ctx.throw(404, 'No se encontró el pedido');
    }

    if (order.status !== 'Entregada') {
      ctx.throw(
        400,
        'Solo se puede registrar la venta de un pedido entregado',
      );
    }

    if (order.saleClosed) {
      ctx.throw(400, 'La venta de este pedido ya está registrada');
    }

    const pointsEarned = await registerOrderSale(order);
    const now = new Date().toISOString();

    await strapi.db.query(ORDER_UID).update({
      where: { documentId },
      data: {
        saleClosed: true,
        saleClosedAt: now,
        saleClosedByDocumentId: user.documentId || String(user.id),
        pointsEarned,
      },
    });

    const updatedOrder = await findOrder(documentId);
    ctx.body = {
      data: mapOrder(updatedOrder, { includeMessengerFee: true }),
    };
  },

  async updateStatus(ctx) {
    const user = await getAuthUser(ctx);
    requireAdmin(user);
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
      ctx.body = {
        data: mapOrder(order, { includeMessengerFee: true }),
      };
      return;
    }

    const allowedTransitions = ORDER_TRANSITIONS[order.status] || [];
    if (!allowedTransitions.includes(status)) {
      ctx.throw(
        400,
        `No se puede cambiar el pedido de "${order.status}" a "${status}"`,
      );
    }

    const now = new Date().toISOString();

    if (status === 'Cancelada') {
      await releaseProductReservation(order);
      await strapi.db.query(ORDER_UID).update({
        where: { documentId },
        data: { status, cancelledAt: now },
      });
      if (order.orderType === 'gestor_delivery' && order.gestorSaleDocumentId) {
        await strapi.db.query(GESTOR_SALE_UID).update({
          where: { documentId: order.gestorSaleDocumentId },
          data: { deliveryStatus: 'Cancelada' },
        });
      }
      const updatedOrder = await findOrder(documentId);
      ctx.body = {
        data: mapOrder(updatedOrder, { includeMessengerFee: true }),
      };
      await notifyOrderStatus(updatedOrder, status);
      return;
    }

    if (status === 'Entregada') {
      const updatedOrder = await deliverOrder(order, {
        saleClosedByDocumentId: user.documentId || String(user.id),
      });
      ctx.body = {
        data: mapOrder(updatedOrder, { includeMessengerFee: true }),
      };
      return;
    }

    await strapi.db.query(ORDER_UID).update({
      where: { documentId },
      data:
        status === 'Confirmada'
          ? { status, confirmedAt: now }
          : { status },
    });

    if (
      order.orderType === 'gestor_delivery' &&
      order.gestorSaleDocumentId &&
      status === 'En camino'
    ) {
      await strapi.db.query(GESTOR_SALE_UID).update({
        where: { documentId: order.gestorSaleDocumentId },
        data: { deliveryStatus: 'En camino' },
      });
    }

    const updatedOrder = await findOrder(documentId);
    ctx.body = {
      data: mapOrder(updatedOrder, { includeMessengerFee: true }),
    };
    await notifyOrderStatus(updatedOrder, status);
  },

  async messengerOrders(ctx) {
    const user = await getAuthUser(ctx);
    requireMessenger(user);
    await expireStaleOrders();

    const messengerDocumentId = user.documentId || String(user.id);
    const orders = await strapi.db.query(ORDER_UID).findMany({
      where: { messengerDocumentId },
      populate: ['productImage'],
      orderBy: { createdAt: 'desc' },
      limit: 200,
    });

    const newCount = (orders || []).filter(
      (order) =>
        !order.messengerSeenAt &&
        ['Confirmada', 'En camino'].includes(order.status),
    ).length;

    ctx.body = {
      data: (orders || []).map((order) =>
        mapOrder(order, { includeMessengerFee: true }),
      ),
      meta: {
        total: orders?.length ?? 0,
        newCount,
      },
    };
  },

  async messengerSeen(ctx) {
    const user = await getAuthUser(ctx);
    requireMessenger(user);

    const messengerDocumentId = user.documentId || String(user.id);
    await strapi.db.query(ORDER_UID).updateMany({
      where: {
        messengerDocumentId,
        messengerSeenAt: { $null: true },
      },
      data: { messengerSeenAt: new Date().toISOString() },
    });

    ctx.body = { data: { ok: true } };
  },

  async messengerUpdateStatus(ctx) {
    const user = await getAuthUser(ctx);
    requireMessenger(user);
    await expireStaleOrders();

    const documentId = normalizeText(ctx.params.documentId);
    const body = ctx.request.body?.data ?? ctx.request.body ?? {};
    const status = normalizeText(body.status);

    if (status !== 'Entregada') {
      ctx.throw(400, 'El mensajero solo puede marcar un pedido como entregado');
    }

    const order = await strapi.db.query(ORDER_UID).findOne({
      where: { documentId },
      populate: ['productImage'],
    });

    if (!order) {
      ctx.throw(404, 'No se encontró el pedido');
    }

    const messengerDocumentId = user.documentId || String(user.id);
    if (order.messengerDocumentId !== messengerDocumentId) {
      ctx.throw(403, 'Este pedido no está asignado a tu cuenta');
    }

    if (order.status === 'Entregada') {
      ctx.body = {
        data: mapOrder(order, { includeMessengerFee: true }),
      };
      return;
    }

    if (order.status !== 'En camino') {
      ctx.throw(400, 'El pedido no está en camino');
    }

    const updatedOrder = await deliverOrder(order, {
      deliveredByDocumentId: messengerDocumentId,
      closeSale: false,
    });

    ctx.body = {
      data: mapOrder(updatedOrder, { includeMessengerFee: true }),
    };
  },

  async listMessengers(ctx) {
    const user = await getAuthUser(ctx);
    requireAdmin(user);

    const users =
      (await strapi.db.query(USER_UID).findMany({
        populate: ['role'],
        orderBy: { id: 'asc' },
        limit: 500,
      })) || [];
    const messengers = users.filter((item) => isMessengerRole(item));
    const orders =
      (await strapi.db.query(ORDER_UID).findMany({
        where: { messengerDocumentId: { $notNull: true } },
        limit: 5000,
        select: [
          'messengerDocumentId',
          'status',
          'messengerFee',
          'messengerPaid',
        ],
      })) || [];

    const rows = messengers.map((messenger) => {
      const messengerDocumentId =
        messenger.documentId || String(messenger.id);
      const own = orders.filter(
        (order) => order.messengerDocumentId === messengerDocumentId,
      );
      const delivered = own.filter((order) => order.status === 'Entregada');
      const active = own.filter((order) =>
        ['Confirmada', 'En camino'].includes(order.status),
      );
      const sumFees = (list) =>
        list.reduce((total, order) => total + (Number(order.messengerFee) || 0), 0);

      return {
        ...mapMessengerUser(messenger),
        activeOrders: active.length,
        deliveredOrders: delivered.length,
        totalEarned: sumFees(delivered),
        pendingPayment: sumFees(
          delivered.filter((order) => !order.messengerPaid),
        ),
        paid: sumFees(delivered.filter((order) => order.messengerPaid)),
      };
    });

    ctx.body = { data: rows };
  },

  async assignMessenger(ctx) {
    const user = await getAuthUser(ctx);
    requireAdmin(user);
    await expireStaleOrders();

    const documentId = normalizeText(ctx.params.documentId);
    const body = ctx.request.body?.data ?? ctx.request.body ?? {};
    const messengerDocumentId = normalizeText(body.messengerDocumentId);

    if (!messengerDocumentId) {
      ctx.throw(400, 'Selecciona un mensajero');
    }

    const messenger = await strapi.db.query(USER_UID).findOne({
      where: { documentId: messengerDocumentId },
      populate: ['role'],
    });

    if (!messenger || !isMessengerRole(messenger)) {
      ctx.throw(404, 'No se encontró el mensajero');
    }

    if (messenger.blocked) {
      ctx.throw(400, 'El mensajero está bloqueado');
    }

    const order = await strapi.db.query(ORDER_UID).findOne({
      where: { documentId },
      populate: ['productImage'],
    });

    if (!order) {
      ctx.throw(404, 'No se encontró el pedido');
    }

    if (!['Confirmada', 'En camino'].includes(order.status)) {
      ctx.throw(
        400,
        'Solo se puede asignar un pedido confirmado o en camino',
      );
    }

    let fee;
    if (
      body.messengerFee === undefined ||
      body.messengerFee === null ||
      body.messengerFee === ''
    ) {
      fee =
        order.messengerDocumentId || Number(order.messengerFee) > 0
          ? Number(order.messengerFee) || 0
          : Number(order.deliveryTax) || 0;
    } else {
      const parsed = Number(body.messengerFee);
      if (!Number.isFinite(parsed) || parsed < 0) {
        ctx.throw(400, 'La tarifa del mensajero no es válida');
      }
      fee = Math.round(parsed);
    }

    const now = new Date().toISOString();
    const nextStatus = order.status === 'Confirmada' ? 'En camino' : order.status;
    const data = {
      messengerDocumentId,
      messengerName:
        normalizeText(messenger.clientName) ||
        normalizeText(messenger.username) ||
        normalizeText(messenger.email) ||
        'Mensajero',
      messengerPhone: normalizeText(messenger.clientPhoneNumber),
      messengerFee: fee,
      assignedAt: now,
      messengerSeenAt: null,
      messengerPaid: false,
      messengerPaidAt: null,
      deliveredByDocumentId: '',
      status: nextStatus,
    };

    await strapi.db.query(ORDER_UID).update({
      where: { documentId },
      data,
    });

    if (order.orderType === 'gestor_delivery' && order.gestorSaleDocumentId) {
      await strapi.db.query(GESTOR_SALE_UID).update({
        where: { documentId: order.gestorSaleDocumentId },
        data: { deliveryStatus: 'En camino' },
      });
    }

    const updatedOrder = await findOrder(documentId);
    await notifyMessengerAssigned(updatedOrder, messenger);
    if (order.status === 'Confirmada' && nextStatus === 'En camino') {
      await notifyOrderStatus(updatedOrder, 'En camino');
    }

    ctx.body = {
      data: mapOrder(updatedOrder, { includeMessengerFee: true }),
    };
  },

  async updateMessengerPayment(ctx) {
    const user = await getAuthUser(ctx);
    requireAdmin(user);

    const documentId = normalizeText(ctx.params.documentId);
    const body = ctx.request.body?.data ?? ctx.request.body ?? {};
    const paid = Boolean(body.paid);

    const order = await strapi.db.query(ORDER_UID).findOne({
      where: { documentId },
      populate: ['productImage'],
    });

    if (!order) {
      ctx.throw(404, 'No se encontró el pedido');
    }

    if (!order.messengerDocumentId) {
      ctx.throw(400, 'El pedido no tiene mensajero asignado');
    }

    if (order.status !== 'Entregada') {
      ctx.throw(400, 'Solo se puede marcar el pago de pedidos entregados');
    }

    await strapi.db.query(ORDER_UID).update({
      where: { documentId },
      data: {
        messengerPaid: paid,
        messengerPaidAt: paid ? new Date().toISOString() : null,
      },
    });

    const updatedOrder = await findOrder(documentId);
    ctx.body = {
      data: mapOrder(updatedOrder, { includeMessengerFee: true }),
    };
  },
};
