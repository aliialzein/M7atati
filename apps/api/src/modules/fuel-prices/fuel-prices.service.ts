import { logCommitted } from '../../utils/log-operation.js';
import { logger } from '../../utils/logger.js';
import { historicalDate, businessToday } from '../../utils/query.validation.js';
import { HttpError } from '../../types/http-error.js';
import {
  fuelPricesRepository,
  sellingPricesRepository,
  sellingPriceSelect,
} from './fuel-prices.repository.js';
import { fetchOilApi } from './oilapi.provider.js';
import { referencePrice, priceSelect } from './fuel-prices.types.js';
import {
  type HistoryInput,
  currencySchema,
  type Currency,
  type sellingPriceSchema,
  type sellingPriceQuery,
  pricingPolicySchema,
} from './fuel-prices.validation.js';
import type { Prisma } from '../../generated/prisma/client.js';
import type { AuthContext } from '../auth/auth.types.js';
import { employeeOrdersRepository } from '../orders/orders.repository.js';
import { moneyMinor, moneyString } from '../orders/orders.pricing.js';
import type { z } from 'zod';
import { Decimal } from '@prisma/client/runtime/client';
import { prisma } from '../../database/prisma.js';

// External reference-price retrieval and synchronization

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

// Selling tariffs and effective-price resolution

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

// Pricing policy configuration and automatic application

type PolicyInput = z.infer<typeof pricingPolicySchema>;
type Tx = Prisma.TransactionClient;
const Exact = Decimal.clone({ precision: 64, rounding: Decimal.ROUND_HALF_UP });
const referenceOrder = [
  { effectiveAt: 'desc' },
  { lastSeenAt: 'desc' },
  { id: 'desc' },
] satisfies Prisma.FuelPriceOrderByWithRelationInput[];

export function automaticPrice(
  reference: { price: string; currency: string; unit: string },
  currency: string,
  markupBps: number,
) {
  if (
    reference.currency !== currency ||
    currency !== 'LBP' ||
    reference.unit !== 'litre'
  )
    throw new HttpError(
      'Automatic pricing requires compatible LBP per litre reference data; no exchange rate is configured',
      400,
    );
  if (!Number.isInteger(markupBps) || markupBps < 0 || markupBps > 100000)
    throw new HttpError('Invalid markup in basis points', 400);
  const amount = new Exact(reference.price);
  if (!amount.isFinite() || amount.lte(0))
    throw new HttpError('Invalid reference price', 400);
  const unitPrice = amount
    .mul(10000 + markupBps)
    .div(10000)
    .toDecimalPlaces(0, Decimal.ROUND_HALF_UP)
    .toFixed(0);
  return {
    unitPrice,
    unitPriceMinor: moneyMinor(unitPrice, 'LBP'),
    currency: 'LBP',
    unit: 'LITER' as const,
  };
}

async function actor(context: AuthContext, tx: Tx) {
  await employeeOrdersRepository.lockEmployee(context.user.id, tx);
  const user = await employeeOrdersRepository.employee(context.user.id, tx);
  if (!user?.isActive) throw new HttpError('Unauthenticated', 401);
  if (
    user.role.name !== 'ADMIN' ||
    !user.role.permissions.some((p) => p.permission.key === 'pricing.update')
  )
    throw new HttpError('Insufficient permissions', 403);
  return user;
}
export async function lockPricingPolicy(
  tx: Tx,
  fuelTypeId: number,
  currency: string,
  updatedBy: number,
) {
  await tx.pricingPolicy.upsert({
    where: { fuelTypeId_currency: { fuelTypeId, currency } },
    update: {},
    create: { fuelTypeId, currency, updatedBy },
  });
  await tx.$queryRaw`SELECT fuel_type_id FROM pricing_policies WHERE fuel_type_id=${fuelTypeId} AND currency=${currency} FOR UPDATE`;
  return tx.pricingPolicy.findUniqueOrThrow({
    where: { fuelTypeId_currency: { fuelTypeId, currency } },
  });
}
function references(
  fuelTypeId: number,
  currency: string,
  seriesKey?: string | null,
): Prisma.FuelPriceWhereInput {
  return {
    fuelTypeId,
    currency,
    provenance: 'external_reference',
    provider: 'oilapi',
    market: 'LB',
    unit: 'litre',
    price: { gt: 0 },
    effectiveAt: { lte: new Date(`${businessToday()}T00:00:00Z`) },
    ...(seriesKey ? { seriesKey } : {}),
  };
}
async function referenceFor(
  tx: Tx,
  input: { fuelTypeId: number; currency: string; seriesKey?: string | null },
) {
  const row = await tx.fuelPrice.findFirst({
    where: references(input.fuelTypeId, input.currency, input.seriesKey),
    select: priceSelect,
    orderBy: referenceOrder,
  });
  if (!row || !row.price || referencePrice(row).stale)
    throw new HttpError(
      'A valid, fresh reference price for this series and currency is required',
      409,
    );
  return row;
}
async function noScheduled(
  tx: Tx,
  fuelTypeId: number,
  currency: string,
  now: Date,
) {
  if (
    await tx.sellingPrice.findFirst({
      where: { fuelTypeId, currency, effectiveAt: { gt: now } },
      select: { id: true },
    })
  )
    throw new HttpError(
      'Future scheduled tariffs conflict with automatic mode. Keep manual mode until they take effect.',
      409,
    );
}
function assertFreshPolicyObservation(
  reference: { effectiveAt: Date | null },
  policy: { lastReferenceAt: Date | null } | null,
) {
  if (
    policy?.lastReferenceAt &&
    reference.effectiveAt! < policy.lastReferenceAt
  )
    throw new HttpError(
      'Selected reference is older than the last applied observation. Choose a newer series.',
      409,
    );
}
export const pricingPolicyService = {
  async overview() {
    return employeeOrdersRepository.transaction(async (tx) => {
      const [fuels, policies, sync] = await Promise.all([
        tx.fuelType.findMany({ orderBy: { id: 'asc' } }),
        tx.pricingPolicy.findMany(),
        tx.fuelPriceRefresh.findUnique({ where: { key: 'oilapi:LB' } }),
      ]);
      const now = new Date();
      const prices = await Promise.all(
        fuels.map(async (fuel) => {
          const refs = await tx.fuelPrice.findMany({
            where: references(fuel.id, 'LBP'),
            select: priceSelect,
            orderBy: referenceOrder,
            distinct: ['seriesKey'],
          });
          const currencies = await Promise.all(
            (['USD', 'LBP'] as const).map(async (currency) => {
              const policy = policies.find(
                (p) => p.fuelTypeId === fuel.id && p.currency === currency,
              ) ?? {
                fuelTypeId: fuel.id,
                currency,
                mode: 'MANUAL',
                version: 0,
                markupBps: null,
                seriesKey: null,
                lastReferenceId: null,
              };
              const [current, next] = await Promise.all([
                tx.sellingPrice.findFirst({
                  where: {
                    fuelTypeId: fuel.id,
                    currency,
                    effectiveAt: { lte: now },
                  },
                  select: sellingPriceSelect,
                  orderBy: [{ effectiveAt: 'desc' }, { id: 'desc' }],
                }),
                tx.sellingPrice.findFirst({
                  where: {
                    fuelTypeId: fuel.id,
                    currency,
                    effectiveAt: { gt: now },
                  },
                  select: sellingPriceSelect,
                  orderBy: [{ effectiveAt: 'asc' }, { id: 'asc' }],
                }),
              ]);
              const format = (row: typeof current) =>
                row
                  ? {
                      ...row,
                      unitPrice: moneyString(row.unitPriceMinor, currency),
                      unit: 'LITER',
                    }
                  : null;
              const selected = refs.find(
                (r) => r.seriesKey === policy.seriesKey,
              );
              return {
                currency,
                policy,
                current: format(current),
                scheduled: format(next),
                selectedReference: selected ? referencePrice(selected) : null,
              };
            }),
          );
          return { ...fuel, references: refs.map(referencePrice), currencies };
        }),
      );
      return {
        fuels: prices,
        sync: sync ?? {
          status: 'NEVER',
          lastSucceededAt: null,
          lastAttemptAt: null,
        },
        automaticApplication: 'NEXT_SUCCESSFUL_SYNC',
        cadenceMinutes: 60,
        backgroundSyncEnabled:
          process.env.NODE_ENV !== 'test' &&
          process.env.PRICING_SYNC_ENABLED !== 'false' &&
          !!process.env.OILAPI_API_KEY?.trim(),
      };
    });
  },
  async preview(context: AuthContext, raw: PolicyInput) {
    const input = pricingPolicySchema.parse(raw);
    return employeeOrdersRepository.transaction(async (tx) => {
      await actor(context, tx);
      if (input.mode !== 'AUTOMATIC')
        return {
          mode: 'MANUAL',
          application:
            'Reference synchronization will preserve selling tariffs.',
        };
      await noScheduled(tx, input.fuelTypeId, input.currency, new Date());
      const reference = await referenceFor(tx, input);
      const current = await tx.pricingPolicy.findUnique({
        where: {
          fuelTypeId_currency: {
            fuelTypeId: input.fuelTypeId,
            currency: input.currency,
          },
        },
      });
      assertFreshPolicyObservation(reference, current);
      return {
        ...automaticPrice(
          {
            price: reference.price!.toFixed(),
            currency: reference.currency,
            unit: reference.unit!,
          },
          input.currency,
          input.markupBps!,
        ),
        referenceId: reference.id,
        observedAt: reference.effectiveAt,
        application: 'NEXT_SUCCESSFUL_SYNC',
      };
    });
  },
  async configure(context: AuthContext, raw: PolicyInput) {
    const input = pricingPolicySchema.parse(raw);
    return employeeOrdersRepository
      .writeTransaction(async (tx) => {
        const user = await actor(context, tx);
        if (
          !(await tx.fuelType.findUnique({
            where: { id: input.fuelTypeId },
            select: { id: true },
          }))
        )
          throw new HttpError('Fuel type not found', 404);
        const current = await lockPricingPolicy(
          tx,
          input.fuelTypeId,
          input.currency,
          user.id,
        );
        if (current.version !== input.version)
          throw new HttpError(
            'Pricing configuration changed. Refresh and review it before saving.',
            409,
          );
        if (input.mode === 'AUTOMATIC') {
          await noScheduled(tx, input.fuelTypeId, input.currency, new Date());
          const ref = await referenceFor(tx, input);
          assertFreshPolicyObservation(ref, current);
          automaticPrice(
            {
              price: ref.price!.toFixed(),
              currency: ref.currency,
              unit: ref.unit!,
            },
            input.currency,
            input.markupBps!,
          );
        }
        return tx.pricingPolicy.update({
          where: {
            fuelTypeId_currency: {
              fuelTypeId: input.fuelTypeId,
              currency: input.currency,
            },
          },
          data: {
            mode: input.mode,
            markupBps: input.markupBps ?? null,
            seriesKey: input.seriesKey ?? null,
            version: { increment: 1 },
            updatedBy: user.id,
          },
        });
      })
      .then((result) =>
        logCommitted(result, 'pricing.policy_update', {
          actorId: context.user.id,
          outcome: result.mode,
          policyVersion: result.version,
          fuelTypeId: result.fuelTypeId,
          currency: result.currency,
        }),
      );
  },
  async applyAutomatic() {
    const policies = await prisma.pricingPolicy.findMany({
      where: { mode: 'AUTOMATIC' },
      orderBy: [{ fuelTypeId: 'asc' }, { currency: 'asc' }],
    });
    const counts = { applied: 0, skipped: 0, failed: 0 };
    for (const snapshot of policies) {
      try {
        const result = await employeeOrdersRepository.writeTransaction(
          async (tx) => {
            await tx.$queryRaw`SELECT fuel_type_id FROM pricing_policies WHERE fuel_type_id=${snapshot.fuelTypeId} AND currency=${snapshot.currency} FOR UPDATE`;
            const policy = await tx.pricingPolicy.findUniqueOrThrow({
              where: {
                fuelTypeId_currency: {
                  fuelTypeId: snapshot.fuelTypeId,
                  currency: snapshot.currency,
                },
              },
            });
            if (policy.mode !== 'AUTOMATIC')
              return { changed: false, reason: 'manual_mode' };
            const reference = await referenceFor(tx, policy);
            if (
              policy.lastReferenceAt &&
              reference.effectiveAt! < policy.lastReferenceAt
            )
              return { changed: false, reason: 'older_observation' };
            if (
              policy.lastReferenceId === reference.id &&
              policy.lastAppliedVersion === policy.version
            )
              return { changed: false, reason: 'duplicate_observation' };
            const now = new Date();
            await noScheduled(tx, policy.fuelTypeId, policy.currency, now);
            const target = automaticPrice(
              {
                price: reference.price!.toFixed(),
                currency: reference.currency,
                unit: reference.unit!,
              },
              policy.currency,
              policy.markupBps!,
            );
            const current = await tx.sellingPrice.findFirst({
              where: {
                fuelTypeId: policy.fuelTypeId,
                currency: policy.currency,
                effectiveAt: { lte: now },
              },
              orderBy: [{ effectiveAt: 'desc' }, { id: 'desc' }],
            });
            if (current?.unitPriceMinor !== target.unitPriceMinor)
              await tx.sellingPrice.create({
                data: {
                  fuelTypeId: policy.fuelTypeId,
                  currency: policy.currency,
                  unitPriceMinor: target.unitPriceMinor,
                  effectiveAt: now,
                  createdBy: policy.updatedBy,
                  origin: 'AUTOMATIC',
                  referencePriceId: reference.id,
                  policyVersion: policy.version,
                },
              });
            await tx.pricingPolicy.update({
              where: {
                fuelTypeId_currency: {
                  fuelTypeId: policy.fuelTypeId,
                  currency: policy.currency,
                },
              },
              data: {
                lastReferenceAt: reference.effectiveAt,
                lastReferenceId: reference.id,
                lastAppliedVersion: policy.version,
              },
            });
            return {
              changed: current?.unitPriceMinor !== target.unitPriceMinor,
              reason: 'verified_reference',
              referenceId: reference.id,
              policyVersion: policy.version,
            };
          },
        );
        counts[result.changed ? 'applied' : 'skipped']++;
        if (result.changed)
          logger.info('Automatic selling price committed', {
            event: 'pricing.auto_apply.succeeded',
            referenceId: result.referenceId,
            policyVersion: result.policyVersion,
            fuelTypeId: snapshot.fuelTypeId,
            currency: snapshot.currency,
          });
        else
          logger.debug('Automatic selling price unchanged', {
            event: 'pricing.auto_apply.skipped',
            reason: result.reason,
          });
      } catch (error) {
        counts.failed++;
        logger.warn('Automatic pricing preserved the last valid tariff', {
          event: 'pricing.auto_apply.failed',
          fuelTypeId: snapshot.fuelTypeId,
          currency: snapshot.currency,
          error,
        });
      }
    }
    return counts;
  },
};
