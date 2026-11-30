'use strict';

/**
 * encargar service
 */

const { createCoreService } = require('@strapi/strapi').factories;

module.exports = createCoreService('api::encargar.encargar');
