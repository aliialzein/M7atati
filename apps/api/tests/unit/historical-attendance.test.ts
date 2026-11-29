import {
  managerAttendanceSchema,
  attendanceExportSchema,
  listWorkRecordsSchema,
  historicalReportRange,
  employeeShiftsSchema,
  shiftWeekBounds,
} from '../../src/modules/attendance/attendance.validation.js';
beforeEach(() => {
  jest.useFakeTimers();
  jest.setSystemTime(new Date('2026-11-28T10:00:00Z'));
});
afterEach(() => jest.useRealTimers());
it.each([
  { from: '2026-11-27T20:00:00Z', to: '2026-11-28T04:00:00Z' },
  { from: '2026-11-28T00:00:00+02:00', to: '2026-11-29T00:00:00+02:00' },
  { from: '2026-11-28T10:00:00Z' },
])(
  'accepts historical/current/overnight and exclusive end-of-today ranges %j',
  (query) => {
    expect(managerAttendanceSchema.safeParse(query).success).toBe(true);
    for (const format of ['csv', 'pdf'])
      expect(
        attendanceExportSchema.safeParse({ ...query, format }).success,
      ).toBe(true);
  },
);
it.each([
  { from: '2026-11-29T00:00:00+02:00' },
  { to: '2026-11-29T12:00:00+02:00' },
  { from: '2026-11-28T12:01:00+02:00' },
  { to: '2026-11-28T12:01:00+02:00' },
  { from: '2026-11-28T08:00:00Z', to: '2026-11-27T08:00:00Z' },
])('rejects future and reversed ranges for list and exports %j', (query) => {
  expect(managerAttendanceSchema.safeParse(query).success).toBe(false);
  for (const format of ['csv', 'pdf'])
    expect(attendanceExportSchema.safeParse({ ...query, format }).success).toBe(
      false,
    );
});
it('computes exclusive Beirut calendar boundaries across DST rather than adding 24 hours', () => {
  const now = new Date('2026-03-29T10:00:00Z');
  expect(
    historicalReportRange({ to: new Date('2026-03-29T21:00:00Z') }, now),
  ).toBe(true);
  expect(
    historicalReportRange({ to: new Date('2026-03-29T22:00:00Z') }, now),
  ).toBe(false);
  expect(
    historicalReportRange(
      { to: new Date('2026-10-25T22:00:00Z') },
      new Date('2026-10-25T10:00:00Z'),
    ),
  ).toBe(true);
});
it('keeps future shift queries and DST week bounds valid', () => {
  expect(
    listWorkRecordsSchema.safeParse({
      from: '2030-01-01T00:00:00Z',
      to: '2030-01-02T00:00:00Z',
    }).success,
  ).toBe(true);
  expect(
    employeeShiftsSchema.safeParse({ weekStart: '2030-01-07' }).success,
  ).toBe(true);
  const bounds = shiftWeekBounds('2026-03-23');
  expect((bounds.to.getTime() - bounds.from.getTime()) / 3600000).toBe(167);
});
