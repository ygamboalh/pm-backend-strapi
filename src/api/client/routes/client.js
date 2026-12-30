'use strict';

module.exports = {
  routes: [
    {
      method: 'GET',
      path: '/clients',
      handler: 'client.find',
      config: {
        policies: [],
        middlewares: [],
      },
    },
    {
      method: 'POST',
      path: '/clients/register',
      handler: 'client.register',
      config: {
        auth: false,
        policies: [],
        middlewares: [],
      },
    },
    {
      method: 'PUT',
      path: '/clients/me',
      handler: 'client.updateMe',
      config: {
        policies: [],
        middlewares: [],
      },
    },
    {
      method: 'GET',
      path: '/clients/me',
      handler: 'client.me',
      config: {
        policies: [],
        middlewares: [],
      },
    },
    {
      method: 'GET',
      path: '/clients/me/history',
      handler: 'client.history',
      config: {
        policies: [],
        middlewares: [],
      },
    },
    {
      method: 'POST',
      path: '/clients/me/cancel',
      handler: 'client.cancelRequest',
      config: {
        policies: [],
        middlewares: [],
      },
    },
    {
      method: 'POST',
      path: '/clients/me/cancel-item',
      handler: 'client.cancelOrderItem',
      config: {
        policies: [],
        middlewares: [],
      },
    },
    {
      method: 'GET',
      path: '/clients/gestores',
      handler: 'client.listGestores',
      config: {
        policies: [],
        middlewares: [],
      },
    },
    {
      method: 'GET',
      path: '/clients/gestor/list',
      handler: 'client.listGestorClients',
      config: {
        policies: [],
        middlewares: [],
      },
    },
    {
      method: 'POST',
      path: '/clients/staff',
      handler: 'client.createStaff',
      config: {
        policies: [],
        middlewares: [],
      },
    },
    {
      method: 'PUT',
      path: '/clients/staff/:documentId',
      handler: 'client.updateStaff',
      config: {
        policies: [],
        middlewares: [],
      },
    },
    {
      method: 'PUT',
      path: '/clients/:documentId',
      handler: 'client.updateClient',
      config: {
        policies: [],
        middlewares: [],
      },
    },
    {
      method: 'DELETE',
      path: '/clients/:documentId',
      handler: 'client.deleteClient',
      config: {
        policies: [],
        middlewares: [],
      },
    },
  ],
};
