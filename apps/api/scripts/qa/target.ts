import assert from 'node:assert/strict';
import { Temporal } from '@js-temporal/polyfill';
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import type { Prisma } from '../../src/generated/prisma/client.js';

export const zone = 'Asia/Beirut';
export function qaTime(day: string, offset: number, hour: number): Date {
  return new Date(
    Temporal.PlainDate.from(day)
      .add({ days: offset })
      .toZonedDateTime({
        timeZone: zone,
        plainTime: `${String(hour).padStart(2, '0')}:00`,
      }).epochMilliseconds,
  );
}

export function validateTarget(
  connection: string,
  applicationConnection: string,
  mode: string,
) {
  assert(
    ['development', 'test'].includes(mode),
    'QA requires non-production configuration',
  );
  const target = new URL(connection);
  const application = new URL(applicationConnection);
  assert(
    ['postgres:', 'postgresql:'].includes(target.protocol),
    'QA requires PostgreSQL',
  );
  assert(
    ['localhost', '127.0.0.1', '[::1]'].includes(target.hostname),
    'QA requires a loopback host',
  );
  assert.equal(target.port || '5432', '5432', 'QA requires port 5432');
  assert.equal(target.pathname, '/m7atati', 'QA requires database m7atati');
  assert.equal(
    target.searchParams.get('schema') || 'public',
    'public',
    'QA requires public schema',
  );
  assert(
    [...target.searchParams.keys()].every((k) => k === 'schema'),
    'Unexpected QA connection options',
  );
  // Compare credentials without ever rendering them in assertion diagnostics.
  assert(
    target.href === application.href,
    'QA target differs from resolved application connection',
  );
}

export async function verifyDatabase(tx: Prisma.TransactionClient) {
  const [identity] = await tx.$queryRaw<
    Array<{
      database: string;
      schema: string;
      address: string;
      port: number;
      recovery: boolean;
    }>
  >`
    SELECT current_database() AS database, current_schema() AS schema,
      host(inet_server_addr()) AS address, inet_server_port() AS port, pg_is_in_recovery() AS recovery`;
  assert(
    identity.database === 'm7atati' &&
      identity.schema === 'public' &&
      ['127.0.0.1', '::1'].includes(identity.address) &&
      identity.port === 5432 &&
      !identity.recovery,
    'Resolved server identity is not the authorized local public database',
  );
  const migrations = await tx.$queryRaw<
    Array<{
      migration_name: string;
      checksum: string;
      finished_at: Date | null;
      rolled_back_at: Date | null;
    }>
  >`
    SELECT migration_name, checksum, finished_at, rolled_back_at FROM public._prisma_migrations ORDER BY migration_name`;
  const root = new URL('../../prisma/migrations/', import.meta.url);
  const names = readdirSync(root, { withFileTypes: true })
    .filter((e) => e.isDirectory())
    .map((e) => e.name)
    .sort();
  const applied = migrations.filter((m) => !m.rolled_back_at);
  assert.deepEqual(
    applied.map((m) => m.migration_name),
    names,
    'Migration history differs from local migrations',
  );
  for (const m of applied) {
    assert(m.finished_at, 'An unfinished migration blocks QA');
    const sql = readFileSync(
      new URL(`${m.migration_name}/migration.sql`, root),
      'utf8',
    );
    // Prisma accepts line-ending variants, which occur on Windows checkouts.
    const variants = [
      sql,
      sql.replace(/\r\n/g, '\n'),
      sql.replace(/\r?\n/g, '\r\n'),
    ];
    assert(
      variants.some(
        (text) =>
          createHash('sha256').update(text).digest('hex') === m.checksum,
      ),
      `Migration checksum mismatch: ${m.migration_name}`,
    );
  }
  return { ...identity, migrations: names.length };
}

// Correlate the readiness request with a separate PostgreSQL session executing
// the application's exact health query on this database, under this DB user.
export async function verifyRunningApplication(
  tx: Prisma.TransactionClient,
  port: number,
) {
  const started = new Date();
  const response = await fetch(`http://127.0.0.1:${port}/api/health/ready`, {
    signal: AbortSignal.timeout(5000),
  });
  assert(
    response.ok &&
      ((await response.json()) as { database?: string }).database ===
        'connected',
    'Running API readiness failed',
  );
  await tx.$queryRaw`SELECT pg_stat_clear_snapshot()::text`;
  const sessions = await tx.$queryRaw<Array<{ pid: number }>>`
    SELECT pid FROM pg_stat_activity WHERE datname = current_database()
    AND usename = current_user AND pid <> pg_backend_pid()
    AND client_addr IN ('127.0.0.1'::inet, '::1'::inet)
    AND trim(query) = 'SELECT 1' AND query_start >= ${started}`;
  assert(
    sessions.length > 0,
    'Cannot correlate running API readiness with this database; refuse to seed',
  );
}
