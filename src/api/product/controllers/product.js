'use strict';

const { createCoreController } = require('@strapi/strapi').factories;

const PRODUCT_UID = 'api::product.product';
const USER_UID = 'plugin::users-permissions.user';
const CASH_UID = 'api::cash.cash';

function normalizeText(value) {
  return String(value ?? '').trim();
}

function phoneDigits(value) {
  return String(value ?? '').replace(/\D/g, '');
}

function roleType(user) {
  return typeof user?.role === 'string' ? user.role : user?.role?.type || '';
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

function mediaThumbUrl(media) {
  if (!media) return null;
  return (
    media.formats?.thumbnail?.url ||
    media.formats?.small?.url ||
    media.url ||
    null
  );
}

async function getAuthUser(ctx) {
  if (!ctx.state.user) {
    ctx.throw(401, 'Inicia sesión para continuar');
  }

  const user = await strapi.db.query(USER_UID).findOne({
    where: { id: ctx.state.user.id },
    populate: ['role'],
  });

  if (!user) {
    ctx.throw(404, 'No se encontró tu cuenta');
  }

  return user;
}

function requireAdmin(user) {
  if (!['authenticated', 'admin'].includes(roleType(user))) {
    const error = new Error('Solo administradores');
    error.status = 403;
    throw error;
  }
}

function requireGestor(user) {
  if (roleType(user) !== 'gestor') {
    const error = new Error('Solo gestores de venta');
    error.status = 403;
    throw error;
  }
}

function gestorNames(user) {
  return [
    normalizeText(user?.clientName),
    normalizeText(user?.username),
    normalizeText(user?.email),
  ].filter(Boolean);
}

function belongsToGestor(product, user) {
  const documentId = user.documentId || String(user.id);
  if (product.gestorDocumentId && product.gestorDocumentId === documentId) {
    return true;
  }

  if (product.gestorDocumentId) return false;
  const vendor = normalizeText(product.takenByVendor);
  if (!vendor || ['En stock', 'No asignado'].includes(vendor)) return false;
  return gestorNames(user).includes(vendor);
}

function reservationOf(product, now = Date.now()) {
  const until = product.gestorReservedUntil
    ? new Date(product.gestorReservedUntil).getTime()
    : NaN;
  const hasReservation =
    Boolean(product.gestorReservedClientDocumentId) ||
    Boolean(product.gestorReservedClientName) ||
    Boolean(product.gestorReservedClientPhone) ||
    Number.isFinite(until);

  if (!hasReservation) return null;

  return {
    clientDocumentId: product.gestorReservedClientDocumentId || '',
    clientName: product.gestorReservedClientName || '',
    clientPhone: product.gestorReservedClientPhone || '',
    reservedAt: product.gestorReservedAt || null,
    until: product.gestorReservedUntil || null,
    active: Number.isFinite(until) && until > now,
  };
}

function mapGestorProduct(product, options = {}) {
  const sellPrice = Math.round(Number(product.sellPrice) || 0);
  const minPrice = Math.round(Number(product.gestorMinPrice) || 0);
  const isSold = product.deliveredStatus === 'Vendido';
  const storedProfit = Math.round(Number(product.gestorProfit) || 0);
  const image = firstMedia(product.productImage);

  const mapped = {
    id: product.documentId,
    documentId: product.documentId,
    publicCode: product.publicCode || null,
    description: product.productDescription || 'Producto',
    category: product.category || '',
    condition: product.condition || '',
    image: mediaUrl(image),
    imageThumb: mediaThumbUrl(image),
    status: product.deliveredStatus || '',
    sellPrice,
    gestorMinPrice: minPrice,
    gestorProfit: isSold ? storedProfit : Math.max(0, sellPrice - minPrice),
    gestorDocumentId: product.gestorDocumentId || '',
    gestorName: product.gestorName || product.takenByVendor || '',
    gestorPhone: product.gestorPhone || '',
    assignedAt: product.dateTakenByVendor || null,
    returnedAt: product.dateReturnedFromVendor || null,
    reservation: reservationOf(product),
    sold: isSold
      ? {
          date: product.soldDate || null,
          salePrice: Math.round(Number(product.gestorSalePrice) || sellPrice),
          businessAmount: Math.round(
            Number(product.soldPrice) || minPrice || 0,
          ),
          profit: storedProfit,
          clientDocumentId: product.soldToClientDocumentId || '',
          clientName: product.soldToClientName || '',
          clientPhone: product.soldToClient || '',
        }
      : null,
  };

  if (options.admin) {
    mapped.totalCost = Math.round(Number(product.totalCost) || 0);
    mapped.gainReal = Math.round(Number(product.gainReal) || 0);
    mapped.gainPlanned = Math.round(Number(product.gainPlanned) || 0);
  }

  return mapped;
}

async function findProduct(documentId) {
  const published = await strapi.db.query(PRODUCT_UID).findOne({
    where: { documentId, publishedAt: { $notNull: true } },
    populate: ['productImage'],
  });
  if (published) return published;
  return strapi.db.query(PRODUCT_UID).findOne({
    where: { documentId },
    populate: ['productImage'],
  });
}

module.exports = createCoreController(PRODUCT_UID, ({ strapi }) => ({
  async gestorMine(ctx) {
    const user = await getAuthUser(ctx);
    requireGestor(user);

    const documentId = user.documentId || String(user.id);
    const names = gestorNames(user);
    const where =
      names.length > 0
        ? {
            $and: [
              { publishedAt: { $notNull: true } },
              {
                $or: [
                  { gestorDocumentId: documentId },
                  {
                    gestorDocumentId: { $null: true },
                    takenByVendor: { $in: names },
                  },
                ],
              },
            ],
          }
        : {
            $and: [
              { publishedAt: { $notNull: true } },
              { gestorDocumentId: documentId },
            ],
          };

    const products = await strapi.db.query(PRODUCT_UID).findMany({
      where,
      populate: ['productImage'],
      orderBy: { dateTakenByVendor: 'desc' },
      limit: 500,
    });

    ctx.body = {
      data: (products || []).map((product) => mapGestorProduct(product)),
    };
  },

  async gestorAdminList(ctx) {
    const user = await getAuthUser(ctx);
    requireAdmin(user);

    const gestorDocumentId = normalizeText(ctx.query.gestorDocumentId);
    let names = [];

    if (gestorDocumentId) {
      const gestor = await strapi.db.query(USER_UID).findOne({
        where: { documentId: gestorDocumentId },
      });
      names = gestor ? gestorNames(gestor) : [];
    }

    const products = await strapi.db.query(PRODUCT_UID).findMany({
      where: {
        publishedAt: { $notNull: true },
        $or: [
          { gestorDocumentId: { $notNull: true } },
          { takenByVendor: { $notIn: ['', 'En stock', 'No asignado'] } },
        ],
      },
      populate: ['productImage'],
      orderBy: { dateTakenByVendor: 'desc' },
      limit: 5000,
    });

    const filtered = (products || []).filter((product) => {
      if (!gestorDocumentId) return true;
      if (product.gestorDocumentId) {
        return product.gestorDocumentId === gestorDocumentId;
      }
      return names.includes(normalizeText(product.takenByVendor));
    });

    ctx.body = {
      data: filtered.map((product) =>
        mapGestorProduct(product, { admin: true }),
      ),
    };
  },

  async gestorReserve(ctx) {
    const user = await getAuthUser(ctx);
    requireGestor(user);

    const documentId = normalizeText(ctx.params.documentId);
    const body = ctx.request.body?.data ?? ctx.request.body ?? {};
    const product = await findProduct(documentId);

    if (!product) {
      ctx.throw(404, 'No se encontró el producto');
    }

    if (!belongsToGestor(product, user)) {
      ctx.throw(403, 'Este producto no está asignado a tu cuenta');
    }

    if (!['Recibido', 'Disponible'].includes(product.deliveredStatus)) {
      ctx.throw(400, 'Este producto ya no está disponible para reservar');
    }

    let clientDocumentId = normalizeText(body.clientDocumentId);
    let clientName = normalizeText(body.clientName);
    let clientPhone = normalizeText(body.clientPhone);

    if (clientDocumentId) {
      const client = await strapi.db.query(USER_UID).findOne({
        where: { documentId: clientDocumentId },
        populate: ['role'],
      });

      if (client && roleType(client) === 'client') {
        clientName = normalizeText(client.clientName) || clientName;
        clientPhone = normalizeText(client.clientPhoneNumber) || clientPhone;
      } else {
        clientDocumentId = '';
      }
    }

    if (clientName.length < 2 && phoneDigits(clientPhone).length < 6) {
      ctx.throw(400, 'Selecciona un cliente o escribe su nombre y teléfono');
    }

    if (phoneDigits(clientPhone).length > 0 && phoneDigits(clientPhone).length < 6) {
      ctx.throw(400, 'Escribe un teléfono válido');
    }

    const hoursRaw = Number(body.hours);
    const hours = Number.isFinite(hoursRaw)
      ? Math.min(168, Math.max(1, Math.round(hoursRaw)))
      : 24;
    const now = new Date();
    const until = new Date(now.getTime() + hours * 60 * 60 * 1000);

    await strapi.db.query(PRODUCT_UID).update({
      where: { id: product.id },
      data: {
        gestorReservedClientDocumentId: clientDocumentId || '',
        gestorReservedClientName: clientName,
        gestorReservedClientPhone: clientPhone,
        gestorReservedAt: now.toISOString(),
        gestorReservedUntil: until.toISOString(),
      },
    });

    const updated = await findProduct(documentId);
    ctx.body = { data: mapGestorProduct(updated) };
  },

  async gestorRelease(ctx) {
    const user = await getAuthUser(ctx);
    const isAdmin = ['authenticated', 'admin'].includes(roleType(user));

    if (!isAdmin) requireGestor(user);

    const documentId = normalizeText(ctx.params.documentId);
    const product = await findProduct(documentId);

    if (!product) {
      ctx.throw(404, 'No se encontró el producto');
    }

    if (!isAdmin && !belongsToGestor(product, user)) {
      ctx.throw(403, 'Este producto no está asignado a tu cuenta');
    }

    await strapi.db.query(PRODUCT_UID).update({
      where: { id: product.id },
      data: {
        gestorReservedClientDocumentId: null,
        gestorReservedClientName: null,
        gestorReservedClientPhone: null,
        gestorReservedAt: null,
        gestorReservedUntil: null,
      },
    });

    const updated = await findProduct(documentId);
    ctx.body = {
      data: mapGestorProduct(updated, { admin: isAdmin }),
    };
  },

  async registerGestorSale(ctx) {
    const user = await getAuthUser(ctx);
    requireAdmin(user);

    const documentId = normalizeText(ctx.params.documentId);
    const body = ctx.request.body?.data ?? ctx.request.body ?? {};
    const product = await findProduct(documentId);

    if (!product) {
      ctx.throw(404, 'No se encontró el producto');
    }

    const hasGestor =
      Boolean(product.gestorDocumentId) ||
      (Boolean(normalizeText(product.takenByVendor)) &&
        !['En stock', 'No asignado'].includes(
          normalizeText(product.takenByVendor),
        ));

    if (!hasGestor) {
      ctx.throw(400, 'El producto no está asignado a un gestor');
    }

    if (!['Recibido', 'Disponible'].includes(product.deliveredStatus)) {
      ctx.throw(400, 'Este producto no está disponible para registrar la venta');
    }

    const salePrice = Math.round(Number(product.sellPrice) || 0);
    const minPrice = Math.round(Number(product.gestorMinPrice) || 0);

    if (salePrice <= 0) {
      ctx.throw(400, 'El producto no tiene un precio de venta válido');
    }

    if (minPrice < 0 || minPrice > salePrice) {
      ctx.throw(
        400,
        'El precio mínimo del negocio no puede ser mayor que el precio de venta',
      );
    }

    let clientDocumentId = normalizeText(body.clientDocumentId);
    let clientName = normalizeText(body.clientName);
    let clientPhone = normalizeText(body.clientPhone);

    if (clientDocumentId) {
      const client = await strapi.db.query(USER_UID).findOne({
        where: { documentId: clientDocumentId },
        populate: ['role'],
      });

      if (client && roleType(client) === 'client') {
        clientName = normalizeText(client.clientName) || clientName;
        clientPhone = normalizeText(client.clientPhoneNumber) || clientPhone;
      } else {
        clientDocumentId = '';
      }
    }

    if (clientName.length < 2 && phoneDigits(clientPhone).length < 6) {
      ctx.throw(400, 'Indica el cliente asociado a la venta');
    }

    if (phoneDigits(clientPhone).length > 0 && phoneDigits(clientPhone).length < 6) {
      ctx.throw(400, 'Escribe un teléfono válido');
    }

    if (clientName.length < 2) {
      clientName = clientPhone;
    }

    const totalCost = Math.round(Number(product.totalCost) || 0);
    const profit = salePrice - minPrice;
    const gainReal = minPrice - totalCost;
    const now = new Date().toISOString();

    await strapi.db.query(PRODUCT_UID).updateMany({
      where: { documentId },
      data: {
        deliveredStatus: 'Vendido',
        soldDate: now,
        soldPrice: minPrice,
        gestorSalePrice: salePrice,
        gestorProfit: profit,
        gainReal,
        soldToClient: clientPhone || clientName,
        soldToClientName: clientName,
        soldToClientDocumentId: clientDocumentId || '',
        reservedForOrder: null,
        reservedUntil: null,
        gestorReservedClientDocumentId: null,
        gestorReservedClientName: null,
        gestorReservedClientPhone: null,
        gestorReservedAt: null,
        gestorReservedUntil: null,
      },
    });

    const category = normalizeText(product.category);
    if (minPrice > 0 && category.toLowerCase() !== 'conjunto') {
      const cashQuery = strapi.db.query(CASH_UID);
      const previous = await cashQuery.findMany({
        orderBy: { movementDate: 'desc' },
        limit: 1,
      });
      const previousBalance = Number(previous?.[0]?.resto) || 0;

      await cashQuery.create({
        data: {
          gasto: 0,
          ganancia: minPrice,
          resto: previousBalance + minPrice,
          motivoGasto: '',
          motivoGanancia: `Venta gestor-${category || 'Producto'}-${
            product.productDescription || ''
          }`,
          movementDate: now,
        },
      });
    }

    const updated = await findProduct(documentId);
    ctx.body = {
      data: mapGestorProduct(updated, { admin: true }),
    };
  },
}));
