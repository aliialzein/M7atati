import { prisma } from '../../src/database/prisma.js';
import { reconcileEmployeeCreationPermissions } from '../../scripts/employee-creation-permissions.js';
jest.mock('../../src/database/prisma.js', () => ({
  prisma: {
    $transaction: jest.fn(),
    role: { findUnique: jest.fn() },
    permission: { findUnique: jest.fn() },
    rolePermission: { deleteMany: jest.fn() },
  },
}));
const db = prisma as unknown as {
  $transaction: jest.Mock;
  role: { findUnique: jest.Mock };
  permission: { findUnique: jest.Mock };
  rolePermission: { deleteMany: jest.Mock };
};
beforeEach(() => {
  jest.resetAllMocks();
  db.$transaction.mockImplementation(
    (fn: (tx: typeof db) => Promise<unknown>) => fn(db),
  );
  db.role.findUnique.mockResolvedValue({ id: 2 });
  db.permission.findUnique.mockImplementation(
    ({ where }: { where: { key: string } }) => ({
      id: where.key === 'users.create' ? 3 : 4,
    }),
  );
});
it('removes only obsolete Manager account-write grants and is idempotent', async () => {
  const grants = new Set(['2:3', '2:4', '2:8', '1:3', '5:3']);
  db.rolePermission.deleteMany.mockImplementation(
    ({
      where,
    }: {
      where: { roleId: number; permissionId: { in: number[] } };
    }) => ({
      count: where.permissionId.in.reduce(
        (n, id) => n + Number(grants.delete(`${where.roleId}:${id}`)),
        0,
      ),
    }),
  );
  expect(await reconcileEmployeeCreationPermissions(prisma)).toEqual({
    count: 2,
  });
  expect(await reconcileEmployeeCreationPermissions(prisma)).toEqual({
    count: 0,
  });
  expect([...grants]).toEqual(['2:8', '1:3', '5:3']);
  expect(db.rolePermission.deleteMany).toHaveBeenCalledWith({
    where: { roleId: 2, permissionId: { in: [3, 4] } },
  });
});
it('fails closed without configured permission, with no grant deletion', async () => {
  db.permission.findUnique.mockResolvedValue(null);
  await expect(
    reconcileEmployeeCreationPermissions(prisma),
  ).rejects.toMatchObject({ statusCode: 409 });
  expect(db.rolePermission.deleteMany).not.toHaveBeenCalled();
});
