import crypto from 'node:crypto';
import Decimal from 'decimal.js';
import {
  addMonths,
  ApplyScope,
  computeInstallmentAmounts,
  currencyCodeSchema,
  CreateExpenseInput,
  UpdateExpenseInput,
} from '@fairsplit/shared';
import { prisma, type Prisma } from '@fairsplit/db';
import { RequestError } from './errors';
import { computeArsAmount } from './money';
import { getMonthRates, lockRatesForInstallments, writeInstallmentMoney } from './month-rates';

type ExpenseRow = Awaited<ReturnType<typeof prisma.expense.findFirstOrThrow>>;

/**
 * Set on every row of a series whose schedule was written out in full. It is what
 * makes a missing month mean "deleted" instead of "not generated yet", so nothing
 * may refill a series that carries it. Series created before schedules were written
 * up front hold another value, and `completeSeries` converts them once.
 */
const INSTALLMENT_SOURCE_SCHEDULED = 'scheduled';
const LAST_MONTH = '9999-12';

function normalizeCurrencyCode(value: string) {
  const parsed = currencyCodeSchema.safeParse(value);
  return parsed.success ? parsed.data : 'ARS';
}

export interface ExpenseInstallmentDto {
  seriesId: string;
  number: number;
  total: number;
  isGenerated: boolean;
  source?: string;
  /** The purchase total when the series was entered as one, otherwise null. */
  originalTotalAmount: string | null;
}

export function toExpenseInstallmentDto(expense: ExpenseRow): ExpenseInstallmentDto | null {
  if (!expense.isInstallment || !expense.installmentSeriesId || !expense.installmentNumber || !expense.installmentTotal) {
    return null;
  }

  return {
    seriesId: expense.installmentSeriesId,
    number: expense.installmentNumber,
    total: expense.installmentTotal,
    isGenerated: expense.createdFromSeries,
    source: expense.installmentSource ?? undefined,
    originalTotalAmount: expense.originalTotalAmount?.toFixed(2) ?? null,
  };
}

export function getEffectiveApplyScope(expense: ExpenseRow, applyScope?: ApplyScope): ApplyScope {
  if (applyScope) {
    return applyScope;
  }
  return expense.isInstallment ? 'future' : 'single';
}

/** Later than any storable month. Compared by length because the years differ in digits. */
function isPastLastMonth(month: string): boolean {
  return month.length > LAST_MONTH.length;
}

function resolveSeriesAmount(source: ExpenseRow, installmentNumber: number, total: number): string {
  if (source.originalTotalAmount) {
    return computeInstallmentAmounts({
      count: total,
      entryMode: 'total',
      totalAmount: source.originalTotalAmount.toFixed(2),
    }).amounts[installmentNumber - 1];
  }
  // `installmentAmount` follows edits to the series but not edits to a single row,
  // so it is the amount the series was meant to have.
  return (source.installmentAmount ?? source.amountOriginal).toFixed(2);
}

function buildSeriesRow(
  source: ExpenseRow,
  installmentNumber: number,
  total: number,
  month: string,
  fxRateUsed: string,
): Prisma.ExpenseCreateManyInput {
  const amountOriginal = resolveSeriesAmount(source, installmentNumber, total);

  return {
    month,
    date: source.date,
    description: source.description,
    categoryId: source.categoryId,
    amountOriginal,
    amountArs: computeArsAmount(amountOriginal, fxRateUsed),
    currencyCode: source.currencyCode,
    fxRateUsed,
    householdId: source.householdId,
    paidByUserId: source.paidByUserId,
    isInstallment: true,
    installmentSeriesId: source.installmentSeriesId,
    installmentNumber,
    installmentTotal: total,
    installmentAmount: amountOriginal,
    installmentSource: INSTALLMENT_SOURCE_SCHEDULED,
    originalTotalAmount: source.originalTotalAmount?.toFixed(2) ?? null,
    createdFromSeries: true,
  };
}

/**
 * What to assume for a month without a configured rate: what the series already assumes
 * for such months, or else the rate it started with. `rows` go from first to last.
 */
function estimateRate(
  rows: ExpenseRow[],
  currencyCode: string,
  monthRates: Map<string, string>,
): string {
  const sameCurrency = rows.filter((row) => row.currencyCode === currencyCode);
  const estimated = sameCurrency.filter((row) => !monthRates.has(row.month));
  return (estimated.at(-1) ?? sameCurrency[0]).fxRateUsed.toFixed(6);
}

/**
 * Writes installments `source.installmentNumber + 1` through `total`, one per month.
 * Each has the configured rate of its month, or `estimatedRate` until there is one.
 */
async function appendInstallments(
  tx: Prisma.TransactionClient,
  source: ExpenseRow,
  total: number,
  monthRates: Map<string, string>,
  estimatedRate: string,
): Promise<void> {
  const sourceNumber = source.installmentNumber ?? 1;
  if (isPastLastMonth(addMonths(source.month, total - sourceNumber))) {
    throw new RequestError(`The installment plan cannot run past ${LAST_MONTH}.`);
  }

  await tx.expense.createMany({
    data: Array.from({ length: total - sourceNumber }, (_, index) => {
      const month = addMonths(source.month, index + 1);
      const fxRateUsed = monthRates.get(month) ?? estimatedRate;
      return buildSeriesRow(source, sourceNumber + index + 1, total, month, fxRateUsed);
    }),
  });
}

/**
 * Writes the rest of a series right after its first row. With every row present
 * from the start, editing or deleting some of them needs no memory of what was
 * changed: nothing is ever inferred from the rows that happen to be left. The caller
 * holds `lockRatesForInstallments`.
 */
export async function scheduleInstallments(
  tx: Prisma.TransactionClient,
  firstRow: ExpenseRow,
): Promise<void> {
  if (firstRow.isInstallment && firstRow.installmentTotal) {
    const monthRates = await getMonthRates(tx, firstRow.householdId, firstRow.currencyCode);
    await appendInstallments(
      tx,
      firstRow,
      firstRow.installmentTotal,
      monthRates,
      firstRow.fxRateUsed.toFixed(6),
    );
  }
}

/**
 * Fills in the months a series is still missing if it predates written-out
 * schedules, and marks it so that this happens once. The rows are locked first:
 * a concurrent caller waits here and then finds the series already marked. The caller
 * holds `lockRatesForInstallments`.
 */
async function completeSeries(
  tx: Prisma.TransactionClient,
  householdId: string,
  seriesId: string,
): Promise<void> {
  await tx.$queryRaw`
    SELECT "id" FROM "Expense"
    WHERE "householdId" = ${householdId} AND "installmentSeriesId" = ${seriesId}
    ORDER BY "id"
    FOR UPDATE
  `;
  const where = { householdId, installmentSeriesId: seriesId };
  const rows = await tx.expense.findMany({ where, orderBy: [{ month: 'asc' }, { id: 'asc' }] });
  if (rows.length === 0) {
    return;
  }

  // One marked row is enough: an API instance from before this scheme clears the
  // marker from the rows it edits, and the gaps are deletions all the same. If it
  // edits the whole series no marker is left, and deleted installments come back
  // once. That takes a deployment in progress or a rollback, so it is accepted.
  if (rows.some((row) => row.installmentSource === INSTALLMENT_SOURCE_SCHEDULED)) {
    await tx.expense.updateMany({
      where,
      data: { installmentSource: INSTALLMENT_SOURCE_SCHEDULED },
    });
    return;
  }

  const anchor = rows[0];
  const total = rows[rows.length - 1].installmentTotal;
  if (!anchor.installmentNumber || !total) {
    return;
  }

  const takenMonths = new Set(rows.map((row) => row.month));
  // A row moved to another month still accounts for its installment.
  const takenNumbers = new Set(rows.map((row) => row.installmentNumber));
  const ratesByCurrency = new Map<string, Map<string, string>>();
  for (const currencyCode of new Set(rows.map((row) => row.currencyCode))) {
    ratesByCurrency.set(currencyCode, await getMonthRates(tx, householdId, currencyCode));
  }
  const missing: Prisma.ExpenseCreateManyInput[] = [];
  for (let number = anchor.installmentNumber + 1; number <= total; number += 1) {
    const month = addMonths(anchor.month, number - anchor.installmentNumber);
    if (isPastLastMonth(month)) {
      break;
    }
    if (takenMonths.has(month) || takenNumbers.has(number)) {
      continue;
    }
    const earlierRows = rows.filter((row) => row.month < month);
    const source = earlierRows.at(-1) ?? anchor;
    const monthRates = ratesByCurrency.get(source.currencyCode)!;
    const fxRateUsed =
      monthRates.get(month) ?? estimateRate(earlierRows, source.currencyCode, monthRates);
    missing.push(buildSeriesRow(source, number, total, month, fxRateUsed));
  }

  // An instance from before this scheme does not take the lock, so it can still
  // write one of these months in between.
  await tx.expense.createMany({ data: missing, skipDuplicates: true });
  await tx.expense.updateMany({
    where,
    data: { installmentSource: INSTALLMENT_SOURCE_SCHEDULED, installmentTotal: total },
  });
}

export async function ensureInstallmentsForMonth(
  month: string,
  householdId: string,
): Promise<void> {
  const incomplete = await prisma.expense.findMany({
    where: {
      householdId,
      month: { lte: month },
      isInstallment: true,
      installmentSeriesId: { not: null },
      OR: [
        { installmentSource: null },
        { installmentSource: { not: INSTALLMENT_SOURCE_SCHEDULED } },
      ],
    },
    distinct: ['installmentSeriesId'],
    select: { installmentSeriesId: true },
  });

  for (const { installmentSeriesId } of incomplete) {
    if (installmentSeriesId) {
      await prisma.$transaction(async (tx) => {
        await lockRatesForInstallments(tx, householdId);
        await completeSeries(tx, householdId, installmentSeriesId);
      });
    }
  }
}

export function resolveCreateExpenseAmount(input: CreateExpenseInput): {
  amountOriginal: string;
  isInstallment: boolean;
  installmentSeriesId: string | null;
  installmentNumber: number | null;
  installmentTotal: number | null;
  installmentAmount: string | null;
  installmentSource: string | null;
  originalTotalAmount: string | null;
  createdFromSeries: boolean;
} {
  if (!input.installment?.enabled) {
    if (input.amount === undefined) {
      throw new Error('amount is required when installment is disabled');
    }

    return {
      amountOriginal: new Decimal(input.amount).toFixed(2),
      isInstallment: false,
      installmentSeriesId: null,
      installmentNumber: null,
      installmentTotal: null,
      installmentAmount: null,
      installmentSource: null,
      originalTotalAmount: null,
      createdFromSeries: false,
    };
  }

  const count = input.installment.count ?? 1;
  const entryMode = input.installment.entryMode ?? 'perInstallment';
  const perInstallmentAmount =
    input.installment.perInstallmentAmount !== undefined ? input.installment.perInstallmentAmount : input.amount;

  const schedule = computeInstallmentAmounts({
    count,
    entryMode,
    perInstallmentAmount,
    totalAmount: input.installment.totalAmount,
  });
  const seriesId = `ser_${crypto.randomUUID()}`;

  return {
    amountOriginal: schedule.amounts[0],
    isInstallment: true,
    installmentSeriesId: seriesId,
    installmentNumber: 1,
    installmentTotal: count,
    installmentAmount: schedule.amounts[0],
    installmentSource: INSTALLMENT_SOURCE_SCHEDULED,
    originalTotalAmount:
      entryMode === 'total' && input.installment.totalAmount !== undefined
        ? new Decimal(input.installment.totalAmount).toFixed(2)
        : null,
    createdFromSeries: false,
  };
}

/**
 * Applies an edit to an expense, and to the rest of its series if it has one and the
 * scope says so. `payload.fxRate` is the rate for the edited row, when the edit changes
 * its currency or rate. `estimatedRate` comes with it, for other months of the series that
 * have no configured rate. The caller holds `lockRatesForInstallments` if the expense is or
 * becomes an installment.
 */
export async function propagateInstallmentUpdate(
  tx: Prisma.TransactionClient,
  existing: ExpenseRow,
  payload: UpdateExpenseInput,
  estimatedRate: string | null,
): Promise<ExpenseRow> {
  const applyScope = getEffectiveApplyScope(existing, payload.applyScope);
  const seriesId = existing.isInstallment ? existing.installmentSeriesId : null;
  const plan = payload.installment;

  if (!seriesId) {
    if (existing.templateId && plan?.enabled) {
      throw new RequestError('A recurring expense cannot be turned into installments.');
    }
    const updated = await tx.expense.update({
      where: { id: existing.id },
      data: toSingleExpenseUpdateData(existing, payload),
    });
    if (plan?.enabled) {
      await scheduleInstallments(tx, updated);
    }
    return updated;
  }

  if (plan && !plan.enabled) {
    throw new RequestError(
      'An installment plan cannot be turned off. Delete the remaining installments instead.',
    );
  }

  if (applyScope === 'single') {
    if (plan) {
      throw new RequestError(
        'Changing the installment plan is only supported with applyScope=future or applyScope=all.',
      );
    }
    await completeSeries(tx, existing.householdId, seriesId);
    // Another edit can have changed the rate that a new amount is converted with.
    const current = await tx.expense.findUniqueOrThrow({ where: { id: existing.id } });
    return tx.expense.update({
      where: { id: existing.id },
      data: toSingleExpenseUpdateData(current, payload),
    });
  }

  if (payload.month && payload.month !== existing.month) {
    throw new RequestError('Changing month is only supported with applyScope=single');
  }

  await completeSeries(tx, existing.householdId, seriesId);
  // Read again under the lock: completing the series can correct the row's total.
  const current = await tx.expense.findUniqueOrThrow({ where: { id: existing.id } });
  const currentNumber = current.installmentNumber ?? 1;
  const currentTotal = current.installmentTotal ?? currentNumber;
  const newTotal = plan?.count ?? currentTotal;
  if (newTotal < currentNumber) {
    throw new RequestError(
      `This is installment ${currentNumber}, so the plan cannot have fewer than ${currentNumber} installments.`,
    );
  }

  const newAmounts = resolveNewSeriesAmounts(payload, newTotal);
  const series = { householdId: existing.householdId, installmentSeriesId: seriesId };
  if (newTotal !== currentTotal) {
    await tx.expense.deleteMany({ where: { ...series, installmentNumber: { gt: newTotal } } });
    await tx.expense.updateMany({ where: series, data: { installmentTotal: newTotal } });
  }

  const inScope = {
    ...series,
    ...(applyScope === 'all' ? {} : { month: { gte: current.month } }),
  };
  await tx.expense.updateMany({
    where: inScope,
    data: {
      ...(payload.description ? { description: payload.description } : {}),
      ...(payload.categoryId ? { categoryId: payload.categoryId } : {}),
      ...(payload.paidByUserId ? { paidByUserId: payload.paidByUserId } : {}),
      ...(payload.currencyCode ? { currencyCode: payload.currencyCode } : {}),
      ...(payload.date ? { date: new Date(`${payload.date}T12:00:00.000Z`) } : {}),
      ...(newAmounts ? { originalTotalAmount: newAmounts.originalTotalAmount } : {}),
    },
  });

  const monthRates = await getMonthRates(
    tx,
    existing.householdId,
    payload.currencyCode ?? current.currencyCode,
  );
  // Amounts and rates are rewritten only when the request brought new ones. Recomputing
  // them for a rename would undo every earlier "this and later" amount change, and could
  // change what is owed for months that are already settled.
  if (newAmounts || estimatedRate) {
    const rows = await tx.expense.findMany({ where: inScope });
    await writeInstallmentMoney(
      tx,
      rows.map((row) => ({
        id: row.id,
        amountOriginal:
          newAmounts?.amounts[(row.installmentNumber ?? 1) - 1] ?? row.amountOriginal.toFixed(2),
        fxRateUsed: estimatedRate
          ? (monthRates.get(row.month) ?? estimatedRate)
          : row.fxRateUsed.toFixed(6),
      })),
      { isPlannedAmount: newAmounts !== null },
    );
  }

  if (newTotal > currentTotal) {
    const rows = await tx.expense.findMany({
      where: series,
      orderBy: { installmentNumber: 'asc' },
    });
    const last = rows[rows.length - 1];
    // The tail may have been deleted. New installments go after where it ended, and
    // take their details from the row that was just edited.
    const updated = await tx.expense.findUniqueOrThrow({ where: { id: existing.id } });
    await appendInstallments(
      tx,
      {
        ...updated,
        installmentNumber: currentTotal,
        month: addMonths(last.month, currentTotal - (last.installmentNumber ?? currentTotal)),
      },
      newTotal,
      monthRates,
      estimatedRate ?? estimateRate(rows, updated.currencyCode, monthRates),
    );
  }

  return tx.expense.findUniqueOrThrow({ where: { id: existing.id } });
}

/** The amounts an edit asks for, or null when it leaves them alone. */
function resolveNewSeriesAmounts(
  payload: UpdateExpenseInput,
  count: number,
): { amounts: string[]; originalTotalAmount: string | null } | null {
  const plan = payload.installment;
  if (plan?.entryMode === 'total' && plan.totalAmount !== undefined) {
    const { amounts, totalAmount } = computeInstallmentAmounts({
      count,
      entryMode: 'total',
      totalAmount: plan.totalAmount,
    });
    return { amounts, originalTotalAmount: totalAmount };
  }

  // On its own, `amount` is what each installment costs. It cannot be reconciled
  // with a purchase total that was entered earlier, so that total no longer holds.
  const perInstallmentAmount = plan?.perInstallmentAmount ?? payload.amount;
  if (perInstallmentAmount === undefined) {
    return null;
  }
  const amount = new Decimal(perInstallmentAmount).toFixed(2);
  return { amounts: Array.from({ length: count }, () => amount), originalTotalAmount: null };
}

export async function propagateInstallmentDelete(
  existing: ExpenseRow,
  applyScope?: ApplyScope,
): Promise<void> {
  const resolvedScope = getEffectiveApplyScope(existing, applyScope);
  const seriesId = existing.installmentSeriesId;

  if (!existing.isInstallment || !seriesId) {
    await prisma.expense.delete({ where: { id: existing.id } });
    return;
  }

  await prisma.$transaction(async (tx) => {
    await lockRatesForInstallments(tx, existing.householdId);
    await completeSeries(tx, existing.householdId, seriesId);
    // Someone else can have deleted it, or moved it, while this waited.
    const current = await tx.expense.findUniqueOrThrow({ where: { id: existing.id } });
    await tx.expense.deleteMany({
      where: {
        householdId: existing.householdId,
        installmentSeriesId: seriesId,
        ...(resolvedScope === 'single' ? { id: existing.id } : {}),
        ...(resolvedScope === 'future' ? { month: { gte: current.month } } : {}),
      },
    });
  });
}

function toSingleExpenseUpdateData(existing: ExpenseRow, payload: UpdateExpenseInput) {
  const nextInstallment = payload.installment?.enabled
    ? resolveCreateExpenseAmount({
        month: payload.month ?? existing.month,
        date: payload.date ?? existing.date.toISOString().slice(0, 10),
        description: payload.description ?? existing.description,
        categoryId: payload.categoryId ?? existing.categoryId,
        paidByUserId: payload.paidByUserId ?? existing.paidByUserId,
        amount: payload.amount ?? undefined,
        currencyCode: payload.currencyCode ?? normalizeCurrencyCode(existing.currencyCode),
        fxRate: payload.fxRate ?? Number(existing.fxRateUsed),
        installment: payload.installment,
      })
    : null;

  return {
    ...(payload.month ? { month: payload.month } : {}),
    ...(payload.date ? { date: new Date(`${payload.date}T12:00:00.000Z`) } : {}),
    ...(payload.description ? { description: payload.description } : {}),
    ...(payload.categoryId ? { categoryId: payload.categoryId } : {}),
    ...(payload.amount !== undefined && !payload.installment?.enabled
      ? {
          amountOriginal: new Decimal(payload.amount).toFixed(2),
          amountArs: computeArsAmount(
            new Decimal(payload.amount).toFixed(2),
            payload.fxRate !== undefined ? new Decimal(payload.fxRate).toFixed(6) : existing.fxRateUsed.toFixed(6),
          ),
        }
      : {}),
    ...(payload.amount === undefined &&
    payload.fxRate !== undefined &&
    !payload.installment?.enabled
      ? {
          amountArs: computeArsAmount(existing.amountOriginal.toFixed(2), new Decimal(payload.fxRate).toFixed(6)),
        }
      : {}),
    ...(payload.paidByUserId ? { paidByUserId: payload.paidByUserId } : {}),
    ...(payload.currencyCode ? { currencyCode: payload.currencyCode } : {}),
    ...(payload.fxRate !== undefined ? { fxRateUsed: new Decimal(payload.fxRate).toFixed(6) } : {}),
    ...(nextInstallment
      ? {
          amountOriginal: nextInstallment.amountOriginal,
          amountArs: computeArsAmount(
            nextInstallment.amountOriginal,
            payload.fxRate !== undefined ? new Decimal(payload.fxRate).toFixed(6) : existing.fxRateUsed.toFixed(6),
          ),
          isInstallment: nextInstallment.isInstallment,
          installmentSeriesId: nextInstallment.installmentSeriesId,
          installmentNumber: nextInstallment.installmentNumber,
          installmentTotal: nextInstallment.installmentTotal,
          installmentAmount: nextInstallment.installmentAmount,
          installmentSource: nextInstallment.installmentSource,
          originalTotalAmount: nextInstallment.originalTotalAmount,
          createdFromSeries: nextInstallment.createdFromSeries,
        }
      : {}),
  };
}

export function inferNextInstallmentMonth(expense: ExpenseRow): string | null {
  if (!expense.isInstallment || !expense.installmentNumber || !expense.installmentTotal) {
    return null;
  }
  if (expense.installmentNumber >= expense.installmentTotal) {
    return null;
  }
  return addMonths(expense.month, 1);
}
