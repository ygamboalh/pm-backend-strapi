'use strict';

const NOTIFICATION_UID = 'api::notification.notification';

function mapNotification(item) {
  return {
    id: item.id,
    documentId: item.documentId,
    type: item.type || 'general',
    title: item.title || '',
    body: item.body || '',
    url: item.url || '',
    data: item.data ?? null,
    read: Boolean(item.readAt),
    readAt: item.readAt || null,
    createdAt: item.createdAt || null,
  };
}

module.exports = {
  async mine(ctx) {
    const authUser = ctx.state.user;

    if (!authUser) {
      ctx.throw(401, 'Inicia sesión para ver tus notificaciones');
    }

    ctx.set('Cache-Control', 'no-store');

    const items = await strapi.db.query(NOTIFICATION_UID).findMany({
      where: { recipient: { id: authUser.id } },
      orderBy: { createdAt: 'desc' },
      limit: 50,
    });

    const unreadCount = await strapi.db.query(NOTIFICATION_UID).count({
      where: { recipient: { id: authUser.id }, readAt: { $null: true } },
    });

    ctx.body = {
      data: {
        items: (items || []).map(mapNotification),
        unreadCount: Number(unreadCount) || 0,
      },
    };
  },

  async markRead(ctx) {
    const authUser = ctx.state.user;

    if (!authUser) {
      ctx.throw(401, 'Inicia sesión para actualizar tus notificaciones');
    }

    const documentId = String(ctx.params.documentId || '').trim();
    const item = await strapi.db.query(NOTIFICATION_UID).findOne({
      where: {
        documentId,
        recipient: { id: authUser.id },
      },
    });

    if (!item) {
      ctx.throw(404, 'No se encontró la notificación');
    }

    const updated = await strapi.db.query(NOTIFICATION_UID).update({
      where: { id: item.id },
      data: { readAt: item.readAt || new Date().toISOString() },
    });

    ctx.body = { data: mapNotification(updated || item) };
  },

  async markAllRead(ctx) {
    const authUser = ctx.state.user;

    if (!authUser) {
      ctx.throw(401, 'Inicia sesión para actualizar tus notificaciones');
    }

    await strapi.db.query(NOTIFICATION_UID).updateMany({
      where: {
        recipient: { id: authUser.id },
        readAt: { $null: true },
      },
      data: { readAt: new Date().toISOString() },
    });

    ctx.body = { data: { ok: true } };
  },
};
