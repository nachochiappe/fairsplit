import { createHmac, timingSafeEqual } from 'node:crypto';
import { isIP } from 'node:net';
import { CLIENT_ADDRESS_MAX_AGE_SECONDS, clientAddressSigningInput } from '@fairsplit/shared';

export function signClientAddress(address: string, issuedAt: number, secret: string): string {
  const signature = createHmac('sha256', secret)
    .update(clientAddressSigningInput(issuedAt, address))
    .digest('base64url');
  return `${issuedAt}.${signature}.${address}`;
}

/** The address in the header, or null unless the web server vouched for it just now. */
export function verifyClientAddress(
  header: string | undefined,
  secret: string,
  now: number = Date.now(),
): string | null {
  const match = /^(\d{1,12})\.([A-Za-z0-9_-]{43})\.([0-9A-Fa-f.:]{2,45})$/.exec(header ?? '');
  if (!match) {
    return null;
  }
  const [, issuedAtText, , address] = match;
  const issuedAt = Number(issuedAtText);
  if (Math.abs(Math.floor(now / 1000) - issuedAt) > CLIENT_ADDRESS_MAX_AGE_SECONDS) {
    return null;
  }

  const expected = Buffer.from(signClientAddress(address, issuedAt, secret));
  const received = Buffer.from(match[0]);
  if (expected.length !== received.length || !timingSafeEqual(expected, received)) {
    return null;
  }
  return isIP(address) ? address : null;
}
