import { readFile } from 'node:fs/promises'
import { createPrivateKey } from 'node:crypto'
import { githubReader } from '@trace/github/client'
import { startReviews } from './reviews.js'
import { Worker } from 'bullmq'
import { openDatabase } from '@trace/database'
import { workerConfig, readConfig } from '@trace/shared/config'
import { queueName, redisOptions } from '@trace/shared/queue'
import { createLogger, onShutdown } from '@trace/shared/runtime'
import { processor } from './processor.js'

const env = readConfig(workerConfig)
const log = createLogger('worker', env.LOG_LEVEL)
async function loadReader() {
  if (!env.GITHUB_APP_ID || !env.GITHUB_PRIVATE_KEY_PATH) return null
  try {
    const pem = await readFile(env.GITHUB_PRIVATE_KEY_PATH, 'utf8')
    if (createPrivateKey(pem).asymmetricKeyType !== 'rsa') throw new Error()
    return githubReader(env.GITHUB_APP_ID, pem)
  } catch {
    throw new Error('Invalid GitHub App private key')
  }
}
const readReview = await loadReader()
const db = openDatabase(env.DATABASE_URL)
const worker = new Worker(queueName, processor(db), {
  connection: redisOptions(env.REDIS_URL, 'worker'),
  concurrency: env.WORKER_CONCURRENCY,
})
worker.on('ready', () => log.info({ queue: queueName }, 'worker.ready'))
worker.on('completed', (job) => log.info({ id: job.id }, 'job.completed'))
worker.on('failed', (job) => log.warn({ attempts: job?.attemptsMade }, 'job.failed'))
worker.on('error', () => log.error('worker.connection_error'))
const stopReviews = readReview
  ? startReviews(db, env.REDIS_URL, env.WORKER_CONCURRENCY, readReview, event => log.warn(event))
  : undefined
log.info({ enabled: Boolean(stopReviews) }, 'reviews.configured')
onShutdown(log, async () => {
  await Promise.all([worker.close(), stopReviews?.()])
  await db.$disconnect()
})
