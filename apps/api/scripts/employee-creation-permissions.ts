import type { PrismaClient } from '../src/generated/prisma/client.js';
import { HttpError } from '../src/types/http-error.js';

// Remove only obsolete Manager account-write grants; retain operational grants.
export async function reconcileEmployeeCreationPermissions(
  database: PrismaClient,
) {
  return database.$transaction(async (tx) => {
    const role = await tx.role.findUnique({ where: { name: 'MANAGER' } });
    if (!role) throw new HttpError('Required role is missing', 409);
    const permissions = [];
    for (const key of ['users.create', 'users.update']) {
      const permission = await tx.permission.findUnique({ where: { key } });
      if (!permission)
        throw new HttpError('Required permission is missing', 409);
      permissions.push(permission.id);
    }
    return tx.rolePermission.deleteMany({
      where: { roleId: role.id, permissionId: { in: permissions } },
    });
  });
}
