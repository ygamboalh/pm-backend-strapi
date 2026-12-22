'use strict';

module.exports = {
  routes: [
    {
      method: 'GET',
      path: '/monthly-reports',
      handler: 'monthly-report.find',
      config: {
        policies: [],
        middlewares: [],
      },
    },
    {
      method: 'POST',
      path: '/monthly-reports/goal',
      handler: 'monthly-report.saveGoal',
      config: {
        policies: [],
        middlewares: [],
      },
    },
    {
      method: 'POST',
      path: '/monthly-reports/close',
      handler: 'monthly-report.close',
      config: {
        policies: [],
        middlewares: [],
      },
    },
  ],
};
