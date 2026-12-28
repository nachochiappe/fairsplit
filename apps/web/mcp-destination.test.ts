import { describe, expect, it } from 'vitest';
import { resolveMcpDestination } from './mcp-destination';

describe('resolveMcpDestination', () => {
  it('stays on this machine under the development server', () => {
    expect(resolveMcpDestination({ isDevelopment: true })).toBe('http://127.0.0.1:4101/mcp');
  });

  it('uses the deployed server in a production build', () => {
    expect(resolveMcpDestination({ isDevelopment: false, configuredUrl: ' ' })).toBe(
      'https://fairsplit-mcp.onrender.com/mcp',
    );
  });

  it.each([true, false])('prefers the configured address (development: %s)', (isDevelopment) => {
    expect(
      resolveMcpDestination({ isDevelopment, configuredUrl: 'https://mcp.example.com/mcp' }),
    ).toBe('https://mcp.example.com/mcp');
  });
});
