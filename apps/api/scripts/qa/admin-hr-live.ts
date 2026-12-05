import { createRequire } from 'node:module';
/** Disposable-schema real browser/API/PG acceptance; only OilAPI is a fixture. */
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { readFile, readdir, writeFile, mkdir } from 'node:fs/promises';
import { spawn, type ChildProcess } from 'node:child_process';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'node:net';
import type { Server } from 'node:http';
import { Client } from 'pg';
import dotenv from 'dotenv';
import bcrypt from 'bcryptjs';
import { seedManagement, managementQuotes } from './admin-hr-fixture.js';
assert(
  process.argv.includes('--allow-local-qa'),
  'Explicit local QA authorization required',
);
process.chdir(fileURLToPath(new URL('../../../../', import.meta.url)));
for (const port of [4001, 5174])
  await new Promise<void>((resolve, reject) => {
    const probe = createServer();
    probe.once('error', () =>
      reject(
        new Error('QA ports already in use; preserving existing processes'),
      ),
    );
    probe.listen(port, '127.0.0.1', () => probe.close(() => resolve()));
  });
dotenv.config({ path: new URL('../../.env', import.meta.url), quiet: true });
const target = new URL(process.env.DATABASE_URL!);
assert(['localhost', '127.0.0.1', '[::1]'].includes(target.hostname));
const native = new Client({ connectionString: target.toString() }),
  schema = `management_qa_${randomUUID().replaceAll('-', '')}`;
target.searchParams.set('schema', schema);
process.env.DATABASE_URL = target.toString();
process.env.NODE_ENV = 'development';
process.env.ALLOWED_ORIGINS = 'http://127.0.0.1:5174';
process.env.WEB_APP_URL = 'http://127.0.0.1:5174';
process.env.STRIPE_ENABLED = 'false';
process.env.OILAPI_API_KEY = 'qa_fixture_not_a_credential';
process.env.PRICING_SYNC_ENABLED = 'true';
process.env.JWT_ACCESS_SECRET = randomBytes(32).toString('hex');
process.env.JWT_REFRESH_SECRET = randomBytes(32).toString('hex');
process.env.JWT_ISSUER = schema;
process.env.JWT_AUDIENCE = schema;
const children: ChildProcess[] = [];
let server: Server | undefined,
  stop: (() => Promise<void>) | undefined,
  database:
    (typeof import('../../src/database/prisma.js'))['prisma'] | undefined;
const report: Record<string, unknown> = {
  schema,
  externalProvider:
    'deterministic OilAPI fixture; real application API and PostgreSQL',
};
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));
await mkdir('outputs/admin-hr', { recursive: true });
try {
  await native.connect();
  await native.query(`CREATE SCHEMA "${schema}"`);
  await native.query(`SET search_path TO "${schema}"`);
  const folder = new URL('../../prisma/migrations/', import.meta.url);
  for (const name of (await readdir(folder))
    .filter((n) => /^\d/.test(n))
    .sort())
    await native.query(
      await readFile(new URL(`${name}/migration.sql`, folder), 'utf8'),
    );
  const { prisma } = await import('../../src/database/prisma.js');
  database = prisma;
  const password = `Qa1!${randomBytes(18).toString('hex')}`,
    f = await seedManagement(prisma, await bcrypt.hash(password, 10));
  const { FuelPricesService, fuelPricesService } =
    await import('../../src/modules/fuel-prices/fuel-prices.service.js');
  const { fuelPricesRepository } =
    await import('../../src/modules/fuel-prices/fuel-prices.repository.js');
  const { HttpError } = await import('../../src/types/http-error.js');
  let providerValue = '100',
    failed = false;
  const isolated = new FuelPricesService(fuelPricesRepository, async () => {
    if (failed) throw new HttpError('QA reference provider unavailable', 502);
    return managementQuotes(providerValue);
  });
  fuelPricesService.refresh = isolated.refresh.bind(isolated);
  await isolated.refresh();
  const { app } = await import('../../src/app.js');
  server = await new Promise<Server>((r, reject) => {
    const s = app.listen(4001, '127.0.0.1', () => r(s));
    s.once('error', reject);
  });
  const vite = spawn(
    process.execPath,
    [
      resolve(
        createRequire(resolve('apps/web/package.json')).resolve(
          'vite/package.json',
        ),
        '..',
        'bin/vite.js',
      ),
      '--host',
      '127.0.0.1',
      '--port',
      '5174',
      '--strictPort',
    ],
    {
      cwd: resolve('apps/web'),
      windowsHide: true,
      stdio: 'ignore',
      env: { ...process.env, API_PROXY_TARGET: 'http://127.0.0.1:4001' },
    },
  );
  children.push(vite);
  let ready = false;
  vite.on('error', () => {});
  for (let i = 0; i < 60; i++) {
    if (
      await fetch('http://127.0.0.1:5174')
        .then((r) => r.ok)
        .catch(() => false)
    ) {
      ready = true;
      break;
    }
    await pause(250);
  }
  assert(
    ready,
    'Vite did not become ready; run QA in a filesystem-capable process',
  );
  const browser = async (phase: number) => {
    const child = spawn(
      process.execPath,
      [resolve('apps/web/scripts/admin-hr-browser.mjs')],
      { windowsHide: true, stdio: ['pipe', 'inherit', 'inherit'] },
    );
    children.push(child);
    child.stdin!.end(
      JSON.stringify({
        phase,
        password,
        admin: f.admin.email,
        hr: f.hr.email,
        employeeId: f.employee.id,
        stationId: f.station.id,
        managerId: f.manager.id,
        unassignedStationId: f.unassigned.id,
      }),
    );
    assert.equal(
      await new Promise((r) => child.on('exit', r)),
      0,
      `Browser phase ${phase} failed`,
    );
  };
  await browser(1);
  const { startPricingSync } =
    await import('../../src/modules/fuel-prices/pricing.scheduler.js');
  stop = startPricingSync({ intervalMs: 1000 });
  await prisma.fuelPriceRefresh.updateMany({
    data: { nextAllowedAt: new Date(0) },
  });
  for (let i = 0; i < 80; i++) {
    if (
      (
        await prisma.sellingPrice.findFirst({
          where: { fuelTypeId: f.fuel.id, currency: 'LBP' },
          orderBy: { effectiveAt: 'desc' },
        })
      )?.unitPriceMinor === 110
    )
      break;
    await pause(200);
  }
  assert.equal(
    (
      await prisma.sellingPrice.findFirstOrThrow({
        where: { fuelTypeId: f.fuel.id, currency: 'LBP' },
        orderBy: { effectiveAt: 'desc' },
      })
    ).unitPriceMinor,
    110,
  );
  report.backgroundAutomaticApplication = true;
  await browser(2);
  const count = await prisma.sellingPrice.count();
  providerValue = '120';
  await prisma.fuelPriceRefresh.updateMany({
    data: { nextAllowedAt: new Date(0) },
  });
  for (let i = 0; i < 80; i++) {
    if (await prisma.fuelPrice.findFirst({ where: { price: 120 } })) break;
    await pause(200);
  }
  assert.equal(await prisma.sellingPrice.count(), count);
  report.manualModePreservedPrices = true;
  await stop();
  stop = undefined;
  failed = true;
  await prisma.fuelPriceRefresh.updateMany({
    data: { nextAllowedAt: new Date(0) },
  });
  await browser(3);
  report.passed = true;
  report.automaticTariffs = await prisma.sellingPrice.count({
    where: { origin: 'AUTOMATIC' },
  });
  console.log(
    JSON.stringify({
      adminHrBrowserPassed: true,
      automaticTariffs: report.automaticTariffs,
    }),
  );
} catch (error) {
  report.passed = false;
  console.error(
    JSON.stringify({
      adminHrBrowserPassed: false,
      reason:
        error instanceof assert.AssertionError
          ? error.message.split('\n')[0]
          : 'QA failure; inspect sanitized logs',
    }),
  );
  process.exitCode = 1;
} finally {
  await stop?.();
  for (const child of children.reverse()) child.kill();
  if (server) await new Promise<void>((r) => server!.close(() => r()));
  await database?.$disconnect();
  assert(/^management_qa_[a-f0-9]{32}$/.test(schema));
  await native.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
  await native.end();
  report.schemaRemoved = true;
  await writeFile(
    'outputs/admin-hr/browser-live.json',
    JSON.stringify(report, null, 2),
  );
}
