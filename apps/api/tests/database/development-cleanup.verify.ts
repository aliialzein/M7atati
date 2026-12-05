import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, writeFile, stat } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from 'pg';
import dotenv from 'dotenv';
import {
  cleanup,
  cleanupPlanSchema,
  identity,
  snapshot,
  validateTarget,
} from '../../scripts/clean-development-data.js';
assert(
  process.argv.includes('--allow-local-cleanup-tests'),
  'Explicit local cleanup test authorization required',
);
const planArg = process.argv.indexOf('--plan');
assert(
  planArg >= 0 && process.argv[planArg + 1],
  'Explicit approved plan file required',
);
process.chdir(fileURLToPath(new URL('../../../../', import.meta.url)));
dotenv.config({ path: 'apps/api/.env', quiet: true });
const sourceUrl = validateTarget(process.env.DATABASE_URL!);
const db = new Client({ connectionString: sourceUrl.toString() });
const bin =
  process.env.PG_BIN ??
  (process.platform === 'win32' ? 'C:/Program Files/PostgreSQL/18/bin/' : '');
const env = {
  ...process.env,
  PGHOST: sourceUrl.hostname,
  PGPORT: sourceUrl.port || '5432',
  PGUSER: decodeURIComponent(sourceUrl.username),
  PGPASSWORD: decodeURIComponent(sourceUrl.password),
  PGDATABASE: sourceUrl.pathname.slice(1),
};
function run(exe: string, args: string[], database = env.PGDATABASE) {
  return new Promise<string>((ok, fail) => {
    const command =
      process.platform === 'win32' ? exe : exe.replace(/\.exe$/, '');
    const child = spawn(bin ? resolve(bin, command) : command, args, {
      env: { ...env, PGDATABASE: database },
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let output = '',
      error = '';
    child.stdout.on('data', (d) => (output += d));
    child.stderr.on('data', (d) => (error += d));
    child.on('error', () => fail(Error('PostgreSQL tool could not start')));
    child.on('exit', (code) =>
      code === 0
        ? ok(output)
        : fail(
            Error(
              'PostgreSQL tool failed: ' +
                error.replaceAll(env.PGPASSWORD, '[redacted]'),
            ),
          ),
    );
  });
}
const restoreName =
  'm7atati_cleanup_verify_' + randomUUID().replaceAll('-', '');
assert(/^m7atati_cleanup_verify_[a-f0-9]{32}$/.test(restoreName));
let isolated: Client | undefined,
  created = false;
const report: Record<string, unknown> = { checks: [] };
const checks = report.checks as string[];
const check = (v: boolean, name: string) => {
  assert(v, name);
  checks.push(name);
};
try {
  await db.connect();
  const source = await identity(db),
    before = await snapshot(db);
  assert.equal(
    (
      await db.query(
        "SELECT pid FROM pg_stat_activity WHERE datname=current_database() AND pid<>pg_backend_pid() AND backend_type='client backend'",
      )
    ).rowCount,
    0,
    'Other source clients still connected',
  );
  await mkdir('backups/database', { recursive: true });
  const backup = resolve(
    'backups/database/m7atati-' +
      new Date().toISOString().replaceAll(':', '-').replaceAll('.', '-') +
      '.dump',
  );
  await run('pg_dump.exe', [
    '--format=custom',
    '--no-password',
    '--file',
    backup,
  ]);
  check((await stat(backup)).size > 0, 'Backup nonempty');
  const listing = await run('pg_restore.exe', ['--list', backup]);
  check(
    listing.includes('_prisma_migrations') &&
      listing.includes('TABLE DATA public payments') &&
      listing.includes('TABLE DATA public users'),
    'Archive lists schema, financial data, users and migrations',
  );
  await writeFile(backup + '.list', listing);
  const schema = await run('pg_dump.exe', ['--schema-only', '--no-password']);
  await writeFile(backup + '.schema.sql', schema);
  await db.query(`CREATE DATABASE "${restoreName}"`);
  created = true;
  await run(
    'pg_restore.exe',
    ['--exit-on-error', '--no-password', '--dbname', restoreName, backup],
    restoreName,
  );
  const restoredUrl = new URL(sourceUrl);
  restoredUrl.pathname = '/' + restoreName;
  isolated = new Client({ connectionString: restoredUrl.toString() });
  await isolated.connect();
  const restored = await snapshot(isolated);
  await writeFile(
    'outputs/database-cleanup/restore-comparison.json',
    JSON.stringify({ before, restored }, null, 2),
  );
  console.log(
    JSON.stringify({
      differentData: Object.keys(before.digests).filter(
        (t) => before.digests[t] !== restored.digests[t],
      ),
      differentStructure: before.structure !== restored.structure,
      differentSequences:
        JSON.stringify(before.sequences) !== JSON.stringify(restored.sequences),
    }),
  );
  const normalize = (rows: typeof before.definitions) =>
    rows
      .map((r) => ({
        ...r,
        position: r.kind === 'column' ? '' : r.position,
        definition: r.definition
          .replaceAll(
            "((ARRAY['USD'::character varying, 'LBP'::character varying])::text[])",
            'CURRENCY_SET',
          )
          .replaceAll(
            "ARRAY[('USD'::character varying)::text, ('LBP'::character varying)::text]",
            'CURRENCY_SET',
          )
          .replaceAll('ANY (CURRENCY_SET)', 'ANY CURRENCY_SET'),
      }))
      .sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
  assert.deepEqual(restored.counts, before.counts);
  assert.deepEqual(restored.digests, before.digests);
  assert.deepEqual(restored.sequences, before.sequences);
  assert.deepEqual(
    normalize(restored.definitions),
    normalize(before.definitions),
  );
  checks.push(
    'Isolated restore matches all data, counts, sequences and schema semantics (dropped-column gaps and PostgreSQL cast deparsing normalized)',
  );
  check(
    (await snapshot(db)).fingerprint === before.fingerprint,
    'Source unchanged during backup',
  );
  const receipt = {
    source,
    backup,
    sha256: createHash('sha256')
      .update(await readFile(backup))
      .digest('hex'),
    fingerprint: before.fingerprint,
    counts: before.counts,
    restoreVerified: true,
    verifiedAt: new Date().toISOString(),
    verificationDatabase: restoreName,
  };
  await writeFile(backup + '.verified.json', JSON.stringify(receipt, null, 2));
  report.backup = backup;
  report.receipt = receipt;
  await writeFile(
    'outputs/database-cleanup/backup.json',
    JSON.stringify({ backup }, null, 2),
  );
  const plan = cleanupPlanSchema.parse(
    JSON.parse(await readFile(process.argv[planArg + 1], 'utf8')),
  );
  for (const url of [
    'postgres://host.example/m7atati',
    'postgres://localhost/m7atati?schema=other',
    'postgres://localhost/m7atati?options=-csearch_path=other',
  ]) {
    assert.throws(() => validateTarget(url));
    checks.push('Reject unsafe target ' + new URL(url).hostname);
  }
  assert.throws(() =>
    validateTarget('postgres://localhost/m7atati', 'production'),
  );
  checks.push('Reject production environment');
  assert.throws(() => cleanupPlanSchema.parse({ ...plan, hrId: plan.adminId }));
  checks.push('Reject duplicate retained users');
  const dry = await cleanup(isolated!, plan);
  check(
    !dry.executed &&
      (await snapshot(isolated)).fingerprint === restored.fingerprint,
    'Default dry-run preserves all records',
  );
  const wrongRole = structuredClone(plan);
  wrongRole.adminId = plan.stations[0].employeeIds[0];
  wrongRole.stations[0].employeeIds[0] = plan.adminId;
  await assert.rejects(() => cleanup(isolated!, wrongRole, true));
  check(
    (await snapshot(isolated)).fingerprint === restored.fingerprint,
    'Wrong existing role refused without writes',
  );
  await assert.rejects(() =>
    cleanup(
      isolated!,
      {
        ...plan,
        stations: [{ ...plan.stations[0], id: 999999 }, plan.stations[1]],
      },
      true,
    ),
  );
  check(
    (await snapshot(isolated)).fingerprint === restored.fingerprint,
    'Missing retained station refused',
  );
  await assert.rejects(() =>
    cleanup(isolated!, plan, true, async () => {
      throw Error('Injected precommit integrity failure');
    }),
  );
  check(
    (await snapshot(isolated)).fingerprint === restored.fingerprint,
    'Injected post-deletion failure rolls back every table, account change and sequence',
  );
  const competitor = new Client({ connectionString: restoredUrl.toString() });
  await competitor.connect();
  try {
    await assert.rejects(() => cleanup(isolated!, plan, true));
    checks.push('Concurrent database client blocks execution');
  } finally {
    await competitor.end();
  }
  await assert.rejects(() =>
    cleanup(isolated!, plan, true, undefined, 'stale-backup'),
  );
  check(
    (await snapshot(isolated)).fingerprint === restored.fingerprint,
    'Stale backup fingerprint refused under transaction lock',
  );
  const result = await cleanup(isolated!, plan, true);
  assert(result.after);
  check(
    result.after.counts.users === 8 && result.after.counts.stations === 2,
    'Isolated destructive cleanup yields exact approved baseline',
  );
  report.isolatedResult = result;
  check(
    (await snapshot(db)).fingerprint === before.fingerprint,
    'Source unchanged by all isolated destructive tests',
  );
  console.log(
    JSON.stringify(
      {
        backup,
        checks: checks.length,
        sourceUnchanged: true,
        restoreVerified: true,
      },
      null,
      2,
    ),
  );
} finally {
  await isolated?.end();
  if (created) await db.query(`DROP DATABASE "${restoreName}"`);
  await db.end();
  await writeFile(
    'outputs/database-cleanup/backup-test-report.json',
    JSON.stringify(report, null, 2),
  );
}
