jest.mock('../../src/modules/fuel-prices/fuel-prices.service.js', () => ({
  fuelPricesService: { refresh: jest.fn() },
}));
jest.mock('../../src/utils/logger.js', () => ({
  logger: { info: jest.fn(), debug: jest.fn(), error: jest.fn() },
}));
import { startPricingSync } from '../../src/modules/fuel-prices/pricing.scheduler.js';
import { fuelPricesService } from '../../src/modules/fuel-prices/fuel-prices.service.js';
import { HttpError } from '../../src/types/http-error.js';
import { logger } from '../../src/utils/logger.js';
beforeEach(() => {
  jest.useFakeTimers();
  jest.replaceProperty(process, 'env', {
    ...process.env,
    NODE_ENV: 'development',
    PRICING_SYNC_ENABLED: 'true',
    OILAPI_API_KEY: 'qa_fixture_not_a_credential',
  });
  jest.clearAllMocks();
});
afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
});
it('runs without a browser, skips overlapping work and waits for active work on stop', async () => {
  let finish: () => void = () => {};
  jest.spyOn(fuelPricesService, 'refresh').mockImplementation(
    () =>
      new Promise((resolve) => {
        finish = () =>
          resolve({} as Awaited<ReturnType<typeof fuelPricesService.refresh>>);
      }),
  );
  const stop = startPricingSync();
  await jest.advanceTimersByTimeAsync(5 * 60000);
  expect(fuelPricesService.refresh).toHaveBeenCalledTimes(1);
  await jest.advanceTimersByTimeAsync(5 * 60000);
  expect(fuelPricesService.refresh).toHaveBeenCalledTimes(1);
  let stopped = false;
  const closing = stop().then(() => {
    stopped = true;
  });
  await Promise.resolve();
  expect(stopped).toBe(false);
  finish();
  await closing;
  await jest.advanceTimersByTimeAsync(5 * 60000);
  expect(fuelPricesService.refresh).toHaveBeenCalledTimes(1);
});
it('distinguishes provider failure from the expected cooldown', async () => {
  jest
    .spyOn(fuelPricesService, 'refresh')
    .mockRejectedValueOnce(
      new HttpError(
        'Reference-price refresh cooldown is active; retry later',
        429,
      ),
    )
    .mockRejectedValueOnce(
      new HttpError('OilAPI quota or rate limit exceeded', 429),
    );
  const stop = startPricingSync();
  await jest.advanceTimersByTimeAsync(5 * 60000);
  expect(logger.debug).toHaveBeenCalledWith(
    expect.any(String),
    expect.objectContaining({ reason: 'cooldown' }),
  );
  await jest.advanceTimersByTimeAsync(5 * 60000);
  expect(logger.error).toHaveBeenCalledWith(
    expect.any(String),
    expect.objectContaining({ event: 'pricing.sync.failed' }),
  );
  await stop();
});
it('disabled synchronization does no background work', async () => {
  process.env.PRICING_SYNC_ENABLED = 'false';
  const stop = startPricingSync();
  await jest.advanceTimersByTimeAsync(3600000);
  expect(fuelPricesService.refresh).not.toHaveBeenCalled();
  await stop();
});
