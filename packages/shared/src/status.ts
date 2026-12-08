import { z } from 'zod'

const condition = z.enum(['up', 'down'])
export const readinessSchema = z.object({
  status: z.enum(['ready', 'unavailable']),
  checks: z.object({ postgres: condition, redis: condition }),
})
export type Readiness = z.infer<typeof readinessSchema>
