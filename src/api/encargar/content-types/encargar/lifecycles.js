'use strict';

const ENCARGAR_UID = 'api::encargar.encargar';
const { generateUniquePublicCode } = require('../../../../utils/public-code');

module.exports = {
  async beforeCreate(event) {
    const data = event?.params?.data ?? {};

    if (!data.publicCode) {
      data.publicCode = await generateUniquePublicCode(strapi, ENCARGAR_UID);
    }
  },
};
