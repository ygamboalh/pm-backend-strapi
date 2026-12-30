'use strict';

module.exports = {
  routes: [
    {
      method: 'GET',
      path: '/products/gestor/mine',
      handler: 'product.gestorMine',
      config: { policies: [], middlewares: [] },
    },
    {
      method: 'GET',
      path: '/products/gestor/list',
      handler: 'product.gestorAdminList',
      config: { policies: [], middlewares: [] },
    },
    {
      method: 'PUT',
      path: '/products/:documentId/gestor/reserve',
      handler: 'product.gestorReserve',
      config: { policies: [], middlewares: [] },
    },
    {
      method: 'PUT',
      path: '/products/:documentId/gestor/release',
      handler: 'product.gestorRelease',
      config: { policies: [], middlewares: [] },
    },
    {
      method: 'PUT',
      path: '/products/:documentId/gestor/sale',
      handler: 'product.registerGestorSale',
      config: { policies: [], middlewares: [] },
    },
  ],
};
