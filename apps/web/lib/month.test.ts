import { describe, expect, it } from 'vitest';
import { getCurrentMonth, resolveMonthParam } from './month';

describe('getCurrentMonth', () => {
  it('changes month at midnight in Argentina rather than in UTC', () => {
    expect(getCurrentMonth(new Date('2026-02-01T00:30:00Z'))).toBe('2026-01');
    expect(getCurrentMonth(new Date('2026-02-01T03:00:00Z'))).toBe('2026-02');
    expect(getCurrentMonth(new Date('2026-01-01T02:59:59Z'))).toBe('2025-12');
  });
});

describe('resolveMonthParam', () => {
  const now = new Date('2026-05-15T12:00:00Z');

  it('uses a valid month', () => {
    expect(resolveMonthParam('2025-12', now)).toBe('2025-12');
  });

  it.each([
    ['missing', undefined],
    ['empty', ''],
    ['malformed', 'march'],
    ['out of range', '2026-13'],
    ['repeated', ['2026-01', '2026-02']],
  ])('uses the current month when the parameter is %s', (_label, value) => {
    expect(resolveMonthParam(value, now)).toBe('2026-05');
  });
});
