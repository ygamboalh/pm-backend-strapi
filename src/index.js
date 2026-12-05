'use strict';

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
    await grantPermissions(strapi, 'api::client.client', ['me'], 'client');
    await grantPermissions(strapi, 'api::client.client', ['history'], 'client');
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
    await grantPermissions(strapi, 'api::order.order', ['create', 'mine'], 'client');
    await grantPermissions(
      strapi,
      'api::order.order',
      ['find', 'updateStatus', 'create', 'mine', 'reserve'],
      'authenticated',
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
