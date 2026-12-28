import { NextResponse } from 'next/server';
import { REQUEST_ID_HEADER } from '@fairsplit/logging';
import { appendRequestId, getOrCreateRequestId, withRequestId } from '../../lib/request-id';
import { webLogger } from '../../lib/server-logger';
import { CSRF_COOKIE, SESSION_COOKIE } from '../../lib/session';

const API_BASE_URL = process.env.NEXT_PUBLIC_API_BASE_URL ?? 'http://localhost:4000/api';

function secureCookies(): boolean {
  return process.env.NODE_ENV === 'production';
}

interface LogoutChoice {
  upstreamPath: '/auth/logout' | '/auth/logout-all';
  revokeIntegrationTokens: boolean;
}

/**
 * Reads the choice off the submitted form. Defaults to this device: an account-wide
 * sign-out has to be asked for explicitly, never inferred. Disconnecting integrations
 * cannot be undone, so it takes a request of its own on top of that.
 */
async function readChoice(request: Request): Promise<LogoutChoice> {
  try {
    const form = await request.formData();
    if (form.get('scope') === 'all') {
      return {
        upstreamPath: '/auth/logout-all',
        revokeIntegrationTokens: form.get('revokeIntegrationTokens') === 'true',
      };
    }
  } catch {
    // Not a form, so nothing was asked for.
  }
  return { upstreamPath: '/auth/logout', revokeIntegrationTokens: false };
}

export async function POST(request: Request) {
  const requestId = getOrCreateRequestId(new Headers(request.headers));
  const cookieHeader = request.headers.get('cookie') ?? '';
  const sessionCookiePrefix = `${SESSION_COOKIE}=`;
  const sessionToken = cookieHeader
    .split(';')
    .map((part) => part.trim())
    .find((part) => part.startsWith(sessionCookiePrefix))
    ?.slice(sessionCookiePrefix.length);
  const { upstreamPath, revokeIntegrationTokens } = await readChoice(request);
  let failed = false;

  if (sessionToken) {
    try {
      const response = await fetch(`${API_BASE_URL}${upstreamPath}`, {
        method: 'POST',
        headers: withRequestId(
          {
            'x-fairsplit-session': sessionToken,
            ...(revokeIntegrationTokens ? { 'content-type': 'application/json' } : {}),
          },
          requestId,
        ),
        body: revokeIntegrationTokens ? JSON.stringify({ revokeIntegrationTokens }) : undefined,
        cache: 'no-store',
      });
      // A session that is already over has nothing left to sign out.
      failed = !response.ok && response.status !== 401;
      if (response.status >= 500) {
        webLogger.error(
          {
            method: 'POST',
            requestId: response.headers.get(REQUEST_ID_HEADER) ?? requestId,
            route: upstreamPath,
            upstreamStatus: response.status,
          },
          'Logout route received API 5xx response',
        );
      }
    } catch (error) {
      failed = true;
      webLogger.error(
        {
          err: error,
          method: 'POST',
          requestId,
          route: upstreamPath,
        },
        'Logout route failed to reach API',
      );
    }
  }

  // Clearing this browser's cookies is enough to sign out of it. The other devices and the
  // integrations would still be connected, so somebody who asked for that has to know.
  if (failed && upstreamPath === '/auth/logout-all') {
    const settings = new URL('/settings?logout=failed#settings-security', request.url);
    return appendRequestId(NextResponse.redirect(settings, 303), requestId);
  }

  // 303, not the default 307: this is the response to a form POST, and a 307
  // would make the browser re-POST to /login, which has no POST handler.
  const response = NextResponse.redirect(new URL('/login', request.url), 303);
  response.cookies.set({
    name: SESSION_COOKIE,
    value: '',
    maxAge: 0,
    path: '/',
    sameSite: 'lax',
    secure: secureCookies(),
    httpOnly: true,
  });
  response.cookies.set({
    name: CSRF_COOKIE,
    value: '',
    maxAge: 0,
    path: '/',
    sameSite: 'lax',
    secure: secureCookies(),
    httpOnly: false,
  });
  return appendRequestId(response, requestId);
}
