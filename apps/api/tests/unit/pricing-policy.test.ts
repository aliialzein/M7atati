jest.mock('../../src/database/prisma.js', () => ({ prisma: {} }));
import { automaticPrice } from '../../src/modules/fuel-prices/pricing-policy.service.js';
import { pricingPolicySchema } from '../../src/modules/fuel-prices/fuel-prices.validation.js';
it.each([
  ['100', 1000, 110],
  ['100.5', 0, 101],
  ['100.49999999999999', 0, 100],
  ['1.00000000000001', 100, 1],
])(
  'uses exact Decimal HALF_UP rounding for %s at %s bps',
  (price, bps, expected) =>
    expect(
      automaticPrice({ price, currency: 'LBP', unit: 'litre' }, 'LBP', bps),
    ).toMatchObject({ unitPriceMinor: expected }),
);
it.each([
  { currency: 'USD', unit: 'litre' },
  { currency: 'LBP', unit: 'gallon' },
])('rejects incompatible reference %j', (reference) =>
  expect(() =>
    automaticPrice({ ...reference, price: '100' }, 'LBP', 0),
  ).toThrow(),
);
it.each([-1, 0.5, 100001, NaN, Infinity])('rejects invalid markup %s', (bps) =>
  expect(() =>
    automaticPrice(
      { price: '100', currency: 'LBP', unit: 'litre' },
      'LBP',
      bps,
    ),
  ).toThrow(),
);
it.each(['0', '-1', 'NaN', 'Infinity', '2147483648'])(
  'rejects invalid/overflow price %s',
  (price) =>
    expect(() =>
      automaticPrice({ price, currency: 'LBP', unit: 'litre' }, 'LBP', 0),
    ).toThrow(),
);
it('manual mode needs no markup while automatic mode requires an explicit compatible policy', () => {
  expect(
    pricingPolicySchema.safeParse({
      fuelTypeId: 1,
      currency: 'USD',
      mode: 'MANUAL',
      version: 0,
    }).success,
  ).toBe(true);
  expect(
    pricingPolicySchema.safeParse({
      fuelTypeId: 1,
      currency: 'USD',
      mode: 'AUTOMATIC',
      version: 0,
      markupBps: 0,
      seriesKey: 'provider:test',
    }).success,
  ).toBe(false);
  expect(
    pricingPolicySchema.safeParse({
      fuelTypeId: 1,
      currency: 'LBP',
      mode: 'AUTOMATIC',
      version: 0,
    }).success,
  ).toBe(false);
});
