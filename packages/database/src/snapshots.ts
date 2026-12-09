import type { Prisma } from '@prisma/client'
import type { ReviewMessage } from '@trace/shared/github'
import type { IndexResult } from '@trace/shared/snapshot'
import type { Database } from './index.js'

function identity(job: ReviewMessage, profile: string) {
  return { installationId: job.installationId, repositoryId: job.repositoryId, headSha: job.headSha, profile }
}

export async function cachedSymbols(db: Database, job: ReviewMessage, profile: string) {
  return db.repositorySnapshot.findUnique({ where: { installationId_repositoryId_headSha_profile: identity(job, profile) },
    select: { id: true, files: { select: { symbols: { select: { ordinal: true, path: true, startLine: true, endLine: true } } } } } })
}

// finishReview already holds the installation lock and has checked the review lease.
export async function saveIndex(tx: Prisma.TransactionClient, job: ReviewMessage, result: IndexResult) {
  const { reviewId } = job
  await tx.reviewIndex.deleteMany({ where: { reviewId } })
  if ('reason' in result) {
    await tx.reviewIndex.create({ data: { reviewId, skipReason: result.reason } })
    return
  }
  const key = identity(job, result.profile)
  let snapshot = await tx.repositorySnapshot.findUnique({ where: { installationId_repositoryId_headSha_profile: key } })
  if (!snapshot) {
    if (!('graph' in result.snapshot)) throw new Error('missing_review_snapshot')
    snapshot = await tx.repositorySnapshot.create({ data: key })
    const snapshotId = snapshot.id
    const { files, symbols, calls } = result.snapshot.graph
    await tx.repositoryFile.createMany({ data: files.map(f => ({ ...f, snapshotId })) })
    await tx.codeSymbol.createMany({ data: symbols.map(s => ({ ...s, snapshotId })) })
    await tx.callSite.createMany({ data: calls.map(c => ({ ...c, snapshotId })) })
  }
  await tx.reviewIndex.create({ data: { reviewId, snapshotId: snapshot.id, ...(result.comparison && { comparison: result.comparison }) } })
  await tx.changedSymbol.createMany({ data: result.targets.map(ordinal => ({ reviewId, snapshotId: snapshot.id, ordinal })) })
}

export async function reviewCallers(db: Database, scope: Pick<ReviewMessage, 'installationId' | 'repositoryId' | 'reviewId'>) {
  const { reviewId, installationId, repositoryId } = scope
  const row = await db.reviewIndex.findFirst({ where: { reviewId, review: { pullRequest: {
    installationId, repositoryId, repository: { enabled: true, installation: { status: 'ACTIVE' } },
  } } }, select: {
    skipReason: true, comparison: true, review: { select: { headSha: true } }, _count: { select: { changed: true } },
    changed: { orderBy: { ordinal: 'asc' }, take: 50, select: { symbol: { select: {
      name: true, path: true, startLine: true, endLine: true, _count: { select: { calls: true } },
      calls: { orderBy: [{ path: 'asc' }, { line: 'asc' }, { column: 'asc' }], take: 20, select: { path: true, line: true, column: true } },
    } } } },
  } })
  if (!row) return null
  return { headSha: row.review.headSha, skipReason: row.skipReason, totalChanged: row._count.changed,
    ...(row.comparison && { comparison: row.comparison }),
    changed: row.changed.map(({ symbol: { _count, calls, ...decl } }) => ({ ...decl, totalCallSites: _count.calls, calls })) }
}
