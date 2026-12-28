import { addMonths } from '@fairsplit/shared';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { prisma, type Prisma } from '@fairsplit/db';
import { createApp } from '../src/app';
import { computeArsAmount } from '../src/lib/money';
import {
  createExpenseClient,
  createTestHousehold,
  someoneWaitsFor,
  type TestHousehold,
} from './helpers/household';

const app = createApp();
const usd = { currencyCode: 'USD' };
/** The month of an installment, or of a rate. */
const month = (number: number) => addMonths('2097-01', number - 1);

let household: TestHousehold;
let otherHousehold: TestHousehold;
let expenses: ReturnType<typeof createExpenseClient>;

const send = (method: 'post' | 'put', path: string, body: object, from = household) =>
  request(app)[method](path).set('x-fairsplit-session', from.members[0].token).send(body);
const saveRate = (number: number, rateToArs: number, currencyCode = 'USD') =>
  send('put', '/api/exchange-rates', { month: month(number), currencyCode, rateToArs });

const perInstallment = (count: number, perInstallmentAmount = 10) => ({
  enabled: true,
  count,
  entryMode: 'perInstallment',
  perInstallmentAmount,
});
const createSeries = (count: number, extra: object = {}, client = expenses) =>
  client.create({
    month: month(1),
    date: `${month(1)}-10`,
    ...usd,
    fxRate: 1000,
    installment: perInstallment(count),
    ...extra,
  });

const rowsOf = (seriesId: string) =>
  prisma.expense.findMany({ where: { installmentSeriesId: seriesId }, orderBy: { month: 'asc' } });

/** The rate of each installment, after checking that its ARS amount follows from it. */
async function ratesOf(seriesId: string): Promise<number[]> {
  const rows = await rowsOf(seriesId);
  for (const row of rows) {
    expect(row.amountArs.toFixed(2)).toBe(
      computeArsAmount(row.amountOriginal.toFixed(2), row.fxRateUsed.toFixed(6)),
    );
  }
  return rows.map((row) => row.fxRateUsed.toNumber());
}

async function rowIn(seriesId: string, number: number) {
  return (await rowsOf(seriesId)).find((row) => row.month === month(number))!;
}

describe('exchange rates of installments', () => {
  beforeAll(async () => {
    household = await createTestHousehold('installment-rates', ['Ana', 'Beto']);
    otherHousehold = await createTestHousehold('installment-rates-other');
    expenses = createExpenseClient(app, household);
  });

  beforeEach(async () => {
    await household.clearTransactions();
    await otherHousehold.clearTransactions();
  });

  afterAll(async () => {
    await household.remove();
    await otherHousehold.remove();
    await prisma.$disconnect();
  });

  describe('writing installments', () => {
    it('gives each installment the rate of its month, and the first rate to the rest', async () => {
      await household.setRate(month(2), '1200');
      await household.setRate(month(3), '1300', 'EUR');
      await otherHousehold.setRate(month(3), '1400');

      const { installment } = await createSeries(4);

      expect(await ratesOf(installment.seriesId)).toEqual([1000, 1200, 1000, 1000]);
    });

    it('starts from the configured rate rather than the one that was typed', async () => {
      await household.setRate(month(1), '1100');

      const { installment } = await createSeries(2);

      expect(await ratesOf(installment.seriesId)).toEqual([1100, 1100]);
    });

    it('leaves ARS installments at 1', async () => {
      await household.setRate(month(2), '1200');

      const { installment } = await createSeries(2, { currencyCode: 'ARS', fxRate: undefined });

      expect(await ratesOf(installment.seriesId)).toEqual([1, 1]);
    });

    it('uses the rate of each month when a one-time expense is split', async () => {
      const oneTime = await expenses.create({
        month: month(1),
        date: `${month(1)}-10`,
        amount: 30,
        ...usd,
        fxRate: 1000,
      });
      await household.setRate(month(1), '1100');
      await household.setRate(month(3), '1300');

      const response = await expenses.update(oneTime.id, {
        ...usd,
        fxRate: 1000,
        installment: perInstallment(3),
      });

      expect(response.status).toBe(200);
      expect(await ratesOf(response.body.installment.seriesId)).toEqual([1100, 1100, 1300]);
    });

    it('uses the rate of each month for installments that are added later', async () => {
      const { installment, id } = await createSeries(2);
      await household.setRate(month(2), '1200');
      await household.setRate(month(3), '1300');

      const response = await expenses.update(id, {
        installment: perInstallment(4),
        applyScope: 'all',
      });

      expect(response.status).toBe(200);
      // The second installment was written earlier, and nobody has touched its rate.
      expect(await ratesOf(installment.seriesId)).toEqual([1000, 1000, 1300, 1000]);
    });

    it('uses the rate of each month for what an older series is missing', async () => {
      const { installment } = await createSeries(4);
      const series = { installmentSeriesId: installment.seriesId };
      await prisma.expense.deleteMany({ where: { ...series, installmentNumber: { gt: 2 } } });
      await prisma.expense.updateMany({ where: series, data: { installmentSource: 'manual' } });
      await household.setRate(month(2), '1200');
      await household.setRate(month(3), '1300');

      await expenses.materialize(month(4));

      expect(await ratesOf(installment.seriesId)).toEqual([1000, 1000, 1300, 1000]);
    });
  });

  describe('saving the rate of a month', () => {
    it('updates the installments of that month, the first time and every time after', async () => {
      const { installment } = await createSeries(3);

      expect((await saveRate(2, 1200)).status).toBe(200);
      expect(await ratesOf(installment.seriesId)).toEqual([1000, 1200, 1000]);

      expect((await saveRate(2, 1250.5)).status).toBe(200);
      expect(await ratesOf(installment.seriesId)).toEqual([1000, 1250.5, 1000]);
      expect((await rowIn(installment.seriesId, 2)).amountArs.toFixed(2)).toBe('12505.00');
    });

    it('updates several installments of different amounts', async () => {
      const first = await createSeries(2);
      const second = await createSeries(2, {
        installment: { enabled: true, count: 2, entryMode: 'total', totalAmount: 33.33 },
      });

      await saveRate(2, 1200);

      expect(await ratesOf(first.installment.seriesId)).toEqual([1000, 1200]);
      expect(await ratesOf(second.installment.seriesId)).toEqual([1000, 1200]);
    });

    it('leaves other currencies, other households and other expenses alone', async () => {
      const euros = await createSeries(2, { currencyCode: 'EUR' });
      const foreign = await createSeries(
        2,
        { month: month(1) },
        createExpenseClient(app, otherHousehold),
      );
      const plain = { month: month(2), date: `${month(2)}-10`, amount: 10, ...usd, fxRate: 1000 };
      const oneTime = await expenses.create(plain);
      const recurring = await expenses.create({ ...plain, fixed: { enabled: true } });

      await saveRate(2, 1200);

      expect(await ratesOf(euros.installment.seriesId)).toEqual([1000, 1000]);
      expect(await ratesOf(foreign.installment.seriesId)).toEqual([1000, 1000]);
      const others = await prisma.expense.findMany({
        where: { id: { in: [oneTime.id, recurring.id] } },
      });
      expect(others.map((row) => row.amountArs.toFixed(2))).toEqual(['10000.00', '10000.00']);
    });

    it('refuses a rate that makes an installment too large, and keeps the old one', async () => {
      const { installment } = await createSeries(2, {
        installment: perInstallment(2, 900_000_000),
      });

      const response = await saveRate(2, 900_000);

      expect(response.status).toBe(400);
      expect(response.body.error).toContain('exceeds the supported limit');
      expect(await ratesOf(installment.seriesId)).toEqual([1000, 1000]);
      expect(await prisma.monthlyExchangeRate.count({ where: { householdId: household.id } })).toBe(
        0,
      );
    });

    const salary = { description: 'Salary', amount: 5, ...usd, fxRate: 1200 };
    const incomePaths = {
      'adding an income': () =>
        send('post', '/api/incomes', {
          month: month(2),
          userId: household.members[0].id,
          ...salary,
        }),
      'replacing the incomes of a month': () =>
        send('put', '/api/incomes', {
          month: month(2),
          userId: household.members[0].id,
          entries: [{ description: 'Bonus', amount: 1, currencyCode: 'ARS' }, salary],
        }),
      'editing an income': async () => {
        const income = await prisma.monthlyIncome.create({
          data: {
            month: month(2),
            userId: household.members[0].id,
            householdId: household.id,
            description: 'Salary',
            amount: '5',
            amountOriginal: '5',
            currencyCode: 'ARS',
            fxRateUsed: '1',
          },
        });
        return send('put', `/api/incomes/${income.id}`, { ...usd, fxRate: 1200 });
      },
    };

    describe.each(Object.entries(incomePaths))('by %s', (_label, saveIncome) => {
      it('updates the installments when the month had no rate', async () => {
        const { installment } = await createSeries(3);

        expect((await saveIncome()).status).toBeLessThan(300);

        expect(await ratesOf(installment.seriesId)).toEqual([1000, 1200, 1000]);
      });

      it('changes nothing when the month has one', async () => {
        const { installment } = await createSeries(3);
        await saveRate(2, 1500);

        expect((await saveIncome()).status).toBeLessThan(300);

        expect(await ratesOf(installment.seriesId)).toEqual([1000, 1500, 1000]);
      });
    });
  });

  describe('editing a series', () => {
    it('keeps every rate when the edit is about something else', async () => {
      const { installment, id } = await createSeries(3);
      // As left by a version that gave every installment the first rate.
      await household.setRate(month(1), '1100');
      await household.setRate(month(2), '1200');

      for (const applyScope of ['single', 'future', 'all']) {
        const response = await expenses.update(id, {
          description: `Renamed ${applyScope}`,
          paidByUserId: household.members[1].id,
          ...usd,
          fxRate: 1000,
          applyScope,
        });
        expect(response.status).toBe(200);
      }
      expect(await ratesOf(installment.seriesId)).toEqual([1000, 1000, 1000]);

      await saveRate(3, 1300);
      await expenses.update(id, { amount: 20, applyScope: 'all' });
      expect(await ratesOf(installment.seriesId)).toEqual([1000, 1000, 1300]);
      expect((await rowsOf(installment.seriesId)).map((row) => row.amountArs.toFixed(0))).toEqual([
        '20000',
        '20000',
        '26000',
      ]);
    });

    it('applies a new rate only to months without a configured one', async () => {
      const { installment, id } = await createSeries(4);
      await saveRate(3, 1300);

      const response = await expenses.update(id, { ...usd, fxRate: 1150, applyScope: 'all' });

      expect(response.status).toBe(200);
      expect(await ratesOf(installment.seriesId)).toEqual([1150, 1150, 1300, 1150]);
    });

    it('applies it even when the edited month itself has a configured rate', async () => {
      const { installment } = await createSeries(4);
      await saveRate(2, 1200);
      const second = await rowIn(installment.seriesId, 2);

      const response = await expenses.update(second.id, {
        ...usd,
        fxRate: 1150,
        applyScope: 'future',
      });

      expect(response.status).toBe(200);
      expect(response.body.fxRateUsed).toBe('1200.000000');
      expect(await ratesOf(installment.seriesId)).toEqual([1000, 1200, 1150, 1150]);
    });

    it('applies the configured rates of a new currency', async () => {
      const { installment, id } = await createSeries(3);
      await household.setRate(month(2), '1400', 'EUR');

      const response = await expenses.update(id, {
        currencyCode: 'EUR',
        fxRate: 1350,
        applyScope: 'all',
      });

      expect(response.status).toBe(200);
      expect(await ratesOf(installment.seriesId)).toEqual([1350, 1400, 1350]);

      await expenses.update(id, { currencyCode: 'ARS', applyScope: 'all' });
      expect(await ratesOf(installment.seriesId)).toEqual([1, 1, 1]);
    });

    it('continues the entered rate in installments added by the same edit or a later one', async () => {
      const { installment, id } = await createSeries(2);

      await expenses.update(id, {
        ...usd,
        fxRate: 1150,
        installment: perInstallment(3),
        applyScope: 'all',
      });
      expect(await ratesOf(installment.seriesId)).toEqual([1150, 1150, 1150]);

      const third = await rowIn(installment.seriesId, 3);
      await expenses.update(third.id, { ...usd, fxRate: 1250, applyScope: 'future' });
      await expenses.update(third.id, {
        installment: perInstallment(4),
        applyScope: 'future',
      });
      expect(await ratesOf(installment.seriesId)).toEqual([1150, 1150, 1250, 1250]);
    });
  });

  describe('at the same time as something else', () => {
    /** Runs `request` while a transaction does `change`, which `request` has to wait for. */
    async function during<T>(
      change: (tx: Prisma.TransactionClient) => Promise<unknown>,
      startRequest: () => PromiseLike<T>,
    ): Promise<T> {
      let pending: Promise<T> | undefined;
      await prisma.$transaction(async (tx) => {
        await change(tx);
        // Supertest sends nothing until it is awaited.
        pending = Promise.resolve(startRequest());
        await someoneWaitsFor(tx);
      });
      return pending!;
    }

    const savingRate =
      (number: number, rateToArs: string) => async (tx: Prisma.TransactionClient) => {
        await tx.$queryRaw`SELECT "id" FROM "Household" WHERE "id" = ${household.id} FOR NO KEY UPDATE`;
        await tx.monthlyExchangeRate.create({
          data: { householdId: household.id, month: month(number), currencyCode: 'USD', rateToArs },
        });
        const where = { householdId: household.id, month: month(number), isInstallment: true };
        await tx.expense.updateMany({ where, data: { fxRateUsed: rateToArs, amountArs: '12000' } });
      };

    it('a new series takes a rate that is just being saved', async () => {
      const { installment } = await during(savingRate(2, '1200'), () => createSeries(3));

      expect(await ratesOf(installment.seriesId)).toEqual([1000, 1200, 1000]);
    });

    it('a new amount is converted with a rate that is just being saved', async () => {
      const { installment } = await createSeries(3);
      const second = await rowIn(installment.seriesId, 2);

      const response = await during(savingRate(2, '1200'), () =>
        expenses.update(second.id, { amount: 20, applyScope: 'single' }),
      );

      expect(response.status).toBe(200);
      expect(await ratesOf(installment.seriesId)).toEqual([1000, 1200, 1000]);
      expect((await rowIn(installment.seriesId, 2)).amountArs.toFixed(2)).toBe('24000.00');
    });

    it('a new amount is converted with a rate that another edit is just applying', async () => {
      const { installment } = await createSeries(3);
      const second = await rowIn(installment.seriesId, 2);

      const response = await during(
        (tx) =>
          tx.expense.update({
            where: { id: second.id },
            data: { fxRateUsed: '1150', amountArs: '11500' },
          }),
        () => expenses.update(second.id, { amount: 20, applyScope: 'single' }),
      );

      expect(response.status).toBe(200);
      expect(await ratesOf(installment.seriesId)).toEqual([1000, 1150, 1000]);
    });

    it('a rate is applied to an amount that is just being saved', async () => {
      const { installment } = await createSeries(3);
      const second = await rowIn(installment.seriesId, 2);

      const response = await during(
        (tx) =>
          tx.expense.update({
            where: { id: second.id },
            data: { amountOriginal: '20', amountArs: '20000' },
          }),
        () => saveRate(2, 1200),
      );

      expect(response.status).toBe(200);
      expect((await rowIn(installment.seriesId, 2)).amountArs.toFixed(2)).toBe('24000.00');
    });

    it('keeps every installment on the rate of its month through many mixed changes', async () => {
      const series = await Promise.all([createSeries(6), createSeries(6)]);
      const ids = series.map((entry) => entry.installment.seriesId);

      for (let round = 0; round < 12; round += 1) {
        const target = await rowIn(ids[round % 2], 1 + (round % 5));
        const responses = await Promise.all([
          saveRate(1 + (round % 6), 1100 + round),
          saveRate(1 + ((round + 1) % 6), 1200 + round),
          expenses.update(target.id, { amount: 10 + round, applyScope: 'future' }),
          expenses.update(target.id, { ...usd, fxRate: 1300 + round, applyScope: 'all' }),
          expenses.update(target.id, { description: 'Renamed', applyScope: 'single' }),
          createSeries(6),
          send('post', '/api/incomes', {
            month: month(1 + ((round + 2) % 6)),
            userId: household.members[0].id,
            description: 'Salary',
            amount: 5,
            ...usd,
            fxRate: 1400 + round,
          }),
        ]);
        ids.push(responses[5].installment.seriesId);
        for (const [index, response] of responses.entries()) {
          if (index !== 5) {
            expect(response.status, JSON.stringify(response.body)).toBeLessThan(300);
          }
        }
      }

      const configured = await prisma.monthlyExchangeRate.findMany({
        where: { householdId: household.id },
      });
      expect(configured).toHaveLength(6);
      const byMonth = new Map(configured.map((rate) => [rate.month, rate.rateToArs.toNumber()]));
      const expected = Array.from({ length: 6 }, (_, index) => byMonth.get(month(index + 1)));
      for (const id of ids) {
        expect(await ratesOf(id)).toEqual(expected);
      }
    }, 30_000);
  });
});
