import { Decimal } from '@prisma/client/runtime/client';
import type { Prisma } from '../../generated/prisma/client.js';
import { prisma } from '../../database/prisma.js';
import { HttpError } from '../../types/http-error.js';
import { logger } from '../../utils/logger.js';
import { businessToday } from '../../utils/query.validation.js';
import { logCommitted } from '../../utils/log-operation.js';
import { employeeOrdersRepository } from '../orders/orders.repository.js';
import { moneyMinor, moneyString } from '../orders/orders.pricing.js';
import type { AuthContext } from '../auth/auth.types.js';
import { pricingPolicySchema } from './fuel-prices.validation.js';
import { priceSelect, referencePrice } from './fuel-prices.types.js';
import { sellingPriceSelect } from './fuel-prices.repository.js';
import type { z } from 'zod';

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
