import request from 'supertest';
import { app } from '../../src/app.js';
import { recoveryService } from '../../src/modules/auth/auth.service.js';
jest.mock('../../src/database/prisma.js', () => ({ prisma: {} }));
jest.mock('../../src/utils/logger.js', () => ({
  logger: {
    warn: jest.fn(),
    error: jest.fn(),
    log: jest.fn(),
    info: jest.fn(),
    debug: jest.fn(),
  },
}));
jest.mock('../../src/modules/auth/auth.service.js', () => ({
  ...jest.requireActual('../../src/modules/auth/auth.service.js'),
  recoveryService: {
    available: jest.fn(() => true),
    forgot: jest.fn(async () => ({
      message:
        'If an eligible account exists for this email address, password reset instructions will be sent.',
    })),
    reset: jest.fn(async () => ({
      message: 'Password reset. Sign in with your new password.',
    })),
  },
}));
const post = (path: string, body: object) =>
  request(app)
    .post('/api/auth/' + path)
    .set('Origin', 'http://localhost:3000')
    .set('X-CSRF-Protection', '1')
    .send(body);
it('returns public no-store configuration availability without account information', async () => {
  const r = await request(app).get('/api/auth/recovery-status');
  expect(r.status).toBe(200);
  expect(r.body).toEqual({ available: true });
  expect(r.headers['cache-control']).toBe('no-store');
});
it('normalizes email and rejects unsupported input', async () => {
  expect(
    (await post('forgot-password', { email: ' QA@Example.com ' })).status,
  ).toBe(200);
  expect(recoveryService.forgot).toHaveBeenCalledWith('qa@example.com');
  expect((await post('forgot-password', { email: 'not-email' })).status).toBe(
    400,
  );
  expect(
    (await post('forgot-password', { email: 'qa@example.com', role: 'ADMIN' }))
      .status,
  ).toBe(400);
});
it('requires CSRF for both public operations', async () => {
  for (const path of ['forgot-password', 'reset-password'])
    expect(
      (
        await request(app)
          .post('/api/auth/' + path)
          .send({})
      ).status,
    ).toBe(403);
});
it('reset enforces token and password validation and sets no authentication cookies', async () => {
  expect(
    (
      await post('reset-password', {
        token: 'bad',
        password: 'Strong!Password123',
      })
    ).status,
  ).toBe(400);
  expect(
    (await post('reset-password', { token: 'a'.repeat(64), password: 'short' }))
      .status,
  ).toBe(400);
  const r = await post('reset-password', {
    token: 'a'.repeat(64),
    password: 'Strong!Password123',
  });
  expect(r.status).toBe(200);
  expect(r.headers['set-cookie']).toBeUndefined();
});
it('forgot endpoint enforces its existing IP window without more deliveries', async () => {
  let status = 0;
  for (let i = 0; i < 12; i++)
    status = (await post('forgot-password', { email: 'qa@example.com' }))
      .status;
  expect(status).toBe(429);
});
