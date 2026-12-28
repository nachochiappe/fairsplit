import { createServer } from 'node:http';
import { hostHeaderValidation, originValidation, toNodeHandler } from '@modelcontextprotocol/node';
import { createMcpHandler } from '@modelcontextprotocol/server';
import { FairsplitApiClient } from './api-client.js';
import { readMcpConfig } from './config.js';
import { createRequestListener } from './request-listener.js';
import { createFairsplitMcpServer } from './server.js';

const host = process.env.MCP_HOST ?? '127.0.0.1';
const port = Number(process.env.PORT ?? process.env.MCP_PORT ?? 4101);
const configuredHostnames = process.env.MCP_ALLOWED_HOSTS?.split(',')
  .map((value) => value.trim())
  .filter(Boolean);
const loopback = host === '127.0.0.1' || host === 'localhost' || host === '::1';
if (!loopback && (!configuredHostnames || configuredHostnames.length === 0)) {
  throw new Error('MCP_ALLOWED_HOSTS is required when MCP_HOST is not loopback.');
}
const allowedHostnames = configuredHostnames ?? ['localhost', '127.0.0.1', '[::1]'];
const validateHost = hostHeaderValidation(allowedHostnames);
const validateOrigin = originValidation(allowedHostnames);

const handler = createMcpHandler(({ authInfo }) => {
  if (!authInfo?.token) {
    throw new Error('Missing Fairsplit integration token.');
  }
  const config = readMcpConfig(authInfo.token);
  return createFairsplitMcpServer(new FairsplitApiClient(config.apiBaseUrl, config.token));
});
const nodeHandler = toNodeHandler(handler, { onerror: (error) => console.error(error) });

const httpServer = createServer(
  createRequestListener({
    validateRequest: (request, response) =>
      validateHost(request, response) && validateOrigin(request, response),
    handleMcp: nodeHandler,
    onError: (error) => console.error(error),
  }),
);

httpServer.listen(port, host, () => {
  console.error(`Fairsplit MCP listening at http://${host}:${port}/mcp`);
});

const shutdown = () => {
  httpServer.close(() => {
    void handler.close();
  });
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
