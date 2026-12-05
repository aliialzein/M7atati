/** Opt-in acceptance against the developer's existing servers and sandbox.
 * Creates two real QA orders through React. Never changes existing orders.
 * Uses the documented, ignored QA credential locally; never logs credentials.
 */
import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { resolve } from 'node:path';
import { prisma } from '../../src/database/prisma.js';
import '../../src/config/env.js';
assert(
  process.argv.includes('--allow-normal-qa'),
  'Explicit normal sandbox QA authorization required',
);
assert(
  process.env.STRIPE_SECRET_KEY?.startsWith('sk_test_'),
  'Sandbox key required',
);
assert(
  ['localhost', '127.0.0.1', '[::1]'].includes(
    new URL(process.env.DATABASE_URL!).hostname,
  ),
  'Local database only',
);
const protectedIds = [86052, 86053, 86054];
const snapshot = () =>
  prisma.fuelOrder.findMany({
    where: { id: { in: protectedIds } },
    include: { payments: true, events: true },
    orderBy: { id: 'asc' },
  });
try {
  const before = JSON.stringify(await snapshot());
  const docs = await readFile('apps/api/docs/qa-test-data.md', 'utf8');
  const password = docs
    .split('\n')
    .find((line) => line.includes('user-selected password'))
    ?.match(/`([^`]+)`/)?.[1];
  assert(password, 'Private documented QA credentials required');
  const users = await prisma.user.findMany({
    where: { id: { in: [72012, 72003, 72005, 72007] } },
    include: { role: true },
  });
  const customer = users.find((u) => u.id === 72012),
    manager = users.find((u) => u.id === 72003),
    employee = users.find((u) => u.id === 72005),
    foreign = users.find((u) => u.id === 72007);
  assert(
    customer?.isActive &&
      manager?.isActive &&
      employee?.isActive &&
      foreign?.isActive,
    'Active QA accounts required',
  );
  const station = await prisma.station.findUniqueOrThrow({
    where: { id: 71001 },
    include: { pumps: true },
  });
  assert(
    station.isActive &&
      station.managerId === manager.id &&
      employee.stationId === station.id &&
      foreign.stationId !== station.id,
    'QA station associations required',
  );
  const fuel = await prisma.fuelType.findFirstOrThrow({
    orderBy: { id: 'asc' },
  });
  const resume = process.argv.find((a) => a.startsWith('--resume='))?.slice(9);
  if (resume) {
    const row = await prisma.fuelOrder.findUniqueOrThrow({
      where: { id: Number(resume) },
    });
    assert(
      !protectedIds.includes(row.id) &&
        row.id > 86054 &&
        row.userId === customer.id &&
        row.stationId === station.id &&
        row.status === 'PENDING',
      'Only an existing paid QA order may resume',
    );
  }
  for (const url of [
    'http://127.0.0.1:4000/api/health/ready',
    'http://127.0.0.1:5173',
  ])
    assert.equal(
      (await fetch(url)).status,
      200,
      'Normal servers must already be ready',
    );
  const child = spawn(
    process.execPath,
    [resolve('apps/web/scripts/payment-browser.mjs')],
    { windowsHide: true, stdio: ['pipe', 'inherit', 'inherit'] },
  );
  child.stdin!.end(
    JSON.stringify({
      normal: true,
      resumeOrder: resume ? Number(resume) : undefined,
      origin: 'http://127.0.0.1:5173',
      customer: customer.email,
      manager: manager.email,
      employee: employee.email,
      foreign: foreign.email,
      employeeId: employee.id,
      stationId: station.id,
      fuelTypeId: fuel.id,
      password,
    }),
  );
  assert.equal(
    await new Promise((r) => child.on('exit', r)),
    0,
    'Normal browser acceptance failed',
  );
  const report = JSON.parse(
    await readFile('outputs/order-payment/browser-normal.json', 'utf8'),
  ) as { delivery: number; assigned: number };
  const rows = await prisma.fuelOrder.findMany({
    where: { id: { in: [report.delivery, report.assigned] } },
    include: { payments: true, events: true },
  });
  for (const row of rows) {
    assert.equal(row.status, 'COMPLETED');
    assert.equal(row.stationId, station.id);
    assert.equal(row.userId, customer.id);
    assert.equal(row.assignedEmployeeId, employee.id);
    assert(row.completedAt);
    assert.equal(row.payments.length, 1);
    assert.equal(row.payments[0].status, 'PAID');
    assert(row.payments[0].confirmedAt);
    assert.equal(row.events.filter((e) => e.toStatus === 'PENDING').length, 1);
    assert.equal(
      row.events.filter((e) => e.toStatus === 'COMPLETED').length,
      1,
    );
  }
  assert.equal(
    JSON.stringify(await snapshot()),
    before,
    'Existing incident records must remain unchanged',
  );
  await writeFile(
    'outputs/order-payment/normal-postgres.json',
    JSON.stringify(
      {
        passed: true,
        protectedOrdersUnchanged: protectedIds,
        orders: rows.map((r) => ({
          id: r.id,
          status: r.status,
          stationId: r.stationId,
          customerId: r.userId,
          employeeId: r.assignedEmployeeId,
          paymentId: r.payments[0].id,
          paymentStatus: r.payments[0].status,
          events: r.events.map((e) => ({ from: e.fromStatus, to: e.toStatus })),
        })),
      },
      null,
      2,
    ),
  );
  console.log(
    JSON.stringify({
      normalPostgresVerified: true,
      orders: rows.map((r) => r.id),
      protectedOrdersUnchanged: protectedIds,
    }),
  );
} catch {
  console.error(
    'Normal sandbox acceptance failed; inspect sanitized browser results.',
  );
  process.exitCode = 1;
} finally {
  await prisma.$disconnect();
}
