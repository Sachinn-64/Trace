import { PrismaClient } from '@prisma/client'

export function openDatabase(url: string) {
  return new PrismaClient({ datasourceUrl: url })
}

export type Database = ReturnType<typeof openDatabase>

export async function checkDatabase(db: Database, githubEnabled = false) {
  // Reading the migrated table checks connectivity and detects missing migrations.
  await db.diagnosticReceipt.findFirst({ select: { id: true } })
  if (githubEnabled) await db.reviewJob.findFirst({ select: { reviewId: true } })
}

export async function recordCompletion(db: Database, id: string) {
  // Concurrent/retried deliveries preserve the first receipt and its timestamp.
  await db.diagnosticReceipt.createMany({ data: [{ id }], skipDuplicates: true })
}

export { acceptDelivery } from './deliveries.js'
export { claimReview, activeAnalysis, reserveAnalysis, dueReviews, finishReview, type ReviewOutcome } from './review-jobs.js'
export { claimPublication, reserveWrite, confirmWrite, deferPublication, type PublicationClaim } from './publication.js'
export { cachedSymbols, reviewCallers } from './snapshots.js'
