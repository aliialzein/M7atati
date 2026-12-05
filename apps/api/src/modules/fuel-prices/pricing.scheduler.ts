import { fuelPricesService } from './fuel-prices.service.js';
import { HttpError } from '../../types/http-error.js';
import { logger } from '../../utils/logger.js';

// Poll due work every five minutes. The existing DB claim enforces one hourly
// provider retrieval across instances; policy row locks serialize applications.
export function startPricingSync({ intervalMs = 5 * 60000 } = {}) {
  let active: Promise<void> | undefined;
  let stopped = false;
  const enabled = process.env.PRICING_SYNC_ENABLED;
  if (enabled !== undefined && !['true', 'false'].includes(enabled))
    throw new Error('PRICING_SYNC_ENABLED must be true or false');
  if (
    process.env.NODE_ENV === 'test' ||
    enabled === 'false' ||
    !process.env.OILAPI_API_KEY?.trim()
  )
    return async () => {};
  const run = () => {
    if (stopped || active) return;
    active = fuelPricesService
      .refresh()
      .then(
        () => {},
        (error) => {
          if (
            error instanceof HttpError &&
            error.statusCode === 429 &&
            error.message.startsWith('Reference-price refresh cooldown')
          )
            logger.debug('Pricing synchronization is not due', {
              event: 'pricing.sync.skipped',
              reason: 'cooldown',
            });
          else
            logger.error('Scheduled reference synchronization failed', {
              event: 'pricing.sync.failed',
              error,
            });
        },
      )
      .finally(() => {
        active = undefined;
      });
  };
  const timer = setInterval(run, intervalMs);
  timer.unref();
  logger.info('Pricing synchronization scheduled', {
    event: 'pricing.scheduler.started',
  });
  return async () => {
    stopped = true;
    clearInterval(timer);
    await active;
  };
}
