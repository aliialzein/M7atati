import { z } from 'zod';

import { registerSchema } from '../auth/auth.validation.js';
import { roles } from './users.types.js';
import {
  directorySearch,
  pageQuery,
  limitQuery,
} from '../../utils/query.validation.js';

const positiveInteger = z
  .string()
  .regex(/^[1-9]\d*$/)
  .transform(Number)
  .refine((value) => Number.isSafeInteger(value) && value <= 2147483647);
export const userIdSchema = positiveInteger;
const role = z.enum(roles);

export const listUsersSchema = z
  .object({
    page: pageQuery,
    limit: limitQuery,
    search: directorySearch.optional(),
    role: role.optional(),
    stationId: positiveInteger.optional(),
    unassigned: z.literal('true').optional(),
    isActive: z
      .enum(['true', 'false'])
      .transform((value) => value === 'true')
      .optional(),
  })
  .strict()
  .refine(
    (value) => !(value.stationId && value.unassigned),
    'Choose a station or unassigned, not both',
  );

const stationId = z.number().int().positive().max(2147483647).nullable();
export const createUserSchema = registerSchema
  .extend({
    role,
    stationId: stationId.optional(),
  })
  .strict();
export const updateUserSchema = z
  .object({
    name: registerSchema.shape.name.optional(),
    role: role.optional(),
    stationId: stationId.optional(),
  })
  .strict()
  .refine((value) => Object.keys(value).length > 0);
export const userStatusSchema = z.object({ isActive: z.boolean() }).strict();
export const transferUserSchema = z
  .object({ stationId: stationId.unwrap() })
  .strict();

export type ListUsersInput = z.infer<typeof listUsersSchema>;
export type CreateUserInput = z.infer<typeof createUserSchema>;
export type UpdateUserInput = z.infer<typeof updateUserSchema>;
