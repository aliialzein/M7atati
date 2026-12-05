import { analyticsRepository } from './analytics.repository.js';
import { requireManagedStation } from '../../utils/accessScope.js';
import type { UserProfile } from '../auth/auth.types.js';
import type { Prisma } from '../../generated/prisma/client.js';
import {
  businessToday,
  calendarBoundary,
} from '../../utils/query.validation.js';
import { shiftSelect } from '../attendance/attendance.types.js';
import { logger } from '../../utils/logger.js';

const preview = {
  id: true,
  status: true,
  assignedEmployeeId: true,
  createdAt: true,
  currency: true,
  orderedAmountMinor: true,
  orderedVolume: true,
  fuelType: { select: { id: true, name: true } },
} satisfies Prisma.FuelOrderSelect;
const confirmed = {
  status: { in: ['PAID', 'CONFIRMED'] },
  confirmedAt: { not: null },
};
export async function operationalDashboard(
  actor: UserProfile,
  stationId: number,
  now = new Date(),
) {
  try {
    return await analyticsRepository.transaction(async (tx) => {
      const station = await requireManagedStation(actor, stationId, tx);
      const today = businessToday(now).toString(),
        from = calendarBoundary(today),
        to = calendarBoundary(today, true);
      const day = { gte: from, lt: to };
      const paid = { payments: { some: confirmed } };
      const pending = { stationId, status: 'PENDING', ...paid };
      const [
        received,
        statuses,
        eligible,
        unassigned,
        assigned,
        employees,
        scheduled,
        checkedIn,
        checkedOut,
        working,
        payments,
        completedValue,
        fuel,
        dispensed,
        pendingOrders,
        inProgress,
        recentCompleted,
        upcoming,
        workforce,
        activity,
        pumps,
        tanks,
        fuelTypes,
      ] = await Promise.all([
        tx.fuelOrder.count({ where: { stationId, createdAt: day } }),
        tx.fuelOrder.groupBy({
          by: ['status'],
          where: { stationId },
          _count: { _all: true },
        }),
        tx.fuelOrder.count({ where: pending }),
        tx.fuelOrder.count({ where: { ...pending, assignedEmployeeId: null } }),
        tx.fuelOrder.count({
          where: { ...pending, assignedEmployeeId: { not: null } },
        }),
        tx.user.count({
          where: { stationId, isActive: true, role: { name: 'EMPLOYEE' } },
        }),
        tx.shift.groupBy({
          by: ['employeeId'],
          where: {
            stationId,
            cancelledAt: null,
            startsAt: { lt: to },
            endsAt: { gt: from },
          },
        }),
        tx.attendanceRecord.groupBy({
          by: ['employeeId'],
          where: { stationId, clockOutAt: null },
        }),
        tx.attendanceRecord.groupBy({
          by: ['employeeId'],
          where: {
            stationId,
            clockOutAt: day,
            employee: { attendance: { none: { clockOutAt: null } } },
          },
        }),
        tx.fuelOrder.groupBy({
          by: ['assignedEmployeeId'],
          where: {
            stationId,
            status: { in: ['PENDING', 'IN_PROGRESS'] },
            assignedEmployeeId: { not: null },
            ...paid,
          },
        }),
        tx.$queryRaw<
          {
            currency: string;
            method: string;
            totalMinor: string;
            count: number;
          }[]
        >`SELECT p.currency,p.method,SUM(p.captured_minor)::text AS "totalMinor",count(*)::int AS count FROM payments p JOIN orders o ON o.id=p.order_id WHERE o.station_id=${stationId} AND p.status IN ('PAID','CONFIRMED') AND p.confirmed_at>=${from} AND p.confirmed_at<${to} GROUP BY p.currency,p.method ORDER BY p.currency,p.method`,
        tx.$queryRaw<
          { currency: string; totalMinor: string }[]
        >`SELECT currency,SUM(final_minor)::text AS "totalMinor" FROM orders WHERE station_id=${stationId} AND status='COMPLETED' AND completed_at>=${from} AND completed_at<${to} GROUP BY currency ORDER BY currency`,
        tx.fuelOrder.groupBy({
          by: ['fuelTypeId'],
          where: { stationId, createdAt: day },
          _count: { _all: true },
          _sum: { orderedVolume: true },
        }),
        tx.fuelOrder.groupBy({
          by: ['fuelTypeId'],
          where: { stationId, status: 'COMPLETED', completedAt: day },
          _sum: { dispensedVolume: true },
        }),
        tx.fuelOrder.findMany({
          where: { ...pending, assignedEmployeeId: null },
          select: preview,
          take: 5,
          orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        }),
        tx.fuelOrder.findMany({
          where: { stationId, status: 'IN_PROGRESS' },
          select: preview,
          take: 5,
          orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        }),
        tx.fuelOrder.findMany({
          where: { stationId, status: 'COMPLETED' },
          select: { ...preview, completedAt: true },
          take: 5,
          orderBy: [{ completedAt: 'desc' }, { id: 'desc' }],
        }),
        tx.shift.findMany({
          where: { stationId, cancelledAt: null, startsAt: { gt: now } },
          select: shiftSelect,
          take: 5,
          orderBy: [{ startsAt: 'asc' }, { id: 'asc' }],
        }),
        tx.shift.findMany({
          where: {
            stationId,
            cancelledAt: null,
            startsAt: { lt: to },
            endsAt: { gt: from },
          },
          select: shiftSelect,
          take: 20,
          orderBy: [{ startsAt: 'asc' }, { id: 'asc' }],
        }),
        tx.orderEvent.findMany({
          where: { order: { stationId } },
          select: {
            id: true,
            orderId: true,
            fromStatus: true,
            toStatus: true,
            createdAt: true,
          },
          take: 8,
          orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        }),
        tx.pump.count({ where: { stationId } }),
        tx.tank.count({ where: { stationId } }),
        tx.fuelType.findMany({ select: { id: true, name: true } }),
      ]);
      const counts = Object.fromEntries(
        statuses.map((s) => [s.status, s._count._all]),
      );
      return {
        station,
        generatedAt: now.toISOString(),
        timezone: 'Asia/Beirut',
        today,
        from,
        to,
        orders: {
          receivedToday: received,
          awaitingPayment: counts.AWAITING_PAYMENT ?? 0,
          eligiblePending: eligible,
          unassigned,
          assignedPending: assigned,
          inProgress: counts.IN_PROGRESS ?? 0,
          completed: counts.COMPLETED ?? 0,
          cancelled: counts.CANCELLED ?? 0,
        },
        workforce: {
          activeEmployees: employees,
          scheduledToday: scheduled.length,
          checkedIn: checkedIn.length,
          checkedOutToday: checkedOut.length,
          assignedToOrders: working.length,
        },
        financial: {
          confirmedToday: payments,
          completedValueToday: completedValue,
        },
        fuel: {
          requestedToday: fuel.map((f) => ({
            ...f,
            fuelTypeName:
              fuelTypes.find((t) => t.id === f.fuelTypeId)?.name ??
              `#${f.fuelTypeId}`,
          })),
          recordedDispensedToday: dispensed.map((f) => ({
            ...f,
            fuelTypeName:
              fuelTypes.find((t) => t.id === f.fuelTypeId)?.name ??
              `#${f.fuelTypeId}`,
          })),
        },
        hardware: { pumps, tanks, liveMeasurements: null },
        pendingOrders,
        inProgress,
        recentCompleted,
        upcomingShifts: upcoming,
        todayShifts: workforce.map((s) => ({
          ...s,
          checkedIn: checkedIn.some((a) => a.employeeId === s.employeeId),
        })),
        activity,
      };
    });
  } catch (error) {
    logger.warn('Operational dashboard retrieval failed', {
      event: 'dashboard.read.failed',
      stationId,
      actorId: actor.id,
    });
    throw error;
  }
}
