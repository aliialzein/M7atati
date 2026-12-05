import {
  calendarBoundary,
  businessToday,
  assertHistoricalRange,
} from '../../src/utils/query.validation.js';
import {
  historicalAttendanceSchema,
  managerAttendanceSchema,
  attendanceExportSchema,
  listWorkRecordsSchema,
} from '../../src/modules/attendance/attendance.validation.js';
import { stationAnalyticsSchema } from '../../src/modules/analytics/analytics.validation.js';
import { listOrdersSchema } from '../../src/modules/orders/orders.validation.js';
import {
  historySchema,
  sellingPriceSchema,
} from '../../src/modules/fuel-prices/fuel-prices.validation.js';
beforeEach(() => {
  jest.useFakeTimers();
  jest.setSystemTime(new Date('2026-11-28T22:30:00Z'));
});
afterEach(() => jest.useRealTimers());
it.each([
  [{ from: '2026-11-20', to: '2026-11-21' }, true],
  [{ from: '2026-11-20', to: '2026-11-20' }, true],
  [{ from: '2026-11-20', to: '2026-11-29' }, true],
  [{ from: '2026-11-29', to: '2026-11-29' }, true],
  [{ from: '2026-11-21', to: '2026-11-20' }, false],
  [{ from: '2026-11-20', to: '2026-11-30' }, false],
  [{ from: '2026-11-30' }, false],
  [{ to: '2026-11-30' }, false],
  [{ from: '2026-11-30', to: '2026-12-01' }, false],
  [{ from: '11/20/2026' }, false],
  [{ from: '2026-02-30' }, false],
  [{ from: '2025-02-29' }, false],
  [{ from: '2024-02-29', to: '2024-02-29' }, true],
  [{ from: '' }, false],
  [{ to: '' }, false],
  [{}, true],
  [{ from: '2026-11-29' }, true],
  [{ to: '2026-11-29' }, true],
])('validates all historical schemas and exports %j', (input, valid) => {
  for (const schema of [
    historicalAttendanceSchema,
    managerAttendanceSchema,
    stationAnalyticsSchema,
    listOrdersSchema,
    historySchema,
  ])
    expect(schema.safeParse(input).success).toBe(valid);
  for (const format of ['csv', 'pdf'])
    expect(attendanceExportSchema.safeParse({ ...input, format }).success).toBe(
      valid,
    );
});
it.each([
  ['2026-03-29', 23],
  ['2026-10-24', 25],
])('handles DST day %s', (date, hours) => {
  expect(
    (calendarBoundary(date, true).getTime() -
      calendarBoundary(date).getTime()) /
      3600000,
  ).toBe(hours);
});
it('normalizes same-day Beirut bounds and guards internal callers', () => {
  const input = stationAnalyticsSchema.parse({
    from: '2026-11-29',
    to: '2026-11-29',
  });
  expect(input.from?.toISOString()).toBe('2026-11-28T22:00:00.000Z');
  expect(input.to?.toISOString()).toBe('2026-11-29T22:00:00.000Z');
  expect(() => assertHistoricalRange(input)).not.toThrow();
  expect(() => assertHistoricalRange({ from: new Date('invalid') })).toThrow();
  expect(businessToday(new Date('2026-11-28T21:59:59Z')).toString()).toBe(
    '2026-11-28',
  );
});
it('preserves future shifts and tariffs, rejects empty required tariff date', () => {
  expect(
    listWorkRecordsSchema.safeParse({
      from: '2030-01-01T00:00:00Z',
      to: '2030-01-02T00:00:00Z',
    }).success,
  ).toBe(true);
  const price = {
    fuelTypeId: 1,
    currency: 'USD',
    unitPrice: '1',
    effectiveAt: '2030-01-01T00:00:00Z',
  };
  expect(sellingPriceSchema.safeParse(price).success).toBe(true);
  expect(
    sellingPriceSchema.safeParse({ ...price, effectiveAt: '' }).success,
  ).toBe(false);
});
