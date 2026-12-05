import { logCommitted } from '../../utils/log-operation.js';
import { assertHistoricalRange } from '../../utils/query.validation.js';
import type { Prisma } from '../../generated/prisma/client.js';
import type { AuthContext, UserProfile } from '../auth/auth.types.js';
import { requireManagedStation } from '../../utils/accessScope.js';
import { HttpError } from '../../types/http-error.js';
import {
  attendanceRepository,
  employeeAttendanceRepository,
} from './attendance.repository.js';
import { attendanceWhere } from './attendance.query.js';
import {
  SHIFT_TIMEZONE,
  shiftWeekBounds,
  type AttendanceExportInput,
  type ListWorkRecordsInput,
  type ManagerAttendanceInput,
  type EmployeeShiftsInput,
  type ScheduleStationsInput,
} from './attendance.validation.js';

export const ATTENDANCE_EXPORT_LIMIT = 5000;

function pagination(input: ListWorkRecordsInput, total: number) {
  return {
    page: input.page,
    limit: input.limit,
    total,
    totalPages: Math.ceil(total / input.limit),
  };
}

export class AttendanceService {
  constructor(private readonly repository = attendanceRepository) {}
  async stations(input: ScheduleStationsInput) {
    const where: Prisma.StationWhereInput = {
      ...(input.isActive ? { isActive: input.isActive === 'true' } : {}),
      ...(input.search
        ? /^\d+$/.test(input.search)
          ? { id: Number(input.search) }
          : { name: { contains: input.search, mode: 'insensitive' } }
        : {}),
    };
    return this.repository.transaction(async (tx) => {
      const { stations, total } = await this.repository.scheduleStations(
        where,
        input,
        tx,
      );
      return { stations, pagination: pagination(input, total) };
    });
  }

  async managerAttendance(
    actor: UserProfile,
    stationId: number,
    input: ManagerAttendanceInput,
  ) {
    assertHistoricalRange(input);
    return this.repository.transaction(async (tx) => {
      await requireManagedStation(actor, stationId, tx);
      const where = attendanceWhere({ ...input, stationId });
      const { attendance, total } = await this.repository.attendance(
        where,
        input,
        tx,
      );
      return { attendance, pagination: pagination(input, total) };
    });
  }

  async managerExport(
    actor: UserProfile,
    stationId: number,
    input: AttendanceExportInput,
  ) {
    assertHistoricalRange(input);
    return this.repository.transaction(async (tx) => {
      const station = await requireManagedStation(actor, stationId, tx);
      const attendance = await this.repository.exportAttendance(
        attendanceWhere({ ...input, stationId }),
        ATTENDANCE_EXPORT_LIMIT,
        tx,
      );
      if (attendance.length > ATTENDANCE_EXPORT_LIMIT)
        throw new HttpError(
          `Attendance export exceeds ${ATTENDANCE_EXPORT_LIMIT} rows; narrow the date range or employee filter`,
          422,
        );
      return { station, attendance };
    });
  }

  async shifts(
    input: ListWorkRecordsInput,
    actor?: UserProfile,
    stationId?: number,
  ) {
    const where: Prisma.ShiftWhereInput = {
      ...(input.status === 'all'
        ? {}
        : { cancelledAt: input.status === 'cancelled' ? { not: null } : null }),
      ...(input.stationId !== undefined ? { stationId: input.stationId } : {}),
      ...(input.employeeId !== undefined
        ? { employeeId: input.employeeId }
        : {}),
      ...(input.to ? { startsAt: { lt: input.to } } : {}),
      ...(input.from ? { endsAt: { gt: input.from } } : {}),
    };
    return this.repository.transaction(async (tx) => {
      if (actor && stationId !== undefined) {
        await requireManagedStation(actor, stationId, tx);
        where.stationId = stationId;
      }
      const { shifts, total } = await this.repository.shifts(where, input, tx);
      return { shifts, pagination: pagination(input, total) };
    });
  }

  async attendance(input: ListWorkRecordsInput) {
    assertHistoricalRange(input);
    const where = attendanceWhere(input);
    return this.repository.transaction(async (tx) => {
      const { attendance, total } = await this.repository.attendance(
        where,
        input,
        tx,
      );
      return { attendance, pagination: pagination(input, total) };
    });
  }
}

export const attendanceService = new AttendanceService();

export class EmployeeAttendanceService {
  constructor(private readonly repository = employeeAttendanceRepository) {}

  private async employee(context: AuthContext, tx: Prisma.TransactionClient) {
    const employee = await this.repository.employee(context.user.id, tx);
    if (!employee?.isActive) throw new HttpError('Unauthenticated', 401);
    if (employee.role.name !== 'EMPLOYEE')
      throw new HttpError('Insufficient permissions', 403);
    return employee;
  }

  current(context: AuthContext) {
    return this.repository.transaction(async (tx) => {
      const employee = await this.employee(context, tx);
      const openRecord = await this.repository.open(employee.id, tx);
      const canWrite = context.permissions.includes('attendance.self.write');
      return {
        state: openRecord ? 'CHECKED_IN' : 'CHECKED_OUT',
        openRecord,
        assignedStation: employee.station,
        canCheckIn:
          canWrite && !openRecord && employee.station?.isActive === true,
        canCheckOut: canWrite && openRecord !== null,
      };
    });
  }

  checkIn(context: AuthContext, requestId: string) {
    let replayed = false;
    return this.repository
      .transaction(async (tx) => {
        replayed = false;
        const employee = await this.employee(context, tx);
        const original = await this.repository.request(
          employee.id,
          requestId,
          tx,
        );
        // Retry resolution precedes assignment checks, including after transfer or closure.
        if (original) {
          replayed = true;
          return { record: original };
        }
        if (await this.repository.open(employee.id, tx))
          throw new HttpError(
            'Already checked in with a different request',
            409,
          );
        if (!employee.station?.isActive || employee.stationId === null)
          throw new HttpError(
            'An active assigned station is required to check in',
            409,
          );
        return {
          record: await this.repository.create(
            employee.id,
            employee.stationId,
            requestId,
            tx,
          ),
        };
      })
      .then((result) =>
        logCommitted(
          result,
          'attendance.check_in',
          {
            employeeId: context.user.id,
            attendanceId: result.record?.id,
            stationId: result.record?.stationId,
          },
          replayed,
        ),
      );
  }

  checkOut(context: AuthContext, recordId: number) {
    let replayed = false;
    return this.repository
      .transaction(async (tx) => {
        replayed = false;
        const employee = await this.employee(context, tx);
        const record = await this.repository.record(employee.id, recordId, tx);
        if (!record) throw new HttpError('Attendance record not found', 404);
        if (record.clockOutAt !== null) {
          replayed = true;
          return { record };
        }
        const now = new Date();
        if (now < record.clockInAt)
          throw new HttpError(
            'Clock-in is in the future; attendance requires review',
            409,
          );
        await this.repository.close(employee.id, record.id, now, tx);
        return {
          record: await this.repository.record(employee.id, record.id, tx),
        };
      })
      .then((result) =>
        logCommitted(
          result,
          'attendance.check_out',
          {
            employeeId: context.user.id,
            attendanceId: recordId,
            stationId: result.record?.stationId,
          },
          replayed,
        ),
      );
  }
}

export const employeeAttendanceService = new EmployeeAttendanceService();

export const employeeShiftsService = {
  async list(actor: UserProfile, input: EmployeeShiftsInput) {
    if (actor.role !== 'EMPLOYEE')
      throw new HttpError('Insufficient permissions', 403);
    const { from, to } = shiftWeekBounds(input.weekStart);
    return attendanceRepository.transaction(async (tx) => {
      const { shifts, total } = await attendanceRepository.shifts(
        {
          employeeId: actor.id,
          cancelledAt: null,
          startsAt: { lt: to },
          endsAt: { gt: from },
        },
        input,
        tx,
      );
      return {
        weekStart: input.weekStart,
        timezone: SHIFT_TIMEZONE,
        from,
        to,
        shifts,
        pagination: {
          page: input.page,
          limit: input.limit,
          total,
          totalPages: Math.ceil(total / input.limit),
        },
      };
    });
  },
};
