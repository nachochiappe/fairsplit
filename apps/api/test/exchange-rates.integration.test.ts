import request from 'supertest';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { prisma } from '@fairsplit/db';
import { createApp } from '../src/app';
import { createTestHousehold, type TestHousehold } from './helpers/household';

const app = createApp();
const months = Array.from(
  { length: 12 },
  (_, index) => `2043-${String(index + 1).padStart(2, '0')}`,
);
let household: TestHousehold;

const put = (path: string, memberIndex: number, body: object) =>
  request(app)
    .put(path)
    .set('x-fairsplit-session', household.members[memberIndex].token)
    .send(body);

describe('first exchange rate of a month', () => {
  beforeAll(async () => {
    household = await createTestHousehold('exchange-rates', ['Ana', 'Beto']);
  });
  afterEach(() => household.clearTransactions());
  afterAll(async () => {
    await household.remove();
    await prisma.$disconnect();
  });

  it('is saved once when both members save foreign incomes at the same time', async () => {
    for (const month of months) {
      const responses = await Promise.all(
        household.members.map((member, index) =>
          put('/api/incomes', index, {
            month,
            userId: member.id,
            entries: [{ description: 'Salary', amount: 100, currencyCode: 'USD', fxRate: 1000 }],
          }),
        ),
      );
      expect(responses.map((response) => response.status)).toEqual([200, 200]);
    }

    const where = { householdId: household.id };
    expect(await prisma.monthlyIncome.count({ where })).toBe(months.length * 2);
    expect(await prisma.monthlyExchangeRate.count({ where })).toBe(months.length);
  });

  it('is saved once when both members add a foreign income at the same time', async () => {
    for (const month of months) {
      const responses = await Promise.all(
        household.members.map((member) =>
          request(app).post('/api/incomes').set('x-fairsplit-session', member.token).send({
            month,
            userId: member.id,
            description: 'Salary',
            amount: 100,
            currencyCode: 'USD',
            fxRate: 1000,
          }),
        ),
      );
      expect(responses.map((response) => response.status)).toEqual([201, 201]);
    }
    expect(await prisma.monthlyExchangeRate.count({ where: { householdId: household.id } })).toBe(
      months.length,
    );
  });

  it('is not replaced by the rate typed with an income', async () => {
    await household.setRate(months[0], '1200');
    const response = await put('/api/incomes', 0, {
      month: months[0],
      userId: household.members[0].id,
      entries: [{ description: 'Salary', amount: 100, currencyCode: 'USD', fxRate: 1000 }],
    });

    expect(response.status).toBe(200);
    const rate = await prisma.monthlyExchangeRate.findFirstOrThrow({
      where: { householdId: household.id },
    });
    expect(rate.rateToArs.toFixed(6)).toBe('1200.000000');
  });

  it('is saved once when both members set it at the same time', async () => {
    for (const month of months) {
      const responses = await Promise.all(
        [1000, 1100].map((rateToArs, index) =>
          put('/api/exchange-rates', index, { month, currencyCode: 'USD', rateToArs }),
        ),
      );
      expect(responses.map((response) => response.status)).toEqual([200, 200]);
    }
    expect(await prisma.monthlyExchangeRate.count({ where: { householdId: household.id } })).toBe(
      months.length,
    );
  });
});
