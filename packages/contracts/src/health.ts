import { z } from 'zod';

export const livenessResponseSchema = z.object({
  status: z.literal('ok'),
});
export type LivenessResponse = z.infer<typeof livenessResponseSchema>;

const dependencyStatusSchema = z.enum(['ok', 'unavailable']);

export const readinessResponseSchema = z.object({
  status: dependencyStatusSchema,
  checks: z.object({
    database: dependencyStatusSchema,
  }),
});
export type ReadinessResponse = z.infer<typeof readinessResponseSchema>;
