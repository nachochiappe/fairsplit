import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { prisma } from '@fairsplit/db';
import { MAX_DESCRIPTION_LENGTH } from '@fairsplit/shared';
import { createApp } from '../src/app';
import { issueSessionToken } from '../src/lib/session';

const app = createApp();
const month = '2099-07';
let testUserId = '';
let testCategoryId = '';
let householdId = '';
let sessionToken = '';

describe('expenses pagination', () => {
  beforeAll(async () => {
    const suffix = Date.now().toString(36);
    const household = await prisma.household.create({
      data: { name: `Pagination HH ${suffix}` },
    });
    householdId = household.id;
    const user = await prisma.user.create({
      data: {
        name: `Pagination Test ${suffix}`,
        householdId,
        onboardingHouseholdDecisionAt: new Date(),
      },
    });
    testUserId = user.id;
    sessionToken = issueSessionToken(
      {
        id: user.id,
        householdId: user.householdId,
        email: user.email,
        authUserId: user.authUserId,
        onboardingHouseholdDecisionAt: user.onboardingHouseholdDecisionAt,
      },
      process.env.FAIRSPLIT_SESSION_SECRET!,
    );

    const category = await prisma.category.create({
      data: { name: `Pagination Category ${Date.now().toString(36)}`, householdId },
    });
    testCategoryId = category.id;
  });

  beforeEach(async () => {
    if (!testUserId) {
      return;
    }

    await prisma.expense.deleteMany({
      where: { paidByUserId: testUserId, month },
    });
  });

  afterAll(async () => {
    if (testUserId) {
      await prisma.expense.deleteMany({ where: { paidByUserId: testUserId } });
      await prisma.user.delete({ where: { id: testUserId } });
    }
    if (testCategoryId) {
      await prisma.category.delete({ where: { id: testCategoryId } });
    }
    if (householdId) {
      await prisma.household.deleteMany({ where: { id: householdId } });
    }
    await prisma.$disconnect();
  });

  it('returns paginated expenses with next cursor metadata', async () => {
    const dates = [`${month}-01`, `${month}-02`, `${month}-03`];

    for (const [index, date] of dates.entries()) {
      const response = await request(app).post('/api/expenses').set('x-fairsplit-session', sessionToken).send({
        month,
        date,
        description: `Expense ${index + 1}`,
        categoryId: testCategoryId,
        amount: 100 + index,
        paidByUserId: testUserId,
      });
      expect(response.status).toBe(201);
    }

    const firstPage = await request(app).get('/api/expenses').set('x-fairsplit-session', sessionToken).query({
      month,
      limit: 2,
      sortBy: 'date',
      sortDir: 'asc',
    });

    expect(firstPage.status).toBe(200);
    expect(firstPage.body.expenses).toHaveLength(2);
    expect(firstPage.body.pagination).toEqual(
      expect.objectContaining({
        limit: 2,
        hasMore: true,
        totalCount: 3,
      }),
    );
    expect(firstPage.body.pagination.nextCursor).toEqual(expect.any(String));

    const secondPage = await request(app).get('/api/expenses').set('x-fairsplit-session', sessionToken).query({
      month,
      limit: 2,
      cursor: firstPage.body.pagination.nextCursor,
      sortBy: 'date',
      sortDir: 'asc',
    });

    expect(secondPage.status).toBe(200);
    expect(secondPage.body.expenses).toHaveLength(1);
    expect(secondPage.body.pagination).toEqual(
      expect.objectContaining({
        limit: 2,
        hasMore: false,
        totalCount: 3,
        nextCursor: null,
      }),
    );
  });

  describe('when the last row of a page changes before the next one is loaded', () => {
    const send = (method: 'get' | 'put' | 'delete', path: string) =>
      request(app)[method](path).set('x-fairsplit-session', sessionToken);
    const list = async (query: object, expectedStatus = 200) => {
      const response = await send('get', '/api/expenses').query({ month, limit: 3, ...query });
      expect(response.status, JSON.stringify(response.body)).toBe(expectedStatus);
      return response.body;
    };
    const names = (body: { expenses: Array<{ description: string }> }) =>
      body.expenses.map((expense) => expense.description);

    /** Eight rows with ties in every column, so that the order depends on all of them. */
    const createRows = async () => {
      const second = await prisma.user.create({ data: { name: 'Pagination Zoe', householdId } });
      const otherCategory = await prisma.category.create({
        data: { name: 'Zebra', householdId },
      });
      await prisma.expense.createMany({
        data: Array.from({ length: 8 }, (_, index) => ({
          month,
          date: new Date(`${month}-0${1 + (index % 3)}T12:00:00.000Z`),
          description: `Same ${index % 2}`,
          categoryId: index % 4 === 0 ? otherCategory.id : testCategoryId,
          amountOriginal: 10 + (index % 2),
          amountArs: 10 + (index % 2),
          paidByUserId: index % 3 === 0 ? second.id : testUserId,
          householdId,
        })),
      });
      return async () => {
        await prisma.expense.deleteMany({ where: { householdId } });
        await prisma.user.delete({ where: { id: second.id } });
        await prisma.category.delete({ where: { id: otherCategory.id } });
      };
    };

    it.each(
      ['date', 'description', 'category', 'amountArs', 'paidBy'].flatMap((sortBy) => [
        [sortBy, 'asc'],
        [sortBy, 'desc'],
      ]),
    )('neither skips nor repeats rows after a deletion, by %s %s', async (sortBy, sortDir) => {
      const cleanUp = await createRows();
      try {
        const ids = (body: { expenses: Array<{ id: string }> }) =>
          body.expenses.map((expense) => expense.id);
        const all = ids(await list({ sortBy, sortDir, limit: 50 }));

        const seen: string[] = [];
        let cursor: string | undefined;
        do {
          const page = await list({ sortBy, sortDir, cursor });
          seen.push(...ids(page));
          cursor = page.pagination.nextCursor ?? undefined;
          await send('delete', `/api/expenses/${seen.at(-1)}`).send({});
        } while (cursor);

        expect(seen).toEqual(all);
      } finally {
        await cleanUp();
      }
    });

    it('continues from where the page ended when that row moves elsewhere', async () => {
      const row = (day: number) => ({
        month,
        date: new Date(`${month}-0${day}T12:00:00.000Z`),
        description: `Day ${day}`,
        categoryId: testCategoryId,
        amountOriginal: 10,
        amountArs: 10,
        paidByUserId: testUserId,
        householdId,
      });
      await prisma.expense.createMany({ data: [2, 3, 4, 5, 6, 7].map(row) });
      const first = await list({});
      expect(names(first)).toEqual(['Day 7', 'Day 6', 'Day 5']);

      await send('put', `/api/expenses/${first.expenses[2].id}`).send({ date: `${month}-01` });

      const second = await list({ cursor: first.pagination.nextCursor });
      expect(names(second)).toEqual(['Day 4', 'Day 3', 'Day 2']);
      const third = await list({ cursor: second.pagination.nextCursor });
      expect(names(third)).toEqual(['Day 5']);
    });

    it('still accepts the id of a row, which earlier versions handed out', async () => {
      const cleanUp = await createRows();
      try {
        const first = await list({});
        const second = await list({ cursor: first.expenses[2].id });
        expect(second).toEqual(await list({ cursor: first.pagination.nextCursor }));
        await list({ cursor: 'missing' }, 400);
      } finally {
        await cleanUp();
      }
    });

    it('refuses a cursor that is damaged or belongs to another order', async () => {
      const cleanUp = await createRows();
      try {
        const { nextCursor } = (await list({})).pagination;
        await list({ cursor: nextCursor, sortBy: 'amountArs' }, 400);
        await list({ cursor: nextCursor.slice(0, -6) }, 400);
      } finally {
        await cleanUp();
      }
    });

    describe('refuses a made-up cursor with', () => {
      const valid = { value: 'Rent', date: `${month}-10T12:00:00.000Z`, id: 'some-id' };
      const nul = '\\u0000';
      const loneSurrogate = '\\ud800';
      it.each([
        ['a value that is not a date', 'date', { value: 'yesterday' }],
        ['a day that does not exist', 'date', { value: '2099-02-30T12:00:00.000Z' }],
        ['a month that does not exist', 'description', { date: '2099-13-01T12:00:00.000Z' }],
        ['a huge year', 'description', { date: '+275760-01-01T12:00:00.000Z' }],
        ['a NUL in the value', 'description', { value: `a${nul}` }],
        ['a NUL in the id', 'description', { id: `a${nul}` }],
        ['half a character in the value', 'category', { value: `a${loneSurrogate}` }],
        ['half a character in the id', 'paidBy', { id: loneSurrogate }],
        ['an amount that is no number', 'amountArs', { value: 'NaN' }],
        ['a huge amount', 'amountArs', { value: `${'9'.repeat(400)}.00` }],
        ['a number for a text', 'description', { value: 5 }],
        ['no id', 'description', { id: undefined }],
      ])('%s', async (_label, sortBy, change) => {
        const text = JSON.stringify({ ...valid, ...change, order: `${sortBy} asc` });
        // Escaped by hand above, because the escape is what reaches the server.
        const encoded = Buffer.from(text.replaceAll('\\\\u', '\\u')).toString('base64url');
        await list({ sortBy, sortDir: 'asc', cursor: `after_${encoded}` }, 400);
      });

      it.each(['null', '[]', '5', '"text"', '{', ''])('the content %j', async (content) => {
        await list({ cursor: `after_${Buffer.from(content).toString('base64url')}` }, 400);
      });

      it('a NUL in a plain id', async () => {
        await list({ cursor: 'a\u0000' }, 400);
        await list({ cursor: 'after_\u0000' }, 400);
      });
    });

    it('accepts every kind of value that expenses can have', async () => {
      const rows = [
        ['0001-01-01', '-5.10'],
        ['9999-12-31', '999999999999.99'],
        [`${month}-10`, '0'],
      ];
      await prisma.expense.createMany({
        data: rows.map(([day, amount]) => ({
          month,
          date: new Date(`${day}T12:00:00.000Z`),
          description: '\\ "\u{1f600}" \n',
          categoryId: testCategoryId,
          amountOriginal: amount,
          amountArs: amount,
          paidByUserId: testUserId,
          householdId,
        })),
      });
      for (const sortBy of ['date', 'description', 'category', 'amountArs', 'paidBy']) {
        const seen: string[] = [];
        let cursor: string | undefined;
        do {
          const page = await list({ sortBy, sortDir: 'asc', limit: 1, cursor });
          seen.push(page.expenses[0].id);
          cursor = page.pagination.nextCursor ?? undefined;
        } while (cursor);
        expect(new Set(seen).size, sortBy).toBe(3);
        expect(seen).toHaveLength(3);
      }
    });

    it('continues after the longest description there can be', async () => {
      const description = '\u0001'.repeat(MAX_DESCRIPTION_LENGTH);
      await prisma.expense.createMany({
        data: Array.from({ length: 4 }, () => ({
          month,
          date: new Date(`${month}-10T12:00:00.000Z`),
          description,
          categoryId: testCategoryId,
          amountOriginal: 10,
          amountArs: 10,
          paidByUserId: testUserId,
          householdId,
        })),
      });

      const first = await list({ sortBy: 'description', sortDir: 'asc' });
      const { nextCursor } = first.pagination;
      const second = await list({ sortBy: 'description', sortDir: 'asc', cursor: nextCursor });

      const ids = [...first.expenses, ...second.expenses].map((row: { id: string }) => row.id);
      expect(new Set(ids).size).toBe(4);
      expect(ids).toHaveLength(4);
      await list({ sortBy: 'description', sortDir: 'asc', cursor: nextCursor.padEnd(9999, 'A') }, 400);
    });

    it('stays within the household', async () => {
      const cleanUp = await createRows();
      const other = await prisma.household.create({ data: { name: 'Pagination other' } });
      try {
        const user = await prisma.user.create({
          data: { name: 'Other', householdId: other.id, onboardingHouseholdDecisionAt: new Date() },
        });
        const token = issueSessionToken(user, process.env.FAIRSPLIT_SESSION_SECRET!);
        const { nextCursor } = (await list({})).pagination;

        const response = await request(app)
          .get('/api/expenses')
          .set('x-fairsplit-session', token)
          .query({ month, limit: 3, cursor: nextCursor });

        expect(response.body.expenses ?? []).toEqual([]);
      } finally {
        await prisma.user.deleteMany({ where: { householdId: other.id } });
        await prisma.household.delete({ where: { id: other.id } });
        await cleanUp();
      }
    });
  });

  it('rejects cursor when limit is missing', async () => {
    const response = await request(app).get('/api/expenses').set('x-fairsplit-session', sessionToken).query({
      month,
      cursor: 'invalid-cursor',
    });

    expect(response.status).toBe(400);
  });
});
