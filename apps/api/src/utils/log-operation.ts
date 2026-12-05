import { logger } from './logger.js';
// Call only on the fulfilled transaction promise, never in its callback. No
// failures are caught here: the HTTP or background owner logs them once.
export function logCommitted<T>(
  result: T,
  operation: string,
  metadata: Record<string, unknown> = {},
  replayed = false,
): T {
  const event = `${operation}.${replayed ? 'replayed' : 'succeeded'}`;
  try {
    if (replayed)
      logger.debug('Business operation replayed', {
        event,
        ...metadata,
        replayed,
      });
    else logger.info('Business operation committed', { event, ...metadata });
  } catch {
    /* Transport failures cannot change committed business results. */
  }
  return result;
}
