import { addMonths } from '@fairsplit/shared';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { prisma } from '@fairsplit/db';
import { createApp } from '../src/app';
import {
  createExpenseClient,
  createTestHousehold,
  someoneWaitsFor,
  type TestHousehold,
} from './helpers/household';

const firstMonth = '2098-01';
const monthOf = (installmentNumber: number) => addMonths(firstMonth, installmentNumber - 1);

let household: TestHousehold;
let expenses: ReturnType<typeof createExpenseClient>;

const perInstallment = (count: number, amount: number) => ({
  enabled: true,
  count,
  entryMode: 'perInstallment',
  perInstallmentAmount: amount,
});
const totalOf = (count: number, amount: number) => ({
  enabled: true,
  count,
  entryMode: 'total',
  totalAmount: amount,
});

const createSeries = (installment: object, extra: object = {}) =>
  expenses.create({
    month: firstMonth,
    date: `${firstMonth}-10`,
    description: 'Laptop',
    installment,
    ...extra,
  });

/** Every surviving row of the series, after opening each month it could span. */
async function openWholeSeries(seriesId: string, months = 8) {
  for (let number = 1; number <= months; number += 1) {
    await expenses.materialize(monthOf(number));
  }
  return prisma.expense.findMany({
    where: { installmentSeriesId: seriesId },
    orderBy: { month: 'asc' },
  });
}

/** `number/total amount` per row, which is what a user would notice being wrong. */
const summarize = (
  rows: Array<{
    installmentNumber: number | null;
    installmentTotal: number | null;
    amountOriginal: { toFixed(places: number): string };
  }>,
) =>
  rows.map(
    (row) => `${row.installmentNumber}/${row.installmentTotal} ${row.amountOriginal.toFixed(2)}`,
  );

async function rowNumber(seriesId: string, installmentNumber: number) {
  await expenses.materialize(monthOf(installmentNumber));
  return prisma.expense.findFirstOrThrow({
    where: { installmentSeriesId: seriesId, installmentNumber },
  });
}

/** Leaves a series the way it was stored while months were generated on demand. */
async function makeLegacy(seriesId: string, keep: number) {
  await prisma.expense.deleteMany({
    where: { installmentSeriesId: seriesId, installmentNumber: { gt: keep } },
  });
  await prisma.expense.updateMany({
    where: { installmentSeriesId: seriesId },
    data: { installmentSource: 'manual' },
  });
}

describe('installment series', () => {
  beforeAll(async () => {
    household = await createTestHousehold('installment-series', ['Ana', 'Beto']);
    expenses = createExpenseClient(createApp(), household);
  });

  beforeEach(() => household.clearTransactions());

  afterAll(async () => {
    await household.remove();
    await prisma.$disconnect();
  });

  it('writes the whole schedule when the expense is created', async () => {
    const created = await createSeries(totalOf(3, 100));

    const rows = await prisma.expense.findMany({
      where: { installmentSeriesId: created.installment.seriesId },
      orderBy: { month: 'asc' },
    });

    expect(summarize(rows)).toEqual(['1/3 33.33', '2/3 33.33', '3/3 33.34']);
    expect(rows.map((row) => row.month)).toEqual([monthOf(1), monthOf(2), monthOf(3)]);
    expect(created.installment.originalTotalAmount).toBe('100.00');
  });

  it('refuses a schedule that would run past the last supported month', async () => {
    const response = await expenses.tryCreate({
      month: '9999-11',
      date: '9999-11-10',
      installment: perInstallment(3, 10),
    });

    expect(response.status).toBe(400);
    expect(await prisma.expense.count({ where: { householdId: household.id } })).toBe(0);
  });

  describe('deleting', () => {
    it('keeps a single deleted installment deleted', async () => {
      const { installment } = await createSeries(perInstallment(4, 100));
      const second = await rowNumber(installment.seriesId, 2);

      expect((await expenses.remove(second.id, { applyScope: 'single' })).status).toBe(204);

      expect(summarize(await openWholeSeries(installment.seriesId))).toEqual([
        '1/4 100.00',
        '3/4 100.00',
        '4/4 100.00',
      ]);
    });

    it('keeps later installments when only the first one is deleted', async () => {
      const created = await createSeries(perInstallment(3, 100));

      expect((await expenses.remove(created.id, { applyScope: 'single' })).status).toBe(204);

      expect(summarize(await openWholeSeries(created.installment.seriesId))).toEqual([
        '2/3 100.00',
        '3/3 100.00',
      ]);
    });

    it('keeps this and later installments deleted', async () => {
      const { installment } = await createSeries(perInstallment(4, 100));
      const third = await rowNumber(installment.seriesId, 3);

      expect((await expenses.remove(third.id, { applyScope: 'future' })).status).toBe(204);

      expect(summarize(await openWholeSeries(installment.seriesId))).toEqual([
        '1/4 100.00',
        '2/4 100.00',
      ]);
    });
  });

  describe('editing', () => {
    it('carries an amount change through to the last installment', async () => {
      const { installment } = await createSeries(perInstallment(4, 100));
      const second = await rowNumber(installment.seriesId, 2);

      const response = await expenses.update(second.id, { amount: 150, applyScope: 'future' });

      expect(response.status).toBe(200);
      expect(summarize(await openWholeSeries(installment.seriesId))).toEqual([
        '1/4 100.00',
        '2/4 150.00',
        '3/4 150.00',
        '4/4 150.00',
      ]);
    });

    it('does not leak a single edit into later installments', async () => {
      const { installment } = await createSeries(perInstallment(3, 100));
      const second = await rowNumber(installment.seriesId, 2);

      const response = await expenses.update(second.id, {
        description: 'Only this one',
        paidByUserId: household.members[1].id,
        applyScope: 'single',
      });

      expect(response.status).toBe(200);
      const rows = await openWholeSeries(installment.seriesId);
      expect(rows.map((row) => row.description)).toEqual(['Laptop', 'Only this one', 'Laptop']);
      expect(rows.map((row) => row.paidByUserId)).toEqual([
        household.members[0].id,
        household.members[1].id,
        household.members[0].id,
      ]);
    });

    it.each([{ applyScope: 'all' }, {}])(
      'reads a bare amount as the installment amount in a total-mode series (%o)',
      async (scope) => {
        const created = await createSeries(totalOf(4, 1000));

        const response = await expenses.update(created.id, { amount: 300, ...scope });

        expect(response.status).toBe(200);
        expect(response.body.amountOriginal).toBe('300.00');
        expect(response.body.installment.originalTotalAmount).toBeNull();
        expect(summarize(await openWholeSeries(created.installment.seriesId))).toEqual([
          '1/4 300.00',
          '2/4 300.00',
          '3/4 300.00',
          '4/4 300.00',
        ]);
      },
    );

    it('keeps earlier amount edits when the series is only renamed', async () => {
      const { id, installment } = await createSeries(perInstallment(3, 100));
      const second = await rowNumber(installment.seriesId, 2);
      await expenses.update(second.id, { amount: 150, applyScope: 'future' });

      const response = await expenses.update(id, { description: 'Renamed', applyScope: 'all' });

      expect(response.status).toBe(200);
      const rows = await openWholeSeries(installment.seriesId);
      expect(rows.every((row) => row.description === 'Renamed')).toBe(true);
      expect(summarize(rows)).toEqual(['1/3 100.00', '2/3 150.00', '3/3 150.00']);
    });

    it('adds installments at the end when the count goes up', async () => {
      const { installment } = await createSeries(perInstallment(4, 100));
      const second = await rowNumber(installment.seriesId, 2);

      const response = await expenses.update(second.id, {
        installment: perInstallment(6, 100),
        applyScope: 'all',
      });

      expect(response.status).toBe(200);
      const rows = await openWholeSeries(installment.seriesId);
      expect(summarize(rows)).toEqual([1, 2, 3, 4, 5, 6].map((number) => `${number}/6 100.00`));
      expect(rows.map((row) => row.month)).toEqual([1, 2, 3, 4, 5, 6].map(monthOf));
    });

    it.each(['all', 'future'])(
      'drops the last installments when the count goes down with scope %s',
      async (applyScope) => {
        const { installment } = await createSeries(perInstallment(6, 100));
        const second = await rowNumber(installment.seriesId, 2);

        const response = await expenses.update(second.id, {
          installment: perInstallment(3, 100),
          applyScope,
        });

        expect(response.status).toBe(200);
        expect(summarize(await openWholeSeries(installment.seriesId))).toEqual([
          '1/3 100.00',
          '2/3 100.00',
          '3/3 100.00',
        ]);
      },
    );

    it('refuses a count below the edited installment without touching the series', async () => {
      const { installment } = await createSeries(perInstallment(5, 100));
      const fourth = await rowNumber(installment.seriesId, 4);

      const response = await expenses.update(fourth.id, {
        installment: perInstallment(3, 100),
        applyScope: 'all',
      });

      expect(response.status).toBe(400);
      expect(response.body.error).not.toContain('prisma');
      expect(await openWholeSeries(installment.seriesId)).toHaveLength(5);
    });

    it('refuses to turn installments off instead of ignoring the request', async () => {
      const created = await createSeries(perInstallment(3, 100));

      for (const applyScope of ['single', 'future', 'all']) {
        const response = await expenses.update(created.id, {
          amount: 100,
          installment: { enabled: false },
          applyScope,
        });
        expect(response.status, applyScope).toBe(400);
      }
    });

    it('refuses to change the plan of a single installment', async () => {
      const created = await createSeries(perInstallment(3, 100));

      const response = await expenses.update(created.id, {
        installment: perInstallment(5, 100),
        applyScope: 'single',
      });

      expect(response.status).toBe(400);
      expect(await openWholeSeries(created.installment.seriesId)).toHaveLength(3);
    });

    it('turns a one-time expense into a full series', async () => {
      const expense = await expenses.create({
        month: firstMonth,
        date: `${firstMonth}-10`,
        amount: 90,
      });

      const response = await expenses.update(expense.id, { installment: totalOf(3, 90) });

      expect(response.status).toBe(200);
      expect(response.body.installment).toMatchObject({ number: 1, total: 3 });
      expect(summarize(await openWholeSeries(response.body.installment.seriesId))).toEqual([
        '1/3 30.00',
        '2/3 30.00',
        '3/3 30.00',
      ]);
    });
  });

  describe('replacing the category', () => {
    /** Three installments stored last to first, the opposite of the order they are locked in. */
    const createReversedSeries = async (label: string) => {
      const seriesId = `${household.id}-${label}`;
      const [category, replacement] = await Promise.all(
        ['Old', 'New'].map((name) =>
          prisma.category.create({
            data: { name: `${name} ${label}`, householdId: household.id },
          }),
        ),
      );
      const ids: string[] = [];
      for (const number of [3, 2, 1]) {
        const { id } = await prisma.expense.create({
          data: {
            id: `${seriesId}-${number}`,
            month: monthOf(number),
            date: new Date(`${firstMonth}-10T12:00:00.000Z`),
            description: 'Laptop',
            categoryId: category.id,
            amountOriginal: 10,
            amountArs: 10,
            householdId: household.id,
            paidByUserId: household.members[0].id,
            isInstallment: true,
            installmentSeriesId: seriesId,
            installmentNumber: number,
            installmentTotal: 3,
            installmentAmount: 10,
            installmentSource: 'scheduled',
          },
        });
        ids.unshift(id);
      }
      return { ids, seriesId, categoryId: category.id, replacementId: replacement.id };
    };

    it('waits for its turn before touching any installment', async () => {
      const { ids, categoryId, replacementId } = await createReversedSeries('turn');

      let archive: Promise<{ status: number }> | undefined;
      await prisma.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT "id" FROM "Expense" WHERE "id" = ${ids[0]} FOR UPDATE`;
        archive = expenses.archiveCategory(categoryId, replacementId).then((response) => response);
        await someoneWaitsFor(tx);
        // Fails right away if the waiting request already holds the row.
        await tx.$queryRaw`SELECT "id" FROM "Expense" WHERE "id" = ${ids[2]} FOR UPDATE NOWAIT`;
      });

      expect((await archive)?.status).toBe(204);
    });

    it('works while the series is being edited', async () => {
      for (let round = 1; round <= 20; round += 1) {
        const series = await createReversedSeries(`round-${round}`);

        const [edited, archived] = await Promise.all([
          expenses.update(series.ids[1], { amount: 20, applyScope: 'all' }),
          expenses.archiveCategory(series.categoryId, series.replacementId),
        ]);

        expect([edited.status, archived.status]).toEqual([200, 204]);
        const rows = await prisma.expense.findMany({
          where: { installmentSeriesId: series.seriesId },
        });
        expect(rows.map((row) => [row.categoryId, row.amountOriginal.toFixed(0)])).toEqual(
          Array.from({ length: 3 }, () => [series.replacementId, '20']),
        );
      }
    });
  });

  describe('series stored before schedules were written up front', () => {
    it('completes the series once and then respects deletions', async () => {
      const { installment } = await createSeries(perInstallment(4, 100));
      await makeLegacy(installment.seriesId, 1);

      expect(summarize(await openWholeSeries(installment.seriesId))).toEqual([
        '1/4 100.00',
        '2/4 100.00',
        '3/4 100.00',
        '4/4 100.00',
      ]);

      const third = await rowNumber(installment.seriesId, 3);
      await expenses.remove(third.id, { applyScope: 'single' });
      expect(summarize(await openWholeSeries(installment.seriesId))).toEqual([
        '1/4 100.00',
        '2/4 100.00',
        '4/4 100.00',
      ]);
    });

    it('completes the series before deleting from it', async () => {
      const created = await createSeries(perInstallment(3, 100));
      await makeLegacy(created.installment.seriesId, 1);

      await expenses.remove(created.id, { applyScope: 'single' });

      expect(summarize(await openWholeSeries(created.installment.seriesId))).toEqual([
        '2/3 100.00',
        '3/3 100.00',
      ]);
    });

    it('continues from the last amount the series was given, not from a one-off edit', async () => {
      const { installment } = await createSeries(perInstallment(4, 100));
      const second = await rowNumber(installment.seriesId, 2);
      await expenses.update(second.id, { amount: 150, applyScope: 'future' });
      await expenses.update(second.id, { amount: 999, applyScope: 'single' });
      await makeLegacy(installment.seriesId, 2);

      expect(summarize(await openWholeSeries(installment.seriesId))).toEqual([
        '1/4 100.00',
        '2/4 999.00',
        '3/4 150.00',
        '4/4 150.00',
      ]);
    });

    it('does not regenerate an installment that was moved to another month', async () => {
      const { installment } = await createSeries(perInstallment(3, 100));
      const second = await rowNumber(installment.seriesId, 2);
      await expenses.update(second.id, { month: monthOf(6), applyScope: 'single' });
      await makeLegacy(installment.seriesId, 2);

      expect(summarize(await openWholeSeries(installment.seriesId))).toEqual([
        '1/3 100.00',
        '3/3 100.00',
        '2/3 100.00',
      ]);
    });

    it('creates each missing installment once under concurrent requests', async () => {
      const { installment } = await createSeries(perInstallment(4, 100));
      await makeLegacy(installment.seriesId, 1);

      await Promise.all([1, 2, 3, 4].map(() => expenses.materialize(monthOf(2))));

      expect(await openWholeSeries(installment.seriesId)).toHaveLength(4);
    });
  });
});
