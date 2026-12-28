import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { prisma, type Prisma } from '@fairsplit/db';
import { createApp } from '../src/app';
import {
  createExpenseClient,
  createTestHousehold,
  failNextTransaction,
  someoneWaitsFor,
  type TestHousehold,
} from './helpers/household';

const march = '2098-03';
const may = '2098-05';
const june = '2098-06';

let household: TestHousehold;
let expenses: ReturnType<typeof createExpenseClient>;

const createRent = () =>
  expenses.create({
    month: may,
    date: `${may}-10`,
    description: 'Rent',
    amount: 100,
    fixed: { enabled: true },
  });

/** Makes the database refuse expenses with this description while `run` is under way. */
async function rejectingExpenses(description: string, run: () => Promise<void>) {
  await prisma.$executeRawUnsafe(`
    CREATE FUNCTION reject_test_expense() RETURNS trigger AS $$
    BEGIN
      IF NEW."description" = '${description}' THEN RAISE EXCEPTION 'rejected'; END IF;
      RETURN NEW;
    END $$ LANGUAGE plpgsql
  `);
  try {
    await prisma.$executeRawUnsafe(`
      CREATE TRIGGER reject_test_expense BEFORE INSERT ON "Expense"
      FOR EACH ROW EXECUTE FUNCTION reject_test_expense()
    `);
    await run();
  } finally {
    await prisma.$executeRawUnsafe('DROP FUNCTION reject_test_expense() CASCADE');
  }
}

describe('recurring expense generation', () => {
  beforeAll(async () => {
    household = await createTestHousehold('recurring-generation');
    expenses = createExpenseClient(createApp(), household);
  });

  beforeEach(() => household.clearTransactions());

  afterAll(async () => {
    await household.remove();
    await prisma.$disconnect();
  });

  it('does not start earlier once the only occurrence has been deleted', async () => {
    const rent = await createRent();
    expect((await expenses.remove(rent.id, { applyScope: 'single' })).status).toBe(204);

    expect(await expenses.open(march)).toEqual([]);
    expect(await expenses.open(may)).toEqual([]);
    expect(await expenses.open(june)).toHaveLength(1);
  });

  it('generates one row and no warnings under concurrent requests', async () => {
    await createRent();

    for (let monthNumber = 6; monthNumber <= 12; monthNumber += 1) {
      const month = `2098-${String(monthNumber).padStart(2, '0')}`;
      const warnings = await Promise.all([1, 2, 3, 4].map(() => expenses.materialize(month)));
      expect(warnings.flat()).toEqual([]);
      expect(await expenses.list(month)).toHaveLength(1);
    }
  });

  it('reports a failed generation without exposing internals', async () => {
    await createRent();
    failNextTransaction(
      'Invalid `prisma.expense.createMany()` invocation in /srv/app/src/app.ts:1',
    );

    expect(await expenses.materialize(june)).toEqual([
      'Recurring expense "Rent" could not be generated.',
    ]);
  });

  describe('while the expense is being changed', () => {
    /** Opens June while `change` is under way and has not been committed yet. */
    const openJuneDuring = async (
      templateId: string,
      change: (tx: Prisma.TransactionClient) => Promise<unknown>,
    ) => {
      let opened: Promise<string[]> | undefined;
      await prisma.$transaction(async (tx) => {
        await tx.expenseTemplate.update({ where: { id: templateId }, data: { dayOfMonth: 10 } });
        opened = expenses.materialize(june);
        await someoneWaitsFor(tx);
        await change(tx);
      });
      expect(await opened).toEqual([]);
      return expenses.list(june);
    };

    it('writes the new values', async () => {
      const { templateId } = (await createRent()).fixed;

      const rows = await openJuneDuring(templateId, (tx) =>
        tx.expenseTemplate.update({ where: { id: templateId }, data: { amountOriginal: '150' } }),
      );

      expect(rows.map((row: { amountOriginal: string }) => row.amountOriginal)).toEqual(['150.00']);
    });

    it('writes nothing once it has ended', async () => {
      const { templateId } = (await createRent()).fixed;

      const rows = await openJuneDuring(templateId, (tx) =>
        tx.expenseTemplate.update({ where: { id: templateId }, data: { isActive: false } }),
      );

      expect(rows).toEqual([]);
    });

    it('writes nothing in a month that is skipped by then', async () => {
      const { templateId } = (await createRent()).fixed;

      const rows = await openJuneDuring(templateId, (tx) =>
        tx.recurringExpenseSkipMonth.create({ data: { templateId, month: june } }),
      );

      expect(rows).toEqual([]);
    });

    it('does not wait in a month that is already generated', async () => {
      const { templateId } = (await createRent()).fixed;
      await expenses.materialize(june);

      await prisma.$transaction(async (tx) => {
        await tx.expenseTemplate.update({ where: { id: templateId }, data: { dayOfMonth: 11 } });
        expect(await expenses.materialize(june)).toEqual([]);
      });
    });

    it('never leaves an old value or an ended expense behind', async () => {
      for (let round = 1; round <= 15; round += 1) {
        await household.clearTransactions();
        const { id } = await createRent();
        await Promise.all([
          expenses.materialize(june),
          expenses.update(id, { amount: 200, applyToFuture: true }),
        ]);
        expect((await expenses.list(june))[0].amountOriginal).toBe('200.00');

        await expenses.materialize('2098-07');
        await Promise.all([
          expenses.materialize('2098-08'),
          expenses.remove(id, { applyScope: 'future' }),
        ]);
        expect(await expenses.list('2098-08')).toEqual([]);
      }
    });
  });

  describe('with several recurring expenses', () => {
    /** Stored last to first, the opposite of the order they are locked in. */
    const createTemplates = async (names = ['c', 'b', 'a']) => {
      const ids: string[] = [];
      for (const name of names) {
        const { id } = await prisma.expenseTemplate.create({
          data: {
            id: `${household.id}-${name}`,
            description: name,
            categoryId: household.categoryId,
            amountOriginal: 100,
            amountArs: 100,
            fxRate: 1,
            dayOfMonth: 10,
            householdId: household.id,
            paidByUserId: household.members[0].id,
          },
        });
        ids.unshift(id);
      }
      return ids;
    };
    const lock = (tx: Prisma.TransactionClient, id: string) =>
      tx.$queryRaw`SELECT "id" FROM "ExpenseTemplate" WHERE "id" = ${id} FOR NO KEY UPDATE NOWAIT`;

    it('writes them together, after taking turns in a fixed order', async () => {
      const ids = await createTemplates();

      let opened: Promise<string[]> | undefined;
      await prisma.$transaction(async (tx) => {
        await lock(tx, ids[0]);
        opened = expenses.materialize(june);
        await someoneWaitsFor(tx);
        // Fails right away if the waiting request already holds a later one.
        await lock(tx, ids[1]);
        await lock(tx, ids[2]);
        expect(await expenses.list(june)).toEqual([]);
      });

      expect(await opened).toEqual([]);
      expect(await expenses.list(june)).toHaveLength(3);
    });

    it('writes none before all of them can be written', async () => {
      const ids = await createTemplates();

      let opened: Promise<string[]> | undefined;
      await prisma.$transaction(async (tx) => {
        await lock(tx, ids[2]);
        opened = expenses.materialize(june);
        await someoneWaitsFor(tx);
        expect(await expenses.list(june)).toEqual([]);
      });

      expect(await opened).toEqual([]);
      expect(await expenses.list(june)).toHaveLength(3);
    });

    it('archives their category in the same order', async () => {
      const ids = await createTemplates();
      const [category, replacement] = await Promise.all(
        ['Old', 'New'].map((name) =>
          prisma.category.create({ data: { name, householdId: household.id } }),
        ),
      );
      await prisma.expenseTemplate.updateMany({
        where: { id: { in: ids } },
        data: { categoryId: category.id },
      });

      let archive: Promise<number> | undefined;
      await prisma.$transaction(async (tx) => {
        await lock(tx, ids[0]);
        archive = expenses
          .archiveCategory(category.id, replacement.id)
          .then((response) => response.status);
        await someoneWaitsFor(tx);
        await lock(tx, ids[2]);
      });

      expect(await archive).toBe(204);
      const templates = await prisma.expenseTemplate.findMany({ where: { id: { in: ids } } });
      expect(templates.map((template) => template.categoryId)).toEqual(
        ids.map(() => replacement.id),
      );
    });

    it('writes the others when one of them cannot be written', async () => {
      await createTemplates(['c', `rejected-${household.id}`, 'a']);
      await rejectingExpenses(`rejected-${household.id}`, async () => {
        expect(await expenses.materialize(june)).toEqual([
          `Recurring expense "rejected-${household.id}" could not be generated.`,
        ]);
        const rows: Array<{ description: string }> = await expenses.list(june);
        expect(rows.map((row) => row.description).sort()).toEqual(['a', 'c']);
      });
    });
  });

  it('leaves no template behind when the first expense cannot be written', async () => {
    const description = `rejected-${household.id}`;
    await rejectingExpenses(description, async () => {
      const response = await expenses.tryCreate({
        month: may,
        date: `${may}-10`,
        description,
        amount: 100,
        fixed: { enabled: true },
      });

      expect(response.status).toBe(500);
      expect(await prisma.expenseTemplate.count({ where: { householdId: household.id } })).toBe(0);
    });
  });
});
