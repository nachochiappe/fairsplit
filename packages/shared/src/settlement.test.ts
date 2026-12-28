import Decimal from 'decimal.js';
import { describe, expect, it } from 'vitest';
import { calculateSettlement, type SettlementInput, type SettlementOutput } from './settlement';

/** What each member is still owed, or still owes, once every transfer has been made. */
function leftAfterTransfers(result: SettlementOutput): Record<string, string> {
  const left = Object.fromEntries(
    Object.entries(result.differenceByUser).map(([id, value]) => [id, new Decimal(value)]),
  );
  for (const { fromUserId, toUserId, amount } of result.transfers) {
    left[fromUserId] = left[fromUserId].plus(amount);
    left[toUserId] = left[toUserId].minus(amount);
  }
  return Object.fromEntries(Object.entries(left).map(([id, value]) => [id, value.toFixed(2)]));
}

const sum = (values: Iterable<Decimal.Value>) =>
  [...values].reduce<Decimal>((total, value) => total.plus(value), new Decimal(0));

function expectSettled(input: SettlementInput) {
  const result = calculateSettlement(input);
  const context = JSON.stringify({ input, result });
  const memberCount = Object.keys(result.paidByUser).length;

  for (const left of Object.values(leftAfterTransfers(result))) {
    expect(new Decimal(left).isZero(), context).toBe(true);
  }
  expect(sum(Object.values(result.fairShareByUser)).toFixed(2), context).toBe(result.totalExpenses);
  expect(result.transfers.length, context).toBeLessThan(memberCount);
  for (const transfer of result.transfers) {
    expect(new Decimal(transfer.amount).gt(0), context).toBe(true);
    expect(transfer.fromUserId, context).not.toBe(transfer.toUserId);
  }
  expect(result.transfer, context).toEqual(result.transfers[0] ?? null);
  return result;
}

describe('calculateSettlement', () => {
  it('computes fair contribution and transfer for two users', () => {
    const result = calculateSettlement({
      incomesByUser: { a: '4000', b: '2000' },
      paidByUser: { a: '1000', b: '1500' },
    });

    expect(result.totalIncome).toBe('6000.00');
    expect(result.totalExpenses).toBe('2500.00');
    expect(result.fairShareByUser.a).toBe('1666.67');
    expect(result.fairShareByUser.b).toBe('833.33');
    expect(result.differenceByUser.a).toBe('-666.67');
    expect(result.differenceByUser.b).toBe('666.67');
    expect(result.transfer).toEqual({ fromUserId: 'a', toUserId: 'b', amount: '666.67' });
  });

  it('returns no transfer when balanced after rounding', () => {
    const result = calculateSettlement({
      incomesByUser: { a: '1000', b: '1000' },
      paidByUser: { a: '500', b: '500' },
    });

    expect(result.transfer).toBeNull();
  });

  it('handles zero income and zero expenses', () => {
    const result = calculateSettlement({
      incomesByUser: { a: '0', b: '0' },
      paidByUser: { a: '0', b: '0' },
    });

    expect(result.expenseRatio).toBe('0');
    expect(result.transfer).toBeNull();
  });

  it('uses custom percentages without requiring income', () => {
    const result = calculateSettlement({
      incomesByUser: { a: '0', b: '0' },
      paidByUser: { a: '1000', b: '0' },
      customPercentagesByUser: { a: '70', b: '30' },
    });

    expect(result.splitMethod).toBe('custom');
    expect(result.splitPercentageByUser).toEqual({ a: '70.00', b: '30.00' });
    expect(result.fairShareByUser).toEqual({ a: '700.00', b: '300.00' });
    expect(result.transfer).toEqual({ fromUserId: 'b', toUserId: 'a', amount: '300.00' });
  });

  it('throws when total income is non-positive and expenses are present', () => {
    expect(() =>
      calculateSettlement({
        incomesByUser: { a: '-10', b: '0' },
        paidByUser: { a: '50', b: '0' },
      }),
    ).toThrow('Cannot calculate settlement');
  });

  it('settles two members who are both owed by a third', () => {
    const result = expectSettled({
      incomesByUser: { a: '1000', b: '1000', c: '1000' },
      paidByUser: { a: '200', b: '100', c: '0' },
    });

    expect(result.transfers).toEqual([{ fromUserId: 'c', toUserId: 'a', amount: '100.00' }]);

    const both = expectSettled({
      incomesByUser: { a: '1000', b: '1000', c: '1000' },
      paidByUser: { a: '180', b: '120', c: '0' },
    });
    expect(both.transfers).toEqual([
      { fromUserId: 'c', toUserId: 'a', amount: '80.00' },
      { fromUserId: 'c', toUserId: 'b', amount: '20.00' },
    ]);
  });

  it('settles two members who both owe a third', () => {
    const result = expectSettled({
      incomesByUser: { a: '1000', b: '1000', c: '1000' },
      paidByUser: { a: '300', b: '0', c: '0' },
    });

    expect(result.transfers).toEqual([
      { fromUserId: 'b', toUserId: 'a', amount: '100.00' },
      { fromUserId: 'c', toUserId: 'a', amount: '100.00' },
    ]);
  });

  it('hands out the cents that thirds leave over', () => {
    const oneOver = expectSettled({
      incomesByUser: { a: '1', b: '1', c: '1' },
      paidByUser: { a: '100', b: '0', c: '0' },
    });
    expect(oneOver.fairShareByUser).toEqual({ a: '33.34', b: '33.33', c: '33.33' });

    // Rounding each share on its own would make them add up to 200.01.
    const oneShort = expectSettled({
      incomesByUser: { a: '1', b: '1', c: '1' },
      paidByUser: { a: '200', b: '0', c: '0' },
    });
    expect(oneShort.fairShareByUser).toEqual({ a: '66.67', b: '66.67', c: '66.66' });
    expect(oneShort.transfers).toEqual([
      { fromUserId: 'b', toUserId: 'a', amount: '66.67' },
      { fromUserId: 'c', toUserId: 'a', amount: '66.66' },
    ]);
  });

  it('gives a leftover cent to the member whose share was cut the most', () => {
    const result = expectSettled({
      incomesByUser: { a: '0', b: '0', c: '0' },
      paidByUser: { a: '0.05', b: '0', c: '0' },
      customPercentagesByUser: { a: '25', b: '35', c: '40' },
    });

    // Exact shares are 0.0125, 0.0175 and 0.0200.
    expect(result.fairShareByUser).toEqual({ a: '0.01', b: '0.02', c: '0.02' });
  });

  it('keeps the results of two members, including a tie on half a cent', () => {
    const result = calculateSettlement({
      incomesByUser: { a: '1', b: '1' },
      paidByUser: { a: '0.01', b: '0' },
    });

    expect(result.fairShareByUser).toEqual({ a: '0.01', b: '0.01' });
    expect(result.differenceByUser).toEqual({ a: '0.01', b: '-0.01' });
    expect(result.transfers).toEqual([{ fromUserId: 'b', toUserId: 'a', amount: '0.01' }]);
  });

  it('settles what it can when custom percentages do not reach 100', () => {
    const result = calculateSettlement({
      incomesByUser: { a: '0', b: '0', c: '0' },
      paidByUser: { a: '100', b: '0', c: '0' },
      customPercentagesByUser: { a: '30', b: '30' },
    });

    expect(result.fairShareByUser).toEqual({ a: '30.00', b: '30.00', c: '0.00' });
    expect(result.transfers).toEqual([{ fromUserId: 'b', toUserId: 'a', amount: '30.00' }]);
  });

  it('settles households of 3 to 6 members with arbitrary amounts', () => {
    // A small seeded generator, so that a failure can be repeated.
    let state = 20_261_228;
    const random = () => {
      state = (Math.imul(state, 1_664_525) + 1_013_904_223) >>> 0;
      return state / 2 ** 32;
    };
    const cents = (max: number) => new Decimal(Math.floor(random() * max)).div(100).toFixed(2);

    for (let round = 0; round < 3000; round += 1) {
      const ids = Array.from({ length: 3 + (round % 4) }, (_, index) => `member-${index}`);
      const max = [100, 10_000, 100_000_000][round % 3];
      const incomes = ids.map(() => (random() < 0.2 ? '0' : cents(max)));
      incomes[0] = new Decimal(cents(max)).plus('0.01').toFixed(2);
      // Deductions can leave somebody with a negative income.
      if (random() < 0.1) {
        incomes[1] = new Decimal(incomes[0]).div(-2).toFixed(2);
      }
      const cuts = ids.slice(1).map(() => Math.floor(random() * 10_001));
      const edges = [0, ...cuts.sort((a, b) => a - b), 10_000];
      const input: SettlementInput = {
        incomesByUser: Object.fromEntries(ids.map((id, index) => [id, incomes[index]])),
        paidByUser: Object.fromEntries(ids.map((id) => [id, random() < 0.4 ? '0' : cents(max)])),
        ...(round % 2 === 0
          ? {}
          : {
              customPercentagesByUser: Object.fromEntries(
                ids.map((id, index) => [
                  id,
                  new Decimal(edges[index + 1] - edges[index]).div(100).toFixed(2),
                ]),
              ),
            }),
      };
      const result = expectSettled(input);
      expect(calculateSettlement(input)).toEqual(result);
    }
  });
});
