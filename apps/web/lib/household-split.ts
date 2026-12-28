import type { AppLocale, HouseholdSplitPolicy, SettlementResponse } from './api';
import { localeTags } from './i18n';

type Transfer = NonNullable<SettlementResponse['transfer']>;

/** Every transfer that settles the month. An older API only knows the first one. */
export function getTransfers(
  settlement: Pick<SettlementResponse, 'transfer' | 'transfers'>,
): Transfer[] {
  return settlement.transfers ?? (settlement.transfer ? [settlement.transfer] : []);
}

export function missingPercentageNames(
  users: Array<{ id: string; name: string }>,
  userIdsWithoutPercentage: string[] | undefined,
): string[] {
  return users
    .filter((user) => userIdsWithoutPercentage?.includes(user.id))
    .map((user) => user.name);
}

export function formatNames(names: string[], locale: AppLocale): string {
  return new Intl.ListFormat(localeTags[locale], { type: 'conjunction' }).format(names);
}

function normalizedPercentage(value: string): string {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed.toFixed(2) : value;
}

/**
 * Whether there is something to save. A member without a percentage counts as 0% until one
 * is saved, so saving that same 0% is a change too: it is what confirms it.
 */
export function isSplitChanged(
  saved: HouseholdSplitPolicy,
  method: HouseholdSplitPolicy['method'],
  draft: Record<string, string>,
): boolean {
  return (
    method !== saved.method ||
    saved.shares.some(
      (share) =>
        (method === 'custom' && share.percentageMissing) ||
        normalizedPercentage(draft[share.userId] ?? '') !== normalizedPercentage(share.percentage),
    )
  );
}
