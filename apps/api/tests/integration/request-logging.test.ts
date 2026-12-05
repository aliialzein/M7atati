import express from 'express';
import request from 'supertest';
import { EventEmitter } from 'node:events';
import type { Request, Response } from 'express';
import { requestLogging } from '../../src/middleware/requestLogging.js';
import { errorHandler } from '../../src/middleware/errorHandler.js';
import { logger } from '../../src/utils/logger.js';
import { requestContext } from '../../src/utils/request-context.js';
import { HttpError } from '../../src/types/http-error.js';
jest.mock('../../src/utils/logger.js', () => ({ logger: { log: jest.fn() } }));
const logs = logger.log as jest.Mock;
beforeEach(() => logs.mockClear());
const id = 'ed73e6f8-79dd-4ad7-b69f-50c21327e9aa';
function application() {
  const app = express();
  app.use(requestLogging);
  app.get('/items/:id', async (_req, res) => {
    const before = requestContext.getStore()?.requestId;
    await new Promise<void>((resolve) => setImmediate(resolve));
    res.json({ before, after: requestContext.getStore()?.requestId });
  });
  app.get('/failure', (_req, _res, next) =>
    next(new Error('do not expose password=secret')),
  );
  app.get('/conflict', (_req, _res, next) =>
    next(new HttpError('Already claimed', 409)),
  );
  app.get('/payment-unavailable', (_req, _res, next) =>
    next(
      new HttpError('private provider error', 503, {
        publicMessage: 'Your order is saved; retry payment shortly.',
      }),
    ),
  );
  app.use(errorHandler);
  return app;
}
it('exposes only explicitly authored payment-unavailability copy and retains HTTP503', async () => {
  const response = await request(application()).get('/payment-unavailable');
  expect(response.status).toBe(503);
  expect(response.body).toEqual({
    message: 'Your order is saved; retry payment shortly.',
  });
  expect(response.text).not.toContain('private provider error');
});
it('propagates validated IDs, returns safe route templates and durations exactly once', async () => {
  const response = await request(application())
    .get('/items/99?token=secret')
    .set('X-Request-ID', id);
  expect(response.headers['x-request-id']).toBe(id);
  expect(response.body).toEqual({ before: id, after: id });
  expect(logs).toHaveBeenCalledTimes(1);
  const [level, , meta] = logs.mock.calls[0];
  expect(level).toBe('debug');
  expect(meta).toMatchObject({
    event: 'http.request.completed',
    requestId: id,
    method: 'GET',
    route: '/items/:id',
    statusCode: 200,
  });
  expect(meta.durationMs).toBeGreaterThanOrEqual(0);
  expect(JSON.stringify(meta)).not.toContain('secret');
});
it.each(['untrusted text', 'a'.repeat(300), 'not-a-uuid'])(
  'replaces invalid incoming correlation IDs %s',
  async (value) => {
    const response = await request(application())
      .get('/items/1')
      .set('X-Request-ID', value);
    expect(response.headers['x-request-id']).toMatch(/^[a-f0-9-]{36}$/);
    expect(response.headers['x-request-id']).not.toBe(value);
  },
);
it('keeps concurrent asynchronous request contexts separate', async () => {
  const other = 'd1abb422-65f7-450c-961c-4ab3abe44fef',
    app = application();
  const results = await Promise.all([
    request(app).get('/items/1').set('X-Request-ID', id),
    request(app).get('/items/2').set('X-Request-ID', other),
  ]);
  expect(results.map((r) => r.body)).toEqual([
    { before: id, after: id },
    { before: other, after: other },
  ]);
  expect(requestContext.getStore()).toBeUndefined();
});
it('logs one unexpected error, preserves the public contract and classifies conflicts as warnings', async () => {
  const response = await request(application()).get('/failure');
  expect(response.status).toBe(500);
  expect(response.body).toEqual({ message: 'Internal Server Error' });
  expect(logs.mock.calls.filter((c) => c[0] === 'error')).toHaveLength(1);
  expect(logs.mock.calls.find((c) => c[0] === 'error')[2]).toMatchObject({
    event: 'http.request.failed',
    requestId: response.headers['x-request-id'],
    error: expect.any(Error),
  });
  logs.mockClear();
  const conflict = await request(application()).get('/conflict');
  expect(conflict.status).toBe(409);
  expect(logs.mock.calls.some((c) => c[0] === 'error')).toBe(false);
  expect(logs.mock.calls.find((c) => c[0] === 'warn')[2].event).toBe(
    'http.request.rejected',
  );
});
it('logs aborted connections once without recording unknown paths', () => {
  const req = { get: () => undefined, method: 'GET' } as unknown as Request;
  const res = Object.assign(new EventEmitter(), {
    setHeader: jest.fn(),
    statusCode: 200,
    writableFinished: false,
  }) as unknown as Response;
  requestLogging(req, res, () => {});
  res.emit('close');
  res.emit('finish');
  expect(logs).toHaveBeenCalledTimes(1);
  expect(logs.mock.calls[0][2]).toMatchObject({
    event: 'http.request.aborted',
    route: 'unmatched',
  });
});
