'use strict';

const { handleLocalSale } = require('./api/order/services/local-sale');
const { generateUniquePublicCode } = require('./utils/public-code');

async function grantPermissions(strapi, uid, actions, roleType = 'authenticated') {
  try {
    const role = await strapi
      .query('plugin::users-permissions.role')
      .findOne({ where: { type: roleType } });

    if (!role) return;

    for (const action of actions) {
      const actionId = `${uid}.${action}`;
      const existing = await strapi
        .query('plugin::users-permissions.permission')
        .findOne({ where: { action: actionId, role: role.id } });

      if (!existing) {
        await strapi
          .query('plugin::users-permissions.permission')
          .create({ data: { action: actionId, role: role.id } });
      }
    }
  } catch (error) {
    strapi.log.error(`No se pudieron asignar permisos a ${uid}: ${error.message}`);
  }
}

async function ensureRole(strapi, type, name, description = '') {
  try {
    const existing = await strapi
      .query('plugin::users-permissions.role')
      .findOne({ where: { type } });

    if (existing) return existing;

    return await strapi.query('plugin::users-permissions.role').create({
      data: { name, description, type },
    });
  } catch (error) {
    strapi.log.error(`No se pudo asegurar el rol ${type}: ${error.message}`);
    return null;
  }
}

/**
 * Deja en los logs exactamente en qué host:puerto escucha el servidor. Es la
 * causa número uno de un 502 en Railway: el dominio apunta a un puerto donde
 * la aplicación no está escuchando.
 */
function logListeningAddress(strapi) {
  const server = strapi?.server?.httpServer;
  if (!server) return;

  const report = () => {
    const address = server.address();
    const config = strapi.config.get('server');
    if (!address || typeof address === 'string') {
      strapi.log.warn(
        `[server] No se pudo determinar el puerto de escucha (config port=${config.port}, host=${config.host}).`,
      );
      return;
    }
    strapi.log.info(
      `[server] Escuchando en http://${address.address}:${address.port} ` +
        `(PORT=${process.env.PORT ?? 'no definido'}). ` +
        'Railway debe enrutar el dominio a este puerto.',
    );
  };

  if (server.listening) {
    report();
  } else {
    server.once('listening', report);
  }
}

async function backfillPublicCodes(strapi) {
  const targets = [
    ['api::product.product', 'productos'],
    ['api::encargar.encargar', 'encargos'],
  ];

  for (const [uid, label] of targets) {
    try {
      const missing = await strapi.db.query(uid).findMany({
        where: {
          $or: [{ publicCode: { $null: true } }, { publicCode: '' }],
        },
        select: ['id', 'documentId'],
        limit: 5000,
      });

      const documents = new Map();

      for (const row of missing) {
        const key = row.documentId || `row-${row.id}`;
        if (!documents.has(key)) documents.set(key, []);
        documents.get(key).push(row.id);
      }

      for (const rowIds of documents.values()) {
        const publicCode = await generateUniquePublicCode(strapi, uid);

        await Promise.all(
          rowIds.map((id) =>
            strapi.db
              .query(uid)
              .update({ where: { id }, data: { publicCode } }),
          ),
        );
      }

      if (missing.length) {
        strapi.log.info(
          `Asignados ${missing.length} códigos públicos a ${label}.`,
        );
      }
    } catch (error) {
      strapi.log.error(
        `No se pudieron asignar códigos públicos a ${label}: ${error.message}`,
      );
    }
  }
}

async function backfillProductPurchaseFlags(strapi) {
  try {
    const connection = strapi.db.connection;

    await connection('shoppings')
      .whereNull('is_product_purchase')
      .update({ is_product_purchase: false });
    await connection('shoppings')
      .whereNull('purchase_type')
      .update({ purchase_type: 'internet' });

    const linkedRows = await connection('products_shopping_lnk')
      .distinct('shopping_id');
    const localRows = await connection('shoppings')
      .where({ purchase_type: 'local' })
      .select('id');
    const ids = [
      ...new Set([
        ...linkedRows.map((row) => Number(row.shopping_id)).filter(Boolean),
        ...localRows.map((row) => Number(row.id)).filter(Boolean),
      ]),
    ];

    if (ids.length === 0) return;

    for (const id of ids) {
      await strapi.db.query('api::shopping.shopping').update({
        where: { id },
        data: { isProductPurchase: true },
      });
    }

    strapi.log.info(
      `Marcadas ${ids.length} compras como compras de productos.`,
    );
  } catch (error) {
    strapi.log.error(
      `No se pudieron marcar las compras de productos: ${error.message}`,
    );
  }
}

async function repairSoldReservations(strapi) {
  try {
    const products = await strapi.db.query('api::product.product').findMany({
      where: { deliveredStatus: 'Vendido' },
      limit: 2000,
    });
    const pending = (products || []).filter(
      (product) => product.publishedAt && product.reservedForOrder,
    );

    for (const product of pending) {
      await handleLocalSale(strapi, product.documentId);
    }

    if (pending.length) {
      strapi.log.info(
        `Reparados ${pending.length} productos vendidos con reserva pendiente.`,
      );
    }
  } catch (error) {
    strapi.log.error(
      `No se pudieron reparar las ventas reservadas: ${error.message}`,
    );
  }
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

async function backfillOrderSaleClosed(strapi) {
  try {
    const store = strapi.store({
      type: 'core',
      name: 'pm-order-sale-closed',
    });
    const migrated = await store.get({ key: 'backfill-v1' });
    if (migrated) return;

    const orders = await strapi.db.query('api::order.order').findMany({
      where: { status: 'Entregada' },
      limit: 5000,
    });

    if (!orders?.length) {
      await store.set({ key: 'backfill-v1', value: true });
      return;
    }

    const cashRows =
      (await strapi.db.query('api::cash.cash').findMany({
        orderBy: { movementDate: 'asc' },
        limit: 20000,
      })) || [];
    const soldProducts =
      (await strapi.db.query('api::product.product').findMany({
        where: { deliveredStatus: 'Vendido' },
        select: ['documentId', 'deliveredStatus', 'soldDate', 'soldToClient'],
        limit: 10000,
      })) || [];
    const soldByDocumentId = new Map();
    for (const product of soldProducts) {
      if (product.documentId && !soldByDocumentId.has(product.documentId)) {
        soldByDocumentId.set(product.documentId, product);
      }
    }

    let closedCount = 0;

    for (const order of orders) {
      if (order.saleClosed) continue;

      const items = normalizeOrderItems(order.items);
      const motives = new Set();
      const unitIds = new Set();

      if (items.length > 0) {
        for (const item of items) {
          if (item?.agotado) continue;
          if (
            String(item?.productCategory || '')
              .trim()
              .toLowerCase() !== 'conjunto'
          ) {
            motives.add(
              `Venta-${item?.productCategory || 'Producto'}-${
                item?.productName || ''
              }`,
            );
          }
          const units =
            Array.isArray(item?.unitIds) && item.unitIds.length > 0
              ? item.unitIds
              : item?.productDocumentId
                ? [item.productDocumentId]
                : [];
          for (const unitId of units) {
            if (unitId) unitIds.add(String(unitId));
          }
        }
      } else if (order.productDocumentId) {
        if (
          String(order.productCategory || '')
            .trim()
            .toLowerCase() !== 'conjunto'
        ) {
          motives.add(
            `Venta-${order.productCategory || 'Producto'}-${
              order.productName || ''
            }`,
          );
        }
        unitIds.add(String(order.productDocumentId));
      }

      const deliveredTime = order.deliveredAt
        ? new Date(order.deliveredAt).getTime()
        : NaN;
      let hasSale = Number(order.pointsEarned) > 0;

      if (!hasSale && Number.isFinite(deliveredTime) && motives.size > 0) {
        hasSale = cashRows.some((movement) => {
          const time = new Date(movement.movementDate).getTime();
          if (!Number.isFinite(time)) return false;
          if (time < deliveredTime - 10000 || time > deliveredTime + 2000) {
            return false;
          }
          const motive = String(movement.motivoGanancia || '').trim();
          return motive.startsWith('Venta-') && motives.has(motive);
        });
      }

      if (!hasSale && Number.isFinite(deliveredTime)) {
        for (const unitId of unitIds) {
          const product = soldByDocumentId.get(unitId);
          if (!product) continue;
          const soldTime = product.soldDate
            ? new Date(product.soldDate).getTime()
            : NaN;
          if (
            Number.isFinite(soldTime) &&
            Math.abs(soldTime - deliveredTime) <= 30000
          ) {
            hasSale = true;
            break;
          }
          if (
            Number.isFinite(soldTime) &&
            String(product.soldToClient || '') ===
              String(order.clientPhoneNumber || '') &&
            Math.abs(soldTime - deliveredTime) <= 300000
          ) {
            hasSale = true;
            break;
          }
        }
      }

      if (hasSale) {
        await strapi.db.query('api::order.order').update({
          where: { id: order.id },
          data: {
            saleClosed: true,
            saleClosedAt:
              order.deliveredAt ||
              order.updatedAt ||
              new Date().toISOString(),
          },
        });
        closedCount += 1;
      }
    }

    await store.set({ key: 'backfill-v1', value: true });
    strapi.log.info(
      `Migración venta cerrada: ${closedCount} pedidos entregados marcados como venta registrada.`,
    );
  } catch (error) {
    strapi.log.error(
      `No se pudo migrar el estado de venta de pedidos entregados: ${error.message}`,
    );
  }
}

module.exports = {
  /**
   * An asynchronous register function that runs before
   * your application is initialized.
   *
   * This gives you an opportunity to extend code.
   */
  register(/*{ strapi }*/) {},

  /**
   * An asynchronous bootstrap function that runs before
   * your application gets started.
   *
   * This gives you an opportunity to set up your data model,
   * run jobs, or perform some special logic.
   */
  async bootstrap({ strapi }) {
    logListeningAddress(strapi);
    await backfillPublicCodes(strapi);
    await backfillProductPurchaseFlags(strapi);
    await repairSoldReservations(strapi);
    await backfillOrderSaleClosed(strapi);

    await grantPermissions(strapi, 'api::cash.cash', [
      'find',
      'findOne',
      'create',
      'update',
      'delete',
    ]);
    await grantPermissions(strapi, 'api::types.types', ['find', 'findOne']);
    await grantPermissions(strapi, 'api::client.client', ['find']);
    await grantPermissions(
      strapi,
      'plugin::users-permissions.user',
      ['me'],
      'client',
    );
    await grantPermissions(strapi, 'api::client.client', ['updateMe'], 'client');
    await grantPermissions(
      strapi,
      'api::client.client',
      ['updateMe'],
      'authenticated',
    );
    await grantPermissions(
      strapi,
      'api::client.client',
      ['updateClient', 'deleteClient'],
      'authenticated',
    );
    await grantPermissions(strapi, 'api::client.client', ['me'], 'client');
    await grantPermissions(strapi, 'api::client.client', ['history'], 'client');
    await grantPermissions(
      strapi,
      'api::notification.notification',
      ['mine', 'markRead', 'markAllRead'],
      'client',
    );
    await grantPermissions(
      strapi,
      'api::notification.notification',
      ['mine', 'markRead', 'markAllRead'],
      'authenticated',
    );
    await grantPermissions(
      strapi,
      'api::monthly-report.monthly-report',
      ['find', 'saveGoal', 'close'],
      'authenticated',
    );
    await grantPermissions(
      strapi,
      'api::client.client',
      ['me'],
      'authenticated',
    );
    await grantPermissions(
      strapi,
      'api::client.client',
      ['history'],
      'authenticated',
    );
    await grantPermissions(
      strapi,
      'api::client.client',
      ['cancelRequest'],
      'authenticated',
    );
    await grantPermissions(
      strapi,
      'api::client.client',
      ['cancelRequest'],
      'client',
    );
    await grantPermissions(
      strapi,
      'api::client.client',
      ['cancelOrderItem'],
      'client',
    );
    await grantPermissions(
      strapi,
      'api::client.client',
      ['cancelOrderItem'],
      'authenticated',
    );
    await grantPermissions(
      strapi,
      'api::order.order',
      ['create', 'createCart', 'mine'],
      'client',
    );
    await ensureRole(
      strapi,
      'mensajero',
      'Mensajero',
      'Repartidor con acceso a pedidos asignados',
    );
    await ensureRole(
      strapi,
      'gestor',
      'Gestor de venta',
      'Vendedor con productos asignados y comisiones por margen',
    );
    await grantPermissions(
      strapi,
      'api::order.order',
      [
        'find',
        'updateStatus',
        'create',
        'createCart',
        'mine',
        'reserve',
        'listMessengers',
        'assignMessenger',
        'updateMessengerPayment',
        'deleteOrder',
        'createManual',
        'closeSale',
      ],
      'authenticated',
    );
    await grantPermissions(
      strapi,
      'api::client.client',
      ['createStaff', 'updateStaff', 'listGestores'],
      'authenticated',
    );
    await grantPermissions(
      strapi,
      'api::gestor-sale.gestor-sale',
      [
        'getSettings',
        'list',
        'close',
        'reject',
        'remove',
        'accept',
        'createManual',
      ],
      'authenticated',
    );
    await grantPermissions(
      strapi,
      'api::gestor-sale.gestor-sale',
      ['getSettings', 'mine', 'create', 'cancelMine'],
      'gestor',
    );
    await grantPermissions(
      strapi,
      'api::gestor-payment.gestor-payment',
      ['list', 'close', 'cancel', 'monthly'],
      'authenticated',
    );
    await grantPermissions(
      strapi,
      'api::gestor-payment.gestor-payment',
      ['mine', 'createRequest', 'cancel'],
      'gestor',
    );
    await grantPermissions(
      strapi,
      'api::product.product',
      ['gestorAdminList', 'registerGestorSale', 'gestorRelease'],
      'authenticated',
    );
    await grantPermissions(
      strapi,
      'api::product.product',
      ['gestorMine', 'gestorReserve', 'gestorRelease'],
      'gestor',
    );
    await grantPermissions(
      strapi,
      'api::client.client',
      ['listGestorClients'],
      'authenticated',
    );
    await grantPermissions(
      strapi,
      'api::client.client',
      ['listGestorClients'],
      'gestor',
    );
    await grantPermissions(strapi, 'api::client.client', ['me'], 'gestor');
    await grantPermissions(
      strapi,
      'api::client.client',
      ['updateMe'],
      'gestor',
    );
    await grantPermissions(
      strapi,
      'api::notification.notification',
      ['mine', 'markRead', 'markAllRead'],
      'gestor',
    );
    await grantPermissions(
      strapi,
      'api::order.order',
      ['messengerOrders', 'messengerSeen', 'messengerUpdateStatus'],
      'mensajero',
    );
    await grantPermissions(
      strapi,
      'api::notification.notification',
      ['mine', 'markRead', 'markAllRead'],
      'mensajero',
    );
    await grantPermissions(strapi, 'api::client.client', ['me'], 'mensajero');
    await grantPermissions(
      strapi,
      'api::client.client',
      ['updateMe'],
      'mensajero',
    );
    await grantPermissions(
      strapi,
      'api::link-preview.link-preview',
      ['preview'],
      'authenticated',
    );
    await grantPermissions(strapi, 'api::encargar.encargar', [
      'find',
      'findOne',
      'create',
      'update',
      'delete',
    ]);
  },
};
