import { setTimeout as delay } from 'node:timers/promises'
import { Queue, Worker } from 'bullmq'
import { claimReview, dueReviews, finishReview, type Database, type ReviewOutcome } from '@trace/database'
import { GitHubFailure, type Retrieval } from '@trace/github/client'
import { reviewMessage, type ReviewMessage } from '@trace/shared/github'
import { redisOptions } from '@trace/shared/queue'

type ReadReview = (job: ReviewMessage) => Promise<Retrieval>

export async function processReview(db: Database, signal: ReviewMessage, read: ReadReview) {
  const claim = await claimReview(db, signal)
  if (!claim) return
  let outcome: ReviewOutcome
  try {
    outcome = { status: 'FETCHED', ...await read(claim.job) }
  } catch (error) {
    outcome = error instanceof GitHubFailure
      ? { status: error.disposition, reason: error.code, retryAt: error.retryAt }
      : { status: 'RETRY', reason: 'github_request_failed' }
  }
  await finishReview(db, claim, outcome)
}

export async function dispatchReviews(db: Database, enqueue: (job: ReviewMessage) => Promise<unknown>) {
  for (const job of await dueReviews(db)) {
    await enqueue(job)
    // Reoffer an unclaimed row even if Redis loses the previously accepted signal.
    await db.reviewJob.updateMany({
      where: { reviewId: job.reviewId, lease: null, nextDispatchAt: { lte: new Date() } },
      data: { nextDispatchAt: new Date(Date.now() + 10000) },
    })
  }
}

export function startReviews(db: Database, address: string, concurrency: number, read: ReadReview,
  report: (event: string) => void, queueName = 'trace-github-reviews') {
  const consumer = new Worker(queueName, async task => {
    const signal = reviewMessage.parse(task.data)
    if (task.name !== 'fetch' || task.id !== signal.reviewId) throw new Error('Invalid review job')
    await processReview(db, signal, read)
  }, { connection: redisOptions(address, 'worker'), concurrency })
  consumer.on('error', () => report('reviews.redis_error'))
  consumer.on('failed', () => report('reviews.job_error'))

  const stop = new AbortController()
  async function dispatch() {
    while (!stop.signal.aborted) {
      let producer: Queue<ReviewMessage> | undefined
      try {
        await dispatchReviews(db, async job => {
          if (!producer) {
            producer = new Queue(queueName, { connection: redisOptions(address, 'producer') })
            producer.on('error', () => report('reviews.enqueue_error'))
          }
          return producer.add('fetch', job, { jobId: job.reviewId, removeOnComplete: true, removeOnFail: true })
        })
      } catch {
        report('reviews.dispatch_failed')
      } finally {
        await producer?.close().catch(() => report('reviews.queue_close_failed'))
      }
      await delay(1000, undefined, { signal: stop.signal }).catch(() => {})
    }
  }
  const dispatching = dispatch()
  return async () => {
    stop.abort()
    await Promise.all([dispatching, consumer.close()])
  }
}
