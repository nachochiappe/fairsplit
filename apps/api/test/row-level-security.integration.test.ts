import { afterAll, describe, expect, it } from 'vitest';
import { prisma } from '@fairsplit/db';

describe('row level security', () => {
  afterAll(async () => {
    await prisma.$disconnect();
  });

  // Supabase exposes the public schema through its Data API, so a table added
  // without RLS is reachable from outside the backend. The test role bypasses RLS,
  // so this checks that it is switched on rather than how it is enforced.
  it('is enabled on every table in the public schema', async () => {
    const tables = await prisma.$queryRaw<Array<{ name: string; secured: boolean }>>`
      SELECT c.relname AS "name", c.relrowsecurity AS "secured"
      FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p')
    `;

    expect(tables.length).toBeGreaterThan(0);
    expect(tables.filter((table) => !table.secured).map((table) => table.name)).toEqual([]);
  });
});
