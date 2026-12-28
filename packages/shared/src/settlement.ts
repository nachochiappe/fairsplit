import Decimal from 'decimal.js';

export interface SettlementInput {
  incomesByUser: Record<string, Decimal.Value>;
  paidByUser: Record<string, Decimal.Value>;
  customPercentagesByUser?: Record<string, Decimal.Value>;
}

export interface SettlementTransfer {
  fromUserId: string;
  toUserId: string;
  amount: string;
}

export interface SettlementOutput {
  splitMethod: 'income' | 'custom';
  totalIncome: string;
  totalExpenses: string;
  expenseRatio: string;
  splitPercentageByUser: Record<string, string>;
  fairShareByUser: Record<string, string>;
  paidByUser: Record<string, string>;
  differenceByUser: Record<string, string>;
  /** Together these settle everyone. */
  transfers: SettlementTransfer[];
  /** The first of `transfers`. */
  transfer: SettlementTransfer | null;
}

const toRoundedMoneyString = (value: Decimal): string => value.toDecimalPlaces(2).toFixed(2);

/**
 * Rounds shares to cents so that they still add up to their total. Rounded one by one,
 * three thirds can miss it by a cent, and then no set of transfers leaves everyone even.
 * The cents left over go to the shares that were cut the most, and between equal cuts to
 * the member listed first.
 */
function roundShares(userIds: string[], shares: Record<string, Decimal>): Record<string, Decimal> {
  // Two differences always mirror each other, so nothing can be left over.
  if (userIds.length <= 2) {
    return shares;
  }

  const total = userIds.reduce((acc, id) => acc.plus(shares[id]), new Decimal(0));
  const rounded = Object.fromEntries(
    userIds.map((id) => [id, shares[id].toDecimalPlaces(2, Decimal.ROUND_FLOOR)]),
  );
  const handedOut = userIds.reduce((acc, id) => acc.plus(rounded[id]), new Decimal(0));
  const leftoverCents = total.toDecimalPlaces(2).minus(handedOut).mul(100).toNumber();
  const byCut = [...userIds].sort((a, b) =>
    shares[b].minus(rounded[b]).comparedTo(shares[a].minus(rounded[a])),
  );
  for (const id of byCut.slice(0, leftoverCents)) {
    rounded[id] = rounded[id].plus('0.01');
  }
  return rounded;
}

/**
 * Pairs whoever owes the most with whoever is owed the most. Each transfer clears at
 * least one of the two and the last one clears both, so there are fewer transfers than
 * members.
 */
function planTransfers(
  userIds: string[],
  differences: Record<string, Decimal>,
): SettlementTransfer[] {
  const senders = userIds
    .filter((id) => differences[id].lt(0))
    .map((id) => ({ id, left: differences[id].abs() }))
    .sort((a, b) => b.left.comparedTo(a.left));
  const receivers = userIds
    .filter((id) => differences[id].gt(0))
    .map((id) => ({ id, left: differences[id] }))
    .sort((a, b) => b.left.comparedTo(a.left));

  const transfers: SettlementTransfer[] = [];
  while (senders.length > 0 && receivers.length > 0) {
    const [sender] = senders;
    const [receiver] = receivers;
    const amount = Decimal.min(sender.left, receiver.left);
    transfers.push({
      fromUserId: sender.id,
      toUserId: receiver.id,
      amount: toRoundedMoneyString(amount),
    });

    sender.left = sender.left.minus(amount);
    receiver.left = receiver.left.minus(amount);
    if (sender.left.isZero()) {
      senders.shift();
    }
    if (receiver.left.isZero()) {
      receivers.shift();
    }
  }
  return transfers;
}

export function calculateSettlement(input: SettlementInput): SettlementOutput {
  const userIds = Array.from(
    new Set([...Object.keys(input.incomesByUser), ...Object.keys(input.paidByUser)]),
  );

  const incomes: Record<string, Decimal> = {};
  const paid: Record<string, Decimal> = {};

  for (const userId of userIds) {
    incomes[userId] = new Decimal(input.incomesByUser[userId] ?? 0);
    paid[userId] = new Decimal(input.paidByUser[userId] ?? 0);
  }

  const totalIncome = Object.values(incomes).reduce(
    (acc, value) => acc.plus(value),
    new Decimal(0),
  );
  const totalExpenses = Object.values(paid).reduce((acc, value) => acc.plus(value), new Decimal(0));
  const splitMethod = input.customPercentagesByUser ? 'custom' : 'income';

  if (splitMethod === 'income' && totalIncome.lte(0) && totalExpenses.gt(0)) {
    throw new Error(
      'Cannot calculate settlement when total income is non-positive and expenses are non-zero.',
    );
  }

  const expenseRatio = totalIncome.eq(0) ? new Decimal(0) : totalExpenses.div(totalIncome);

  const splitPercentageByUser: Record<string, Decimal> = {};
  const exactShareByUser: Record<string, Decimal> = {};

  for (const userId of userIds) {
    splitPercentageByUser[userId] = input.customPercentagesByUser
      ? new Decimal(input.customPercentagesByUser[userId] ?? 0)
      : totalIncome.eq(0)
        ? new Decimal(0)
        : incomes[userId].div(totalIncome).mul(100);
    exactShareByUser[userId] = input.customPercentagesByUser
      ? totalExpenses.mul(splitPercentageByUser[userId]).div(100)
      : incomes[userId].mul(expenseRatio);
  }

  const fairShareByUser = roundShares(userIds, exactShareByUser);
  const roundedDifferenceByUser: Record<string, Decimal> = {};
  for (const userId of userIds) {
    roundedDifferenceByUser[userId] = paid[userId]
      .minus(fairShareByUser[userId])
      .toDecimalPlaces(2);
  }

  const transfers = planTransfers(userIds, roundedDifferenceByUser);

  return {
    splitMethod,
    totalIncome: toRoundedMoneyString(totalIncome),
    totalExpenses: toRoundedMoneyString(totalExpenses),
    expenseRatio: expenseRatio.toDecimalPlaces(6).toString(),
    splitPercentageByUser: Object.fromEntries(
      userIds.map((id) => [id, splitPercentageByUser[id].toDecimalPlaces(2).toFixed(2)]),
    ),
    fairShareByUser: Object.fromEntries(
      userIds.map((id) => [id, toRoundedMoneyString(fairShareByUser[id])]),
    ),
    paidByUser: Object.fromEntries(userIds.map((id) => [id, toRoundedMoneyString(paid[id])])),
    differenceByUser: Object.fromEntries(
      userIds.map((id) => [id, toRoundedMoneyString(roundedDifferenceByUser[id])]),
    ),
    transfers,
    transfer: transfers[0] ?? null,
  };
}
