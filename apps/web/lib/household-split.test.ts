import { describe, expect, it } from 'vitest';
import {
  formatNames,
  getTransfers,
  isSplitChanged,
  missingPercentageNames,
} from './household-split';

const transfer = (fromUserId: string) => ({ fromUserId, toUserId: 'ana', amount: '10.00' });

describe('getTransfers', () => {
  it('returns all of them', () => {
    const transfers = [transfer('beto'), transfer('caro')];
    expect(getTransfers({ transfers, transfer: transfers[0] })).toEqual(transfers);
    expect(getTransfers({ transfers: [], transfer: null })).toEqual([]);
  });

  it('falls back to the only one an older API returns', () => {
    expect(getTransfers({ transfer: transfer('beto') })).toEqual([transfer('beto')]);
    expect(getTransfers({ transfer: null })).toEqual([]);
  });
});

describe('missingPercentageNames', () => {
  const users = [
    { id: 'ana', name: 'Ana' },
    { id: 'beto', name: 'Beto' },
  ];

  it('names the members, in their usual order', () => {
    expect(missingPercentageNames(users, ['beto', 'ana'])).toEqual(['Ana', 'Beto']);
    expect(missingPercentageNames(users, [])).toEqual([]);
  });

  it('is empty when an older API says nothing about it', () => {
    expect(missingPercentageNames(users, undefined)).toEqual([]);
  });
});

describe('formatNames', () => {
  it('joins them the way each language does', () => {
    expect(formatNames(['Ana'], 'en')).toBe('Ana');
    expect(formatNames(['Ana', 'Beto'], 'en')).toBe('Ana and Beto');
    expect(formatNames(['Ana', 'Beto', 'Caro'], 'es')).toBe('Ana, Beto y Caro');
  });
});

describe('isSplitChanged', () => {
  const share = (userId: string, percentage: string, percentageMissing?: boolean) => ({
    userId,
    userName: userId,
    percentage,
    percentageMissing,
  });
  const saved = {
    method: 'custom' as const,
    shares: [share('ana', '60.00'), share('beto', '40.00')],
  };

  it('notices another method or another percentage', () => {
    expect(isSplitChanged(saved, 'custom', { ana: '60', beto: '40.0' })).toBe(false);
    expect(isSplitChanged(saved, 'income', { ana: '60', beto: '40' })).toBe(true);
    expect(isSplitChanged(saved, 'custom', { ana: '50', beto: '50' })).toBe(true);
  });

  it('lets a member without a percentage be confirmed at 0%', () => {
    const withNewcomer = { ...saved, shares: [...saved.shares, share('caro', '0.00', true)] };
    const draft = { ana: '60.00', beto: '40.00', caro: '0.00' };

    expect(isSplitChanged(withNewcomer, 'custom', draft)).toBe(true);
    expect(isSplitChanged({ ...withNewcomer, method: 'income' }, 'income', draft)).toBe(false);
  });
});
