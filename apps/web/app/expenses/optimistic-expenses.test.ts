import { describe, expect, it } from 'vitest';
import type { Expense } from '../../lib/api';
import { mergeLoadedExpenses } from './optimistic-expenses';

const row = (id: string, description = id): Expense => ({
  id,
  month: '2026-02',
  date: '2026-02-10',
  description,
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
});
const names = (expenses: Expense[]) => expenses.map((expense) => expense.description).sort();
const nothingRemoved = new Set<string>();

describe('mergeLoadedExpenses', () => {
  it('keeps the rows of every section that finishes loading', () => {
    const first = [row('one-time-1'), row('installment-1')];

    const afterOneTime = mergeLoadedExpenses(first, [row('one-time-2')], nothingRemoved);
    const afterBoth = mergeLoadedExpenses(afterOneTime, [row('installment-2')], nothingRemoved);

    expect(names(afterBoth)).toEqual([
      'installment-1',
      'installment-2',
      'one-time-1',
      'one-time-2',
    ]);
  });

  it('puts loaded rows after the listed ones, which is their order within a day', () => {
    const merged = mergeLoadedExpenses([row('a'), row('b')], [row('b'), row('c')], nothingRemoved);

    expect(merged.map((expense) => expense.id)).toEqual(['a', 'b', 'c']);
  });

  it('keeps an expense added during the load', () => {
    expect(
      names(mergeLoadedExpenses([row('added'), row('a')], [row('b')], nothingRemoved)),
    ).toEqual(['a', 'added', 'b']);
  });

  it('keeps an edit made during the load over the older copy that was loading', () => {
    const merged = mergeLoadedExpenses(
      [row('a', 'edited')],
      [row('a', 'before'), row('b')],
      nothingRemoved,
    );

    expect(names(merged)).toEqual(['b', 'edited']);
  });

  it('does not bring back a row removed during the load', () => {
    expect(names(mergeLoadedExpenses([row('a')], [row('b'), row('c')], new Set(['b'])))).toEqual([
      'a',
      'c',
    ]);
  });

  it('keeps a listed row even if it had been removed before', () => {
    expect(names(mergeLoadedExpenses([row('a')], [row('a', 'before')], new Set(['a'])))).toEqual([
      'a',
    ]);
  });
});
