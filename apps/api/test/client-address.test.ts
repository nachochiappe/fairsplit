import express from 'express';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { CLIENT_ADDRESS_HEADER, TEST_SESSION_SECRET } from '@fairsplit/shared';
import { createApp } from '../src/app';
import { signClientAddress, verifyClientAddress } from '../src/lib/client-address';
import { createRateLimit, requestClientKey } from '../src/lib/rate-limit';

const now = () => Math.floor(Date.now() / 1000);
const signed = (address: string, issuedAt = now(), secret = TEST_SESSION_SECRET) =>
  signClientAddress(address, issuedAt, secret);

describe('client address header', () => {
  it('returns the address the web server signed', () => {
    expect(verifyClientAddress(signed('203.0.113.7'), TEST_SESSION_SECRET)).toBe('203.0.113.7');
    expect(verifyClientAddress(signed('2001:db8::7'), TEST_SESSION_SECRET)).toBe('2001:db8::7');
  });

  it('accepts what the web server produces', () => {
    // The same value is pinned in the web app's test, so neither side can drift alone.
    expect(
      verifyClientAddress(
        '1767225600.LE11q-4j-UsLUUUH82NhPBPf1JgLr2NFeVpwoLly-Fg.203.0.113.7',
        TEST_SESSION_SECRET,
        Date.parse('2026-01-01T00:01:00Z'),
      ),
    ).toBe('203.0.113.7');
  });

  it.each([
    ['missing', undefined],
    ['unsigned', '203.0.113.7'],
    ['signed with another secret', signed('203.0.113.7', now(), 'x'.repeat(40))],
    ['changed after signing', signed('203.0.113.7').replace('203.0.113.7', '203.0.113.8')],
    ['expired', signed('203.0.113.7', now() - 600)],
    ['dated in the future', signed('203.0.113.7', now() + 600)],
    ['not an address', signed('dead.beef')],
  ])('ignores a header that is %s', (_label, header) => {
    expect(verifyClientAddress(header, TEST_SESSION_SECRET)).toBeNull();
  });
});

describe('rate limit per client', () => {
  function limitedApp() {
    const app = express();
    app.get(
      '/',
      createRateLimit({ limit: 1, windowMs: 60_000, key: requestClientKey }),
      (_request, response) => response.json({ ok: true }),
    );
    return async (header?: string) => {
      const call = request(app).get('/');
      return (header ? await call.set(CLIENT_ADDRESS_HEADER, header) : await call).status;
    };
  }

  it('counts each signed address separately', async () => {
    const call = limitedApp();
    expect(await call(signed('203.0.113.1'))).toBe(200);
    expect(await call(signed('203.0.113.1'))).toBe(429);
    expect(await call(signed('203.0.113.2'))).toBe(200);
  });

  it('counts an IPv6 subscriber once, whichever address of theirs is used', async () => {
    const call = limitedApp();
    expect(await call(signed('2001:db8:1:2::1'))).toBe(200);
    expect(await call(signed('2001:0db8:1:2:aaaa::9'))).toBe(429);
    expect(await call(signed('2001:db8:1:3::1'))).toBe(200);
  });

  it('makes forged, expired and missing signatures share one limit', async () => {
    const call = limitedApp();
    expect(await call()).toBe(200);
    expect(await call(signed('203.0.113.1', now(), 'x'.repeat(40)))).toBe(429);
    expect(await call(signed('203.0.113.2', now() - 600))).toBe(429);
  });

  it.each(['/api/auth/link', '/api/auth/passkeys/authentication/verify'])(
    'does not let one client use up the sign-in attempts of another on %s',
    async (path) => {
      const app = createApp();
      // Invalid bodies are enough: the limits are counted before they are looked at.
      // Each names another credential, so only the limit per client comes into play.
      let attempts = 0;
      const attempt = (address: string) =>
        request(app)
          .post(path)
          .set(CLIENT_ADDRESS_HEADER, signed(address))
          .send({ accessToken: `${(attempts += 1)}`, name: '', response: { id: `${attempts}` } });

      for (let count = 0; count < 30; count += 1) {
        expect((await attempt('203.0.113.1')).status).toBe(400);
      }
      expect((await attempt('203.0.113.1')).status).toBe(429);
      expect((await attempt('203.0.113.2')).status).toBe(400);
    },
  );
});
