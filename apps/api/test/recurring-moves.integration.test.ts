import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { prisma } from '@fairsplit/db';
import { createApp } from '../src/app';
import {
  createExpenseClient,
  createTestHousehold,
  someoneWaitsFor,
  type TestHousehold,
} from './helpers/household';

const december = '2097-12';
const january = '2098-01';
const february = '2098-02';
const march = '2098-03';
const april = '2098-04';
const may = '2098-05';

let household: TestHousehold;
let expenses: ReturnType<typeof createExpenseClient>;

/** Rent charged on the 5th, starting in `firstMonth`, with `opened` months generated too. */
async function createRent(firstMonth: string, opened: string[] = []) {
  await expenses.create({
    month: firstMonth,
    date: `${firstMonth}-05`,
    description: 'Rent',
    amount: 100,
    fixed: { enabled: true },
  });
  for (const month of opened) {
    await expenses.materialize(month);
  }
}

const occurrence = (month: string) =>
  prisma.expense.findFirstOrThrow({ where: { householdId: household.id, month } });

async function move(from: string, to: string, extra: object = {}) {
  const { id } = await occurrence(from);
  const response = await expenses.update(id, { month: to, ...extra });
  expect(response.status, JSON.stringify(response.body)).toBe(200);
}
/** Only sends the date, which takes the month along. */
async function correctDate(from: string, to: string) {
  const { id } = await occurrence(from);
  const response = await expenses.update(id, { date: `${to}-05` });
  expect(response.status).toBe(200);
  expect(response.body.month).toBe(to);
}
async function remove(month: string) {
  expect((await expenses.remove((await occurrence(month)).id)).status).toBe(204);
}

/** The months with a charge after opening every one of them. */
async function chargedMonths() {
  const charged: string[] = [];
  for (const month of [december, january, february, march, april, may]) {
    charged.push(...(await expenses.open(month)).map(() => month));
  }
  return charged;
}

describe('moving an occurrence of a recurring expense', () => {
  beforeAll(async () => {
    household = await createTestHousehold('recurring-moves');
    expenses = createExpenseClient(createApp(), household);
  });
  beforeEach(() => household.clearTransactions());
  afterAll(async () => {
    await household.remove();
    await prisma.$disconnect();
  });

  it.each([
    ['one month', move],
    ['by correcting its date', correctDate],
  ])(
    'charges every month again after the first occurrence went forward and back: %s',
    async (_label, change) => {
      await createRent(january);

      await change(january, february);
      await change(february, january);

      expect(await chargedMonths()).toEqual([january, february, march, april, may]);
    },
  );

  it('starts earlier when the first occurrence is corrected to an earlier month', async () => {
    await createRent(february);

    await correctDate(february, january);

    expect(await chargedMonths()).toEqual([january, february, march, april, may]);
  });

  it('starts later when the only occurrence is corrected to a later month', async () => {
    await createRent(january);

    await correctDate(january, march);

    expect(await chargedMonths()).toEqual([march, april, may]);
  });

  it('leaves the month empty that a later occurrence was moved out of', async () => {
    await createRent(january, [february]);

    await move(february, march);

    expect(await chargedMonths()).toEqual([january, march, april, may]);
  });

  it('charges both months again when a later occurrence is moved back', async () => {
    await createRent(january, [february]);

    await move(february, march);
    await chargedMonths();
    await move(march, february);

    expect(await chargedMonths()).toEqual([january, february, march, april, may]);
  });

  it('does not charge earlier than the start once other months exist', async () => {
    await createRent(january, [february]);

    await move(january, march);
    expect(await chargedMonths()).toEqual([february, march, april, may]);

    await move(march, january);
    expect(await chargedMonths()).toEqual([january, february, march, april, may]);
  });

  it('charges the months passed on the way when an occurrence comes back', async () => {
    await createRent(january, [february]);

    await move(february, march);
    await move(march, april);
    await move(april, february);

    expect(await chargedMonths()).toEqual([january, february, march, april, may]);
  });

  it('charges the month an occurrence was moved to by mistake', async () => {
    const november = '2097-11';
    await createRent(november, [december]);

    await correctDate(december, february);
    await correctDate(february, january);

    expect(await expenses.open(november)).toHaveLength(1);
    expect(await chargedMonths()).toEqual([january, february, march, april, may]);
  });

  it('charges the month the first occurrence passed through', async () => {
    await createRent(january, [february]);

    await move(january, march);
    await move(march, april);

    expect(await chargedMonths()).toEqual([february, march, april, may]);
  });

  it('charges the unopened months that the first occurrence was moved past', async () => {
    await createRent(january, [march]);

    await move(january, april);

    expect(await chargedMonths()).toEqual([february, march, april, may]);
  });

  it.each([
    ['moved past it and back', february, april],
    ['moved into it and back', february, march],
    ['the first one, moved past it and back', january, april],
  ])('keeps a deleted month empty when another occurrence is %s', async (_label, from, to) => {
    await createRent(january, [february, march]);
    await remove(march);

    await move(from, to);
    await move(to, from);

    expect(await chargedMonths()).toEqual([january, february, april, may]);
  });

  it('keeps the month empty that an occurrence left for a deleted month', async () => {
    await createRent(january, [february, march]);
    await remove(february);

    await move(march, february);

    expect(await chargedMonths()).toEqual([january, february, april, may]);
  });

  it('keeps both months empty when a moved occurrence is deleted', async () => {
    await createRent(january, [february]);
    await move(february, april);

    await remove(april);

    expect(await chargedMonths()).toEqual([january, march, may]);
  });

  it('starts earlier when a moved occurrence ends up before all others', async () => {
    await createRent(january, [february]);

    await move(february, march);
    await move(march, december);

    expect(await chargedMonths()).toEqual([december, january, february, march, april, may]);
  });

  it('counts an occurrence moved by an earlier version as belonging where it is', async () => {
    await createRent(january, [february]);
    const { id, templateId } = await occurrence(february);
    await prisma.expense.update({ where: { id }, data: { month: march } });
    await prisma.recurringExpenseSkipMonth.create({
      data: { templateId: templateId!, month: february },
    });

    await move(march, april);

    expect(await chargedMonths()).toEqual([january, april, may]);
  });

  it('uses the edited values for the months it charges again', async () => {
    await createRent(january);

    await move(january, february, { applyToFuture: true, amount: 150 });
    await move(february, january, { applyToFuture: true, amount: 200 });

    expect(await chargedMonths()).toEqual([january, february, march, april, may]);
    const amounts = await prisma.expense.findMany({ where: { householdId: household.id } });
    expect(new Set(amounts.map((row) => row.amountOriginal.toFixed(0)))).toEqual(new Set(['200']));
  });

  /** Every request has read the occurrence before the first of them gets to move it. */
  async function moveAtOnce(from: string, targets: string[]) {
    const { id, templateId } = await occurrence(from);
    const moves: Array<Promise<number>> = [];
    await prisma.$transaction(async (tx) => {
      await tx.expenseTemplate.update({ where: { id: templateId! }, data: { dayOfMonth: 5 } });
      for (const month of targets) {
        moves.push(expenses.update(id, { month }).then((response) => response.status));
        await someoneWaitsFor(tx, moves.length);
      }
    });

    expect(await Promise.all(moves)).toEqual(targets.map(() => 200));
    expect((await prisma.expense.findUniqueOrThrow({ where: { id } })).month).toBe(targets.at(-1));
  }

  it.each([
    [march, april],
    [april, march],
  ])(
    'charges no month twice or never when two people move it at once, to %s and %s',
    async (...targets) => {
      await createRent(january, [february]);

      await moveAtOnce(february, targets);

      // The month of the replaced move is charged in its own right.
      expect(await chargedMonths()).toEqual([january, march, april, may]);
    },
  );

  it('knows where it belongs when one person moves it back and another one further on', async () => {
    await createRent(january, [february]);
    await move(february, march);

    await moveAtOnce(march, [february, april]);

    expect(await chargedMonths()).toEqual([january, march, april, may]);
  });
});
