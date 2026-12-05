import { logger } from '../../utils/logger.js';
import type { Prisma } from '../../generated/prisma/client.js';

import { prisma } from '../../database/prisma.js';
import { HttpError } from '../../types/http-error.js';
import type { ListUsersInput } from './users.validation.js';
import type { UserRecord } from './users.types.js';
import { orderStatus } from '../orders/orders.types.js';

const userSelect = {
  id: true,
  name: true,
  email: true,
  stationId: true,
  isActive: true,
  createdAt: true,
  updatedAt: true,
  role: { select: { name: true } },
} satisfies Prisma.UserSelect;

function hasCode(error: unknown, code: string): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    error.code === code
  );
}

export const usersRepository = {
  async lockUser(id: number, tx: Prisma.TransactionClient) {
    // Employee claims/completions lock this same row before checking eligibility.
    await tx.$queryRaw`SELECT id FROM users WHERE id = ${id} FOR UPDATE`;
  },
  async hasOpenAttendance(employeeId: number, tx: Prisma.TransactionClient) {
    return (
      (await tx.attendanceRecord.findFirst({
        // Include historical/mismatched stations: checkout requires EMPLOYEE
        // regardless of where the open record was originally recorded.
        where: { employeeId, clockOutAt: null },
        select: { id: true },
      })) !== null
    );
  },
  async hasActiveClaimedOrder(
    employeeId: number,
    tx: Prisma.TransactionClient,
  ) {
    return (
      (await tx.fuelOrder.findFirst({
        // Do not limit this check to the current station: legacy mismatches need review.
        where: {
          assignedEmployeeId: employeeId,
          status: orderStatus.IN_PROGRESS,
        },
        select: { id: true },
      })) !== null
    );
  },
  async transaction<T>(
    work: (tx: Prisma.TransactionClient) => Promise<T>,
  ): Promise<T> {
    for (let attempt = 0; ; attempt++) {
      try {
        return await prisma.$transaction(work, {
          isolationLevel: 'Serializable',
        });
      } catch (error) {
        if (hasCode(error, 'P2034')) {
          if (attempt < 2) {
            logger.debug('Retrying database transaction', {
              event: 'database.transaction.retry',
              attempt: attempt + 1,
            });
            continue;
          }
          throw new HttpError('Concurrent update; retry request', 409, {
            cause: error,
          });
        }
        if (hasCode(error, 'P2002'))
          throw new HttpError('Email already registered', 409, {
            cause: error,
          });
        if (hasCode(error, 'P2003') || hasCode(error, 'P2025')) {
          throw new HttpError('Related record changed; retry request', 409, {
            cause: error,
          });
        }
        throw error;
      }
    }
  },
  async list(
    where: Prisma.UserWhereInput,
    input: ListUsersInput,
    tx: Prisma.TransactionClient,
  ) {
    const [users, total] = await Promise.all([
      tx.user.findMany({
        where,
        select: userSelect,
        skip: (input.page - 1) * input.limit,
        take: input.limit,
        orderBy: { id: 'asc' },
      }),
      tx.user.count({ where }),
    ]);
    return { users, total };
  },
  findUser(
    id: number,
    scope: Prisma.UserWhereInput,
    tx: Prisma.TransactionClient,
  ): Promise<UserRecord | null> {
    return tx.user.findFirst({
      where: { AND: [scope, { id }] },
      select: userSelect,
    });
  },
  findStation(where: Prisma.StationWhereInput, tx: Prisma.TransactionClient) {
    return tx.station.findFirst({ where, select: { id: true } });
  },
  findRole(name: string, tx: Prisma.TransactionClient) {
    return tx.role.findUnique({ where: { name }, select: { id: true } });
  },
  countActiveAdmins(tx: Prisma.TransactionClient) {
    return tx.user.count({
      where: { isActive: true, role: { name: 'ADMIN' } },
    });
  },
  countAdmins(tx: Prisma.TransactionClient) {
    return tx.user.count({ where: { role: { name: 'ADMIN' } } });
  },
  countManagedStations(userId: number, tx: Prisma.TransactionClient) {
    return tx.station.count({ where: { managerId: userId } });
  },
  async hasTransferConflict(
    employeeId: number,
    stationId: number,
    at: Date,
    tx: Prisma.TransactionClient,
  ) {
    const [attendance, shift] = await Promise.all([
      tx.attendanceRecord.findFirst({
        where: { employeeId, stationId, clockOutAt: null },
        select: { id: true },
      }),
      tx.shift.findFirst({
        where: { employeeId, stationId, cancelledAt: null, endsAt: { gt: at } },
        select: { id: true },
      }),
    ]);
    if (shift) {
      logger.warn('Transfer blocked by schedule', {
        event: 'shifts.transfer_conflict',
        employeeId,
        stationId,
        shiftId: shift.id,
      });
      throw new HttpError(
        `Employee has ongoing or future shift #${shift.id} at station #${stationId}; resolve it before changing assignment or active status`,
        409,
      );
    }
    return attendance !== null;
  },
  create(
    input: {
      name: string;
      email: string;
      passwordHash: string;
      roleId: number;
      stationId: number | null;
    },
    tx: Prisma.TransactionClient,
  ) {
    return tx.user.create({ data: input, select: userSelect });
  },
  update(
    id: number,
    data: {
      name?: string;
      roleId?: number;
      stationId?: number | null;
      isActive?: boolean;
      tokenVersion?: Prisma.IntFieldUpdateOperationsInput;
    },
    tx: Prisma.TransactionClient,
  ): Promise<UserRecord> {
    return tx.user.update({ where: { id }, data, select: userSelect });
  },
  revokeSessions(userId: number, tx: Prisma.TransactionClient) {
    return tx.refreshSession.updateMany({
      where: { userId, revokedAt: null },
      data: { revokedAt: new Date() },
    });
  },
};
