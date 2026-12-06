import {
  assertHistoricalRange,
  businessToday,
  calendarBoundary,
} from '../../utils/query.validation.js';
import type { UserProfile } from '../auth/auth.types.js';
import {
  requireReportingStation,
  requireManagedStation,
} from '../../utils/accessScope.js';
import { orderStatuses } from '../orders/orders.types.js';
import { analyticsRepository } from './analytics.repository.js';
import type { StationAnalyticsInput } from './analytics.validation.js';
import { logger } from '../../utils/logger.js';

export const analyticsService = {
  async station(
    actor: UserProfile,
    stationId: number,
    input: StationAnalyticsInput,
  ) {
    assertHistoricalRange(input);
    return analyticsRepository.transaction(async (tx) => {
      // Ownership, attendance and order counts use the same database snapshot.
      await requireReportingStation(actor, stationId, tx);
      const attendance = await analyticsRepository.attendance(
        stationId,
        input,
        tx,
      );
      const groups = await analyticsRepository.orders(stationId, input, tx);
      // Preserve any legacy string statuses in the counts rather than dropping
      // those orders. Known statuses always appear, including on empty stations.
      const countsByStatus: Record<string, number> = Object.fromEntries([
        ...orderStatuses.map((status) => [status, 0] as const),
        ...groups.map((group) => [group.status, group._count._all] as const),
      ]);
      return {
        stationId,
        attendance,
        orders: {
          dataSource: 'database' as const,
          totalOrders: groups.reduce(
            (total, group) => total + group._count._all,
            0,
          ),
          countsByStatus,
        },
      };
    });
  },
};

// Manager operational dashboard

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
      ] = await analyticsRepository.dashboardSnapshot(
        stationId,
        from,
        to,
        now,
        tx,
      );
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
