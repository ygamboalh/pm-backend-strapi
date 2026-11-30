'use strict';

/**
 * encargar router
 */

const { createCoreRouter } = require('@strapi/strapi').factories;

module.exports = createCoreRouter('api::encargar.encargar');
