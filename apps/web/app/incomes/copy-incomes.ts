import type { ExchangeRate, Income, IncomeEntryInput } from '../../lib/api';

/**
 * Income entries for copying into another month. Where that month already has a rate
 * it is left for the API to apply, because an explicit rate would win over it. Only
 * without one does the old rate come along, as the best guess there is.
 */
export function buildCopiedIncomes(
  incomes: Income[],
  targetMonthRates: ExchangeRate[],
): IncomeEntryInput[] {
  const ratedCurrencies = new Set(targetMonthRates.map((rate) => rate.currencyCode));

  return incomes.map((income) => ({
    description: income.description,
    amount: Number(income.amountOriginal),
    currencyCode: income.currencyCode,
    ...(income.currencyCode === 'ARS' || ratedCurrencies.has(income.currencyCode)
      ? {}
      : { fxRate: Number(income.fxRateUsed) }),
  }));
}
