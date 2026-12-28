const MONTH_PATTERN = /^\d{4}-(0[1-9]|1[0-2])$/;

/** ARS is the base currency, so months begin and end in Argentina, wherever the server runs. */
const HOUSEHOLD_TIME_ZONE = 'America/Argentina/Buenos_Aires';

export const getCurrentMonth = (now: Date = new Date()): string => {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: HOUSEHOLD_TIME_ZONE,
    year: 'numeric',
    month: '2-digit',
  }).formatToParts(now);
  const valueOf = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((part) => part.type === type)?.value;
  return `${valueOf('year')}-${valueOf('month')}`;
};

/** The `month` of a page URL, or the current month when it is missing or not a month. */
export const resolveMonthParam = (
  value: string | string[] | undefined,
  now: Date = new Date(),
): string =>
  typeof value === 'string' && MONTH_PATTERN.test(value) ? value : getCurrentMonth(now);

export const addMonths = (monthValue: string, offset: number): string => {
  const [yearPart, monthPart] = monthValue.split('-');
  const year = Number(yearPart);
  const monthIndex = Number(monthPart) - 1;

  if (!Number.isInteger(year) || !Number.isInteger(monthIndex)) {
    return monthValue;
  }

  const date = new Date(Date.UTC(year, monthIndex, 1));
  date.setUTCMonth(date.getUTCMonth() + offset);
  const nextMonth = String(date.getUTCMonth() + 1).padStart(2, '0');
  return `${date.getUTCFullYear()}-${nextMonth}`;
};
