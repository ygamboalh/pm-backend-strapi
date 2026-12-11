'use strict';

const crypto = require('crypto');

const ALPHABET = '0123456789abcdefghijklmnopqrstuvwxyz';
const CODE_LENGTH = 8;

function randomCode(length = CODE_LENGTH) {
  const bytes = crypto.randomBytes(length);
  let code = '';

  for (let index = 0; index < length; index += 1) {
    code += ALPHABET[bytes[index] % ALPHABET.length];
  }

  return code;
}

/**
 * Genera un código público corto y único para compartir productos o encargos.
 * Se usa en la URL /p/<código> de la tienda.
 */
async function generateUniquePublicCode(strapi, uid) {
  for (let attempt = 0; attempt < 25; attempt += 1) {
    const code = randomCode();
    const existing = await strapi.db.query(uid).findOne({
      where: { publicCode: code },
      select: ['id'],
    });

    if (!existing) return code;
  }

  return `${randomCode(CODE_LENGTH)}${Date.now().toString(36).slice(-4)}`;
}

module.exports = { generateUniquePublicCode, randomCode };
