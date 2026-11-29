import dotenv from 'dotenv';
import { resolve } from 'node:path';
import { reconcileEmployeeCreationPermissions } from './employee-creation-permissions.js';

async function main() {
  dotenv.config({
    path: [resolve('apps/api/.env'), resolve('.env')],
    quiet: true,
  });
  const { PrismaPg } = await import('@prisma/adapter-pg');
  const { PrismaClient } = await import('../src/generated/prisma/client.js');
  if (!process.env.DATABASE_URL)
    throw new Error('Database configuration missing');
  const prisma = new PrismaClient({
    adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL }),
    log: [],
  });
  try {
    const result = await reconcileEmployeeCreationPermissions(prisma);
    console.info(
      `Removed ${result.count} obsolete MANAGER account-write grant(s); operational grants preserved.`,
    );
  } finally {
    await prisma.$disconnect();
  }
}
main().catch(() => {
  console.error('Employee creation permission reconciliation failed');
  process.exitCode = 1;
});
