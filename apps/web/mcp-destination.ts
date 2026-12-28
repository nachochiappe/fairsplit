interface McpDestinationOptions {
  isDevelopment: boolean;
  configuredUrl?: string;
}

/**
 * Where `/mcp` is proxied to. The development server defaults to a local MCP server,
 * so that trying a client against localhost cannot change live data.
 */
export function resolveMcpDestination({
  isDevelopment,
  configuredUrl,
}: McpDestinationOptions): string {
  return (
    configuredUrl?.trim() ||
    (isDevelopment ? 'http://127.0.0.1:4101/mcp' : 'https://fairsplit-mcp.onrender.com/mcp')
  );
}
