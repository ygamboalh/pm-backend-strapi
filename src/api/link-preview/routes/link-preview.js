'use strict';

module.exports = {
  routes: [
    {
      method: 'GET',
      path: '/link-preview',
      handler: 'link-preview.preview',
      config: {
        policies: [],
        middlewares: [],
      },
    },
  ],
};
