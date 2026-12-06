import { PasswordChangeService } from '../../src/modules/auth/auth.service.js';
import { passwordChangeRepository } from '../../src/modules/auth/auth.repository.js';
import { changePasswordSchema } from '../../src/modules/auth/auth.validation.js';
import { prisma } from '../../src/database/prisma.js';
import type { AuthContext } from '../../src/modules/auth/auth.types.js';
jest.mock('../../src/database/prisma.js', () => ({
  prisma: { $transaction: jest.fn() },
}));
const user = (role = 'CUSTOMER') => ({
  id: 42,
  name: 'QA',
  email: 'qa@example.com',
  passwordHash: 'before',
  isActive: true,
  tokenVersion: 5,
  stationId: role === 'EMPLOYEE' ? 10 : null,
  role: { name: role, permissions: [] },
});
const context = (role = 'CUSTOMER') =>
  ({
    user: {
      id: 42,
      name: 'QA',
      email: 'qa@example.com',
      role,
      stationId: null,
    },
    permissions: [],
  }) as AuthContext;
it.each(['ADMIN', 'HR', 'MANAGER', 'EMPLOYEE', 'SECURITY', 'CUSTOMER'])(
  'allows own active %s without new permissions and passes only password/version fields to transaction',
  async (role) => {
    const row = user(role),
      repository = {
        find: jest.fn().mockResolvedValue(row),
        replace: jest.fn(),
      },
      hash = jest.fn().mockResolvedValue('after'),
      service = new PasswordChangeService(repository, {
        hash,
        verify: async () => true,
      });
    await expect(
      service.change(context(role), 'Old!Password123', 'New!Password123'),
    ).resolves.toMatchObject({ message: expect.stringContaining('Sign in') });
    expect(repository.find).toHaveBeenCalledWith(42);
    expect(repository.replace).toHaveBeenCalledWith(42, 'before', 5, 'after');
    expect(row.role.name).toBe(role);
  },
);
it('wrong current password produces no new hash or writes', async () => {
  const repository = {
      find: jest.fn().mockResolvedValue(user()),
      replace: jest.fn(),
    },
    hash = jest.fn(),
    service = new PasswordChangeService(repository, {
      hash,
      verify: async () => false,
    });
  await expect(
    service.change(context(), 'Wrong!Password123', 'New!Password123'),
  ).rejects.toMatchObject({ statusCode: 400 });
  expect(hash).not.toHaveBeenCalled();
  expect(repository.replace).not.toHaveBeenCalled();
});
it('inactive account is rejected without password or session changes', async () => {
  const repository = {
      find: jest.fn().mockResolvedValue({ ...user(), isActive: false }),
      replace: jest.fn(),
    },
    service = new PasswordChangeService(repository);
  await expect(
    service.change(context(), 'Old!Password123', 'New!Password123'),
  ).rejects.toMatchObject({ statusCode: 401 });
  expect(repository.replace).not.toHaveBeenCalled();
});
it.each([
  { currentPassword: '', newPassword: 'Strong!Password123' },
  { currentPassword: 'Strong!Password123', newPassword: 'Strong!Password123' },
  { currentPassword: 'Old!Password123', newPassword: 'weak' },
  {
    currentPassword: 'Old!Password123',
    newPassword: 'Strong!Password123',
    userId: 99,
  },
])('strict schema rejects missing/same/weak or targeted input', (body) =>
  expect(changePasswordSchema.safeParse(body).success).toBe(false),
);
it('production repository locks and conditionally replaces the original hash/version with atomic session and recovery invalidation', async () => {
  const tx = {
    $queryRaw: jest.fn(),
    user: { updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
    refreshSession: { updateMany: jest.fn() },
    passwordRecovery: { updateMany: jest.fn() },
  };
  (prisma.$transaction as jest.Mock).mockImplementation((fn) => fn(tx));
  await passwordChangeRepository.replace(42, 'before', 5, 'after');
  expect(tx.$queryRaw).toHaveBeenCalled();
  expect(tx.user.updateMany).toHaveBeenCalledWith({
    where: { id: 42, isActive: true, passwordHash: 'before', tokenVersion: 5 },
    data: { passwordHash: 'after', tokenVersion: { increment: 1 } },
  });
  expect(tx.refreshSession.updateMany).toHaveBeenCalledWith({
    where: { userId: 42, revokedAt: null },
    data: { revokedAt: expect.any(Date) },
  });
  expect(tx.passwordRecovery.updateMany).toHaveBeenCalledWith({
    where: { userId: 42, consumedAt: null },
    data: { consumedAt: expect.any(Date) },
  });
});
it('lost compare-and-swap from concurrent change/recovery cannot revoke or invalidate anything', async () => {
  const tx = {
    $queryRaw: jest.fn(),
    user: { updateMany: jest.fn().mockResolvedValue({ count: 0 }) },
    refreshSession: { updateMany: jest.fn() },
    passwordRecovery: { updateMany: jest.fn() },
  };
  (prisma.$transaction as jest.Mock).mockImplementation((fn) => fn(tx));
  await expect(
    passwordChangeRepository.replace(42, 'before', 5, 'after'),
  ).rejects.toMatchObject({ statusCode: 409 });
  expect(tx.refreshSession.updateMany).not.toHaveBeenCalled();
  expect(tx.passwordRecovery.updateMany).not.toHaveBeenCalled();
});
it('invalidation failure propagates out of transaction instead of reporting success', async () => {
  const tx = {
    $queryRaw: jest.fn(),
    user: { updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
    refreshSession: { updateMany: jest.fn() },
    passwordRecovery: {
      updateMany: jest.fn().mockRejectedValue(Error('invalidation failed')),
    },
  };
  (prisma.$transaction as jest.Mock).mockImplementation((fn) => fn(tx));
  await expect(
    passwordChangeRepository.replace(42, 'before', 5, 'after'),
  ).rejects.toThrow('invalidation failed');
});
