'use strict';

const ORDER_UID = 'api::order.order';
const PRODUCT_UID = 'api::product.product';
const COST_FIELDS = [
  'usdPrice',
  'poundPrice',
  'shopPrice',
  'weight',
  'sellPrice',
  'purchaseOrigin',
  'localCost',
];
const { handleLocalSale } = require('../../../order/services/local-sale');
const { generateUniquePublicCode } = require('../../../../utils/public-code');
const {
  notifyDiscount,
  resolveLifecycleRows,
} = require('../../../../utils/notifications');

function isProductAvailable(product) {
  const status = String(product?.deliveredStatus || '').trim();
  const vendor = String(product?.takenByVendor || '').trim();
  const availableStatus = ['Recibido', 'Disponible'].includes(status);
  const inStock = !vendor || vendor === 'En stock' || vendor === 'No asignado';
  return availableStatus && inStock;
}

function discountPercentOf(product) {
  if (!product || !product.isInDiscount || !isProductAvailable(product)) return 0;

  const category = String(product.category || '').trim().toLowerCase();
  if (category === 'conjunto') return 0;

  const raw = Number(product.discountAplicable) || 0;
  return Math.min(100, Math.max(0, raw));
}

async function notifyDiscountIfNeeded(event) {
  const data = event?.params?.data ?? {};
  const relevant =
    'isInDiscount' in data ||
    'discountAplicable' in data ||
    'deliveredStatus' in data ||
    'takenByVendor' in data ||
    'category' in data;

  if (!relevant) return;

  const where = event?.params?.where ?? {};
  const { documentId, published, current } = await resolveLifecycleRows(
    PRODUCT_UID,
    where,
  );

  if (!documentId || !published || !current) return;

  const oldPercent = discountPercentOf(current);
  const next = { ...current, ...data };
  const newPercent = discountPercentOf(next);

  if (newPercent > 0 && newPercent !== oldPercent) {
    await notifyDiscount({ ...next, documentId }, newPercent);
  }
}

function pickValue(data, current, key) {
  return key in data ? data[key] : current?.[key];
}

/**
 * Al recibir un producto (o al cambiar peso/precios de compra) se recalculan
 * el coste total y la ganancia planificada con los datos más recientes.
 */
async function recalculateCosts(event) {
  const data = event?.params?.data ?? {};
  const becomesReceived = data.deliveredStatus === 'Recibido';
  const touchesCost = COST_FIELDS.some((field) => field in data);

  if (!becomesReceived && !touchesCost) return;

  const where = event?.params?.where ?? {};
  let current = null;

  if (where.documentId) {
    current = await strapi.db.query(PRODUCT_UID).findOne({
      where: { documentId: where.documentId },
    });
  } else if (where.id) {
    current = await strapi.db.query(PRODUCT_UID).findOne({
      where: { id: where.id },
    });
  }

  if (!current) return;

  const origin = String(
    pickValue(data, current, 'purchaseOrigin') || 'internet',
  ).trim().toLowerCase();
  const sellPrice = Number(pickValue(data, current, 'sellPrice')) || 0;

  if (origin === 'local') {
    const localCost = Math.round(
      Number(pickValue(data, current, 'localCost')) || 0,
    );
    event.params.data.totalCost = localCost;
    event.params.data.gainPlanned = Math.round(sellPrice - localCost);
    return;
  }

  const shopPrice = Number(pickValue(data, current, 'shopPrice')) || 0;
  const poundPrice = Number(pickValue(data, current, 'poundPrice')) || 0;
  const weight = Number(pickValue(data, current, 'weight')) || 0;
  const usdPrice = Number(pickValue(data, current, 'usdPrice')) || 0;

  const totalCost = Math.round(
    shopPrice * usdPrice * 1.12 + weight * poundPrice * usdPrice,
  );

  event.params.data.totalCost = totalCost;
  event.params.data.gainPlanned = Math.round(sellPrice - totalCost);
}

function applyLocalCosts(data) {
  if (String(data?.purchaseOrigin || 'internet').trim().toLowerCase() !== 'local') {
    return;
  }

  const localCost = Math.round(Number(data.localCost) || 0);
  const sellPrice = Number(data.sellPrice) || 0;
  data.localCost = localCost;
  data.totalCost = localCost;
  data.gainPlanned = Math.round(sellPrice - localCost);
}

/**
 * Cuando un producto reservado se marca como recibido, la reserva ya puede
 * tener precio final. Se actualiza el pedido para que el administrador pueda
 * confirmarlo desde la vista de Pedidos.
 */
module.exports = {
  async beforeCreate(event) {
    const data = event?.params?.data ?? {};

    applyLocalCosts(data);

    if (!data.publicCode) {
      data.publicCode = await generateUniquePublicCode(strapi, PRODUCT_UID);
    }
  },

  async beforeUpdate(event) {
    await recalculateCosts(event);
    try {
      await notifyDiscountIfNeeded(event);
    } catch (error) {
      strapi.log.error(
        `[notifications] Error notificando rebaja: ${error.message}`,
      );
    }
  },

  async afterUpdate(event) {
    const result = event?.result ?? {};
    const documentId = result.documentId;

    if (!documentId) return;

    const product = await strapi.db.query('api::product.product').findOne({
      where: { documentId },
    });

    if (!product) return;

    // Venta local de un producto reservado: se ajusta el pedido antes de
    // seguir con el flujo normal de productos recibidos.
    if (product.deliveredStatus === 'Vendido' && product.reservedForOrder) {
      await handleLocalSale(strapi, product.documentId);
      return;
    }

    if (!['Recibido', 'Disponible'].includes(product.deliveredStatus)) return;
    if (!product.reservedForOrder) return;

    const price = Math.round(Number(product.sellPrice) || 0);
    if (price <= 0) return;

    const order = await strapi.db.query(ORDER_UID).findOne({
      where: {
        orderCode: product.reservedForOrder,
        status: 'Reservado',
      },
    });

    if (!order) return;
    if (Number(order.productPrice) > 0) return;

    await strapi.db.query(ORDER_UID).update({
      where: { documentId: order.documentId },
      data: {
        productPrice: price,
        basePrice: price,
        reservationExpiresAt: null,
      },
    });
  },
};
