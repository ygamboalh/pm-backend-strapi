'use strict';

const crypto = require('crypto');

const USER_UID = 'plugin::users-permissions.user';
const CASH_UID = 'api::cash.cash';

function normalizeText(value) {
  return String(value ?? '').trim();
}

function phoneDigits(value) {
  return String(value ?? '').replace(/\D/g, '');
}

function roleType(user) {
  return typeof user?.role === 'string' ? user.role : user?.role?.type || '';
}

function userDocumentId(user) {
  return user?.documentId || String(user?.id || '');
}

function displayName(user, fallback = 'Usuario') {
  return (
    normalizeText(user?.clientName) ||
    normalizeText(user?.username) ||
    normalizeText(user?.email) ||
    fallback
  );
}

async function getAuthUser(ctx) {
  if (!ctx.state.user) {
    ctx.throw(401, 'Inicia sesión para continuar');
  }

  const user = await strapi.db.query(USER_UID).findOne({
    where: { id: ctx.state.user.id },
    populate: ['role'],
  });

  if (!user) {
    ctx.throw(404, 'No se encontró tu cuenta');
  }

  return user;
}

function requireAdmin(user) {
  if (!['authenticated', 'admin'].includes(roleType(user))) {
    ctxThrowForbidden('Solo administradores');
  }
}

function requireGestor(user) {
  if (roleType(user) !== 'gestor') {
    ctxThrowForbidden('Solo gestores de venta');
  }
}

function ctxThrowForbidden(message) {
  const error = new Error(message);
  error.status = 403;
  throw error;
}

function buildCode(prefix) {
  return `${prefix}-${Date.now().toString(36).toUpperCase()}-${crypto
    .randomBytes(2)
    .toString('hex')
    .toUpperCase()}`;
}

async function getLatestConfiguration() {
  const configurations = await strapi
    .documents('api::configuration.configuration')
    .findMany({
      status: 'published',
      sort: ['configCreatedAt:desc'],
      limit: 1,
    });

  return configurations?.[0] ?? null;
}

async function getCommissionPercent() {
  const configuration = await getLatestConfiguration();
  const raw = configuration?.gestorCommissionPercent;
  if (raw === null || raw === undefined || raw === '') return 5;
  const value = Number(raw);
  if (!Number.isFinite(value)) return 5;
  return Math.min(100, Math.max(0, value));
}

function commissionFor(price, percent) {
  const amount = Math.max(0, Math.round(Number(price) || 0));
  const rate = Math.min(100, Math.max(0, Number(percent) || 0));
  return Math.round((amount * rate) / 100);
}

async function createCashMovement({
  type = 'income',
  amount,
  motive = '',
  note = '',
  movementDate = new Date().toISOString(),
}) {
  const value = Math.max(0, Math.round(Number(amount) || 0));
  if (value <= 0) return null;

  const cashQuery = strapi.db.query(CASH_UID);
  const previous = await cashQuery.findMany({
    orderBy: { movementDate: 'desc' },
    limit: 1,
  });
  const previousBalance = Number(previous?.[0]?.resto) || 0;
  const isIncome = type === 'income';

  return cashQuery.create({
    data: {
      gasto: isIncome ? 0 : value,
      ganancia: isIncome ? value : 0,
      resto: previousBalance + (isIncome ? value : -value),
      motivoGasto: isIncome ? '' : motive,
      motivoGanancia: isIncome ? motive : '',
      expenseNature: isIncome ? null : 'operativo',
      expenseNote: isIncome ? '' : String(note || '').slice(0, 200),
      movementDate,
    },
  });
}

async function findUserByDocumentId(documentId) {
  const value = normalizeText(documentId);
  if (!value) return null;
  return strapi.db.query(USER_UID).findOne({
    where: { documentId: value },
    populate: ['role'],
  });
}

async function getAdminUserIds() {
  const users =
    (await strapi.db.query(USER_UID).findMany({
      populate: ['role'],
      limit: 500,
    })) || [];
  return users
    .filter((user) => ['authenticated', 'admin'].includes(roleType(user)))
    .map((user) => user.id);
}

module.exports = {
  USER_UID,
  CASH_UID,
  normalizeText,
  phoneDigits,
  roleType,
  userDocumentId,
  displayName,
  getAuthUser,
  requireAdmin,
  requireGestor,
  buildCode,
  getLatestConfiguration,
  getCommissionPercent,
  commissionFor,
  createCashMovement,
  findUserByDocumentId,
  getAdminUserIds,
};
