import type { Prisma } from '@fairsplit/db';
import { MAX_DESCRIPTION_LENGTH, MAX_ENTITY_ID_LENGTH } from '@fairsplit/shared';
import { z } from 'zod';

type SortBy = 'date' | 'description' | 'category' | 'amountArs' | 'paidBy';
type SortDir = 'asc' | 'desc';

type ExpenseRow = Prisma.ExpenseGetPayload<{ include: { category: true; paidByUser: true } }>;

// The database fails on text with a NUL or half a surrogate pair, instead of finding
// nothing.
const isStorable = (text: string) => !text.includes('\0') && Buffer.from(text).toString() === text;
const textSchema = z.string().refine(isStorable);
const dateSchema = z.string().refine((text) => {
  const date = new Date(text);
  return /^\d{4}-/.test(text) && !Number.isNaN(date.getTime()) && date.toISOString() === text;
});
// As the column is declared: 14 digits, 2 of them after the point.
const amountSchema = z.string().regex(/^-?\d{1,12}\.\d{2}$/);
const valueSchemas = {
  date: dateSchema,
  description: textSchema,
  category: textSchema,
  amountArs: amountSchema,
  paidBy: textSchema,
} satisfies Record<SortBy, z.ZodTypeAny>;

/** Where a page ended: what the row there was sorted by, then by date, then by id. */
export interface ExpensePosition {
  value: string;
  date: string;
  id: string;
}

const PREFIX = 'after_';
/** A position, or the id of a row, which is what cursors used to be. */
export const expenseCursorSchema = z.union([
  textSchema.pipe(z.string().min(1).max(MAX_ENTITY_ID_LENGTH)),
  // Room for the longest description: escaped in JSON and then in base64, one character
  // can take 8.
  textSchema.pipe(
    z
      .string()
      .startsWith(PREFIX)
      .max(MAX_DESCRIPTION_LENGTH * 8 + 400),
  ),
]);

export function toExpensePosition(expense: ExpenseRow, sortBy: SortBy): ExpensePosition {
  const date = expense.date.toISOString();
  const value = {
    date,
    description: expense.description,
    category: expense.category.name,
    amountArs: expense.amountArs.toFixed(2),
    paidBy: expense.paidByUser.name,
  }[sortBy];
  return { value, date, id: expense.id };
}

/**
 * Remembers the position instead of the row, which may be edited or deleted before the
 * next page is asked for.
 */
export function encodeExpenseCursor(expense: ExpenseRow, sortBy: SortBy, sortDir: SortDir): string {
  const position = { ...toExpensePosition(expense, sortBy), order: `${sortBy} ${sortDir}` };
  return PREFIX + Buffer.from(JSON.stringify(position)).toString('base64url');
}

/** Null when it is not a cursor for this order. */
export function decodeExpenseCursor(
  cursor: string,
  sortBy: SortBy,
  sortDir: SortDir,
): ExpensePosition | null {
  if (!cursor.startsWith(PREFIX)) {
    return null;
  }
  const schema = z.object({
    value: valueSchemas[sortBy],
    date: dateSchema,
    id: textSchema.pipe(z.string().min(1)),
    order: z.literal(`${sortBy} ${sortDir}`),
  });
  try {
    const content = Buffer.from(cursor.slice(PREFIX.length), 'base64url').toString();
    return schema.safeParse(JSON.parse(content)).data ?? null;
  } catch {
    return null;
  }
}

/** Matches the rows that come after the position. Follows the order of `GET /expenses`. */
export function isAfterPosition(
  { value, date, id }: ExpensePosition,
  sortBy: SortBy,
  sortDir: SortDir,
): Prisma.ExpenseWhereInput {
  const beyond = sortDir === 'asc' ? { gt: value } : { lt: value };
  const laterInDay = { date, id: { lt: id } };
  if (sortBy === 'date') {
    return { OR: [{ date: beyond }, laterInDay] };
  }

  const withValue = (filter: { gt: string } | { lt: string } | { equals: string }) =>
    ({
      description: { description: filter },
      category: { category: { name: filter } },
      amountArs: { amountArs: filter },
      paidBy: { paidByUser: { name: filter } },
    })[sortBy];
  return {
    OR: [
      withValue(beyond),
      { ...withValue({ equals: value }), OR: [{ date: { lt: date } }, laterInDay] },
    ],
  };
}
