'use strict';

const NOTIFICATION_UID = 'api::notification.notification';
const USER_UID = 'plugin::users-permissions.user';

function phoneDigits(value) {
  return String(value ?? '').replace(/\D/g, '');
}

function phonesMatch(left, right) {
  const a = phoneDigits(left);
  const b = phoneDigits(right);

  if (!a || !b) return false;
  if (a === b) return true;

  return a.length >= 8 && b.length >= 8 && a.slice(-8) === b.slice(-8);
}

function formatMoney(value) {
  return `$${new Intl.NumberFormat('es-ES').format(Math.round(Number(value) || 0))}`;
}

function roleType(user) {
  return typeof user?.role === 'string' ? user.role : user?.role?.type || '';
}

async function getUsers() {
  try {
    return (
      (await strapi.db.query(USER_UID).findMany({
        populate: ['role'],
        limit: 2000,
      })) || []
    );
  } catch (error) {
    strapi.log.error(`[notifications] No se pudieron leer los usuarios: ${error.message}`);
    return [];
  }
}

async function getAdminRecipientIds() {
  const users = await getUsers();
  return users
    .filter((user) => ['authenticated', 'admin'].includes(roleType(user)))
    .map((user) => user.id);
}

async function getAllClientRecipientIds() {
  const users = await getUsers();
  return users
    .filter((user) => roleType(user) === 'client' && !user.blocked)
    .map((user) => user.id);
}

async function getClientRecipientIdsByPhone(phone) {
  if (!phoneDigits(phone)) return [];
  const users = await getUsers();
  return users
    .filter(
      (user) =>
        roleType(user) === 'client' &&
        !user.blocked &&
        phonesMatch(user.clientPhoneNumber, phone),
    )
    .map((user) => user.id);
}

async function getClientRecipientIdsForOrder(order) {
  if (order?.clientDocumentId) {
    const user = await strapi.db.query(USER_UID).findOne({
      where: { documentId: order.clientDocumentId },
      select: ['id'],
    });
    if (user?.id) return [user.id];
  }

  if (order?.clientPhoneNumber) {
    return getClientRecipientIdsByPhone(order.clientPhoneNumber);
  }

  return [];
}

async function notifyRecipients(recipientIds, payload) {
  const ids = [
    ...new Set(
      (recipientIds || []).map((id) => Number(id)).filter((id) => Number.isFinite(id) && id > 0),
    ),
  ];

  for (const recipientId of ids) {
    try {
      if (payload.dedupeKey) {
        const existing = await strapi.db.query(NOTIFICATION_UID).findOne({
          where: {
            recipient: { id: recipientId },
            dedupeKey: payload.dedupeKey,
          },
          select: ['id'],
        });
        if (existing) continue;
      }

      await strapi.db.query(NOTIFICATION_UID).create({
        data: {
          recipient: recipientId,
          type: payload.type || 'general',
          title: payload.title || 'Notificación',
          body: payload.body || '',
          url: payload.url || '',
          data: payload.data ?? null,
          dedupeKey: payload.dedupeKey || null,
        },
      });
    } catch (error) {
      strapi.log.error(
        `[notifications] No se pudo crear la notificación para ${recipientId}: ${error.message}`,
      );
    }
  }
}

async function notifyAdmins(payload) {
  try {
    const ids = await getAdminRecipientIds();
    await notifyRecipients(ids, payload);
  } catch (error) {
    strapi.log.error(`[notifications] Error notificando admins: ${error.message}`);
  }
}

async function notifyAllClients(payload) {
  try {
    const ids = await getAllClientRecipientIds();
    await notifyRecipients(ids, payload);
  } catch (error) {
    strapi.log.error(`[notifications] Error notificando clientes: ${error.message}`);
  }
}

async function notifyNewOrder(order) {
  if (!order) return;

  const clientName = order.clientName || 'Un cliente';
  const total = order.total ?? order.productPrice;
  const productName = order.productName || 'un pedido';

  await notifyAdmins({
    type: 'order_new',
    title: 'Nuevo pedido',
    body: `${clientName} pidió ${productName} por ${formatMoney(total)}.`,
    url: '/pedidos',
    data: {
      orderDocumentId: order.documentId,
      orderCode: order.orderCode || '',
    },
    dedupeKey: `order-new:${order.documentId}`,
  });
}

async function notifyOrderStatus(order, status) {
  if (!order || !status) return;

  try {
    const recipientIds = await getClientRecipientIdsForOrder(order);
    const label =
      status === 'Cancelada'
        ? 'Pedido cancelado'
        : status === 'Entregada'
          ? 'Pedido entregado'
          : status === 'En camino'
            ? 'Pedido en camino'
            : status === 'Confirmada'
              ? 'Pedido confirmado'
              : 'Pedido actualizado';

    await notifyRecipients(recipientIds, {
      type: 'order_status',
      title: label,
      body: `Tu pedido ${order.orderCode || ''} está ahora en estado: ${status}.`,
      url: '/tienda-online?tab=profile',
      data: { orderDocumentId: order.documentId, status },
      dedupeKey: `order-status:${order.documentId}:${status}`,
    });
  } catch (error) {
    strapi.log.error(`[notifications] Error notificando pedido: ${error.message}`);
  }
}

async function notifyMessengerAssigned(order, messenger) {
  if (!order || !messenger?.id) return;

  try {
    const fee = Number(order.messengerFee) || 0;
    const parts = [
      `Pedido ${order.orderCode || ''} para ${order.clientName || 'un cliente'}.`,
      order.deliveryAddress ? `Dirección: ${order.deliveryAddress}.` : '',
      fee > 0 ? `Ganas ${formatMoney(fee)} al entregarlo.` : '',
    ].filter(Boolean);

    await notifyRecipients([messenger.id], {
      type: 'order_assigned',
      title: 'Nuevo pedido asignado',
      body: parts.join(' '),
      url: '/tienda-online?tab=pedidos',
      data: {
        orderDocumentId: order.documentId,
        orderCode: order.orderCode || '',
        messengerFee: fee,
      },
      dedupeKey: `order-assigned:${order.documentId}:${order.messengerDocumentId || messenger.documentId || messenger.id}:${order.assignedAt || ''}`,
    });
  } catch (error) {
    strapi.log.error(
      `[notifications] Error notificando al mensajero: ${error.message}`,
    );
  }
}

async function notifyEncargoStatus(encargo, status) {
  if (!encargo || !status) return;

  try {
    const recipientIds = await getClientRecipientIdsByPhone(
      encargo.ownerPhoneNumber,
    );
    if (recipientIds.length === 0) return;

    await notifyRecipients(recipientIds, {
      type: 'encargo_status',
      title: 'Tu encargo cambió de estado',
      body: `"${encargo.productDescription || 'Tu encargo'}" está ahora en: ${status}.`,
      url: '/tienda-online?tab=profile',
      data: { encargoDocumentId: encargo.documentId, status },
      dedupeKey: `encargo-status:${encargo.documentId}:${status}`,
    });
  } catch (error) {
    strapi.log.error(`[notifications] Error notificando encargo: ${error.message}`);
  }
}

async function notifyDiscount(product, percent) {
  if (!product || !(Number(percent) > 0)) return;

  try {
    const day = new Date().toISOString().slice(0, 10);

    await notifyAllClients({
      type: 'discount_new',
      title: 'Nueva rebaja',
      body: `${product.productDescription || 'Un producto'} con ${percent}% de descuento.`,
      url: `/tienda-online/producto/${product.documentId}`,
      data: {
        productDocumentId: product.documentId,
        discountPercent: Number(percent),
      },
      dedupeKey: `product-discount:${product.documentId}:${percent}:${day}`,
    });
  } catch (error) {
    strapi.log.error(`[notifications] Error notificando rebaja: ${error.message}`);
  }
}

/**
 * Resuelve las filas (borrador y publicada) relacionadas con el `where` de un
 * lifecycle de Strapi. En v5 el `where.id` suele ser el id numérico de una de
 * las filas; hay que obtener su documentId para consultar todas las versiones.
 */
async function resolveLifecycleRows(uid, where = {}) {
  let documentId =
    typeof where?.documentId === 'string' ? where.documentId : null;
  let targetRow = null;

  if (where?.id !== undefined && where?.id !== null) {
    const rawId = String(where.id).trim();
    const numericId = Number(rawId);

    if (Number.isInteger(numericId) && String(numericId) === rawId && numericId > 0) {
      targetRow = await strapi.db.query(uid).findOne({
        where: { id: numericId },
      });
      if (targetRow?.documentId) {
        documentId = documentId || targetRow.documentId;
      }
    } else if (!documentId) {
      documentId = rawId;
    }
  }

  if (!documentId) {
    return {
      documentId: null,
      rows: [],
      current: null,
      published: null,
    };
  }

  const rows =
    (await strapi.db.query(uid).findMany({
      where: { documentId },
      limit: 5,
    })) || [];

  const current =
    targetRow ||
    rows.find((row) => String(row.id) === String(where?.id)) ||
    rows.find((row) => row.publishedAt) ||
    rows[0] ||
    null;
  const published = rows.find((row) => row.publishedAt) || null;

  return { documentId, rows, current, published };
}

module.exports = {
  phonesMatch,
  resolveLifecycleRows,
  notifyRecipients,
  notifyAdmins,
  notifyAllClients,
  notifyNewOrder,
  notifyOrderStatus,
  notifyMessengerAssigned,
  notifyEncargoStatus,
  notifyDiscount,
};
