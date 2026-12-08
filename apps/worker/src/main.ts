import { Worker } from 'bullmq'
import { openDatabase } from '@trace/database'
import { workerConfig, readConfig } from '@trace/shared/config'
import { queueName, redisOptions } from '@trace/shared/queue'
import { createLogger, onShutdown } from '@trace/shared/runtime'
import { processor } from './processor.js'

const env = readConfig(workerConfig)
const log = createLogger('worker', env.LOG_LEVEL)
const db = openDatabase(env.DATABASE_URL)
const worker = new Worker(queueName, processor(db), {
  connection: redisOptions(env.REDIS_URL, 'worker'),
  concurrency: env.WORKER_CONCURRENCY,
})
worker.on('ready', () => log.info({ queue: queueName }, 'worker.ready'))
worker.on('completed', (job) => log.info({ id: job.id }, 'job.completed'))
worker.on('failed', (job) => log.warn({ attempts: job?.attemptsMade }, 'job.failed'))
worker.on('error', () => log.error('worker.connection_error'))
onShutdown(log, async () => {
  await worker.close()
  await db.$disconnect()
})
