import { stationAnalyticsSchema } from '../../src/modules/analytics/analytics.validation.js';
beforeEach(() => {
  jest.useFakeTimers();
  jest.setSystemTime(new Date('2026-11-28T10:00:00Z'));
});
afterEach(() => jest.useRealTimers());
it.each([
  { from: '2026-11-27T00:00:00Z', to: '2026-11-28T08:00:00Z' },
  { from: '2026-11-27T22:00:00Z', to: '2026-11-28T22:00:00Z' },
])('accepts historical/today exclusive calendar bound %j', (input) =>
  expect(stationAnalyticsSchema.safeParse(input).success).toBe(true),
);
it.each([
  { from: '2030-01-01T00:00:00Z' },
  { to: '2030-01-01T00:00:00Z' },
  { to: '2026-11-28T10:00:01Z' },
  { from: '2026-11-28T08:00:00Z', to: '2026-11-27T08:00:00Z' },
])('rejects future/reversed analytics %j', (input) =>
  expect(stationAnalyticsSchema.safeParse(input).success).toBe(false),
);
