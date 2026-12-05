import request from 'supertest';
import { app } from '../../src/app.js';
import { prisma } from '../../src/database/prisma.js';
import { tokenService } from '../../src/modules/auth/token.service.js';
import { ACCESS_COOKIE } from '../../src/modules/auth/auth.types.js';
import { managerOrderProjection } from '../../src/modules/orders/orders.service.js';
import { ordersWhere } from '../../src/modules/orders/orders.repository.js';
import { listOrdersSchema } from '../../src/modules/orders/orders.validation.js';
jest.mock('../../src/database/prisma.js', () => ({
  prisma: {
    $transaction: jest.fn(),
    $queryRaw: jest.fn(),
    user: { findUnique: jest.fn(), findMany: jest.fn() },
    station: { findFirst: jest.fn() },
    fuelOrder: {
      findFirst: jest.fn(),
      findMany: jest.fn(),
      updateMany: jest.fn(),
      count: jest.fn(),
    },
    orderEvent: { create: jest.fn() },
  },
}));
jest.mock('../../src/utils/logger.js', () => ({
  logger: {
    error: jest.fn(),
    log: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    debug: jest.fn(),
  },
}));
const db = prisma as unknown as {
  $transaction: jest.Mock;
  $queryRaw: jest.Mock;
  user: { findUnique: jest.Mock; findMany: jest.Mock };
  station: { findFirst: jest.Mock };
  fuelOrder: {
    findFirst: jest.Mock;
    findMany: jest.Mock;
    updateMany: jest.Mock;
    count: jest.Mock;
  };
  orderEvent: { create: jest.Mock };
};
type Event = {
  id: number;
  actorUserId: number;
  actorType: string;
  fromStatus: string;
  toStatus: string;
  createdAt: Date;
  actor: { id: number; name: string };
};
let order: {
  id: number;
  stationId: number;
  status: string;
  assignedEmployeeId: number | null;
  claimedAt: Date | null;
  pumpId: number | null;
  currency: string;
  orderedAmountMinor: number;
  payments: {
    currency: string;
    amountMinor: number;
    capturedMinor: number;
    confirmedAt: Date | null;
  }[];
  events: Event[];
};
let active: boolean;
function user(id: number) {
  const role =
    id === 1 || id === 8 || id === 9
      ? 'MANAGER'
      : id === 6
        ? 'HR'
        : id === 7
          ? 'ADMIN'
          : 'EMPLOYEE';
  const stationId = id === 4 || id === 8 ? 20 : 10;
  return {
    id,
    name: `User ${id}`,
    email: `user${id}@example.com`,
    passwordHash: 'hash',
    tokenVersion: 0,
    isActive: id !== 5,
    stationId,
    station: { id: stationId, isActive: true },
    role: {
      name: role,
      permissions: (id === 9
        ? ['orders.read']
        : ['orders.read', 'orders.update']
      ).map((key) => ({ permission: { key } })),
    },
  };
}
function post(actor = 1, employeeId = 2, stationId = 10) {
  return request(app)
    .post(`/api/manager/stations/${stationId}/orders/100/assign`)
    .set('Cookie', `${ACCESS_COOKIE}=${tokenService.issue(actor).accessToken}`)
    .set('Origin', 'http://localhost:3000')
    .set('X-CSRF-Protection', '1')
    .send({ employeeId });
}
beforeEach(() => {
  jest.resetAllMocks();
  active = true;
  order = {
    id: 100,
    stationId: 10,
    status: 'PENDING',
    assignedEmployeeId: null,
    claimedAt: null,
    pumpId: 90,
    currency: 'USD',
    orderedAmountMinor: 199,
    payments: [
      {
        currency: 'USD',
        amountMinor: 199,
        capturedMinor: 199,
        confirmedAt: new Date(),
      },
    ],
    events: [],
  };
  db.$transaction.mockImplementation(
    async (work: (tx: typeof db) => Promise<unknown>) => {
      const previous = structuredClone(order);
      try {
        return await work(db);
      } catch (e) {
        order = previous;
        throw e;
      }
    },
  );
  db.user.findUnique.mockImplementation(
    ({ where }: { where: { id: number } }) =>
      where.id === 999 ? null : user(where.id),
  );
  db.station.findFirst.mockImplementation(
    ({ where }: { where: { AND: { id?: number; managerId?: number }[] } }) => {
      const id = where.AND.find((x) => x.id)?.id,
        managerId = where.AND.find((x) => x.managerId)?.managerId;
      return id === 10 && managerId === 1
        ? { id: 10, name: 'Own station', isActive: active }
        : null;
    },
  );
  db.$queryRaw.mockResolvedValue([{ id: 10, isActive: true }]);
  db.fuelOrder.findFirst.mockImplementation(
    ({ where }: { where: { id: number; stationId: number } }) =>
      where.id === 100 && where.stationId === 10
        ? structuredClone(order)
        : null,
  );
  db.fuelOrder.updateMany.mockImplementation(
    ({
      where,
      data,
    }: {
      where: { status: string; assignedEmployeeId: number | null };
      data: { status: string; assignedEmployeeId: number; claimedAt: Date };
    }) => {
      if (
        order.status !== where.status ||
        order.assignedEmployeeId !== where.assignedEmployeeId
      )
        return { count: 0 };
      Object.assign(order, data);
      return { count: 1 };
    },
  );
  db.orderEvent.create.mockImplementation(
    ({ data }: { data: Omit<Event, 'id' | 'createdAt' | 'actor'> }) => {
      const event = {
        ...data,
        id: order.events.length + 1,
        createdAt: new Date(),
        actor: { id: data.actorUserId, name: `User ${data.actorUserId}` },
      };
      order.events.push(event);
      return event;
    },
  );
});
it('assigns real-domain fields atomically with the Manager as actor; identical retry creates no event', async () => {
  const original = structuredClone(order.payments);
  const first = await post();
  expect(first.status).toBe(200);
  expect(first.headers['cache-control']).toBe('no-store');
  expect(first.body).toMatchObject({
    replayed: false,
    order: { status: 'IN_PROGRESS', assignedEmployeeId: 2 },
  });
  expect(order.events).toEqual([
    expect.objectContaining({
      actorType: 'MANAGER',
      actorUserId: 1,
      fromStatus: 'PENDING',
      toStatus: 'IN_PROGRESS',
    }),
  ]);
  const time = order.claimedAt?.getTime();
  expect((await post()).body.replayed).toBe(true);
  expect(order.events).toHaveLength(1);
  expect(order.claimedAt?.getTime()).toBe(time);
  expect(order.payments).toEqual(original);
  expect(db.fuelOrder.updateMany).toHaveBeenCalledTimes(1);
  expect(db.orderEvent.create).toHaveBeenCalledTimes(1);
  expect(order.orderedAmountMinor).toBe(199);
  expect(db.$transaction).toHaveBeenCalledWith(expect.any(Function), {
    isolationLevel: 'Serializable',
  });
});
it.each([4, 5, 6, 999])(
  'rejects ineligible worker %i without order/event changes',
  async (id) => {
    const original = structuredClone(order);
    expect((await post(1, id)).status).toBe(400);
    expect(order).toEqual(original);
    expect(db.fuelOrder.updateMany).not.toHaveBeenCalled();
    expect(db.orderEvent.create).not.toHaveBeenCalled();
  },
);
it.each(['AWAITING_PAYMENT', 'CANCELLED', 'COMPLETED', 'IN_PROGRESS'])(
  'rejects non-pending status %s',
  async (status) => {
    order.status = status;
    expect((await post()).status).toBe(409);
    expect(db.orderEvent.create).not.toHaveBeenCalled();
  },
);
it.each([7, 2, 9])('rejects unauthorized actor %i', async (actor) => {
  expect((await post(actor)).status).toBe(403);
  expect(db.fuelOrder.updateMany).not.toHaveBeenCalled();
});
it('rejects foreign station, inactive station and missing order', async () => {
  expect((await post(1, 2, 20)).status).toBe(404);
  active = false;
  expect((await post()).status).toBe(409);
  active = true;
  db.fuelOrder.findFirst.mockResolvedValue(null);
  expect((await post()).status).toBe(404);
  expect(db.orderEvent.create).not.toHaveBeenCalled();
});
it.each(['unpaid', 'unreserved', 'underpaid'])(
  'rejects %s pending records',
  async (kind) => {
    if (kind === 'unpaid') order.payments = [];
    if (kind === 'unreserved') order.pumpId = null;
    if (kind === 'underpaid') order.payments[0].capturedMinor = 0;
    expect((await post()).status).toBe(409);
    expect(db.orderEvent.create).not.toHaveBeenCalled();
  },
);
it('rejects conflicting allocation and conditional-update losers', async () => {
  order.status = 'IN_PROGRESS';
  order.assignedEmployeeId = 3;
  expect((await post()).status).toBe(409);
  order.status = 'PENDING';
  order.assignedEmployeeId = null;
  db.fuelOrder.updateMany.mockResolvedValue({ count: 0 });
  expect((await post()).status).toBe(409);
  expect(db.orderEvent.create).not.toHaveBeenCalled();
});
it('rolls back the order if audit event creation fails', async () => {
  db.orderEvent.create.mockRejectedValue(new Error('event failed'));
  expect((await post()).status).toBe(500);
  expect(order.status).toBe('PENDING');
  expect(order.assignedEmployeeId).toBeNull();
});
it('returns only eligible and historical station worker identities for filters', async () => {
  db.user.findMany.mockResolvedValue([{ id: 2, name: 'Eligible worker' }]);
  db.fuelOrder.findMany.mockResolvedValue([
    {
      assignee: { id: 4, name: 'Transferred worker' },
      events: [{ actor: { id: 3, name: 'Former completer' } }],
    },
  ]);
  const response = await request(app)
    .get('/api/manager/stations/10/order-employees')
    .set('Cookie', `${ACCESS_COOKIE}=${tokenService.issue(1).accessToken}`);
  expect(response.status).toBe(200);
  expect(response.body.employees).toEqual([
    { id: 2, name: 'Eligible worker', eligible: true },
    { id: 3, name: 'Former completer', eligible: false },
    { id: 4, name: 'Transferred worker', eligible: false },
  ]);
  expect(db.user.findMany).toHaveBeenCalledWith(
    expect.objectContaining({
      where: expect.objectContaining({ stationId: 10, isActive: true }),
      select: { id: true, name: true },
    }),
  );
  expect(db.fuelOrder.findMany).toHaveBeenCalledWith(
    expect.objectContaining({ where: { stationId: 10 } }),
  );
  expect(response.text).not.toMatch(/email|stationId.*20|password|isActive/);
});
it('requires CSRF and strict employee input', async () => {
  expect(
    (
      await request(app)
        .post('/api/manager/stations/10/orders/100/assign')
        .set('Cookie', `${ACCESS_COOKIE}=${tokenService.issue(1).accessToken}`)
        .send({ employeeId: 2 })
    ).status,
  ).toBe(403);
  for (const employeeId of [0, -1, '2', null])
    expect((await post(1, employeeId as number)).status).toBe(400);
});
it('derives completion from the actual event rather than current assignee', () => {
  const completion = {
    id: 2,
    actorUserId: 3,
    actorType: 'EMPLOYEE',
    fromStatus: 'IN_PROGRESS',
    toStatus: 'COMPLETED',
    createdAt: new Date(),
    actor: { id: 3, name: 'Former employee' },
  };
  expect(
    managerOrderProjection({
      ...order,
      status: 'COMPLETED',
      assignedEmployeeId: 2,
      events: [completion],
    }),
  ).toMatchObject({
    completedByEmployeeId: 3,
    completedByEmployeeName: 'Former employee',
    completedAt: completion.createdAt,
  });
  expect(
    managerOrderProjection({
      ...order,
      status: 'COMPLETED',
      assignedEmployeeId: 2,
    }),
  ).toMatchObject({ completedByEmployeeId: null, completedAt: null });
});
it('applies worker predicates with station/date/status before repository pagination', () => {
  const input = listOrdersSchema.parse({
    assignedEmployeeId: '2',
    completedByEmployeeId: '3',
    status: 'COMPLETED',
    from: '2026-01-01T00:00:00Z',
    page: '2',
    limit: '1',
  });
  expect(ordersWhere(10, input)).toMatchObject({
    stationId: 10,
    assignedEmployeeId: 2,
    status: 'COMPLETED',
    events: {
      some: { actorUserId: 3, actorType: 'EMPLOYEE', toStatus: 'COMPLETED' },
    },
    createdAt: { gte: new Date('2026-01-01T00:00:00Z') },
  });
  expect(
    ordersWhere(10, listOrdersSchema.parse({ unassigned: 'true' })),
  ).toMatchObject({ stationId: 10, assignedEmployeeId: null });
  expect(
    listOrdersSchema.safeParse({ assignedEmployeeId: '2', unassigned: 'true' })
      .success,
  ).toBe(false);
});
