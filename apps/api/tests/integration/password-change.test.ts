import request from 'supertest';
import { app } from '../../src/app.js';
import { prisma } from '../../src/database/prisma.js';
import { tokenService } from '../../src/modules/auth/token.service.js';
import { ACCESS_COOKIE } from '../../src/modules/auth/auth.types.js';
import { passwordChangeService } from '../../src/modules/auth/auth.service.js';
jest.mock('../../src/database/prisma.js', () => ({
  prisma: { user: { findUnique: jest.fn() } },
}));
jest.mock('../../src/modules/auth/auth.service.js', () => ({
  ...jest.requireActual('../../src/modules/auth/auth.service.js'),
  passwordChangeService: {
    change: jest.fn(async () => ({
      message: 'Password changed. Sign in with your new password.',
    })),
  },
}));
jest.mock('../../src/utils/logger.js', () => ({
  logger: {
    error: jest.fn(),
    warn: jest.fn(),
    log: jest.fn(),
    info: jest.fn(),
    debug: jest.fn(),
  },
}));
let active = true,
  id = 42;
const body = {
  currentPassword: 'Old!Password123',
  newPassword: 'New!Password123',
};
beforeEach(() => {
  active = true;
  (prisma.user.findUnique as jest.Mock).mockImplementation(() =>
    Promise.resolve({
      id,
      name: 'QA',
      email: 'qa@example.com',
      passwordHash: 'private',
      tokenVersion: 0,
      isActive: active,
      stationId: null,
      role: { name: 'CUSTOMER', permissions: [] },
    }),
  );
});
function post(data: object = body) {
  return request(app)
    .post('/api/auth/change-password')
    .set('Origin', 'http://localhost:3000')
    .set('X-CSRF-Protection', '1')
    .set('Cookie', `${ACCESS_COOKIE}=${tokenService.issue(id).accessToken}`)
    .send(data);
}
it('requires authenticated active context and valid CSRF', async () => {
  expect(
    (
      await request(app)
        .post('/api/auth/change-password')
        .set('Origin', 'http://localhost:3000')
        .set('X-CSRF-Protection', '1')
        .send(body)
    ).status,
  ).toBe(401);
  expect(
    (await request(app).post('/api/auth/change-password').send(body)).status,
  ).toBe(403);
  active = false;
  expect((await post()).status).toBe(401);
});
it('rejects target IDs and weak input before invoking password verification', async () => {
  id = 43;
  expect((await post({ ...body, userId: 99 })).status).toBe(400);
  expect((await post({ ...body, newPassword: 'weak' })).status).toBe(400);
});
it('success clears existing scoped HTTP-only cookies and returns no secrets', async () => {
  id = 44;
  const r = await post();
  expect(r.status).toBe(200);
  expect(r.body).toEqual({
    message: 'Password changed. Sign in with your new password.',
  });
  expect(r.headers['set-cookie']).toHaveLength(2);
  expect(String(r.headers['set-cookie'])).toContain('HttpOnly');
  expect(String(r.headers['set-cookie'])).toContain('Expires=Thu, 01 Jan 1970');
  expect(passwordChangeService.change).toHaveBeenCalledWith(
    expect.objectContaining({ user: expect.objectContaining({ id: 44 }) }),
    body.currentPassword,
    body.newPassword,
  );
});
it('limits account verification attempts independently of authentication role', async () => {
  id = 45;
  let status = 0;
  for (let n = 0; n < 6; n++) status = (await post()).status;
  expect(status).toBe(429);
});
