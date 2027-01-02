'use strict';

const {
  normalizeText,
  phoneDigits,
  roleType,
  userDocumentId,
  getAuthUser,
  requireAdmin,
  requireGestor,
  buildCode,
  getCommissionPercent,
  getLatestConfiguration,
  commissionFor,
  createCashMovement,
  findUserByDocumentId,
  USER_UID,
} = require('../../../utils/gestor');
const {
  notifyRecipients,
  notifyMessengerAssigned,
} = require('../../../utils/notifications');

const PRODUCT_UID = 'api::product.product';
const SALE_UID = 'api::gestor-sale.gestor-sale';
const ORDER_UID = 'api::order.order';
const RESERVATION_DAYS = 7;
const DELIVERY_ZONE_FIELDS = {
  local: 'localDeliveryTax',
  localFar: 'localFarDeliveryTax',
  far: 'farDeliveryTax',
};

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

function gestorNames(user) {
  return [
    normalizeText(user?.clientName),
    normalizeText(user?.username),
    normalizeText(user?.email),
  ].filter(Boolean);
}

function belongsToGestor(product, gestor) {
  const documentId = userDocumentId(gestor);
  if (product.gestorDocumentId && product.gestorDocumentId === documentId) {
    return true;
  }
  if (product.gestorDocumentId) return false;
  const vendor = normalizeText(product.takenByVendor);
  if (!vendor || ['En stock', 'No asignado'].includes(vendor)) return false;
  return gestorNames(gestor).includes(vendor);
}

function hasActiveReservation(product) {
  if (!product?.reservedUntil) return false;
  const time = new Date(product.reservedUntil).getTime();
  return Number.isFinite(time) && time > Date.now();
}

function absoluteUrl(value, ctx) {
  const raw = normalizeText(value);
  if (!raw) return null;
  if (/^https?:\/\//i.test(raw)) return raw;
  const base =
    strapi.config.get('server.url') ||
    process.env.PUBLIC_URL ||
    ctx?.request?.origin ||
    '';
  if (!base) return raw;
  return `${String(base).replace(/\/+$/, '')}${
    raw.startsWith('/') ? '' : '/'
  }${raw}`;
}

async function attachMissingProductImages(sales) {
  const list = Array.isArray(sales) ? sales : [];
  const missingIds = [
    ...new Set(
      list
        .filter((sale) => !sale.productImage && sale.productDocumentId)
        .map((sale) => sale.productDocumentId),
    ),
  ];
  if (missingIds.length === 0) return list;

  const products =
    (await strapi.db.query(PRODUCT_UID).findMany({
      where: {
        documentId: { $in: missingIds },
        publishedAt: { $notNull: true },
      },
      populate: ['productImage'],
    })) || [];
  const imageByProduct = new Map();
  for (const product of products) {
    const image = mediaUrl(firstMedia(product.productImage));
    if (image) imageByProduct.set(product.documentId, image);
  }

  return list.map((sale) =>
    sale.productImage || !imageByProduct.has(sale.productDocumentId)
      ? sale
      : {
          ...sale,
          productImage: imageByProduct.get(sale.productDocumentId),
        },
  );
}

function mapSale(row, options = {}) {
  if (!row) return null;
  const mapped = {
    id: row.documentId,
    documentId: row.documentId,
    saleCode: row.saleCode || '',
    gestorDocumentId: row.gestorDocumentId || '',
    gestorName: row.gestorName || '',
    gestorPhone: row.gestorPhone || '',
    productDocumentId: row.productDocumentId || '',
    productName: row.productName || 'Producto',
    productCategory: row.productCategory || '',
    productCondition: row.productCondition || '',
    productImage: absoluteUrl(row.productImage, options.ctx),
    productStatus: row.productStatus || 'available',
    saleMode: row.saleMode || 'sin_producto',
    productReservedByRequest: Boolean(row.productReservedByRequest),
    clientDocumentId: row.clientDocumentId || '',
    clientName: row.clientName || '',
    clientPhone: row.clientPhone || '',
    estimatedPrice: Math.round(Number(row.estimatedPrice) || 0),
    estimatedCommissionPercent: Number(row.estimatedCommissionPercent) || 0,
    estimatedCommission: Math.round(Number(row.estimatedCommission) || 0),
    finalSalePrice: Math.round(Number(row.finalSalePrice) || 0),
    commissionPercent: Number(row.commissionPercent) || 0,
    commissionAmount: Math.round(Number(row.commissionAmount) || 0),
    status: row.status || 'Pendiente',
    paymentStatus: row.paymentStatus || '',
    paymentDocumentId: row.paymentDocumentId || '',
    note: row.note || '',
    requiresDelivery: Boolean(row.requiresDelivery),
    deliveryAddress: row.deliveryAddress || '',
    deliveryZone: row.deliveryZone || '',
    deliveryTax: Math.round(Number(row.deliveryTax) || 0),
    deliveryStatus: row.deliveryStatus || '',
    deliveryOrderDocumentId: row.deliveryOrderDocumentId || '',
    deliveryOrderCode: options.deliveryOrder?.orderCode || '',
    deliveryMessengerDocumentId:
      options.deliveryOrder?.messengerDocumentId || '',
    deliveryMessengerName: options.deliveryOrder?.messengerName || '',
    deliveryMessengerPhone: options.deliveryOrder?.messengerPhone || '',
    deliveryMessengerFee: Math.round(
      Number(options.deliveryOrder?.messengerFee) || 0,
    ),
    requestedAt: row.requestedAt || row.createdAt || null,
    acceptedAt: row.acceptedAt || null,
    acceptedByDocumentId: row.acceptedByDocumentId || '',
    closedAt: row.closedAt || null,
    closedByDocumentId: row.closedByDocumentId || '',
    rejectedAt: row.rejectedAt || null,
    rejectionReason: row.rejectionReason || '',
    createdAt: row.createdAt || null,
    updatedAt: row.updatedAt || null,
  };

  if (options.admin) {
    mapped.productCost = Math.round(Number(row.productCost) || 0);
  }

  return mapped;
}

async function releaseSaleReservation(sale) {
  if (!sale?.productReservedByRequest || !sale?.saleCode) return;
  await strapi.db.query(PRODUCT_UID).updateMany({
    where: { reservedForOrder: sale.saleCode },
    data: { reservedUntil: null, reservedForOrder: null },
  });
}

async function reserveProductForSale(sale) {
  const product = await strapi.db.query(PRODUCT_UID).findOne({
    where: {
      documentId: sale.productDocumentId,
      publishedAt: { $notNull: true },
    },
  });
  if (!product) {
    const error = new Error('No se encontró el producto de esta solicitud');
    error.status = 404;
    throw error;
  }
  if (product.deliveredStatus === 'Vendido') {
    const error = new Error('Este producto ya fue vendido');
    error.status = 409;
    throw error;
  }

  const available = ['Recibido', 'Disponible'].includes(
    product.deliveredStatus,
  );
  const coming = ['Comprado', 'Enviado'].includes(product.deliveredStatus);
  if (!available && !coming) {
    const error = new Error('Este producto no está disponible');
    error.status = 409;
    throw error;
  }

  const gestorDocumentId = normalizeText(sale.gestorDocumentId);
  const vendoredByGestor =
    (product.gestorDocumentId &&
      product.gestorDocumentId === gestorDocumentId) ||
    normalizeText(product.takenByVendor) ===
      normalizeText(sale.gestorName);
  const vendor = normalizeText(product.takenByVendor);
  const vendorInStock =
    !vendor || vendor === 'En stock' || vendor === 'No asignado';

  if (available && vendoredByGestor) {
    return Boolean(sale.productReservedByRequest);
  }

  if (!available) {
    return Boolean(sale.productReservedByRequest);
  }

  if (!vendorInStock) {
    const error = new Error('Este producto está asignado a otro gestor');
    error.status = 409;
    throw error;
  }

  if (
    product.reservedForOrder &&
    product.reservedForOrder !== sale.saleCode
  ) {
    const error = new Error('Este producto ya está apartado por otro cliente');
    error.status = 409;
    throw error;
  }

  if (hasActiveReservation(product) && product.reservedForOrder !== sale.saleCode) {
    const error = new Error('Este producto ya está apartado por otro cliente');
    error.status = 409;
    throw error;
  }

  const reservationUntil = new Date(
    Date.now() + RESERVATION_DAYS * 24 * 60 * 60 * 1000,
  ).toISOString();
  const reservation = await strapi.db.query(PRODUCT_UID).updateMany({
    where: {
      documentId: sale.productDocumentId,
      deliveredStatus: { $in: ['Recibido', 'Disponible'] },
      $or: [
        { reservedUntil: { $null: true } },
        { reservedForOrder: sale.saleCode },
      ],
    },
    data: {
      reservedUntil: reservationUntil,
      reservedForOrder: sale.saleCode,
    },
  });
  const count =
    typeof reservation === 'number'
      ? reservation
      : Number(reservation?.count) || 0;
  if (count === 0) {
    const error = new Error(
      'El producto acaba de ser apartado. Actualiza e inténtalo de nuevo',
    );
    error.status = 409;
    throw error;
  }
  return true;
}

async function removeSaleCashIncome(sale) {
  if (!sale?.closedAt) return;
  const targetTime = new Date(sale.closedAt).getTime();
  if (!Number.isFinite(targetTime)) return;

  const category = normalizeText(sale.productCategory);
  if (category.toLowerCase() === 'conjunto') return;
  const expectedMotive = `Venta gestor-${category || 'Producto'}-${
    sale.productName || ''
  }`;
  const cashQuery = strapi.db.query('api::cash.cash');
  const movements =
    (await cashQuery.findMany({
      orderBy: { movementDate: 'asc' },
      limit: 20000,
    })) || [];
  const toDelete = movements.filter((movement) => {
    if (movement.motivoGanancia !== expectedMotive) return false;
    const time = new Date(movement.movementDate).getTime();
    return Number.isFinite(time) && Math.abs(time - targetTime) <= 1000;
  });
  if (toDelete.length === 0) return;

  for (const movement of toDelete) {
    await cashQuery.delete({ where: { id: movement.id } });
  }

  const remaining =
    (await cashQuery.findMany({
      orderBy: { movementDate: 'asc' },
      limit: 20000,
    })) || [];
  const first = remaining[0];
  let balance = first
    ? (Number(first.resto) || 0) -
      ((Number(first.ganancia) || 0) - (Number(first.gasto) || 0))
    : 0;
  for (const movement of remaining) {
    balance += (Number(movement.ganancia) || 0) - (Number(movement.gasto) || 0);
    if (Number(movement.resto) !== balance) {
      await cashQuery.update({
        where: { id: movement.id },
        data: { resto: balance },
      });
    }
  }
}

async function restoreSaleProduct(sale) {
  if (sale.status !== 'Cerrada') return;
  const targetTime = sale.closedAt ? new Date(sale.closedAt).getTime() : NaN;
  const product = await strapi.db.query(PRODUCT_UID).findOne({
    where: {
      documentId: sale.productDocumentId,
      publishedAt: { $notNull: true },
    },
  });
  if (!product) return;
  if (product.deliveredStatus !== 'Vendido') return;

  const soldTime = product.soldDate
    ? new Date(product.soldDate).getTime()
    : NaN;
  if (
    Number.isFinite(targetTime) &&
    Number.isFinite(soldTime) &&
    Math.abs(soldTime - targetTime) > 5000
  ) {
    const error = new Error(
      'No se puede eliminar: el producto tiene una venta posterior',
    );
    error.status = 409;
    throw error;
  }

  const returnToStock =
    Boolean(sale.productReservedByRequest) || sale.saleMode === 'sin_producto';

  await strapi.db.query(PRODUCT_UID).updateMany({
    where: { documentId: sale.productDocumentId },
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
      gestorSalePrice: 0,
      gestorProfit: 0,
      gestorMinPrice: 0,
      ...(returnToStock
        ? {
            gestorDocumentId: '',
            gestorName: '',
            gestorPhone: '',
            takenByVendor: 'En stock',
          }
        : {}),
    },
  });
}

function isMessengerUser(user) {
  return roleType(user) === 'mensajero';
}

function messengerDisplayName(user) {
  return (
    normalizeText(user?.clientName) ||
    normalizeText(user?.username) ||
    normalizeText(user?.email) ||
    'Mensajero'
  );
}

function deliveryStatusForOrder(order) {
  if (!order) return 'Por asignar';
  if (order.status === 'Entregada') return 'Entregada';
  if (order.status === 'En camino') return 'En camino';
  if (order.status === 'Cancelada') return 'Cancelada';
  return order.messengerDocumentId ? 'En camino' : 'Por asignar';
}

async function fetchDeliveryOrdersBySale(sales) {
  const ids = [
    ...new Set(
      (sales || [])
        .map((sale) => normalizeText(sale.deliveryOrderDocumentId))
        .filter(Boolean),
    ),
  ];
  if (ids.length === 0) return new Map();

  const orders =
    (await strapi.db.query(ORDER_UID).findMany({
      where: { documentId: { $in: ids } },
      populate: ['productImage'],
      limit: 500,
    })) || [];
  return new Map(orders.map((order) => [order.documentId, order]));
}

async function createDeliveryOrderForSale({
  sale,
  product,
  now,
  clientDocumentId = '',
  clientName = '',
  clientPhone = '',
  deliveryAddress = '',
  deliveryZone = 'local',
  deliveryTax = 0,
  messenger = null,
  messengerFee = 0,
}) {
  const image = firstMedia(product?.productImage);
  const data = {
    orderCode: buildCode('PED'),
    orderType: 'gestor_delivery',
    gestorSaleDocumentId: sale.documentId,
    status: 'Confirmada',
    confirmedAt: now,
    clientDocumentId: clientDocumentId || sale.clientDocumentId || 'gestor',
    clientName: clientName || sale.clientName || clientPhone || 'Cliente',
    clientPhoneNumber: clientPhone || sale.clientPhone || clientName || '',
    productDocumentId: sale.productDocumentId,
    productName: sale.productName || 'Producto',
    productCategory: sale.productCategory || '',
    productPrice: 0,
    basePrice: 0,
    discountPercent: 0,
    discountAmount: 0,
    total: Math.round(Number(deliveryTax) || 0),
    deliveryAddress,
    deliveryTax: Math.round(Number(deliveryTax) || 0),
    deliveryZone,
    note: `Entrega de venta gestor ${sale.saleCode || ''}`.slice(0, 500),
    items: null,
    ...(image?.id ? { productImage: image.id } : {}),
  };

  if (messenger) {
    Object.assign(data, {
      status: 'En camino',
      messengerDocumentId: userDocumentId(messenger),
      messengerName: messengerDisplayName(messenger),
      messengerPhone: normalizeText(messenger.clientPhoneNumber),
      messengerFee: Math.max(0, Math.round(Number(messengerFee) || 0)),
      assignedAt: now,
      messengerSeenAt: null,
      messengerPaid: false,
      messengerPaidAt: null,
      deliveredByDocumentId: '',
    });
  }

  const created = await strapi.db.query(ORDER_UID).create({ data });
  return strapi.db.query(ORDER_UID).findOne({
    where: { documentId: created.documentId },
    populate: ['productImage'],
  });
}

async function updateDeliveryOrderForSale(order, data) {
  await strapi.db.query(ORDER_UID).update({
    where: { documentId: order.documentId },
    data: {
      clientDocumentId:
        data.clientDocumentId || order.clientDocumentId || 'gestor',
      clientName:
        data.clientName ||
        order.clientName ||
        data.clientPhone ||
        order.clientPhoneNumber ||
        'Cliente',
      clientPhoneNumber:
        data.clientPhone ||
        order.clientPhoneNumber ||
        data.clientName ||
        order.clientName ||
        '',
      deliveryAddress: data.deliveryAddress,
      deliveryZone: data.deliveryZone,
      deliveryTax: Math.round(Number(data.deliveryTax) || 0),
      total: Math.round(Number(data.deliveryTax) || 0),
    },
  });
  return strapi.db.query(ORDER_UID).findOne({
    where: { documentId: order.documentId },
    populate: ['productImage'],
  });
}

async function deleteDeliveryOrderForSale(sale) {
  const documentId = normalizeText(sale?.deliveryOrderDocumentId);
  if (!documentId) return;
  const order = await strapi.db.query(ORDER_UID).findOne({
    where: { documentId },
  });
  if (!order) return;
  await strapi.db.query(ORDER_UID).delete({ where: { documentId } });
}

async function notifyGestorUser(gestorDocumentId, payload) {
  const user = await findUserByDocumentId(gestorDocumentId);
  if (!user?.id) return;
  await notifyRecipients([user.id], payload);
}

async function notifyAdminsRequest(sale, gestorName) {
  const admins = await strapi.db.query(USER_UID).findMany({
    populate: ['role'],
    limit: 500,
  });
  const ids = (admins || [])
    .filter((item) => ['authenticated', 'admin'].includes(roleType(item)))
    .map((item) => item.id);
  const deliveryText = sale.requiresDelivery
    ? ` El cliente necesita envío a domicilio${
        sale.deliveryAddress ? `: ${sale.deliveryAddress}` : ''
      }.`
    : '';
  await notifyRecipients(ids, {
    type: 'gestor_sale_request',
    title: 'Nueva solicitud de venta',
    body: `${gestorName || 'Un gestor'} solicitó vender "${
      sale.productName
    }" por ${sale.estimatedPrice ? `$${sale.estimatedPrice}` : 'precio por definir'}.${deliveryText}`,
    url: '/solicitudes-venta',
    data: {
      saleDocumentId: sale.documentId,
      saleCode: sale.saleCode,
    },
    dedupeKey: `gestor-sale-request:${sale.documentId}`,
  });
}

async function createSaleRequestForGestor({
  ctx,
  gestor,
  body,
  createdByAdmin = false,
}) {
  const productDocumentId = normalizeText(body.productDocumentId);
  if (!productDocumentId) {
    ctx.throw(400, 'Selecciona un producto');
  }

  const product = await strapi.db.query(PRODUCT_UID).findOne({
    where: {
      documentId: productDocumentId,
      publishedAt: { $notNull: true },
    },
    populate: ['productImage'],
  });

  if (!product) {
    ctx.throw(404, 'No se encontró el producto');
  }

  if (product.deliveredStatus === 'Vendido') {
    ctx.throw(409, 'Este producto ya fue vendido');
  }

  const available = ['Recibido', 'Disponible'].includes(
    product.deliveredStatus,
  );
  const coming = ['Comprado', 'Enviado'].includes(product.deliveredStatus);
  if (!available && !coming) {
    ctx.throw(409, 'Este producto no está disponible para venta');
  }

  const gestorDocumentId = userDocumentId(gestor);
  const gestorName =
    normalizeText(gestor.clientName) ||
    normalizeText(gestor.username) ||
    normalizeText(gestor.email) ||
    'Gestor';
  const heldByGestor = belongsToGestor(product, gestor);
  const vendor = normalizeText(product.takenByVendor);
  const vendorInStock = !vendor || vendor === 'En stock' || vendor === 'No asignado';

  if (available && !heldByGestor && !vendorInStock) {
    ctx.throw(409, 'Este producto está asignado a otro gestor');
  }

  if (available && !heldByGestor && hasActiveReservation(product)) {
    ctx.throw(409, 'Este producto está apartado por otro cliente');
  }

  const existingPending = await strapi.db.query(SALE_UID).findOne({
    where: {
      productDocumentId,
      status: 'Pendiente',
    },
  });
  if (existingPending) {
    ctx.throw(409, 'Ya existe una solicitud pendiente para este producto');
  }

  let clientDocumentId = normalizeText(body.clientDocumentId);
  let clientName = normalizeText(body.clientName);
  let clientPhone = normalizeText(body.clientPhone);

  if (clientDocumentId) {
    const client = await findUserByDocumentId(clientDocumentId);
    if (!client || roleType(client) !== 'client') {
      ctx.throw(400, 'No se encontró el cliente seleccionado');
    }
    clientName =
      clientName ||
      normalizeText(client.clientName) ||
      normalizeText(client.username) ||
      'Cliente';
    clientPhone = clientPhone || normalizeText(client.clientPhoneNumber);
  }

  if (phoneDigits(clientPhone).length > 0 && phoneDigits(clientPhone).length < 6) {
    ctx.throw(400, 'Escribe un teléfono de cliente válido');
  }

  const requiresDelivery = body.requiresDelivery === true;
  const deliveryAddress = normalizeText(body.deliveryAddress);
  let deliveryZone = normalizeText(body.deliveryZone) || 'local';
  if (!DELIVERY_ZONE_FIELDS[deliveryZone]) deliveryZone = 'local';
  let deliveryTax = 0;

  if (requiresDelivery) {
    if (deliveryAddress.length < 5) {
      ctx.throw(400, 'Escribe una dirección de entrega válida');
    }
    if (
      body.deliveryTax === undefined ||
      body.deliveryTax === null ||
      body.deliveryTax === ''
    ) {
      const configuration = await getLatestConfiguration();
      deliveryTax = Math.max(
        0,
        Math.round(
          Number(configuration?.[DELIVERY_ZONE_FIELDS[deliveryZone]]) || 0,
        ),
      );
    } else {
      deliveryTax = Math.round(Number(body.deliveryTax));
      if (!Number.isFinite(deliveryTax) || deliveryTax < 0) {
        ctx.throw(400, 'El costo de envío no es válido');
      }
    }
  }

  const estimatedPrice = Math.round(
    Number(product.sellPrice) || Number(product.outPrice) || 0,
  );
  const commissionPercent = await getCommissionPercent();
  const estimatedCommission = commissionFor(
    estimatedPrice,
    commissionPercent,
  );
  const saleMode =
    heldByGestor || body.saleMode === 'con_producto'
      ? 'con_producto'
      : 'sin_producto';
  const saleCode = buildCode('GS');
  const image = firstMedia(product.productImage);
  const reserveProduct = available && !heldByGestor;
  const reservationUntil = new Date(
    Date.now() + RESERVATION_DAYS * 24 * 60 * 60 * 1000,
  ).toISOString();

  if (reserveProduct) {
    const reservation = await strapi.db.query(PRODUCT_UID).updateMany({
      where: {
        documentId: productDocumentId,
        deliveredStatus: { $in: ['Recibido', 'Disponible'] },
        reservedUntil: { $null: true },
      },
      data: {
        reservedUntil: reservationUntil,
        reservedForOrder: saleCode,
      },
    });
    const count =
      typeof reservation === 'number'
        ? reservation
        : Number(reservation?.count) || 0;
    if (count === 0) {
      ctx.throw(409, 'El producto acaba de ser apartado. Inténtalo de nuevo');
    }
  }

  try {
    const created = await strapi.db.query(SALE_UID).create({
      data: {
        saleCode,
        gestorDocumentId,
        gestorName,
        gestorPhone: normalizeText(gestor.clientPhoneNumber),
        productDocumentId,
        productName: product.productDescription || 'Producto',
        productCategory: product.category || '',
        productCondition: product.condition || '',
        productImage: absoluteUrl(mediaUrl(image), ctx),
        productStatus: available ? 'available' : 'coming',
        productCost: Math.round(Number(product.totalCost) || 0),
        saleMode,
        productReservedByRequest: reserveProduct,
        clientDocumentId,
        clientName,
        clientPhone,
        estimatedPrice,
        estimatedCommissionPercent: commissionPercent,
        estimatedCommission,
        status: 'Pendiente',
        paymentStatus: '',
        note: normalizeText(body.note).slice(0, 500),
        requiresDelivery,
        deliveryAddress: requiresDelivery ? deliveryAddress : '',
        deliveryZone: requiresDelivery ? deliveryZone : '',
        deliveryTax: requiresDelivery ? deliveryTax : 0,
        deliveryStatus: requiresDelivery ? 'Por asignar' : '',
        requestedAt: new Date().toISOString(),
      },
    });

    const sale = await strapi.db.query(SALE_UID).findOne({
      where: { documentId: created.documentId },
    });

    if (createdByAdmin) {
      await notifyRecipients([gestor.id], {
        type: 'gestor_sale_created',
        title: 'Solicitud de venta creada',
        body: `El administrador creó una solicitud de venta para "${sale.productName}".`,
        url: '/tienda-online?tab=gestor',
        data: {
          saleDocumentId: sale.documentId,
          saleCode: sale.saleCode,
        },
        dedupeKey: `gestor-sale-created:${sale.documentId}`,
      });
    } else {
      await notifyAdminsRequest(sale, gestorName);
    }

    ctx.body = { data: mapSale(sale, { ctx }) };
  } catch (error) {
    if (reserveProduct) {
      await strapi.db.query(PRODUCT_UID).updateMany({
        where: { reservedForOrder: saleCode },
        data: { reservedUntil: null, reservedForOrder: null },
      });
    }
    throw error;
  }
}

module.exports = {
  async getSettings(ctx) {
    const user = await getAuthUser(ctx);
    if (
      !['gestor', 'authenticated', 'admin'].includes(roleType(user))
    ) {
      ctx.throw(403, 'No tienes permiso para ver esta configuración');
    }
    const commissionPercent = await getCommissionPercent();
    const configuration = await getLatestConfiguration();
    ctx.body = {
      data: {
        commissionPercent,
        localDeliveryTax: Number(configuration?.localDeliveryTax) || 0,
        localFarDeliveryTax:
          Number(configuration?.localFarDeliveryTax) || 0,
        farDeliveryTax: Number(configuration?.farDeliveryTax) || 0,
      },
    };
  },

  async create(ctx) {
    const user = await getAuthUser(ctx);
    requireGestor(user);
    const body = ctx.request.body?.data ?? ctx.request.body ?? {};
    await createSaleRequestForGestor({ ctx, gestor: user, body });
  },

  async createManual(ctx) {
    const user = await getAuthUser(ctx);
    requireAdmin(user);
    const body = ctx.request.body?.data ?? ctx.request.body ?? {};
    const gestorDocumentId = normalizeText(body.gestorDocumentId);
    if (!gestorDocumentId) {
      ctx.throw(400, 'Selecciona un gestor');
    }
    const gestor = await findUserByDocumentId(gestorDocumentId);
    if (!gestor || roleType(gestor) !== 'gestor') {
      ctx.throw(404, 'No se encontró el gestor');
    }
    if (gestor.blocked) {
      ctx.throw(400, 'El gestor está bloqueado');
    }
    await createSaleRequestForGestor({
      ctx,
      gestor,
      body,
      createdByAdmin: true,
    });
  },

  async mine(ctx) {
    const user = await getAuthUser(ctx);
    requireGestor(user);
    const gestorDocumentId = userDocumentId(user);
    const sales = await strapi.db.query(SALE_UID).findMany({
      where: { gestorDocumentId },
      orderBy: { requestedAt: 'desc' },
      limit: 500,
    });
    const commissionPercent = await getCommissionPercent();
    const withImages = await attachMissingProductImages(sales || []);
    const deliveryOrders = await fetchDeliveryOrdersBySale(withImages);
    ctx.body = {
      data: withImages.map((sale) =>
        mapSale(sale, {
          ctx,
          deliveryOrder: deliveryOrders.get(sale.deliveryOrderDocumentId),
        }),
      ),
      meta: { commissionPercent },
    };
  },

  async list(ctx) {
    const user = await getAuthUser(ctx);
    requireAdmin(user);
    const status = normalizeText(ctx.query.status);
    const gestorDocumentId = normalizeText(ctx.query.gestorDocumentId);
    const where = {
      ...(status ? { status } : {}),
      ...(gestorDocumentId ? { gestorDocumentId } : {}),
    };
    const sales = await strapi.db.query(SALE_UID).findMany({
      where,
      orderBy: { requestedAt: 'desc' },
      limit: 500,
    });
    const commissionPercent = await getCommissionPercent();
    const withImages = await attachMissingProductImages(sales || []);
    const deliveryOrders = await fetchDeliveryOrdersBySale(withImages);
    ctx.body = {
      data: withImages.map((sale) =>
        mapSale(sale, {
          admin: true,
          ctx,
          deliveryOrder: deliveryOrders.get(sale.deliveryOrderDocumentId),
        }),
      ),
      meta: { commissionPercent },
    };
  },

  async cancelMine(ctx) {
    const user = await getAuthUser(ctx);
    requireGestor(user);
    const documentId = normalizeText(ctx.params.documentId);
    const sale = await strapi.db.query(SALE_UID).findOne({
      where: { documentId },
    });
    if (!sale) ctx.throw(404, 'No se encontró la solicitud');
    if (sale.gestorDocumentId !== userDocumentId(user)) {
      ctx.throw(403, 'Esta solicitud no es tuya');
    }
    if (sale.status !== 'Pendiente') {
      ctx.throw(400, 'Solo se puede cancelar una solicitud pendiente');
    }
    await releaseSaleReservation(sale);
    await deleteDeliveryOrderForSale(sale);
    const updated = await strapi.db.query(SALE_UID).update({
      where: { documentId },
      data: {
        status: 'Cancelada',
        ...(sale.requiresDelivery
          ? { deliveryStatus: 'Cancelada', deliveryOrderDocumentId: '' }
          : {}),
      },
    });
    ctx.body = { data: mapSale(updated, { ctx }) };
  },

  async accept(ctx) {
    const user = await getAuthUser(ctx);
    requireAdmin(user);
    const documentId = normalizeText(ctx.params.documentId);
    const body = ctx.request.body?.data ?? ctx.request.body ?? {};
    const sale = await strapi.db.query(SALE_UID).findOne({
      where: { documentId },
    });
    if (!sale) ctx.throw(404, 'No se encontró la solicitud');
    if (sale.status !== 'Pendiente') {
      ctx.throw(400, 'Esta solicitud ya fue procesada');
    }

    const requiresDelivery = Boolean(sale.requiresDelivery);
    let messenger = null;
    let messengerFee = 0;

    if (requiresDelivery) {
      const messengerDocumentId = normalizeText(body.messengerDocumentId);
      if (!messengerDocumentId) {
        ctx.throw(400, 'Selecciona un mensajero para la entrega');
      }
      messenger = await strapi.db.query(USER_UID).findOne({
        where: { documentId: messengerDocumentId },
        populate: ['role'],
      });
      if (!messenger || !isMessengerUser(messenger)) {
        ctx.throw(404, 'No se encontró el mensajero');
      }
      if (messenger.blocked) {
        ctx.throw(400, 'El mensajero está bloqueado');
      }

      if (
        body.messengerFee === undefined ||
        body.messengerFee === null ||
        body.messengerFee === ''
      ) {
        messengerFee = Math.max(0, Math.round(Number(sale.deliveryTax) || 0));
      } else {
        const parsedFee = Number(body.messengerFee);
        if (!Number.isFinite(parsedFee) || parsedFee < 0) {
          ctx.throw(400, 'La tarifa del mensajero no es válida');
        }
        messengerFee = Math.round(parsedFee);
      }
    }

    const productReservedByRequest = await reserveProductForSale(sale);
    const now = new Date().toISOString();
    let deliveryOrder = null;

    try {
      if (requiresDelivery) {
        const product = await strapi.db.query(PRODUCT_UID).findOne({
          where: {
            documentId: sale.productDocumentId,
            publishedAt: { $notNull: true },
          },
          populate: ['productImage'],
        });
        deliveryOrder = await createDeliveryOrderForSale({
          sale,
          product,
          now,
          clientDocumentId: sale.clientDocumentId || '',
          clientName: sale.clientName || sale.clientPhone || 'Cliente',
          clientPhone: sale.clientPhone || '',
          deliveryAddress: sale.deliveryAddress || '',
          deliveryZone: sale.deliveryZone || 'local',
          deliveryTax: Math.round(Number(sale.deliveryTax) || 0),
          messenger,
          messengerFee,
        });
      }

      await strapi.db.query(SALE_UID).update({
        where: { documentId },
        data: {
          status: 'Aceptada',
          acceptedAt: now,
          acceptedByDocumentId: userDocumentId(user),
          productReservedByRequest,
          ...(requiresDelivery
            ? {
                deliveryStatus: deliveryStatusForOrder(deliveryOrder),
                deliveryOrderDocumentId: deliveryOrder?.documentId || '',
              }
            : {}),
        },
      });
    } catch (error) {
      if (deliveryOrder?.documentId) {
        await strapi.db.query(ORDER_UID).delete({
          where: { documentId: deliveryOrder.documentId },
        });
      }
      if (!sale.productReservedByRequest && productReservedByRequest) {
        await releaseSaleReservation({
          ...sale,
          productReservedByRequest: true,
        });
      }
      throw error;
    }

    const updated = await strapi.db.query(SALE_UID).findOne({
      where: { documentId },
    });
    await notifyGestorUser(sale.gestorDocumentId, {
      type: 'gestor_sale_accepted',
      title: 'Solicitud aceptada',
      body: productReservedByRequest
        ? `Tu solicitud de "${sale.productName}" fue aceptada. El producto está reservado para ti.`
        : `Tu solicitud de "${sale.productName}" fue aceptada. El administrador se encargará de tener el producto listo para tu venta.`,
      url: '/tienda-online?tab=gestor',
      data: {
        saleDocumentId: sale.documentId,
        saleCode: sale.saleCode,
      },
      dedupeKey: `gestor-sale-accepted:${sale.documentId}`,
    });

    if (deliveryOrder && messenger) {
      await notifyMessengerAssigned(deliveryOrder, messenger);
    }

    ctx.body = {
      data: mapSale(updated, {
        admin: true,
        ctx,
        deliveryOrder,
      }),
    };
  },

  async remove(ctx) {
    const user = await getAuthUser(ctx);
    requireAdmin(user);
    const documentId = normalizeText(ctx.params.documentId);
    const sale = await strapi.db.query(SALE_UID).findOne({
      where: { documentId },
    });
    if (!sale) ctx.throw(404, 'No se encontró la solicitud');

    if (
      sale.status === 'Cerrada' &&
      ['Solicitada', 'Pagada'].includes(sale.paymentStatus)
    ) {
      ctx.throw(
        400,
        'No se puede eliminar una venta con pago solicitado o pagado',
      );
    }

    if (sale.status === 'Cerrada') {
      await restoreSaleProduct(sale);
      await removeSaleCashIncome(sale);
    } else {
      await releaseSaleReservation(sale);
    }
    await deleteDeliveryOrderForSale(sale);

    await strapi.db.query(SALE_UID).delete({ where: { documentId } });
    ctx.body = { data: { ok: true, documentId } };
  },

  async reject(ctx) {
    const user = await getAuthUser(ctx);
    requireAdmin(user);
    const documentId = normalizeText(ctx.params.documentId);
    const body = ctx.request.body?.data ?? ctx.request.body ?? {};
    const sale = await strapi.db.query(SALE_UID).findOne({
      where: { documentId },
    });
    if (!sale) ctx.throw(404, 'No se encontró la solicitud');
    if (!['Pendiente', 'Aceptada'].includes(sale.status)) {
      ctx.throw(400, 'La solicitud ya fue procesada');
    }
    await releaseSaleReservation(sale);
    await deleteDeliveryOrderForSale(sale);
    const updated = await strapi.db.query(SALE_UID).update({
      where: { documentId },
      data: {
        status: 'Rechazada',
        rejectedAt: new Date().toISOString(),
        rejectionReason: normalizeText(body.reason).slice(0, 300),
        ...(sale.requiresDelivery
          ? { deliveryStatus: 'Cancelada', deliveryOrderDocumentId: '' }
          : {}),
      },
    });
    await notifyGestorUser(sale.gestorDocumentId, {
      type: 'gestor_sale_rejected',
      title: 'Solicitud de venta rechazada',
      body: `Tu solicitud de "${sale.productName}" fue rechazada${
        body.reason ? `: ${normalizeText(body.reason)}` : '.'
      }`,
      url: '/tienda-online?tab=gestor',
      data: { saleDocumentId: sale.documentId, saleCode: sale.saleCode },
      dedupeKey: `gestor-sale-rejected:${sale.documentId}`,
    });
    ctx.body = { data: mapSale(updated, { admin: true, ctx }) };
  },

  async close(ctx) {
    const user = await getAuthUser(ctx);
    requireAdmin(user);

    const documentId = normalizeText(ctx.params.documentId);
    const body = ctx.request.body?.data ?? ctx.request.body ?? {};
    const sale = await strapi.db.query(SALE_UID).findOne({
      where: { documentId },
    });
    if (!sale) ctx.throw(404, 'No se encontró la solicitud');
    if (!['Pendiente', 'Aceptada'].includes(sale.status)) {
      ctx.throw(400, 'La solicitud ya fue cerrada, rechazada o cancelada');
    }

    const finalSalePrice = Math.round(Number(body.finalSalePrice) || 0);
    if (finalSalePrice <= 0) {
      ctx.throw(400, 'Escribe un precio final de venta válido');
    }

    if (
      body.commissionPercent === undefined ||
      body.commissionPercent === null ||
      body.commissionPercent === ''
    ) {
      ctx.throw(400, 'Confirma el porcentaje de comisión para esta venta');
    }
    const commissionPercent = Number(body.commissionPercent);
    if (
      !Number.isFinite(commissionPercent) ||
      commissionPercent < 0 ||
      commissionPercent > 100
    ) {
      ctx.throw(400, 'El porcentaje de comisión no es válido');
    }
    if (body.confirmedCommission !== true) {
      ctx.throw(400, 'Confirma el porcentaje de comisión para esta venta');
    }

    const product = await strapi.db.query(PRODUCT_UID).findOne({
      where: {
        documentId: sale.productDocumentId,
        publishedAt: { $notNull: true },
      },
      populate: ['productImage'],
    });
    if (!product) {
      ctx.throw(404, 'No se encontró el producto de esta solicitud');
    }
    if (product.deliveredStatus === 'Vendido') {
      ctx.throw(409, 'Este producto ya fue vendido');
    }

    let clientDocumentId = normalizeText(body.clientDocumentId || sale.clientDocumentId);
    let clientName = normalizeText(body.clientName || sale.clientName);
    let clientPhone = normalizeText(body.clientPhone || sale.clientPhone);

    if (clientDocumentId) {
      const client = await findUserByDocumentId(clientDocumentId);
      if (client && roleType(client) === 'client') {
        clientName =
          clientName ||
          normalizeText(client.clientName) ||
          normalizeText(client.username) ||
          'Cliente';
        clientPhone = clientPhone || normalizeText(client.clientPhoneNumber);
      } else {
        clientDocumentId = '';
      }
    }

    if (clientName.length < 2 && phoneDigits(clientPhone).length < 6) {
      ctx.throw(400, 'Escribe el nombre o teléfono del cliente');
    }
    if (phoneDigits(clientPhone).length > 0 && phoneDigits(clientPhone).length < 6) {
      ctx.throw(400, 'Escribe un teléfono de cliente válido');
    }
    if (clientName.length < 2) clientName = clientPhone;

    const commissionAmount = commissionFor(finalSalePrice, commissionPercent);
    if (commissionAmount > finalSalePrice) {
      ctx.throw(400, 'La comisión no puede superar el precio final');
    }

    const requiresDelivery =
      body.requiresDelivery === undefined
        ? Boolean(sale.requiresDelivery)
        : body.requiresDelivery === true;
    const deliveryAddress = normalizeText(
      body.deliveryAddress ?? sale.deliveryAddress,
    );
    let deliveryZone = normalizeText(body.deliveryZone ?? sale.deliveryZone);
    if (!DELIVERY_ZONE_FIELDS[deliveryZone]) deliveryZone = 'local';
    let deliveryTax =
      body.deliveryTax === undefined || body.deliveryTax === null || body.deliveryTax === ''
        ? Math.round(Number(sale.deliveryTax) || 0)
        : Math.round(Number(body.deliveryTax));

    if (requiresDelivery) {
      if (deliveryAddress.length < 5) {
        ctx.throw(400, 'Escribe una dirección de entrega válida');
      }
      if (!Number.isFinite(deliveryTax) || deliveryTax < 0) {
        ctx.throw(400, 'El costo de envío no es válido');
      }
    } else {
      deliveryTax = 0;
    }

    const existingDeliveryOrder = sale.deliveryOrderDocumentId
      ? await strapi.db.query(ORDER_UID).findOne({
          where: { documentId: sale.deliveryOrderDocumentId },
          populate: ['productImage'],
        })
      : null;
    if (
      !requiresDelivery &&
      existingDeliveryOrder &&
      ['En camino', 'Entregada'].includes(existingDeliveryOrder.status)
    ) {
      ctx.throw(
        400,
        'La entrega ya fue asignada al mensajero y no se puede quitar',
      );
    }

    const totalCost = Math.round(Number(product.totalCost) || 0);
    const now = new Date().toISOString();

    await strapi.db.query(PRODUCT_UID).updateMany({
      where: { documentId: sale.productDocumentId },
      data: {
        deliveredStatus: 'Vendido',
        soldDate: now,
        soldPrice: finalSalePrice,
        soldToClient: clientPhone || clientName,
        soldToClientName: clientName,
        soldToClientDocumentId: clientDocumentId || '',
        gainReal: finalSalePrice - totalCost,
        reservedUntil: null,
        reservedForOrder: null,
        gestorDocumentId: sale.gestorDocumentId,
        gestorName: sale.gestorName,
        gestorPhone: sale.gestorPhone || '',
        gestorSalePrice: finalSalePrice,
        gestorProfit: commissionAmount,
        gestorMinPrice: Math.max(0, finalSalePrice - commissionAmount),
      },
    });

    const category = normalizeText(product.category);
    if (finalSalePrice > 0 && category.toLowerCase() !== 'conjunto') {
      await createCashMovement({
        type: 'income',
        amount: finalSalePrice,
        motive: `Venta gestor-${category || 'Producto'}-${
          sale.productName || ''
        }`,
        movementDate: now,
      });
    }

    let deliveryOrder = null;
    if (requiresDelivery) {
      if (
        existingDeliveryOrder &&
        existingDeliveryOrder.status !== 'Cancelada'
      ) {
        deliveryOrder = await updateDeliveryOrderForSale(
          existingDeliveryOrder,
          {
            clientDocumentId,
            clientName,
            clientPhone,
            deliveryAddress,
            deliveryZone,
            deliveryTax,
          },
        );
      } else {
        deliveryOrder = await createDeliveryOrderForSale({
          sale,
          product,
          now,
          clientDocumentId,
          clientName,
          clientPhone,
          deliveryAddress,
          deliveryZone,
          deliveryTax,
        });
      }
    } else if (
      existingDeliveryOrder &&
      existingDeliveryOrder.status !== 'Entregada'
    ) {
      await strapi.db.query(ORDER_UID).delete({
        where: { documentId: existingDeliveryOrder.documentId },
      });
    }

    await strapi.db.query(SALE_UID).update({
      where: { documentId },
      data: {
        status: 'Cerrada',
        finalSalePrice,
        commissionPercent,
        commissionAmount,
        paymentStatus: 'Por pagar',
        closedAt: now,
        closedByDocumentId: userDocumentId(user),
        clientDocumentId: clientDocumentId || '',
        clientName,
        clientPhone,
        productCost: totalCost,
        requiresDelivery,
        deliveryAddress: requiresDelivery ? deliveryAddress : '',
        deliveryZone: requiresDelivery ? deliveryZone : '',
        deliveryTax: requiresDelivery ? deliveryTax : 0,
        deliveryStatus: requiresDelivery
          ? deliveryStatusForOrder(deliveryOrder)
          : '',
        deliveryOrderDocumentId: deliveryOrder?.documentId || '',
      },
    });

    const updated = await strapi.db.query(SALE_UID).findOne({
      where: { documentId },
    });
    await notifyGestorUser(sale.gestorDocumentId, {
      type: 'gestor_sale_closed',
      title: 'Venta cerrada',
      body: `Tu venta de "${sale.productName}" fue cerrada. Precio final: $${finalSalePrice}. Tu comisión: $${commissionAmount}.`,
      url: '/tienda-online?tab=gestor',
      data: {
        saleDocumentId: sale.documentId,
        saleCode: sale.saleCode,
        commissionAmount,
      },
      dedupeKey: `gestor-sale-closed:${sale.documentId}`,
    });

    ctx.body = {
      data: mapSale(updated, {
        admin: true,
        ctx,
        deliveryOrder,
      }),
    };
  },
};
