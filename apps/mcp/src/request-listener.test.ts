import { once } from 'node:events';
import { createServer, type Server } from 'node:http';
import { connect, type AddressInfo } from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createRequestListener, type RequestListenerOptions } from './request-listener.js';

const token = `fsp_${'a'.repeat(43)}`;
let server: Server;

async function start(options: Partial<RequestListenerOptions> = {}) {
  server = createServer(
    createRequestListener({
      validateRequest: () => true,
      handleMcp: async (_request, response) => {
        response.end('handled');
      },
      onError: () => {},
      ...options,
    }),
  );
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return (server.address() as AddressInfo).port;
}

/** Sends the request target as it is, which `fetch` would normalize first. */
async function rawRequest(port: number, target: string, headers = ''): Promise<string> {
  const socket = connect(port, '127.0.0.1');
  socket.end(`GET ${target} HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n${headers}\r\n`);
  let response = '';
  for await (const chunk of socket) {
    response += String(chunk);
  }
  return response;
}

afterEach(() => {
  server.close();
});

describe('MCP HTTP listener', () => {
  it('answers a malformed URL and keeps serving', async () => {
    const port = await start();

    expect(await rawRequest(port, '//')).toContain('400 Bad Request');
    expect(await rawRequest(port, '/health')).toContain('{"ok":true}');
  });

  it('answers an unexpected failure with 500 and keeps serving', async () => {
    const onError = vi.fn();
    const failure = new Error('unexpected');
    const port = await start({ handleMcp: () => Promise.reject(failure), onError });

    const response = await rawRequest(port, '/mcp', `Authorization: Bearer ${token}\r\n`);
    expect(response).toContain('500 Internal Server Error');
    expect(response).not.toContain('unexpected');
    expect(onError).toHaveBeenCalledWith(failure);
    expect(await rawRequest(port, '/health')).toContain('200 OK');
  });

  it('passes on requests with an integration token only', async () => {
    const port = await start();

    expect(await rawRequest(port, '/mcp')).toContain('401 Unauthorized');
    expect(await rawRequest(port, '/mcp', `Authorization: Bearer ${token}\r\n`)).toContain(
      'handled',
    );
    expect(await rawRequest(port, '/other')).toContain('404 Not Found');
  });
});
