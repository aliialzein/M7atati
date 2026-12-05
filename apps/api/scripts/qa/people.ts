import assert from 'node:assert/strict';
import { Temporal } from '@js-temporal/polyfill';
import type { Prisma } from '../../src/generated/prisma/client.js';
import type { RoleName } from '../../src/modules/users/users.types.js';
import { qaTime, zone } from './target.js';

export const STATION = {
  beirut: 71001,
  tripoli: 71002,
  sidon: 71003,
  zahle: 71004,
} as const;

export const USER = {
  admin: 72001,
  hr: 72002,
  managerBeirut: 72003,
  managerTripoli: 72004,
  employee1Beirut: 72005,
  employee2Beirut: 72006,
  employee1Tripoli: 72007,
  employee2Tripoli: 72008,
  inactive: 72009,
  zahle: 72010,
  security: 72011,
  customer1: 72012,
  customer2: 72013,
} as const;

// Role IDs come from this database's standard permission provisioning.
// The station column below represents assignment when the account is created.
type Account = readonly [number, string, string, RoleName, number | null];
const accounts: Account[] = [
  [USER.admin, 'QA Administrator', 'admin', 'ADMIN', null],
  [USER.hr, 'QA Human Resources', 'hr', 'HR', null],
  [USER.managerBeirut, 'QA Beirut Manager', 'manager.beirut', 'MANAGER', null],
  [
    USER.managerTripoli,
    'QA Tripoli Manager',
    'manager.tripoli',
    'MANAGER',
    null,
  ],
  [
    USER.employee1Beirut,
    'QA Beirut Employee One',
    'employee1.beirut',
    'EMPLOYEE',
    STATION.beirut,
  ],
  [
    USER.employee2Beirut,
    'QA Beirut Employee Two',
    'employee2.beirut',
    'EMPLOYEE',
    STATION.beirut,
  ],
  [
    USER.employee1Tripoli,
    'QA Tripoli Employee One',
    'employee1.tripoli',
    'EMPLOYEE',
    STATION.tripoli,
  ],
  [
    USER.employee2Tripoli,
    'QA Transferred Employee',
    'employee2.tripoli',
    'EMPLOYEE',
    STATION.beirut,
  ],
  [
    USER.inactive,
    'QA Inactive Employee',
    'employee.inactive',
    'EMPLOYEE',
    STATION.beirut,
  ],
  [
    USER.zahle,
    'QA Zahle Employee',
    'employee.zahle',
    'EMPLOYEE',
    STATION.zahle,
  ],
  [
    USER.security,
    'QA Security Officer',
    'security',
    'SECURITY',
    STATION.beirut,
  ],
  [USER.customer1, 'QA Customer One', 'customer1', 'CUSTOMER', null],
  [USER.customer2, 'QA Customer Two', 'customer2', 'CUSTOMER', null],
];
export const qaEmails = accounts.map(
  ([, , local]) => `${local}@qa.example.com`,
);

type WorkSample = readonly [
  id: number,
  employee: number,
  station: number,
  daysFromAnchor: number,
  localStart: string,
  minutes: number | null,
];
const attendance: WorkSample[] = [
  [73001, USER.employee1Beirut, STATION.beirut, -4, '08:00', 480],
  [73002, USER.employee2Beirut, STATION.beirut, 0, '00:00', null],
  [73003, USER.employee2Tripoli, STATION.beirut, -21, '08:00', 360],
  [73004, USER.employee2Tripoli, STATION.tripoli, -3, '09:00', 450],
  [73005, USER.employee1Tripoli, STATION.tripoli, -2, '22:00', 480],
  [73006, USER.employee2Tripoli, STATION.tripoli, -1, '06:00', 240],
];
// Shift offsets use the Monday of the reference week. Duration is elapsed
// time, independent of daylight saving transitions in Asia/Beirut.
const shifts = [
  [74001, USER.employee1Beirut, STATION.beirut, -6, '08:00', 480],
  [74002, USER.employee1Beirut, STATION.beirut, 0, '08:00', 480],
  [74003, USER.employee2Beirut, STATION.beirut, 2, '22:00', 480],
  [74004, USER.employee1Tripoli, STATION.tripoli, 4, '07:00', 480],
  [74005, USER.employee1Beirut, STATION.beirut, 7, '09:00', 480],
] as const satisfies readonly WorkSample[];

export const peopleFixtureIds: Record<string, number[]> = {
  users: Object.values(USER),
  stations: Object.values(STATION),
  attendance_records: attendance.map(([id]) => id),
  shifts: shifts.map(([id]) => id),
};

function localTime(
  day: Temporal.PlainDate,
  offset: number,
  plainTime: string,
): Date {
  const localDay = day.add({ days: offset });
  return new Date(
    localDay.toZonedDateTime({ timeZone: zone, plainTime }).epochMilliseconds,
  );
}

export function peopleCalendar(day: string) {
  const reference = Temporal.PlainDate.from(day);
  const monday = reference.subtract({ days: reference.dayOfWeek - 1 });
  const attendanceRows = attendance.map(
    ([id, employeeId, stationId, offset, time, minutes]) => {
      const clockInAt = localTime(reference, offset, time);
      return {
        id,
        employeeId,
        stationId,
        clockInAt,
        createdAt: clockInAt,
        clockOutAt:
          minutes === null
            ? null
            : new Date(clockInAt.getTime() + minutes * 60000),
        checkInRequestId: `00000000-0000-4000-8000-${String(id).padStart(12, '0')}`,
      };
    },
  );
  const shiftRows = shifts.map(
    ([id, employeeId, stationId, offset, time, minutes]) => {
      const startsAt = localTime(monday, offset, time);
      return {
        id,
        employeeId,
        stationId,
        startsAt,
        endsAt: new Date(startsAt.getTime() + minutes * 60000),
        createdAt: localTime(reference, -28, '09:00'),
      };
    },
  );
  return { reference, monday, attendanceRows, shiftRows };
}

// The orchestrator calls this only on a collision-checked target, once, inside
// the seed transaction. Replay reads the receipt and leaves later edits alone.
export async function seedPeople(
  tx: Prisma.TransactionClient,
  day: string,
  passwordHash: string,
) {
  const { reference, attendanceRows, shiftRows } = peopleCalendar(day);
  assert(
    qaTime(day, 0, 0).getTime() + 3000 <= Date.now(),
    'Reference date must not produce future QA events',
  );
  assert(
    attendanceRows.every(
      (r) =>
        r.clockInAt.getTime() <= Date.now() &&
        (!r.clockOutAt || r.clockOutAt.getTime() <= Date.now()),
    ),
    'Future attendance is forbidden',
  );
  const createdAt = localTime(reference, -45, '09:00');
  const roles = await tx.role.findMany({ select: { id: true, name: true } });
  const roleIds = new Map(roles.map((role) => [role.name, role.id]));
  const users = accounts.map(([id, name, emailLocal, role, stationId]) => {
    const roleId = roleIds.get(role);
    assert(roleId, `QA prerequisite missing: ${role}`);
    return {
      id,
      name,
      email: `${emailLocal}@qa.example.com`,
      roleId,
      stationId,
      isActive: id !== USER.inactive,
      passwordHash,
      createdAt,
      updatedAt: createdAt,
    };
  });

  await tx.user.createMany({
    data: users.filter((user) => user.stationId === null),
  });
  await tx.station.createMany({
    data: [
      {
        id: STATION.beirut,
        name: 'QA Beirut Station',
        address: 'QA site B, Beirut',
        latitude: '33.89',
        longitude: '35.50',
        managerId: USER.managerBeirut,
        createdAt,
      },
      {
        id: STATION.tripoli,
        name: 'QA Tripoli Station',
        address: 'QA site T, Tripoli',
        latitude: '34.43',
        longitude: '35.84',
        managerId: USER.managerTripoli,
        createdAt,
      },
      {
        id: STATION.sidon,
        name: 'QA Sidon Station',
        address: 'QA site S, Sidon',
        latitude: '33.56',
        longitude: '35.37',
        createdAt,
      },
      {
        id: STATION.zahle,
        name: 'QA Zahle Station',
        address: 'QA site Z, Zahle',
        latitude: '33.85',
        longitude: '35.90',
        createdAt,
      },
    ],
  });
  await tx.user.createMany({
    data: users.filter((user) => user.stationId !== null),
  });

  // New assignments require an active station. An existing assignment remains
  // valid when a station with no active orders is subsequently deactivated.
  await tx.station.update({
    where: { id: STATION.zahle },
    data: { isActive: false },
  });

  const transferAt = localTime(reference, -14, '12:00');
  await tx.attendanceRecord.createMany({
    data: attendanceRows.filter((record) => record.clockInAt < transferAt),
  });
  // 73003 has closed. No shifts or active orders block this transfer.
  await tx.user.update({
    where: { id: USER.employee2Tripoli },
    data: {
      stationId: STATION.tripoli,
      tokenVersion: { increment: 1 },
      updatedAt: transferAt,
    },
  });
  await tx.attendanceRecord.createMany({
    data: attendanceRows.filter((record) => record.clockInAt >= transferAt),
  });
  await tx.shift.createMany({ data: shiftRows });
  await verifyPeople(tx, day);
}

export async function verifyPeople(tx: Prisma.TransactionClient, day: string) {
  const { reference, monday } = peopleCalendar(day);
  const stations = await tx.station.findMany({
    where: { id: { in: peopleFixtureIds.stations } },
    orderBy: { id: 'asc' },
  });
  assert.deepEqual(
    stations.map((s) => [s.isActive, s.managerId]),
    [
      [true, USER.managerBeirut],
      [true, USER.managerTripoli],
      [true, null],
      [false, null],
    ],
    'Station status or ownership differs from the QA manifest',
  );
  const users = await tx.user.findMany({
    where: { id: { in: peopleFixtureIds.users } },
    include: { role: true },
  });
  assert.equal(users.length, accounts.length, 'Missing QA account');
  for (const [id, , local, role, initialStation] of accounts) {
    const user = users.find((row) => row.id === id);
    assert(
      user &&
        user.role.name === role &&
        user.email === `${local}@qa.example.com` &&
        user.stationId ===
          (id === USER.employee2Tripoli ? STATION.tripoli : initialStation) &&
        user.isActive === (id !== USER.inactive),
      `QA account ${id} differs from the manifest`,
    );
  }
  const records = await tx.attendanceRecord.findMany({
    where: { id: { in: peopleFixtureIds.attendance_records } },
  });
  const from = localTime(reference, 0, '00:00');
  const to = localTime(reference, 1, '00:00');
  assert.deepEqual(
    records
      .filter((r) => r.clockInAt < to && (!r.clockOutAt || r.clockOutAt > from))
      .map((r) => r.id)
      .sort(),
    [73002],
  );
  for (const [stationId, count, open, completedMinutes] of [
    [STATION.beirut, 3, 1, 840],
    [STATION.tripoli, 3, 0, 1170],
  ]) {
    const local = records.filter((r) => r.stationId === stationId);
    assert.equal(local.length, count);
    assert.equal(local.filter((r) => !r.clockOutAt).length, open);
    const elapsed = local.reduce(
      (sum, r) =>
        sum +
        (r.clockOutAt ? r.clockOutAt.getTime() - r.clockInAt.getTime() : 0),
      0,
    );
    assert.equal(elapsed / 60000, completedMinutes);
  }
  assert(
    records.some(
      (r) =>
        r.id === 73003 &&
        r.stationId === STATION.beirut &&
        r.employeeId === USER.employee2Tripoli &&
        r.clockOutAt,
    ),
  );
  const roster = await tx.shift.findMany({
    where: { id: { in: peopleFixtureIds.shifts } },
  });
  assert.equal(roster.length, 5);
  for (const [offset, count] of [
    [-7, 1],
    [0, 3],
    [7, 1],
  ]) {
    const start = localTime(monday, offset, '00:00');
    const end = localTime(monday, offset + 7, '00:00');
    assert.equal(
      roster.filter((r) => r.startsAt < end && r.endsAt > start).length,
      count,
    );
  }
}
