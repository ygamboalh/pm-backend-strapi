'use strict';

const { notifyEncargoStatus } = require('../../../../utils/notifications');

const ENCARGO_UID = 'api::encargo.encargo';

async function notifyStatusChange(event) {
  const data = event?.params?.data ?? {};
  const nextStatus = data.deliveredStatus;

  if (!nextStatus) return;

  const where = event?.params?.where ?? {};
  let rows = [];

  if (where.documentId) {
    rows = await strapi.db.query(ENCARGO_UID).findMany({
      where: { documentId: where.documentId },
      limit: 5,
    });
  } else if (where.id) {
    rows = await strapi.db.query(ENCARGO_UID).findMany({
      where: { id: where.id },
      limit: 5,
    });
  }

  if (!rows || rows.length === 0) return;

  const current =
    rows.find((row) => String(row.id) === String(where.id)) ||
    rows.find((row) => row.publishedAt) ||
    rows[0];

  if (!current || current.deliveredStatus === nextStatus) return;

  await notifyEncargoStatus(
    { ...current, deliveredStatus: nextStatus },
    nextStatus,
  );
}

module.exports = {
  async beforeUpdate(event) {
    try {
      await notifyStatusChange(event);
    } catch (error) {
      strapi.log.error(
        `[notifications] Error en lifecycle de encargo: ${error.message}`,
      );
    }
  },
};
