import { logCommitted } from '../../utils/log-operation.js';
import { z } from 'zod';
import { HttpError } from '../../types/http-error.js';
import { timestamp } from '../../utils/query.validation.js';
import { usersRepository } from '../users/users.repository.js';
import type { AuthContext } from '../auth/auth.types.js';
import { shiftSelect } from './attendance.types.js';
import { logger } from '../../utils/logger.js';
import type { Prisma } from '../../generated/prisma/client.js';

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

const times = { startsAt: timestamp, endsAt: timestamp };
const range = (v: { startsAt: Date; endsAt: Date }) => v.endsAt > v.startsAt;
export const createShiftSchema = z
  .object({
    employeeId: z.number().int().positive().max(2147483647),
    stationId: z.number().int().positive().max(2147483647),
    ...times,
  })
  .strict()
  .refine(range);
export const updateShiftSchema = z.object(times).strict().refine(range);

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
