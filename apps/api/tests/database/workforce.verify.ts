import { createRequire } from 'node:module';
/** Real API/PostgreSQL verification in a disposable schema; no provider calls. */
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { readFile, readdir, mkdir, writeFile } from 'node:fs/promises';
import { spawn, type ChildProcess } from 'node:child_process';
import type { Server } from 'node:http';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'node:net';
import { Client } from 'pg';
import dotenv from 'dotenv';
import bcrypt from 'bcryptjs';
import request from 'supertest';
import { seedManagement } from '../../scripts/qa/admin-hr-fixture.js';
assert(
  process.argv.includes('--allow-local-qa'),
  'Explicit isolated local test authorization required',
);
process.chdir(fileURLToPath(new URL('../../../../', import.meta.url)));
dotenv.config({ path: 'apps/api/.env', quiet: true });
if (process.argv.includes('--browser'))
  for (const port of [4001, 5174])
    await new Promise<void>((ok, fail) => {
      const probe = createServer();
      probe.once('error', () =>
        fail(new Error('Test ports occupied; preserving existing processes')),
      );
      probe.listen(port, '127.0.0.1', () => probe.close(() => ok()));
    });
const url = new URL(process.env.DATABASE_URL!);
assert(['localhost', '127.0.0.1', '[::1]'].includes(url.hostname));
const native = new Client({ connectionString: url.toString() }),
  schema = 'workforce_qa_' + randomUUID().replaceAll('-', '');
url.searchParams.set('schema', schema);
process.env.DATABASE_URL = url.toString();
process.env.NODE_ENV = 'development';
process.env.PRICING_SYNC_ENABLED = 'false';
process.env.STRIPE_ENABLED = 'false';
process.env.ALLOWED_ORIGINS = 'http://127.0.0.1:5174';
process.env.JWT_ACCESS_SECRET = randomBytes(32).toString('hex');
process.env.JWT_REFRESH_SECRET = randomBytes(32).toString('hex');
process.env.JWT_ISSUER = schema;
process.env.JWT_AUDIENCE = schema;
const checks: string[] = [];
const check = (name: string, ok: boolean) => {
  assert(ok, name);
  checks.push(name);
};
let database:
    (typeof import('../../src/database/prisma.js'))['prisma'] | undefined,
  server: Server | undefined;
const children: ChildProcess[] = [];
await mkdir('outputs/workforce', { recursive: true });
try {
  await native.connect();
  await native.query(`CREATE SCHEMA "${schema}"`);
  await native.query(`SET search_path TO "${schema}"`);
  const folder = resolve('apps/api/prisma/migrations');
  for (const name of (await readdir(folder))
    .filter((n) => /^\d/.test(n))
    .sort())
    await native.query(
      await readFile(resolve(folder, name, 'migration.sql'), 'utf8'),
    );
  const { prisma } = await import('../../src/database/prisma.js');
  database = prisma;
  const password = 'Qa1!' + randomBytes(16).toString('hex'),
    f = await seedManagement(prisma, await bcrypt.hash(password, 10));
  for (const [role, grants] of Object.entries({
    HR: ['shifts.manage', 'shifts.read', 'employees.transfer'],
    MANAGER: [
      'shifts.read',
      'reports.read',
      'attendance.read',
      'orders.read',
      'orders.update',
    ],
    EMPLOYEE: [
      'shifts.read',
      'attendance.read',
      'orders.read',
      'orders.update',
    ],
  }))
    for (const key of grants) {
      const r = await prisma.role.findUniqueOrThrow({ where: { name: role } }),
        p = await prisma.permission.upsert({
          where: { key },
          update: {},
          create: { key },
        });
      await prisma.rolePermission.upsert({
        where: { roleId_permissionId: { roleId: r.id, permissionId: p.id } },
        update: {},
        create: { roleId: r.id, permissionId: p.id },
      });
    }
  const { app } = await import('../../src/app.js');
  const { tokenService } =
    await import('../../src/modules/auth/token.service.js');
  const { businessToday, calendarBoundary } =
    await import('../../src/utils/query.validation.js');
  const { operationalDashboard } =
    await import('../../src/modules/analytics/analytics.service.js');
  const get = (path: string, u = f.hr) =>
    request(app)
      .get('/api' + path)
      .set(
        'Cookie',
        'm7atati_access=' + tokenService.issue(u.id, undefined, 0).accessToken,
      );
  const mutate = (
    path: string,
    body: object,
    u = f.hr,
    method: 'post' | 'patch' = 'post',
  ) => {
    const client = request(app);
    return client[method]('/api' + path)
      .set(
        'Cookie',
        'm7atati_access=' + tokenService.issue(u.id, undefined, 0).accessToken,
      )
      .set('Origin', 'http://127.0.0.1:5174')
      .set('X-CSRF-Protection', '1')
      .send(body);
  };
  const now = new Date(),
    day = businessToday(now).add({ days: 8 }),
    monday = day.subtract({ days: day.dayOfWeek - 1 }).toString(),
    start = calendarBoundary(day.toString());
  start.setUTCHours(start.getUTCHours() + 8);
  const body = {
    employeeId: f.employee.id,
    stationId: f.station.id,
    startsAt: start.toISOString(),
    endsAt: new Date(+start + 8 * 3600000).toISOString(),
  };
  const ctx = {
    id: f.manager.id,
    name: f.manager.name,
    email: f.manager.email,
    role: 'MANAGER',
    stationId: null,
  };
  const empty = await get(
    `/manager/stations/${f.station.id}/dashboard`,
    f.manager,
  );
  check(
    'Empty persisted station dashboard',
    empty.status === 200 &&
      empty.body.orders.receivedToday === 0 &&
      empty.body.hardware.pumps === 0 &&
      empty.body.financial.confirmedToday.length === 0,
  );
  check(
    'Wrong station dashboard hidden',
    (await get(`/manager/stations/${f.inactive.id}/dashboard`, f.manager))
      .status === 404,
  );
  check(
    'Nonmanager dashboard forbidden',
    (await get(`/manager/stations/${f.station.id}/dashboard`, f.hr)).status ===
      403,
  );
  for (const u of [f.manager, f.employee, f.admin])
    check(
      `No scheduling mutations for ${u.id}`,
      (await mutate('/shifts', body, u)).status === 403,
    );
  for (const [name, extra] of Object.entries({
    role: { employeeId: f.manager.id },
    inactive: { employeeId: f.archivedEmployee.id },
    wrongStation: { stationId: f.unassigned.id },
    inactiveStation: { stationId: f.inactive.id },
    reversed: { endsAt: body.startsAt },
    invalid: { startsAt: '2027-02-30T10:00:00Z' },
    offsetless: { startsAt: '2027-01-01T10:00:00' },
    past: { startsAt: '2020-01-01T00:00:00Z' },
  }))
    check(
      'Reject ' + name,
      (await mutate('/shifts', { ...body, ...extra })).status >= 400,
    );
  const made = await mutate('/shifts', body);
  check('HR creates future shift', made.status === 201);
  const id = made.body.shift.id;
  const overlap = await mutate('/shifts', body);
  check(
    'Overlap identifies conflicting shift',
    overlap.status === 409 && overlap.body.message.includes('#' + id),
  );
  const adjacent = await mutate('/shifts', {
    ...body,
    startsAt: body.endsAt,
    endsAt: new Date(Date.parse(body.endsAt) + 3600000).toISOString(),
  });
  check('Adjacent intervals accepted', adjacent.status === 201);
  check(
    'Transfer blocked with concrete schedule conflict',
    (
      await mutate(`/users/${f.employee.id}/transfer`, {
        stationId: f.unassigned.id,
      })
    ).status === 409,
  );
  check(
    'Station deactivation blocked by schedule',
    (
      await mutate(
        `/stations/${f.station.id}/status`,
        { isActive: false },
        f.admin,
        'patch',
      )
    ).status === 409,
  );
  check(
    'Employee deactivation blocked by schedule',
    (
      await mutate(
        `/users/${f.employee.id}/status`,
        { isActive: false },
        f.admin,
        'patch',
      )
    ).status === 409,
  );
  const updated = await mutate(
    `/shifts/${id}`,
    {
      startsAt: body.startsAt,
      endsAt: new Date(Date.parse(body.endsAt) - 3600000).toISOString(),
    },
    f.hr,
    'patch',
  );
  check('HR edits future times', updated.status === 200);
  check(
    'Employee sees own changes',
    (
      await get(`/employee/shifts?weekStart=${monday}`, f.employee)
    ).body.shifts.some((s: { id: number }) => s.id === id),
  );
  check(
    'Employee cannot request another schedule',
    (
      await get(
        `/employee/shifts?weekStart=${monday}&employeeId=${f.archivedEmployee.id}`,
        f.employee,
      )
    ).status === 400,
  );
  check(
    'Manager sees own station schedule',
    (
      await get(
        `/manager/stations/${f.station.id}/shifts?from=${day}&to=${day}`,
        f.manager,
      )
    ).body.pagination.total === 2,
  );
  check(
    'Manager schedule station scope',
    (await get(`/manager/stations/${f.inactive.id}/shifts`, f.manager))
      .status === 404,
  );
  const competingStart = new Date(+start + 2 * 86400000);
  const competing = {
    ...body,
    startsAt: competingStart.toISOString(),
    endsAt: new Date(+competingStart + 8 * 3600000).toISOString(),
  };
  const races = await Promise.all([
    mutate('/shifts', competing),
    mutate('/shifts', competing),
  ]);
  check(
    'Concurrent overlaps produce one commit',
    races.filter((r) => r.status === 201).length === 1 &&
      races.filter((r) => r.status === 409).length === 1,
  );
  check(
    'Cancellation preserves history',
    (await mutate(`/shifts/${id}/cancel`, {})).status === 200 &&
      (await prisma.shift.findUniqueOrThrow({ where: { id } })).cancelledAt !==
        null,
  );
  check(
    'Repeated cancellation safe',
    (await mutate(`/shifts/${id}/cancel`, {})).status === 200,
  );
  check(
    'Cancelled shifts excluded from employee active schedule',
    !(
      await get(`/employee/shifts?weekStart=${monday}`, f.employee)
    ).body.shifts.some((s: { id: number }) => s.id === id),
  );
  check(
    'Cancelled shift edit rejected',
    (
      await mutate(
        `/shifts/${id}`,
        { startsAt: body.startsAt, endsAt: body.endsAt },
        f.hr,
        'patch',
      )
    ).status === 409,
  );
  check(
    'Cancelled history explicitly readable',
    (await get('/shifts?status=cancelled')).body.shifts.some(
      (s: { id: number }) => s.id === id,
    ),
  );
  await prisma.shift.updateMany({ data: { cancelledAt: new Date() } });
  const oldStationShift = await prisma.shift.create({
    data: {
      employeeId: f.employee.id,
      stationId: f.unassigned.id,
      startsAt: start,
      endsAt: new Date(body.endsAt),
    },
  });
  check(
    'Overlap detection spans historical station assignments',
    (await mutate('/shifts', body)).status === 409,
  );
  await prisma.shift.update({
    where: { id: oldStationShift.id },
    data: { cancelledAt: now },
  });
  const overnight = await mutate('/shifts', {
    ...body,
    startsAt: calendarBoundary(day.add({ days: 6 }).toString()).toISOString(),
    endsAt: calendarBoundary(day.add({ days: 8 }).toString()).toISOString(),
  });
  check('Cross-day overnight creation', overnight.status === 201);
  const historical = await prisma.shift.create({
    data: {
      employeeId: f.employee.id,
      stationId: f.station.id,
      startsAt: new Date(+now - 3600000),
      endsAt: new Date(+now + 3600000),
    },
  });
  check(
    'Started history protected',
    (await mutate(`/shifts/${historical.id}/cancel`, {})).status === 409 &&
      (
        await mutate(
          `/shifts/${historical.id}`,
          { startsAt: body.startsAt, endsAt: body.endsAt },
          f.hr,
          'patch',
        )
      ).status === 409,
  );
  const evidence = await prisma.attendanceRecord.create({
    data: {
      employeeId: f.employee.id,
      stationId: f.station.id,
      clockInAt: new Date(+start + 1),
      clockOutAt: new Date(+start + 3600000),
    },
  });
  const evidenceShift = await prisma.shift.create({
    data: {
      employeeId: f.employee.id,
      stationId: f.station.id,
      startsAt: start,
      endsAt: new Date(body.endsAt),
    },
  });
  check(
    'Attendance evidence protects even malformed future history',
    (await mutate(`/shifts/${evidenceShift.id}/cancel`, {})).status === 409,
  );
  await prisma.attendanceRecord.delete({ where: { id: evidence.id } });
  const from = calendarBoundary(businessToday(now).toString()),
    to = calendarBoundary(businessToday(now).toString(), true);
  await prisma.attendanceRecord.create({
    data: {
      employeeId: f.employee.id,
      stationId: f.station.id,
      clockInAt: new Date(+now - 60000),
    },
  });
  const order = (
    status: string,
    stationId = f.station.id,
    currency = 'USD',
    createdAt = now,
  ) =>
    prisma.fuelOrder.create({
      data: {
        stationId,
        fuelTypeId: f.fuel.id,
        source: 'CUSTOMER',
        status,
        currency,
        paymentMethod: 'CARD',
        fulfillmentType: 'OUT_OF_STATION',
        deliveryAddress: 'Isolated test address',
        customerPhone: '+96171123456',
        unitPriceMinor: 100,
        orderedAmountMinor: 1000,
        orderedVolume: 10,
        userId: f.customer.id,
        createdAt,
      },
    });
  const unpaid = await order('AWAITING_PAYMENT'),
    pending = await order('PENDING'),
    cash = await order('COMPLETED', f.station.id, 'LBP'),
    other = await order('AWAITING_PAYMENT', f.unassigned.id);
  await prisma.fuelOrder.update({
    where: { id: cash.id },
    data: { completedAt: now, finalMinor: 700, dispensedVolume: 7 },
  });
  await prisma.payment.create({
    data: {
      orderId: pending.id,
      method: 'CARD',
      provider: 'STRIPE',
      status: 'PAID',
      amountMinor: 1000,
      capturedMinor: 1000,
      currency: 'USD',
      confirmedAt: now,
      checkoutSessionId: 'cs_test_isolated_fixture',
      paymentIntentId: 'pi_test_isolated_fixture',
    },
  });
  await prisma.payment.create({
    data: {
      orderId: cash.id,
      method: 'CASH',
      status: 'CONFIRMED',
      amountMinor: 700,
      capturedMinor: 700,
      currency: 'LBP',
      confirmedAt: now,
      confirmedById: f.manager.id,
    },
  });
  await prisma.payment.create({
    data: {
      orderId: unpaid.id,
      method: 'CARD',
      provider: 'STRIPE',
      status: 'PENDING',
      amountMinor: 800,
      currency: 'USD',
    },
  });
  await order('CANCELLED', f.station.id, 'USD', new Date(+from - 1));
  await order('CANCELLED', f.station.id, 'USD', to);
  const snapshot = await operationalDashboard(ctx, f.station.id, now);
  check(
    'Business day boundaries exclude adjacent days and other station',
    snapshot.orders.receivedToday === 3 && other.stationId !== f.station.id,
  );
  check(
    'Eligible pending distinct from unpaid',
    snapshot.orders.eligiblePending === 1 &&
      snapshot.pendingOrders[0].id === pending.id &&
      snapshot.orders.awaitingPayment === 1,
  );
  check(
    'Workforce counts use persisted attendance and shifts',
    snapshot.workforce.checkedIn === 1 &&
      snapshot.workforce.scheduledToday === 1,
  );
  check(
    'Currencies and confirmed collection remain separate',
    snapshot.financial.confirmedToday.length === 2 &&
      snapshot.financial.confirmedToday.find((p) => p.currency === 'USD')
        ?.totalMinor === '1000' &&
      snapshot.financial.confirmedToday.find((p) => p.currency === 'LBP')
        ?.totalMinor === '700',
  );
  check(
    'Requested and recorded dispensing kept separate',
    snapshot.fuel.requestedToday[0]._sum.orderedVolume?.toString() === '30' &&
      snapshot.fuel.recordedDispensedToday[0]._sum.dispensedVolume?.toString() ===
        '7',
  );
  const assigned = await mutate(
    `/manager/stations/${f.station.id}/orders/${pending.id}/assign`,
    { employeeId: f.employee.id },
    f.manager,
  );
  check('Existing manager assignment works', assigned.status === 200);
  const refreshed = await operationalDashboard(ctx, f.station.id, now);
  check(
    'Assignment refresh updates operational queues',
    refreshed.orders.unassigned === 0 && refreshed.orders.inProgress === 1,
  );
  const inactive = await get(
    `/manager/stations/${f.inactive.id}/dashboard`,
    f.otherManager,
  );
  check(
    'Inactive station authorized history and missing hardware',
    inactive.status === 200 &&
      !inactive.body.station.isActive &&
      inactive.body.hardware.tanks === 0,
  );
  const noManager = await prisma.user.create({
    data: {
      name: 'Unassigned manager',
      email: 'no-manager@workforce.invalid',
      passwordHash: await bcrypt.hash(password, 10),
      roleId: f.manager.roleId,
    },
  });
  check(
    'No managed station is empty',
    (await get('/stations/managed', noManager)).body.stations.length === 0,
  );
  const transferable = await prisma.user.findFirstOrThrow({
    where: {
      stationId: f.station.id,
      isActive: true,
      role: { name: 'EMPLOYEE' },
      id: { not: f.employee.id },
    },
  });
  const transferShift = await mutate('/shifts', {
    ...body,
    employeeId: transferable.id,
  });
  assert.equal(transferShift.status, 201);
  check(
    'Transfer identifies affected schedule',
    (
      await mutate(`/users/${transferable.id}/transfer`, {
        stationId: f.unassigned.id,
      })
    ).body.message.includes('#' + transferShift.body.shift.id),
  );
  await mutate(`/shifts/${transferShift.body.shift.id}/cancel`, {});
  check(
    'Cancellation intentionally resolves transfer conflict',
    (
      await mutate(`/users/${transferable.id}/transfer`, {
        stationId: f.unassigned.id,
      })
    ).status === 200,
  );
  check(
    'Transfer preserves cancelled original station',
    (
      await prisma.shift.findUniqueOrThrow({
        where: { id: transferShift.body.shift.id },
      })
    ).stationId === f.station.id,
  );
  if (process.argv.includes('--browser')) {
    // Use the preceding Sunday (still future because day is today + 8).
    // The API checks above reserve day + 6 through day + 8 for another shift.
    const browserSunday = day.subtract({ days: day.dayOfWeek });
    // Leave one eligible unassigned order and deterministic browser names in this
    // disposable schema; never seed the clean public development baseline.
    await prisma.fuelOrder.update({
      where: { id: pending.id },
      data: { status: 'PENDING', assignedEmployeeId: null, claimedAt: null },
    });
    server = await new Promise<Server>((ok, fail) => {
      const s = app.listen(4001, '127.0.0.1', () => ok(s));
      s.once('error', fail);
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
    for (let i = 0; i < 80; i++) {
      if (
        await fetch('http://127.0.0.1:5174')
          .then((r) => r.ok)
          .catch(() => false)
      )
        break;
      await new Promise((r) => setTimeout(r, 200));
    }
    const browser = spawn(
      process.execPath,
      [resolve('apps/web/scripts/workforce-browser.mjs')],
      { windowsHide: true, stdio: ['pipe', 'inherit', 'inherit'] },
    );
    children.push(browser);
    browser.stdin!.end(
      JSON.stringify({
        password,
        hr: f.hr.email,
        manager: f.manager.email,
        employee: f.employee.email,
        employeeId: f.employee.id,
        stationId: f.station.id,
        week: browserSunday.subtract({ days: 6 }).toString(),
        // The browser creates an overnight shift and asserts it also appears
        // next week. Always choose Sunday, independent of the execution date.
        day: browserSunday.toString(),
        pendingId: pending.id,
      }),
    );
    check(
      'Real browser workflow',
      (await new Promise((r) => browser.once('exit', r))) === 0,
    );
  }
  await writeFile(
    'outputs/workforce/postgres-report.json',
    JSON.stringify({ checks, passed: true, schema }, null, 2),
  );
  console.log(JSON.stringify({ checks: checks.length, passed: true }));
} catch (error) {
  console.error(
    error instanceof Error
      ? error.message.split('\n').slice(-8).join('\n')
      : 'Isolated workforce verification failed',
  );
  process.exitCode = 1;
} finally {
  for (const child of children.reverse()) child.kill();
  if (server) await new Promise<void>((r) => server!.close(() => r()));
  await database?.$disconnect();
  assert(/^workforce_qa_[a-f0-9]{32}$/.test(schema));
  await native.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
  await native.end();
}
