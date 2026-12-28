import { describe, expect, it } from 'vitest';
import { MAX_INSTALLMENT_COUNT } from '@fairsplit/shared';
import type { Expense } from '../../lib/api';
import {
  buildExpenseUpdate,
  createExpenseFormDefaults,
  expenseSchema,
  resolveExpenseMonth,
  resolveInstallmentTotalAmountOnEnable,
  shiftDateInputValue,
  toExpenseFormValues,
  toInstallmentInput,
  type ExpenseForm,
} from './expense-form';

describe('expense form defaults', () => {
  it('keeps a fresh ARS expense valid when advanced fields mount', () => {
    const defaults = createExpenseFormDefaults({
      categoryId: 'category-1',
      paidByUserId: 'user-1',
    });

    const result = expenseSchema.safeParse({
      ...defaults,
      amount: 36100,
      description: 'Havanna',
      fxRate: String(defaults.fxRate ?? ''),
    });

    expect(result.success).toBe(true);
    expect(defaults).toMatchObject({ currencyCode: 'ARS', fxRate: 1 });
  });

  it('rejects non-finite amounts and oversized installment schedules', () => {
    const defaults = createExpenseFormDefaults({
      categoryId: 'category-1',
      paidByUserId: 'user-1',
    });

    expect(
      expenseSchema.safeParse({
        ...defaults,
        amount: 'Infinity',
        description: 'Laptop',
      }).success,
    ).toBe(false);

    expect(
      expenseSchema.safeParse({
        ...defaults,
        amount: 100,
        description: 'Laptop',
        installmentEnabled: true,
        installmentCount: MAX_INSTALLMENT_COUNT + 1,
        installmentEntryMode: 'perInstallment',
      }).success,
    ).toBe(false);
  });
});

describe('resolveExpenseMonth', () => {
  it('uses the entered date month by default', () => {
    expect(
      resolveExpenseMonth({
        selectedMonth: '2026-08',
        date: '2026-09-12',
        nextMonthExpense: false,
      }),
    ).toBe('2026-09');
  });

  it('uses the month after the selected month when explicitly toggled', () => {
    expect(
      resolveExpenseMonth({
        selectedMonth: '2026-08',
        date: '2026-10-12',
        nextMonthExpense: true,
      }),
    ).toBe('2026-09');
  });
});

describe('shiftDateInputValue', () => {
  it('moves across month boundaries without UTC drift', () => {
    expect(shiftDateInputValue('2026-03-01', -1)).toBe('2026-02-28');
  });

  it('preserves leap days', () => {
    expect(shiftDateInputValue('2028-03-01', -1)).toBe('2028-02-29');
  });
});

describe('resolveInstallmentTotalAmountOnEnable', () => {
  it('preserves the entered amount when enabling total-amount installments', () => {
    expect(
      resolveInstallmentTotalAmountOnEnable({
        amount: 123.45,
        installmentEntryMode: 'total',
        totalAmount: undefined,
      }),
    ).toBe(123.45);
  });

  it('does not overwrite an existing total amount', () => {
    expect(
      resolveInstallmentTotalAmountOnEnable({
        amount: 123.45,
        installmentEntryMode: 'total',
        totalAmount: 200,
      }),
    ).toBe(200);
  });
});

describe('buildExpenseUpdate', () => {
  const oneTime: Expense = {
    id: 'expense-1',
    month: '2026-02',
    date: '2026-02-10',
    description: 'Dinner',
    categoryId: 'category-1',
    categoryName: 'Food',
    superCategoryId: null,
    superCategoryName: null,
    superCategoryColor: null,
    amountOriginal: '100.00',
    amountArs: '100.00',
    currencyCode: 'ARS',
    fxRateUsed: '1.000000',
    paidByUserId: 'user-1',
    paidByUserName: 'Ana',
    fixed: { enabled: false, templateId: null },
    installment: null,
  };
  const usd: Expense = { ...oneTime, currencyCode: 'USD', fxRateUsed: '1000.000000' };
  const recurring: Expense = { ...oneTime, fixed: { enabled: true, templateId: 'template-1' } };
  const installment = (originalTotalAmount: string | null): Expense => ({
    ...usd,
    month: '2026-03',
    amountOriginal: '33.33',
    installment: {
      seriesId: 'series-1',
      number: 2,
      total: 3,
      isGenerated: true,
      originalTotalAmount,
    },
  });
  /** What is sent when the user opens the expense, changes these fields and saves. */
  const edit = (expense: Expense, changes: Partial<ExpenseForm>) =>
    buildExpenseUpdate(
      expense,
      expenseSchema.parse({ ...toExpenseFormValues(expense), ...changes }),
    );

  it.each([
    ['a one-time expense', oneTime],
    ['an expense in a foreign currency', usd],
    ['a recurring expense', recurring],
    ['an expense entered for the next month', { ...oneTime, month: '2026-03' }],
    ['an installment', installment(null)],
    ['an installment of a purchase entered as a total', installment('100.00')],
  ])('sends only the new name when renaming %s', (_label, expense) => {
    expect(edit(expense, { description: 'Lunch' })).toEqual({ description: 'Lunch' });
  });

  it('sends nothing when nothing changed', () => {
    expect(edit(usd, {})).toEqual({});
  });

  it('moves the expense to the month of its new date', () => {
    expect(edit(oneTime, { date: '2026-04-05' })).toEqual({ date: '2026-04-05', month: '2026-04' });
    expect(edit(oneTime, { date: '2026-01-31' })).toEqual({ date: '2026-01-31', month: '2026-01' });
  });

  it.each([
    ['the date stays within the month', oneTime, { date: '2026-02-11' }],
    [
      'an earlier date is charged the month after',
      oneTime,
      { date: '2026-01-28', nextMonthExpense: true },
    ],
    [
      'a later date is no longer charged the month after',
      { ...oneTime, date: '2026-01-28' },
      { date: '2026-02-02', nextMonthExpense: false },
    ],
    [
      'a recurring expense gets an earlier date charged the month after',
      recurring,
      { date: '2026-01-28', nextMonthExpense: true },
    ],
  ])('says which month is meant even when it is the same one: %s', (_label, expense, changes) => {
    expect(edit(expense, changes)).toEqual({ date: changes.date, month: '2026-02' });
  });

  it('leaves the rate alone when the new date does not change the month', () => {
    expect(edit(usd, { date: '2026-01-28', nextMonthExpense: true })).toEqual({
      date: '2026-01-28',
      month: '2026-02',
    });
  });

  it('counts the next month from the date, whichever month is open', () => {
    expect(edit(oneTime, { nextMonthExpense: true })).toEqual({ month: '2026-03' });

    const forNextMonth = { ...oneTime, month: '2026-03' };
    expect(toExpenseFormValues(forNextMonth).nextMonthExpense).toBe(true);
    expect(edit(forNextMonth, { nextMonthExpense: false })).toEqual({ month: '2026-02' });
    expect(edit(forNextMonth, { date: '2026-03-01' })).toEqual({
      date: '2026-03-01',
      month: '2026-04',
    });
    expect(edit(forNextMonth, { date: '2026-01-31' })).toEqual({
      date: '2026-01-31',
      month: '2026-02',
    });
  });

  it('sends the rate with a new month only for a foreign currency', () => {
    expect(edit(usd, { date: '2026-04-05' })).toEqual({
      date: '2026-04-05',
      month: '2026-04',
      currencyCode: 'USD',
      fxRate: 1000,
    });
  });

  it('sends a changed currency or rate', () => {
    expect(edit(oneTime, { currencyCode: 'USD', fxRate: 1300 })).toEqual({
      currencyCode: 'USD',
      fxRate: 1300,
    });
    expect(edit(usd, { fxRate: 1300 })).toEqual({ fxRate: 1300 });
  });

  it('never sends a month for an installment', () => {
    expect(edit(installment(null), { date: '2026-05-01' })).toEqual({ date: '2026-05-01' });
  });

  it('sends the schedule when its count, mode or amount changed', () => {
    expect(edit(installment('100.00'), { totalAmount: 90 }).installment).toEqual({
      enabled: true,
      count: 3,
      entryMode: 'total',
      perInstallmentAmount: undefined,
      totalAmount: 90,
    });
    expect(edit(installment(null), { installmentCount: 6 }).installment).toMatchObject({
      count: 6,
      entryMode: 'perInstallment',
      perInstallmentAmount: 33.33,
    });
    expect(
      edit(installment('100.00'), { installmentEntryMode: 'perInstallment', amount: 40 })
        .installment,
    ).toMatchObject({ entryMode: 'perInstallment', perInstallmentAmount: 40 });
  });

  it('splits a one-time expense into installments', () => {
    expect(
      edit(oneTime, {
        installmentEnabled: true,
        installmentCount: 3,
        installmentEntryMode: 'total',
        totalAmount: 100,
      }),
    ).toEqual({
      installment: {
        enabled: true,
        count: 3,
        entryMode: 'total',
        perInstallmentAmount: undefined,
        totalAmount: 100,
      },
    });
  });

  it('copies a purchase entered as a total without losing cents', () => {
    expect(toInstallmentInput(toExpenseFormValues(installment('100.00')))).toMatchObject({
      count: 3,
      entryMode: 'total',
      totalAmount: 100,
    });
  });
});
