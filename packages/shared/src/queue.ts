import { Queue, type ConnectionOptions } from 'bullmq'
import { z } from 'zod'

export const queueName = 'trace-diagnostics'
export const jobName = 'connectivity'
export const diagnostic = z.object({ id: z.uuid() }).strict()
export type Diagnostic = z.infer<typeof diagnostic>

export function redisOptions(address: string, role: 'worker' | 'producer' | 'probe') {
  const url = new URL(address)
  return {
    host: url.hostname.replace(/^\[|\]$/g, ''),
    port: Number(url.port || 6379),
    username: decodeURIComponent(url.username),
    password: decodeURIComponent(url.password),
    db: Number(url.pathname.slice(1) || 0),
    ...(url.protocol === 'rediss:' ? { tls: {} } : {}),
    connectTimeout: 3000,
    maxRetriesPerRequest: role === 'worker' ? null : 1,
    ...(role === 'probe' ? { enableOfflineQueue: false, commandTimeout: 2000 } : {}),
    ...(role === 'producer' ? { commandTimeout: 5000, retryStrategy: () => null } : {}),
  } satisfies ConnectionOptions
}

export function createDiagnosticQueue(address: string) {
  return new Queue<Diagnostic>(queueName, {
    connection: redisOptions(address, 'producer'),
    defaultJobOptions: {
      attempts: 3,
      backoff: { type: 'exponential', delay: 500 },
      removeOnComplete: { age: 86400, count: 1000 },
      removeOnFail: { age: 604800, count: 1000 },
    },
  })
}
