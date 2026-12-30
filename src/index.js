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
