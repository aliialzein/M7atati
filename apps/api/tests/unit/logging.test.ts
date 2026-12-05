import { fetchOilApi } from '../../src/modules/fuel-prices/oilapi.provider.js';
import { Writable } from 'node:stream';
import winston from 'winston';
import { createLogger } from '../../src/utils/logger.js';
import { loggingConfig } from '../../src/config/logging.js';
import { safeMetadata, safeError } from '../../src/utils/log-sanitizer.js';
import { requestContext } from '../../src/utils/request-context.js';
import Stripe from 'stripe';

it('preserves safe Stripe failure classification and denied-egress cause without provider payloads', () => {
  const error = new Stripe.errors.StripeConnectionError({
    message: 'secret provider URL',
    detail: Object.assign(new Error('private address'), { code: 'EACCES' }),
  });
  const result = safeError(error);
  expect(result).toMatchObject({
    providerErrorType: 'StripeConnectionError',
    network: { errorCode: 'EACCES' },
  });
  expect(JSON.stringify(result)).not.toMatch(/secret|private address/);
});

it('selects environment defaults, validates verbosity and supports overrides', () => {
  expect(loggingConfig({ NODE_ENV: 'production' })).toEqual({
    level: 'info',
    silent: false,
    json: true,
  });
  expect(loggingConfig({ NODE_ENV: 'development' }).level).toBe('debug');
  expect(loggingConfig({ NODE_ENV: 'test' }).silent).toBe(true);
  expect(loggingConfig({ NODE_ENV: 'test', LOG_LEVEL: 'debug' })).toMatchObject(
    { level: 'debug', silent: false },
  );
  expect(() => loggingConfig({ LOG_LEVEL: 'secret-value' })).toThrow(
    'LOG_LEVEL',
  );
});
it('writes structured timestamps, correlation and safe errors without leaking secrets', async () => {
  const lines: string[] = [];
  const stream = new Writable({
    write(chunk, _encoding, done) {
      lines.push(String(chunk));
      done();
    },
  });
  const instance = createLogger({ level: 'debug', silent: false, json: true });
  instance.clear().add(new winston.transports.Stream({ stream }));
  const failure = new Error(
    'postgresql://user:secret@private/db password=private',
  );
  failure.stack =
    'Error: private\n    at operation (C:/private/home/apps/api/src/modules/orders/orders.service.ts:12:4)';
  const id = 'ed73e6f8-79dd-4ad7-b69f-50c21327e9aa';
  requestContext.run({ requestId: id, userId: 3 }, () =>
    instance.error('Operation failed', {
      event: 'orders.create.failed',
      error: failure,
      password: 'private',
      body: { private: true },
      metadata: { token: 'private', stationId: 10 },
    }),
  );
  await new Promise<void>((resolve) => setImmediate(resolve));
  const row = JSON.parse(lines.join(''));
  expect(row).toMatchObject({
    level: 'error',
    event: 'orders.create.failed',
    requestId: id,
    userId: 3,
    metadata: { stationId: 10 },
  });
  expect(Number.isFinite(Date.parse(row.timestamp))).toBe(true);
  expect(row.error.stack).toEqual([
    'src/modules/orders/orders.service.ts:12:4',
  ]);
  expect(lines.join('')).not.toMatch(/private|password|postgresql|token/);
  instance.close();
});
it('bounds nested, circular and unsafe metadata without executing getters or toJSON', () => {
  const metadata: Record<string, unknown> = {
    password: 'secret',
    user: { email: 'secret' },
    stationId: 2,
  };
  metadata.metadata = metadata;
  Object.defineProperty(metadata, 'event', {
    enumerable: true,
    get: () => {
      throw Error('getter');
    },
  });
  expect(safeMetadata(metadata)).toEqual({ stationId: 2, metadata: {} });
  const error = new Error('secret');
  error.cause = error;
  expect(JSON.stringify(safeError(error))).not.toContain('secret');
  expect(
    JSON.stringify(
      safeMetadata({
        event: 'evil\nforged',
        route: '/path?token=secret',
        requestId: 'secret',
      }),
    ),
  ).toBe('{}');
});
it('contains malformed objects and strips control characters from log messages', () => {
  const instance = createLogger({ level: 'debug', silent: false, json: true });
  const rows: string[] = [];
  const stream = new Writable({
    write(chunk, _e, done) {
      rows.push(String(chunk));
      done();
    },
  });
  instance.clear().add(new winston.transports.Stream({ stream }));
  instance.info('Line\nforged password=secret', {
    metadata: new Proxy(
      {},
      {
        ownKeys() {
          throw Error('bad');
        },
      },
    ),
  });
  expect(rows.join('')).not.toContain('secret');
  instance.close();
});

it('preserves the cause of an external failure while removing provider credentials from logs', async () => {
  const cause = new Error('api key=secret-provider-key');
  const fetcher = jest.fn().mockRejectedValue(cause);
  try {
    await fetchOilApi('secret-provider-key', fetcher);
    throw Error('expected failure');
  } catch (error) {
    expect(error).toMatchObject({ statusCode: 502, cause });
    expect(JSON.stringify(safeError(error))).not.toContain(
      'secret-provider-key',
    );
  }
});

it('never uses a direct Error message as the log message', () => {
  const lines: string[] = [];
  const stream = new Writable({
    write(chunk, _encoding, done) {
      lines.push(String(chunk));
      done();
    },
  });
  const instance = createLogger({ level: 'error', silent: false, json: true });
  instance.clear().add(new winston.transports.Stream({ stream }));
  instance.error(new Error('private-card-information'));
  expect(lines.join('')).not.toContain('private-card-information');
  instance.close();
});
