import { requestRoute } from './requestLogging.js';
import type { ErrorRequestHandler } from 'express';
import { ZodError } from 'zod';

import { HttpError } from '../types/http-error.js';
import { logger } from '../utils/logger.js';

export const errorHandler: ErrorRequestHandler = (error, req, res, _next) => {
  // Express identifies error middleware by its four-argument signature.
  void _next;
  const invalidRequest =
    error instanceof ZodError ||
    (error instanceof Error &&
      'type' in error &&
      [
        'entity.parse.failed',
        'entity.too.large',
        'encoding.unsupported',
        'charset.unsupported',
        'request.size.invalid',
      ].includes(String(error.type)));
  const statusCode = invalidRequest
    ? 400
    : error instanceof HttpError
      ? error.statusCode
      : 500;
  const message = invalidRequest
    ? 'Invalid request'
    : error instanceof HttpError && statusCode === 503 && error.publicMessage
      ? error.publicMessage
      : error instanceof HttpError && statusCode < 500
        ? error.message
        : 'Internal Server Error';

  const level =
    statusCode >= 500
      ? 'error'
      : [403, 409, 429].includes(statusCode)
        ? 'warn'
        : 'debug';
  logger.log(
    level,
    statusCode >= 500 ? 'HTTP operation failed' : 'HTTP operation rejected',
    {
      event:
        statusCode >= 500 ? 'http.request.failed' : 'http.request.rejected',
      requestId: req.requestId,
      method: req.method,
      route: requestRoute(req),
      statusCode,
      userId: req.auth?.user.id,
      errorCode: invalidRequest
        ? 'INVALID_REQUEST'
        : error instanceof HttpError
          ? 'BUSINESS_REJECTION'
          : 'UNEXPECTED_ERROR',
      ...(statusCode >= 500 ? { error } : {}),
    },
  );

  if (res.headersSent) {
    res.destroy();
    return;
  }
  res.status(statusCode).json({
    message,
  });
};
