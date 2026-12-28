import type { IncomingMessage, RequestListener, ServerResponse } from 'node:http';
import type { AuthInfo } from '@modelcontextprotocol/server';

type AuthenticatedRequest = IncomingMessage & { auth: AuthInfo };

export interface RequestListenerOptions {
  /** Answers the request and returns false when its Host or Origin is not allowed. */
  validateRequest: (request: IncomingMessage, response: ServerResponse) => boolean;
  handleMcp: (request: AuthenticatedRequest, response: ServerResponse) => Promise<void>;
  onError: (error: unknown) => void;
}

function sendJson(
  response: ServerResponse,
  status: number,
  body: Record<string, unknown>,
  headers: Record<string, string> = {},
): void {
  response.writeHead(status, { 'Content-Type': 'application/json', ...headers });
  response.end(JSON.stringify(body));
}

function bearerToken(request: IncomingMessage): string | null {
  const header = request.headers.authorization?.trim();
  const match = header ? /^Bearer\s+(fsp_[A-Za-z0-9_-]{43})$/i.exec(header) : null;
  return match?.[1] ?? null;
}

function requestPath(request: IncomingMessage): string | null {
  try {
    return new URL(request.url ?? '/', 'http://localhost').pathname;
  } catch {
    // Node accepts request targets that are not URLs, such as `//`.
    return null;
  }
}

async function handleRequest(
  options: RequestListenerOptions,
  request: IncomingMessage,
  response: ServerResponse,
): Promise<void> {
  if (!options.validateRequest(request, response)) {
    return;
  }

  const path = requestPath(request);
  if (path === null) {
    sendJson(response, 400, { error: 'Invalid request URL' });
    return;
  }
  if (request.method === 'GET' && path === '/health') {
    sendJson(response, 200, { ok: true });
    return;
  }
  if (path !== '/mcp') {
    sendJson(response, 404, { error: 'Not found' });
    return;
  }
  const token = bearerToken(request);
  if (!token) {
    sendJson(
      response,
      401,
      { error: 'A Fairsplit integration token is required.' },
      { 'WWW-Authenticate': 'Bearer realm="Fairsplit MCP"' },
    );
    return;
  }

  const auth: AuthInfo = {
    token,
    clientId: 'fairsplit-integration',
    scopes: ['transactions:read', 'transactions:write'],
  };
  await options.handleMcp(Object.assign(request, { auth }), response);
}

/**
 * Node ignores what a request listener returns, so a rejection there would be
 * unhandled and end the process for every client. All failures are answered here.
 */
export function createRequestListener(options: RequestListenerOptions): RequestListener {
  return (request, response) => {
    handleRequest(options, request, response).catch((error: unknown) => {
      options.onError(error);
      if (response.headersSent) {
        response.destroy();
        return;
      }
      sendJson(response, 500, { error: 'Internal server error' });
    });
  };
}
