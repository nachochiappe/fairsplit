import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { prisma } from '@fairsplit/db';
import { createApp } from '../src/app';
import {
  createExpenseClient,
  createTestHousehold,
  failNextTransaction,
  someoneWaitsFor,
  type TestHousehold,
} from './helpers/household';

const january = '2098-01';
const february = '2098-02';
const march = '2098-03';
const may = '2098-05';

let household: TestHousehold;
let expenses: ReturnType<typeof createExpenseClient>;

const usd = { currencyCode: 'USD' };
const recurring = { fixed: { enabled: true } };

const rowsByMonth = async (where: object) =>
  Object.fromEntries(
    (await prisma.expense.findMany({ where: { householdId: household.id, ...where } })).map(
      (row) => [row.month, row],
    ),
  );

describe('expense updates', () => {
  beforeAll(async () => {
    household = await createTestHousehold('expense-updates');
    expenses = createExpenseClient(createApp(), household);
  });

  beforeEach(() => household.clearTransactions());

  afterAll(async () => {
    await household.remove();
    await prisma.$disconnect();
  });

  describe('exchange rate', () => {
    it('keeps every recorded rate when a client repeats currency and rate in a rename', async () => {
      await household.setRate(january, '1000');
      await household.setRate(march, '1300');
      const created = await expenses.create({
        month: january,
        date: `${january}-10`,
        ...usd,
        installment: {
          enabled: true,
          count: 3,
          entryMode: 'perInstallment',
          perInstallmentAmount: 10,
        },
      });
      // A rate that did not go through the API, so February still has the first one.
      await household.setRate(february, '1200');
      const [marchRow] = await expenses.open(march);

      const response = await expenses.update(marchRow.id, {
        description: 'Renamed',
        ...usd,
        fxRate: Number(marchRow.fxRateUsed),
        applyScope: 'all',
      });

      expect(response.status).toBe(200);
      const rows = await prisma.expense.findMany({
        where: { installmentSeriesId: created.installment.seriesId },
        orderBy: { month: 'asc' },
      });
      expect(rows.map((row) => row.description)).toEqual(['Renamed', 'Renamed', 'Renamed']);
      expect(rows.map((row) => row.fxRateUsed.toFixed(0))).toEqual(['1000', '1000', '1300']);
      expect(rows.map((row) => row.amountArs.toFixed(2))).toEqual([
        '10000.00',
        '10000.00',
        '13000.00',
      ]);
    });

    it('converts a new amount with a rate that is changed at the same moment', async () => {
      const created = await expenses.create({
        month: january,
        date: `${january}-10`,
        amount: 10,
        ...usd,
        fxRate: 1000,
      });

      const amountChange = await prisma.$transaction(async (tx) => {
        await tx.expense.update({
          where: { id: created.id },
          data: { fxRateUsed: '1250', amountArs: '12500' },
        });
        const pending = Promise.resolve(expenses.update(created.id, { amount: 20 }));
        await someoneWaitsFor(tx);
        return { pending };
      });

      expect((await amountChange.pending).status).toBe(200);
      const row = await prisma.expense.findUniqueOrThrow({ where: { id: created.id } });
      expect(row.amountArs.toFixed(2)).toBe('25000.00');
    });

    it('keeps the recorded rate of a one-time expense after the monthly rate changes', async () => {
      await household.setRate(january, '1000');
      const created = await expenses.create({
        month: january,
        date: `${january}-10`,
        amount: 10,
        ...usd,
      });
      await household.setRate(january, '1500');

      const response = await expenses.update(created.id, { amount: 20, ...usd, fxRate: 1000 });

      expect(response.status).toBe(200);
      expect(response.body.fxRateUsed).toBe('1000.000000');
      expect(response.body.amountArs).toBe('20000.00');
    });

    it.each([{}, { ...usd, fxRate: 1000 }])(
      "uses the target month's rate when an expense changes month (%o)",
      async (repeatedFields) => {
        await household.setRate(january, '1000');
        await household.setRate(february, '1200');
        const created = await expenses.create({
          month: january,
          date: `${january}-10`,
          amount: 10,
          ...usd,
        });

        const response = await expenses.update(created.id, {
          month: february,
          date: `${february}-10`,
          ...repeatedFields,
        });

        expect(response.status).toBe(200);
        expect(response.body.fxRateUsed).toBe('1200.000000');
        expect(response.body.amountArs).toBe('12000.00');
      },
    );

    it('needs a rate from somewhere when the target month has none', async () => {
      await household.setRate(january, '1000');
      const created = await expenses.create({
        month: january,
        date: `${january}-10`,
        amount: 10,
        ...usd,
      });

      const withoutRate = await expenses.update(created.id, { month: february });
      expect(withoutRate.status).toBe(400);
      expect(withoutRate.body.error).toContain(`Missing exchange rate for USD in ${february}`);

      const withRate = await expenses.update(created.id, { month: february, fxRate: 1000 });
      expect(withRate.status).toBe(200);
      expect(withRate.body.month).toBe(february);
      expect(withRate.body.fxRateUsed).toBe('1000.000000');
    });

    it('converts each later month at its own rate when a recurring edit reaches it', async () => {
      await household.setRate(january, '1000');
      await household.setRate(february, '1200');
      const created = await expenses.create({
        month: january,
        date: `${january}-10`,
        amount: 10,
        ...usd,
        ...recurring,
      });
      await expenses.materialize(february);
      await household.setRate(march, '1100');
      await expenses.materialize(march);
      // From here March has no configured rate, only the one it was recorded with.
      await prisma.monthlyExchangeRate.deleteMany({
        where: { householdId: household.id, month: march },
      });

      const response = await expenses.update(created.id, { amount: 20, applyToFuture: true });

      expect(response.status).toBe(200);
      const rows = await rowsByMonth({});
      expect(rows[january].amountArs.toFixed(2)).toBe('20000.00');
      expect(rows[february].amountArs.toFixed(2)).toBe('24000.00');
      expect(rows[march].amountArs.toFixed(2)).toBe('22000.00');
    });

    it('carries an explicitly changed rate to later months that have no rate of their own', async () => {
      const created = await expenses.create({
        month: january,
        date: `${january}-10`,
        amount: 10,
        ...usd,
        fxRate: 1000,
        ...recurring,
      });
      await expenses.materialize(february);

      const response = await expenses.update(created.id, { fxRate: 1250, applyToFuture: true });

      expect(response.status).toBe(200);
      const rows = await rowsByMonth({});
      expect(rows[february].fxRateUsed.toFixed(0)).toBe('1250');
      expect(rows[february].amountArs.toFixed(2)).toBe('12500.00');
    });
  });

  describe('month and date', () => {
    it('moves the month along with the date when only the date is sent', async () => {
      const created = await expenses.create({
        month: january,
        date: `${january}-10`,
        amount: 10,
      });

      const response = await expenses.update(created.id, { date: `${february}-02` });

      expect(response.status).toBe(200);
      expect(response.body).toMatchObject({ month: february, date: `${february}-02` });
    });

    it('leaves a deliberately shifted month alone when the date changes', async () => {
      const created = await expenses.create({
        month: february,
        date: `${january}-31`,
        amount: 10,
      });

      const response = await expenses.update(created.id, { date: `${january}-30` });

      expect(response.status).toBe(200);
      expect(response.body).toMatchObject({ month: february, date: `${january}-30` });
    });

    it('keeps the month a client names when the date moves to an earlier one', async () => {
      await household.setRate(january, '1000');
      await household.setRate(february, '1200');
      const oneTime = await expenses.create({
        month: february,
        date: `${february}-05`,
        amount: 10,
        ...usd,
      });
      const fixed = await expenses.create({
        month: february,
        date: `${february}-05`,
        amount: 10,
        ...recurring,
      });

      for (const [id, applyToFuture] of [
        [oneTime.id, false],
        [fixed.id, true],
      ]) {
        const response = await expenses.update(id, {
          month: february,
          date: `${january}-28`,
          applyToFuture,
        });
        expect(response.status).toBe(200);
        expect(response.body).toMatchObject({ month: february, date: `${january}-28` });
      }
      expect((await expenses.list(february)).map((row: { id: string }) => row.id).sort()).toEqual(
        [oneTime.id, fixed.id].sort(),
      );
      expect((await rowsByMonth({ id: oneTime.id }))[february].fxRateUsed.toFixed(0)).toBe('1200');
    });

    it('keeps the installment month when its purchase date changes', async () => {
      const created = await expenses.create({
        month: january,
        date: `${january}-10`,
        installment: {
          enabled: true,
          count: 2,
          entryMode: 'perInstallment',
          perInstallmentAmount: 10,
        },
      });

      const response = await expenses.update(created.id, {
        date: `${february}-02`,
        applyScope: 'all',
      });

      expect(response.status).toBe(200);
      expect(response.body.month).toBe(january);
    });

    it('keeps the day of a recurring expense that was edited in a shorter month', async () => {
      await expenses.create({
        month: january,
        date: `${january}-31`,
        amount: 10,
        ...recurring,
      });
      await expenses.materialize(march);
      const [februaryRow] = await expenses.open(february);
      expect(februaryRow.date).toBe(`${february}-28`);

      const response = await expenses.update(februaryRow.id, {
        amount: 20,
        date: `${february}-28`,
        applyToFuture: true,
      });

      expect(response.status).toBe(200);
      const [marchRow] = await expenses.list(march);
      expect(marchRow).toMatchObject({ date: `${march}-31`, amountOriginal: '20.00' });
      const [mayRow] = await expenses.open(may);
      expect(mayRow).toMatchObject({ date: `${may}-31`, amountOriginal: '20.00' });
    });

    it('moves the day of later months when a recurring expense really changes day', async () => {
      const created = await expenses.create({
        month: january,
        date: `${january}-31`,
        amount: 10,
        ...recurring,
      });
      await expenses.materialize(march);

      await expenses.update(created.id, { date: `${january}-05`, applyToFuture: true });

      expect((await expenses.list(march))[0].date).toBe(`${march}-05`);
      expect((await expenses.open(may))[0].date).toBe(`${may}-05`);
    });

    it('does not charge a recurring expense again in the month it was moved out of', async () => {
      await expenses.create({
        month: january,
        date: `${january}-10`,
        amount: 10,
        ...recurring,
      });
      const [februaryRow] = await expenses.open(february);

      const response = await expenses.update(februaryRow.id, {
        month: march,
        date: `${march}-01`,
      });

      expect(response.status).toBe(200);
      expect(await expenses.open(february)).toEqual([]);
      expect(await expenses.open(march)).toHaveLength(1);
    });

    it('explains a move into a month that already has the recurring expense', async () => {
      await expenses.create({
        month: january,
        date: `${january}-10`,
        amount: 10,
        ...recurring,
      });
      await expenses.materialize(march);
      const [februaryRow] = await expenses.open(february);

      const response = await expenses.update(februaryRow.id, { month: march });

      expect(response.status).toBe(409);
      expect(response.body.error).toBe('That month already has an occurrence of this expense.');
      expect(await expenses.open(february)).toHaveLength(1);
    });
  });

  describe('simultaneous changes to a recurring expense', () => {
    const createRent = async (laterMonths = [february, march, may]) => {
      const rent = await expenses.create({
        month: january,
        date: `${january}-10`,
        description: 'Rent',
        amount: 100,
        ...recurring,
      });
      for (const month of laterMonths) {
        await expenses.materialize(month);
      }
      return { templateId: rent.fixed.templateId as string, rows: await rowsByMonth({}) };
    };

    it('applies edits made from different months', async () => {
      const { rows } = await createRent();

      for (let round = 1; round <= 20; round += 1) {
        const responses = await Promise.all(
          [january, march].map((month, index) =>
            expenses.update(rows[month].id, {
              amount: round * 10 + index,
              applyToFuture: true,
            }),
          ),
        );
        expect(responses.map((response) => response.status)).toEqual([200, 200]);
      }
    });

    it('applies an edit while a later month is being deleted', async () => {
      for (let round = 1; round <= 20; round += 1) {
        await household.clearTransactions();
        const { rows } = await createRent();

        const [edited, removed] = await Promise.all([
          expenses.update(rows[january].id, { amount: 200, applyToFuture: true }),
          expenses.remove(rows[march].id),
        ]);

        expect([edited.status, removed.status]).toEqual([200, 204]);
        const after = await rowsByMonth({});
        expect(Object.keys(after).sort()).toEqual([january, february, may]);
        expect(after[may].amountOriginal.toFixed(0)).toBe('200');
      }
    });

    it('applies an edit when a later month disappears without taking its turn', async () => {
      const { rows } = await createRent();

      let edit: Promise<number> | undefined;
      await prisma.$transaction(async (tx) => {
        await tx.expense.delete({ where: { id: rows[march].id } });
        edit = expenses
          .update(rows[january].id, { amount: 200, applyToFuture: true })
          .then((response) => response.status);
        await someoneWaitsFor(tx);
      });

      expect(await edit).toBe(200);
      const after = await rowsByMonth({});
      expect(Object.keys(after).sort()).toEqual([january, february, may]);
      expect(after[may].amountOriginal.toFixed(0)).toBe('200');
    });

    it('takes its turn when deleting a single month', async () => {
      const { templateId, rows } = await createRent();

      let removal: Promise<number> | undefined;
      await prisma.$transaction(async (tx) => {
        await tx.expenseTemplate.update({ where: { id: templateId }, data: { dayOfMonth: 11 } });
        removal = expenses.remove(rows[march].id).then((response) => response.status);
        await someoneWaitsFor(tx);
        // Nobody may see the month without its row and without its skip.
        await tx.expense.findUniqueOrThrow({ where: { id: rows[march].id } });
      });

      expect(await removal).toBe(204);
      expect(await expenses.open(march)).toEqual([]);
    });

    it('reports an edited occurrence that was deleted meanwhile', async () => {
      const { templateId, rows } = await createRent();

      let edit: Promise<{ status: number }> | undefined;
      await prisma.$transaction(async (tx) => {
        await tx.$queryRaw`
          SELECT "id" FROM "ExpenseTemplate" WHERE "id" = ${templateId} FOR NO KEY UPDATE
        `;
        edit = expenses
          .update(rows[january].id, { amount: 200, applyToFuture: true })
          .then((response) => response);
        await someoneWaitsFor(tx);
        await tx.expense.delete({ where: { id: rows[january].id } });
      });

      expect((await edit)?.status).toBe(404);
      expect((await rowsByMonth({}))[march].amountOriginal.toFixed(0)).toBe('100');
    });

    it('deletes an occurrence while it is being moved to another month', async () => {
      for (let round = 1; round <= 20; round += 1) {
        await household.clearTransactions();
        const { rows } = await createRent([february]);

        const [moved, removed] = await Promise.all([
          expenses.update(rows[february].id, { month: march }),
          expenses.remove(rows[february].id),
        ]);

        expect([200, 404]).toContain(moved.status);
        expect(removed.status).toBe(204);
        expect(await expenses.open(february)).toEqual([]);
        // March keeps its own occurrence only if the deleted one never got there.
        expect(await expenses.open(march)).toHaveLength(moved.status === 200 ? 0 : 1);
      }
    });

    it('edits an expense while its category is being replaced', async () => {
      const replacement = await prisma.category.create({
        data: { name: 'Replacement', householdId: household.id },
      });
      for (let round = 1; round <= 20; round += 1) {
        await household.clearTransactions();
        const { templateId, rows } = await createRent();
        const old = await prisma.category.create({
          data: { name: `Old ${round}`, householdId: household.id },
        });
        const toOld = { data: { categoryId: old.id } };
        await prisma.expenseTemplate.updateMany({ where: { id: templateId }, ...toOld });
        await prisma.expense.updateMany({ where: { templateId }, ...toOld });

        const [edited, archived] = await Promise.all([
          expenses.update(rows[january].id, { amount: 200, applyToFuture: true }),
          expenses.archiveCategory(old.id, replacement.id),
        ]);

        expect([edited.status, archived.status]).toEqual([200, 204]);
      }
    });

    it('waits for its turn before touching any occurrence', async () => {
      const { templateId, rows } = await createRent();

      let edit: Promise<{ status: number }> | undefined;
      await prisma.$transaction(async (tx) => {
        await tx.$queryRaw`
          SELECT "id" FROM "ExpenseTemplate" WHERE "id" = ${templateId} FOR NO KEY UPDATE
        `;
        edit = expenses
          .update(rows[january].id, { amount: 200, applyToFuture: true })
          .then((response) => response);
        await someoneWaitsFor(tx);
        // Fails right away if the waiting edit already holds the row.
        await tx.$queryRaw`
          SELECT "id" FROM "Expense" WHERE "id" = ${rows[january].id} FOR UPDATE NOWAIT
        `;
      });

      expect((await edit)?.status).toBe(200);
    });
  });

  describe('archived category', () => {
    it('still allows edits that keep the category', async () => {
      const archived = await prisma.category.create({
        data: { name: 'Archived', householdId: household.id },
      });
      const created = await expenses.create({
        month: january,
        date: `${january}-10`,
        amount: 10,
        categoryId: archived.id,
      });
      const other = await expenses.create({ month: january, date: `${january}-10`, amount: 10 });
      await prisma.category.update({
        where: { id: archived.id },
        data: { archivedAt: new Date() },
      });

      const kept = await expenses.update(created.id, { amount: 20, categoryId: archived.id });
      expect(kept.status).toBe(200);
      expect(kept.body.amountOriginal).toBe('20.00');

      const moved = await expenses.update(other.id, { categoryId: archived.id });
      expect(moved.status).toBe(400);
    });
  });

  describe('type changes', () => {
    it('refuses to turn a recurring expense into installments', async () => {
      const created = await expenses.create({
        month: january,
        date: `${january}-10`,
        amount: 10,
        ...recurring,
      });

      const response = await expenses.update(created.id, {
        installment: {
          enabled: true,
          count: 3,
          entryMode: 'perInstallment',
          perInstallmentAmount: 10,
        },
      });

      expect(response.status).toBe(400);
      const [row] = await expenses.list(january);
      expect(row.installment).toBeNull();
      expect(row.fixed.enabled).toBe(true);
    });

    it('refuses to switch recurrence on or off instead of ignoring the request', async () => {
      const oneTime = await expenses.create({ month: january, date: `${january}-10`, amount: 10 });
      const fixed = await expenses.create({
        month: january,
        date: `${january}-11`,
        amount: 10,
        ...recurring,
      });

      expect((await expenses.update(oneTime.id, { fixed: { enabled: true } })).status).toBe(400);
      expect((await expenses.update(fixed.id, { fixed: { enabled: false } })).status).toBe(400);
      expect(
        (await expenses.update(fixed.id, { amount: 11, fixed: { enabled: true } })).status,
      ).toBe(200);
    });
  });

  it('answers unexpected failures without exposing internals', async () => {
    const created = await expenses.create({ month: january, date: `${january}-10`, amount: 10 });
    failNextTransaction('Invalid `prisma.expense.update()` invocation in /srv/app/src/app.ts:1');

    const response = await expenses.update(created.id, { description: 'Renamed' });

    expect(response.status).toBe(500);
    expect(response.body).toEqual({ error: 'Internal server error.' });
  });
});
