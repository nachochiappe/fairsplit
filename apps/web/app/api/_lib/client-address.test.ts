import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CLIENT_ADDRESS_HEADER, TEST_SESSION_SECRET } from '@fairsplit/shared';

vi.mock('../../../lib/server-logger', () => ({ webLogger: { warn: vi.fn(), error: vi.fn() } }));

import { POST as linkAccount } from '../auth/link/route';
import { proxyPasskeyLoginStep } from '../auth/passkeys/_lib/login-proxy';
import { withClientAddress } from './client-address';

const incoming = (headers: Record<string, string>) =>
  new Request('http://localhost/api/auth/link', {
    method: 'POST',
    headers: { origin: 'http://localhost', ...headers },
    body: '{}',
  });

describe('client address for the API', () => {
  beforeEach(() => {
    vi.stubEnv('FAIRSPLIT_SESSION_SECRET', TEST_SESSION_SECRET);
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it('signs the address set by the platform', () => {
    const headers = withClientAddress(
      new Headers(),
      incoming({ 'x-vercel-forwarded-for': '203.0.113.7, 10.0.0.1' }),
      Date.parse('2026-01-01T00:00:00Z'),
    );

    // The same value is pinned in the API's test, so neither side can drift alone.
    expect(headers.get(CLIENT_ADDRESS_HEADER)).toBe(
      '1767225600.LE11q-4j-UsLUUUH82NhPBPf1JgLr2NFeVpwoLly-Fg.203.0.113.7',
    );
  });

  it('adds nothing for addresses the client could have made up', () => {
    const headers = withClientAddress(
      new Headers(),
      incoming({ 'x-forwarded-for': '203.0.113.7', [CLIENT_ADDRESS_HEADER]: 'forged' }),
    );
    expect(headers.has(CLIENT_ADDRESS_HEADER)).toBe(false);
  });

  it.each([
    ['magic link', linkAccount],
    [
      'passkey',
      (request: Request) => proxyPasskeyLoginStep(request, '/auth/passkeys/authentication/options'),
    ],
  ])('sends it with a %s sign-in', async (_label, signIn) => {
    const fetchMock = vi.fn<typeof fetch>(async () => Response.json({}));
    vi.stubGlobal('fetch', fetchMock);

    await signIn(incoming({ 'x-vercel-forwarded-for': '203.0.113.7' }));

    const headers = new Headers(fetchMock.mock.calls[0][1]?.headers);
    expect(headers.get(CLIENT_ADDRESS_HEADER)).toMatch(/^\d+\.[\w-]{43}\.203\.0\.113\.7$/);
  });
});
