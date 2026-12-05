import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { Temporal } from '@js-temporal/polyfill';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient, type Prisma } from '../src/generated/prisma/client.js';
import { env } from '../src/config/env.js';
import { registerSchema } from '../src/modules/auth/auth.validation.js';
import { passwordService } from '../src/modules/auth/password.service.js';
import { peopleFixtureIds, seedPeople, qaEmails } from './qa/people.js';
import {
  orderFixtureIds,
  seedOrders,
  resolveQaFuels,
  checkOrderUniqueKeys,
} from './qa/orders.js';
import {
  seedFoundation,
  verifyFoundation,
  foundationPlan,
} from './qa/foundation.js';
import {
  qaTime,
  validateTarget,
  verifyDatabase,
  verifyRunningApplication,
  zone,
} from './qa/target.js';
import {
  requireCompatibleTarget,
  verifyReceipt,
  type Receipt,
} from './qa/replay.js';

let manifest = { ...peopleFixtureIds, ...orderFixtureIds };
const supportTables = [
  'roles',
  'permissions',
  'role_permissions',
  'refresh_sessions',
  'fuel_price_refreshes',
  'call_sessions',
];
const tables = [...Object.keys(manifest), ...supportTables].sort();
const receiptTable = '_qa_seed_receipts';
const seedKey = 'm7atati-local-qa-v1';
const signature = createHash('sha256');
for (const file of ['people.ts', 'orders.ts', 'foundation.ts'])
  signature.update(readFileSync(new URL(`qa/${file}`, import.meta.url)));
const fingerprint = signature.digest('hex');
type Tx = Prisma.TransactionClient;

async function inventory(tx: Tx) {
  const base = await tx.$queryRaw<
    Array<{ tablename: string }>
  >`SELECT tablename FROM pg_tables WHERE schemaname = 'public'`;
  assert(
    base.every((t) =>
      [...tables, receiptTable, '_prisma_migrations'].includes(t.tablename),
    ),
    'Unexpected public tables; inspect before seeding',
  );
  const counts: Record<string, number> = {};
  for (const table of tables) {
    // Identifiers come only from the fixed fixture manifest/support allowlist.
    const [row] = await tx.$queryRawUnsafe<Array<{ count: number }>>(
      `SELECT count(*)::int AS count FROM public."${table}"`,
    );
    counts[table] = row.count;
  }
  let receipt: Receipt | undefined;
  if (base.some((t) => t.tablename === receiptTable)) {
    const receipts = await tx.$queryRawUnsafe<Receipt[]>(
      `SELECT key, reference_date, fingerprint, manifest FROM public."${receiptTable}"`,
    );
    assert(
      receipts.length === 1 && receipts[0].key === seedKey,
      'Unexpected QA receipt state',
    );
    receipt = receipts[0];
  }
  return { counts, receipt };
}

async function snapshot(tx: Tx) {
  const digest = createHash('sha256');
  for (const table of [...tables, receiptTable]) {
    const exists = await tx.$queryRaw<
      Array<{ name: string | null }>
    >`SELECT to_regclass(${`public.${table}`})::text AS name`;
    if (!exists[0].name) continue;
    const rows = await tx.$queryRawUnsafe<Array<{ row: string }>>(
      `SELECT row_to_json(t)::text AS row FROM public."${table}" t ORDER BY row_to_json(t)::text`,
    );
    digest.update(table).update(JSON.stringify(rows));
  }
  return digest.digest('hex');
}

async function syncSequences(tx: Tx) {
  for (const [table, ids] of Object.entries(manifest)) {
    if (typeof ids[0] !== 'number') continue;
    const [seq] = await tx.$queryRaw<
      Array<{ name: string | null }>
    >`SELECT pg_get_serial_sequence(${`public.${table}`}, 'id') AS name`;
    assert(
      seq.name && /^public\.\w+$/.test(seq.name),
      'Unexpected sequence identity',
    );
    const [state] = await tx.$queryRawUnsafe<
      Array<{ last_value: bigint; is_called: boolean }>
    >(`SELECT last_value, is_called FROM ${seq.name}`);
    const [max] = await tx.$queryRawUnsafe<Array<{ value: number }>>(
      `SELECT max(id)::int AS value FROM public."${table}"`,
    );
    const value = Math.max(Number(state.last_value), max.value);
    // setval is not rolled back by PostgreSQL. Only advance it; a failed seed
    // can leave harmless gaps, never reuse a previously issued value.
    await tx.$queryRaw`SELECT setval(${seq.name}::regclass, ${BigInt(value)}, true)`;
    assert(value >= max.value, `Sequence too low for ${table}`);
  }
}

async function main() {
  const args = process.argv.slice(2);
  assert(
    args.filter((a) => a === '--apply' || a === '--check').length === 1,
    'Specify exactly one of --check or --apply',
  );
  const dayIndex = args.indexOf('--date');
  assert(
    args.every(
      (a, i) =>
        ['--check', '--apply', '--date'].includes(a) ||
        (i === dayIndex + 1 && dayIndex >= 0),
    ),
    'Unknown QA argument',
  );
  const explicitDay = dayIndex >= 0 ? args[dayIndex + 1] : undefined;
  assert(
    dayIndex < 0 || (explicitDay && /^\d{4}-\d{2}-\d{2}$/.test(explicitDay)),
    'Use --date YYYY-MM-DD',
  );
  const day = Temporal.PlainDate.from(
    explicitDay ?? Temporal.Now.plainDateISO(zone),
  ).toString();
  const connection = process.env.QA_DATABASE_URL;
  assert(connection, 'Explicit QA_DATABASE_URL is required');
  assert(
    process.env.QA_SEED_AUTHORIZATION === 'm7atati-local-qa',
    'Set QA_SEED_AUTHORIZATION=m7atati-local-qa',
  );
  validateTarget(connection, env.databaseUrl, env.nodeEnv);
  const prisma = new PrismaClient({
    adapter: new PrismaPg({
      connectionString: connection,
      connectionTimeoutMillis: 5000,
      query_timeout: 10000,
    }),
    log: [],
  });
  try {
    // Before any DDL/DML, require a live correlated readiness query.
    const identity = await prisma.$transaction(
      async (tx) => {
        await tx.$executeRawUnsafe('SET TRANSACTION READ ONLY');
        const identity = await verifyDatabase(tx);
        await verifyRunningApplication(tx, env.port);
        return identity;
      },
      { timeout: 15000 },
    );
    console.info('Verified target and running API:', JSON.stringify(identity));
    await prisma.$transaction(
      async (tx) => {
        if (args.includes('--check'))
          await tx.$executeRawUnsafe('SET TRANSACTION READ ONLY');
        else {
          await tx.$executeRawUnsafe("SET LOCAL lock_timeout = '5s'");
          await tx.$queryRaw`SELECT pg_advisory_xact_lock(7100172001::bigint)::text`;
          // Block concurrent application writes while compatibility checks and
          // fixture insertion run. Every check is repeated under these locks.
          await tx.$executeRawUnsafe(
            `LOCK TABLE ${tables.map((t) => `public."${t}"`).join(', ')} IN SHARE ROW EXCLUSIVE MODE`,
          );
        }
        const { counts, receipt } = await inventory(tx);
        const fuelIds = await resolveQaFuels(tx);
        manifest = {
          ...peopleFixtureIds,
          ...orderFixtureIds,
          fuel_types: Object.values(fuelIds),
        };
        console.info(
          'Resolved fuel IDs (template to database):',
          JSON.stringify(fuelIds),
        );
        console.info('Actual table counts:', JSON.stringify(counts));
        console.info(
          'Expected fixture counts:',
          JSON.stringify(
            Object.fromEntries(
              Object.entries(manifest).map(([t, ids]) => [t, ids.length]),
            ),
          ),
        );
        console.info(
          'Additive foundation plan:',
          JSON.stringify(await foundationPlan(tx)),
        );
        if (receipt) {
          const before = await snapshot(tx);
          await verifyReceipt(tx, receipt, manifest, fingerprint, explicitDay);
          assert(before === (await snapshot(tx)), 'Replay changed stored data');
          console.info(
            `Verified existing QA fixtures; no writes. Reference: ${receipt.reference_date} (${zone}). Snapshot: ${before}`,
          );
          return;
        }
        await requireCompatibleTarget(tx, manifest, qaEmails);
        await checkOrderUniqueKeys(tx, day, fuelIds);
        const insertedCounts = Object.fromEntries(
          Object.entries(manifest).map(([table, ids]) => [table, ids.length]),
        );
        insertedCounts.fuel_types -= await tx.fuelType.count({
          where: { id: { in: Object.values(fuelIds) } },
        });
        console.info(
          'Planned inserted counts:',
          JSON.stringify(insertedCounts),
        );
        assert(
          qaTime(day, 0, 0).getTime() + 3000 <= Date.now(),
          'Reference date would create future QA events',
        );
        if (args.includes('--check')) {
          console.info(
            `Read-only preflight passed. Compatible additive target. Reference: ${day} (${zone}).`,
          );
          return;
        }
        const parsed = registerSchema.safeParse({
          name: 'QA validation',
          email: 'validation@qa.example.com',
          password: process.env.QA_SEED_PASSWORD,
        });
        assert(
          parsed.success,
          'QA_SEED_PASSWORD fails existing registration password policy',
        );
        const passwordHash = await passwordService.hash(parsed.data.password);
        // Preserve every preexisting application row, including users, sessions,
        // catalog, reference observations and permission assignments.
        const existingRecords: Record<string, string[]> = {};
        for (const table of tables) {
          const rows = await tx.$queryRawUnsafe<Array<{ row: string }>>(
            `SELECT row_to_json(t)::text AS row FROM public."${table}" t`,
          );
          existingRecords[table] = rows.map((r) => r.row);
        }
        await seedFoundation(tx);
        await verifyFoundation(tx);
        await seedPeople(tx, day, passwordHash);
        await seedOrders(tx, day, fuelIds);
        for (const [table, oldRows] of Object.entries(existingRecords)) {
          const rows = await tx.$queryRawUnsafe<Array<{ row: string }>>(
            `SELECT row_to_json(t)::text AS row FROM public."${table}" t`,
          );
          const current = new Set(rows.map((r) => r.row));
          assert(
            oldRows.every((r) => current.has(r)),
            `Existing ${table} changed`,
          );
        }
        const after = await inventory(tx);
        for (const [table, inserted] of Object.entries(insertedCounts))
          assert.equal(
            after.counts[table],
            counts[table] + inserted,
            `Incorrect ${table} count`,
          );
        await tx.$executeRawUnsafe(
          `CREATE TABLE public."${receiptTable}" (key text PRIMARY KEY, reference_date text NOT NULL, fingerprint text NOT NULL, manifest jsonb NOT NULL, created_at timestamptz NOT NULL DEFAULT now())`,
        );
        await tx.$executeRaw`INSERT INTO public."_qa_seed_receipts" (key, reference_date, fingerprint, manifest) VALUES (${seedKey}, ${day}, ${fingerprint}, ${JSON.stringify(manifest)}::jsonb)`;
        await syncSequences(tx);
        console.info(
          'Inserted and verified fixture counts:',
          JSON.stringify(insertedCounts),
        );
        console.info('Resulting table counts:', JSON.stringify(after.counts));
        console.info(
          'All preexisting application rows preserved byte-for-byte.',
        );
        console.info(`QA fixtures verified. Reference: ${day} (${zone}).`);
      },
      { timeout: 60000, maxWait: 10000 },
    );
    console.info('QA command completed; transaction committed.');
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((error: unknown) => {
  // Never print driver diagnostics, URLs, SQL parameters or password values.
  console.error(
    error instanceof assert.AssertionError
      ? `QA refused: ${error.message.split('\n')[0]}`
      : 'QA failed: database/configuration operation failed; no credential diagnostics emitted',
  );
  process.exitCode = 1;
});
