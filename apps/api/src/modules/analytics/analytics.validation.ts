import { z } from 'zod';
import {
  historicalFrom,
  historicalTo,
  validateHistoricalRange,
} from '../../utils/query.validation.js';
export const stationAnalyticsSchema = z
  .object({ from: historicalFrom.optional(), to: historicalTo.optional() })
  .strict()
  .superRefine(validateHistoricalRange);
export type StationAnalyticsInput = z.infer<typeof stationAnalyticsSchema>;

export const emptySchema = z.object({}).strict();
