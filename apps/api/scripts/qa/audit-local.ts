import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '../../src/generated/prisma/client.js';
import { env } from '../../src/config/env.js';
import { validateTarget, verifyDatabase } from './target.js';

async function audit() {
  const connection = process.env.QA_DATABASE_URL;
  assert(
    connection && process.env.QA_SEED_AUTHORIZATION === 'm7atati-local-qa',
    'Explicit QA target and authorization required',
  );
  validateTarget(connection, env.databaseUrl, env.nodeEnv);
  const prisma = new PrismaClient({
    adapter: new PrismaPg({ connectionString: connection }),
    log: [],
  });
  try {
    const report = await prisma.$transaction(
      async (tx) => {
        await tx.$executeRawUnsafe('SET TRANSACTION READ ONLY');
        const identity = await verifyDatabase(tx);
        const tables = await tx.$queryRaw<
          Array<{ tablename: string }>
        >`SELECT tablename FROM pg_tables WHERE schemaname = 'public' ORDER BY tablename`;
        const digest = createHash('sha256');
        const counts: Record<string, number> = {};
        for (const { tablename } of tables) {
          assert(/^\w+$/.test(tablename), 'Unexpected identifier');
          const rows = await tx.$queryRawUnsafe<Array<{ row: string }>>(
            `SELECT row_to_json(t)::text AS row FROM public."${tablename}" t ORDER BY row_to_json(t)::text`,
          );
          counts[tablename] = rows.length;
          digest.update(tablename).update(JSON.stringify(rows));
        }
        const sequences = await tx.$queryRaw<
          Array<{ sequencename: string }>
        >`SELECT sequencename FROM pg_sequences WHERE schemaname = 'public' ORDER BY sequencename`;
        for (const { sequencename } of sequences) {
          assert(/^\w+$/.test(sequencename), 'Unexpected sequence');
          const state = await tx.$queryRawUnsafe(
            `SELECT last_value::text, is_called FROM public."${sequencename}"`,
          );
          digest.update(sequencename).update(JSON.stringify(state));
        }
        return {
          identity,
          counts,
          snapshot: digest.digest('hex'),
          users: await tx.user.findMany({
            select: {
              id: true,
              isActive: true,
              role: { select: { name: true } },
            },
            orderBy: { id: 'asc' },
          }),
          fuelTypes: await tx.fuelType.findMany({
            select: { id: true, code: true },
            orderBy: { id: 'asc' },
          }),
          fuelPrices: await tx.fuelPrice.findMany({
            select: {
              id: true,
              fuelTypeId: true,
              provenance: true,
              provider: true,
            },
            orderBy: { id: 'asc' },
          }),
        };
      },
      { isolationLevel: 'RepeatableRead', timeout: 15000 },
    );
    console.info(JSON.stringify(report));
  } finally {
    await prisma.$disconnect();
  }
}
audit().catch(() => {
  console.error('Read-only QA audit failed; credentials suppressed');
  process.exitCode = 1;
});
