'use strict';

module.exports = {
  routes: [
    {
      method: 'GET',
      path: '/gestor-sales/settings',
      handler: 'gestor-sale.getSettings',
      config: { policies: [], middlewares: [] },
    },
    {
      method: 'GET',
      path: '/gestor-sales/mine',
      handler: 'gestor-sale.mine',
      config: { policies: [], middlewares: [] },
    },
    {
      method: 'POST',
      path: '/gestor-sales',
      handler: 'gestor-sale.create',
      config: { policies: [], middlewares: [] },
    },
    {
      method: 'POST',
      path: '/gestor-sales/manual',
      handler: 'gestor-sale.createManual',
      config: { policies: [], middlewares: [] },
    },
    {
      method: 'PUT',
      path: '/gestor-sales/:documentId/cancel',
      handler: 'gestor-sale.cancelMine',
      config: { policies: [], middlewares: [] },
    },
    {
      method: 'GET',
      path: '/gestor-sales',
      handler: 'gestor-sale.list',
      config: { policies: [], middlewares: [] },
    },
    {
      method: 'PUT',
      path: '/gestor-sales/:documentId/close',
      handler: 'gestor-sale.close',
      config: { policies: [], middlewares: [] },
    },
    {
      method: 'PUT',
      path: '/gestor-sales/:documentId/accept',
      handler: 'gestor-sale.accept',
      config: { policies: [], middlewares: [] },
    },
    {
      method: 'PUT',
      path: '/gestor-sales/:documentId/reject',
      handler: 'gestor-sale.reject',
      config: { policies: [], middlewares: [] },
    },
    {
      method: 'DELETE',
      path: '/gestor-sales/:documentId',
      handler: 'gestor-sale.remove',
      config: { policies: [], middlewares: [] },
    },
  ],
};
