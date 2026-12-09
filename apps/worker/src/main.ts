import { openAI } from '@trace/ai'
import { analyzeDiff } from '@trace/review-engine'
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
const provider = env.OPENAI_API_KEY && env.OPENAI_REVIEW_MODEL ? openAI(env.OPENAI_API_KEY, env.OPENAI_REVIEW_MODEL) : null
const limits = {
  contextBytes: env.REVIEW_CONTEXT_BYTES, outputTokens: env.REVIEW_OUTPUT_TOKENS, excludedPaths: env.REVIEW_EXCLUDE_PATHS,
  pricing: env.REVIEW_MAX_COST_USD && env.REVIEW_INPUT_USD_PER_MTOK && env.REVIEW_OUTPUT_USD_PER_MTOK ? {
    input: env.REVIEW_INPUT_USD_PER_MTOK, output: env.REVIEW_OUTPUT_USD_PER_MTOK, maxCost: env.REVIEW_MAX_COST_USD,
  } : undefined,
}
const analyze = provider ? (diff: string | undefined, reserve: () => Promise<boolean>) =>
  analyzeDiff(diff, provider, limits, reserve) : undefined
const stopReviews = readReview
  ? startReviews(db, env.REDIS_URL, env.WORKER_CONCURRENCY, readReview, event => log.warn(event), undefined, analyze)
  : undefined
log.info({ enabled: Boolean(stopReviews), bugAnalysis: Boolean(analyze && stopReviews) }, 'reviews.configured')
onShutdown(log, async () => {
  await Promise.all([worker.close(), stopReviews?.()])
  await db.$disconnect()
})
