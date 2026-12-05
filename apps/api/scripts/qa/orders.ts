import { strict as assert } from 'node:assert';
import { createHash } from 'node:crypto';
import { Temporal } from '@js-temporal/polyfill';
import type { Prisma } from '../../src/generated/prisma/client.js';
import {
  orderStatus as status,
  type OrderStatus,
} from '../../src/modules/orders/orders.types.js';
import { STATION, USER } from './people.js';
import { qaTime } from './target.js';

type Tx = Prisma.TransactionClient;
const fuels = [
  { id: 81001, code: 'gasoline_95', name: 'Gasoline 95' },
  { id: 81002, code: 'diesel', name: 'Diesel' },
] as const;

export type FuelIds = Record<number, number>;
const defaultFuelIds: FuelIds = Object.fromEntries(
  fuels.map((f) => [f.id, f.id]),
);

// Code is the application's fuel identity. Display names are preserved.
export async function resolveQaFuels(tx: Tx): Promise<FuelIds> {
  const existing = await tx.fuelType.findMany({
    where: {
      OR: [
        { code: { in: fuels.map((f) => f.code) } },
        { id: { in: fuels.map((f) => f.id) } },
      ],
    },
  });
  return Object.fromEntries(
    fuels.map((f) => {
      const match = existing.find((row) => row.code === f.code);
      if (match) {
        assert(
          match.name.trim(),
          `Existing fuel ${f.code} has an invalid display name`,
        );
        return [f.id, match.id];
      }
      assert(
        !existing.some((row) => row.id === f.id),
        `Fallback fuel ID collision: ${f.id}`,
      );
      return [f.id, f.id];
    }),
  );
}

export async function checkOrderUniqueKeys(
  tx: Tx,
  day: string,
  fuelIds: FuelIds,
) {
  assert.equal(
    await tx.sellingPrice.count({
      where: {
        OR: tariffs.flatMap((t) =>
          [-30, -7].map((offset) => ({
            fuelTypeId: fuelIds[t.fuelTypeId],
            currency: t.currency,
            effectiveAt: qaTime(day, offset, 0),
          })),
        ),
      },
    }),
    0,
    'Selling-price effective key collision',
  );
  assert.equal(
    await tx.fuelPrice.count({ where: { seriesKey: 'provider:qa-simulated' } }),
    0,
    'Existing QA reference series without a receipt',
  );
  assert.equal(
    await tx.fuelOrder.count({
      where: {
        OR: [
          { creationKey: { in: scenarios.map((s) => creationKey(s.id)) } },
          { quoteId: { in: scenarios.map((s) => quoteId(s.id)) } },
        ],
      },
    }),
    0,
    'Order creation/quote key collision',
  );
}

// The older tariff is effective on D-30. Each new tariff starts on D-7,
// before the oldest quote. All prices are per litre in integer minor units.
const tariffs = [
  {
    id: 82001,
    fuelTypeId: 81001,
    currency: 'USD',
    previous: 175,
    current: 200,
  },
  {
    id: 82002,
    fuelTypeId: 81002,
    currency: 'USD',
    previous: 140,
    current: 150,
  },
  {
    id: 82003,
    fuelTypeId: 81001,
    currency: 'LBP',
    previous: 85000,
    current: 90000,
  },
  {
    id: 82004,
    fuelTypeId: 81002,
    currency: 'LBP',
    previous: 68000,
    current: 72000,
  },
] as const;
const referencePeriods = [
  { offset: -8, gasoline: 84000, diesel: 67000 },
  { offset: -1, gasoline: 88000, diesel: 71000 },
] as const;

const pumps = [
  { id: 85001, stationId: STATION.beirut, number: 1 },
  { id: 85002, stationId: STATION.beirut, number: 2 },
  { id: 85003, stationId: STATION.beirut, number: 3 },
  { id: 85004, stationId: STATION.tripoli, number: 1 },
  { id: 85005, stationId: STATION.tripoli, number: 2 },
  { id: 85006, stationId: STATION.tripoli, number: 3 },
];
const tanks = [
  {
    id: 84001,
    stationId: STATION.beirut,
    fuelTypeId: 81001,
    capacityLiters: 10000,
    lowThresholdLiters: 1000,
    previous: 6500,
    current: 6000,
  },
  {
    id: 84002,
    stationId: STATION.beirut,
    fuelTypeId: 81002,
    capacityLiters: 8000,
    lowThresholdLiters: 800,
    previous: 900,
    current: 500,
  },
  {
    id: 84003,
    stationId: STATION.tripoli,
    fuelTypeId: 81002,
    capacityLiters: 5000,
    lowThresholdLiters: 500,
    previous: 300,
    current: 0,
  },
];

interface Scenario {
  id: number;
  stationId: number;
  customerId: number;
  status: OrderStatus;
  tariff: (typeof tariffs)[number];
  litres: string;
  total: number;
  dayOffset: number;
  pumpId?: number;
  employeeId?: number;
}

const scenarios: Scenario[] = [
  {
    id: 86001,
    stationId: STATION.beirut,
    customerId: USER.customer1,
    status: status.AWAITING_PAYMENT,
    tariff: tariffs[0],
    litres: '2.500',
    total: 500,
    dayOffset: 0,
  },
  {
    id: 86002,
    stationId: STATION.beirut,
    customerId: USER.customer2,
    status: status.PENDING,
    tariff: tariffs[0],
    litres: '5.000',
    total: 1000,
    dayOffset: 0,
    pumpId: 85001,
  },
  {
    id: 86003,
    stationId: STATION.beirut,
    customerId: USER.customer1,
    status: status.IN_PROGRESS,
    tariff: tariffs[1],
    litres: '4.000',
    total: 600,
    dayOffset: 0,
    pumpId: 85002,
    employeeId: USER.employee1Beirut,
  },
  {
    id: 86004,
    stationId: STATION.beirut,
    customerId: USER.customer1,
    status: status.COMPLETED,
    tariff: tariffs[0],
    litres: '7.500',
    total: 1500,
    dayOffset: -2,
    pumpId: 85001,
    employeeId: USER.employee1Beirut,
  },
  {
    id: 86005,
    stationId: STATION.beirut,
    customerId: USER.customer2,
    status: status.CANCELLED,
    tariff: tariffs[1],
    litres: '3.000',
    total: 450,
    dayOffset: -1,
  },
  {
    id: 86006,
    stationId: STATION.tripoli,
    customerId: USER.customer2,
    status: status.PENDING,
    tariff: tariffs[2],
    litres: '4.000',
    total: 360000,
    dayOffset: 0,
    pumpId: 85004,
  },
  {
    id: 86007,
    stationId: STATION.tripoli,
    customerId: USER.customer1,
    status: status.IN_PROGRESS,
    tariff: tariffs[3],
    litres: '2.000',
    total: 144000,
    dayOffset: -1,
    pumpId: 85005,
    employeeId: USER.employee1Tripoli,
  },
  {
    id: 86008,
    stationId: STATION.tripoli,
    customerId: USER.customer2,
    status: status.COMPLETED,
    tariff: tariffs[3],
    litres: '6.000',
    total: 432000,
    dayOffset: -3,
    pumpId: 85004,
    employeeId: USER.employee1Tripoli,
  },
  {
    id: 86009,
    stationId: STATION.tripoli,
    customerId: USER.customer2,
    status: status.AWAITING_PAYMENT,
    tariff: tariffs[0],
    litres: '2.000',
    total: 400,
    dayOffset: 0,
  },
];
const lifecycle: Record<OrderStatus, OrderStatus[]> = {
  AWAITING_PAYMENT: [status.AWAITING_PAYMENT],
  CANCELLED: [status.AWAITING_PAYMENT, status.CANCELLED],
  PENDING: [status.AWAITING_PAYMENT, status.PENDING],
  IN_PROGRESS: [status.AWAITING_PAYMENT, status.PENDING, status.IN_PROGRESS],
  COMPLETED: [
    status.AWAITING_PAYMENT,
    status.PENDING,
    status.IN_PROGRESS,
    status.COMPLETED,
  ],
};

const quoteId = (id: number) =>
  `77000000-0000-4000-a000-${String(id).padStart(12, '0')}`;
const creationKey = (id: number) =>
  `78000000-0000-4000-a000-${String(id).padStart(12, '0')}`;
const eventId = (id: number, step: number) => 88000 + (id - 86000) * 10 + step;
const paymentId = (id: number) => 87000 + id - 86000;
const readingId = (index: number, sample: number) => 89001 + index * 2 + sample;

export const orderFixtureIds: Record<string, number[] | string[]> = {
  fuel_types: fuels.map((f) => f.id),
  selling_prices: tariffs.flatMap((t) => [t.id, t.id + 10]),
  fuel_prices: [83001, 83002, 83003, 83004],
  tanks: tanks.map((t) => t.id),
  sensor_readings: tanks.flatMap((_, i) => [readingId(i, 0), readingId(i, 1)]),
  pumps: pumps.map((p) => p.id),
  order_quotes: scenarios.map((s) => quoteId(s.id)),
  orders: scenarios.map((s) => s.id),
  order_events: scenarios.flatMap((s) =>
    lifecycle[s.status].map((_, i) => eventId(s.id, i)),
  ),
  payments: scenarios
    .filter((s) => s.pumpId !== undefined)
    .map((s) => paymentId(s.id)),
};

async function catalog(tx: Tx, day: string, fuelIds: FuelIds) {
  const existing = await tx.fuelType.findMany({
    where: { code: { in: fuels.map((f) => f.code) } },
  });
  const missing = fuels.filter(
    (f) => !existing.some((row) => row.code === f.code),
  );
  if (missing.length)
    await tx.fuelType.createMany({
      data: missing.map((f) => ({ ...f, id: fuelIds[f.id] })),
    });
  await tx.sellingPrice.createMany({
    data: tariffs.flatMap((t) =>
      [-30, -7].map((offset) => {
        const effectiveAt = qaTime(day, offset, 0);
        return {
          id: offset === -30 ? t.id : t.id + 10,
          fuelTypeId: fuelIds[t.fuelTypeId],
          currency: t.currency,
          unitPriceMinor: offset === -30 ? t.previous : t.current,
          createdBy: USER.admin,
          createdAt: effectiveAt,
          effectiveAt,
        };
      }),
    ),
  });
  // The read API explicitly selects external_reference/oilapi/LB. A synthetic
  // series ID and freshness label identify the offline fixture in API responses.
  await tx.fuelPrice.createMany({
    data: referencePeriods.flatMap((period, i) =>
      fuels.map((fuel, j) => {
        const price = j === 0 ? period.gasoline : period.diesel;
        const effectiveDate = Temporal.PlainDate.from(day)
          .add({ days: period.offset })
          .toString();
        const fetchedAt = qaTime(day, period.offset, 14);
        return {
          id: 83001 + i * 2 + j,
          fuelTypeId: fuelIds[fuel.id],
          fuelCode: fuel.code,
          currency: 'LBP',
          unit: 'litre',
          price,
          providerFuelCode: fuel.code,
          providerPrice: price,
          providerUnit: 'litre',
          conversionDivisor: 1,
          provenance: 'external_reference',
          source: 'QA simulation',
          provider: 'oilapi',
          market: 'LB',
          kind: 'set',
          interval: 'day',
          seriesKey: 'provider:qa-simulated',
          providerSeriesId: 'qa-simulated',
          freshness: 'SIMULATED QA DATA',
          effectiveAt: new Date(`${effectiveDate}T00:00:00Z`),
          fetchedAt,
          lastSeenAt: fetchedAt,
        };
      }),
    ),
  });
  // IDLE is operational state. Reservations are PENDING/IN_PROGRESS orders;
  // the service checks both state and reservations and never sets BUSY.
  await tx.pump.createMany({
    data: pumps.map((p) => ({ ...p, status: 'IDLE' })),
  });
  await tx.tank.createMany({
    data: tanks.map((t) => ({
      id: t.id,
      stationId: t.stationId,
      fuelTypeId: fuelIds[t.fuelTypeId],
      capacityLiters: t.capacityLiters,
      lowThresholdLiters: t.lowThresholdLiters,
    })),
  });
  await tx.sensorReading.createMany({
    data: tanks.flatMap((t, i) =>
      [t.previous, t.current].map((levelLiters, j) => ({
        id: readingId(i, j),
        tankId: t.id,
        levelLiters,
        recordedAt: qaTime(day, j - 2, 10),
      })),
    ),
  });
}

async function seedOrder(tx: Tx, day: string, s: Scenario, fuelIds: FuelIds) {
  const createdAt = qaTime(day, s.dayOffset, 0);
  // Place quotes shortly before midnight and events a second apart, so a
  // current-date run is usable from the start of the Beirut business day.
  const at = (seconds: number) =>
    new Date(createdAt.getTime() + seconds * 1000);
  const id = quoteId(s.id);
  const { currency, current: unitPriceMinor } = s.tariff;
  const fuelTypeId = fuelIds[s.tariff.fuelTypeId];
  const common = {
    stationId: s.stationId,
    fuelTypeId,
    currency,
    unitPriceMinor,
    fulfillmentType: 'IN_STATION',
  };
  await tx.orderQuote.create({
    data: {
      ...common,
      id,
      sellingPriceId: s.tariff.id + 10,
      customerId: s.customerId,
      inputMode: 'LITERS',
      requestedValue: s.litres,
      quantity: s.litres,
      totalMinor: s.total,
      createdAt: at(-30),
      expiresAt: at(570),
    },
  });
  const history = lifecycle[s.status];
  const manager =
    s.stationId === STATION.beirut ? USER.managerBeirut : USER.managerTripoli;
  const creationRequestHash = createHash('sha256')
    .update(
      JSON.stringify({ quoteId: id, customerName: null, customerPhone: null }),
    )
    .digest('hex');
  await tx.fuelOrder.create({
    data: {
      ...common,
      id: s.id,
      userId: s.customerId,
      source: 'CUSTOMER',
      status: s.status,
      orderedVolume: s.litres,
      orderedAmountMinor: s.total,
      quoteId: id,
      creationKey: creationKey(s.id),
      creationRequestHash,
      pumpId: s.pumpId ?? null,
      assignedEmployeeId: s.employeeId ?? null,
      claimedAt: s.employeeId ? at(2) : null,
      dispensedVolume: s.status === status.COMPLETED ? s.litres : null,
      finalMinor: s.status === status.COMPLETED ? s.total : null,
      createdAt,
      updatedAt: at(history.length - 1),
    },
  });
  if (s.pumpId !== undefined) {
    await tx.payment.create({
      data: {
        id: paymentId(s.id),
        orderId: s.id,
        method: 'CASH',
        status: 'CONFIRMED',
        currency,
        amountMinor: s.total,
        capturedMinor: s.total,
        confirmedById: manager,
        confirmedAt: at(1),
        createdAt: at(1),
        updatedAt: at(1),
      },
    });
  }
  await tx.orderEvent.createMany({
    data: history.map((toStatus, i) => {
      let actorType = 'CUSTOMER';
      let actorUserId = s.customerId;
      if (toStatus === status.PENDING) {
        actorType = 'MANAGER';
        actorUserId = manager;
      } else if (
        toStatus === status.IN_PROGRESS ||
        toStatus === status.COMPLETED
      ) {
        assert(s.employeeId, 'Missing QA order employee');
        actorType = 'EMPLOYEE';
        actorUserId = s.employeeId;
      }
      return {
        id: eventId(s.id, i),
        orderId: s.id,
        actorUserId,
        actorType,
        toStatus,
        fromStatus: i === 0 ? null : history[i - 1],
        createdAt: at(i),
        note: toStatus === status.PENDING ? 'Cash payment confirmed' : null,
      };
    }),
  });
}

// Checked only on initial creation. Later QA actions may legitimately change
// statuses and event histories. The seed entry point never rewrites them.
export async function seedOrders(
  tx: Tx,
  day: string,
  fuelIds: FuelIds = defaultFuelIds,
): Promise<void> {
  await catalog(tx, day, fuelIds);
  for (const scenario of scenarios) await seedOrder(tx, day, scenario, fuelIds);
  await verifyOrders(tx, fuelIds);
}

export async function verifyOrders(tx: Tx, fuelIds: FuelIds): Promise<void> {
  const stored = await tx.fuelOrder.findMany({
    where: { id: { in: scenarios.map((s) => s.id) } },
    orderBy: { id: 'asc' },
    include: {
      quote: true,
      payments: true,
      events: { orderBy: { createdAt: 'asc' } },
    },
  });
  assert.equal(stored.length, scenarios.length);
  for (const [i, order] of stored.entries()) {
    const s = scenarios[i];
    assert.equal(order.fuelTypeId, fuelIds[s.tariff.fuelTypeId]);
    assert.equal(order.quote?.fuelTypeId, order.fuelTypeId);
    assert.equal(order.quote?.customerId, order.userId);
    assert.equal(order.quote?.sellingPriceId, s.tariff.id + 10);
    assert.equal(order.orderedAmountMinor, s.total);
    assert.equal(
      order.orderedVolume.mul(order.unitPriceMinor).toNumber(),
      s.total,
    );
    assert.equal(order.assignedEmployeeId, s.employeeId ?? null);
    assert.equal(
      order.finalMinor,
      s.status === status.COMPLETED ? s.total : null,
    );
    assert.equal(
      order.dispensedVolume?.toFixed(3) ?? null,
      s.status === status.COMPLETED ? s.litres : null,
    );
    assert.equal(order.stationId, s.stationId);
    assert.equal(order.status, s.status);
    assert.equal(order.currency, s.tariff.currency);
    for (const p of order.payments) {
      assert.equal(
        p.confirmedById,
        s.stationId === STATION.beirut
          ? USER.managerBeirut
          : USER.managerTripoli,
      );
      assert.equal(p.amountMinor, s.total);
      assert.equal(p.currency, order.currency);
      assert.equal(p.status, 'CONFIRMED');
    }
    assert.deepEqual(
      order.events.map((e) => e.toStatus),
      lifecycle[s.status],
    );
    assert.equal(order.events.at(-1)?.toStatus, order.status);
    assert.deepEqual(
      order.payments.map((p) => p.capturedMinor),
      s.pumpId ? [s.total] : [],
    );
  }
}
