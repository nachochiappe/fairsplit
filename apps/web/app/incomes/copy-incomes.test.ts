import { describe, expect, it } from 'vitest';
import type { Income } from '../../lib/api';
import { buildCopiedIncomes } from './copy-incomes';

const income = (currencyCode: string, fxRateUsed: string): Income => ({
  id: `income-${currencyCode}`,
  month: '2026-01',
  userId: 'user-1',
  userName: 'Ana',
  description: `Salary ${currencyCode}`,
  amount: '100.00',
  amountOriginal: '100.00',
  amountArs: '100000.00',
  currencyCode,
  fxRateUsed,
});

describe('buildCopiedIncomes', () => {
  it('leaves the rate to the target month when it has one', () => {
    const rates = [
      { id: 'rate-1', month: '2026-02', currencyCode: 'USD', rateToArs: '1200.000000' },
    ];

    expect(
      buildCopiedIncomes([income('USD', '1000.000000'), income('EUR', '1100.5')], rates),
    ).toEqual([
      { description: 'Salary USD', amount: 100, currencyCode: 'USD' },
      { description: 'Salary EUR', amount: 100, currencyCode: 'EUR', fxRate: 1100.5 },
    ]);
  });

  it('sends no rate for ARS', () => {
    expect(buildCopiedIncomes([income('ARS', '1.000000')], [])).toEqual([
      { description: 'Salary ARS', amount: 100, currencyCode: 'ARS' },
    ]);
  });
});
