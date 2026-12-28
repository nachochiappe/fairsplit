import { PrismaClient } from '@prisma/client';
import { assertSafeDatabaseUrl } from './database-url';

export type { Prisma } from '@prisma/client';

assertSafeDatabaseUrl();

const globalForPrisma = globalThis as unknown as {
  prisma: PrismaClient | undefined;
};

export const prisma =
  globalForPrisma.prisma ??
  new PrismaClient({
    log: ['warn', 'error'],
  });

if (process.env.NODE_ENV !== 'production') {
  globalForPrisma.prisma = prisma;
}
