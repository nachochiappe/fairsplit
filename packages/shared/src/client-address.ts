/**
 * How the web server tells the API which client a sign-in request came from. The
 * API sees every browser arrive from the web server's own address, so without this
 * all of them would share one rate limit.
 *
 * The header carries `<unix seconds>.<signature>.<address>`. Both services sign with
 * the session secret they already share, and the prefix keeps such a signature from
 * ever being valid for anything else, a session token in particular.
 */
export const CLIENT_ADDRESS_HEADER = 'x-fairsplit-client-address';

/** Long enough for clock drift between the services, short enough to be useless later. */
export const CLIENT_ADDRESS_MAX_AGE_SECONDS = 120;

export function clientAddressSigningInput(issuedAt: number, address: string): string {
  return `fairsplit-client-address:v1:${issuedAt}:${address}`;
}
