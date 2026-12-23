'use strict';

const ORDER_UID = 'api::order.order';
const PRODUCT_UID = 'api::product.product';
const RESERVATION_HOURS = 12;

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

function number(value) {
  return Number(value) || 0;
}

function recalculateOrder(order, allItems) {
  const active = allItems.filter((item) => !item.agotado);
  const baseTotal = active.reduce(
    (sum, item) =>
      sum + (number(item.referencePrice) || number(item.basePrice)) * (number(item.quantity) || 1),
    0,
  );
  const subtotal = active.reduce(
    (sum, item) => sum + number(item.price) * (number(item.quantity) || 1),
    0,
  );
  const productDiscount = active.reduce(
    (sum, item) =>
      sum +
      (number(item.basePrice) - number(item.price)) *
        (number(item.quantity) || 1),
    0,
  );
  const localDiscount = active.reduce(
    (sum, item) => sum + number(item.localDiscount),
    0,
  );
  const clientPercent = number(order.discountPercent);
  const clientDiscountAmount = Math.round(
    (subtotal * clientPercent) / 100,
  );
  let allocated = 0;
  let activeIndex = 0;

  const items = allItems.map((item) => {
    if (item.agotado) {
      return { ...item, clientDiscount: 0, lineTotal: 0 };
    }

    const quantity = number(item.quantity) || 1;
    const lineGross = number(item.price) * quantity;
    const isLast = activeIndex === active.length - 1;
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
    activeIndex += 1;

    return {
      ...item,
      clientDiscount,
      lineTotal: Math.max(0, lineGross - clientDiscount),
    };
  });

  const productPrice = Math.max(0, subtotal - clientDiscountAmount);
  const deliveryTax = Math.max(0, number(order.deliveryTax));
  const first = active[0] || null;
  const productName = first
    ? active.length === 1
      ? `${first.productName || 'Producto'}${
          (number(first.quantity) || 1) > 1 ? ` x${first.quantity}` : ''
        }`
      : `${active.length} productos`
    : order.productName;

  return {
    items,
    basePrice: baseTotal,
    productPrice,
    discountAmount:
      localDiscount + productDiscount + clientDiscountAmount,
    total: productPrice + deliveryTax,
    first,
    productName,
  };
}

async function clearSoldReservation(strapi, product, orderCode) {
  const where = { documentId: product.documentId };

  if (orderCode) {
    where.reservedForOrder = orderCode;
  }

  await strapi.db.query(PRODUCT_UID).updateMany({
    where,
    data: { reservedUntil: null, reservedForOrder: null },
  });
}

/**
 * Si un producto reservado se vende en el local, intenta sustituirlo por otra
 * unidad idéntica de la misma línea. Si no hay, descuenta la unidad; si era la
 * última, la línea queda marcada como agotada (sin sumar en los totales).
 */
async function handleLocalSale(strapi, productDocumentId) {
  const sold = await strapi.db.query(PRODUCT_UID).findOne({
    where: { documentId: productDocumentId, publishedAt: { $notNull: true } },
    populate: ['productImage'],
  });

  if (
    !sold ||
    sold.deliveredStatus !== 'Vendido' ||
    !sold.reservedForOrder
  ) {
    return { adjusted: false };
  }

  const order = await strapi.db.query(ORDER_UID).findOne({
    where: {
      orderCode: sold.reservedForOrder,
      status: { $in: ['Pendiente', 'Confirmada', 'En camino'] },
    },
  });

  if (!order) {
    await clearSoldReservation(strapi, sold, null);
    return { adjusted: false };
  }

  const items = normalizeItems(order.items);
  const index = items.findIndex(
    (item) =>
      (Array.isArray(item.unitIds) && item.unitIds.includes(productDocumentId)) ||
      item.productDocumentId === productDocumentId,
  );

  if (index < 0) {
    await clearSoldReservation(strapi, sold, order.orderCode);
    return { adjusted: false };
  }

  const item = items[index];
  const candidates = await strapi.db.query(PRODUCT_UID).findMany({
    where: {
      documentId: { $ne: productDocumentId },
      publishedAt: { $notNull: true },
      deliveredStatus: { $in: ['Recibido', 'Disponible'] },
      takenByVendor: { $in: ['', 'En stock', 'No asignado'] },
      reservedUntil: { $null: true },
      category: sold.category,
      productDescription: sold.productDescription,
    },
    populate: ['productImage'],
    limit: 20,
  });

  const orderUnitIds = new Set(
    Array.isArray(item.unitIds) ? item.unitIds : [],
  );
  let replacement = null;

  for (const candidate of candidates || []) {
    if (orderUnitIds.has(candidate.documentId)) continue;
    if (number(candidate.sellPrice) !== number(sold.sellPrice)) continue;
    if (number(candidate.outPrice) !== number(sold.outPrice)) continue;
    if (sold.condition) {
      if (candidate.condition !== sold.condition) continue;
    } else if (candidate.condition) {
      continue;
    }
    if (Boolean(candidate.isInDiscount) !== Boolean(sold.isInDiscount)) {
      continue;
    }
    if (
      number(candidate.discountAplicable) !==
      number(sold.discountAplicable)
    ) {
      continue;
    }

    const reservedUntil =
      order.reservationExpiresAt ||
      new Date(
        Date.now() + RESERVATION_HOURS * 60 * 60 * 1000,
      ).toISOString();

    const result = await strapi.db.query(PRODUCT_UID).updateMany({
      where: {
        documentId: candidate.documentId,
        reservedUntil: { $null: true },
      },
      data: {
        reservedUntil,
        reservedForOrder: order.orderCode,
      },
    });
    const count =
      typeof result === 'number' ? result : Number(result?.count) || 0;

    if (count > 0) {
      replacement = candidate;
      break;
    }
  }

  if (replacement) {
    const image = firstMedia(replacement.productImage);
    const updatedItems = items.map((current, currentIndex) =>
      currentIndex === index
        ? {
            ...current,
            unitIds: (Array.isArray(current.unitIds)
              ? current.unitIds
              : []
            ).map((id) =>
              id === productDocumentId ? replacement.documentId : id,
            ),
            productDocumentId:
              current.productDocumentId === productDocumentId
                ? replacement.documentId
                : current.productDocumentId,
            image: mediaUrl(image) || current.image,
          }
        : current,
    );
    const updateData = { items: updatedItems };

    if (order.productDocumentId === productDocumentId) {
      updateData.productDocumentId = replacement.documentId;
      if (image?.id) updateData.productImage = image.id;
    }

    await strapi.db.query(ORDER_UID).update({
      where: { documentId: order.documentId },
      data: updateData,
    });
    await clearSoldReservation(strapi, sold, order.orderCode);

    return { adjusted: true, replaced: true };
  }

  const oldQuantity = number(item.quantity) || 1;
  const newQuantity = oldQuantity - 1;
  const unitLocalDiscount =
    oldQuantity > 0 ? number(item.localDiscount) / oldQuantity : 0;
  const updatedItems =
    newQuantity > 0
      ? items.map((current, currentIndex) => {
          if (currentIndex !== index) return current;

          const remainingUnitIds = (Array.isArray(current.unitIds)
            ? current.unitIds
            : []
          ).filter((id) => id !== productDocumentId);

          return {
            ...current,
            quantity: newQuantity,
            unitIds: remainingUnitIds,
            productDocumentId:
              current.productDocumentId === productDocumentId
                ? remainingUnitIds[0] || current.productDocumentId
                : current.productDocumentId,
            localDiscount: Math.round(
              unitLocalDiscount * newQuantity,
            ),
          };
        })
      : items.map((current, currentIndex) =>
          currentIndex === index
            ? {
                ...current,
                agotado: true,
                quantity: 1,
                unitIds: [],
                localDiscount: 0,
              }
            : current,
        );

  const recalculated = recalculateOrder(order, updatedItems);
  const first = recalculated.first;
  let imageId = null;

  if (first?.productDocumentId) {
    const firstProduct = await strapi.db.query(PRODUCT_UID).findOne({
      where: { documentId: first.productDocumentId },
      populate: ['productImage'],
    });
    imageId = firstMedia(firstProduct?.productImage)?.id || null;
  }

  await strapi.db.query(ORDER_UID).update({
    where: { documentId: order.documentId },
    data: {
      items: recalculated.items,
      basePrice: recalculated.basePrice,
      productPrice: recalculated.productPrice,
      discountAmount: recalculated.discountAmount,
      total: recalculated.total,
      ...(first
        ? {
            productDocumentId: first.productDocumentId,
            productName: recalculated.productName,
            productCategory: first.productCategory || '',
          }
        : { productName: recalculated.productName }),
      ...(imageId ? { productImage: imageId } : {}),
    },
  });
  await clearSoldReservation(strapi, sold, order.orderCode);

  return {
    adjusted: true,
    replaced: false,
    agotado: newQuantity <= 0,
  };
}

module.exports = { handleLocalSale };
