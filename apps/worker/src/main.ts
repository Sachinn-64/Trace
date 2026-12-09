import type { Comparison } from '@trace/shared/comparison'
import { githubSnapshot, githubMergeBase } from '@trace/github/snapshot'
import { indexRevision } from './index-revision.js'
import { githubPublisher } from '@trace/github/publication'
import { startPublisher } from './publication.js'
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
async function loadGitHub() {
  if (!env.GITHUB_APP_ID || !env.GITHUB_PRIVATE_KEY_PATH) return null
  try {
    const pem = await readFile(env.GITHUB_PRIVATE_KEY_PATH, 'utf8')
    if (createPrivateKey(pem).asymmetricKeyType !== 'rsa') throw new Error()
    return { read: githubReader(env.GITHUB_APP_ID, pem),
      mergeBase: env.REPOSITORY_INDEX === 'compare' ? githubMergeBase(env.GITHUB_APP_ID, pem) : undefined,
      snapshot: env.REPOSITORY_INDEX !== 'off' ? githubSnapshot(env.GITHUB_APP_ID, pem) : null,
      publish: env.REVIEW_DELIVERY === 'publish' ? githubPublisher(env.GITHUB_APP_ID, pem) : null }
  } catch {
    throw new Error('Invalid GitHub App private key')
  }
}
const github = await loadGitHub()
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
const analyze = provider ? (diff: string | undefined, reserve: () => Promise<boolean>, active: () => Promise<boolean>, comparison?: Comparison) =>
  analyzeDiff(diff, provider, limits, reserve, env.REVIEW_DELIVERY === 'off' ? undefined : active, comparison) : undefined
const stopReviews = github
  ? startReviews(db, env.REDIS_URL, env.WORKER_CONCURRENCY, github.read, event => log.warn(event), undefined, analyze, Boolean(github.publish),
    github.snapshot ? indexRevision(db, github.snapshot, env.REVIEW_EXCLUDE_PATHS, github.mergeBase) : undefined)
  : undefined
const stopPublisher = github?.publish ? startPublisher(db, github.publish, () => log.error('publication.poll_failed')) : undefined
log.info({ index: env.REPOSITORY_INDEX, delivery: env.REVIEW_DELIVERY, enabled: Boolean(stopReviews), bugAnalysis: Boolean(analyze && stopReviews) }, 'reviews.configured')
onShutdown(log, async () => {
  await Promise.all([worker.close(), stopReviews?.(), stopPublisher?.()])
  await db.$disconnect()
})
