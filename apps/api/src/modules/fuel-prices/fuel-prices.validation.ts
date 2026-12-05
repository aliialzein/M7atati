import { z } from 'zod';
import {
  positiveInteger,
  pageQuery,
  limitQuery,
  timestamp,
  calendarDate,
  historicalDate,
} from '../../utils/query.validation.js';

export const fuelCodeSchema = z.enum(['gasoline_95', 'diesel']);
export const dateSchema = calendarDate;
export const historySchema = z
  .object({
    fuel: fuelCodeSchema.optional(),
    from: historicalDate.optional(),
    to: historicalDate.optional(),
    page: pageQuery,
    limit: limitQuery,
  })
  .strict()
  .refine((q) => !q.from || !q.to || q.from <= q.to);
export const emptySchema = z.object({}).strict();
export type HistoryInput = z.infer<typeof historySchema>;

export const currencySchema = z.enum(['USD', 'LBP']);
export type Currency = z.infer<typeof currencySchema>;
export const decimalInput = z
  .string()
  .max(32)
  .regex(/^(0|[1-9]\d*)(\.\d+)?$/);
export const sellingPriceSchema = z
  .object({
    fuelTypeId: z.number().int().positive().max(2147483647),
    currency: currencySchema,
    unitPrice: decimalInput,
    effectiveAt: timestamp,
  })
  .strict();
export const sellingPriceQuery = z
  .object({
    fuelTypeId: positiveInteger.optional(),
    currency: currencySchema.optional(),
    period: z.enum(['all', 'history', 'scheduled']).default('all'),
    from: historicalDate.optional(),
    to: historicalDate.optional(),
    page: pageQuery,
    limit: limitQuery,
  })
  .strict()
  .refine(
    (value) => !value.from || !value.to || value.from <= value.to,
    'End date cannot be earlier than start date.',
  )
  .refine(
    (value) => value.period !== 'scheduled' || (!value.from && !value.to),
    'Historical filters cannot be combined with scheduled tariffs',
  );
export const currentSellingPriceQuery = z
  .object({ fuelTypeId: positiveInteger, currency: currencySchema })
  .strict();
export const pricingPolicySchema = z
  .object({
    fuelTypeId: z.number().int().positive().max(2147483647),
    currency: currencySchema,
    mode: z.enum(['MANUAL', 'AUTOMATIC']),
    version: z.number().int().min(0).max(2147483646),
    markupBps: z.number().int().min(0).max(100000).nullable().optional(),
    seriesKey: z.string().trim().min(1).max(256).nullable().optional(),
  })
  .strict()
  .superRefine((input, ctx) => {
    if (
      input.mode === 'AUTOMATIC' &&
      (input.currency !== 'LBP' || input.markupBps == null || !input.seriesKey)
    )
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message:
          'Automatic pricing requires LBP, an explicit reference series and markup in basis points.',
      });
  });
