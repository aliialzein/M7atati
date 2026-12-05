import request from 'supertest';
import { app } from '../../src/app.js';
import { prisma } from '../../src/database/prisma.js';
import { tokenService } from '../../src/modules/auth/token.service.js';
import { ACCESS_COOKIE } from '../../src/modules/auth/auth.types.js';
jest.mock('../../src/database/prisma.js', () => ({
  prisma: {
    user: { findUnique: jest.fn() },
    station: { findUnique: jest.fn() },
    shift: {
      findUnique: jest.fn(),
      findFirst: jest.fn(),
      create: jest.fn(),
      update: jest.fn(),
    },
    attendanceRecord: { findFirst: jest.fn(async () => null) },
    $transaction: jest.fn(),
    $queryRaw: jest.fn(),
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
  user: { findUnique: jest.Mock };
  station: { findUnique: jest.Mock };
  shift: {
    findUnique: jest.Mock;
    findFirst: jest.Mock;
    create: jest.Mock;
    update: jest.Mock;
  };
  $transaction: jest.Mock;
  $queryRaw: jest.Mock;
};
let role: string, grants: string[], eligible: boolean;
const future = () => ({
  employeeId: 2,
  stationId: 10,
  startsAt: new Date(Date.now() + 86400000).toISOString(),
  endsAt: new Date(Date.now() + 115200000).toISOString(),
});
function send(method: 'post' | 'patch', path: string, body: object) {
  const client = request(app);
  return client[method](path)
    .set('Origin', 'http://localhost:3000')
    .set('X-CSRF-Protection', '1')
    .set('Cookie', `${ACCESS_COOKIE}=${tokenService.issue(1).accessToken}`)
    .send(body);
}
beforeEach(() => {
  jest.resetAllMocks();
  (prisma.attendanceRecord.findFirst as jest.Mock).mockResolvedValue(null);
  role = 'HR';
  eligible = true;
  grants = ['shifts.manage', 'shifts.read'];
  db.$transaction.mockImplementation((f) => f(db));
  db.$queryRaw.mockResolvedValue([]);
  db.user.findUnique.mockImplementation(
    ({ where }: { where: { id: number } }) =>
      Promise.resolve(
        where.id === 1
          ? {
              id: 1,
              isActive: true,
              tokenVersion: 0,
              role: {
                name: role,
                permissions: grants.map((key) => ({ permission: { key } })),
              },
            }
          : { isActive: eligible, role: { name: 'EMPLOYEE' }, stationId: 10 },
      ),
  );
  db.station.findUnique.mockResolvedValue({ isActive: true });
  db.shift.findUnique.mockResolvedValue(null);
  db.shift.findFirst.mockResolvedValue(null);
  db.shift.create.mockImplementation(({ data }: { data: object }) =>
    Promise.resolve({ id: 5, ...data }),
  );
  db.shift.update.mockImplementation(({ data }: { data: object }) =>
    Promise.resolve({ id: 5, ...data }),
  );
});
it('creates future overnight shifts with serializable transaction and shared Employee lock', async () => {
  expect((await send('post', '/api/shifts', future())).status).toBe(201);
  expect(db.$transaction).toHaveBeenCalledWith(expect.any(Function), {
    isolationLevel: 'Serializable',
  });
  expect(db.$queryRaw).toHaveBeenCalled();
  expect(db.shift.create).toHaveBeenCalledTimes(1);
  expect(db.shift.findFirst).toHaveBeenCalledWith(
    expect.objectContaining({
      where: expect.objectContaining({
        employeeId: 2,
        startsAt: { lt: expect.any(Date) },
        endsAt: { gt: expect.any(Date) },
      }),
    }),
  );
});
it.each(['ADMIN', 'MANAGER', 'EMPLOYEE', 'CUSTOMER', 'SECURITY'])(
  'rejects %s even with scheduling grant',
  async (r) => {
    role = r;
    expect((await send('post', '/api/shifts', future())).status).toBe(403);
    expect(db.shift.create).not.toHaveBeenCalled();
  },
);
it('requires shifts.manage', async () => {
  grants = ['shifts.read'];
  expect((await send('post', '/api/shifts', future())).status).toBe(403);
});
it.each(['past', 'reversed', 'unknown', 'offsetless'])(
  'rejects %s schedule without writes',
  async (kind) => {
    const body: Record<string, unknown> = future();
    if (kind === 'past') body.startsAt = '2020-01-01T00:00:00Z';
    if (kind === 'reversed') body.endsAt = body.startsAt;
    if (kind === 'unknown') body.extra = true;
    if (kind === 'offsetless') body.startsAt = '2030-01-01T10:00:00';
    expect([400, 409]).toContain(
      (await send('post', '/api/shifts', body)).status,
    );
    expect(db.shift.create).not.toHaveBeenCalled();
  },
);
it('rejects inactive or wrong-station Employees', async () => {
  eligible = false;
  expect((await send('post', '/api/shifts', future())).status).toBe(409);
  eligible = true;
  expect(
    (await send('post', '/api/shifts', { ...future(), stationId: 11 })).status,
  ).toBe(409);
  expect(db.shift.create).not.toHaveBeenCalled();
});
it('rejects inactive stations', async () => {
  db.station.findUnique.mockResolvedValue({ isActive: false });
  expect((await send('post', '/api/shifts', future())).status).toBe(409);
});
it('rejects overlap and allows adjacency using strict predicates', async () => {
  db.shift.findFirst.mockResolvedValue({ id: 4 });
  expect((await send('post', '/api/shifts', future())).status).toBe(409);
  expect(db.shift.create).not.toHaveBeenCalled();
  db.shift.findFirst.mockResolvedValue(null);
  expect((await send('post', '/api/shifts', future())).status).toBe(201);
});
it('updates only future times and excludes its own overlap', async () => {
  db.shift.findUnique.mockResolvedValue({
    id: 5,
    ...future(),
    startsAt: new Date(Date.now() + 86400000),
  });
  const { startsAt, endsAt } = future();
  expect(
    (await send('patch', '/api/shifts/5', { startsAt, endsAt })).status,
  ).toBe(200);
  expect(db.shift.findFirst).toHaveBeenCalledWith(
    expect.objectContaining({
      where: expect.objectContaining({ id: { not: 5 } }),
    }),
  );
  expect(
    (await send('patch', '/api/shifts/5', { startsAt, endsAt, employeeId: 9 }))
      .status,
  ).toBe(400);
});
it('preserves historical shifts and reports missing shifts', async () => {
  const { startsAt, endsAt } = future();
  expect(
    (await send('patch', '/api/shifts/5', { startsAt, endsAt })).status,
  ).toBe(404);
  db.shift.findUnique.mockResolvedValue({
    id: 5,
    employeeId: 2,
    stationId: 10,
    startsAt: new Date('2020-01-01T00:00:00Z'),
  });
  expect(
    (await send('patch', '/api/shifts/5', { startsAt, endsAt })).status,
  ).toBe(409);
  expect(db.shift.update).not.toHaveBeenCalled();
});
it('retries serialization conflicts without bypassing overlap validation', async () => {
  db.$transaction
    .mockRejectedValueOnce({ code: 'P2034' })
    .mockImplementation((f) => f(db));
  expect((await send('post', '/api/shifts', future())).status).toBe(201);
  expect(db.$transaction).toHaveBeenCalledTimes(2);
});
it('preserves CSRF enforcement', async () => {
  expect(
    (
      await request(app)
        .post('/api/shifts')
        .set('Cookie', `${ACCESS_COOKIE}=${tokenService.issue(1).accessToken}`)
        .send(future())
    ).status,
  ).toBe(403);
  expect(db.shift.create).not.toHaveBeenCalled();
});
