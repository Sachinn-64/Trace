import type { Prisma } from '@prisma/client'
import type { GitHubEvent, Repo } from '@trace/shared/github'
import type { Database } from './index.js'

type Tx = Prisma.TransactionClient

export async function lockInstallation(tx: Tx, id: string) {
  // Lifecycle changes and webhook acceptance serialize only within one installation.
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${id}, 0))`
}

async function cancelJobs(tx: Tx, where: Prisma.ReviewWhereInput, reason: string) {
  await tx.publication.updateMany({ where: { review: where, status: { in: ['READY', 'SENDING'] } },
    data: { status: 'STALE', reason, lease: null } })
  const filter: Prisma.ReviewWhereInput = { ...where, status: { in: ['PENDING', 'FETCHING'] } }
  await tx.reviewJob.deleteMany({ where: { review: filter } })
  await tx.review.updateMany({ where: filter, data: { status: 'STALE', reason } })
}

async function saveRepository(tx: Tx, installationId: string, repo: Repo) {
  return tx.repository.upsert({
    where: { installationId_id: { installationId, id: repo.id } },
    create: { installationId, ...repo },
    update: { owner: repo.owner, name: repo.name },
  })
}

async function updateMembership(tx: Tx, installationId: string, repos: Repo[], enabled: boolean | null) {
  if (!repos.length) return
  // Installation events can contain thousands of repositories.
  const rows = JSON.stringify(repos)
  await tx.$executeRaw`
    INSERT INTO "Repository" ("installationId", "id", "owner", "name", "enabled")
    SELECT ${installationId}, r.id, r.owner, r.name, COALESCE(${enabled}::boolean, true)
    FROM jsonb_to_recordset(${rows}::jsonb) AS r(id text, owner text, name text)
    ON CONFLICT ("installationId", "id") DO UPDATE
    SET "owner" = EXCLUDED."owner", "name" = EXCLUDED."name",
        "enabled" = COALESCE(${enabled}::boolean, "Repository"."enabled")
  `
}

async function acceptPull(tx: Tx, event: Extract<GitHubEvent, { kind: 'pull_request' }>) {
  const installationId = event.installation.id
  const repository = await saveRepository(tx, installationId, event.repository)
  if (!repository.enabled) return
  const { number, pull_request: pr } = event
  const identity = { installationId, repositoryId: repository.id, number }
  const where = { installationId_repositoryId_number: identity }
  const previous = await tx.pullRequest.findUnique({ where })
  const updated = new Date(pr.updated_at)
  if (previous && previous.githubUpdatedAt > updated) return

  const shas = { baseSha: pr.base.sha, headSha: pr.head.sha }
  const observation = { ...shas, githubUpdatedAt: updated, state: pr.state }
  const pull = await tx.pullRequest.upsert({
    where, create: { ...identity, ...observation }, update: observation,
  })
  // GitHub timestamps have second precision. Tied events need a live PR check.
  const tied = previous?.githubUpdatedAt.getTime() === updated.getTime()
  if (!tied) {
    const filter = pr.state === 'closed' ? {} : { NOT: shas }
    await cancelJobs(tx, { pullRequestId: pull.id, ...filter }, pr.state === 'closed' ? 'pr_closed' : 'revision_changed')
    if (pr.state === 'closed') return
  }

  const revision = { pullRequestId: pull.id, ...shas, configVersion: 1 }
  const review = await tx.review.upsert({
    where: { pullRequestId_baseSha_headSha_configVersion: revision },
    create: revision, update: {},
  })
  const publication = await tx.publication.findUnique({ where: { reviewId: review.id } })
  if (publication) {
    // Keep the original analysis and remote IDs across reopen and redelivery.
    if (pr.state === 'open' && publication.status === 'STALE') await tx.publication.update({
      where: { id: publication.id }, data: { status: 'READY', reason: null, attempts: 0, availableAt: new Date() },
    })
    return
  }
  if (['FETCHED', 'ANALYZED', 'SKIPPED'].includes(review.status) && event.action !== 'reopened' && pr.state !== 'closed') return
  if (!await tx.reviewJob.findUnique({ where: { reviewId: review.id } })) {
    await tx.reviewIndex.deleteMany({ where: { reviewId: review.id } })
    await tx.bugAnalysis.deleteMany({ where: { reviewId: review.id } })
    await tx.review.update({ where: { id: review.id }, data: {
      status: 'PENDING', reason: null, diffSha256: null, diffBytes: null, title: null,
    } })
    await tx.reviewJob.create({ data: { reviewId: review.id } })
  }
}

export async function acceptDelivery(db: Database, id: string, event: GitHubEvent) {
  return db.$transaction(async tx => {
    const installationId = event.installation.id
    await lockInstallation(tx, installationId)
    const inserted = await tx.webhookDelivery.createMany({
      data: [{ id, event: event.kind, action: event.action }], skipDuplicates: true,
    })
    if (!inserted.count) return
    const installation = await tx.gitHubInstallation.upsert({
      where: { id: installationId }, create: { id: installationId }, update: {},
    })
    if (installation.status === 'DELETED') return
    if (event.kind === 'pull_request') {
      if (installation.status === 'ACTIVE') await acceptPull(tx, event)
      return
    }
    if (event.kind === 'installation') {
      if (event.action === 'created') {
        // A delayed creation event must preserve later membership removals.
        await updateMembership(tx, installationId, event.repositories, null)
        return
      }
      const status = event.action === 'deleted' ? 'DELETED' : event.action === 'suspend' ? 'SUSPENDED' : 'ACTIVE'
      await tx.gitHubInstallation.update({ where: { id: installationId }, data: { status } })
      if (status !== 'ACTIVE') await cancelJobs(tx, { pullRequest: { installationId } }, 'installation_inactive')
      return
    }
    await updateMembership(tx, installationId, event.repositories_added, true)
    await updateMembership(tx, installationId, event.repositories_removed, false)
    if (event.repositories_removed.length) {
      const ids = event.repositories_removed.map(repo => repo.id)
      await cancelJobs(tx, { pullRequest: { installationId, repositoryId: { in: ids } } }, 'repository_removed')
    }
  }, { timeout: 20000 })
}
