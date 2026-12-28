import { z } from 'zod';
import {
  MAX_DESCRIPTION_LENGTH,
  MAX_FX_RATE,
  MAX_INSTALLMENT_COUNT,
  MAX_MONEY_AMOUNT,
} from '@fairsplit/shared';
import type { createExpense, Expense, updateExpense } from '../../lib/api';
import { addMonths } from '../../lib/month';

export const supportedCurrencyCodes = ['ARS', 'USD', 'EUR'] as const;
export type SupportedCurrencyCode = (typeof supportedCurrencyCodes)[number];
export const currencyCodeSchema = z.enum(supportedCurrencyCodes);
export const DEFAULT_CURRENCY_CODE: SupportedCurrencyCode = 'ARS';

export function getTodayDateInputValue() {
  const now = new Date();
  const timezoneOffsetMs = now.getTimezoneOffset() * 60_000;
  return new Date(now.getTime() - timezoneOffsetMs).toISOString().slice(0, 10);
}

export function shiftDateInputValue(value: string, days: number) {
  const date = new Date(`${value}T12:00:00`);
  date.setDate(date.getDate() + days);

  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

export function dateInputValueToMonth(value: string) {
  return value.slice(0, 7);
}

interface ResolveExpenseMonthOptions {
  selectedMonth: string;
  date: string;
  nextMonthExpense: boolean;
}

export function resolveExpenseMonth({
  selectedMonth,
  date,
  nextMonthExpense,
}: ResolveExpenseMonthOptions) {
  return nextMonthExpense ? addMonths(selectedMonth, 1) : dateInputValueToMonth(date);
}

export function toSupportedCurrencyCode(value: string): SupportedCurrencyCode {
  const normalizedValue = value.trim().toUpperCase();
  return supportedCurrencyCodes.includes(normalizedValue as SupportedCurrencyCode)
    ? (normalizedValue as SupportedCurrencyCode)
    : DEFAULT_CURRENCY_CODE;
}

export function getDayFromDateInput(value: string): number | null {
  const date = new Date(`${value}T00:00:00`);
  return Number.isNaN(date.getTime()) ? null : date.getDate();
}

export const expenseSchema = z
  .object({
    date: z.string().date(),
    description: z.string().trim().min(1).max(MAX_DESCRIPTION_LENGTH),
    categoryId: z.string().min(1),
    amount: z.coerce.number().finite().min(0).max(MAX_MONEY_AMOUNT).optional(),
    currencyCode: currencyCodeSchema,
    fxRate: z.coerce.number().finite().gt(0).max(MAX_FX_RATE).optional(),
    paidByUserId: z.string().min(1),
    fixedEnabled: z.boolean().default(false),
    nextMonthExpense: z.boolean().default(false),
    applyToFuture: z.boolean().default(true),
    installmentEnabled: z.boolean().default(false),
    installmentCount: z.coerce.number().int().min(2).max(MAX_INSTALLMENT_COUNT).optional(),
    installmentEntryMode: z.enum(['perInstallment', 'total']).optional(),
    totalAmount: z.coerce.number().finite().min(0).max(MAX_MONEY_AMOUNT).optional(),
  })
  .superRefine((value, ctx) => {
    if (!value.installmentEnabled && value.amount === undefined) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'Amount is required',
        path: ['amount'],
      });
    }

    if (!value.installmentEnabled) {
      return;
    }

    if (!value.installmentCount) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'Installment count is required',
        path: ['installmentCount'],
      });
    }

    if (!value.installmentEntryMode) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'Entry mode is required',
        path: ['installmentEntryMode'],
      });
      return;
    }

    if (value.installmentEntryMode === 'perInstallment' && value.amount === undefined) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'Per-installment amount is required',
        path: ['amount'],
      });
    }

    if (value.installmentEntryMode === 'total' && value.totalAmount === undefined) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'Total amount is required',
        path: ['totalAmount'],
      });
    }
  });

export type ExpenseForm = z.infer<typeof expenseSchema>;

export function resolveInstallmentTotalAmountOnEnable({
  amount,
  installmentEntryMode,
  totalAmount,
}: Pick<ExpenseForm, 'amount' | 'installmentEntryMode' | 'totalAmount'>) {
  if (installmentEntryMode !== 'total' || totalAmount !== undefined) {
    return totalAmount;
  }

  return typeof amount === 'number' && Number.isFinite(amount) ? amount : totalAmount;
}

interface CreateExpenseFormDefaultsOptions {
  categoryId: string;
  paidByUserId: string;
}

export function createExpenseFormDefaults({
  categoryId,
  paidByUserId,
}: CreateExpenseFormDefaultsOptions): ExpenseForm {
  return {
    date: getTodayDateInputValue(),
    description: '',
    categoryId,
    amount: undefined,
    currencyCode: DEFAULT_CURRENCY_CODE,
    fxRate: 1,
    paidByUserId,
    fixedEnabled: false,
    nextMonthExpense: false,
    applyToFuture: true,
    installmentEnabled: false,
    installmentCount: 2,
    installmentEntryMode: 'total',
    totalAmount: undefined,
  };
}

/** The form as it opens for an existing expense, which is also what an edit is compared with. */
export function toExpenseFormValues(expense: Expense): ExpenseForm {
  const originalTotalAmount = expense.installment?.originalTotalAmount ?? null;

  return {
    date: expense.date,
    description: expense.description,
    categoryId: expense.categoryId,
    amount: Number(expense.amountOriginal),
    currencyCode: toSupportedCurrencyCode(expense.currencyCode),
    fxRate: Number(expense.fxRateUsed),
    paidByUserId: expense.paidByUserId,
    fixedEnabled: expense.fixed.enabled,
    // Later installments keep the purchase date, so their month says nothing here.
    nextMonthExpense:
      !expense.installment && expense.month === addMonths(dateInputValueToMonth(expense.date), 1),
    applyToFuture: expense.fixed.enabled,
    installmentEnabled: Boolean(expense.installment),
    installmentCount: expense.installment?.total ?? 2,
    installmentEntryMode:
      expense.installment && originalTotalAmount === null ? 'perInstallment' : 'total',
    totalAmount: originalTotalAmount === null ? undefined : Number(originalTotalAmount),
  };
}

type InstallmentInput = NonNullable<Parameters<typeof createExpense>[0]['installment']>;

export function toInstallmentInput(values: ExpenseForm): InstallmentInput {
  const isTotal = values.installmentEntryMode === 'total';
  return {
    enabled: true,
    count: values.installmentCount,
    entryMode: values.installmentEntryMode,
    perInstallmentAmount: isTotal ? undefined : values.amount,
    totalAmount: isTotal ? values.totalAmount : undefined,
  };
}

export type ExpenseUpdatePayload = Parameters<typeof updateExpense>[1];

/**
 * Only what the user changed. An edit can reach other months of a series, and there
 * a repeated field is not harmless: it replaces values that differ per month, such
 * as an amount rounded to add up to a total or the exchange rate of the purchase.
 */
export function buildExpenseUpdate(expense: Expense, values: ExpenseForm): ExpenseUpdatePayload {
  const initial = toExpenseFormValues(expense);
  const payload: ExpenseUpdatePayload = {};

  if (values.date !== initial.date) {
    payload.date = values.date;
  }
  if (values.description !== initial.description) {
    payload.description = values.description;
  }
  if (values.categoryId !== initial.categoryId) {
    payload.categoryId = values.categoryId;
  }
  if (values.paidByUserId !== initial.paidByUserId) {
    payload.paidByUserId = values.paidByUserId;
  }

  if (
    !expense.installment &&
    (values.date !== initial.date || values.nextMonthExpense !== initial.nextMonthExpense)
  ) {
    // Unlike a new expense, an existing one may be open in a month other than the one
    // it was entered from, so the toggle counts from the date. The month is sent even
    // if it stays the same: a date on its own takes the expense along to its month.
    payload.month = addMonths(dateInputValueToMonth(values.date), values.nextMonthExpense ? 1 : 0);
  }
  const monthChanged = payload.month !== undefined && payload.month !== expense.month;

  if (
    values.currencyCode !== initial.currencyCode ||
    (monthChanged && values.currencyCode !== DEFAULT_CURRENCY_CODE)
  ) {
    payload.currencyCode = values.currencyCode;
    payload.fxRate = values.fxRate;
  } else if (values.currencyCode !== DEFAULT_CURRENCY_CODE && values.fxRate !== initial.fxRate) {
    payload.fxRate = values.fxRate;
  }

  if (!values.installmentEnabled) {
    if (values.amount !== initial.amount) {
      payload.amount = values.amount;
    }
  } else if (
    !expense.installment ||
    values.installmentCount !== initial.installmentCount ||
    values.installmentEntryMode !== initial.installmentEntryMode ||
    (values.installmentEntryMode === 'total'
      ? values.totalAmount !== initial.totalAmount
      : values.amount !== initial.amount)
  ) {
    payload.installment = toInstallmentInput(values);
  }

  return payload;
}
