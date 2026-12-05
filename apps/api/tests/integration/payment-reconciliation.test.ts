import request from 'supertest';
import { app } from '../../src/app.js';
import { tokenService } from '../../src/modules/auth/token.service.js';
import { ACCESS_COOKIE } from '../../src/modules/auth/auth.types.js';
import { stripeService } from '../../src/modules/payments/stripe.service.js';
import { HttpError } from '../../src/types/http-error.js';
import type { AuthContext } from '../../src/modules/auth/auth.types.js';
jest.mock('../../src/database/prisma.js', () => ({
  prisma: {
    user: {
      findUnique: jest.fn(async ({ where }: { where: { id: number } }) => ({
        id: where.id,
        name: 'QA customer',
        email: 'qa@example.invalid',
        tokenVersion: 0,
        isActive: where.id !== 7,
        stationId: null,
        station: null,
        role: {
          name: where.id === 3 ? 'MANAGER' : 'CUSTOMER',
          permissions:
            where.id === 6 ? [] : [{ permission: { key: 'orders.read' } }],
        },
      })),
    },
  },
}));
jest.mock('../../src/modules/orders/orders.service.js', () => ({
  orderTrackingService: {
    read: jest.fn(async (context: AuthContext, id: number) => {
      if (!context.permissions.includes('orders.read'))
        throw new HttpError('Insufficient permissions', 403);
      if (context.user.id !== 1) throw new HttpError('Order not found', 404);
      return { order: { id, status: 'PENDING' } };
    }),
  },
}));
jest.mock('../../src/utils/logger.js', () => ({
  logger: {
    info: jest.fn(),
    warn: jest.fn(),
    debug: jest.fn(),
    error: jest.fn(),
    log: jest.fn(),
  },
}));
afterEach(() => jest.restoreAllMocks());

function reconcile(actor?: number, body: object = {}, csrf = true) {
  const call = request(app).post('/api/orders/1/payment/reconcile');
  call.set('Origin', 'http://localhost:3000');
  if (actor !== undefined)
    call.set(
      'Cookie',
      `${ACCESS_COOKIE}=${tokenService.issue(actor).accessToken}`,
    );
  if (csrf) call.set('X-CSRF-Protection', '1');
  return call.send(body);
}
it('customer return verification invokes the shared service and returns authoritative owned order data', async () => {
  const confirm = jest
    .spyOn(stripeService, 'reconcile')
    .mockResolvedValue({ processing: false });
  const response = await reconcile(1);
  expect(response.status).toBe(200);
  expect(response.body.order.id).toBe(1);
  expect(response.body.processing).toBe(false);
  expect(confirm).toHaveBeenCalledWith(
    expect.objectContaining({ user: expect.objectContaining({ id: 1 }) }),
    1,
  );
});
it.each([
  [undefined, 401],
  [2, 404],
  [3, 403],
  [6, 403],
  [7, 401],
])(
  'return verification rejects unauthorized customer %s',
  async (actor, status) => {
    const confirm = jest.spyOn(stripeService, 'reconcile');
    expect((await reconcile(actor)).status).toBe(status);
    expect(confirm).not.toHaveBeenCalled();
  },
);
it('return verification retains CSRF and rejects forged provider references', async () => {
  const confirm = jest.spyOn(stripeService, 'reconcile');
  expect((await reconcile(1, {}, false)).status).toBe(403);
  expect(
    (await reconcile(1, { session_id: 'cs_forged', paid: true })).status,
  ).toBe(400);
  expect(confirm).not.toHaveBeenCalled();
});
