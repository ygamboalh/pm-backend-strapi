'use strict';

/**
 * encargar controller
 */

const { createCoreController } = require('@strapi/strapi').factories;

module.exports = createCoreController('api::encargar.encargar');
