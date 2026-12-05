import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { PrismaPg } from '@prisma/adapter-pg';
import {
  PrismaClient,
  type Prisma,
} from '../../src/generated/prisma/client.js';
import { env } from '../../src/config/env.js';
import { passwordService } from '../../src/modules/auth/password.service.js';
import { peopleFixtureIds, verifyPeople, USER } from './people.js';
import { orderFixtureIds, resolveQaFuels, verifyOrders } from './orders.js';
import { verifyFoundation } from './foundation.js';
import { qaTime, validateTarget, verifyDatabase } from './target.js';

// Verifies the initial fixture baseline. After manual testing, seed --check
// verifies replay identities without requiring these mutable baseline values.
async function unrelatedSnapshot(tx: Prisma.TransactionClient) {
  const digest = createHash('sha256');
  const manifest = { ...peopleFixtureIds, ...orderFixtureIds };
  for (const table of [
    ...Object.keys(manifest),
    'roles',
    'permissions',
    'role_permissions',
    'refresh_sessions',
    'fuel_price_refreshes',
    'call_sessions',
  ].sort()) {
    const rows = await tx.$queryRawUnsafe<Array<{ row: string }>>(
      `SELECT row_to_json(t)::text AS row FROM public."${table}" t ORDER BY row_to_json(t)::text`,
    );
    const ids = new Set(
      (table === 'fuel_types' ? [] : (manifest[table] ?? [])).map(String),
    );
    const unrelated = rows.filter(({ row }) => {
      const value = JSON.parse(row);
      return (
        !ids.has(String(value.id)) &&
        !(
          table === 'refresh_sessions' &&
          peopleFixtureIds.users.includes(value.user_id)
        )
      );
    });
    digest.update(table).update(JSON.stringify(unrelated));
  }
  return digest.digest('hex');
}

async function main() {
  assert(
    process.argv.slice(2).every((a) => a === '--auth'),
    'Only optional --auth is supported',
  );
  const connection = process.env.QA_DATABASE_URL;
  assert(
    connection && process.env.QA_SEED_AUTHORIZATION === 'm7atati-local-qa',
    'Explicit QA target and authorization required',
  );
  validateTarget(connection, env.databaseUrl, env.nodeEnv);
  const prisma = new PrismaClient({
    adapter: new PrismaPg({ connectionString: connection }),
    log: [],
  });
  try {
    const result = await prisma.$transaction(
      async (tx) => {
        await tx.$executeRawUnsafe('SET TRANSACTION READ ONLY');
        await verifyDatabase(tx);
        const [receipt] = await tx.$queryRaw<
          Array<{ reference_date: string }>
        >`SELECT reference_date FROM public._qa_seed_receipts WHERE key = 'm7atati-local-qa-v1'`;
        assert(receipt, 'QA receipt missing');
        const day = receipt.reference_date;
        const fuelIds = await resolveQaFuels(tx);
        const manifest = {
          ...peopleFixtureIds,
          ...orderFixtureIds,
          fuel_types: Object.values(fuelIds),
        };
        const counts: Record<string, number> = {};
        for (const [table, ids] of Object.entries(manifest)) {
          const rows = await tx.$queryRawUnsafe<Array<{ id: string | number }>>(
            `SELECT id FROM public."${table}"`,
          );
          const expected = new Set(ids.map(String));
          counts[table] = rows.filter((r) => expected.has(String(r.id))).length;
          assert.equal(
            counts[table],
            ids.length,
            `Fixture count mismatch in ${table}`,
          );
          if (typeof ids[0] === 'number') {
            const [sequence] = await tx.$queryRaw<
              Array<{ name: string }>
            >`SELECT pg_get_serial_sequence(${`public.${table}`}, 'id') AS name`;
            assert(/^public\.\w+$/.test(sequence.name), 'Unexpected sequence');
            const [state] = await tx.$queryRawUnsafe<
              Array<{ last_value: bigint; is_called: boolean }>
            >(`SELECT last_value, is_called FROM ${sequence.name}`);
            const maxId = Math.max(...rows.map((r) => Number(r.id)));
            assert(
              BigInt(state.last_value) + (state.is_called ? 1n : 0n) >
                BigInt(maxId),
              `Unsafe sequence for ${table}`,
            );
          }
        }
        await verifyFoundation(tx);
        await verifyPeople(tx, day);
        await verifyOrders(tx, fuelIds);
        const orders = await tx.fuelOrder.findMany({
          where: { id: { in: orderFixtureIds.orders as number[] } },
          include: {
            pump: true,
            assignee: true,
            quote: { include: { sellingPrice: true } },
            station: true,
            payments: true,
            events: { orderBy: { createdAt: 'asc' } },
          },
        });
        const reservations = new Set<number>();
        for (const order of orders) {
          assert(order.quote);
          assert.equal(order.quote.stationId, order.stationId);
          assert.equal(order.quote.currency, order.currency);
          assert.equal(order.quote.totalMinor, order.orderedAmountMinor);
          assert.equal(order.quote.sellingPrice.fuelTypeId, order.fuelTypeId);
          assert.equal(
            order.quote.sellingPrice.unitPriceMinor,
            order.unitPriceMinor,
          );
          assert(
            order.quote.createdAt <= order.createdAt &&
              order.createdAt < order.quote.expiresAt,
          );
          if (order.pump) assert.equal(order.pump.stationId, order.stationId);
          if (order.assignee)
            assert.equal(order.assignee.stationId, order.stationId);
          if (['PENDING', 'IN_PROGRESS'].includes(order.status)) {
            assert(
              order.pumpId && !reservations.has(order.pumpId),
              'Duplicate active pump reservation',
            );
            reservations.add(order.pumpId);
          }
          for (const [i, event] of order.events.entries()) {
            assert.equal(
              event.fromStatus,
              i === 0 ? null : order.events[i - 1].toStatus,
            );
            const employeeEvent = ['IN_PROGRESS', 'COMPLETED'].includes(
              event.toStatus,
            );
            assert.equal(
              event.actorUserId,
              employeeEvent
                ? order.assignedEmployeeId
                : event.toStatus === 'PENDING'
                  ? order.station.managerId
                  : order.userId,
            );
          }
          for (const payment of order.payments) {
            assert.equal(payment.confirmedById, order.station.managerId);
            assert.equal(payment.capturedMinor, order.orderedAmountMinor);
            assert.equal(payment.currency, order.currency);
          }
        }
        const users = await tx.user.findMany({
          where: { id: { in: peopleFixtureIds.users } },
          include: { role: true },
          orderBy: { id: 'asc' },
        });
        if (process.env.QA_SEED_PASSWORD)
          for (const user of users) {
            assert(
              user.passwordHash.startsWith('$2') &&
                (await passwordService.verify(
                  process.env.QA_SEED_PASSWORD,
                  user.passwordHash,
                )),
              'QA bcrypt verification failed',
            );
          }
        return {
          day,
          counts,
          fuelIds,
          users: users.map((u) => ({
            id: u.id,
            email: u.email,
            role: u.role.name,
            isActive: u.isActive,
          })),
          unrelatedSnapshot: await unrelatedSnapshot(tx),
          referencePrices: await tx.fuelPrice.findMany({
            select: {
              id: true,
              fuelTypeId: true,
              fuelCode: true,
              price: true,
              currency: true,
              unit: true,
              effectiveAt: true,
              seriesKey: true,
              source: true,
            },
            orderBy: { id: 'asc' },
          }),
        };
      },
      { isolationLevel: 'RepeatableRead', timeout: 30000 },
    );
    console.info(
      'Database baseline, fixture counts, permissions, relationships, lifecycle, payments and sequences verified:',
      JSON.stringify(result),
    );
    if (!process.argv.includes('--auth')) return;
    assert(
      process.env.QA_SEED_PASSWORD,
      'QA_SEED_PASSWORD required for --auth',
    );
    const base = `http://127.0.0.1:${env.port}/api`;
    const origin =
      env.allowedOrigins.find((o) => o === 'http://localhost:5173') ??
      env.allowedOrigins[0];
    for (const user of result.users) {
      const login: Response = await fetch(`${base}/auth/login`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: origin,
          'X-CSRF-Protection': '1',
        },
        body: JSON.stringify({
          email: user.email,
          password: process.env.QA_SEED_PASSWORD,
        }),
      });
      assert.equal(
        login.status,
        user.isActive ? 200 : 401,
        `Unexpected login response for QA user ${user.id}`,
      );
      if (!user.isActive) {
        assert.equal(
          login.headers.getSetCookie().length,
          0,
          'Inactive login issued session cookies',
        );
        console.info(
          `Authentication fixture ${user.id}: 401, no cookies (expected)`,
        );
        continue;
      }
      const body = (await login.json()) as {
        user: { id: number; role: string };
      };
      assert.equal(body.user.id, user.id);
      assert.equal(body.user.role, user.role);
      const cookie = login.headers
        .getSetCookie()
        .map((c) => c.split(';')[0])
        .join('; ');
      assert(
        cookie.includes('m7atati_access=') &&
          cookie.includes('m7atati_refresh='),
        'Login session cookies missing',
      );
      const get = async (path: string, status = 200) => {
        const response = await fetch(`${base}${path}`, {
          headers: { Cookie: cookie },
        });
        assert.equal(
          response.status,
          status,
          `Unexpected GET response: ${path}`,
        );
        return response.json();
      };
      try {
        const me = await get('/auth/me');
        assert.equal(me.user.id, user.id);
        if (user.id === USER.managerBeirut || user.id === USER.managerTripoli) {
          const beirut = user.id === USER.managerBeirut;
          const station = beirut ? 71001 : 71002;
          const analytics = await get(`/manager/stations/${station}/analytics`);
          assert.deepEqual(analytics.attendance, {
            totalRecords: 3,
            openRecords: beirut ? 1 : 0,
            closedRecords: beirut ? 2 : 3,
          });
          assert.equal(analytics.orders.totalOrders, beirut ? 5 : 4);
          assert.deepEqual(analytics.orders.countsByStatus, {
            AWAITING_PAYMENT: 1,
            PENDING: 1,
            IN_PROGRESS: 1,
            COMPLETED: 1,
            CANCELLED: beirut ? 1 : 0,
          });
          const query = new URLSearchParams({
            from: qaTime(result.day, 0, 0).toISOString(),
            to: qaTime(result.day, 1, 0).toISOString(),
          });
          const today = await get(
            `/manager/stations/${station}/analytics?${query}`,
          );
          assert.equal(today.orders.totalOrders, beirut ? 3 : 2);
          assert.equal(today.attendance.totalRecords, beirut ? 1 : 0);
          await get(
            `/manager/stations/${beirut ? 71002 : 71001}/analytics`,
            404,
          );
          console.info(
            `Manager analytics ${station}: all-time/today expectations and ownership verified`,
          );
        }
        console.info(
          `Authentication fixture ${user.id}: login 200, authenticated profile verified`,
        );
      } finally {
        const logout = await fetch(`${base}/auth/logout`, {
          method: 'POST',
          headers: { Cookie: cookie, Origin: origin, 'X-CSRF-Protection': '1' },
        });
        assert.equal(logout.status, 204, 'QA test session logout failed');
      }
    }
    const after = await prisma.$transaction(
      async (tx) => {
        await tx.$executeRawUnsafe('SET TRANSACTION READ ONLY');
        return {
          unrelatedSnapshot: await unrelatedSnapshot(tx),
          qaSessions: await tx.refreshSession.count({
            where: { userId: { in: peopleFixtureIds.users } },
          }),
          activeQaSessions: await tx.refreshSession.count({
            where: { userId: { in: peopleFixtureIds.users }, revokedAt: null },
          }),
        };
      },
      { isolationLevel: 'RepeatableRead' },
    );
    assert.equal(
      after.unrelatedSnapshot,
      result.unrelatedSnapshot,
      'Authentication tests changed unrelated records',
    );
    assert.equal(
      after.activeQaSessions,
      0,
      'Authentication test sessions should be revoked',
    );
    console.info(
      'Authentication and unrelated-record preservation verified:',
      JSON.stringify(after),
    );
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((error: unknown) => {
  console.error(
    error instanceof assert.AssertionError
      ? `QA verification failed: ${error.message.split('\n')[0]}`
      : 'QA verification operation failed; credentials suppressed',
  );
  process.exitCode = 1;
});
