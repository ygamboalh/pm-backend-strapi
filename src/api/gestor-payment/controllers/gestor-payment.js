'use strict';

const {
  normalizeText,
  roleType,
  userDocumentId,
  displayName,
  getAuthUser,
  requireAdmin,
  requireGestor,
  buildCode,
  createCashMovement,
  findUserByDocumentId,
  getAdminUserIds,
} = require('../../../utils/gestor');
const { notifyRecipients } = require('../../../utils/notifications');

const SALE_UID = 'api::gestor-sale.gestor-sale';
const PAYMENT_UID = 'api::gestor-payment.gestor-payment';

function parseItems(value) {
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

function mapPayment(row) {
  if (!row) return null;
  return {
    id: row.documentId,
    documentId: row.documentId,
    paymentCode: row.paymentCode || '',
    gestorDocumentId: row.gestorDocumentId || '',
    gestorName: row.gestorName || '',
    gestorPhone: row.gestorPhone || '',
    origin: row.origin || 'solicitud',
    status: row.status || 'Solicitada',
    amount: Math.round(Number(row.amount) || 0),
    items: parseItems(row.items),
    method: row.method || '',
    note: row.note || '',
    monthKey: row.monthKey || '',
    requestedAt: row.requestedAt || row.createdAt || null,
    closedAt: row.closedAt || null,
    closedByDocumentId: row.closedByDocumentId || '',
    cashMovementDocumentId: row.cashMovementDocumentId || '',
    createdAt: row.createdAt || null,
    updatedAt: row.updatedAt || null,
  };
}

function saleSnapshot(sale) {
  return {
    saleDocumentId: sale.documentId,
    saleCode: sale.saleCode || '',
    productName: sale.productName || 'Producto',
    clientName: sale.clientName || '',
    salePrice: Math.round(Number(sale.finalSalePrice) || 0),
    commissionAmount: Math.round(Number(sale.commissionAmount) || 0),
    closedAt: sale.closedAt || null,
  };
}

async function notifyUser(documentId, payload) {
  const user = await findUserByDocumentId(documentId);
  if (!user?.id) return;
  await notifyRecipients([user.id], payload);
}

async function releasePaymentSales(payment) {
  const items = parseItems(payment.items);
  for (const item of items) {
    if (!item?.saleDocumentId) continue;
    await strapi.db.query(SALE_UID).updateMany({
      where: {
        documentId: item.saleDocumentId,
        paymentDocumentId: payment.documentId,
      },
      data: { paymentStatus: 'Por pagar', paymentDocumentId: '' },
    });
  }
}

async function createExpense({ amount, motive, note, movementDate }) {
  return createCashMovement({
    type: 'expense',
    amount,
    motive,
    note,
    movementDate,
  });
}

module.exports = {
  async createRequest(ctx) {
    const user = await getAuthUser(ctx);
    requireGestor(user);
    const gestorDocumentId = userDocumentId(user);
    const gestorName = displayName(user, 'Gestor');
    const body = ctx.request.body?.data ?? ctx.request.body ?? {};
    const requestedIds = Array.isArray(body.saleDocumentIds)
      ? [...new Set(body.saleDocumentIds.map(normalizeText).filter(Boolean))]
      : [];

    const sales =
      (await strapi.db.query(SALE_UID).findMany({
        where: {
          gestorDocumentId,
          status: 'Cerrada',
          paymentStatus: 'Por pagar',
        },
        orderBy: { closedAt: 'asc' },
        limit: 500,
      })) || [];

    const selected =
      requestedIds.length > 0
        ? sales.filter((sale) => requestedIds.includes(sale.documentId))
        : sales;

    if (requestedIds.length > 0 && selected.length !== requestedIds.length) {
      ctx.throw(
        400,
        'Alguna de las ventas seleccionadas ya no está disponible para solicitar pago',
      );
    }

    if (selected.length === 0) {
      ctx.throw(400, 'No tienes comisiones disponibles para solicitar');
    }

    const amount = selected.reduce(
      (sum, sale) => sum + Math.round(Number(sale.commissionAmount) || 0),
      0,
    );
    if (amount <= 0) {
      ctx.throw(400, 'El monto a solicitar debe ser mayor que 0');
    }

    const now = new Date().toISOString();
    const created = await strapi.db.query(PAYMENT_UID).create({
      data: {
        paymentCode: buildCode('GP'),
        gestorDocumentId,
        gestorName,
        gestorPhone: normalizeText(user.clientPhoneNumber),
        origin: 'solicitud',
        status: 'Solicitada',
        amount,
        items: selected.map(saleSnapshot),
        note: normalizeText(body.note).slice(0, 300),
        requestedAt: now,
      },
    });

    for (const sale of selected) {
      await strapi.db.query(SALE_UID).update({
        where: { documentId: sale.documentId },
        data: {
          paymentStatus: 'Solicitada',
          paymentDocumentId: created.documentId,
        },
      });
    }

    const payment = await strapi.db.query(PAYMENT_UID).findOne({
      where: { documentId: created.documentId },
    });

    const adminIds = await getAdminUserIds();
    await notifyRecipients(adminIds, {
      type: 'gestor_payment_request',
      title: 'Solicitud de pago de gestor',
      body: `${gestorName} solicitó un pago de $${amount}.`,
      url: '/pagos-gestores',
      data: {
        paymentDocumentId: payment.documentId,
        paymentCode: payment.paymentCode,
      },
      dedupeKey: `gestor-payment-request:${payment.documentId}`,
    });

    ctx.body = { data: mapPayment(payment) };
  },

  async mine(ctx) {
    const user = await getAuthUser(ctx);
    requireGestor(user);
    const gestorDocumentId = userDocumentId(user);
    const payments = await strapi.db.query(PAYMENT_UID).findMany({
      where: { gestorDocumentId },
      orderBy: { requestedAt: 'desc' },
      limit: 300,
    });
    ctx.body = { data: (payments || []).map(mapPayment) };
  },

  async list(ctx) {
    const user = await getAuthUser(ctx);
    requireAdmin(user);
    const status = normalizeText(ctx.query.status);
    const gestorDocumentId = normalizeText(ctx.query.gestorDocumentId);
    const monthKey = normalizeText(ctx.query.monthKey);
    const where = {
      ...(status ? { status } : {}),
      ...(gestorDocumentId ? { gestorDocumentId } : {}),
      ...(monthKey ? { monthKey } : {}),
    };
    const payments = await strapi.db.query(PAYMENT_UID).findMany({
      where,
      orderBy: { requestedAt: 'desc' },
      limit: 500,
    });
    ctx.body = { data: (payments || []).map(mapPayment) };
  },

  async close(ctx) {
    const user = await getAuthUser(ctx);
    requireAdmin(user);
    const documentId = normalizeText(ctx.params.documentId);
    const body = ctx.request.body?.data ?? ctx.request.body ?? {};
    const payment = await strapi.db.query(PAYMENT_UID).findOne({
      where: { documentId },
    });
    if (!payment) ctx.throw(404, 'No se encontró la solicitud de pago');
    if (payment.status !== 'Solicitada') {
      ctx.throw(400, 'Esta solicitud de pago ya fue procesada');
    }

    const now = new Date().toISOString();
    const method = normalizeText(body.method) || 'efectivo';
    const note = normalizeText(body.note).slice(0, 300);
    const cash = await createExpense({
      amount: payment.amount,
      motive: `Pago gestor - ${payment.gestorName || 'Gestor'}`,
      note: `Pago ${payment.paymentCode}${note ? ` · ${note}` : ''}`,
      movementDate: now,
    });

    await strapi.db.query(PAYMENT_UID).update({
      where: { documentId },
      data: {
        status: 'Cerrada',
        method,
        note,
        closedAt: now,
        closedByDocumentId: userDocumentId(user),
        cashMovementDocumentId: cash?.documentId || '',
      },
    });

    const items = parseItems(payment.items);
    for (const item of items) {
      if (!item?.saleDocumentId) continue;
      await strapi.db.query(SALE_UID).updateMany({
        where: { documentId: item.saleDocumentId },
        data: {
          paymentStatus: 'Pagada',
          paymentDocumentId: payment.documentId,
        },
      });
    }

    const updated = await strapi.db.query(PAYMENT_UID).findOne({
      where: { documentId },
    });

    await notifyUser(payment.gestorDocumentId, {
      type: 'gestor_payment_ready',
      title: 'Pago listo para recibir',
      body: `Tu pago de $${payment.amount} está listo para recibir.`,
      url: '/tienda-online?tab=gestor',
      data: {
        paymentDocumentId: payment.documentId,
        paymentCode: payment.paymentCode,
        amount: payment.amount,
      },
      dedupeKey: `gestor-payment-ready:${payment.documentId}`,
    });

    ctx.body = { data: mapPayment(updated) };
  },

  async cancel(ctx) {
    const user = await getAuthUser(ctx);
    const role = roleType(user);
    const documentId = normalizeText(ctx.params.documentId);
    const payment = await strapi.db.query(PAYMENT_UID).findOne({
      where: { documentId },
    });
    if (!payment) ctx.throw(404, 'No se encontró la solicitud de pago');
    if (payment.status !== 'Solicitada') {
      ctx.throw(400, 'Esta solicitud de pago ya fue procesada');
    }
    if (role === 'gestor') {
      if (payment.gestorDocumentId !== userDocumentId(user)) {
        ctx.throw(403, 'Esta solicitud no es tuya');
      }
    } else if (!['authenticated', 'admin'].includes(role)) {
      ctx.throw(403, 'No tienes permiso para cancelar esta solicitud');
    }

    await releasePaymentSales(payment);
    const updated = await strapi.db.query(PAYMENT_UID).update({
      where: { documentId },
      data: { status: 'Cancelada' },
    });

    if (['authenticated', 'admin'].includes(role)) {
      await notifyUser(payment.gestorDocumentId, {
        type: 'gestor_payment_cancelled',
        title: 'Solicitud de pago cancelada',
        body: `Tu solicitud de pago ${payment.paymentCode} fue cancelada. Puedes solicitarla de nuevo.`,
        url: '/tienda-online?tab=gestor',
        data: { paymentDocumentId: payment.documentId },
        dedupeKey: `gestor-payment-cancelled:${payment.documentId}`,
      });
    }

    ctx.body = { data: mapPayment(updated) };
  },

  async monthly(ctx) {
    const user = await getAuthUser(ctx);
    requireAdmin(user);
    const body = ctx.request.body?.data ?? ctx.request.body ?? {};
    const gestorDocumentId = normalizeText(body.gestorDocumentId);
    const monthKey = normalizeText(body.monthKey);

    if (!gestorDocumentId) {
      ctx.throw(400, 'Selecciona un gestor');
    }
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(monthKey)) {
      ctx.throw(400, 'Selecciona un mes válido');
    }

    const gestor = await findUserByDocumentId(gestorDocumentId);
    if (!gestor || roleType(gestor) !== 'gestor') {
      ctx.throw(404, 'No se encontró el gestor');
    }

    const sales =
      (await strapi.db.query(SALE_UID).findMany({
        where: {
          gestorDocumentId,
          status: 'Cerrada',
        },
        orderBy: { closedAt: 'asc' },
        limit: 1000,
      })) || [];

    const selected = sales.filter((sale) => {
      if (!['Por pagar', 'Solicitada'].includes(sale.paymentStatus)) {
        return false;
      }
      if (!sale.closedAt) return false;
      const date = new Date(sale.closedAt);
      if (Number.isNaN(date.getTime())) return false;
      return date.toISOString().slice(0, 7) === monthKey;
    });

    if (selected.length === 0) {
      ctx.throw(
        400,
        'No hay comisiones pendientes de ese gestor para el mes seleccionado',
      );
    }

    const selectedIds = new Set(selected.map((sale) => sale.documentId));
    const pendingPayments =
      (await strapi.db.query(PAYMENT_UID).findMany({
        where: { gestorDocumentId, status: 'Solicitada' },
        limit: 500,
      })) || [];

    for (const pending of pendingPayments) {
      const items = parseItems(pending.items);
      const overlaps = items.some((item) =>
        selectedIds.has(item?.saleDocumentId),
      );
      if (!overlaps) continue;
      await releasePaymentSales(pending);
      await strapi.db.query(PAYMENT_UID).update({
        where: { documentId: pending.documentId },
        data: {
          status: 'Cancelada',
          note: `${normalizeText(pending.note)}${
            normalizeText(pending.note) ? ' · ' : ''
          }Incluida en pago mensual ${monthKey}`,
        },
      });
    }

    const amount = selected.reduce(
      (sum, sale) => sum + Math.round(Number(sale.commissionAmount) || 0),
      0,
    );
    if (amount <= 0) {
      ctx.throw(400, 'El monto del pago mensual debe ser mayor que 0');
    }

    const now = new Date().toISOString();
    const method = normalizeText(body.method) || 'efectivo';
    const note = normalizeText(body.note).slice(0, 300);
    const gestorName = displayName(gestor, 'Gestor');
    const paymentCode = buildCode('GP');
    const cash = await createExpense({
      amount,
      motive: `Pago gestor mensual - ${gestorName}`,
      note: `Pago ${paymentCode} (${monthKey})${note ? ` · ${note}` : ''}`,
      movementDate: now,
    });

    const created = await strapi.db.query(PAYMENT_UID).create({
      data: {
        paymentCode,
        gestorDocumentId,
        gestorName,
        gestorPhone: normalizeText(gestor.clientPhoneNumber),
        origin: 'mensual',
        status: 'Cerrada',
        amount,
        items: selected.map(saleSnapshot),
        method,
        note,
        monthKey,
        requestedAt: now,
        closedAt: now,
        closedByDocumentId: userDocumentId(user),
        cashMovementDocumentId: cash?.documentId || '',
      },
    });

    for (const sale of selected) {
      await strapi.db.query(SALE_UID).update({
        where: { documentId: sale.documentId },
        data: {
          paymentStatus: 'Pagada',
          paymentDocumentId: created.documentId,
        },
      });
    }

    const payment = await strapi.db.query(PAYMENT_UID).findOne({
      where: { documentId: created.documentId },
    });

    await notifyUser(gestorDocumentId, {
      type: 'gestor_payment_ready',
      title: 'Pago mensual listo para recibir',
      body: `Tu pago mensual de $${amount} está listo para recibir.`,
      url: '/tienda-online?tab=gestor',
      data: {
        paymentDocumentId: payment.documentId,
        paymentCode: payment.paymentCode,
        amount,
        monthKey,
      },
      dedupeKey: `gestor-payment-ready:${payment.documentId}`,
    });

    ctx.body = { data: mapPayment(payment) };
  },
};
