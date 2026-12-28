import { describe, expect, it } from 'vitest';
import { getRequiredRowCount } from './pagination';

describe('getRequiredRowCount', () => {
  const page = { targetPage: 2, maxRowsPerSection: 10 };

  it('needs only the rows up to the page when the newest come first', () => {
    expect(getRequiredRowCount({ ...page, sortField: 'date', sortDirection: 'desc' })).toBe(20);
  });

  it.each([
    ['date', 'asc'],
    ['amountArs', 'desc'],
    ['amountArs', 'asc'],
    ['description', 'asc'],
    ['paidBy', 'desc'],
  ] as const)('needs the whole section for %s %s', (sortField, sortDirection) => {
    expect(getRequiredRowCount({ ...page, targetPage: 1, sortField, sortDirection })).toBe(
      Number.POSITIVE_INFINITY,
    );
  });
});
