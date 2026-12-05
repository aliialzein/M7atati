/** Opt-in live regression. Only a session-local temporary table is written. */
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { Pool, type PoolClient } from 'pg';
import { PrismaPg } from '@prisma/adapter-pg';
import { Temporal } from '@js-temporal/polyfill';
import { env } from '../../src/config/env.js';
import { PrismaClient } from '../../src/generated/prisma/client.js';
import { utcDatabaseUrl } from '../../src/database/postgres.js';
import { shiftWeekBounds } from '../../src/modules/attendance/attendance.validation.js';

async function main() {
  const target = new URL(env.databaseUrl);
  assert.ok(
    process.argv.includes('--allow-local-qa'),
    'Explicit --allow-local-qa required',
  );
  assert.ok(['localhost', '127.0.0.1', '[::1]'].includes(target.hostname));
  assert.ok(
    ['/m7atati', '/m7atati_ci'].includes(target.pathname) ||
      /^\/m7atati_ci_checkpoint_[a-f0-9]{32}$/.test(target.pathname),
    'Only the existing QA database or an explicitly isolated CI target is allowed',
  );
  const pool = new Pool({
    connectionString: utcDatabaseUrl(env.databaseUrl),
    max: 1,
  });
  let native: PoolClient | undefined;
  pool.on('connect', (client) => {
    native = client;
  });
  const prisma = new PrismaClient({ adapter: new PrismaPg(pool) });
  const evidence: object[] = [];
  try {
    await prisma.$transaction(
      async (tx) => {
        assert.ok(native);
        assert.equal(
          (await native.query("select current_setting('TimeZone') as tz"))
            .rows[0].tz,
          'UTC',
        );
        await tx.$executeRawUnsafe(
          'CREATE TEMP TABLE bug001_instants (id integer, instant timestamptz(3), wall timestamp(3), day date) ON COMMIT DROP',
        );
        const inputs = [
          ['winter-midnight', '2026-01-15T00:30:00.123+02:00', '2026-01-15'],
          ['summer-midnight', '2026-06-15T00:30:00.456+03:00', '2026-06-15'],
          ['overnight-in', '2026-01-15T23:30:00.000+02:00', '2026-01-15'],
          ['overnight-out', '2026-01-16T07:30:00.000+02:00', '2026-01-16'],
          ['future-tariff', '2030-01-01T00:00:00.000Z', '2030-01-01'],
          ...['2026-03-23', '2026-10-19'].flatMap((monday) => {
            const { from, to } = shiftWeekBounds(monday);
            return [
              [`${monday}-from`, from.toISOString(), monday],
              [`${monday}-to`, to.toISOString(), monday],
            ];
          }),
        ];
        for (const [index, [label, input, day]] of inputs.entries()) {
          const date = new Date(input);
          await tx.$executeRaw`INSERT INTO pg_temp.bug001_instants VALUES (${index}, ${date}::timestamptz, ${date}::timestamp, ${day}::date)`;
          // Native pg parser and server epoch expression: no Prisma datetime reader.
          const stored: {
            instant: Date;
            epoch_ms: number;
            wall: string;
            day: string;
          } = (
            await native.query(
              'SELECT instant, (extract(epoch from instant)*1000)::float8 AS epoch_ms, wall::text, day::text FROM pg_temp.bug001_instants WHERE id=$1',
              [index],
            )
          ).rows[0];
          assert.equal(
            stored.epoch_ms,
            date.getTime(),
            `${label}: stored epoch`,
          );
          assert.equal(
            stored.instant.toISOString(),
            date.toISOString(),
            `${label}: native pg read`,
          );
          assert.equal(
            stored.wall.replace(' ', 'T'),
            date
              .toISOString()
              .replace(/Z$/, '')
              .replace(/\.000$/, ''),
            `${label}: timestamp without timezone`,
          );
          assert.equal(stored.day, day, `${label}: date-only value`);
          const retrieved = await tx.$queryRaw<
            { instant: Date }[]
          >`SELECT instant FROM pg_temp.bug001_instants WHERE id=${index}`;
          assert.equal(
            retrieved[0].instant.toISOString(),
            date.toISOString(),
            `${label}: Prisma read`,
          );
          evidence.push({
            label,
            input,
            expectedEpochMs: date.getTime(),
            storedEpochMs: stored.epoch_ms,
            pgIso: stored.instant.toISOString(),
            prismaIso: retrieved[0].instant.toISOString(),
            day,
          });
        }
        for (const [date, expected] of [
          ['2026-01-15', [0, 2]],
          ['2026-06-15', [1]],
        ] as const) {
          const local = Temporal.PlainDate.from(date);
          const midnight = (day: Temporal.PlainDate) =>
            new Date(
              day.toZonedDateTime({
                timeZone: 'Asia/Beirut',
                plainTime: '00:00',
              }).epochMilliseconds,
            );
          const from = midnight(local),
            to = midnight(local.add({ days: 1 }));
          const selected = await tx.$queryRaw<
            { id: number }[]
          >`SELECT id FROM pg_temp.bug001_instants WHERE instant >= ${from}::timestamptz AND instant < ${to}::timestamptz ORDER BY id`;
          assert.deepEqual(
            selected.map((row) => row.id),
            [...expected],
          );
          evidence.push({
            label: `${date} Beirut business day`,
            from: from.toISOString(),
            to: to.toISOString(),
            expected: [...expected],
            selected: selected.map((row) => row.id),
          });
        }
      },
      { timeout: 20000 },
    );
    // A commit drops only the session-local table, never an application table.
    assert.equal(
      (
        await pool.query(
          "select to_regclass('pg_temp.bug001_instants') as name",
        )
      ).rows[0].name,
      null,
    );
    const result = {
      at: new Date().toISOString(),
      timezone: 'UTC',
      passed: evidence.length,
      temporaryTableRemoved: true,
      operationalRowsWritten: 0,
      evidence,
    };
    await fs.mkdir('outputs/qa-m7atati/execution/BUG-001', { recursive: true });
    await fs.writeFile(
      'outputs/qa-m7atati/execution/BUG-001/database-regression.json',
      JSON.stringify(result, null, 2),
    );
    console.log(
      `Timestamp database regression: ${evidence.length} passed; temporary table removed; no operational rows written.`,
    );
  } finally {
    await prisma.$disconnect();
    await pool.end();
  }
}

main().catch((error: unknown) => {
  console.error(
    error instanceof assert.AssertionError
      ? error.message
      : 'Timestamp verification failed; connection details omitted.',
  );
  process.exitCode = 1;
});
