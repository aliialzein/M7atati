/** Explicit local-only, backup-gated selective cleanup. Never called by startup. */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { Client } from 'pg';
import dotenv from 'dotenv';
import { z } from 'zod';

const id = z.number().int().positive();
export const cleanupPlanSchema = z
  .object({
    adminId: id,
    hrId: id,
    stations: z
      .array(
        z
          .object({
            id,
            name: z.string().trim().min(1),
            managerId: id,
            employeeIds: z.tuple([id, id]),
          })
          .strict(),
      )
      .length(2),
  })
  .strict()
  .superRefine((p, ctx) => {
    const users = retainedUsers(p);
    if (
      new Set(users).size !== 8 ||
      new Set(p.stations.map((s) => s.id)).size !== 2
    )
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message:
          'Exactly eight distinct users and two distinct stations required',
      });
  });
export type CleanupPlan = z.infer<typeof cleanupPlanSchema>;
export const retainedUsers = (p: CleanupPlan) => [
  p.adminId,
  p.hrId,
  ...p.stations.flatMap((s) => [s.managerId, ...s.employeeIds]),
];
const master = [
  '_prisma_migrations',
  'roles',
  'permissions',
  'role_permissions',
  'fuel_types',
];
// Derived from the actual FK graph: children before parents. The users/stations
// cycle is broken explicitly after operational children have been removed.
const operational = [
  'call_sessions',
  'stripe_events',
  'order_events',
  'payments',
  'orders',
  'order_quotes',
  'selling_prices',
  'fuel_prices',
  'fuel_price_refreshes',
  'attendance_records',
  'shifts',
  'sensor_readings',
  'refresh_sessions',
  'password_recoveries',
  '_qa_seed_receipts',
];
const allowed = [
  ...master,
  ...operational,
  'pricing_policies',
  'pumps',
  'tanks',
  'users',
  'stations',
].sort();
const quote = (v: string) => '"' + v.replaceAll('"', '""') + '"';
const hash = (v: unknown) =>
  createHash('sha256').update(JSON.stringify(v)).digest('hex');

export function validateTarget(
  value: string,
  environment = process.env.NODE_ENV ?? 'development',
) {
  assert.equal(
    environment,
    'development',
    'Only the development environment is allowed',
  );
  const url = new URL(value);
  assert(
    ['postgres:', 'postgresql:'].includes(url.protocol),
    'PostgreSQL URL required',
  );
  assert(
    ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname),
    'Only loopback database hosts allowed',
  );
  assert.equal(
    url.searchParams.get('schema') ?? 'public',
    'public',
    'Only the inspected public schema is allowed',
  );
  assert(
    !url.searchParams.has('options'),
    'Connection options must not redirect cleanup',
  );
  assert(url.pathname.length > 1, 'Explicit database name required');
  return url;
}

export async function identity(db: Client) {
  const row = (
    await db.query(
      'SELECT current_database() AS database, current_schema() AS schema, host(inet_server_addr()) AS address, inet_server_port() AS port',
    )
  ).rows[0];
  assert.equal(row.schema, 'public');
  assert(
    ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(row.address),
    'Server must be local',
  );
  return row as {
    database: string;
    schema: string;
    address: string;
    port: number;
  };
}

export async function snapshot(db: Client) {
  const tables = (
    await db.query<{ name: string }>(
      "SELECT schemaname || '.' || tablename AS name FROM pg_tables WHERE schemaname !~ '^pg_' AND schemaname <> 'information_schema' ORDER BY 1",
    )
  ).rows.map((r) => r.name);
  assert.deepEqual(
    tables,
    allowed.map((t) => `public.${t}`).sort(),
    'Unexpected tables: inspect and classify before cleanup',
  );
  const counts: Record<string, number> = {},
    digests: Record<string, string> = {};
  for (const table of allowed) {
    const row = (
      await db.query(
        `SELECT count(*)::int AS count, md5(coalesce(string_agg(row_to_json(t)::text, E'\\n' ORDER BY row_to_json(t)::text), '')) AS digest FROM public.${quote(table)} t`,
      )
    ).rows[0];
    counts[table] = row.count;
    digests[table] = row.digest;
  }
  const structure = (
    await db.query(`SELECT 'column' AS kind, table_name AS name, ordinal_position::text AS position, column_name || ':' || udt_name || ':' || is_nullable || ':' || coalesce(column_default,'') AS definition FROM information_schema.columns WHERE table_schema='public'
    UNION ALL SELECT 'constraint', c.conrelid::regclass::text, c.conname, pg_get_constraintdef(c.oid) || ':' || c.convalidated::text FROM pg_constraint c JOIN pg_namespace n ON n.oid=c.connamespace WHERE n.nspname='public'
    UNION ALL SELECT 'index', tablename, indexname, indexdef FROM pg_indexes WHERE schemaname='public'
    UNION ALL SELECT 'trigger', event_object_table, trigger_name, action_statement FROM information_schema.triggers WHERE trigger_schema='public'
    ORDER BY 1,2,3,4`)
  ).rows;
  const sequences: Record<string, unknown> = {};
  for (const s of (
    await db.query<{ sequencename: string }>(
      "SELECT sequencename FROM pg_sequences WHERE schemaname='public' ORDER BY sequencename",
    )
  ).rows)
    sequences[s.sequencename] = (
      await db.query(
        `SELECT last_value::text, is_called FROM public.${quote(s.sequencename)}`,
      )
    ).rows[0];
  return {
    counts,
    digests,
    structure: hash(structure),
    definitions: structure,
    sequences,
    fingerprint: hash({ counts, digests, structure, sequences }),
  };
}

async function verifyRoster(db: Client, p: CleanupPlan) {
  const users = (
    await db.query<{ id: number; role: string; station_id: number | null }>(
      'SELECT u.id,r.name AS role,u.station_id FROM public.users u JOIN public.roles r ON r.id=u.role_id WHERE u.id=ANY($1::int[])',
      [retainedUsers(p)],
    )
  ).rows;
  assert.equal(users.length, 8, 'A retained user is missing');
  for (const [userId, role] of [
    [p.adminId, 'ADMIN'],
    [p.hrId, 'HR'],
    ...p.stations.flatMap((s) => [
      [s.managerId, 'MANAGER'],
      ...s.employeeIds.map((e) => [e, 'EMPLOYEE']),
    ]),
  ] as [number, string][])
    assert.equal(
      users.find((u) => u.id === userId)?.role,
      role,
      `User ${userId} must already have role ${role}; no promotion allowed`,
    );
  assert(
    users
      .filter((u) => [p.adminId, p.hrId].includes(u.id))
      .every((u) => u.station_id === null),
    'ADMIN/HR scope must already be system-wide',
  );
  assert.equal(
    (
      await db.query('SELECT id FROM public.stations WHERE id=ANY($1::int[])', [
        p.stations.map((s) => s.id),
      ])
    ).rowCount,
    2,
    'A retained station is missing',
  );
}

export async function cleanup(
  db: Client,
  input: CleanupPlan,
  execute = false,
  beforeCommit?: () => Promise<void>,
  expectedFingerprint?: string,
) {
  const p = cleanupPlanSchema.parse(input);
  await identity(db);
  await db.query(
    execute
      ? 'BEGIN ISOLATION LEVEL SERIALIZABLE'
      : 'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY',
  );
  try {
    if (execute) {
      await db.query("SET LOCAL lock_timeout='5s'");
      await db.query(
        `LOCK TABLE ${allowed.map((t) => `public.${quote(t)}`).join(',')} IN ACCESS EXCLUSIVE MODE NOWAIT`,
      );
      const others = await db.query(
        "SELECT pid FROM pg_stat_activity WHERE datname=current_database() AND pid<>pg_backend_pid() AND backend_type='client backend'",
      );
      assert.equal(
        others.rowCount,
        0,
        'Stop all other application/database clients before cleanup',
      );
    }
    const before = await snapshot(db);
    if (expectedFingerprint)
      assert.equal(
        before.fingerprint,
        expectedFingerprint,
        'Database changed after backup verification',
      );
    await verifyRoster(db, p);
    if (!execute) {
      await db.query('ROLLBACK');
      return {
        executed: false,
        before,
        retainedUserIds: retainedUsers(p),
        retainedStationIds: p.stations.map((s) => s.id),
      };
    }
    const immutableUsers = (
      await db.query(
        'SELECT id, name, email, password_hash, role_id, station_id, token_version, created_at FROM public.users WHERE id=ANY($1::int[]) ORDER BY id',
        [retainedUsers(p)],
      )
    ).rows;
    const immutableStations = (
      await db.query(
        'SELECT id,address,latitude,longitude,device_key_hash,created_at FROM public.stations WHERE id=ANY($1::int[]) ORDER BY id',
        [p.stations.map((s) => s.id)],
      )
    ).rows;
    const hardware = (
      await db.query(
        'SELECT id, station_id, number FROM public.pumps WHERE station_id=ANY($1::int[]) ORDER BY id',
        [p.stations.map((s) => s.id)],
      )
    ).rows;
    const tanks = (
      await db.query(
        'SELECT * FROM public.tanks WHERE station_id=ANY($1::int[]) ORDER BY id',
        [p.stations.map((s) => s.id)],
      )
    ).rows;
    for (const table of operational)
      await db.query(`DELETE FROM public.${quote(table)}`);
    // Existing rows are configuration; absence also means MANUAL. Preserve rows
    // if present, clear every automatic application reference and advance version.
    await db.query(
      "UPDATE public.pricing_policies SET mode='MANUAL',markup_bps=NULL,series_key=NULL,last_reference_at=NULL,last_reference_id=NULL,last_applied_version=NULL,version=version+1,updated_by=$1,updated_at=now()",
      [p.adminId],
    );
    await db.query('UPDATE public.stations SET manager_id=NULL');
    for (const s of p.stations) {
      await db.query(
        'UPDATE public.users SET station_id=$1 WHERE id=ANY($2::int[])',
        [s.id, s.employeeIds],
      );
      await db.query(
        'UPDATE public.stations SET name=$1,manager_id=$2,is_active=true WHERE id=$3',
        [s.name, s.managerId, s.id],
      );
    }
    await db.query(
      'UPDATE public.users SET is_active=true,token_version=token_version+1 WHERE id=ANY($1::int[])',
      [retainedUsers(p)],
    );
    await db.query('DELETE FROM public.users WHERE NOT(id=ANY($1::int[]))', [
      retainedUsers(p),
    ]);
    for (const table of ['pumps', 'tanks'])
      await db.query(
        `DELETE FROM public.${quote(table)} WHERE NOT(station_id=ANY($1::int[]))`,
        [p.stations.map((s) => s.id)],
      );
    await db.query("UPDATE public.pumps SET status='IDLE'");
    await db.query('DELETE FROM public.stations WHERE NOT(id=ANY($1::int[]))', [
      p.stations.map((s) => s.id),
    ]);
    await db.query('SET CONSTRAINTS ALL IMMEDIATE');
    const after = await snapshot(db);
    for (const t of master)
      assert.equal(
        after.digests[t],
        before.digests[t],
        `Master data changed: ${t}`,
      );
    assert.equal(after.structure, before.structure, 'Schema changed');
    assert.deepEqual(after.sequences, before.sequences, 'Sequences changed');
    for (const t of operational)
      assert.equal(after.counts[t], 0, `Operational rows remain: ${t}`);
    assert.equal(after.counts.users, 8);
    assert.equal(after.counts.stations, 2);
    await verifyRoster(db, p);
    const actualUsers = (
      await db.query(
        'SELECT id, name, email, password_hash, role_id, station_id, token_version, created_at, is_active FROM public.users ORDER BY id',
      )
    ).rows;
    for (const original of immutableUsers) {
      const actual = actualUsers.find((u) => u.id === original.id)!;
      assert.equal(actual.is_active, true);
      assert.equal(actual.token_version, original.token_version + 1);
      const employeeStation = p.stations.find((s) =>
        s.employeeIds.includes(original.id),
      );
      assert.equal(
        actual.station_id,
        employeeStation?.id ?? original.station_id,
      );
      const { is_active: active, ...rest } = actual;
      assert(active);
      assert.deepEqual(
        {
          ...rest,
          station_id: original.station_id,
          token_version: original.token_version,
        },
        original,
        'Retained account identity changed',
      );
    }
    assert.deepEqual(
      (
        await db.query(
          'SELECT id,address,latitude,longitude,device_key_hash,created_at FROM public.stations ORDER BY id',
        )
      ).rows,
      immutableStations,
    );
    assert.deepEqual(
      (
        await db.query(
          'SELECT id, station_id, number FROM public.pumps ORDER BY id',
        )
      ).rows,
      hardware,
    );
    assert.deepEqual(
      (await db.query('SELECT * FROM public.tanks ORDER BY id')).rows,
      tanks,
    );
    assert.equal(
      (
        await db.query(
          "SELECT count(*)::int AS n FROM public.pricing_policies WHERE mode<>'MANUAL' OR markup_bps IS NOT NULL OR series_key IS NOT NULL OR last_reference_at IS NOT NULL OR last_reference_id IS NOT NULL OR last_applied_version IS NOT NULL",
        )
      ).rows[0].n,
      0,
    );
    for (const s of p.stations) {
      assert.equal(
        (
          await db.query(
            'SELECT id FROM public.stations WHERE id=$1 AND manager_id=$2 AND name=$3 AND is_active',
            [s.id, s.managerId, s.name],
          )
        ).rowCount,
        1,
      );
      assert.equal(
        (
          await db.query(
            'SELECT id FROM public.users WHERE station_id=$1 AND id=ANY($2::int[]) AND is_active',
            [s.id, s.employeeIds],
          )
        ).rowCount,
        2,
      );
    }
    await beforeCommit?.();
    await db.query('COMMIT');
    return {
      executed: true,
      before,
      after,
      retainedUserIds: retainedUsers(p),
      retainedStationIds: p.stations.map((s) => s.id),
    };
  } catch (error) {
    await db.query('ROLLBACK');
    throw error;
  }
}

async function main() {
  process.chdir(fileURLToPath(new URL('../../../', import.meta.url)));
  dotenv.config({ path: resolve('apps/api/.env'), quiet: true });
  const args = process.argv.slice(2);
  const value = (key: string) => {
    const i = args.indexOf(key);
    return i === -1 ? undefined : args[i + 1];
  };
  assert(
    args.every(
      (a, i) =>
        ['--plan', '--backup', '--confirm-database'].includes(args[i - 1]) ||
        [
          '--plan',
          '--backup',
          '--confirm-database',
          '--execute',
          '--writers-stopped',
        ].includes(a),
    ),
    'Unknown argument',
  );
  const url = validateTarget(process.env.DATABASE_URL ?? '');
  const plan = cleanupPlanSchema.parse(
    JSON.parse(await readFile(value('--plan') ?? '', 'utf8')),
  );
  const execute = args.includes('--execute');
  const db = new Client({ connectionString: url.toString() });
  try {
    await db.connect();
    const target = await identity(db);
    let expectedFingerprint: string | undefined;
    if (execute) {
      assert(
        args.includes('--writers-stopped'),
        'Explicit stopped-writers acknowledgement required',
      );
      assert.equal(
        value('--confirm-database'),
        target.database,
        'Explicit database confirmation required',
      );
      const backupPath = value('--backup');
      assert(backupPath, 'Verified backup required');
      const receipt = JSON.parse(
        await readFile(`${backupPath}.verified.json`, 'utf8'),
      );
      const archive = await readFile(backupPath);
      assert.equal(
        archive.subarray(0, 5).toString(),
        'PGDMP',
        'Custom PostgreSQL archive required',
      );
      assert.equal(
        createHash('sha256').update(archive).digest('hex'),
        receipt.sha256,
        'Backup checksum mismatch',
      );
      assert.equal(
        receipt.source.database,
        target.database,
        'Backup database mismatch',
      );
      assert.equal(receipt.source.port, target.port, 'Backup port mismatch');
      assert.equal(
        receipt.source.address,
        target.address,
        'Backup server mismatch',
      );
      assert.equal(
        receipt.restoreVerified,
        true,
        'Isolated restore verification required',
      );
      assert.equal(
        receipt.fingerprint,
        (await snapshot(db)).fingerprint,
        'Database changed since verified backup; make a new backup',
      );
      expectedFingerprint = receipt.fingerprint;
    }
    console.log(
      JSON.stringify(
        await cleanup(db, plan, execute, undefined, expectedFingerprint),
        null,
        2,
      ),
    );
  } finally {
    await db.end();
  }
}
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
)
  main().catch(() => {
    console.error(
      'Cleanup refused or rolled back. Check local environment, plan, verified backup and stopped clients; no credentials are logged.',
    );
    process.exitCode = 1;
  });
