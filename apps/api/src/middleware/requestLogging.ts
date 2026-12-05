import { randomUUID } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import type { RequestHandler, Request } from 'express';
import { logger } from '../utils/logger.js';
import { requestContext } from '../utils/request-context.js';
export const validRequestId = (value: unknown): value is string =>
  typeof value === 'string' &&
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
    value,
  );
// Only registered templates are logged; neither raw URL, query nor unknown path.
export function requestRoute(req: Request) {
  const template: unknown = req.route?.path;
  if (typeof template !== 'string') return 'unmatched';
  return (req.baseUrl + template).replace(/\/\d+(?=\/|$)/g, '/:id');
}
export const requestLogging: RequestHandler = (req, res, next) => {
  // IDs are correlation only, never authorization/idempotency credentials.
  const incoming = req.get('X-Request-ID');
  const requestId = validRequestId(incoming) ? incoming : randomUUID();
  req.requestId = requestId;
  res.setHeader('X-Request-ID', requestId);
  const context = { requestId };
  const started = performance.now();
  let completed = false;
  const complete = (aborted: boolean) => {
    if (completed) return;
    completed = true;
    requestContext.run(context, () => {
      const level = aborted
        ? 'warn'
        : res.statusCode >= 500
          ? 'info'
          : req.method === 'GET' ||
              req.method === 'HEAD' ||
              req.method === 'OPTIONS'
            ? 'debug'
            : 'info';
      logger.log(
        level,
        aborted ? 'HTTP request aborted' : 'HTTP request completed',
        {
          event: aborted ? 'http.request.aborted' : 'http.request.completed',
          requestId,
          method: req.method,
          route: requestRoute(req),
          statusCode: res.statusCode,
          durationMs: Math.round((performance.now() - started) * 100) / 100,
          userId: req.auth?.user.id,
          role: req.auth?.user.role,
        },
      );
    });
  };
  res.once('finish', () => complete(false));
  res.once('close', () => complete(!res.writableFinished));
  requestContext.run(context, next);
};
