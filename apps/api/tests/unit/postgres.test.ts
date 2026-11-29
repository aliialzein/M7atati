import { utcDatabaseUrl } from '../../src/database/postgres.js';
import { shiftWeekBounds } from '../../src/modules/attendance/attendance.validation.js';
import { PrismaPg } from '@prisma/adapter-pg';
import '../../src/database/prisma.js';

jest.mock('@prisma/adapter-pg', () => ({ PrismaPg: jest.fn() }));
jest.mock('../../src/generated/prisma/client.js', () => ({
  PrismaClient: jest.fn(),
}));
jest.mock('../../src/config/env.js', () => ({
  env: { databaseUrl: 'postgresql://fixture:fixture@localhost:5432/test' },
}));

describe('Prisma PostgreSQL UTC startup', () => {
  it('uses the UTC startup URL in the production adapter initialization', () => {
    const config = jest.mocked(PrismaPg).mock.calls[0][0] as {
      connectionString: string;
    };
    expect(new URL(config.connectionString).searchParams.get('options')).toBe(
      '-c search_path=public -c timezone=UTC',
    );
  });
  it.each([
    'postgresql://fixture:fixture@localhost:5432/test',
    'postgresql://fixture:fixture@localhost:5432/test?options=-c%20timezone%3DAsia%2FBeirut',
    'postgresql://fixture:fixture@localhost:5432/test?options=-c%20statement_timeout%3D5000&sslmode=disable',
  ])(
    'sets UTC last without discarding existing connection settings (%#)',
    (input) => {
      const original = new URL(input);
      const result = new URL(utcDatabaseUrl(input));
      expect(result.searchParams.get('options')).toBe(
        `${original.searchParams.get('options') ? `${original.searchParams.get('options')} ` : ''}-c timezone=UTC`,
      );
      result.searchParams.delete('options');
      original.searchParams.delete('options');
      expect(result.toString()).toBe(original.toString());
    },
  );
});

describe('UTC storage preserves Beirut calendar week boundaries', () => {
  it.each([
    ['2026-01-12', '2026-01-11T22:00:00.000Z', '2026-01-18T22:00:00.000Z', 168],
    ['2026-06-15', '2026-06-14T21:00:00.000Z', '2026-06-21T21:00:00.000Z', 168],
    ['2026-03-23', '2026-03-22T22:00:00.000Z', '2026-03-29T21:00:00.000Z', 167],
    ['2026-10-19', '2026-10-18T21:00:00.000Z', '2026-10-25T22:00:00.000Z', 169],
  ])(
    'uses local calendar midnights for %s',
    (monday, fromIso, toIso, hours) => {
      const { from, to } = shiftWeekBounds(String(monday));
      expect(from.toISOString()).toBe(fromIso);
      expect(to.toISOString()).toBe(toIso);
      expect((to.getTime() - from.getTime()) / 3600000).toBe(hours);
    },
  );
});
