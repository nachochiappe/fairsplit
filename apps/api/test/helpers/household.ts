import type { Express } from 'express';
import request from 'supertest';
import { expect, vi } from 'vitest';
import { prisma, type Prisma } from '@fairsplit/db';
import { issueSessionToken } from '../../src/lib/session';

export interface TestMember {
  id: string;
  token: string;
}

/** A household of its own per suite, so suites can share the test database. */
export async function createTestHousehold(label: string, memberNames: string[] = ['Ana']) {
  const suffix = `${label}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  const household = await prisma.household.create({ data: { name: suffix } });
  const members: TestMember[] = [];
  for (const name of memberNames) {
    const user = await prisma.user.create({
      data: { name, householdId: household.id, onboardingHouseholdDecisionAt: new Date() },
    });
    members.push({
      id: user.id,
      token: issueSessionToken(user, process.env.FAIRSPLIT_SESSION_SECRET!),
    });
  }
  const category = await prisma.category.create({
    data: { name: 'General', householdId: household.id },
  });

  const clearTransactions = async () => {
    const where = { householdId: household.id };
    await prisma.expense.deleteMany({ where });
    await prisma.expenseTemplate.deleteMany({ where });
    await prisma.monthlyIncome.deleteMany({ where });
    await prisma.monthlyExchangeRate.deleteMany({ where });
  };

  return {
    id: household.id,
    categoryId: category.id,
    members,
    clearTransactions,
    setRate: (month: string, rateToArs: string, currencyCode = 'USD') =>
      prisma.monthlyExchangeRate.upsert({
        where: {
          householdId_month_currencyCode: { householdId: household.id, month, currencyCode },
        },
        update: { rateToArs },
        create: { householdId: household.id, month, currencyCode, rateToArs },
      }),
    remove: async () => {
      await clearTransactions();
      const where = { householdId: household.id };
      await prisma.category.deleteMany({ where });
      await prisma.superCategory.deleteMany({ where });
      await prisma.user.deleteMany({ where });
      await prisma.household.delete({ where: { id: household.id } });
    },
  };
}

/** Resolves once at least `count` other connections wait for this transaction, or for each other behind it. */
export const someoneWaitsFor = (tx: Prisma.TransactionClient, count = 1) =>
  vi.waitFor(
    async () => {
      const [{ waiting }] = await tx.$queryRaw<Array<{ waiting: number }>>`
        WITH RECURSIVE queue(pid) AS (
          SELECT pg_backend_pid()
          UNION
          SELECT lock.pid FROM pg_locks lock
          JOIN queue ON queue.pid = ANY (pg_blocking_pids(lock.pid))
          WHERE NOT lock.granted
        )
        SELECT count(*)::int - 1 AS waiting FROM queue
      `;
      // Test files run in parallel, and one of them may be waiting here as well.
      expect(waiting).toBeGreaterThanOrEqual(count);
    },
    { timeout: 3000 },
  );

/** Not a spy: restoring one on the Prisma client removes the method instead. */
export function failNextTransaction(message: string) {
  const { $transaction } = prisma;
  prisma.$transaction = (() => {
    prisma.$transaction = $transaction;
    return Promise.reject(new Error(message));
  }) as typeof $transaction;
}

export type TestHousehold = Awaited<ReturnType<typeof createTestHousehold>>;

/** Expense requests as one household member would make them. */
export function createExpenseClient(app: Express, household: TestHousehold) {
  const { id: userId, token } = household.members[0];
  const send = (method: 'post' | 'put' | 'delete', path: string, body: object) =>
    request(app)[method](path).set('x-fairsplit-session', token).send(body);

  const list = async (month: string) => {
    const response = await request(app)
      .get('/api/expenses')
      .set('x-fairsplit-session', token)
      .query({ month });
    expect(response.status).toBe(200);
    return response.body.expenses;
  };
  const materialize = async (month: string): Promise<string[]> => {
    const response = await send('post', '/api/expenses/materialize', { month });
    expect(response.status).toBe(200);
    return response.body.warnings;
  };

  return {
    tryCreate: (body: object) =>
      send('post', '/api/expenses', {
        description: 'Expense',
        categoryId: household.categoryId,
        paidByUserId: userId,
        ...body,
      }),
    async create(body: object) {
      const response = await this.tryCreate(body);
      expect(response.status, JSON.stringify(response.body)).toBe(201);
      return response.body;
    },
    update: (id: string, body: object) => send('put', `/api/expenses/${id}`, body),
    remove: (id: string, body: object = {}) => send('delete', `/api/expenses/${id}`, body),
    archiveCategory: (id: string, replacementCategoryId: string) =>
      send('post', `/api/categories/${id}/archive`, { replacementCategoryId }),
    list,
    materialize,
    /** What a user sees after opening the month. */
    async open(month: string) {
      await materialize(month);
      return list(month);
    },
  };
}
