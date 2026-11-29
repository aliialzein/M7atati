import { z } from 'zod';
import { timestamp } from '../../utils/query.validation.js';
import { historicalReportRange } from '../attendance/attendance.validation.js';

export const stationAnalyticsSchema = z
  .object({
    from: timestamp.optional(),
    to: timestamp.optional(),
  })
  .strict()
  .refine((value) => !value.from || !value.to || value.from < value.to)
  .refine((value) => historicalReportRange(value), {
    message:
      'Historical analytics ranges cannot be in the future (Asia/Beirut)',
  });

export type StationAnalyticsInput = z.infer<typeof stationAnalyticsSchema>;
