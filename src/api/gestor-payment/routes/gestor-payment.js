'use strict';

module.exports = {
  routes: [
    {
      method: 'POST',
      path: '/gestor-payments/monthly',
      handler: 'gestor-payment.monthly',
      config: { policies: [], middlewares: [] },
    },
    {
      method: 'GET',
      path: '/gestor-payments/mine',
      handler: 'gestor-payment.mine',
      config: { policies: [], middlewares: [] },
    },
    {
      method: 'POST',
      path: '/gestor-payments',
      handler: 'gestor-payment.createRequest',
      config: { policies: [], middlewares: [] },
    },
    {
      method: 'GET',
      path: '/gestor-payments',
      handler: 'gestor-payment.list',
      config: { policies: [], middlewares: [] },
    },
    {
      method: 'PUT',
      path: '/gestor-payments/:documentId/close',
      handler: 'gestor-payment.close',
      config: { policies: [], middlewares: [] },
    },
    {
      method: 'PUT',
      path: '/gestor-payments/:documentId/cancel',
      handler: 'gestor-payment.cancel',
      config: { policies: [], middlewares: [] },
    },
  ],
};
