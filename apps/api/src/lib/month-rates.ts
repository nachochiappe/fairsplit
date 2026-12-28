import type { Prisma } from '@fairsplit/db';
import { computeArsAmount } from './money';

interface MonthRate {
  householdId: string;
  month: string;
  currencyCode: string;
  rateToArs: string;
}

/**
 * An installment has the rate of its month, so installments must not be written while a
 * rate is being saved: each could miss what the other is about to commit. Whoever writes
 * installments takes this lock first, before locking templates or expenses. Several can
 * hold it at once, and only saving a rate waits for them all.
 */
export async function lockRatesForInstallments(
  tx: Prisma.TransactionClient,
  householdId: string,
): Promise<void> {
  await tx.$queryRaw`SELECT "id" FROM "Household" WHERE "id" = ${householdId} FOR SHARE`;
}

async function lockRatesForSaving(
  tx: Prisma.TransactionClient,
  householdId: string,
): Promise<void> {
  // Not `FOR UPDATE`, which would also wait for every new row that names the household.
  await tx.$queryRaw`SELECT "id" FROM "Household" WHERE "id" = ${householdId} FOR NO KEY UPDATE`;
}

/** The configured rate of every month that has one. ARS never does. */
export async function getMonthRates(
  tx: Prisma.TransactionClient,
  householdId: string,
  currencyCode: string,
): Promise<Map<string, string>> {
  const rates = await tx.monthlyExchangeRate.findMany({ where: { householdId, currencyCode } });
  return new Map(rates.map((rate) => [rate.month, rate.rateToArs.toFixed(6)]));
}

/** Saves the rate of a month, replacing the one it had. */
export async function saveMonthRate(tx: Prisma.TransactionClient, rate: MonthRate) {
  const { rateToArs, ...key } = rate;
  await lockRatesForSaving(tx, rate.householdId);
  const saved = await tx.monthlyExchangeRate.upsert({
    where: { householdId_month_currencyCode: key },
    update: { rateToArs },
    create: rate,
  });
  await applyRateToInstallments(tx, rate);
  return saved;
}

/** Saves a rate typed with an income as the rate of its month, unless the month has one. */
export async function saveFirstMonthRate(tx: Prisma.TransactionClient, rate: MonthRate) {
  const { householdId, month, currencyCode } = rate;
  const where = { householdId_month_currencyCode: { householdId, month, currencyCode } };
  const existing = await tx.monthlyExchangeRate.findUnique({ where });
  if (existing) {
    return existing;
  }

  await lockRatesForSaving(tx, householdId);
  // Another member can have saved one while this waited, and an upsert with nothing to
  // update fails if an instance that does not take the lock does it now.
  const { count } = await tx.monthlyExchangeRate.createMany({ data: [rate], skipDuplicates: true });
  if (count > 0) {
    await applyRateToInstallments(tx, rate);
  }
  return tx.monthlyExchangeRate.findUniqueOrThrow({ where });
}

/**
 * Installments are written ahead, usually before their month has a rate, and carry an
 * estimate until it does.
 */
async function applyRateToInstallments(
  tx: Prisma.TransactionClient,
  { householdId, month, currencyCode, rateToArs }: MonthRate,
): Promise<void> {
  const locked = await tx.$queryRaw<Array<{ id: string }>>`
    SELECT "id" FROM "Expense"
    WHERE "householdId" = ${householdId} AND "month" = ${month}
      AND "currencyCode" = ${currencyCode} AND "isInstallment"
    ORDER BY "id"
    FOR UPDATE
  `;
  const rows = await tx.expense.findMany({ where: { id: { in: locked.map((row) => row.id) } } });
  await writeInstallmentMoney(
    tx,
    rows.map((row) => ({
      id: row.id,
      amountOriginal: row.amountOriginal.toFixed(2),
      fxRateUsed: rateToArs,
    })),
  );
}

/**
 * Sets the amount and rate of installments. Most of a plan ends up with the same values,
 * so this takes a few writes rather than one per installment.
 */
export async function writeInstallmentMoney(
  tx: Prisma.TransactionClient,
  rows: Array<{ id: string; amountOriginal: string; fxRateUsed: string }>,
  options: { isPlannedAmount?: boolean } = {},
): Promise<void> {
  const idsByMoney = new Map<string, string[]>();
  for (const { id, amountOriginal, fxRateUsed } of rows) {
    const key = `${amountOriginal}:${fxRateUsed}`;
    idsByMoney.set(key, [...(idsByMoney.get(key) ?? []), id]);
  }
  for (const [key, ids] of idsByMoney) {
    const [amountOriginal, fxRateUsed] = key.split(':');
    await tx.expense.updateMany({
      where: { id: { in: ids } },
      data: {
        amountOriginal,
        fxRateUsed,
        amountArs: computeArsAmount(amountOriginal, fxRateUsed),
        ...(options.isPlannedAmount ? { installmentAmount: amountOriginal } : {}),
      },
    });
  }
}
