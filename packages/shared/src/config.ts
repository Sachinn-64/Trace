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
  GITHUB_WEBHOOK_SECRET: z.string().min(1).optional(),
  API_HOST: z.string().trim().min(1).default('127.0.0.1'),
  API_PORT: z.coerce.number().int().min(1).max(65535).default(4000),
})
export const workerConfig = service.extend({
  GITHUB_APP_ID: z.string().regex(/^[1-9]\d*$/).optional(),
  GITHUB_PRIVATE_KEY_PATH: z.string().min(1).optional(),
  REPOSITORY_INDEX: z.enum(['off', 'on', 'compare']).default('off'),
  REVIEW_DELIVERY: z.enum(['off', 'validate', 'publish']).default('off'),
  OPENAI_API_KEY: z.string().trim().min(1).optional(),
  OPENAI_REVIEW_MODEL: z.string().trim().min(1).optional(),
  REVIEW_CONTEXT_BYTES: z.coerce.number().int().min(1024).max(128000).default(24000),
  REVIEW_OUTPUT_TOKENS: z.coerce.number().int().min(256).max(8192).default(2048),
  REVIEW_EXCLUDE_PATHS: z.string().default('').transform(value => value.split(',').map(s => s.trim()).filter(Boolean)),
  REVIEW_INPUT_USD_PER_MTOK: z.coerce.number().positive().optional(),
  REVIEW_OUTPUT_USD_PER_MTOK: z.coerce.number().positive().optional(),
  REVIEW_MAX_COST_USD: z.coerce.number().positive().optional(),
  WORKER_CONCURRENCY: z.coerce.number().int().min(1).max(32).default(2),
}).refine(value => Boolean(value.GITHUB_APP_ID) === Boolean(value.GITHUB_PRIVATE_KEY_PATH), {
  path: ['GITHUB_PRIVATE_KEY_PATH'], message: 'Configure both GitHub App settings',
}).refine(value => value.REPOSITORY_INDEX === 'off' || Boolean(value.GITHUB_APP_ID), {
  path: ['REPOSITORY_INDEX'], message: 'Indexing requires a configured GitHub App',
}).refine(value => value.REVIEW_DELIVERY === 'off' || Boolean(value.OPENAI_API_KEY && value.GITHUB_APP_ID), {
  path: ['REVIEW_DELIVERY'], message: 'Validation and publishing require configured GitHub and AI credentials',
}).refine(value => Boolean(value.OPENAI_API_KEY) === Boolean(value.OPENAI_REVIEW_MODEL), {
  path: ['OPENAI_REVIEW_MODEL'], message: 'Configure a key and a model together',
}).refine(value => {
  const prices = [value.REVIEW_INPUT_USD_PER_MTOK, value.REVIEW_OUTPUT_USD_PER_MTOK, value.REVIEW_MAX_COST_USD]
  return prices.every(p => p === undefined) || prices.every(p => p !== undefined)
}, { path: ['REVIEW_MAX_COST_USD'], message: 'Configure both rates and the spending ceiling together' })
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
