import { EmployeeAttendanceService } from '../../src/modules/attendance/attendance.service.js';
import { employeeAttendanceRepository } from '../../src/modules/attendance/attendance.repository.js';
import type { AuthContext } from '../../src/modules/auth/auth.types.js';
import { logger } from '../../src/utils/logger.js';
jest.mock('../../src/database/prisma.js', () => ({ prisma: {} }));
jest.mock('../../src/utils/logger.js', () => ({
  logger: { info: jest.fn(), debug: jest.fn() },
}));
const info = logger.info as jest.Mock,
  debug = logger.debug as jest.Mock;
const context = { user: { id: 3 } } as AuthContext;
beforeEach(() => jest.clearAllMocks());
function setup(original = false, rollback = false) {
  const record = { id: 1, employeeId: 3, stationId: 10 };
  const repository = {
    transaction: jest.fn(async (work: (tx: unknown) => Promise<unknown>) => {
      const value = await work({});
      expect(info).not.toHaveBeenCalled();
      if (rollback) throw Error('rollback');
      return value;
    }),
    employee: jest.fn().mockResolvedValue({
      id: 3,
      isActive: true,
      role: { name: 'EMPLOYEE' },
      stationId: 10,
      station: { isActive: true },
    }),
    request: jest.fn().mockResolvedValue(original ? record : null),
    open: jest.fn().mockResolvedValue(null),
    create: jest.fn().mockResolvedValue(record),
  };
  return new EmployeeAttendanceService(
    repository as unknown as typeof employeeAttendanceRepository,
  );
}
it('logs newly committed attendance only after commit', async () => {
  const result = await setup().checkIn(context, 'request');
  expect(result.record.id).toBe(1);
  expect(info).toHaveBeenCalledWith(
    expect.any(String),
    expect.objectContaining({
      event: 'attendance.check_in.succeeded',
      attendanceId: 1,
      employeeId: 3,
      stationId: 10,
    }),
  );
});
it('does not log success on rollback and leaves unexpected failures to the owner', async () => {
  await expect(setup(false, true).checkIn(context, 'request')).rejects.toThrow(
    'rollback',
  );
  expect(info).not.toHaveBeenCalled();
});
it('uses DEBUG for an idempotent replay instead of emitting duplicate success', async () => {
  await setup(true).checkIn(context, 'request');
  expect(info).not.toHaveBeenCalled();
  expect(debug).toHaveBeenCalledWith(
    expect.any(String),
    expect.objectContaining({ event: 'attendance.check_in.replayed' }),
  );
});
