import Decimal from 'decimal.js';
import { ApplyScope, monthToDate } from '@fairsplit/shared';
import { prisma, type Prisma } from '@fairsplit/db';
import { computeArsAmount } from './money';

export async function resolveFxRateForMonth(
  tx: Prisma.TransactionClient,
  options: {
    month: string;
    currencyCode: string;
    householdId: string;
    explicitFxRate?: number;
  },
): Promise<string | null> {
  const currencyCode = options.currencyCode.toUpperCase();
  if (currencyCode === 'ARS') {
    return '1.000000';
  }

  if (currencyCode === 'USD' || currencyCode === 'EUR') {
    const monthlyRate = await tx.monthlyExchangeRate.findFirst({
      where: {
        householdId: options.householdId,
        month: options.month,
        currencyCode,
      },
    });
    if (monthlyRate) {
      return monthlyRate.rateToArs.toFixed(6);
    }
  }

  return options.explicitFxRate !== undefined ? new Decimal(options.explicitFxRate).toFixed(6) : null;
}

const templateWithMonths = {
  category: true,
  expenses: { select: { month: true } },
  skippedMonths: { select: { month: true } },
} satisfies Prisma.ExpenseTemplateInclude;

type TemplateWithMonths = Prisma.ExpenseTemplateGetPayload<{ include: typeof templateWithMonths }>;

/** Whether `month` still lacks an occurrence that it should have. */
function isMonthMissing(template: TemplateWithMonths, month: string): boolean {
  // A skipped month was once an occurrence, so it still tells when the expense
  // started after its only row has been deleted.
  const knownMonths = [...template.expenses, ...template.skippedMonths].map((row) => row.month);
  if (knownMonths.includes(month)) {
    return false;
  }
  return knownMonths.length === 0 || knownMonths.some((knownMonth) => knownMonth < month);
}

export async function ensureFixedExpensesForMonth(
  month: string,
  householdId: string,
  onError: (error: unknown, templateId: string) => void,
): Promise<string[]> {
  const warnings: string[] = [];
  const templates = await prisma.expenseTemplate.findMany({
    where: { isActive: true, householdId },
    include: templateWithMonths,
    orderBy: { createdAt: 'asc' },
  });

  const missing: typeof templates = [];
  for (const template of templates) {
    if (template.category.archivedAt) {
      warnings.push(
        `Recurring expense \"${template.description}\" was skipped because category \"${template.category.name}\" is archived.`,
      );
    } else if (isMonthMissing(template, month)) {
      missing.push(template);
    }
  }

  const generate = (group: typeof templates) =>
    generateOccurrences(
      group.map((template) => template.id),
      month,
    );
  const reportFailure = (error: unknown, template: (typeof templates)[number]) => {
    onError(error, template.id);
    warnings.push(`Recurring expense \"${template.description}\" could not be generated.`);
  };
  if (missing.length === 0) {
    return warnings;
  }
  try {
    await generate(missing);
  } catch (batchError) {
    if (missing.length === 1) {
      reportFailure(batchError, missing[0]);
      return warnings;
    }
    // One that cannot be written must not take the others down with it.
    for (const template of missing) {
      try {
        await generate([template]);
      } catch (error) {
        reportFailure(error, template);
      }
    }
  }

  return warnings;
}

/**
 * Writes the occurrences of `month`, all at once because every statement is a round trip
 * to the database. Everything is read again under the lock: since the month was found
 * missing, an expense may have been edited, moved or ended, or another request may have
 * written the row.
 */
async function generateOccurrences(templateIds: string[], month: string): Promise<void> {
  await prisma.$transaction(async (tx) => {
    await lockTemplates(tx, templateIds);
    const templates = await tx.expenseTemplate.findMany({
      where: { id: { in: templateIds }, isActive: true, category: { archivedAt: null } },
      include: templateWithMonths,
    });
    const due = templates.filter((template) => isMonthMissing(template, month));
    if (due.length === 0) {
      return;
    }

    const monthRates = await tx.monthlyExchangeRate.findMany({
      where: { householdId: { in: due.map((template) => template.householdId) }, month },
    });
    await tx.expense.createMany({
      data: due.map((template) => {
        const { householdId, currencyCode } = template;
        const monthRate = monthRates.find(
          (rate) => rate.householdId === householdId && rate.currencyCode === currencyCode,
        );
        const fxRateUsed =
          currencyCode === 'ARS'
            ? '1.000000'
            : (monthRate?.rateToArs ?? template.fxRate).toFixed(6);
        const amountOriginal = template.amountOriginal.toFixed(2);
        return {
          month,
          date: monthToDate(month, template.dayOfMonth),
          description: template.description,
          categoryId: template.categoryId,
          amountOriginal,
          amountArs: computeArsAmount(amountOriginal, fxRateUsed),
          currencyCode,
          fxRateUsed,
          householdId,
          templateId: template.id,
          paidByUserId: template.paidByUserId,
          isInstallment: false,
          createdFromSeries: false,
        };
      }),
      // An API instance from before this lock can still write a row in between.
      skipDuplicates: true,
    });
  });
}

/**
 * Makes everything that writes occurrences of a recurring expense take turns, so that
 * each sees what the others did. It has to come before touching an occurrence, and
 * several templates have to be locked by id: in any other order, two such changes can
 * wait for each other forever. Opening a month takes it only for the occurrences that
 * month still lacks.
 */
export async function lockTemplates(
  tx: Prisma.TransactionClient,
  templateIds: string[],
): Promise<void> {
  await tx.$queryRaw`
    SELECT "id" FROM "ExpenseTemplate" WHERE "id" = ANY(${templateIds})
    ORDER BY "id"
    FOR NO KEY UPDATE
  `;
}

/**
 * Keeps generation in step with an occurrence that moved from one month to another.
 *
 * An occurrence belongs to the month it was charged for, wherever it is. That month must
 * stay empty while the occurrence is away. The months it passes through are still due
 * their own charge.
 */
export async function recordRecurringMove(
  tx: Prisma.TransactionClient,
  options: { expenseId: string; templateId: string; from: string; to: string },
): Promise<void> {
  const { expenseId, templateId, from, to } = options;
  const move = await tx.recurringExpenseMove.findUnique({ where: { expenseId } });
  const owner = move?.originalMonth ?? from;

  const otherRows = await tx.expense.findMany({
    where: { templateId, id: { not: expenseId } },
    select: { month: true },
  });
  const otherSkips = await tx.recurringExpenseSkipMonth.findMany({
    where: { templateId, month: { not: owner } },
    select: { month: true },
  });
  const otherMonths = [...otherRows, ...otherSkips].map((row) => row.month);
  // The only occurrence, or one that is now before all others, says when the expense
  // starts. Moving it corrects the start, so it belongs to its new month.
  const isStart =
    otherMonths.length === 0 || [from, owner, ...otherMonths].every((month) => to < month);

  if (isStart || to === owner) {
    await tx.recurringExpenseMove.deleteMany({ where: { expenseId } });
    await tx.recurringExpenseSkipMonth.deleteMany({ where: { templateId, month: owner } });
    return;
  }
  if (!move) {
    await tx.recurringExpenseMove.create({ data: { expenseId, originalMonth: owner } });
    await skipRecurringMonth(tx, templateId, owner);
  }
}

/** Records that a template must not generate `month`, because its occurrence is gone. */
export async function skipRecurringMonth(
  tx: Prisma.TransactionClient,
  templateId: string,
  month: string,
): Promise<void> {
  await tx.recurringExpenseSkipMonth.upsert({
    where: { templateId_month: { templateId, month } },
    create: { templateId, month },
    update: {},
  });
}

type ExpenseRow = Awaited<ReturnType<typeof prisma.expense.findFirstOrThrow>>;

export async function deleteFixedExpense(existing: ExpenseRow, applyScope?: ApplyScope): Promise<void> {
  const scope = applyScope ?? 'single';
  if (!existing.templateId) {
    await prisma.expense.delete({ where: { id: existing.id } });
    return;
  }

  if (scope === 'single') {
    await prisma.$transaction(async (tx) => {
      await lockTemplates(tx, [existing.templateId!]);
      // Not `existing.month`: the row may have been moved while this waited. The month it
      // belongs to is skipped already if that is another one.
      const { month } = await tx.expense.delete({ where: { id: existing.id } });
      await skipRecurringMonth(tx, existing.templateId!, month);
    });
    return;
  }

  if (scope === 'future') {
    await prisma.$transaction(async (tx) => {
      await lockTemplates(tx, [existing.templateId!]);
      // Someone else can have deleted it, or moved it, while this waited.
      const { month } = await tx.expense.findUniqueOrThrow({ where: { id: existing.id } });
      await tx.expenseTemplate.updateMany({
        where: { id: existing.templateId!, householdId: existing.householdId },
        data: { isActive: false },
      });
      await tx.expense.deleteMany({
        where: {
          householdId: existing.householdId,
          templateId: existing.templateId!,
          month: { gte: month },
        },
      });
    });
    return;
  }

  await prisma.$transaction(async (tx) => {
    await lockTemplates(tx, [existing.templateId!]);
    await tx.expense.findUniqueOrThrow({ where: { id: existing.id } });
    await tx.expenseTemplate.updateMany({
      where: { id: existing.templateId!, householdId: existing.householdId },
      data: { isActive: false },
    });
    await tx.expense.deleteMany({ where: { householdId: existing.householdId, templateId: existing.templateId! } });
  });
}

export async function applyTemplateValuesToFutureMonths(
  tx: Prisma.TransactionClient,
  options: {
    templateId: string;
    householdId: string;
    fromMonth: string;
    description: string;
    categoryId: string;
    amountOriginal: string;
    amountArs: string;
    currencyCode: string;
    fxRateUsed: string;
    /** Whether the edit itself brought a new rate, as opposed to keeping the row's. */
    fxRateChanged: boolean;
    paidByUserId: string;
    /** Null when the edit did not move the expense to another day. */
    dayOfMonth: number | null;
  },
): Promise<void> {
  const sharedValues = {
    description: options.description,
    categoryId: options.categoryId,
    amountOriginal: options.amountOriginal,
    currencyCode: options.currencyCode,
    paidByUserId: options.paidByUserId,
  };
  await tx.expenseTemplate.updateMany({
    where: { id: options.templateId, householdId: options.householdId },
    data: {
      ...sharedValues,
      amountArs: options.amountArs,
      fxRate: options.fxRateUsed,
      ...(options.dayOfMonth !== null ? { dayOfMonth: options.dayOfMonth } : {}),
    },
  });

  const futureExpenses = await tx.expense.findMany({
    where: {
      householdId: options.householdId,
      templateId: options.templateId,
      month: { gt: options.fromMonth },
    },
    select: { id: true, month: true, currencyCode: true, fxRateUsed: true },
  });
  const monthlyRates = await tx.monthlyExchangeRate.findMany({
    where: {
      householdId: options.householdId,
      currencyCode: options.currencyCode,
      month: { in: futureExpenses.map((expense) => expense.month) },
    },
    select: { month: true, rateToArs: true },
  });
  const rateByMonth = new Map(monthlyRates.map((rate) => [rate.month, rate.rateToArs]));

  for (const expense of futureExpenses) {
    // Each month converts at its own rate. The edited row's rate belongs to its
    // month and only stands in where nothing better is known.
    const ownRate =
      expense.currencyCode === options.currencyCode && !options.fxRateChanged
        ? expense.fxRateUsed
        : null;
    const fxRateUsed =
      options.currencyCode === 'ARS'
        ? '1.000000'
        : ((rateByMonth.get(expense.month) ?? ownRate)?.toFixed(6) ?? options.fxRateUsed);
    // Not `update`, which would fail the whole edit if the row was deleted meanwhile.
    await tx.expense.updateMany({
      where: { id: expense.id },
      data: {
        ...sharedValues,
        amountArs: computeArsAmount(options.amountOriginal, fxRateUsed),
        fxRateUsed,
        ...(options.dayOfMonth !== null
          ? { date: monthToDate(expense.month, options.dayOfMonth) }
          : {}),
      },
    });
  }
}
