import { listUsersSchema } from '../../src/modules/users/users.validation.js';
import { listStationsSchema } from '../../src/modules/stations/stations.validation.js';
import { listOrdersSchema } from '../../src/modules/orders/orders.validation.js';
import { historySchema } from '../../src/modules/fuel-prices/fuel-prices.validation.js';
import {
  historicalAttendanceSchema,
  scheduleStationsSchema,
} from '../../src/modules/attendance/attendance.validation.js';

const schemas = [
  ['users', listUsersSchema],
  ['stations', listStationsSchema],
  ['orders', listOrdersSchema],
  ['reference history', historySchema],
  ['attendance history', historicalAttendanceSchema],
  ['schedule stations', scheduleStationsSchema],
] as const;

it.each(schemas)('%s retains numeric pagination defaults', (_name, schema) => {
  expect(schema.parse({})).toMatchObject({ page: 1, limit: 20 });
});

it('parses explicit query strings without changing bounds or adding optional filters', () => {
  for (const [, schema] of schemas) {
    const result = schema.parse({ page: '2', limit: '100' });
    expect(result).toMatchObject({ page: 2, limit: 100 });
    expect(result).not.toHaveProperty('from');
    expect(result).not.toHaveProperty('to');
  }
});

it('rejects invalid pagination instead of replacing supplied values with defaults', () => {
  for (const [, schema] of schemas) {
    for (const page of ['', '0', '-1', '01', '1.5', '1000001', ['1'], 1])
      expect(schema.safeParse({ page }).success).toBe(false);
    expect(schema.safeParse({ limit: '101' }).success).toBe(false);
    expect(schema.safeParse({ unexpected: 'field' }).success).toBe(false);
  }
});
