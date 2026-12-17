'use strict';

const {
  notifyEncargoStatus,
  resolveLifecycleRows,
} = require('../../../../utils/notifications');

const ENCARGO_UID = 'api::encargo.encargo';

async function notifyStatusChange(event) {
  const data = event?.params?.data ?? {};
  const nextStatus = data.deliveredStatus;

  if (!nextStatus) return;

  const where = event?.params?.where ?? {};
  const { documentId, published, current } = await resolveLifecycleRows(
    ENCARGO_UID,
    where,
  );

  if (!documentId || !published || !current) return;
  if (current.deliveredStatus === nextStatus) return;

  await notifyEncargoStatus(
    { ...current, documentId, deliveredStatus: nextStatus },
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
