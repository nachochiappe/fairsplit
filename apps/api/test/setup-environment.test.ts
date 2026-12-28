import type { Server } from 'node:http';
import express from 'express';
import request from 'supertest';
import { describe, expect, it } from 'vitest';

describe('API test environment', () => {
  it('uses hermetic Supabase fixtures instead of developer credentials', () => {
    expect(process.env.SUPABASE_JWT_SECRET).toBe('fairsplit-test-supabase-jwt-secret');
    expect(process.env.SUPABASE_JWT_AUDIENCE).toBe('authenticated');
    expect(process.env.SUPABASE_JWT_ISSUER).toBeUndefined();
    expect(process.env.SUPABASE_URL).toBeUndefined();
    expect(process.env.NEXT_PUBLIC_SUPABASE_URL).toBeUndefined();
    expect(process.env.SUPABASE_ANON_KEY).toBeUndefined();
  });

  it('serves requests on the loopback address only', async () => {
    const app = express().get('/', (incoming, response) =>
      response.json((incoming.socket as unknown as { server: Server }).server.address()),
    );

    const { body } = await request(app).get('/');

    expect(body.address).toBe('127.0.0.1');
  });
});
