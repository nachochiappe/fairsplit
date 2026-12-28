import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CSRF_COOKIE, SESSION_COOKIE } from '../../lib/session';

vi.mock('../../lib/server-logger', () => ({ webLogger: { error: vi.fn() } }));

import { POST } from './route';

const upstream = vi.fn<typeof fetch>();

function submit(fields: Record<string, string>, cookie = `${SESSION_COOKIE}=signed-token`) {
  return POST(
    new Request('https://fairsplit.example/logout', {
      method: 'POST',
      headers: { cookie, 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(fields),
    }),
  );
}

/** What the route asked the API for. */
function sentRequest() {
  expect(upstream).toHaveBeenCalledTimes(1);
  const [url, init] = upstream.mock.calls[0];
  const headers = new Headers(init?.headers);
  expect(headers.get('x-fairsplit-session')).toBe('signed-token');
  return {
    path: new URL(String(url)).pathname,
    body: init?.body ? JSON.parse(String(init.body)) : undefined,
    contentType: headers.get('content-type'),
  };
}

const clearedCookies = (response: Response) =>
  response.headers.getSetCookie().filter((cookie) => /max-age=0/i.test(cookie)).length;

describe('POST /logout', () => {
  beforeEach(() => {
    upstream.mockReset().mockResolvedValue(new Response(null, { status: 204 }));
    vi.stubGlobal('fetch', upstream);
  });
  afterEach(() => vi.unstubAllGlobals());

  it('signs out this device only by default', async () => {
    const response = await submit({});

    expect(sentRequest()).toEqual({ path: '/api/auth/logout', body: undefined, contentType: null });
    expect(response.status).toBe(303);
    expect(response.headers.get('location')).toBe('https://fairsplit.example/login');
    expect(clearedCookies(response)).toBe(2);
  });

  it('signs out everywhere without touching integrations unless asked to', async () => {
    const response = await submit({ scope: 'all' });

    expect(sentRequest()).toEqual({
      path: '/api/auth/logout-all',
      body: undefined,
      contentType: null,
    });
    expect(response.headers.get('location')).toBe('https://fairsplit.example/login');
  });

  it('passes on that integrations have to be disconnected too', async () => {
    await submit({ scope: 'all', revokeIntegrationTokens: 'true' });

    expect(sentRequest()).toEqual({
      path: '/api/auth/logout-all',
      body: { revokeIntegrationTokens: true },
      contentType: 'application/json',
    });
  });

  it('never disconnects integrations when signing out one device', async () => {
    await submit({ revokeIntegrationTokens: 'true' });

    expect(sentRequest()).toEqual({ path: '/api/auth/logout', body: undefined, contentType: null });
  });

  it.each([
    ['fails', () => upstream.mockResolvedValue(new Response(null, { status: 503 }))],
    ['cannot be reached', () => upstream.mockRejectedValue(new TypeError('fetch failed'))],
  ])('says so instead of pretending when signing out everywhere %s', async (_label, breakApi) => {
    breakApi();

    const response = await submit({ scope: 'all', revokeIntegrationTokens: 'true' });

    expect(response.status).toBe(303);
    expect(response.headers.get('location')).toBe(
      'https://fairsplit.example/settings?logout=failed#settings-security',
    );
    expect(clearedCookies(response)).toBe(0);
  });

  it('still signs out this device when the API is down', async () => {
    upstream.mockRejectedValue(new TypeError('fetch failed'));

    const response = await submit({});

    expect(response.headers.get('location')).toBe('https://fairsplit.example/login');
    expect(clearedCookies(response)).toBe(2);
  });

  it('goes to the login page when the session is already over', async () => {
    upstream.mockResolvedValue(new Response(null, { status: 401 }));

    const response = await submit(
      { scope: 'all' },
      `${SESSION_COOKIE}=signed-token; ${CSRF_COOKIE}=x`,
    );

    expect(response.headers.get('location')).toBe('https://fairsplit.example/login');
    expect(clearedCookies(response)).toBe(2);
  });
});
