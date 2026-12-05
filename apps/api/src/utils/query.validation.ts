import { z } from 'zod';
import { Temporal } from '@js-temporal/polyfill';
import { HttpError } from '../types/http-error.js';
export const businessToday = (now = new Date()) =>
  Temporal.Instant.fromEpochMilliseconds(now.getTime())
    .toZonedDateTimeISO('Asia/Beirut')
    .toPlainDate();
export const calendarDate = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .refine((value) => {
    try {
      return Temporal.PlainDate.from(value, { overflow: 'reject' }).year >= 1;
    } catch {
      return false;
    }
  }, 'Please enter a valid date.');
export const historicalDate = calendarDate.refine(
  (value) => value <= businessToday().toString(),
  'Date cannot be in the future (Asia/Beirut).',
);
// Resolve each local day independently: DST days can contain 23 or 25 hours.
export function calendarBoundary(value: string, end = false) {
  const date = Temporal.PlainDate.from(value, { overflow: 'reject' });
  return new Date(
    (end ? date.add({ days: 1 }) : date).toZonedDateTime('Asia/Beirut')
      .epochMilliseconds,
  );
}

export const positiveInteger = z
  .string()
  .regex(/^[1-9]\d*$/)
  .transform(Number)
  .refine((value) => Number.isSafeInteger(value) && value <= 2147483647);

// Default the input before parsing so pagination has the same numeric output
// with both the existing development install and patched Zod 4.
export const pageQuery = z
  .string()
  .default('1')
  .pipe(positiveInteger.refine((value) => value <= 1000000));
export const limitQuery = z
  .string()
  .default('20')
  .pipe(positiveInteger.refine((value) => value <= 100));

// All-numeric directory searches are exact IDs, never partial names/addresses.
export const directorySearch = z
  .string()
  .trim()
  .min(1)
  .max(128)
  .refine(
    (value) => !/^\d+$/.test(value) || positiveInteger.safeParse(value).success,
    'Enter a valid positive database ID.',
  );

// Require an explicit offset and at most millisecond precision, matching storage
// and JS Date. Never infer the server's local timezone.
export const timestamp = z
  .string()
  .datetime({ offset: true })
  .regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?(Z|[+-]\d{2}:\d{2})$/)
  .refine((value) => Number.isFinite(Date.parse(value)))
  .transform((value) => new Date(value));

// Calendar end dates are inclusive. Offset timestamps retain their existing
// exact half-open contract. Validate calendar dates before normalizing bounds.
export const historicalFrom = z.union([
  historicalDate.transform((value) => calendarBoundary(value)),
  timestamp,
]);
export const historicalTo = z.union([
  historicalDate.transform((value) => calendarBoundary(value, true)),
  timestamp,
]);
export function historicalReportRange(
  value: { from?: Date; to?: Date },
  now = new Date(),
) {
  const end = calendarBoundary(businessToday(now).toString(), true).getTime();
  return (
    (!value.from ||
      (Number.isFinite(value.from.getTime()) && value.from <= now)) &&
    (!value.to ||
      (Number.isFinite(value.to.getTime()) &&
        (value.to <= now || value.to.getTime() === end)))
  );
}
export function validateHistoricalRange(
  value: { from?: Date; to?: Date },
  ctx: z.RefinementCtx,
) {
  if (value.from && value.to && value.from >= value.to)
    ctx.addIssue({
      code: 'custom',
      path: ['to'],
      message: 'End must follow start for exact timestamp bounds.',
    });
  if (!historicalReportRange(value))
    ctx.addIssue({
      code: 'custom',
      message: 'Historical dates cannot be in the future (Asia/Beirut).',
    });
}
export function assertHistoricalRange(value: { from?: Date; to?: Date }) {
  if (
    !historicalReportRange(value) ||
    (value.from && value.to && value.from >= value.to)
  )
    throw new HttpError('Invalid historical date range (Asia/Beirut)', 400);
}
