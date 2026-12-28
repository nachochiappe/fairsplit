import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { prisma } from '@fairsplit/db';
import { createApp } from '../src/app';
import { createExpenseClient, createTestHousehold, type TestHousehold } from './helpers/household';

const SEQUENCES = 40;
const FIRST_SEED = 1;
const STEPS = 12;
const MONTHS = [
  '2097-10',
  '2097-11',
  '2097-12',
  '2098-01',
  '2098-02',
  '2098-03',
  '2098-04',
  '2098-05',
];

/** Repeatable numbers between 0 and 1 (mulberry32), so a failing seed can be run again. */
function createRandom(seed: number) {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
  };
}

interface Occurrence {
  at: string;
  /** The month it was charged for. */
  owner: string;
  amount: number;
}

/**
 * What a recurring expense should do, written down without looking at how it is stored:
 * every month from the first one on is charged once, except the ones the user deleted
 * and the ones whose charge is in another month now.
 */
class RecurringModel {
  occurrences: Occurrence[];
  private deleted = new Set<string>();

  constructor(
    firstMonth: string,
    private amount: number,
  ) {
    this.occurrences = [{ at: firstMonth, owner: firstMonth, amount }];
  }

  private at(month: string) {
    return this.occurrences.find((occurrence) => occurrence.at === month);
  }

  /** Every month that something is known about, leaving out one occurrence. */
  private knownMonths(except?: Occurrence) {
    const others = this.occurrences.filter((occurrence) => occurrence !== except);
    const deleted = [...this.deleted].filter((month) => month !== except?.owner);
    return [...others.flatMap(({ at, owner }) => [at, owner]), ...deleted];
  }

  open(month: string) {
    const known = this.knownMonths();
    const started = known.some((knownMonth) => knownMonth < month);
    if (started && !known.includes(month)) {
      this.occurrences.push({ at: month, owner: month, amount: this.amount });
    }
  }

  /** False when the month already has an occurrence. */
  move(from: string, to: string) {
    if (from !== to && this.at(to)) {
      return false;
    }
    const occurrence = this.at(from)!;
    const others = this.knownMonths(occurrence);
    const isOnlyOne = others.length === 0;
    const isNewStart = [...others, from, occurrence.owner].every((month) => to < month);
    if (from !== to && (isOnlyOne || isNewStart)) {
      this.deleted.delete(occurrence.owner);
      occurrence.owner = to;
    }
    if (to === occurrence.owner) {
      this.deleted.delete(to);
    }
    occurrence.at = to;
    return true;
  }

  edit(month: string, amount: number, applyToFuture: boolean) {
    this.at(month)!.amount = amount;
    if (applyToFuture) {
      this.amount = amount;
      for (const occurrence of this.occurrences) {
        if (occurrence.at > month) {
          occurrence.amount = amount;
        }
      }
    }
  }

  remove(month: string) {
    const occurrence = this.at(month)!;
    this.occurrences = this.occurrences.filter((other) => other !== occurrence);
    this.deleted.add(occurrence.at).add(occurrence.owner);
  }

  charges() {
    return this.occurrences.map(({ at, amount }) => `${at} ${amount}`).sort();
  }
}

describe('random changes to a recurring expense', () => {
  let household: TestHousehold;
  let expenses: ReturnType<typeof createExpenseClient>;

  beforeAll(async () => {
    household = await createTestHousehold('recurring-model');
    expenses = createExpenseClient(createApp(), household);
  });
  afterAll(async () => {
    await household.remove();
    await prisma.$disconnect();
  });

  const rows = () =>
    prisma.expense.findMany({ where: { householdId: household.id }, orderBy: { month: 'asc' } });
  const charges = async () =>
    (await rows()).map((row) => `${row.month} ${row.amountOriginal.toFixed(0)}`);

  async function runSequence(seed: number) {
    const random = createRandom(seed);
    const pick = <T>(values: T[]) => values[Math.floor(random() * values.length)];
    let nextAmount = 100;

    await household.clearTransactions();
    const start = pick(MONTHS.slice(1, 5));
    await expenses.create({
      month: start,
      date: `${start}-05`,
      amount: nextAmount,
      fixed: { enabled: true },
    });
    const model = new RecurringModel(start, nextAmount);
    const log = [`seed ${seed}`, `create ${start}`];
    const compare = async () => expect(await charges(), log.join(', ')).toEqual(model.charges());

    for (let step = 1; step <= STEPS; step += 1) {
      const row = pick(await rows());
      const roll = random();
      const month = pick(MONTHS);
      if (!row || roll < 0.35) {
        log.push(`open ${month}`);
        await expenses.materialize(month);
        model.open(month);
      } else if (roll < 0.8) {
        // The date alone takes the month along only while the two agree.
        const date = `${month}-05`;
        const agree = row.date.toISOString().startsWith(row.month);
        const target = pick<object>([{ month }, { month, date }, ...(agree ? [{ date }] : [])]);
        const amount = random() < 0.3 ? (nextAmount += 1) : null;
        const edit = amount === null ? {} : { amount, applyToFuture: random() < 0.5 };
        log.push(`${row.month} to ${JSON.stringify({ ...target, ...edit })}`);
        const { status } = await expenses.update(row.id, { ...target, ...edit });
        const moved = model.move(row.month, month);
        expect(status, log.join(', ')).toBe(moved ? 200 : 409);
        if (moved && amount !== null) {
          model.edit(month, amount, 'applyToFuture' in edit && edit.applyToFuture);
        }
      } else if (roll < 0.9) {
        log.push(`delete ${row.month}`);
        expect((await expenses.remove(row.id)).status).toBe(204);
        model.remove(row.month);
      } else {
        const applyToFuture = random() < 0.6;
        nextAmount += 1;
        log.push(`edit ${row.month} to ${nextAmount}${applyToFuture ? ' and later' : ''}`);
        const body = { amount: nextAmount, applyToFuture };
        expect((await expenses.update(row.id, body)).status).toBe(200);
        model.edit(row.month, nextAmount, applyToFuture);
      }
      await compare();
    }

    for (const month of MONTHS) {
      await expenses.materialize(month);
      model.open(month);
    }
    log.push('open all');
    await compare();
  }

  it('charges the months a simple model of the rules expects', async () => {
    for (let seed = FIRST_SEED; seed < FIRST_SEED + SEQUENCES; seed += 1) {
      await runSequence(seed);
    }
  }, 60_000);
});
