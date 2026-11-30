'use strict';

const dns = require('node:dns').promises;
const fs = require('node:fs/promises');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');

const MAX_HTML_BYTES = 2 * 1024 * 1024;
const MAX_IMAGE_BYTES = 8 * 1024 * 1024;
const FETCH_TIMEOUT = 12000;
const USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';

function isPrivateIp(address) {
  const ip = String(address || '').replace(/^\[|\]$/g, '');

  if (net.isIPv4(ip)) {
    const [a, b] = ip.split('.').map(Number);
    return (
      a === 0 ||
      a === 10 ||
      a === 127 ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 100 && b >= 64 && b <= 127) ||
      (a === 198 && (b === 18 || b === 19)) ||
      a >= 224
    );
  }

  if (net.isIPv6(ip)) {
    const value = ip.toLowerCase();
    return (
      value === '::' ||
      value === '::1' ||
      value.startsWith('fc') ||
      value.startsWith('fd') ||
      value.startsWith('fe80') ||
      value.startsWith('::ffff:127') ||
      value.startsWith('::ffff:10') ||
      value.startsWith('::ffff:192.168')
    );
  }

  return true;
}

async function assertPublicHttpUrl(value) {
  let url;

  try {
    url = new URL(String(value || '').trim());
  } catch {
    throw new Error('El enlace no es válido');
  }

  if (!['http:', 'https:'].includes(url.protocol)) {
    throw new Error('Solo se permiten enlaces http o https');
  }

  const hostname = url.hostname.toLowerCase();
  if (hostname === 'localhost' || hostname.endsWith('.local')) {
    throw new Error('Ese enlace no está permitido');
  }

  let addresses = [];
  try {
    addresses = await dns.lookup(hostname, { all: true, verbatim: true });
  } catch {
    throw new Error('No se pudo resolver el dominio del enlace');
  }

  if (!addresses.length || addresses.some((entry) => isPrivateIp(entry.address))) {
    throw new Error('Ese enlace no está permitido');
  }

  return url.toString();
}

async function fetchFollowingRedirects(value, headers) {
  let current = await assertPublicHttpUrl(value);

  for (let attempt = 0; attempt < 5; attempt += 1) {
    const response = await fetch(current, {
      redirect: 'manual',
      signal: AbortSignal.timeout(FETCH_TIMEOUT),
      headers: {
        'User-Agent': USER_AGENT,
        'Accept-Language': 'es-ES,es;q=0.9,en;q=0.8',
        ...headers,
      },
    });

    if ([301, 302, 303, 307, 308].includes(response.status)) {
      const location = response.headers.get('location');
      if (!location) throw new Error('El enlace redirige a una dirección vacía');
      current = await assertPublicHttpUrl(new URL(location, current).toString());
      continue;
    }

    return { response, finalUrl: current };
  }

  throw new Error('El enlace tiene demasiadas redirecciones');
}

async function readBuffer(response, limit) {
  const declared = Number(response.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > limit) {
    throw new Error('El contenido del enlace es demasiado grande');
  }

  const buffer = Buffer.from(await response.arrayBuffer());
  if (buffer.length > limit) {
    throw new Error('El contenido del enlace es demasiado grande');
  }

  return buffer;
}

function decodeHtml(value) {
  return String(value ?? '')
    .replace(/&(#x?[0-9a-f]+|amp|quot|apos|lt|gt|nbsp);/gi, (match, code) => {
      if (code.startsWith('#x') || code.startsWith('#X')) {
        return String.fromCodePoint(parseInt(code.slice(2), 16));
      }
      if (code.startsWith('#')) {
        return String.fromCodePoint(parseInt(code.slice(1), 10));
      }

      const entities = {
        amp: '&',
        quot: '"',
        apos: "'",
        lt: '<',
        gt: '>',
        nbsp: ' ',
      };
      return entities[code.toLowerCase()] ?? match;
    })
    .replace(/\s+/g, ' ')
    .trim();
}

function attrValue(tag, name) {
  const match = tag.match(
    new RegExp(
      `\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'=<>]+))`,
      'i',
    ),
  );
  return match ? decodeHtml(match[1] ?? match[2] ?? match[3] ?? '') : '';
}

function extractMeta(html) {
  const meta = {};

  for (const match of html.matchAll(/<meta\b[^>]*>/gi)) {
    const tag = match[0];
    const key = (
      attrValue(tag, 'property') ||
      attrValue(tag, 'name') ||
      attrValue(tag, 'itemprop')
    ).toLowerCase();
    const content = attrValue(tag, 'content');

    if (key && content && !meta[key]) meta[key] = content;
  }

  return meta;
}

function flattenJsonLd(value, output = []) {
  if (!value) return output;
  if (Array.isArray(value)) {
    value.forEach((item) => flattenJsonLd(item, output));
    return output;
  }
  if (typeof value === 'object') {
    output.push(value);
    if (value['@graph']) flattenJsonLd(value['@graph'], output);
  }
  return output;
}

function extractJsonLdProduct(html) {
  const blocks = html.matchAll(
    /<script[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi,
  );

  for (const block of blocks) {
    try {
      const parsed = JSON.parse(block[1]);
      const entries = flattenJsonLd(parsed);
      const product = entries.find((entry) => {
        const type = entry?.['@type'];
        return Array.isArray(type)
          ? type.some((item) => String(item).toLowerCase() === 'product')
          : String(type).toLowerCase() === 'product';
      });

      if (product) return product;
    } catch {
      // Algunos bloques JSON-LD vienen incompletos.
    }
  }

  return null;
}

function firstImage(value) {
  if (!value) return '';
  if (Array.isArray(value)) return firstImage(value[0]);
  if (typeof value === 'string') return value;
  return value.url || value.contentUrl || '';
}

function parsePrice(value) {
  if (value === null || value === undefined || value === '') return null;
  const clean = String(value).replace(/[^\d.,-]/g, '').replace(',', '.');
  const number = Number(clean);
  return Number.isFinite(number) ? number : null;
}

async function getImportFolder() {
  const folderUid = 'plugin::upload.folder';
  const existing = await strapi.db
    .query(folderUid)
    .findOne({ where: { name: 'imports', parent: null } });

  if (existing) return existing;

  return strapi.plugin('upload').service('folder').create({
    name: 'imports',
    parent: null,
  });
}

async function downloadAndUploadImage(imageUrl, siteUrl, title) {
  try {
    const { response } = await fetchFollowingRedirects(imageUrl, {
      Accept: 'image/avif,image/webp,image/*,*/*;q=0.8',
      Referer: siteUrl,
    });

    if (!response.ok) return null;

    const mimeType = (response.headers.get('content-type') || '')
      .split(';')[0]
      .trim()
      .toLowerCase();
    if (!mimeType.startsWith('image/')) return null;

    const buffer = await readBuffer(response, MAX_IMAGE_BYTES);
    if (buffer.length === 0) return null;

    const extension =
      mimeType.split('/')[1]?.replace('jpeg', 'jpg').replace('svg+xml', 'svg') ||
      'jpg';
    const baseName =
      String(title || 'producto')
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/[^a-zA-Z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 60) || 'producto';
    const filename = `${baseName}-${Date.now()}.${extension}`;
    const tempPath = path.join(os.tmpdir(), filename);

    await fs.writeFile(tempPath, buffer);

    try {
      const folder = await getImportFolder();
      const [media] = await strapi.plugin('upload').service('upload').upload({
        data: {
          fileInfo: {
            name: filename,
            alternativeText: title || 'Imagen importada',
            folder: folder.id,
          },
        },
        files: {
          filepath: tempPath,
          originalFilename: filename,
          mimetype: mimeType,
          size: buffer.length,
        },
      });

      return media ?? null;
    } finally {
      await fs.unlink(tempPath).catch(() => {});
    }
  } catch {
    return null;
  }
}

async function buildPreview(link) {
  const { response, finalUrl } = await fetchFollowingRedirects(link, {
    Accept: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.8',
  });

  if (!response.ok) {
    throw new Error(`La tienda respondió con el código ${response.status}`);
  }

  const contentType = (response.headers.get('content-type') || '').toLowerCase();
  if (contentType && !contentType.includes('html')) {
    throw new Error('El enlace no corresponde a una página web');
  }

  const html = (await readBuffer(response, MAX_HTML_BYTES)).toString('utf8');
  const meta = extractMeta(html);
  const jsonLd = extractJsonLdProduct(html);
  const titleTag = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1];

  const title =
    meta['og:title'] ||
    meta['twitter:title'] ||
    (jsonLd?.name ? decodeHtml(jsonLd.name) : '') ||
    (titleTag ? decodeHtml(titleTag) : '');

  const description =
    meta['og:description'] ||
    meta['twitter:description'] ||
    meta['description'] ||
    (jsonLd?.description ? decodeHtml(jsonLd.description) : '');

  const rawImage =
    meta['og:image:secure_url'] ||
    meta['og:image'] ||
    meta['twitter:image'] ||
    firstImage(jsonLd?.image);

  let image = '';
  if (rawImage) {
    try {
      image = new URL(rawImage, finalUrl).toString();
    } catch {
      image = '';
    }
  }

  const price = parsePrice(
    meta['product:price:amount'] ||
      meta['og:price:amount'] ||
      meta['product:sale_price:amount'] ||
      jsonLd?.offers?.price ||
      jsonLd?.offers?.[0]?.price,
  );
  const currency =
    meta['product:price:currency'] ||
    meta['og:price:currency'] ||
    jsonLd?.offers?.priceCurrency ||
    jsonLd?.offers?.[0]?.priceCurrency ||
    '';

  if (!title && !description && !image) {
    throw new Error('No se encontraron datos del producto en ese enlace');
  }

  const imageMedia = image
    ? await downloadAndUploadImage(image, finalUrl, title)
    : null;

  return {
    url: finalUrl,
    title: title || '',
    description: description || '',
    image,
    imageMedia,
    siteName: meta['og:site_name'] || '',
    price,
    currency: currency ? String(currency).toUpperCase() : '',
  };
}

module.exports = {
  async preview(ctx) {
    const link = ctx.query.url;

    if (!link) {
      ctx.throw(400, 'Pega el enlace del producto');
    }

    try {
      ctx.body = { data: await buildPreview(link) };
    } catch (error) {
      let message = error?.message || 'No se pudo leer el enlace';

      if (error?.name === 'TimeoutError' || error?.name === 'AbortError') {
        message = 'La tienda tardó demasiado en responder';
      }

      ctx.throw(400, message);
    }
  },
};
