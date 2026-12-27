'use strict';

const MONTHLY_REPORT_UID = 'api::monthly-report.monthly-report';

const METRIC_FIELDS = [
  'salesCount',
  'totalSales',
  'recoveredInvestment',
  'salesCost',
  'realGain',
  'marginPercent',
  'operatingExpenses',
  'houseExpenses',
  'customsExpenses',
  'taxExpenses',
  'familyExpenses',
  'refundExpenses',
  'otherOperatingExpenses',
  'netGain',
  'netMarginPercent',
  'purchaseCount',
  'purchaseInvestment',
  'cashBalance',
  'storeInventory',
  'purchasedInventory',
  'pendingShipping',
  'totalFund',
  'registeredClients',
  'deliveredOrders',
];

function normalizeText(value) {
  return String(value ?? '').trim();
}

function toNonNegativeInt(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) return 0;
  return Math.max(0, Math.round(number));
}

function toInteger(value) {
  const number = Number(value);
  return Number.isFinite(number) ? Math.round(number) : 0;
}

function parsePeriod(body) {
  const year = Number(body?.year);
  const month = Number(body?.month);

  if (!Number.isInteger(year) || year < 2000 || year > 2100) {
    return { error: 'El año no es válido' };
  }

  if (!Number.isInteger(month) || month < 1 || month > 12) {
    return { error: 'El mes no es válido' };
  }

  return {
    year,
    month,
    monthKey: `${year}-${String(month).padStart(2, '0')}`,
  };
}

async function findOpenByMonthKey(monthKey) {
  return strapi.db.query(MONTHLY_REPORT_UID).findOne({
    where: { monthKey },
  });
}

module.exports = {
  async find(ctx) {
    const items = await strapi.db.query(MONTHLY_REPORT_UID).findMany({
      orderBy: { monthKey: 'desc' },
    });

    ctx.body = { data: items ?? [] };
  },

  async saveGoal(ctx) {
    const body = ctx.request.body?.data ?? ctx.request.body ?? {};
    const period = parsePeriod(body);

    if (period.error) {
      ctx.throw(400, period.error);
    }

    const salesGoal = Number(body.salesGoal);
    if (!Number.isFinite(salesGoal) || salesGoal <= 0) {
      ctx.throw(400, 'Indica una meta de ventas mayor que 0');
    }

    const existing = await findOpenByMonthKey(period.monthKey);

    if (existing?.isClosed) {
      ctx.throw(400, 'El mes ya está cerrado y no se puede modificar');
    }

    const data = {
      monthKey: period.monthKey,
      year: period.year,
      month: period.month,
      isClosed: false,
      closedAt: null,
      salesGoal: toNonNegativeInt(salesGoal),
    };

    const saved = existing
      ? await strapi.db.query(MONTHLY_REPORT_UID).update({
          where: { id: existing.id },
          data,
        })
      : await strapi.db.query(MONTHLY_REPORT_UID).create({ data });

    ctx.body = { data: saved };
  },

  async close(ctx) {
    const body = ctx.request.body?.data ?? ctx.request.body ?? {};
    const period = parsePeriod(body);

    if (period.error) {
      ctx.throw(400, period.error);
    }

    const existing = await findOpenByMonthKey(period.monthKey);

    if (existing?.isClosed) {
      ctx.throw(400, 'El mes ya está cerrado y no se puede volver a abrir');
    }

    const salesGoalValue =
      body.salesGoal !== undefined ? body.salesGoal : existing?.salesGoal;
    const salesGoal = Number(salesGoalValue);

    if (!Number.isFinite(salesGoal) || salesGoal <= 0) {
      ctx.throw(400, 'Indica una meta de ventas mayor que 0');
    }

    const data = {
      monthKey: period.monthKey,
      year: period.year,
      month: period.month,
      isClosed: true,
      closedAt: new Date().toISOString(),
      salesGoal: toNonNegativeInt(salesGoal),
      notes: normalizeText(body.notes).slice(0, 1000) || null,
      netProfitTracked: true,
    };

    for (const field of METRIC_FIELDS) {
      if (field === 'marginPercent' || field === 'netMarginPercent') {
        const value = Number(body[field]);
        data[field] = Number.isFinite(value) ? Math.round(value * 100) / 100 : 0;
      } else {
        data[field] = toInteger(body[field]);
      }
    }

    const saved = existing
      ? await strapi.db.query(MONTHLY_REPORT_UID).update({
          where: { id: existing.id },
          data,
        })
      : await strapi.db.query(MONTHLY_REPORT_UID).create({ data });

    ctx.body = { data: saved };
  },
};
