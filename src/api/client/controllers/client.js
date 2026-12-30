'use strict';

const crypto = require('crypto');

const USER_UID = 'plugin::users-permissions.user';
const ORDER_UID = 'api::order.order';
const PRODUCT_UID = 'api::product.product';
const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function normalizeText(value) {
  return String(value ?? '').trim();
}

function normalizeOrderItems(value) {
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

function slugifyName(name) {
  return (
    normalizeText(name)
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 24) || 'cliente'
  );
}

function randomBlock(length) {
  let block = '';
  for (let index = 0; index < length; index += 1) {
    block += CODE_CHARS[crypto.randomInt(0, CODE_CHARS.length)];
  }
  return block;
}

async function uniqueGivenReferalCode() {
  for (let attempt = 0; attempt < 10; attempt += 1) {
    const code = `PMN-${randomBlock(12)}`;
    const exists = await strapi.db
      .query(USER_UID)
      .findOne({ where: { givenReferalCode: code } });
    if (!exists) return code;
  }
  return `PMN-${Date.now().toString(36).toUpperCase()}`;
}

async function uniqueUsername(name) {
  const base = slugifyName(name);
  for (let attempt = 0; attempt < 10; attempt += 1) {
    const username = `${base}-${crypto.randomBytes(2).toString('hex')}`;
    const exists = await strapi.db
      .query(USER_UID)
      .findOne({ where: { username } });
    if (!exists) return username;
  }
  return `${base}-${Date.now().toString(36)}`;
}

async function getProfileFolder() {  const folderUid = 'plugin::upload.folder';
  const existing = await strapi.db
    .query(folderUid)
    .findOne({ where: { name: 'profile', parent: null } });

  if (existing) return existing;

  return strapi.plugin('upload').service('folder').create({
    name: 'profile',
    parent: null,
  });
}

async function uploadProfilePicture(file, { name, username }) {
  if (!file) return null;

  const folder = await getProfileFolder();
  const [media] = await strapi.plugin('upload').service('upload').upload({
    data: {
      fileInfo: {
        name: `${username}-profile`,
        alternativeText: `Foto de perfil de ${name}`,
        folder: folder.id,
      },
    },
    files: file,
  });

  return media ?? null;
}

/**
 * Registro público de clientes de la tienda. Crea el usuario con los valores
 * iniciales del programa de beneficios y sube la foto a la carpeta "profile".
 */
function phoneKey(value) {
  const digits = phoneDigits(value);
  return digits.length >= 8 ? digits.slice(-8) : digits;
}

function summarizeOrders(orders = []) {
  const delivered = orders.filter((order) => order.status === 'Entregada');
  const pending = orders.filter((order) =>
    ['Pendiente', 'Confirmada', 'En camino'].includes(order.status),
  );

  return {
    ordersCount: orders.length,
    deliveredOrders: delivered.length,
    pendingOrders: pending.length,
    totalSpent: delivered.reduce(
      (sum, order) => sum + (Number(order.productPrice) || 0),
      0,
    ),
    totalDiscount: delivered.reduce(
      (sum, order) => sum + (Number(order.discountAmount) || 0),
      0,
    ),
    lastOrderAt: orders[0]?.createdAt || null,
    lastDeliveredAt: delivered[0]?.deliveredAt || null,
    recentOrders: orders.slice(0, 5).map((order) => ({
      id: order.documentId,
      code: order.orderCode || '',
      productName: order.productName || 'Producto',
      productCategory: order.productCategory || '',
      productPrice: Number(order.productPrice) || 0,
      total:
        order.total === null || order.total === undefined
          ? Number(order.productPrice) || 0
          : Number(order.total) || 0,
      deliveryTax: Number(order.deliveryTax) || 0,
      items: Array.isArray(order.items) ? order.items : [],
      basePrice: Number(order.basePrice) || 0,
      discountPercent: Number(order.discountPercent) || 0,
      discountLabel: order.discountLabel || '',
      discountAmount: Number(order.discountAmount) || 0,
      pointsEarned: Number(order.pointsEarned) || 0,
      status: order.status || '',
      createdAt: order.createdAt || null,
      deliveredAt: order.deliveredAt || null,
      deliveryAddress: order.deliveryAddress || '',
      image: mediaUrl(firstMedia(order.productImage)),
    })),
  };
}

function summarizeEncargos(encargos = []) {
  const delivered = encargos.filter(
    (encargo) => encargo.deliveredStatus === 'Entregado',
  );
  const pending = encargos.filter(
    (encargo) => encargo.deliveredStatus !== 'Entregado',
  );

  return {
    encargosCount: encargos.length,
    deliveredEncargos: delivered.length,
    pendingEncargos: pending.length,
    lastEncargoAt: encargos[0]?.encargoCreatedAt || null,
    recentEncargos: encargos.slice(0, 5).map((encargo) => ({
      id: encargo.documentId,
      description: encargo.productDescription || 'Encargo',
      category: encargo.category || '',
      shopName: encargo.shopName || '',
      price: Number(encargo.productPrice) || 0,
      status: encargo.deliveredStatus || 'Pendiente',
      date: encargo.encargoCreatedAt || null,
      deliveredAt:
        encargo.deliveredStatus === 'Entregado'
          ? encargo.deliveredAt || null
          : null,
      image: mediaUrl(firstMedia(encargo.productImage)),
    })),
  };
}

function recalculateOrderAfterItemCancel(order, remainingItems) {
  const baseTotal = remainingItems.reduce((sum, item) => {
    const reference =
      Number(item.referencePrice) || Number(item.basePrice) || 0;
    return sum + reference * (Number(item.quantity) || 1);
  }, 0);
  const subtotal = remainingItems.reduce(
    (sum, item) =>
      sum + (Number(item.price) || 0) * (Number(item.quantity) || 1),
    0,
  );
  const productDiscountTotal = remainingItems.reduce(
    (sum, item) =>
      sum +
      ((Number(item.basePrice) || 0) - (Number(item.price) || 0)) *
        (Number(item.quantity) || 1),
    0,
  );
  const localDiscountTotal = remainingItems.reduce(
    (sum, item) => sum + (Number(item.localDiscount) || 0),
    0,
  );
  const clientPercent = Number(order.discountPercent) || 0;
  const clientDiscountAmount = Math.round(
    (subtotal * clientPercent) / 100,
  );
  let allocated = 0;

  const items = remainingItems.map((item, index) => {
    const quantity = Number(item.quantity) || 1;
    const lineGross = (Number(item.price) || 0) * quantity;
    const isLast = index === remainingItems.length - 1;
    const clientDiscount =
      clientDiscountAmount <= 0
        ? 0
        : isLast
          ? Math.max(0, clientDiscountAmount - allocated)
          : Math.round(
              clientDiscountAmount *
                (subtotal > 0 ? lineGross / subtotal : 0),
            );
    allocated += clientDiscount;

    return {
      ...item,
      clientDiscount,
      lineTotal: Math.max(0, lineGross - clientDiscount),
    };
  });

  const productPrice = Math.max(0, subtotal - clientDiscountAmount);
  const deliveryTax = Math.max(0, Number(order.deliveryTax) || 0);
  const first = items[0];
  const summaryName =
    items.length === 1
      ? `${first.productName || 'Producto'}${
          (Number(first.quantity) || 1) > 1 ? ` x${first.quantity}` : ''
        }`
      : `${items.length} productos`;

  return {
    items,
    baseTotal,
    productPrice,
    discountAmount:
      localDiscountTotal + productDiscountTotal + clientDiscountAmount,
    total: productPrice + deliveryTax,
    productDocumentId: first.productDocumentId || '',
    productName: summaryName,
    productCategory: first.productCategory || '',
  };
}

function toNumberInRange(value, fallback, max) {
  if (value === undefined || value === null || value === '') return fallback;
  const number = Number(value);
  if (!Number.isFinite(number)) return fallback;
  return Math.min(max, Math.max(0, Math.round(number)));
}

function roleTypeOf(user) {
  return typeof user?.role === 'string' ? user.role : user?.role?.type || '';
}

async function requireAdminUser(ctx) {
  if (!ctx.state.user) {
    ctx.throw(401, 'Inicia sesión para continuar');
  }

  const actor = await strapi.db.query(USER_UID).findOne({
    where: { id: ctx.state.user.id },
    populate: ['role'],
  });

  if (!actor) {
    ctx.throw(404, 'No se encontró tu cuenta');
  }

  if (!['authenticated', 'admin'].includes(roleTypeOf(actor))) {
    ctx.throw(403, 'Solo administradores');
  }

  return actor;
}

function mapStaffUser(user, fallbackRole = '') {
  return {
    id: user.documentId || String(user.id),
    documentId: user.documentId || String(user.id),
    username: user.username || '',
    name:
      normalizeText(user.clientName) ||
      normalizeText(user.username) ||
      normalizeText(user.email) ||
      'Usuario',
    email: user.email || '',
    phone: user.clientPhoneNumber || '',
    role: roleTypeOf(user) || fallbackRole,
    blocked: Boolean(user.blocked),
    confirmed: Boolean(user.confirmed),
    createdAt: user.createdAt || null,
    registerDate: user.registerDate || user.createdAt || null,
  };
}

module.exports = {
  async find(ctx) {
    const [users, orders, encargos] = await Promise.all([
      strapi.db.query(USER_UID).findMany({
        orderBy: { createdAt: 'desc' },
        populate: ['role', 'userPicture'],
        limit: 1000,
      }),
      strapi.db.query('api::order.order').findMany({
        populate: ['productImage'],
        orderBy: { createdAt: 'desc' },
        limit: 5000,
      }),
      strapi.db.query('api::encargo.encargo').findMany({
        where: { publishedAt: { $notNull: true } },
        populate: ['productImage'],
        orderBy: { encargoCreatedAt: 'desc' },
        limit: 5000,
      }),
    ]);

    const ordersByClient = new Map();
    for (const order of orders || []) {
      const key = normalizeText(order.clientDocumentId);
      if (!key) continue;
      if (!ordersByClient.has(key)) ordersByClient.set(key, []);
      ordersByClient.get(key).push(order);
    }

    const encargosByPhone = new Map();
    for (const encargo of encargos || []) {
      const key = phoneKey(encargo.ownerPhoneNumber);
      if (!key) continue;
      if (!encargosByPhone.has(key)) encargosByPhone.set(key, []);
      encargosByPhone.get(key).push(encargo);
    }

    const referralCounts = new Map();
    for (const user of users || []) {
      const code = normalizeText(user.referalCode);
      if (!code) continue;
      referralCounts.set(code, (referralCounts.get(code) || 0) + 1);
    }

    ctx.body = {
      data: (users || []).map((user) => {
        const documentId = user.documentId || String(user.id);
        const orderSummary = summarizeOrders(
          ordersByClient.get(documentId) || [],
        );
        const encargoSummary = summarizeEncargos(
          encargosByPhone.get(phoneKey(user.clientPhoneNumber)) || [],
        );

        return {
          id: documentId,
          username: user.username || '',
          name: user.clientName || user.username || user.email || 'Usuario',
          clientName: user.clientName || '',
          email: user.email || '',
          phone: user.clientPhoneNumber || '',
          category: user.clientCategory || '',
          totalPurchases: Number(user.clientTotalPurchases) || 0,
          earnedPoints: Number(user.earnedPoints) || 0,
          firstDiscount: Number(user.firstDiscount) || 0,
          bronceDiscount: Number(user.bronceDiscount) || 0,
          silverDiscount: Number(user.silverDiscount) || 0,
          goldDiscount: Number(user.goldDiscount) || 0,
          referalCode: user.referalCode || '',
          givenReferalCode: user.givenReferalCode || '',
          referredCount: referralCounts.get(user.givenReferalCode || '') || 0,
          avatar: mediaUrl(user.userPicture),
          blocked: Boolean(user.blocked),
          confirmed: Boolean(user.confirmed),
          role: user.role?.type || user.role?.name || '',
          registerDate: user.registerDate || user.createdAt || null,
          createdAt: user.createdAt || null,
          ...orderSummary,
          ...encargoSummary,
        };
      }),
    };
  },

  async me(ctx) {
    ctx.set('Cache-Control', 'no-store');
    const authUser = ctx.state.user;

    if (!authUser) {
      ctx.throw(401, 'Inicia sesión para consultar tu cuenta');
    }

    const user = await strapi.db.query(USER_UID).findOne({
      where: { id: authUser.id },
      populate: ['role', 'userPicture'],
    });

    if (!user) {
      ctx.throw(404, 'No se encontró tu cuenta');
    }

    ctx.body = {
      data: {
        id: user.documentId || String(user.id),
        documentId: user.documentId,
        username: user.username || '',
        email: user.email || '',
        provider: user.provider || 'local',
        confirmed: Boolean(user.confirmed),
        blocked: Boolean(user.blocked),
        createdAt: user.createdAt || null,
        updatedAt: user.updatedAt || null,
        clientCategory: user.clientCategory || '',
        clientName: user.clientName || '',
        clientPhoneNumber: user.clientPhoneNumber || '',
        clientTotalPurchases: Number(user.clientTotalPurchases) || 0,
        registerDate: user.registerDate || null,
        referalCode: user.referalCode || '',
        givenReferalCode: user.givenReferalCode || '',
        firstDiscount: Number(user.firstDiscount) || 0,
        bronceDiscount: Number(user.bronceDiscount) || 0,
        silverDiscount: Number(user.silverDiscount) || 0,
        goldDiscount: Number(user.goldDiscount) || 0,
        earnedPoints: Number(user.earnedPoints) || 0,
        role: user.role?.type || '',
        userPicture: user.userPicture ?? null,
      },
    };
  },

  async history(ctx) {
    ctx.set('Cache-Control', 'no-store');
    const authUser = ctx.state.user;

    if (!authUser) {
      ctx.throw(401, 'Inicia sesión para consultar tus compras y encargos');
    }

    const user = await strapi.db.query(USER_UID).findOne({
      where: { id: authUser.id },
    });

    if (!user) {
      ctx.throw(404, 'No se encontró tu cuenta');
    }

    const phone = user.clientPhoneNumber;

    if (!phoneDigits(phone)) {
      ctx.body = { data: { encargos: [], purchases: [] } };
      return;
    }

    const [encargos, products] = await Promise.all([
      // Se traen las filas (borrador y publicada) para quedarnos con el estado
      // más reciente de cada encargo, igual que se ve en la parte administrativa.
      strapi.db.query('api::encargo.encargo').findMany({
        populate: ['productImage'],
        orderBy: { updatedAt: 'desc' },
        limit: 5000,
      }),
      strapi.db.query('api::product.product').findMany({
        where: {
          deliveredStatus: 'Vendido',
          publishedAt: { $notNull: true },
        },
        populate: ['productImage'],
        orderBy: { soldDate: 'desc' },
        limit: 1000,
      }),
    ]);

    const publishedByDocument = new Map();
    const latestByDocument = new Map();

    for (const item of encargos || []) {
      const updatedAt = new Date(item.updatedAt || 0).getTime() || 0;

      if (item.publishedAt) {
        const published = publishedByDocument.get(item.documentId);
        const publishedTime = published
          ? new Date(published.updatedAt || 0).getTime() || 0
          : -1;
        if (!published || updatedAt >= publishedTime) {
          publishedByDocument.set(item.documentId, item);
        }
      }

      const latest = latestByDocument.get(item.documentId);
      const latestTime = latest
        ? new Date(latest.updatedAt || 0).getTime() || 0
        : -1;
      if (!latest || updatedAt >= latestTime) {
        latestByDocument.set(item.documentId, item);
      }
    }

    const visibleEncargos = [...publishedByDocument.keys()]
      .map((documentId) => {
        const latest = latestByDocument.get(documentId);
        const published = publishedByDocument.get(documentId);
        return {
          ...latest,
          deliveredStatus:
            latest?.deliveredStatus || published?.deliveredStatus || '',
        };
      })
      .sort((left, right) => {
        const leftTime = new Date(left.encargoCreatedAt || 0).getTime() || 0;
        const rightTime = new Date(right.encargoCreatedAt || 0).getTime() || 0;
        return rightTime - leftTime;
      });

    const clientEncargos = visibleEncargos
      .filter((item) => phonesMatch(item.ownerPhoneNumber, phone))
      .map((item) => ({
        id: item.documentId,
        description: item.productDescription || 'Encargo',
        category: item.category || '',
        shopName: item.shopName || '',
        price: Number(item.productPrice) || 0,
        date: item.encargoCreatedAt || null,
        status: item.deliveredStatus || 'Pendiente',
        deliveredAt:
          item.deliveredStatus === 'Entregado' ? item.deliveredAt || null : null,
        image: mediaUrl(firstMedia(item.productImage)),
      }));

    const clientPurchases = (products || [])
      .filter((item) => phonesMatch(item.soldToClient, phone))
      .map((item) => ({
        id: item.documentId,
        description: item.productDescription || 'Compra',
        category: item.category || '',
        shopName: item.shopName || '',
        price: Number(item.soldPrice) || 0,
        date: item.soldDate || null,
        status: 'Entregado',
        deliveredAt: item.soldDate || null,
        image: mediaUrl(firstMedia(item.productImage)),
      }));

    ctx.body = {
      data: {
        encargos: clientEncargos,
        purchases: clientPurchases,
      },
    };
  },

  async cancelOrderItem(ctx) {
    const authUser = ctx.state.user;

    if (!authUser) {
      ctx.throw(401, 'Inicia sesión para cancelar tus productos');
    }

    const user = await strapi.db.query(USER_UID).findOne({
      where: { id: authUser.id },
    });

    if (!user) {
      ctx.throw(404, 'No se encontró tu cuenta');
    }

    const body = ctx.request.body?.data ?? ctx.request.body ?? {};
    const documentId = normalizeText(body.documentId);
    const itemIndex = Number(body.itemIndex);

    if (!documentId) {
      ctx.throw(400, 'Selecciona el pedido');
    }

    if (!Number.isInteger(itemIndex) || itemIndex < 0) {
      ctx.throw(400, 'Selecciona el producto que quieres cancelar');
    }

    const userKey = user.documentId || String(user.id);
    const initial = await strapi.db.query(ORDER_UID).findOne({
      where: { documentId },
    });

    if (!initial) {
      ctx.throw(404, 'No se encontró el pedido');
    }

    if (String(initial.clientDocumentId) !== String(userKey)) {
      ctx.throw(403, 'No puedes cancelar este pedido');
    }

    if (initial.status !== 'Pendiente') {
      ctx.throw(400, 'Este pedido ya no se puede modificar');
    }

    const initialItems = normalizeOrderItems(initial.items);
    const target = initialItems[itemIndex];

    if (!target) {
      ctx.throw(404, 'No se encontró ese producto en el pedido');
    }

    await strapi.db.transaction(async () => {
      // Se vuelve a leer dentro de la transacción para no cancelar sobre un
      // pedido que el administrador acaba de confirmar o entregar.
      const order = await strapi.db.query(ORDER_UID).findOne({
        where: { documentId },
      });

      if (!order) {
        ctx.throw(404, 'No se encontró el pedido');
      }

      if (String(order.clientDocumentId) !== String(userKey)) {
        ctx.throw(403, 'No puedes cancelar este pedido');
      }

      if (order.status !== 'Pendiente') {
        ctx.throw(409, 'El pedido cambió de estado. Actualiza la página.');
      }

      const items = normalizeOrderItems(order.items);
      const item = items[itemIndex];

      if (!item) {
        ctx.throw(404, 'No se encontró ese producto en el pedido');
      }

      if (item.agotado) {
        ctx.throw(400, 'Ese producto está agotado y no se puede cancelar');
      }

      if (
        target.productDocumentId &&
        item.productDocumentId !== target.productDocumentId
      ) {
        ctx.throw(
          409,
          'El pedido cambió. Actualiza la página e inténtalo de nuevo.',
        );
      }

      const unitIds =
        Array.isArray(item.unitIds) && item.unitIds.length > 0
          ? item.unitIds
          : item.productDocumentId
            ? [item.productDocumentId]
            : [];

      // Solo se liberan las unidades de ESTA línea y solo si siguen
      // reservadas con el código de este pedido. Nunca se toca el resto.
      if (unitIds.length > 0) {
        await strapi.db.query(PRODUCT_UID).updateMany({
          where: {
            documentId: { $in: unitIds },
            reservedForOrder: order.orderCode,
          },
          data: {
            reservedUntil: null,
            reservedForOrder: null,
          },
        });
      }

      const remainingItems = items.filter(
        (_, index) => index !== itemIndex,
      );

      if (remainingItems.length === 0) {
        await strapi.db.query(ORDER_UID).update({
          where: { documentId },
          data: {
            status: 'Cancelada por el usuario',
            cancelledAt: new Date().toISOString(),
          },
        });
        return;
      }

      const recalculated = recalculateOrderAfterItemCancel(
        order,
        remainingItems,
      );
      const firstProduct = recalculated.productDocumentId
        ? await strapi.db.query(PRODUCT_UID).findOne({
            where: { documentId: recalculated.productDocumentId },
            populate: ['productImage'],
          })
        : null;
      const image = firstMedia(firstProduct?.productImage);

      await strapi.db.query(ORDER_UID).update({
        where: { documentId },
        data: {
          items: recalculated.items,
          basePrice: recalculated.baseTotal,
          productPrice: recalculated.productPrice,
          discountAmount: recalculated.discountAmount,
          total: recalculated.total,
          productDocumentId: recalculated.productDocumentId,
          productName: recalculated.productName,
          productCategory: recalculated.productCategory,
          ...(image?.id ? { productImage: image.id } : {}),
        },
      });
    });

    ctx.body = { data: { ok: true, type: 'order' } };
  },

  async cancelRequest(ctx) {
    const authUser = ctx.state.user;

    if (!authUser) {
      ctx.throw(401, 'Inicia sesión para cancelar tus solicitudes');
    }

    const user = await strapi.db.query(USER_UID).findOne({
      where: { id: authUser.id },
    });

    if (!user) {
      ctx.throw(404, 'No se encontró tu cuenta');
    }

    const body = ctx.request.body?.data ?? ctx.request.body ?? {};
    const type = normalizeText(body.type).toLowerCase();
    const documentId = normalizeText(body.documentId);

    if (!documentId) {
      ctx.throw(400, 'Selecciona la solicitud que quieres cancelar');
    }

    const userKey = user.documentId || String(user.id);

    if (type === 'order' || type === 'pedido' || type === 'reserva') {
      const order = await strapi.db
        .query('api::order.order')
        .findOne({ where: { documentId } });

      if (!order) {
        ctx.throw(404, 'No se encontró el pedido');
      }

      if (String(order.clientDocumentId) !== String(userKey)) {
        ctx.throw(403, 'No puedes cancelar este pedido');
      }

      if (!['Pendiente', 'Confirmada', 'Reservado'].includes(order.status)) {
        ctx.throw(400, 'Este pedido ya no se puede cancelar');
      }

      await strapi.db.query('api::product.product').updateMany({
        where: { reservedForOrder: order.orderCode },
        data: { reservedUntil: null, reservedForOrder: null },
      });

      await strapi.db.query('api::order.order').update({
        where: { documentId },
        data: {
          status: 'Cancelada por el usuario',
          cancelledAt: new Date().toISOString(),
        },
      });

      ctx.body = { data: { ok: true, type: 'order' } };
      return;
    }

    if (type === 'encargo') {
      const encargo = await strapi.db
        .query('api::encargo.encargo')
        .findOne({ where: { documentId } });

      if (!encargo) {
        ctx.throw(404, 'No se encontró el encargo');
      }

      if (
        !phonesMatch(encargo.ownerPhoneNumber, user.clientPhoneNumber)
      ) {
        ctx.throw(403, 'No puedes cancelar este encargo');
      }

      if (encargo.deliveredStatus === 'Entregado') {
        ctx.throw(400, 'Este encargo ya fue entregado');
      }

      await strapi.db.query('api::encargo.encargo').update({
        where: { documentId },
        data: { deliveredStatus: 'Cancelada por el usuario' },
      });

      ctx.body = { data: { ok: true, type: 'encargo' } };
      return;
    }

    ctx.throw(400, 'Tipo de solicitud no válido');
  },

  async updateMe(ctx) {
    const authUser = ctx.state.user;

    if (!authUser) {
      ctx.throw(401, 'Inicia sesión para actualizar tu perfil');
    }

    const body = ctx.request.body ?? {};
    const name = normalizeText(body.name);
    const email = normalizeText(body.email).toLowerCase();
    const phone = normalizeText(body.phone);

    if (name.length < 2) {
      ctx.throw(400, 'Escribe tu nombre completo');
    }

    if (!EMAIL_PATTERN.test(email)) {
      ctx.throw(
        400,
        'Escribe un correo con formato válido (puede no ser un correo real)',
      );
    }

    if (phone.replace(/\D/g, '').length < 6) {
      ctx.throw(400, 'Escribe un teléfono válido');
    }

    const current = await strapi.db.query(USER_UID).findOne({
      where: { id: authUser.id },
      populate: ['userPicture'],
    });

    if (!current) {
      ctx.throw(404, 'No se encontró tu cuenta');
    }

    if (email !== current.email) {
      const existingEmail = await strapi.db
        .query(USER_UID)
        .findOne({ where: { email } });

      if (existingEmail && existingEmail.id !== current.id) {
        ctx.throw(400, 'Ya existe una cuenta con ese correo');
      }
    }

    const files = ctx.request.files ?? {};
    const rawPicture = files.picture ?? files.userPicture ?? files.files;
    const picture = Array.isArray(rawPicture) ? rawPicture[0] : rawPicture;
    const uploadedPicture = await uploadProfilePicture(picture, {
      name,
      username: current.username,
    });

    try {
      const updated = await strapi.documents(USER_UID).update({
        documentId: current.documentId,
        data: {
          clientName: name,
          clientPhoneNumber: phone,
          email,
          ...(uploadedPicture ? { userPicture: uploadedPicture.id } : {}),
        },
        populate: ['userPicture'],
      });

      if (uploadedPicture && current.userPicture) {
        await strapi
          .plugin('upload')
          .service('upload')
          .remove(current.userPicture)
          .catch(() => {});
      }

      ctx.body = {
        data: {
          id: updated.documentId || String(updated.id),
          documentId: updated.documentId,
          username: updated.username,
          email: updated.email,
          name: updated.clientName || updated.username,
          clientName: updated.clientName || '',
          clientPhoneNumber: updated.clientPhoneNumber || '',
          clientCategory: updated.clientCategory || '',
          clientTotalPurchases: Number(updated.clientTotalPurchases) || 0,
          registerDate: updated.registerDate || updated.createdAt || null,
          referalCode: updated.referalCode || '',
          givenReferalCode: updated.givenReferalCode || '',
          firstDiscount: Number(updated.firstDiscount) || 0,
          bronceDiscount: Number(updated.bronceDiscount) || 0,
          silverDiscount: Number(updated.silverDiscount) || 0,
          goldDiscount: Number(updated.goldDiscount) || 0,
          earnedPoints: Number(updated.earnedPoints) || 0,
          confirmed: Boolean(updated.confirmed),
          blocked: Boolean(updated.blocked),
          userPicture: updated.userPicture ?? null,
        },
      };
    } catch (error) {
      if (uploadedPicture) {
        await strapi
          .plugin('upload')
          .service('upload')
          .remove(uploadedPicture)
          .catch(() => {});
      }
      throw error;
    }
  },

  async updateClient(ctx) {
    const documentId = normalizeText(ctx.params?.documentId);

    if (!documentId) {
      ctx.throw(400, 'Selecciona un cliente');
    }

    const current = await strapi.db.query(USER_UID).findOne({
      where: { documentId },
      populate: ['role'],
    });

    if (!current) {
      ctx.throw(404, 'No se encontró el cliente');
    }

    if (current.role?.type !== 'client') {
      ctx.throw(403, 'Solo se pueden editar cuentas de clientes');
    }

    const body = ctx.request.body?.data ?? ctx.request.body ?? {};
    const name = normalizeText(
      body.clientName !== undefined ? body.clientName : current.clientName,
    );
    const email = normalizeText(
      body.email !== undefined ? body.email : current.email,
    ).toLowerCase();
    const phone = normalizeText(
      body.clientPhoneNumber !== undefined
        ? body.clientPhoneNumber
        : current.clientPhoneNumber,
    );

    if (name.length < 2) {
      ctx.throw(400, 'Escribe el nombre completo del cliente');
    }

    if (!EMAIL_PATTERN.test(email)) {
      ctx.throw(400, 'Escribe un correo válido');
    }

    if (phoneDigits(phone).length < 6) {
      ctx.throw(400, 'Escribe un teléfono válido');
    }

    if (email !== normalizeText(current.email).toLowerCase()) {
      const duplicate = await strapi.db.query(USER_UID).findOne({
        where: { email },
      });

      if (duplicate && duplicate.id !== current.id) {
        ctx.throw(400, 'Ya existe un cliente con ese correo');
      }
    }

    const data = {
      clientName: name,
      email,
      clientPhoneNumber: phone,
    };

    if (body.clientCategory !== undefined) {
      data.clientCategory =
        normalizeText(body.clientCategory) ||
        normalizeText(current.clientCategory) ||
        'Registrado';
    }

    if (body.earnedPoints !== undefined) {
      data.earnedPoints = toNumberInRange(
        body.earnedPoints,
        Number(current.earnedPoints) || 0,
        999999,
      );
    }

    const discountFields = [
      'firstDiscount',
      'bronceDiscount',
      'silverDiscount',
      'goldDiscount',
    ];

    for (const field of discountFields) {
      if (body[field] !== undefined) {
        data[field] = toNumberInRange(
          body[field],
          Number(current[field]) || 0,
          100,
        );
      }
    }

    if (body.blocked !== undefined) {
      data.blocked = Boolean(body.blocked);
    }

    if (body.confirmed !== undefined) {
      data.confirmed = Boolean(body.confirmed);
    }

    const updated = await strapi.documents(USER_UID).update({
      documentId: current.documentId,
      data,
    });

    ctx.body = {
      data: {
        id: updated.documentId || String(updated.id),
        documentId: updated.documentId,
        username: updated.username || '',
        name: updated.clientName || updated.username || 'Cliente',
        clientName: updated.clientName || '',
        email: updated.email || '',
        phone: updated.clientPhoneNumber || '',
        clientPhoneNumber: updated.clientPhoneNumber || '',
        category: updated.clientCategory || '',
        clientCategory: updated.clientCategory || '',
        earnedPoints: Number(updated.earnedPoints) || 0,
        firstDiscount: Number(updated.firstDiscount) || 0,
        bronceDiscount: Number(updated.bronceDiscount) || 0,
        silverDiscount: Number(updated.silverDiscount) || 0,
        goldDiscount: Number(updated.goldDiscount) || 0,
        blocked: Boolean(updated.blocked),
        confirmed: Boolean(updated.confirmed),
      },
    };
  },

  async createStaff(ctx) {
    await requireAdminUser(ctx);
    const body = ctx.request.body?.data ?? ctx.request.body ?? {};
    const roleType = normalizeText(body.role).toLowerCase();
    const name = normalizeText(body.name);
    const email = normalizeText(body.email).toLowerCase();
    const phone = normalizeText(body.phone);
    const password = String(body.password ?? '');

    if (!['mensajero', 'gestor'].includes(roleType)) {
      ctx.throw(400, 'Rol no válido');
    }

    if (name.length < 2) {
      ctx.throw(400, 'Escribe el nombre completo');
    }

    if (!EMAIL_PATTERN.test(email)) {
      ctx.throw(400, 'Escribe un correo válido');
    }

    if (phoneDigits(phone).length < 6) {
      ctx.throw(400, 'Escribe un teléfono válido');
    }

    if (password.length < 6) {
      ctx.throw(400, 'La contraseña debe tener al menos 6 caracteres');
    }

    const duplicate = await strapi.db
      .query(USER_UID)
      .findOne({ where: { email } });
    if (duplicate) {
      ctx.throw(400, 'Ya existe una cuenta con ese correo');
    }

    const role = await strapi.db
      .query('plugin::users-permissions.role')
      .findOne({ where: { type: roleType } });
    if (!role) {
      ctx.throw(500, `No se encontró el rol ${roleType}`);
    }

    const username = await uniqueUsername(name);
    const created = await strapi
      .plugin('users-permissions')
      .service('user')
      .add({
        username,
        email,
        password,
        provider: 'local',
        confirmed: true,
        blocked: Boolean(body.blocked),
        role: role.id,
        clientCategory: roleType === 'gestor' ? 'Gestor' : 'Mensajero',
        clientName: name,
        clientPhoneNumber: phone,
        clientTotalPurchases: 0,
        registerDate: new Date().toISOString(),
        firstDiscount: 0,
        bronceDiscount: 0,
        silverDiscount: 0,
        goldDiscount: 0,
        earnedPoints: 0,
      });

    const saved = await strapi.db.query(USER_UID).findOne({
      where: { id: created.id },
      populate: ['role'],
    });

    ctx.body = { data: mapStaffUser(saved || created, roleType) };
  },

  async updateStaff(ctx) {
    await requireAdminUser(ctx);
    const documentId = normalizeText(ctx.params.documentId);
    const body = ctx.request.body?.data ?? ctx.request.body ?? {};

    const current = await strapi.db.query(USER_UID).findOne({
      where: { documentId },
      populate: ['role'],
    });

    if (!current) {
      ctx.throw(404, 'No se encontró el usuario');
    }

    const currentRole = roleTypeOf(current);
    if (!['mensajero', 'gestor'].includes(currentRole)) {
      ctx.throw(403, 'Solo se pueden editar mensajeros y gestores');
    }

    const name = normalizeText(
      body.name !== undefined ? body.name : current.clientName,
    );
    const email = normalizeText(
      body.email !== undefined ? body.email : current.email,
    ).toLowerCase();
    const phone = normalizeText(
      body.phone !== undefined ? body.phone : current.clientPhoneNumber,
    );

    if (name.length < 2) {
      ctx.throw(400, 'Escribe el nombre completo');
    }

    if (!EMAIL_PATTERN.test(email)) {
      ctx.throw(400, 'Escribe un correo válido');
    }

    if (phoneDigits(phone).length < 6) {
      ctx.throw(400, 'Escribe un teléfono válido');
    }

    if (email !== normalizeText(current.email).toLowerCase()) {
      const duplicate = await strapi.db
        .query(USER_UID)
        .findOne({ where: { email } });
      if (duplicate && duplicate.id !== current.id) {
        ctx.throw(400, 'Ya existe una cuenta con ese correo');
      }
    }

    const data = {
      clientName: name,
      email,
      clientPhoneNumber: phone,
    };

    if (body.blocked !== undefined) {
      data.blocked = Boolean(body.blocked);
    }

    if (body.confirmed !== undefined) {
      data.confirmed = Boolean(body.confirmed);
    }

    if (body.password !== undefined && String(body.password).length > 0) {
      const password = String(body.password);
      if (password.length < 6) {
        ctx.throw(400, 'La contraseña debe tener al menos 6 caracteres');
      }
      data.password = password;
    }

    const updated = await strapi
      .plugin('users-permissions')
      .service('user')
      .edit(current.id, data);

    const saved = await strapi.db.query(USER_UID).findOne({
      where: { id: current.id },
      populate: ['role'],
    });

    ctx.body = { data: mapStaffUser(saved || updated || current, currentRole) };
  },

  async listGestorClients(ctx) {
    if (!ctx.state.user) {
      ctx.throw(401, 'Inicia sesión para continuar');
    }

    const actor = await strapi.db.query(USER_UID).findOne({
      where: { id: ctx.state.user.id },
      populate: ['role'],
    });

    const actorRole = roleTypeOf(actor);
    if (!['authenticated', 'admin', 'gestor'].includes(actorRole)) {
      ctx.throw(403, 'No tienes permiso para ver los clientes');
    }

    const users = await strapi.db.query(USER_UID).findMany({
      populate: ['role'],
      orderBy: { createdAt: 'desc' },
      limit: 1000,
    });

    const clients = (users || [])
      .filter((user) => roleTypeOf(user) === 'client')
      .map((user) => ({
        id: user.documentId || String(user.id),
        documentId: user.documentId || String(user.id),
        name:
          normalizeText(user.clientName) ||
          normalizeText(user.username) ||
          normalizeText(user.email) ||
          'Cliente',
        phone: user.clientPhoneNumber || '',
        email: user.email || '',
      }));

    ctx.body = { data: clients };
  },

  async listGestores(ctx) {
    await requireAdminUser(ctx);

    const [users, products] = await Promise.all([
      strapi.db.query(USER_UID).findMany({
        populate: ['role'],
        orderBy: { createdAt: 'asc' },
        limit: 500,
      }),
      strapi.db.query('api::product.product').findMany({
        where: {
          publishedAt: { $notNull: true },
          $or: [
            { gestorDocumentId: { $notNull: true } },
            { takenByVendor: { $notIn: ['', 'En stock', 'No asignado'] } },
          ],
        },
        limit: 5000,
      }),
    ]);

    const gestores = (users || []).filter(
      (user) => roleTypeOf(user) === 'gestor',
    );
    const now = Date.now();

    const rows = gestores.map((gestor) => {
      const documentId = gestor.documentId || String(gestor.id);
      const names = [
        normalizeText(gestor.clientName),
        normalizeText(gestor.username),
        normalizeText(gestor.email),
      ].filter(Boolean);
      const ownProducts = (products || []).filter((product) => {
        if (product.gestorDocumentId) {
          return product.gestorDocumentId === documentId;
        }
        return names.includes(normalizeText(product.takenByVendor));
      });
      const active = ownProducts.filter((product) =>
        ['Recibido', 'Disponible'].includes(product.deliveredStatus),
      );
      const sold = ownProducts.filter(
        (product) => product.deliveredStatus === 'Vendido',
      );
      const reserved = active.filter((product) => {
        const until = product.gestorReservedUntil
          ? new Date(product.gestorReservedUntil).getTime()
          : NaN;
        return Number.isFinite(until) && until > now;
      });
      const sum = (items, field) =>
        items.reduce(
          (total, item) => total + Math.round(Number(item?.[field]) || 0),
          0,
        );

      return {
        ...mapStaffUser(gestor, 'gestor'),
        activeProducts: active.length,
        reservedProducts: reserved.length,
        soldProducts: sold.length,
        activeMinValue: sum(active, 'gestorMinPrice'),
        activeSaleValue: sum(active, 'sellPrice'),
        totalSales: sum(sold, 'gestorSalePrice'),
        businessReceived: sum(sold, 'soldPrice'),
        totalProfit: sum(sold, 'gestorProfit'),
      };
    });

    ctx.body = { data: rows };
  },

  async deleteClient(ctx) {
    const documentId = normalizeText(ctx.params?.documentId);

    if (!documentId) {
      ctx.throw(400, 'Selecciona un cliente');
    }

    const current = await strapi.db.query(USER_UID).findOne({
      where: { documentId },
      populate: ['role'],
    });

    if (!current) {
      ctx.throw(404, 'No se encontró el cliente');
    }

    if (current.role?.type !== 'client') {
      ctx.throw(403, 'Solo se pueden eliminar cuentas de clientes');
    }

    await strapi.db.query(USER_UID).delete({
      where: { id: current.id },
    });

    ctx.body = {
      data: {
        ok: true,
        documentId,
      },
    };
  },

  async register(ctx) {
    const body = ctx.request.body ?? {};
    const name = normalizeText(body.name);
    const email = normalizeText(body.email).toLowerCase();
    const password = String(body.password ?? '');
    const phone = normalizeText(body.phone);
    const referalCode = normalizeText(body.referalCode).toUpperCase();

    if (name.length < 2) {
      ctx.throw(400, 'Escribe tu nombre completo');
    }

    if (!EMAIL_PATTERN.test(email)) {
      ctx.throw(
        400,
        'Escribe un correo con formato válido (puede no ser un correo real)',
      );
    }

    if (password.length < 6) {
      ctx.throw(400, 'La contraseña debe tener al menos 6 caracteres');
    }

    if (phone.replace(/\D/g, '').length < 6) {
      ctx.throw(400, 'Escribe un teléfono válido');
    }

    const existingEmail = await strapi.db
      .query(USER_UID)
      .findOne({ where: { email } });

    if (existingEmail) {
      ctx.throw(400, 'Ya existe una cuenta con ese correo');
    }

    const role = await strapi.db
      .query('plugin::users-permissions.role')
      .findOne({ where: { type: 'client' } });

    if (!role) {
      ctx.throw(500, 'No se pudo encontrar el rol de cliente');
    }

    const username = await uniqueUsername(name);
    const givenReferalCode = await uniqueGivenReferalCode();

    const files = ctx.request.files ?? {};
    const rawPicture = files.picture ?? files.userPicture ?? files.files;
    const picture = Array.isArray(rawPicture) ? rawPicture[0] : rawPicture;
    const uploadedPicture = await uploadProfilePicture(picture, {
      name,
      username,
    });

    try {
      const user = await strapi
        .plugin('users-permissions')
        .service('user')
        .add({
          username,
          email,
          password,
          provider: 'local',
          confirmed: true,
          blocked: false,
          role: role.id,
          clientCategory: 'Registrado',
          clientName: name,
          clientPhoneNumber: phone,
          clientTotalPurchases: 0,
          registerDate: new Date().toISOString(),
          referalCode,
          firstDiscount: 3,
          bronceDiscount: 0,
          silverDiscount: 0,
          goldDiscount: 0,
          earnedPoints: 0,
          givenReferalCode,
          userPicture: uploadedPicture?.id ?? null,
        });

      const sessionManager = strapi.sessionManager('users-permissions');
      const refresh = await sessionManager.generateRefreshToken(
        String(user.id),
        undefined,
        {
          metadata: {
            userAgent: ctx.request.headers['user-agent'],
          },
        },
      );
      const access = await sessionManager.generateAccessToken(refresh.token);

      if ('error' in access) {
        throw new Error('No se pudo iniciar la sesión del cliente');
      }

      const sessions =
        strapi.config.get('plugin::users-permissions.sessions') ?? {};
      const isProduction = process.env.NODE_ENV === 'production';
      ctx.cookies.set(
        sessions.cookie?.name || 'strapi_up_refresh',
        refresh.token,
        {
          httpOnly: true,
          secure:
            typeof sessions.cookie?.secure === 'boolean'
              ? sessions.cookie.secure
              : isProduction,
          sameSite: sessions.cookie?.sameSite ?? 'lax',
          path: sessions.cookie?.path ?? '/',
          domain: sessions.cookie?.domain,
          maxAge: sessions.cookie?.maxAge,
          overwrite: true,
        },
      );

      ctx.body = {
        data: {
          jwt: access.token,
          user: {
            id: user.documentId || String(user.id),
            documentId: user.documentId,
            name,
            clientName: name,
            username,
            email,
            givenReferalCode,
            clientCategory: 'Registrado',
            role: 'client',
            userPicture: uploadedPicture
              ? {
                  id: uploadedPicture.id,
                  url: uploadedPicture.url,
                  formats: uploadedPicture.formats,
                }
              : null,
          },
        },
      };
    } catch (error) {
      if (
        uploadedPicture &&
        strapi.plugin('upload').service('upload').remove
      ) {
        await strapi
          .plugin('upload')
          .service('upload')
          .remove(uploadedPicture)
          .catch(() => {});
      }
      throw error;
    }
  },
};

