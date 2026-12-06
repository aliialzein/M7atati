jest.mock('../../src/database/prisma.js', () => ({ prisma: {} }));
import {
  listWorkRecordsSchema,
  shiftWeekBounds,
} from '../../src/modules/attendance/attendance.validation.js';
import { createShiftSchema } from '../../src/modules/attendance/attendance.validation.js';
import { saveShift } from '../../src/modules/attendance/attendance.service.js';
const actor = {
  user: {
    id: 1,
    name: 'Test HR',
    email: 'hr@example.invalid',
    role: 'HR',
    stationId: null,
  },
  permissions: ['shifts.manage'],
};
it('future calendar shift filters accept same-day selection and resolve DST day boundaries', () => {
  const range = listWorkRecordsSchema.parse({
    from: '2027-03-28',
    to: '2027-03-28',
  });
  expect(range.to!.getTime() - range.from!.getTime()).toBe(23 * 3600000);
  const fold = listWorkRecordsSchema.parse({
    from: '2027-10-30',
    to: '2027-10-31',
  });
  expect(fold.to!.getTime() - fold.from!.getTime()).toBe(49 * 3600000);
  expect(() =>
    listWorkRecordsSchema.parse({ from: '2027-03-29', to: '2027-03-28' }),
  ).toThrow();
});
it('Monday weekly schedule respects Beirut DST without assuming 168 hours', () => {
  const spring = shiftWeekBounds('2027-03-22');
  expect(+spring.to - +spring.from).toBe(167 * 3600000);
});
it.each([
  '2027-02-30T10:00:00Z',
  '2027-02-29T10:00:00Z',
  '2027-03-01T10:00:00',
])('rejects invalid or offsetless shift timestamp %s', (startsAt) => {
  expect(() =>
    createShiftSchema.parse({
      employeeId: 2,
      stationId: 3,
      startsAt,
      endsAt: '2027-03-02T10:00:00Z',
    }),
  ).toThrow();
});
it('internal scheduling calls reject invalid Dates before a database transaction', async () => {
  await expect(
    saveShift(actor, {
      startsAt: new Date(NaN),
      endsAt: new Date(),
      employeeId: 2,
      stationId: 3,
    }),
  ).rejects.toMatchObject({ statusCode: 400 });
});
it.each(['MANAGER', 'EMPLOYEE', 'ADMIN'])(
  'role %s cannot mutate even with a manipulated scheduling grant',
  async (role) => {
    await expect(
      saveShift({ ...actor, user: { ...actor.user, role } }, null, 1, true),
    ).rejects.toMatchObject({ statusCode: 403 });
  },
);
