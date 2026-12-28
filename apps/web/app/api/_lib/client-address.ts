import { createHmac } from 'node:crypto';
import { CLIENT_ADDRESS_HEADER, clientAddressSigningInput } from '@fairsplit/shared';
import { getSessionSecret } from '../../../lib/session-server';

/**
 * Set by Vercel itself, which discards any value a client sends. Unlike
 * `x-forwarded-for` it never exists by accident on another host, where trusting a
 * header the client controls would let anyone avoid the limits.
 */
const PLATFORM_CLIENT_ADDRESS_HEADER = 'x-vercel-forwarded-for';

/**
 * Vouches for the browser's address towards the API, which limits sign-in attempts
 * per client. Without a platform address nothing is added, and the API counts all of
 * this server's requests together.
 */
export function withClientAddress(
  headers: Headers,
  incomingRequest: Request,
  now: number = Date.now(),
): Headers {
  const address = incomingRequest.headers
    .get(PLATFORM_CLIENT_ADDRESS_HEADER)
    ?.split(',')[0]
    ?.trim();
  if (address) {
    const issuedAt = Math.floor(now / 1000);
    const signature = createHmac('sha256', getSessionSecret())
      .update(clientAddressSigningInput(issuedAt, address))
      .digest('base64url');
    headers.set(CLIENT_ADDRESS_HEADER, `${issuedAt}.${signature}.${address}`);
  }
  return headers;
}
