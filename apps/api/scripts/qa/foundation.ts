import type { Prisma } from '../../src/generated/prisma/client.js';

// Snapshot of existing prisma/seed.ts definitions; additive QA provisioning only.
const roleDefinitions = [
  { name: 'ADMIN', description: 'System administrator' },
  { name: 'MANAGER', description: 'Station manager' },
  { name: 'EMPLOYEE', description: 'Station employee' },
  { name: 'HR', description: 'Human resources staff' },
  { name: 'SECURITY', description: 'Station security staff' },
  { name: 'CUSTOMER', description: 'Website customer' },
];

const permissionDefinitions = [
  { key: 'stations.read', description: 'View stations' },
  { key: 'stations.create', description: 'Create stations' },
  { key: 'stations.update', description: 'Update station details and status' },
  { key: 'users.read', description: 'View users' },
  { key: 'users.create', description: 'Create users' },
  { key: 'users.update', description: 'Update users' },
  {
    key: 'employees.transfer',
    description: 'Transfer employees between stations',
  },

  { key: 'devices.read', description: 'View registered devices' },
  { key: 'devices.manage', description: 'Manage registered devices' },

  { key: 'attendance.read', description: 'View attendance records' },
  { key: 'shifts.read', description: 'View scheduled shifts' },
  { key: 'attendance.manage', description: 'Manage attendance records' },
  {
    key: 'attendance.self.write',
    description: 'Check in and out of own attendance',
  },

  { key: 'orders.read', description: 'View orders' },
  { key: 'orders.create', description: 'Create orders' },
  { key: 'orders.update', description: 'Update orders' },
  { key: 'orders.cancel', description: 'Cancel orders' },

  { key: 'pricing.read', description: 'View fuel prices' },
  { key: 'pricing.update', description: 'Update fuel prices' },

  { key: 'payments.read', description: 'View payments' },
  { key: 'payments.manage', description: 'Manage payments' },

  { key: 'inventory.read', description: 'View fuel inventory' },
  { key: 'inventory.update', description: 'Update fuel inventory' },

  { key: 'safety.read', description: 'View safety alerts' },
  { key: 'safety.manage', description: 'Manage safety alerts' },

  { key: 'traffic.read', description: 'View traffic analytics' },

  { key: 'reports.read', description: 'View system reports' },
];

const rolePermissions: Record<string, string[]> = {
  ADMIN: permissionDefinitions.map(({ key }) => key),

  MANAGER: [
    'attendance.read',
    'users.read',
    'devices.read',
    'devices.manage',
    'orders.read',
    'orders.create',
    'orders.update',
    'orders.cancel',
    'pricing.read',
    'pricing.update',
    'payments.read',
    'payments.manage',
    'inventory.read',
    'inventory.update',
    'safety.read',
    'safety.manage',
    'traffic.read',
    'reports.read',
  ],

  EMPLOYEE: [
    'shifts.read',
    'attendance.self.write',
    'attendance.read',
    'orders.read',
    'orders.create',
    'orders.update',
    'pricing.read',
    'inventory.read',
  ],

  HR: [
    'employees.transfer',
    'shifts.read',
    'users.read',
    'users.create',
    'users.update',
    'attendance.read',
    'attendance.manage',
  ],

  SECURITY: ['devices.read', 'safety.read', 'safety.manage', 'traffic.read'],

  CUSTOMER: ['orders.read', 'orders.create', 'orders.cancel'],
};

// Existing attendance provisioning grants MANAGER attendance.read only.
// Analytics additionally requires reports.read and orders.read, already above.
export async function seedFoundation(tx: Prisma.TransactionClient) {
  for (const definition of roleDefinitions) {
    await tx.role.upsert({
      where: { name: definition.name },
      update: {},
      create: definition,
    });
  }
  for (const definition of permissionDefinitions) {
    await tx.permission.upsert({
      where: { key: definition.key },
      update: {},
      create: definition,
    });
  }
  for (const [name, keys] of Object.entries(rolePermissions)) {
    const role = await tx.role.findUniqueOrThrow({ where: { name } });
    for (const key of keys) {
      const permission = await tx.permission.findUniqueOrThrow({
        where: { key },
      });
      await tx.rolePermission.upsert({
        where: {
          roleId_permissionId: { roleId: role.id, permissionId: permission.id },
        },
        update: {},
        create: { roleId: role.id, permissionId: permission.id },
      });
    }
  }
}

export async function verifyFoundation(tx: Prisma.TransactionClient) {
  for (const [name, keys] of Object.entries(rolePermissions)) {
    const role = await tx.role.findUniqueOrThrow({
      where: { name },
      include: { permissions: { include: { permission: true } } },
    });
    const actual = new Set(role.permissions.map((p) => p.permission.key));
    if (!keys.every((key) => actual.has(key)))
      throw new Error(`QA foundation grants missing for ${name}`);
  }
}

export async function foundationPlan(tx: Prisma.TransactionClient) {
  const roles = await tx.role.findMany({
    include: { permissions: { include: { permission: true } } },
  });
  const permissions = await tx.permission.findMany({ select: { key: true } });
  return {
    missingRoles: roleDefinitions
      .filter((r) => !roles.some((row) => row.name === r.name))
      .map((r) => r.name),
    missingPermissions: permissionDefinitions
      .filter((p) => !permissions.some((row) => row.key === p.key))
      .map((p) => p.key),
    missingGrants: Object.entries(rolePermissions).flatMap(([name, keys]) => {
      const actual = new Set(
        roles
          .find((r) => r.name === name)
          ?.permissions.map((p) => p.permission.key) ?? [],
      );
      return keys
        .filter((key) => !actual.has(key))
        .map((key) => `${name}:${key}`);
    }),
  };
}
