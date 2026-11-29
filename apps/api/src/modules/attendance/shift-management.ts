import { z } from 'zod';
import { HttpError } from '../../types/http-error.js';
import { timestamp } from '../../utils/query.validation.js';
import { usersRepository } from '../users/users.repository.js';
import type { AuthContext } from '../auth/auth.types.js';
import { shiftSelect } from './attendance.types.js';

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
  input: z.infer<typeof createShiftSchema> | z.infer<typeof updateShiftSchema>,
  id?: number,
) {
  if (
    context.user.role !== 'HR' ||
    !context.permissions.includes('shifts.manage')
  )
    throw new HttpError('Insufficient permissions', 403);
  return usersRepository.transaction(async (tx) => {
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
    const assignment = existing || ('employeeId' in input ? input : null);
    if (!assignment) throw new HttpError('Invalid request', 400);
    await tx.$queryRaw`SELECT id FROM users WHERE id = ${assignment.employeeId} FOR UPDATE`;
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
      throw new HttpError('Only future shifts may be created or modified', 409);
    if (
      await tx.shift.findFirst({
        where: {
          employeeId: assignment.employeeId,
          ...(id ? { id: { not: id } } : {}),
          startsAt: { lt: input.endsAt },
          endsAt: { gt: input.startsAt },
        },
        select: { id: true },
      })
    )
      throw new HttpError('Employee has an overlapping shift', 409);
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
  });
}
