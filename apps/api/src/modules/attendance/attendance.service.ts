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
  type createShiftSchema,
  type updateShiftSchema,
} from './attendance.validation.js';
import type { z } from 'zod';
import { usersRepository } from '../users/users.repository.js';
import { shiftSelect } from './attendance.types.js';
import { logger } from '../../utils/logger.js';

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

// HR shift scheduling and mutations

async function editable(
  tx: Prisma.TransactionClient,
  existing: {
    employeeId: number;
    stationId: number;
    startsAt: Date;
    endsAt: Date;
  },
) {
  if (
    existing.startsAt <= new Date() ||
    (await tx.attendanceRecord.findFirst({
      where: {
        employeeId: existing.employeeId,
        stationId: existing.stationId,
        clockInAt: { lt: existing.endsAt },
        OR: [
          { clockOutAt: { gt: existing.startsAt } },
          { clockOutAt: null, clockInAt: { gte: existing.startsAt } },
        ],
      },
      select: { id: true },
    }))
  )
    throw new HttpError(
      'Started shifts or shifts with attendance evidence cannot be changed',
      409,
    );
}

// The user row is shared with transfer/attendance/order locks. Serializable retry
// protects concurrent create/update and station/role changes, not just a preflight.
export async function saveShift(
  context: AuthContext,
  input:
    | z.infer<typeof createShiftSchema>
    | z.infer<typeof updateShiftSchema>
    | null,
  id?: number,
  cancel = false,
) {
  if (
    context.user.role !== 'HR' ||
    !context.permissions.includes('shifts.manage')
  ) {
    logger.warn('Unauthorized shift mutation', {
      event: 'shifts.denied',
      actorId: context.user.id,
    });
    throw new HttpError('Insufficient permissions', 403);
  }
  if (
    input &&
    (!Number.isFinite(input.startsAt.getTime()) ||
      !Number.isFinite(input.endsAt.getTime()) ||
      input.startsAt >= input.endsAt)
  )
    throw new HttpError('Invalid shift timestamps', 400);
  return usersRepository
    .transaction(async (tx) => {
      const actor = await tx.user.findUnique({
        where: { id: context.user.id },
        select: {
          isActive: true,
          role: { select: { name: true } },
          tokenVersion: true,
        },
      });
      if (!actor?.isActive || actor.role.name !== 'HR')
        throw new HttpError('Insufficient permissions', 403);
      const existing = id ? await tx.shift.findUnique({ where: { id } }) : null;
      if (id && !existing) throw new HttpError('Shift not found', 404);
      const assignment =
        existing || (input && 'employeeId' in input ? input : null);
      if (!assignment) throw new HttpError('Invalid request', 400);
      await tx.$queryRaw`SELECT id FROM users WHERE id = ${assignment.employeeId} FOR UPDATE`;
      if (cancel && existing) {
        if (existing.cancelledAt)
          return tx.shift.findUniqueOrThrow({
            where: { id },
            select: shiftSelect,
          });
        await editable(tx, existing);
        return tx.shift.update({
          where: { id },
          data: { cancelledAt: new Date() },
          select: shiftSelect,
        });
      }
      if (existing?.cancelledAt)
        throw new HttpError('Cancelled shifts cannot be edited', 409);
      if (!input) throw new HttpError('Invalid shift input', 400);
      if (existing) await editable(tx, existing);
      await tx.$queryRaw`SELECT id FROM stations WHERE id = ${assignment.stationId} FOR SHARE`;
      const employee = await tx.user.findUnique({
        where: { id: assignment.employeeId },
        select: {
          isActive: true,
          stationId: true,
          role: { select: { name: true } },
        },
      });
      const station = await tx.station.findUnique({
        where: { id: assignment.stationId },
        select: { isActive: true },
      });
      if (
        !employee?.isActive ||
        employee.role.name !== 'EMPLOYEE' ||
        employee.stationId !== assignment.stationId ||
        !station?.isActive
      )
        throw new HttpError(
          'An active Employee at the active assigned station is required',
          409,
        );
      const now = new Date();
      if (input.startsAt <= now || (existing && existing.startsAt <= now))
        throw new HttpError(
          'Only future shifts may be created or modified',
          409,
        );
      const conflict = await tx.shift.findFirst({
        where: {
          employeeId: assignment.employeeId,
          cancelledAt: null,
          ...(id ? { id: { not: id } } : {}),
          startsAt: { lt: input.endsAt },
          endsAt: { gt: input.startsAt },
        },
        select: { id: true, startsAt: true, endsAt: true, stationId: true },
      });
      if (conflict)
        throw new HttpError(
          `Employee has an overlapping shift #${conflict.id} (${conflict.startsAt?.toISOString()} to ${conflict.endsAt?.toISOString()}, station #${conflict.stationId})`,
          409,
        );
      return existing
        ? tx.shift.update({
            where: { id },
            data: { startsAt: input.startsAt, endsAt: input.endsAt },
            select: shiftSelect,
          })
        : tx.shift.create({
            data: {
              employeeId: assignment.employeeId,
              stationId: assignment.stationId,
              startsAt: input.startsAt,
              endsAt: input.endsAt,
            },
            select: shiftSelect,
          });
    })
    .then((result) =>
      logCommitted(
        result,
        cancel ? 'shifts.cancel' : id ? 'shifts.update' : 'shifts.create',
        {
          shiftId: result.id,
          actorId: context.user.id,
          stationId: result.stationId,
          employeeId: result.employeeId,
        },
      ),
    )
    .catch((error) => {
      if (error instanceof HttpError && error.statusCode === 409)
        logger.warn('Scheduling conflict', {
          event: 'shifts.conflict',
          actorId: context.user.id,
          shiftId: id,
        });
      throw error;
    });
}
