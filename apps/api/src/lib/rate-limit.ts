import { createHash } from 'node:crypto';
import type { Request, RequestHandler } from 'express';
import { CLIENT_ADDRESS_HEADER } from '@fairsplit/shared';
import { verifyClientAddress } from './client-address';
import { getSessionSecret } from './session';

interface RateLimitEntry {
  count: number;
  resetAt: number;
}

interface RateLimitOptions {
  limit: number;
  windowMs: number;
  key: (request: Request) => string;
  now?: () => number;
  maxEntries?: number;
}

const DEFAULT_MAX_ENTRIES = 10_000;

function evictOldestEntries(entries: Map<string, RateLimitEntry>, maxEntries: number): void {
  while (entries.size > maxEntries) {
    const oldestKey = entries.keys().next().value as string | undefined;
    if (oldestKey === undefined) {
      return;
    }
    entries.delete(oldestKey);
  }
}

/**
 * Process-local fixed-window limiting for low-volume, security-sensitive routes.
 * The bounded store prevents an attacker from growing memory indefinitely.
 */
export function createRateLimit(options: RateLimitOptions): RequestHandler {
  if (!Number.isInteger(options.limit) || options.limit < 1) {
    throw new Error('Rate limit must be a positive integer.');
  }
  if (!Number.isInteger(options.windowMs) || options.windowMs < 1) {
    throw new Error('Rate limit window must be a positive integer.');
  }

  const entries = new Map<string, RateLimitEntry>();
  const now = options.now ?? Date.now;
  const maxEntries = options.maxEntries ?? DEFAULT_MAX_ENTRIES;

  return (request, response, next) => {
    const timestamp = now();
    const key = options.key(request);
    const existing = entries.get(key);
    const entry =
      !existing || existing.resetAt <= timestamp
        ? { count: 0, resetAt: timestamp + options.windowMs }
        : existing;

    entry.count += 1;
    // Refresh insertion order so bounded eviction favors recently active keys.
    entries.delete(key);
    entries.set(key, entry);
    evictOldestEntries(entries, maxEntries);

    const retryAfterSeconds = Math.max(1, Math.ceil((entry.resetAt - timestamp) / 1000));
    response.setHeader('RateLimit-Limit', options.limit.toString());
    response.setHeader('RateLimit-Remaining', Math.max(0, options.limit - entry.count).toString());
    response.setHeader('RateLimit-Reset', retryAfterSeconds.toString());

    if (entry.count > options.limit) {
      response.setHeader('Retry-After', retryAfterSeconds.toString());
      return response.status(429).json({ error: 'Too many requests. Please try again later.' });
    }

    next();
  };
}

export function requestIpKey(request: Request): string {
  return `ip:${request.ip || request.socket.remoteAddress || 'unknown'}`;
}

/**
 * Tells browsers behind the web server apart, for routes that have no session yet.
 * An address the web server did not sign is ignored rather than trusted, since
 * anyone can send a header: those requests share the key of whoever connected.
 */
export function requestClientKey(request: Request): string {
  let secret: string;
  try {
    secret = getSessionSecret();
  } catch {
    // The route itself reports the missing secret.
    return requestIpKey(request);
  }
  const address = verifyClientAddress(request.get(CLIENT_ADDRESS_HEADER), secret);
  return address ? `client:${clientNetwork(address)}` : requestIpKey(request);
}

/** A single IPv6 subscriber holds a whole /64, so counting addresses would not limit them. */
function clientNetwork(address: string): string {
  if (!address.includes(':') || address.includes('.')) {
    return address;
  }
  const [head, tail] = address
    .split('::')
    .map((part) => part.split(':').filter((group) => group.length > 0));
  const groups = tail
    ? [...head, ...Array<string>(8 - head.length - tail.length).fill('0'), ...tail]
    : head;
  return groups
    .slice(0, 4)
    .map((group) => Number.parseInt(group, 16).toString(16))
    .join(':');
}

export function hashedRateLimitKey(
  namespace: string,
  value: string | undefined,
  fallback: string,
): string {
  if (!value) {
    return fallback;
  }
  return `${namespace}:${createHash('sha256').update(value).digest('base64url')}`;
}
