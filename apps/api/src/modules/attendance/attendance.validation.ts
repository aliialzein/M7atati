import { Temporal } from '@js-temporal/polyfill';
import { z } from 'zod';
import {
  positiveInteger,
  pageQuery,
  limitQuery,
  directorySearch,
  timestamp,
  historicalFrom,
  calendarDate,
  calendarBoundary,
  historicalTo,
  validateHistoricalRange,
} from '../../utils/query.validation.js';

export { historicalReportRange } from '../../utils/query.validation.js';
export const scheduleStationsSchema = z
  .object({
    search: directorySearch.optional(),
    page: pageQuery,
    limit: limitQuery,
    isActive: z.enum(['true', 'false']).optional(),
  })
  .strict();
export type ScheduleStationsInput = z.infer<typeof scheduleStationsSchema>;

const workRecordsQuery = z
  .object({
    page: pageQuery,
    limit: limitQuery,
    stationId: positiveInteger.optional(),
    employeeId: positiveInteger.optional(),
    from: timestamp.optional(),
    to: timestamp.optional(),
  })
  .strict();

function validRange(value: { from?: Date; to?: Date }) {
  return !value.from || !value.to || value.from < value.to;
}

export const listWorkRecordsSchema = workRecordsQuery
  .extend({
    from: z
      .union([calendarDate.transform((v) => calendarBoundary(v)), timestamp])
      .optional(),
    to: z
      .union([
        calendarDate.transform((v) => calendarBoundary(v, true)),
        timestamp,
      ])
      .optional(),
    status: z.enum(['active', 'cancelled', 'all']).optional(),
  })
  .refine(validRange);
const historicalWorkRecordsQuery = workRecordsQuery.extend({
  from: historicalFrom.optional(),
  to: historicalTo.optional(),
});
export const historicalAttendanceSchema =
  historicalWorkRecordsQuery.superRefine(validateHistoricalRange);
export const managerAttendanceSchema = historicalWorkRecordsQuery
  .omit({ stationId: true })
  .superRefine(validateHistoricalRange);
export const attendanceExportSchema = historicalWorkRecordsQuery
  .omit({ stationId: true, page: true, limit: true })
  .extend({ format: z.enum(['csv', 'pdf']) })
  .superRefine(validateHistoricalRange);

export type ListWorkRecordsInput = z.infer<typeof listWorkRecordsSchema>;
export type ManagerAttendanceInput = z.infer<typeof managerAttendanceSchema>;
export type AttendanceExportInput = z.infer<typeof attendanceExportSchema>;

export const SHIFT_TIMEZONE = 'Asia/Beirut';

export const employeeShiftsSchema = z
  .object({
    weekStart: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/)
      .refine((value) => {
        try {
          const date = Temporal.PlainDate.from(value, { overflow: 'reject' });
          return date.year >= 1 && date.dayOfWeek === 1;
        } catch {
          return false;
        }
      }),
    page: pageQuery,
    limit: limitQuery,
  })
  .strict();

export function shiftWeekBounds(weekStart: string) {
  const monday = Temporal.PlainDate.from(weekStart);
  const nextMonday = monday.add({ weeks: 1 });
  // Convert local calendar midnights independently; a DST week is not 168 hours.
  const midnight = (date: Temporal.PlainDate) =>
    new Date(
      date.toZonedDateTime({
        timeZone: SHIFT_TIMEZONE,
        plainTime: '00:00',
      }).epochMilliseconds,
    );
  return { from: midnight(monday), to: midnight(nextMonday) };
}

export type EmployeeShiftsInput = z.infer<typeof employeeShiftsSchema>;

export const employeeCheckInSchema = z
  .object({
    requestId: z
      .string()
      .uuid()
      .transform((value) => value.toLowerCase()),
  })
  .strict();
export const emptyAttendanceInput = z.object({}).strict();

// Shift mutation validation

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
