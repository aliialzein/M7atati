import { logCommitted } from '../../utils/log-operation.js';
import { logger } from '../../utils/logger.js';
import { historicalDate } from '../../utils/query.validation.js';
import { HttpError } from '../../types/http-error.js';
import {
  fuelPricesRepository,
  sellingPricesRepository,
  sellingPriceSelect,
} from './fuel-prices.repository.js';
import { fetchOilApi } from './oilapi.provider.js';
import { referencePrice } from './fuel-prices.types.js';
import {
  type HistoryInput,
  currencySchema,
  type Currency,
  type sellingPriceSchema,
  type sellingPriceQuery,
} from './fuel-prices.validation.js';
import type { Prisma } from '../../generated/prisma/client.js';
import type { AuthContext } from '../auth/auth.types.js';
import { employeeOrdersRepository } from '../orders/orders.repository.js';
import { moneyMinor, moneyString } from '../orders/orders.pricing.js';
import type { z } from 'zod';
import {
  lockPricingPolicy,
  pricingPolicyService,
} from './pricing-policy.service.js';

const metadata = {
  provider: 'oilapi',
  market: 'LB',
  purpose: 'external_reference',
  feedDelay:
    'Plan-dependent; free feed is delayed by one UTC day. Effective dates are authoritative.',
};
export class FuelPricesService {
  constructor(
    private readonly repository = fuelPricesRepository,
    private readonly provider = fetchOilApi,
  ) {}
  async refresh() {
    const key = process.env.OILAPI_API_KEY?.trim();
    if (!key)
      throw new HttpError('OilAPI pricing credentials are not configured', 503);
    const claim = await this.repository.claimRefresh(new Date());
    if (!claim.claimed)
      throw new HttpError(
        'Reference-price refresh cooldown is active; retry later',
        429,
      );
    // Complete network validation before opening the ingestion transaction.
    let quotes;
    let counts;
    let automatic;
    let fetchedAt = new Date();
    try {
      quotes = await this.provider(key);
      fetchedAt = new Date();
      counts = await this.repository.ingest(quotes, fetchedAt);
      automatic = await pricingPolicyService.applyAutomatic();
      await this.repository.finishRefresh(
        fetchedAt,
        automatic.failed ? 'PARTIAL' : 'SUCCEEDED',
      );
    } catch (error) {
      await this.repository.finishRefresh(new Date(), 'FAILED');
      throw error;
    }
    logger.info('Reference prices synchronized', {
      event: 'pricing.sync.succeeded',
      provider: 'oilapi',
      count: quotes.length,
    });
    return {
      ...counts,
      automatic,
      metadata: {
        ...metadata,
        fetchedAt,
        nextAllowedAt: claim.nextAllowedAt,
        quotes: quotes.length,
      },
    };
  }
  async current() {
    return {
      prices: (await this.repository.current()).map(referencePrice),
      metadata,
    };
  }
  async history(input: HistoryInput) {
    historicalDate.optional().parse(input.from);
    historicalDate.optional().parse(input.to);
    if (input.from && input.to && input.from > input.to)
      throw new HttpError('End date cannot be earlier than start date.', 400);
    const { prices, total } = await this.repository.history(input);
    return {
      prices: prices.map(referencePrice),
      pagination: {
        page: input.page,
        limit: input.limit,
        total,
        totalPages: Math.ceil(total / input.limit),
      },
      metadata,
    };
  }
}
export const fuelPricesService = new FuelPricesService();

export function sellingPriceJson(
  row: Prisma.SellingPriceGetPayload<{ select: typeof sellingPriceSelect }>,
) {
  return {
    ...row,
    unitPrice: moneyString(
      row.unitPriceMinor,
      currencySchema.parse(row.currency),
    ),
    unit: 'LITER' as const,
  };
}
export const sellingPricesService = {
  async create(
    context: AuthContext,
    input: z.infer<typeof sellingPriceSchema>,
  ) {
    const unitPriceMinor = moneyMinor(input.unitPrice, input.currency);
    try {
      return await employeeOrdersRepository
        .writeTransaction(async (tx) => {
          await employeeOrdersRepository.lockEmployee(context.user.id, tx);
          const actor = await employeeOrdersRepository.employee(
            context.user.id,
            tx,
          );
          if (!actor?.isActive) throw new HttpError('Unauthenticated', 401);
          if (
            actor.role.name !== 'ADMIN' ||
            !actor.role.permissions.some(
              ({ permission }) => permission.key === 'pricing.update',
            )
          )
            throw new HttpError('Insufficient permissions', 403);
          if (!(await sellingPricesRepository.fuelType(input.fuelTypeId, tx)))
            throw new HttpError('Fuel type not found', 404);
          const policy = await lockPricingPolicy(
            tx,
            input.fuelTypeId,
            input.currency,
            actor.id,
          );
          if (policy.mode !== 'MANUAL')
            throw new HttpError(
              'Switch this fuel and currency to manual mode before publishing a tariff',
              409,
            );
          return sellingPriceJson(
            await sellingPricesRepository.create(
              {
                fuelTypeId: input.fuelTypeId,
                currency: input.currency,
                effectiveAt: input.effectiveAt,
                unitPriceMinor,
                createdBy: actor.id,
              },
              tx,
            ),
          );
        })
        .then((result) =>
          logCommitted(result, 'pricing.tariff_create', {
            actorId: context.user.id,
            tariffId: result.id,
          }),
        );
    } catch (error) {
      if (
        typeof error === 'object' &&
        error !== null &&
        'code' in error &&
        error.code === 'P2002'
      )
        throw new HttpError(
          'A selling price already exists for that effective date',
          409,
          { cause: error },
        );
      throw error;
    }
  },
  async history(input: z.infer<typeof sellingPriceQuery>) {
    historicalDate.optional().parse(input.from);
    historicalDate.optional().parse(input.to);
    if (input.from && input.to && input.from > input.to)
      throw new HttpError('End date cannot be earlier than start date.', 400);
    if (input.period === 'scheduled' && (input.from || input.to))
      throw new HttpError(
        'Historical filters cannot be combined with scheduled tariffs',
        400,
      );
    return employeeOrdersRepository.transaction(async (tx) => {
      const { rows, total } = await sellingPricesRepository.history(input, tx);
      return {
        prices: rows.map(sellingPriceJson),
        pagination: {
          page: input.page,
          limit: input.limit,
          total,
          totalPages: Math.ceil(total / input.limit),
        },
      };
    });
  },
  async current(fuelTypeId: number, currency: Currency) {
    const row = await sellingPricesRepository.current(fuelTypeId, currency);
    if (!row)
      throw new HttpError('No effective selling price is configured', 404);
    return sellingPriceJson(row);
  },
};
