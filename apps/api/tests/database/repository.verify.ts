/** Empty-database provisioning and optional cleanup safety, never application data. */
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { mkdir, readdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { Client } from 'pg';
import dotenv from 'dotenv';

assert(
  process.argv.includes('--allow-local-qa'),
  'Explicit local QA opt-in required',
);
process.chdir(fileURLToPath(new URL('../../../../', import.meta.url)));
dotenv.config({ path: 'apps/api/.env', quiet: true });
const tsxCli = createRequire(import.meta.url).resolve('tsx/cli');
const source = new URL(process.env.DATABASE_URL!);
assert(['localhost', '127.0.0.1', '[::1]'].includes(source.hostname));
const name = 'm7atati_repository_' + randomUUID().replaceAll('-', '');
assert(/^m7atati_repository_[a-f0-9]{32}$/.test(name));
const target = new URL(source);
target.pathname = '/' + name;
target.search = '';
const environment = {
  ...process.env,
  DATABASE_URL: target.toString(),
  NODE_ENV: 'development',
  PRICING_SYNC_ENABLED: 'false',
  STRIPE_ENABLED: 'false',
  STRIPE_SECRET_KEY: '',
  STRIPE_WEBHOOK_SECRET: '',
  OILAPI_API_KEY: '',
  PASSWORD_RECOVERY_ENABLED: 'false',
  JWT_ACCESS_SECRET: randomBytes(32).toString('hex'),
  JWT_REFRESH_SECRET: randomBytes(32).toString('hex'),
  ALLOWED_ORIGINS: 'http://localhost:3000',
};
const control = new Client({ connectionString: source.toString() });
let db: Client | undefined,
  created = false;
const checks: string[] = [];
const check = (label: string, valid: boolean) => {
  assert(valid, label);
  checks.push(label);
};
async function run(script: string, args: string[]) {
  await new Promise<void>((ok, fail) => {
    const child = spawn(process.execPath, [resolve(script), ...args], {
      env: environment,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    // Command output stays private; provider/connection errors may contain secrets.
    let diagnostic = '';
    child.stdout.on('data', (data) => {
      diagnostic += data.toString();
    });
    child.stderr.on('data', (data) => {
      diagnostic += data.toString();
    });
    child.once('error', () =>
      fail(Error('Provisioning command could not start')),
    );
    child.once('exit', (code) => {
      for (const secret of new Set(
        [source.password, decodeURIComponent(source.password)].filter(Boolean),
      ))
        diagnostic = diagnostic.replaceAll(secret, '[redacted]');
      writeFile(
        resolve(
          'outputs/checkpoint',
          script.includes('prisma/build')
            ? 'fresh-prisma.log'
            : 'fresh-cleanup.log',
        ),
        diagnostic,
      ).then(
        () =>
          code === 0
            ? ok()
            : fail(
                Error(
                  `Provisioning command failed (${code}); output retained privately`,
                ),
              ),
        () => fail(Error('Could not retain private provisioning diagnostics')),
      );
    });
  });
}
try {
  await mkdir('outputs/checkpoint', { recursive: true });
  await mkdir('outputs/database-cleanup', { recursive: true });
  await control.connect();
  await control.query(`CREATE DATABASE "${name}"`);
  created = true;
  await run('node_modules/prisma/build/index.js', [
    'migrate',
    'deploy',
    '--config',
    'apps/api/prisma.config.ts',
  ]);
  db = new Client({ connectionString: target.toString() });
  await db.connect();
  const expected = (await readdir('apps/api/prisma/migrations')).filter((n) =>
    /^\d/.test(n),
  ).length;
  check(
    'All migrations replay from an empty database',
    (
      await db.query(
        'SELECT count(*)::int n FROM _prisma_migrations WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL',
      )
    ).rows[0].n === expected,
  );
  await run('node_modules/prisma/build/index.js', [
    'db',
    'seed',
    '--config',
    'apps/api/prisma.config.ts',
  ]);
  await run('node_modules/prisma/build/index.js', [
    'db',
    'seed',
    '--config',
    'apps/api/prisma.config.ts',
  ]);
  check(
    'Seed is repeatable and provisions six roles',
    (await db.query('SELECT count(*)::int n FROM roles')).rows[0].n === 6,
  );
  check(
    'Seed provisions 28 permissions',
    (await db.query('SELECT count(*)::int n FROM permissions')).rows[0].n ===
      28,
  );
  check(
    'Manager schedule permission is provisioned',
    (
      await db.query(
        "SELECT 1 FROM role_permissions rp JOIN roles r ON r.id=rp.role_id JOIN permissions p ON p.id=rp.permission_id WHERE r.name='MANAGER' AND p.key='shifts.read'",
      )
    ).rowCount === 1,
  );
  check(
    'HR retains employee management without generic account updates',
    (
      await db.query(
        "SELECT p.key FROM role_permissions rp JOIN roles r ON r.id=rp.role_id JOIN permissions p ON p.id=rp.permission_id WHERE r.name='HR' AND p.key='users.update'",
      )
    ).rowCount === 0,
  );
  const ids: number[] = [];
  for (const [index, role] of [
    'ADMIN',
    'HR',
    'MANAGER',
    'MANAGER',
    'EMPLOYEE',
    'EMPLOYEE',
    'EMPLOYEE',
    'EMPLOYEE',
    'CUSTOMER',
  ].entries())
    ids.push(
      (
        await db.query(
          'INSERT INTO users(name,email,password_hash,role_id,updated_at) SELECT $1,$2,$3,id,now() FROM roles WHERE name=$4 RETURNING id',
          [
            'Isolated Fixture ' + index,
            `fixture${index}@example.invalid`,
            'unusable-fixture-hash',
            role,
          ],
        )
      ).rows[0].id,
    );
  const stations: number[] = [];
  for (let i = 0; i < 3; i++)
    stations.push(
      (
        await db.query(
          'INSERT INTO stations(name,address) VALUES($1,$2) RETURNING id',
          ['Fixture ' + i, 'Isolated test address'],
        )
      ).rows[0].id,
    );
  await run(tsxCli, [
    'apps/api/scripts/provision-local-catalog.ts',
    String(stations[0]),
  ]);
  check(
    'Supported local catalog provisioning creates both fuels',
    (await db.query('SELECT count(*)::int n FROM fuel_types')).rows[0].n === 2,
  );
  check(
    'Supported local catalog provisioning creates station pumps',
    (await db.query('SELECT count(*)::int n FROM pumps')).rows[0].n === 2,
  );
  Object.assign(process.env, environment);
  const { app } = await import('../../src/app.js');
  const { prisma } = await import('../../src/database/prisma.js');
  const { default: request } = await import('supertest');
  try {
    check(
      'Fresh application health is available',
      (await request(app).get('/api/health')).status === 200,
    );
    check(
      'Fresh application connects through Prisma',
      (await request(app).get('/api/health/ready')).status === 200,
    );
  } finally {
    await prisma.$disconnect();
  }
  if (process.argv.includes('--cleanup')) {
    // This local-only receipt table is intentionally absent from operational migrations.
    // Supply it only in this disposable database for the cleanup's strict table inventory.
    await db.query('CREATE TABLE _qa_seed_receipts (id text PRIMARY KEY)');
    await db.query("INSERT INTO _qa_seed_receipts VALUES ('isolated-fixture')");
    const plan = {
      adminId: ids[0],
      hrId: ids[1],
      stations: [0, 1].map((i) => ({
        id: stations[i],
        name: 'Retained fixture ' + i,
        managerId: ids[2 + i],
        employeeIds: ids.slice(4 + i * 2, 6 + i * 2),
      })),
    };
    const path = resolve('outputs/checkpoint/cleanup-fixture-plan.json');
    await writeFile(path, JSON.stringify(plan));
    await db.end();
    db = undefined;
    await run(tsxCli, [
      'apps/api/tests/database/development-cleanup.verify.ts',
      '--allow-local-cleanup-tests',
      '--plan',
      path,
    ]);
    checks.push(
      'Backup/restore and cleanup safety verifier passes using disposable data only',
    );
  }
  console.log(
    JSON.stringify({
      checks: checks.length,
      passed: true,
      migrations: expected,
      cleanup: process.argv.includes('--cleanup'),
    }),
  );
} catch {
  console.error(
    'Isolated repository verification failed; inspect private checkpoint logs',
  );
  process.exitCode = 1;
} finally {
  await db?.end();
  if (created) await control.query(`DROP DATABASE "${name}"`);
  await control.end();
  await writeFile(
    'outputs/checkpoint/fresh-database.json',
    JSON.stringify({ checks, passed: process.exitCode !== 1 }, null, 2),
  );
}
