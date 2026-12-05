import request from 'supertest';
import { app } from '../../src/app.js';
import { prisma } from '../../src/database/prisma.js';
import { tokenService } from '../../src/modules/auth/token.service.js';
import { ACCESS_COOKIE } from '../../src/modules/auth/auth.types.js';
jest.mock('../../src/database/prisma.js', () => ({
  prisma: {
    user: { findUnique: jest.fn() },
    $transaction: jest.fn(),
    fuelPrice: { findMany: jest.fn() },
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
  $transaction: jest.Mock;
  fuelPrice: { findMany: jest.Mock };
};
beforeEach(() => {
  jest.resetAllMocks();
  jest.useFakeTimers({
    doNotFake: ['nextTick', 'setImmediate', 'setTimeout', 'clearTimeout'],
  });
  jest.setSystemTime(new Date('2026-11-28T22:30:00Z'));
});
afterEach(() => jest.useRealTimers());
it.each([
  ['ADMIN', '/api/attendance'],
  ['HR', '/api/attendance'],
  ['MANAGER', '/api/manager/stations/10/attendance'],
  ['MANAGER', '/api/manager/stations/10/attendance/export?format=csv'],
  ['MANAGER', '/api/manager/stations/10/attendance/export?format=pdf'],
  ['MANAGER', '/api/manager/stations/10/analytics'],
  ['ADMIN', '/api/admin/stations/10/analytics'],
  ['MANAGER', '/api/manager/stations/10/orders'],
  ['ADMIN', '/api/admin/stations/10/orders'],
  ['ADMIN', '/api/fuel-prices/history'],
])(
  'rejects direct API invalid ranges before data access: %s %s',
  async (role, path) => {
    db.user.findUnique.mockResolvedValue({
      id: 1,
      name: 'Reader',
      email: 'reader@example.invalid',
      isActive: true,
      tokenVersion: 0,
      stationId: null,
      role: {
        name: role,
        permissions: [
          'attendance.read',
          'orders.read',
          'stations.read',
          'reports.read',
          'pricing.read',
        ].map((key) => ({ permission: { key } })),
      },
    });
    for (const query of [
      { from: '2026-11-30' },
      { to: '2026-11-30' },
      { from: '2026-11-29', to: '2026-11-28' },
      { from: '2026-02-30' },
      { to: '2025-02-29' },
      { from: '' },
    ]) {
      const response = await request(app)
        .get(path)
        .query(query)
        .set('Cookie', `${ACCESS_COOKIE}=${tokenService.issue(1).accessToken}`);
      expect(response.status).toBe(400);
      expect(response.body).toEqual({ message: 'Invalid request' });
    }
    expect(db.$transaction).not.toHaveBeenCalled();
    expect(db.fuelPrice.findMany).not.toHaveBeenCalled();
  },
);
