'use strict';

/**
 * storefront router (público, sin autenticación)
 */

module.exports = {
  routes: [
    {
      method: 'GET',
      path: '/storefront',
      handler: 'storefront.index',
      config: {
        auth: false,
        policies: [],
      },
    },
    {
      method: 'GET',
      path: '/storefront/share/:code',
      handler: 'storefront.share',
      config: {
        auth: false,
        policies: [],
      },
    },
    {
      method: 'GET',
      path: '/storefront/page/:code',
      handler: 'storefront.page',
      config: {
        auth: false,
        policies: [],
      },
    },
  ],
};
