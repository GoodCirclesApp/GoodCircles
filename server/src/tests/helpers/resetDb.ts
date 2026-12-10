import { prisma } from '../../lib/prisma';

/**
 * Truncate every application table, CASCADE.
 *
 * Two test files used to clear the database with a hand-written list of
 * deleteMany() calls. Both lists were incomplete, and in different ways: so
 * whichever file ran second hit a foreign key violation on rows the other had
 * left behind (FundContribution rows blocking user.deleteMany(), for example).
 * The suite therefore failed in a different file on almost every run, which
 * reads like flakiness but was deterministic given the order.
 *
 * TRUNCATE ... CASCADE needs no dependency order and cannot be left
 * incomplete, so it cannot rot as the schema grows. _prisma_migrations is
 * excluded deliberately: dropping it would make Prisma think the database is
 * unmigrated.
 */
export async function resetDb(): Promise<void> {
  const rows = await prisma.$queryRawUnsafe<Array<{ tablename: string }>>(
    `SELECT tablename FROM pg_tables
      WHERE schemaname = 'public' AND tablename <> '_prisma_migrations'`
  );
  if (rows.length === 0) return;
  const tables = rows.map((r) => `"${r.tablename}"`).join(', ');
  await prisma.$executeRawUnsafe(`TRUNCATE TABLE ${tables} RESTART IDENTITY CASCADE`);
}
