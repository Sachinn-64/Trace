import { z } from 'zod'

const databaseUrl = z.url({ protocol: /^postgres(ql)?$/ })
const redisUrl = z.url({ protocol: /^rediss?$/ }).refine((value) => {
  const url = new URL(value)
  return /^\/(?:\d+)?$|^$/.test(url.pathname) && !url.search && !url.hash
}, 'Expected a Redis database number and no query or fragment')

const service = z.object({
  DATABASE_URL: databaseUrl,
  REDIS_URL: redisUrl,
  LOG_LEVEL: z.enum(['trace', 'debug', 'info', 'warn', 'error', 'fatal', 'silent']).default('info'),
})

export const apiConfig = service.extend({
  API_HOST: z.string().trim().min(1).default('127.0.0.1'),
  API_PORT: z.coerce.number().int().min(1).max(65535).default(4000),
})
export const workerConfig = service.extend({
  WORKER_CONCURRENCY: z.coerce.number().int().min(1).max(32).default(2),
})
export const webConfig = z.object({
  TRACE_API_URL: z.url({ protocol: /^https?$/ }).default('http://127.0.0.1:4000'),
})

export function readConfig<T>(schema: z.ZodType<T>, env: NodeJS.ProcessEnv = process.env): T {
  const result = schema.safeParse(env)
  if (!result.success) {
    const fields = result.error.issues.map((issue) => issue.path.join('.'))
    throw new Error('Invalid environment variables: ' + fields.join(', '))
  }
  return result.data
}
