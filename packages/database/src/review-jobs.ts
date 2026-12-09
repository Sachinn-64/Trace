import { randomUUID } from 'node:crypto'
import type { Prisma } from '@prisma/client'
import type { ReviewMessage } from '@trace/shared/github'
import type { Database } from './index.js'
import { lockInstallation } from './deliveries.js'

const withRepository = { pullRequest: { include: { repository: true } } } as const
type StoredReview = Prisma.ReviewGetPayload<{ include: typeof withRepository }>
function message(review: StoredReview): ReviewMessage {
  const { repository, number } = review.pullRequest
  if (review.configVersion !== 1) throw new Error('Unsupported review configuration')
  return {
    reviewId: review.id, repositoryId: repository.id, installationId: repository.installationId,
    owner: repository.owner, name: repository.name, number, baseSha: review.baseSha,
    headSha: review.headSha, configVersion: review.configVersion,
  }
}

export async function dueReviews(db: Database) {
  const now = new Date()
  const rows = await db.reviewJob.findMany({
    where: { availableAt: { lte: now }, nextDispatchAt: { lte: now },
      review: { pullRequest: { repository: { enabled: true, installation: {
        status: 'ACTIVE', OR: [{ rateLimitedUntil: null }, { rateLimitedUntil: { lte: now } }],
      } } } },
    },
    include: { review: { include: withRepository } }, orderBy: { nextDispatchAt: 'asc' }, take: 32,
  })
  return rows.map(row => message(row.review))
}

export async function claimReview(db: Database, signal: ReviewMessage) {
  return db.$transaction(async tx => {
    await lockInstallation(tx, signal.installationId)
    const pending = await tx.reviewJob.findUnique({
      where: { reviewId: signal.reviewId }, include: { review: { include: withRepository } },
    })
    if (!pending || pending.availableAt > new Date()) return null
    const job = message(pending.review)
    if (job.installationId !== signal.installationId || job.repositoryId !== signal.repositoryId) return null
    const installation = await tx.gitHubInstallation.findUniqueOrThrow({ where: { id: job.installationId } })
    if (!pending.review.pullRequest.repository.enabled || installation.status !== 'ACTIVE') return null
    if (installation.rateLimitedUntil && installation.rateLimitedUntil > new Date()) return null
    if (pending.attempts >= 5) {
      await tx.reviewJob.delete({ where: { reviewId: job.reviewId } })
      await tx.review.update({ where: { id: job.reviewId }, data: { status: 'FAILED', reason: 'attempts_exhausted' } })
      return null
    }
    const lease = randomUUID()
    await tx.reviewJob.update({ where: { reviewId: job.reviewId }, data: {
      lease, availableAt: new Date(Date.now() + 120000), attempts: { increment: 1 },
    } })
    await tx.review.update({ where: { id: job.reviewId }, data: { status: 'FETCHING', reason: null } })
    return { job, lease, attempt: pending.attempts + 1 }
  })
}

type Claim = NonNullable<Awaited<ReturnType<typeof claimReview>>>
export type ReviewOutcome =
  | { status: 'FETCHED', title: string, diffSha256: string, diffBytes: number }
  | { status: 'STALE' | 'FAILED', reason: string }
  | { status: 'RETRY', reason: string, retryAt?: Date | undefined }

export async function finishReview(db: Database, claim: Claim, outcome: ReviewOutcome) {
  const { job, lease, attempt } = claim
  await db.$transaction(async tx => {
    await lockInstallation(tx, job.installationId)
    const where = { reviewId: job.reviewId, lease }
    if (!await tx.reviewJob.findFirst({ where })) return
    if (outcome.status === 'RETRY' && outcome.retryAt) {
      await tx.gitHubInstallation.updateMany({ where: { id: job.installationId,
        OR: [{ rateLimitedUntil: null }, { rateLimitedUntil: { lt: outcome.retryAt } }],
      }, data: { rateLimitedUntil: outcome.retryAt } })
    }
    if (outcome.status === 'RETRY' && attempt < 5) {
      const next = new Date(Math.max(outcome.retryAt?.getTime() ?? 0, Date.now() + 1000 * 2 ** (attempt - 1)))
      await tx.reviewJob.updateMany({ where, data: { lease: null, availableAt: next, nextDispatchAt: next } })
      await tx.review.update({ where: { id: job.reviewId }, data: { status: 'PENDING', reason: outcome.reason } })
      return
    }
    await tx.reviewJob.deleteMany({ where })
    const data = outcome.status === 'RETRY' ? { status: 'FAILED' as const, reason: outcome.reason } : outcome
    await tx.review.update({ where: { id: job.reviewId }, data })
  })
}
