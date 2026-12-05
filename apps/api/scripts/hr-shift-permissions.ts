import type { PrismaClient } from '../src/generated/prisma/client.js';
import { HttpError } from '../src/types/http-error.js';
export async function provisionHrShiftPermissions(database: PrismaClient) {
  return database.$transaction(async (tx) => {
    const role = await tx.role.findUnique({
      where: { name: 'HR' },
      select: { id: true },
    });
    if (!role) throw new HttpError('Seeded HR role is not configured', 409);
    const permission = await tx.permission.upsert({
      where: { key: 'shifts.manage' },
      update: {},
      create: {
        key: 'shifts.manage',
        description: 'Create and update future Employee shifts',
      },
      select: { id: true },
    });
    await tx.rolePermission.upsert({
      where: {
        roleId_permissionId: { roleId: role.id, permissionId: permission.id },
      },
      update: {},
      create: { roleId: role.id, permissionId: permission.id },
    });
    // HR account editing is expressly forbidden. Remove only this obsolete HR
    // grant; role policy already rejects it, even if a stale grant is present.
    await tx.rolePermission.deleteMany({
      where: { roleId: role.id, permission: { key: 'users.update' } },
    });
  });
}
