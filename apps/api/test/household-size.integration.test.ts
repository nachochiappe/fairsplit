import request from 'supertest';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { prisma } from '@fairsplit/db';
import { createApp } from '../src/app';
import { createTestHousehold, type TestHousehold } from './helpers/household';

const app = createApp();
const month = '2095-01';

let household: TestHousehold;
let ana: string;
let beto: string;
let caro: string;

const session = () => household.members[0].token;
const getSettlement = async () => {
  const response = await request(app)
    .get('/api/settlement')
    .set('x-fairsplit-session', session())
    .query({ month });
  expect(response.status).toBe(200);
  return response.body;
};
const getMissing = async () => {
  const response = await request(app)
    .get('/api/household/split-policy')
    .set('x-fairsplit-session', session());
  expect(response.status).toBe(200);
  return missingIn(response.body);
};
const missingIn = (policy: { shares: Array<{ userId: string; percentageMissing: boolean }> }) =>
  policy.shares.filter((share) => share.percentageMissing).map((share) => share.userId);
const savePolicy = (body: object) =>
  request(app).put('/api/household/split-policy').set('x-fairsplit-session', session()).send(body);

async function pay(paidByUserId: string, amount: string) {
  await prisma.expense.create({
    data: {
      month,
      date: new Date(`${month}-10T12:00:00.000Z`),
      description: 'Groceries',
      categoryId: household.categoryId,
      householdId: household.id,
      paidByUserId,
      amountOriginal: amount,
      amountArs: amount,
      currencyCode: 'ARS',
      fxRateUsed: '1',
    },
  });
}

describe('household of three', () => {
  beforeAll(async () => {
    household = await createTestHousehold('household-size', ['Ana', 'Beto', 'Caro']);
    [ana, beto, caro] = household.members.map((member) => member.id);
  });

  afterEach(async () => {
    await household.clearTransactions();
    await prisma.householdSplitShare.deleteMany({ where: { householdId: household.id } });
    await prisma.household.update({
      where: { id: household.id },
      data: { splitMethod: 'income' },
    });
  });

  afterAll(async () => {
    await household.remove();
    await prisma.$disconnect();
  });

  it('lets two members save the split at the same time', async () => {
    const policy = (first: number, second: number, third: number) => ({
      method: 'custom',
      shares: [
        { userId: ana, percentage: first },
        { userId: beto, percentage: second },
        { userId: caro, percentage: third },
      ],
    });
    for (let round = 0; round < 10; round += 1) {
      const responses = await Promise.all([
        savePolicy(policy(50, 30, 20)),
        savePolicy(policy(20, 30, 50)),
      ]);
      expect(responses.map((response) => response.status)).toEqual([200, 200]);
    }
    const stored = await prisma.householdSplitShare.findMany({
      where: { householdId: household.id },
    });
    expect(stored.map((share) => Number(share.percentage)).sort()).toEqual([20, 30, 50]);
  });

  it('returns every transfer, and the first one also on its own', async () => {
    for (const member of household.members) {
      await prisma.monthlyIncome.create({
        data: {
          month,
          userId: member.id,
          householdId: household.id,
          description: 'Salary',
          amount: '1000',
          amountOriginal: '1000',
          currencyCode: 'ARS',
          fxRateUsed: '1',
        },
      });
    }
    await pay(ana, '100');

    const settlement = await getSettlement();

    expect(settlement.fairShareByUser).toEqual({
      [ana]: '33.34',
      [beto]: '33.33',
      [caro]: '33.33',
    });
    expect(settlement.transfers).toEqual([
      { fromUserId: beto, toUserId: ana, amount: '33.33' },
      { fromUserId: caro, toUserId: ana, amount: '33.33' },
    ]);
    expect(settlement.transfer).toEqual(settlement.transfers[0]);
    expect(settlement.userIdsWithoutPercentage).toEqual([]);
  });

  it('says who has no percentage in a custom split, until one is saved', async () => {
    await prisma.householdSplitShare.createMany({
      data: [ana, beto].map((userId) => ({ householdId: household.id, userId, percentage: '50' })),
    });
    // The saved percentages are only in use once the method is custom.
    expect(await getMissing()).toEqual([caro]);
    await prisma.household.update({
      where: { id: household.id },
      data: { splitMethod: 'custom' },
    });
    await pay(ana, '100');

    const before = await getSettlement();
    expect(before.userIdsWithoutPercentage).toEqual([caro]);
    expect(before.fairShareByUser).toEqual({ [ana]: '50.00', [beto]: '50.00', [caro]: '0.00' });
    expect(await getMissing()).toEqual([caro]);

    // Zero on purpose is an answer.
    const saved = await savePolicy({
      method: 'custom',
      shares: [
        { userId: ana, percentage: 50 },
        { userId: beto, percentage: 50 },
        { userId: caro, percentage: 0 },
      ],
    });
    expect(saved.status).toBe(200);
    expect(missingIn(saved.body)).toEqual([]);
    expect(await getMissing()).toEqual([]);
    expect((await getSettlement()).userIdsWithoutPercentage).toEqual([]);
  });

  it('does not report the suggested percentages of a split that was never customised', async () => {
    expect(await getMissing()).toEqual([]);
    const saved = await savePolicy({ method: 'income', shares: [] });
    expect(saved.status).toBe(200);
    expect(missingIn(saved.body)).toEqual([]);
  });
});
