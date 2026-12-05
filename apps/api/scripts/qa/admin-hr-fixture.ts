import type { PrismaClient } from '../../src/generated/prisma/client.js';
import { parseOilApi } from '../../src/modules/fuel-prices/oilapi.provider.js';
import { businessToday } from '../../src/utils/query.validation.js';

export const managementGrants = {
  ADMIN: [
    'users.read',
    'users.create',
    'users.update',
    'employees.transfer',
    'stations.read',
    'stations.create',
    'stations.update',
    'pricing.read',
    'pricing.update',
    'orders.read',
    'orders.create',
    'attendance.read',
  ],
  HR: ['users.read', 'users.create', 'employees.transfer', 'attendance.read'],
  MANAGER: ['users.read', 'stations.read', 'orders.read', 'orders.update'],
  EMPLOYEE: ['orders.read', 'orders.update'],
  CUSTOMER: ['orders.read', 'orders.create'],
  SECURITY: [],
};
export function managementQuotes(
  price = '100',
  date = businessToday().toString(),
) {
  return parseOilApi(
    JSON.stringify({
      data: {
        country: 'LB',
        fuels: ['gasoline_95', 'diesel'].map((fuel) => ({
          fuel,
          price: Number(price),
          currency: 'LBP',
          unit: 'litre',
          date,
          kind: 'set',
          interval: 'day',
          series: 'qa-retail',
          freshness: 'current',
        })),
      },
    }),
  );
}
export async function seedManagement(
  prisma: PrismaClient,
  passwordHash: string,
) {
  for (const [index, [name, keys]] of Object.entries(
    managementGrants,
  ).entries()) {
    const role = await prisma.role.create({ data: { id: 41 + index, name } });
    for (const key of keys) {
      const permission = await prisma.permission.upsert({
        where: { key },
        update: {},
        create: { key },
      });
      await prisma.rolePermission.create({
        data: { roleId: role.id, permissionId: permission.id },
      });
    }
  }
  const user = async (
    name: string,
    role: string,
    stationId?: number,
    isActive = true,
  ) =>
    prisma.user.create({
      data: {
        name,
        email: `${name.toLowerCase().replaceAll(' ', '.')}@admin-hr-qa.example.invalid`,
        passwordHash,
        role: { connect: { name: role } },
        ...(stationId ? { station: { connect: { id: stationId } } } : {}),
        isActive,
      },
    });
  const admin = await user('QA Admin', 'ADMIN'),
    otherAdmin = await user('Other Admin', 'ADMIN'),
    hr = await user('QA HR', 'HR');
  const manager = await user('Rana Manager', 'MANAGER'),
    otherManager = await user('Nadim Manager', 'MANAGER');
  const station = await prisma.station.create({
    data: {
      name: 'Alpha Beirut',
      address: 'Coastal Beirut 10',
      managerId: manager.id,
    },
  });
  const unassigned = await prisma.station.create({
    data: { name: 'Beta Tripoli', address: 'Hill Street 20' },
  });
  const inactive = await prisma.station.create({
    data: {
      name: 'Gamma Archive',
      address: 'Archive Street 30',
      managerId: otherManager.id,
      isActive: false,
    },
  });
  const employee = await user('Leila Haddad', 'EMPLOYEE', station.id),
    archivedEmployee = await user(
      'Samir Archive',
      'EMPLOYEE',
      inactive.id,
      false,
    );
  const customer = await user('QA Customer', 'CUSTOMER');
  for (let i = 0; i < 23; i++)
    await user(`Alpha Employee ${i}`, 'EMPLOYEE', station.id, i % 2 === 0);
  const fuel = await prisma.fuelType.create({
      data: { code: 'gasoline_95', name: 'Petrol 95 RON' },
    }),
    diesel = await prisma.fuelType.create({
      data: { code: 'diesel', name: 'Road diesel' },
    });
  for (const f of [fuel, diesel])
    for (const currency of ['USD', 'LBP'])
      await prisma.sellingPrice.create({
        data: {
          fuelTypeId: f.id,
          currency,
          unitPriceMinor: currency === 'USD' ? 199 : 90,
          effectiveAt: new Date(Date.now() - 86400000 * 30),
          createdBy: admin.id,
        },
      });
  await prisma.sellingPrice.create({
    data: {
      fuelTypeId: diesel.id,
      currency: 'LBP',
      unitPriceMinor: 999,
      effectiveAt: new Date(Date.now() + 86400000),
      createdBy: admin.id,
    },
  });
  return {
    admin,
    otherAdmin,
    hr,
    manager,
    otherManager,
    station,
    unassigned,
    inactive,
    employee,
    archivedEmployee,
    customer,
    fuel,
    diesel,
  };
}
