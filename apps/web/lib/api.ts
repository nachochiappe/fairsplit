import { getCsrfCookieValueFromBrowser, SESSION_EXPIRED_PATH } from './session';
import type { CategoryIconKey } from '@fairsplit/shared';

export interface User {
  id: string;
  name: string;
  email: string | null;
  locale: AppLocale;
  createdAt: string;
}

export type AppLocale = 'es' | 'en';

export interface Income {
  id: string;
  month: string;
  userId: string;
  userName: string;
  description: string;
  amount: string;
  amountOriginal: string;
  amountArs: string;
  currencyCode: string;
  fxRateUsed: string;
}

export interface Expense {
  id: string;
  isOptimistic?: boolean;
  optimisticSource?: 'create' | 'clone' | 'update' | 'delete';
  month: string;
  date: string;
  description: string;
  categoryId: string;
  categoryName: string;
  superCategoryId: string | null;
  superCategoryName: string | null;
  superCategoryColor: string | null;
  amountOriginal: string;
  amountArs: string;
  currencyCode: string;
  fxRateUsed: string;
  paidByUserId: string;
  paidByUserName: string;
  fixed: {
    enabled: boolean;
    templateId: string | null;
  };
  installment: null | {
    seriesId: string;
    number: number;
    total: number;
    isGenerated: boolean;
    source?: string;
    /** The purchase total, when the series was entered as one. */
    originalTotalAmount?: string | null;
  };
}

export interface ExpenseListResponse {
  month: string;
  warnings: string[];
  expenses: Expense[];
  totals: {
    filteredSubtotalArs: string;
    bySection: {
      fixedArs: string;
      oneTimeArs: string;
      installmentArs: string;
    };
  } | null;
  pagination: {
    limit: number;
    nextCursor: string | null;
    hasMore: boolean;
    totalCount: number | null;
  } | null;
}
export interface ExpenseListQuery {
  search?: string;
  categoryId?: string;
  paidByUserId?: string;
  type?: 'oneTime' | 'fixed' | 'installment';
  sortBy?: 'date' | 'description' | 'category' | 'amountArs' | 'paidBy';
  sortDir?: 'asc' | 'desc';
  limit?: number;
  cursor?: string;
  includeCount?: boolean;
  includeTotals?: boolean;
}

export interface ExpenseMaterializationResponse {
  month: string;
  warnings: string[];
}

export interface Category {
  id: string;
  name: string;
  icon: CategoryIconKey;
  archivedAt: string | null;
  expenseCount: number;
  fixedExpenseCount: number;
  superCategoryId: string | null;
  superCategoryName: string | null;
  superCategoryColor: string | null;
}

export interface SuperCategory {
  id: string;
  name: string;
  slug: string;
  color: string;
  icon: CategoryIconKey;
  sortOrder: number;
  isSystem: boolean;
  archivedAt: string | null;
  categoryCount: number;
}

export interface ExchangeRate {
  id: string;
  month: string;
  currencyCode: string;
  rateToArs: string;
}

export interface SettlementResponse {
  month: string;
  splitMethod: 'income' | 'custom';
  totalIncome: string;
  totalExpenses: string;
  expenseRatio: string;
  splitPercentageByUser: Record<string, string>;
  fairShareByUser: Record<string, string>;
  paidByUser: Record<string, string>;
  differenceByUser: Record<string, string>;
  /** Missing when the API is older than this build. */
  transfers?: Array<{ fromUserId: string; toUserId: string; amount: string }>;
  transfer: null | { fromUserId: string; toUserId: string; amount: string };
  /** Members who count as 0% of a custom split because nobody has set their percentage. */
  userIdsWithoutPercentage?: string[];
}

export interface ExpenseCategoryTotal {
  categoryId: string;
  categoryName: string;
  superCategoryId: string | null;
  superCategoryName: string | null;
  superCategoryColor: string | null;
  superCategoryIcon: CategoryIconKey | null;
  totalArs: string;
}

export interface ExpenseTotalsResponse {
  month: string;
  warnings: string[];
  totalArs: string;
  byCategory: ExpenseCategoryTotal[];
  byUser: Record<string, string>;
}

export interface PersonalBudgetSettings {
  enabled: boolean;
  fixedCommitments: string;
  savingsTarget: string;
  safetyBuffer: string;
  averagingMonths: number;
}

export interface PersonalBudgetForecastResponse {
  month: string;
  configured: boolean;
  settings: PersonalBudgetSettings;
  monthlyIncome: string;
  historicalAverageSharedExpenses: string;
  projectedSharedExpenses: string;
  splitPercentage: string;
  projectedFairShare: string;
  alreadyPaid: string;
  remainingSharedReserve: string;
  fixedCommitments: string;
  savingsTarget: string;
  safetyBuffer: string;
  availableForPersonalUse: string;
  historyMonthsRequested: number;
  historyMonthsUsed: number;
  confidence: 'none' | 'low' | 'medium' | 'high';
}

export interface HouseholdSetupStatus {
  needsHouseholdSetup: boolean;
  decisionLocked: boolean;
}

export interface AuthLinkResponse {
  user: {
    id: string;
    name: string;
    email: string | null;
    authUserId: string | null;
    locale: AppLocale;
    householdId: string | null;
    onboardingHouseholdDecisionAt: string | null;
    createdAt: string;
  };
  household: { id: string; name: string; createdAt: string } | null;
  created?: boolean;
  needsHouseholdSetup: boolean;
}

export interface HouseholdInvite {
  code: string;
  expiresAt: string;
}

export interface HouseholdSplitPolicy {
  method: 'income' | 'custom';
  shares: Array<{
    userId: string;
    userName: string;
    percentage: string;
    /** Set when the 0% shown was never saved, because the member joined later. */
    percentageMissing?: boolean;
  }>;
}

export interface Passkey {
  id: string;
  label: string;
  deviceType: string;
  backedUp: boolean;
  createdAt: string;
  lastUsedAt: string | null;
}

export interface PasskeyListResponse {
  configured: boolean;
  passkeys: Passkey[];
}

export interface IntegrationToken {
  id: string;
  name: string;
  tokenPrefix: string;
  createdAt: string;
  lastUsedAt: string | null;
}

export interface CreatedIntegrationToken extends IntegrationToken {
  token: string;
}

const API_BASE_URL = process.env.NEXT_PUBLIC_API_BASE_URL ?? 'http://localhost:4000/api';
const OPTIMISTIC_EXPENSE_ID_PREFIX = 'optimistic:expense:';
type NextRequestInit = RequestInit & { next?: { revalidate?: number; tags?: string[] } };

export function createOptimisticExpenseId(): string {
  return `${OPTIMISTIC_EXPENSE_ID_PREFIX}${crypto.randomUUID()}`;
}

export function isOptimisticExpenseId(id: string): boolean {
  return id.startsWith(OPTIMISTIC_EXPENSE_ID_PREFIX);
}

/** An API response that carried a status, so callers can react to 401 specifically. */
export class ApiError extends Error {
  readonly status: number;

  constructor(message: string, status: number) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
  }
}

/**
 * True when the API rejected our session token. The cookie can still be
 * signature-valid and unexpired at this point — logging out anywhere revokes
 * every session for the account — so the only recovery is to sign in again.
 */
export function isSessionExpiredError(error: unknown): boolean {
  return error instanceof ApiError && error.status === 401;
}

let sessionExpiredRedirectStarted = false;

/**
 * Browser half of 401 recovery. `/session-expired` clears the cookies the
 * proxy would otherwise keep trusting and sends the user to sign in.
 */
function startSessionExpiredRedirect(): void {
  if (typeof window === 'undefined' || sessionExpiredRedirectStarted) {
    return;
  }
  sessionExpiredRedirectStarted = true;
  window.location.replace(SESSION_EXPIRED_PATH);
}

async function fetchFromApi(input: string, init?: RequestInit): Promise<Response> {
  try {
    const headers = new Headers(init?.headers ?? {});
    let endpoint = input;
    const method = (init?.method ?? 'GET').toUpperCase();

    if (typeof window !== 'undefined') {
      const isReadRequest = method === 'GET' || method === 'HEAD';
      if (input.startsWith(API_BASE_URL)) {
        const upstreamPath = input.slice(API_BASE_URL.length);
        if (upstreamPath.startsWith('/')) {
          endpoint = isReadRequest
            ? `/api/read?path=${encodeURIComponent(upstreamPath)}`
            : `/api${upstreamPath}`;
        }
      }

      if (!isReadRequest) {
        const csrf = getCsrfCookieValueFromBrowser();
        if (csrf) {
          headers.set('x-fairsplit-csrf', csrf);
        }
      }
    }

    return await fetch(endpoint, {
      ...init,
      headers,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unknown network error';
    throw new Error(`Unable to reach API at ${API_BASE_URL}. ${message}`);
  }
}

/**
 * Turns a failed response into an `ApiError`. The status has to survive the
 * throw: a 401 means the session is gone and the caller should send the user to
 * sign in again, which is indistinguishable from a backend outage once the
 * status is dropped.
 */
async function throwApiError(response: Response, fallbackMessage: string): Promise<never> {
  const payload = (await response.json().catch(() => null)) as { error?: unknown } | null;
  const message = typeof payload?.error === 'string' ? payload.error : fallbackMessage;

  if (response.status === 401) {
    startSessionExpiredRedirect();
  }

  throw new ApiError(message, response.status);
}

async function parseResponse<T>(response: Response): Promise<T> {
  if (!response.ok) {
    await throwApiError(response, 'Request failed');
  }

  return response.json() as Promise<T>;
}

export async function getUsers(init?: NextRequestInit): Promise<User[]> {
  const response = await fetchFromApi(`${API_BASE_URL}/users`, init ?? { cache: 'no-store' });
  return parseResponse<User[]>(response);
}

export async function getUser(id: string, init?: NextRequestInit): Promise<User> {
  const response = await fetchFromApi(
    `${API_BASE_URL}/users/${encodeURIComponent(id)}`,
    init ?? { cache: 'no-store' },
  );
  return parseResponse<User>(response);
}

export async function updateUser(
  id: string,
  payload: { name?: string; locale?: AppLocale },
): Promise<User> {
  const response = await fetchFromApi(`${API_BASE_URL}/users/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  return parseResponse<User>(response);
}

export async function getMonths(init?: NextRequestInit): Promise<string[]> {
  const response = await fetchFromApi(`${API_BASE_URL}/months`, init ?? { cache: 'no-store' });
  return parseResponse<string[]>(response);
}

export async function getIncomes(month: string, init?: NextRequestInit): Promise<Income[]> {
  const response = await fetchFromApi(
    `${API_BASE_URL}/incomes?month=${encodeURIComponent(month)}`,
    init ?? { cache: 'no-store' },
  );
  return parseResponse<Income[]>(response);
}

export interface IncomeEntryInput {
  description: string;
  amount: number;
  currencyCode?: string;
  fxRate?: number;
}

export async function createIncome(
  payload: IncomeEntryInput & { month: string; userId: string },
): Promise<Income> {
  const response = await fetchFromApi(`${API_BASE_URL}/incomes`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  return parseResponse<Income>(response);
}

export async function updateIncome(id: string, payload: IncomeEntryInput): Promise<Income> {
  const response = await fetchFromApi(`${API_BASE_URL}/incomes/${encodeURIComponent(id)}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  return parseResponse<Income>(response);
}

export async function deleteIncome(id: string): Promise<void> {
  const response = await fetchFromApi(`${API_BASE_URL}/incomes/${encodeURIComponent(id)}`, {
    method: 'DELETE',
  });
  if (!response.ok) {
    await throwApiError(response, 'Delete failed');
  }
}

/** Replaces everything the user has in the month, including what others added meanwhile. */
export async function replaceIncomesForUser(payload: {
  month: string;
  userId: string;
  entries: IncomeEntryInput[];
}): Promise<Income[]> {
  const response = await fetchFromApi(`${API_BASE_URL}/incomes`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });

  return parseResponse<Income[]>(response);
}

export async function getExpenses(
  month: string,
  query?: ExpenseListQuery,
  init?: NextRequestInit,
): Promise<ExpenseListResponse> {
  const params = new URLSearchParams({ month });
  if (query?.search?.trim()) {
    params.set('search', query.search.trim());
  }
  if (query?.categoryId) {
    params.set('categoryId', query.categoryId);
  }
  if (query?.paidByUserId) {
    params.set('paidByUserId', query.paidByUserId);
  }
  if (query?.type) {
    params.set('type', query.type);
  }
  if (query?.sortBy) {
    params.set('sortBy', query.sortBy);
  }
  if (query?.sortDir) {
    params.set('sortDir', query.sortDir);
  }
  if (query?.limit) {
    params.set('limit', String(query.limit));
  }
  if (query?.cursor) {
    params.set('cursor', query.cursor);
  }
  if (query?.includeCount !== undefined) {
    params.set('includeCount', String(query.includeCount));
  }
  if (query?.includeTotals !== undefined) {
    params.set('includeTotals', String(query.includeTotals));
  }
  const response = await fetchFromApi(
    `${API_BASE_URL}/expenses?${params.toString()}`,
    init ?? { cache: 'no-store' },
  );
  return parseResponse<ExpenseListResponse>(response);
}

export async function materializeExpenseMonth(
  month: string,
): Promise<ExpenseMaterializationResponse> {
  const response = await fetchFromApi(`${API_BASE_URL}/expenses/materialize`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ month }),
  });

  return parseResponse<ExpenseMaterializationResponse>(response);
}

export async function getExpenseDescriptionSuggestions(
  query: string,
  init?: NextRequestInit,
): Promise<string[]> {
  const params = new URLSearchParams({ q: query.trim() });
  const response = await fetchFromApi(
    `${API_BASE_URL}/expense-description-suggestions?${params.toString()}`,
    init ?? { cache: 'no-store' },
  );
  return parseResponse<string[]>(response);
}

export async function createExpense(payload: {
  month: string;
  date: string;
  description: string;
  categoryId: string;
  amount?: number;
  currencyCode?: string;
  fxRate?: number;
  paidByUserId: string;
  fixed?: {
    enabled: boolean;
  };
  installment?: {
    enabled: boolean;
    count?: number;
    entryMode?: 'perInstallment' | 'total';
    perInstallmentAmount?: number;
    totalAmount?: number;
  };
}): Promise<Expense> {
  const response = await fetchFromApi(`${API_BASE_URL}/expenses`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });

  return parseResponse<Expense>(response);
}

export async function updateExpense(
  id: string,
  payload: Partial<{
    month: string;
    date: string;
    description: string;
    categoryId: string;
    amount: number;
    currencyCode: string;
    fxRate: number;
    paidByUserId: string;
    fixed: {
      enabled: boolean;
    };
    installment: {
      enabled: boolean;
      count?: number;
      entryMode?: 'perInstallment' | 'total';
      perInstallmentAmount?: number;
      totalAmount?: number;
    };
    applyScope: 'single' | 'future' | 'all';
    applyToFuture: boolean;
  }>,
): Promise<Expense> {
  const response = await fetchFromApi(`${API_BASE_URL}/expenses/${encodeURIComponent(id)}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });

  return parseResponse<Expense>(response);
}

export async function deleteExpense(
  id: string,
  applyScope?: 'single' | 'future' | 'all',
): Promise<void> {
  const response = await fetchFromApi(`${API_BASE_URL}/expenses/${encodeURIComponent(id)}`, {
    method: 'DELETE',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(applyScope ? { applyScope } : {}),
  });
  if (!response.ok) {
    await throwApiError(response, 'Delete failed');
  }
}

export async function getCategories(init?: NextRequestInit): Promise<Category[]> {
  const response = await fetchFromApi(`${API_BASE_URL}/categories`, init ?? { cache: 'no-store' });
  return parseResponse<Category[]>(response);
}

export async function createCategory(payload: {
  name: string;
  icon: CategoryIconKey;
  superCategoryId?: string | null;
}): Promise<Category> {
  const response = await fetchFromApi(`${API_BASE_URL}/categories`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });

  return parseResponse<Category>(response);
}

export async function updateCategory(
  id: string,
  payload: Partial<{ name: string; icon: CategoryIconKey }>,
): Promise<Category> {
  const response = await fetchFromApi(`${API_BASE_URL}/categories/${encodeURIComponent(id)}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });

  return parseResponse<Category>(response);
}

export async function archiveCategory(
  id: string,
  payload?: { replacementCategoryId?: string },
): Promise<void> {
  const response = await fetchFromApi(
    `${API_BASE_URL}/categories/${encodeURIComponent(id)}/archive`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload ?? {}),
    },
  );

  if (!response.ok) {
    await throwApiError(response, 'Archive failed');
  }
}

export async function unarchiveCategory(id: string): Promise<void> {
  const response = await fetchFromApi(
    `${API_BASE_URL}/categories/${encodeURIComponent(id)}/unarchive`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    },
  );

  if (!response.ok) {
    await throwApiError(response, 'Unarchive failed');
  }
}

export async function assignCategorySuperCategory(
  categoryId: string,
  payload: { superCategoryId: string | null },
): Promise<Category> {
  const response = await fetchFromApi(
    `${API_BASE_URL}/categories/${encodeURIComponent(categoryId)}/super-category`,
    {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    },
  );

  return parseResponse<Category>(response);
}

export async function getSuperCategories(init?: NextRequestInit): Promise<SuperCategory[]> {
  const response = await fetchFromApi(
    `${API_BASE_URL}/super-categories`,
    init ?? { cache: 'no-store' },
  );
  return parseResponse<SuperCategory[]>(response);
}

export async function createSuperCategory(payload: {
  name: string;
  color?: string;
  icon?: CategoryIconKey;
  sortOrder?: number;
}): Promise<SuperCategory> {
  const response = await fetchFromApi(`${API_BASE_URL}/super-categories`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });

  return parseResponse<SuperCategory>(response);
}

export async function updateSuperCategory(
  id: string,
  payload: Partial<{ name: string; color: string; icon: CategoryIconKey; sortOrder: number }>,
): Promise<SuperCategory> {
  const response = await fetchFromApi(
    `${API_BASE_URL}/super-categories/${encodeURIComponent(id)}`,
    {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    },
  );

  return parseResponse<SuperCategory>(response);
}

export async function archiveSuperCategory(
  id: string,
  payload?: { replacementSuperCategoryId?: string },
): Promise<void> {
  const response = await fetchFromApi(
    `${API_BASE_URL}/super-categories/${encodeURIComponent(id)}/archive`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload ?? {}),
    },
  );

  if (!response.ok) {
    await throwApiError(response, 'Archive failed');
  }
}

export async function getExchangeRates(
  month: string,
  init?: NextRequestInit,
): Promise<ExchangeRate[]> {
  const response = await fetchFromApi(
    `${API_BASE_URL}/exchange-rates?month=${encodeURIComponent(month)}`,
    init ?? { cache: 'no-store' },
  );
  return parseResponse<ExchangeRate[]>(response);
}

export async function upsertExchangeRate(payload: {
  month: string;
  currencyCode: string;
  rateToArs: number;
}): Promise<ExchangeRate> {
  const response = await fetchFromApi(`${API_BASE_URL}/exchange-rates`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });

  return parseResponse<ExchangeRate>(response);
}

export async function getSettlement(
  month: string,
  init?: NextRequestInit,
): Promise<SettlementResponse> {
  const params = new URLSearchParams({ month });
  const response = await fetchFromApi(
    `${API_BASE_URL}/settlement?${params.toString()}`,
    init ?? { cache: 'no-store' },
  );
  return parseResponse<SettlementResponse>(response);
}

export async function getExpenseTotals(
  month: string,
  init?: NextRequestInit,
): Promise<ExpenseTotalsResponse> {
  const params = new URLSearchParams({ month });
  const response = await fetchFromApi(
    `${API_BASE_URL}/expense-totals?${params.toString()}`,
    init ?? { cache: 'no-store' },
  );
  return parseResponse<ExpenseTotalsResponse>(response);
}

export async function getPersonalBudgetForecast(
  month: string,
  init?: NextRequestInit,
): Promise<PersonalBudgetForecastResponse> {
  const params = new URLSearchParams({ month });
  const response = await fetchFromApi(
    `${API_BASE_URL}/personal-budget?${params.toString()}`,
    init ?? { cache: 'no-store' },
  );
  return parseResponse<PersonalBudgetForecastResponse>(response);
}

export async function updatePersonalBudgetPlan(payload: {
  enabled: boolean;
  fixedCommitments: number;
  savingsTarget: number;
  safetyBuffer: number;
  averagingMonths: number;
}): Promise<PersonalBudgetSettings> {
  const response = await fetchFromApi(`${API_BASE_URL}/personal-budget`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  return parseResponse<PersonalBudgetSettings>(response);
}

export async function getHouseholdSetupStatus(
  init?: NextRequestInit,
): Promise<HouseholdSetupStatus> {
  const response = await fetchFromApi(
    `${API_BASE_URL}/household/setup-status`,
    init ?? { cache: 'no-store' },
  );
  return parseResponse<HouseholdSetupStatus>(response);
}

export async function getHouseholdSplitPolicy(
  init?: NextRequestInit,
): Promise<HouseholdSplitPolicy> {
  const response = await fetchFromApi(
    `${API_BASE_URL}/household/split-policy`,
    init ?? { cache: 'no-store' },
  );
  return parseResponse<HouseholdSplitPolicy>(response);
}

export async function updateHouseholdSplitPolicy(payload: {
  method: HouseholdSplitPolicy['method'];
  shares: Array<{ userId: string; percentage: number }>;
}): Promise<HouseholdSplitPolicy> {
  const response = await fetchFromApi(`${API_BASE_URL}/household/split-policy`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  return parseResponse<HouseholdSplitPolicy>(response);
}

export async function createHouseholdInvite(init?: NextRequestInit): Promise<HouseholdInvite> {
  const response = await fetchFromApi(`${API_BASE_URL}/household/invites`, {
    ...(init ?? {}),
    method: 'POST',
    headers: { ...(init?.headers ?? {}), 'Content-Type': 'application/json' },
    body: JSON.stringify({}),
  });
  return parseResponse<HouseholdInvite>(response);
}

export async function joinHouseholdWithCode(
  code: string,
  init?: NextRequestInit,
): Promise<AuthLinkResponse> {
  const response = await fetchFromApi(`${API_BASE_URL}/household/join-with-code`, {
    ...(init ?? {}),
    method: 'POST',
    headers: { ...(init?.headers ?? {}), 'Content-Type': 'application/json' },
    body: JSON.stringify({ code }),
  });
  return parseResponse<AuthLinkResponse>(response);
}

export async function getPasskeys(init?: NextRequestInit): Promise<PasskeyListResponse> {
  const response = await fetchFromApi(
    `${API_BASE_URL}/auth/passkeys`,
    init ?? { cache: 'no-store' },
  );
  return parseResponse<PasskeyListResponse>(response);
}

export async function deletePasskey(id: string): Promise<void> {
  const response = await fetchFromApi(`${API_BASE_URL}/auth/passkeys/${encodeURIComponent(id)}`, {
    method: 'DELETE',
  });
  if (!response.ok) {
    await throwApiError(response, 'Failed to remove passkey');
  }
}

export async function getIntegrationTokens(init?: NextRequestInit): Promise<IntegrationToken[]> {
  const response = await fetchFromApi(
    `${API_BASE_URL}/integration-tokens`,
    init ?? { cache: 'no-store' },
  );
  return parseResponse<IntegrationToken[]>(response);
}

export async function createIntegrationToken(name: string): Promise<CreatedIntegrationToken> {
  const response = await fetchFromApi(`${API_BASE_URL}/integration-tokens`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name }),
  });
  return parseResponse<CreatedIntegrationToken>(response);
}

export async function deleteIntegrationToken(id: string): Promise<void> {
  const response = await fetchFromApi(
    `${API_BASE_URL}/integration-tokens/${encodeURIComponent(id)}`,
    {
      method: 'DELETE',
    },
  );
  if (!response.ok) {
    await throwApiError(response, 'Failed to revoke integration token');
  }
}

/**
 * Picks up a household choice made on another device. The new session travels in the
 * cookie; the response only says whether there is still something to choose.
 */
export async function refreshSession(): Promise<{ needsHouseholdSetup: boolean }> {
  const response = await fetchFromApi(`${API_BASE_URL}/auth/session/refresh`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({}),
  });
  return parseResponse<{ needsHouseholdSetup: boolean }>(response);
}

export async function skipHouseholdSetup(init?: NextRequestInit): Promise<AuthLinkResponse> {
  const response = await fetchFromApi(`${API_BASE_URL}/household/skip-setup`, {
    ...(init ?? {}),
    method: 'POST',
    headers: { ...(init?.headers ?? {}), 'Content-Type': 'application/json' },
    body: JSON.stringify({}),
  });
  return parseResponse<AuthLinkResponse>(response);
}
