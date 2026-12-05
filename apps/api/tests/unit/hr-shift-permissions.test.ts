import type { PrismaClient } from '../../src/generated/prisma/client.js';
import { provisionHrShiftPermissions } from '../../scripts/hr-shift-permissions.js';
it('adds only HR scheduling and removes only the obsolete HR account-write link', async () => {
  const tx = {
    role: { findUnique: jest.fn().mockResolvedValue({ id: 4 }) },
    permission: { upsert: jest.fn().mockResolvedValue({ id: 99 }) },
    rolePermission: { upsert: jest.fn(), deleteMany: jest.fn() },
  };
  const db = { $transaction: jest.fn(async (fn) => fn(tx)) };
  await provisionHrShiftPermissions(db as unknown as PrismaClient);
  expect(tx.rolePermission.upsert).toHaveBeenCalledWith({
    where: { roleId_permissionId: { roleId: 4, permissionId: 99 } },
    update: {},
    create: { roleId: 4, permissionId: 99 },
  });
  expect(tx.rolePermission.deleteMany).toHaveBeenCalledWith({
    where: { roleId: 4, permission: { key: 'users.update' } },
  });
  expect(tx.permission.upsert).toHaveBeenCalledWith(
    expect.objectContaining({ where: { key: 'shifts.manage' }, update: {} }),
  );
});
it('missing HR fails before provisioning or deleting any grant', async () => {
  const tx = {
    role: { findUnique: jest.fn().mockResolvedValue(null) },
    permission: { upsert: jest.fn() },
    rolePermission: { upsert: jest.fn(), deleteMany: jest.fn() },
  };
  const db = { $transaction: jest.fn(async (fn) => fn(tx)) };
  await expect(
    provisionHrShiftPermissions(db as unknown as PrismaClient),
  ).rejects.toMatchObject({ statusCode: 409 });
  expect(tx.permission.upsert).not.toHaveBeenCalled();
  expect(tx.rolePermission.deleteMany).not.toHaveBeenCalled();
});
