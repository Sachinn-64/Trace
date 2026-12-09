import { randomUUID } from 'node:crypto'
import type { Database } from './index.js'
import { message } from './review-jobs.js'

export async function claimPublication(db: Database) {
  const now = new Date()
  return db.$transaction(async tx => {
    const due = { status: { in: ['READY', 'SENDING'] as ('READY' | 'SENDING')[] }, availableAt: { lte: now } }
    const row = await tx.publication.findFirst({
      where: { ...due, review: { pullRequest: { repository: { enabled: true, installation: {
        status: 'ACTIVE', OR: [{ rateLimitedUntil: null }, { rateLimitedUntil: { lte: now } }],
      } } } } },
      orderBy: { availableAt: 'asc' },
      include: { review: { include: { index: { select: { comparison: true } }, pullRequest: { include: { repository: true } },
        analysis: { include: { findings: { orderBy: { id: 'asc' } } } } } } },
    })
    if (!row) return null
    const lease = randomUUID()
    const claimed = await tx.publication.updateMany({ where: {
      id: row.id, ...due, lease: row.lease, attempts: row.attempts, intent: row.intent, remoteReviewId: row.remoteReviewId,
    },
      data: { status: 'SENDING', availableAt: new Date(Date.now() + 90000), lease, attempts: { increment: 1 } } })
    if (!claimed.count) return null
    return { id: row.id, lease, attempt: row.attempts + 1, intent: row.intent, job: message(row.review), comparison: row.review.index?.comparison,
      stage: row.remoteReviewId ? 'check' as const : 'review' as const, analysis: row.review.analysis! }
  })
}
export type PublicationClaim = NonNullable<Awaited<ReturnType<typeof claimPublication>>>

function active(claim: PublicationClaim) {
  return { id: claim.id, lease: claim.lease, status: 'SENDING' as const, availableAt: { gt: new Date() } }
}
export async function reserveWrite(db: Database, claim: PublicationClaim) {
  const result = await db.publication.updateMany({ where: { ...active(claim), intent: false,
    review: { status: 'ANALYZED', pullRequest: { state: 'open', baseSha: claim.job.baseSha, headSha: claim.job.headSha, repository: { enabled: true, installation: { status: 'ACTIVE' } } } },
  }, data: { intent: true } })
  return result.count === 1
}
export async function confirmWrite(db: Database, claim: PublicationClaim, remote: string) {
  await db.publication.updateMany({ where: active(claim), data: {
    ...(claim.stage === 'review' ? { remoteReviewId: remote, status: 'READY' } : { remoteCheckId: remote, status: 'PUBLISHED' }),
    lease: null, reason: null, availableAt: new Date(), intent: false, attempts: 0,
  } })
}

export async function deferPublication(db: Database, claim: PublicationClaim, reason: string,
  disposition: 'RETRY' | 'STALE' | 'FAILED', ambiguous: boolean, retryAt?: Date) {
  const retry = disposition === 'RETRY' && claim.attempt < 6
  const availableAt = new Date(Math.max(retryAt?.getTime() ?? 0, Date.now() + 2000 * 2 ** Math.min(claim.attempt, 6)))
  await db.$transaction(async tx => {
    const updated = await tx.publication.updateMany({ where: active(claim), data: {
      status: retry ? 'READY' : disposition === 'STALE' ? 'STALE' : ambiguous ? 'UNCERTAIN' : 'FAILED',
      lease: null, intent: ambiguous, reason, availableAt,
    } })
    if (updated.count && retryAt) await tx.gitHubInstallation.updateMany({ where: {
      id: claim.job.installationId, OR: [{ rateLimitedUntil: null }, { rateLimitedUntil: { lt: retryAt } }],
    }, data: { rateLimitedUntil: retryAt } })
  })
}
