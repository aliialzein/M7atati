import { prisma } from '../src/database/prisma.js';

// Additive: do not remove existing grants or introduce HR/Security capabilities.
const grants: Record<string, string[]> = {
  CUSTOMER: ['orders.create', 'orders.read'],
  MANAGER: ['orders.read', 'orders.update'],
  EMPLOYEE: ['orders.read', 'orders.update'],
};
try {
  await prisma.$transaction(async (tx) => {
    for (const [name, keys] of Object.entries(grants)) {
      const role = await tx.role.findUnique({ where: { name } });
      if (!role)
        throw new Error(`Missing ${name} role; configure the foundation first`);
      for (const key of keys) {
        const permission = await tx.permission.upsert({
          where: { key },
          update: {},
          create: { key },
        });
        await tx.rolePermission.upsert({
          where: {
            roleId_permissionId: {
              roleId: role.id,
              permissionId: permission.id,
            },
          },
          update: {},
          create: { roleId: role.id, permissionId: permission.id },
        });
      }
    }
  });
  console.log('Order workflow permissions provisioned.');
} finally {
  await prisma.$disconnect();
}
