import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { prisma } from '@fairsplit/db';
import { createApp } from '../src/app';
import {
  createExpenseClient,
  createTestHousehold,
  someoneWaitsFor,
  type TestHousehold,
} from './helpers/household';

const month = '2096-01';
const expense = { month, date: `${month}-10`, amount: 10 };
const kinds = {
  'one-time': expense,
  recurring: { ...expense, fixed: { enabled: true } },
  installment: {
    ...expense,
    amount: undefined,
    installment: { enabled: true, count: 3, entryMode: 'perInstallment', perInstallmentAmount: 10 },
  },
};
const cases = Object.entries(kinds).flatMap(([kind, body]) =>
  (['single', 'future', 'all'] as const).map((applyScope) => ({ kind, applyScope, body })),
);

let household: TestHousehold;
let expenses: ReturnType<typeof createExpenseClient>;

describe('deleting an expense twice', () => {
  beforeAll(async () => {
    household = await createTestHousehold('expense-deletes');
    expenses = createExpenseClient(createApp(), household);
  });

  beforeEach(() => household.clearTransactions());

  afterAll(async () => {
    await household.remove();
    await prisma.$disconnect();
  });

  it.each(cases)(
    'answers 404 to the second of two at once ($kind, $applyScope)',
    async ({ applyScope, body }) => {
      const { id } = await expenses.create(body);

      let pending: Array<PromiseLike<{ status: number }>> = [];
      await prisma.$transaction(async (tx) => {
        const where = { householdId: household.id };
        // Both have found the expense by the time they wait here.
        await tx.expenseTemplate.updateMany({ where, data: { isActive: true } });
        await tx.expense.updateMany({ where, data: { description: 'Held' } });
        pending = [1, 2].map(() => Promise.resolve(expenses.remove(id, { applyScope })));
        await someoneWaitsFor(tx, 2);
      });

      const responses = await Promise.all(pending);
      expect(responses.map((response) => response.status).sort()).toEqual([204, 404]);
      expect(await prisma.expense.count({ where: { id } })).toBe(0);
    },
  );
});
