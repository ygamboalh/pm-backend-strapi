'use strict';

const ORDER_UID = 'api::order.order';
const PRODUCT_UID = 'api::product.product';
const COST_FIELDS = ['usdPrice', 'poundPrice', 'shopPrice', 'weight'];
const { handleLocalSale } = require('../../../order/services/local-sale');
const { generateUniquePublicCode } = require('../../../../utils/public-code');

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

  const shopPrice = Number(pickValue(data, current, 'shopPrice')) || 0;
  const poundPrice = Number(pickValue(data, current, 'poundPrice')) || 0;
  const weight = Number(pickValue(data, current, 'weight')) || 0;
  const usdPrice = Number(pickValue(data, current, 'usdPrice')) || 0;
  const sellPrice = Number(pickValue(data, current, 'sellPrice')) || 0;

  const totalCost = Math.round(
    shopPrice * usdPrice * 1.12 + weight * poundPrice * usdPrice,
  );

  event.params.data.totalCost = totalCost;
  event.params.data.gainPlanned = Math.round(sellPrice - totalCost);
}

/**
 * Cuando un producto reservado se marca como recibido, la reserva ya puede
 * tener precio final. Se actualiza el pedido para que el administrador pueda
 * confirmarlo desde la vista de Pedidos.
 */
module.exports = {
  async beforeCreate(event) {
    const data = event?.params?.data ?? {};

    if (!data.publicCode) {
      data.publicCode = await generateUniquePublicCode(strapi, PRODUCT_UID);
    }
  },

  async beforeUpdate(event) {
    await recalculateCosts(event);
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
