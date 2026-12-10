import { readFileSync } from 'node:fs'
import { analyzeDiff } from '../../packages/review-engine/src/index.js'
import { openAI } from '../../packages/ai/src/index.js'
import { execFileSync } from 'node:child_process'
import { createHash, createHmac, generateKeyPairSync, randomBytes, randomUUID } from 'node:crypto'
import { once } from 'node:events'
import type { AddressInfo } from 'node:net'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { reviewCallers, acceptDelivery, claimReview, reserveAnalysis, dueReviews, finishReview, openDatabase } from '@trace/database'
import { readConfig, workerConfig } from '@trace/shared/config'
import { githubReader } from '../../packages/github/src/client.js'
import { createApp } from '../../apps/api/src/app.js'
import { dispatchReviews, processReview, startReviews } from '../../apps/worker/src/reviews.js'

import { indexRevision } from '../../apps/worker/src/index-revision.js'
import { publishNext } from '../../apps/worker/src/publication.js'
import { githubPublisher } from '../../packages/github/src/publication.js'

const env = readConfig(workerConfig)
const schema = 'test_github_' + randomBytes(8).toString('hex')
const url = new URL(env.DATABASE_URL)
url.searchParams.set('schema', schema)
const db = openDatabase(url.href)
const secret = randomBytes(32).toString('hex')
const app = createApp({ redis: async () => 1, postgres: async () => 1, github: {
  secret, accept: (id, event) => acceptDelivery(db, id, event), onError: () => {},
} })
let server: ReturnType<typeof app.listen>
let endpoint: string
beforeAll(async () => {
  execFileSync('pnpm', ['--filter', '@trace/database', 'exec', 'prisma', 'migrate', 'deploy'], {
    env: { ...process.env, DATABASE_URL: url.href }, stdio: 'pipe',
  })
  server = app.listen(0, '127.0.0.1')
  await once(server, 'listening')
  endpoint = 'http://127.0.0.1:' + (server.address() as AddressInfo).port + '/webhooks/github'
}, 60000)
afterAll(async () => {
  if (server) await new Promise<void>(resolve => server.close(() => resolve()))
  // schema is generated above for this test run only.
  await db.$executeRawUnsafe('DROP SCHEMA IF EXISTS "' + schema + '" CASCADE')
  await db.$disconnect()
})
function send(event: string, payload: unknown, delivery = randomUUID(), signedBody?: string) {
  const body = typeof payload === 'string' ? payload : JSON.stringify(payload)
  return fetch(endpoint, { method: 'POST', body, headers: {
    'content-type': 'application/json', 'x-github-event': event, 'x-github-delivery': delivery,
    'x-hub-signature-256': 'sha256=' + createHmac('sha256', secret).update(signedBody ?? body).digest('hex'),
  } })
}
function pr(installation: number, action = 'opened', head = 'b', updated = '2026-12-01T01:00:00Z') {
  return { installation: { id: installation }, repository: { id: 21, full_name: 'samples/demo' }, number: 5, action,
    pull_request: { state: action === 'closed' ? 'closed' : 'open', updated_at: updated,
      base: { sha: 'a'.repeat(40), repo: { id: 21 } }, head: { sha: head.repeat(40) } } }
}
const fetched = { title: 'Example pull request', diffBytes: 0, diffSha256: '0'.repeat(64) }

it('verifies bytes before parsing or accepting deliveries', async () => {
  expect((await send('pull_request', 'invalid JSON', randomUUID(), 'different')).status).toBe(401)
  expect((await send('pull_request', 'invalid JSON')).status).toBe(400)
  expect((await send('pull_request', { action: 'opened' })).status).toBe(400)
  expect((await send('ping', {})).status).toBe(204)
  expect(await db.webhookDelivery.count()).toBe(0)
})

it('accepts once during queue unavailability and dispatches the stored job through Redis', async () => {
  const id = randomUUID()
  const payload = pr(101)
  const responses = await Promise.all([send('pull_request', payload, id), send('pull_request', payload, id)])
  expect(responses.map(r => r.status)).toEqual([202, 202])
  expect(await db.webhookDelivery.count({ where: { id } })).toBe(1)
  await send('pull_request', payload)
  expect(await db.reviewJob.count()).toBe(1)
  await expect(dispatchReviews(db, async () => { throw new Error('queue offline') })).rejects.toThrow()
  expect(await db.reviewJob.count()).toBe(1)
  const pem = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ type: 'pkcs8', format: 'pem' }).toString()
  const read = vi.fn(githubReader('100', pem, async endpoint => {
    const path = new URL(String(endpoint)).pathname
    if (path === '/app/installations/101/access_tokens') return Response.json({
      token: 'fixture-token', expires_at: new Date(Date.now() + 3600000).toISOString(),
      permissions: { contents: 'read', pull_requests: 'read' },
    })
    if (path === '/repos/samples/demo/pulls/5') return Response.json({
      ...payload.pull_request, number: 5, title: 'Update parser',
    })
    if (path === '/repos/samples/demo/compare/' + payload.pull_request.base.sha + '...' + payload.pull_request.head.sha)
      return new Response('example diff')
    return new Response(null, { status: 404 })
  }))
  const close = startReviews(db, env.REDIS_URL, 2, read, () => {}, schema)
  try {
    await expect.poll(() => db.review.count({ where: { status: 'FETCHED' } }), { timeout: 10000 }).toBe(1)
    expect(read).toHaveBeenCalledOnce()
    expect(await db.review.findFirstOrThrow()).toMatchObject({ title: 'Update parser', diffBytes: 12 })
    expect(await db.reviewJob.count()).toBe(0)
  } finally { await close() }
})

it('fences obsolete workers, ignores older events and reopens the same revision', async () => {
  await send('pull_request', pr(102))
  const [first] = await dueReviews(db)
  const old = await claimReview(db, first!)
  await send('pull_request', pr(102, 'synchronize', 'c', '2026-12-01T01:00:02Z'))
  await send('pull_request', pr(102, 'opened'))
  await finishReview(db, old!, { status: 'FETCHED', ...fetched })
  expect(await db.review.findUnique({ where: { id: first!.reviewId } })).toMatchObject({ status: 'STALE', diffSha256: null })
  const [next] = await dueReviews(db)
  expect(next?.headSha).toBe('c'.repeat(40))
  await send('pull_request', pr(102, 'closed', 'c', '2026-12-01T01:00:03Z'))
  expect(await dueReviews(db)).toHaveLength(0)
  await send('pull_request', pr(102, 'reopened', 'c', '2026-12-01T01:00:04Z'))
  expect((await dueReviews(db))[0]?.reviewId).toBe(next!.reviewId)
  await send('installation', { action: 'deleted', installation: { id: 102 } })
})

it('prevents a removed repository from finishing or a deleted installation from being resurrected', async () => {
  const payload = pr(103)
  const installation = payload.installation
  await send('installation', { installation, action: 'created', repositories: [payload.repository] })
  await send('pull_request', payload)
  const [job] = await dueReviews(db)
  const claim = await claimReview(db, job!)
  await send('installation_repositories', { installation, action: 'removed', repositories_added: [],
    repositories_removed: [payload.repository] })
  await finishReview(db, claim!, { status: 'FETCHED', ...fetched })
  expect(await db.review.findUnique({ where: { id: job!.reviewId } })).toMatchObject({ status: 'STALE', reason: 'repository_removed' })
  await send('pull_request', payload)
  expect(await dueReviews(db)).toHaveLength(0)
  await send('installation_repositories', { installation, action: 'added', repositories_added: [payload.repository], repositories_removed: [] })
  await send('pull_request', payload)
  expect(await dueReviews(db)).toHaveLength(1)
  await send('installation', { installation, action: 'suspend' })
  expect(await dueReviews(db)).toHaveLength(0)
  await send('installation', { installation, action: 'unsuspend' })
  await send('pull_request', payload)
  expect(await dueReviews(db)).toHaveLength(1)
  await send('installation', { installation, action: 'deleted' })
  await send('installation', { installation, action: 'created', repositories: [payload.repository] })
  await send('pull_request', payload)
  expect(await dueReviews(db)).toHaveLength(0)
})

it('reclaims an expired lease and persists an installation-wide rate limit across worker restarts', async () => {
  await send('pull_request', pr(104))
  const [job] = await dueReviews(db)
  const first = await claimReview(db, job!)
  expect(await claimReview(db, job!)).toBeNull()
  await db.reviewJob.update({ where: { reviewId: job!.reviewId }, data: { availableAt: new Date(0) } })
  const second = await claimReview(db, job!)
  expect(second?.attempt).toBe(2)
  await finishReview(db, first!, { status: 'FETCHED', ...fetched })
  expect(await db.reviewJob.count({ where: { lease: second!.lease } })).toBe(1)
  const retryAt = new Date(Date.now() + 120000)
  await finishReview(db, second!, { status: 'RETRY', retryAt, reason: 'github_throttled_or_forbidden' })
  const anotherPr = { ...pr(104), number: 6 }
  await send('pull_request', anotherPr)
  expect(await dueReviews(db)).toHaveLength(0)
  expect(await db.gitHubInstallation.findUnique({ where: { id: '104' } })).toMatchObject({ rateLimitedUntil: retryAt })
  await send('installation', { installation: { id: 104 }, action: 'deleted' })
})

it('persists a diff-only finding through BullMQ and ignores duplicate completion signals', async () => {
  const payload = pr(105)
  const patch = readFileSync(new URL('../fixtures/inventory.diff', import.meta.url), 'utf8')
  const signal = randomUUID()
  await send('pull_request', payload, signal)
  const provider = openAI('test-key', 'test-model', async () => Response.json({
    status: 'completed', model: 'test-snapshot', usage: { input_tokens: 420, output_tokens: 83 },
    output: [{ type: 'message', content: [{ type: 'output_text', text: JSON.stringify({ findings: [{
      path: 'src/inventory.ts', side: 'RIGHT', startLine: 5, endLine: 5, evidence: '  return stock > requested',
      title: 'Exact-stock reservations fail', severity: 'MEDIUM', description: 'Requesting the available quantity fails.',
      suggestedFix: 'Use >= instead of >.', confidence: 0.8, related: [],
    }] }) }] }],
  }))
  const generate = vi.spyOn(provider, 'generate')
  const read = async () => ({ ...fetched, diffText: patch, diffBytes: Buffer.byteLength(patch),
    diffSha256: createHash('sha256').update(patch).digest('hex') })
  const close = startReviews(db, env.REDIS_URL, 2, read, () => {}, schema, (diff, reserve) =>
    analyzeDiff(diff, provider, { contextBytes: 24000, outputTokens: 2048, excludedPaths: [] }, reserve))
  try {
    await expect.poll(() => db.finding.count(), { timeout: 10000 }).toBe(1)
    const analysis = await db.bugAnalysis.findFirstOrThrow({ include: { review: true, findings: true } })
    expect(analysis).toMatchObject({ model: 'test-snapshot', promptVersion: 'bug-diff-v1', inputTokens: 420,
      review: { status: 'ANALYZED', headSha: payload.pull_request.head.sha },
      findings: [{ path: 'src/inventory.ts', startLine: 5, validationStatus: 'EVIDENCE_MATCHED' }] })
    await send('pull_request', payload, signal)
    await send('pull_request', payload)
    expect(await db.reviewJob.count({ where: { reviewId: analysis.reviewId } })).toBe(0)
    expect(generate).toHaveBeenCalledOnce()
  } finally { await close() }
})

it('never repeats an ambiguous paid call after a crash or commits results after cancellation', async () => {
  await send('pull_request', pr(106))
  const [job] = await dueReviews(db)
  const claim = await claimReview(db, job!)
  expect(await reserveAnalysis(db, claim!)).toBe(true)
  expect(await reserveAnalysis(db, claim!)).toBe(false)
  await db.reviewJob.update({ where: { reviewId: job!.reviewId }, data: { availableAt: new Date(0) } })
  expect(await claimReview(db, job!)).toBeNull()
  expect(await db.review.findUnique({ where: { id: job!.reviewId } })).toMatchObject({ status: 'FAILED', reason: 'analysis_interrupted' })
  await send('pull_request', pr(107))
  const [next] = await dueReviews(db)
  const active = await claimReview(db, next!)
  await send('installation', { installation: { id: 107 }, action: 'deleted' })
  expect(await reserveAnalysis(db, active!)).toBe(false)
  await finishReview(db, active!, { status: 'SKIPPED', reason: 'context_budget', ...fetched })
  expect(await db.review.findUnique({ where: { id: next!.reviewId } })).toMatchObject({ status: 'STALE' })
})

it('releases the model reservation only on a confirmed rate-limit rejection', async () => {
  await send('pull_request', pr(108))
  const [job] = await dueReviews(db)
  const claim = await claimReview(db, job!)
  expect(await reserveAnalysis(db, claim!)).toBe(true)
  const retryAt = new Date(Date.now() + 120000)
  await finishReview(db, claim!, { status: 'RETRY', reason: 'provider_http_429', retryAt, providerRejected: true })
  expect(await db.reviewJob.findUnique({ where: { reviewId: job!.reviewId } })).toMatchObject({
    aiStartedAt: null, availableAt: retryAt, lease: null, attempts: 1,
  })
  expect(await db.gitHubInstallation.findUnique({ where: { id: '108' } })).toMatchObject({ rateLimitedUntil: null })
})

const patch = readFileSync(new URL('../fixtures/inventory.diff', import.meta.url), 'utf8')
const pem = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ type: 'pkcs8', format: 'pem' }).toString()

async function preparePublication(installation: number, supported = true) {
  await send('pull_request', pr(installation))
  const job = (await dueReviews(db)).find(j => j.installationId === String(installation))!
  const finding = { path: 'src/inventory.ts', side: 'RIGHT', startLine: 5, endLine: 5, evidence: '  return stock > requested',
    title: 'Exact-stock reservations fail', severity: 'MEDIUM', description: 'The equality case returns false.',
    suggestedFix: 'Restore the inclusive comparison.', confidence: 0.8, related: [] }
  const generate = vi.fn()
    .mockResolvedValueOnce({ model: 'fixture', inputTokens: 20, outputTokens: 40, value: { findings: [finding] } })
    .mockResolvedValueOnce({ model: 'fixture', inputTokens: 35, outputTokens: 24, value: { verdicts: [{
      index: 0, decision: supported ? 'SUPPORTED' : 'INCONCLUSIVE', rationale: 'Fixture assessment.',
      changedLine: 5, quote: finding.evidence,
    }] } })
  await processReview(db, job, async () => ({ ...fetched, diffText: patch }),
    (diff, reserve, active) => analyzeDiff(diff, { name: 'test', generate },
      { contextBytes: 24000, outputTokens: 2048, excludedPaths: [] }, reserve, active), true)
  expect(generate).toHaveBeenCalledTimes(2)
  const where = { reviewId: job.reviewId }
  return { job, state: () => db.publication.findUniqueOrThrow({ where }),
    due: () => db.publication.update({ where, data: { availableAt: new Date(0) } }) }
}

function publisherFor(installation: number, handle: typeof fetch, currentHead?: () => string) {
  const payload = pr(installation)
  return githubPublisher('11', pem, async (url, init) => {
    const path = new URL(String(url)).pathname
    if (path.endsWith('/access_tokens')) return Response.json({ token: 'fixture-token',
      expires_at: new Date(Date.now() + 3600000).toISOString(), permissions: { checks: 'write', pull_requests: 'write' } })
    if (path === '/app') return Response.json({ id: 11, slug: 'trace-fixture' })
    if (path.endsWith('/pulls/5')) {
      if (new Headers(init?.headers).get('accept')?.includes('diff')) return new Response(patch)
      return Response.json({ ...payload.pull_request, head: { sha: currentHead?.() ?? payload.pull_request.head.sha },
        number: 5, title: 'Test reservation behavior' })
    }
    return handle(url, init)
  })
}

it('recovers both accepted writes after losing their responses and preserves remote IDs across redelivery', async () => {
  const review = await preparePublication(109)
  let reviewBody = '', externalId = ''
  const connect = publisherFor(109, async (url, init) => {
    const isReview = String(url).includes('/reviews')
    if (init?.method === 'POST') {
      const body = JSON.parse(String(init.body))
      if (isReview) {
        expect(reviewBody).toBe('')
        expect(body.comments).toMatchObject([{ path: 'src/inventory.ts', side: 'RIGHT', line: 5 }])
        reviewBody = body.body
      } else {
        expect(externalId).toBe('')
        expect(body.output.annotations).toMatchObject([{ start_line: 5, annotation_level: 'notice' }])
        externalId = body.external_id
      }
      throw new Error('Lost response after remote acceptance')
    }
    return isReview ? Response.json([{ id: 70, body: reviewBody, user: { login: 'trace-fixture[bot]' },
      commit_id: review.job.headSha, state: 'COMMENTED' }]) : Response.json({ check_runs: [
      { id: 71, head_sha: review.job.headSha, app: { id: 11 }, external_id: externalId },
    ] })
  })
  await publishNext(db, connect)
  expect(await review.state()).toMatchObject({ status: 'READY', intent: true, remoteReviewId: null })
  await review.due()
  await publishNext(db, connect)
  expect(await review.state()).toMatchObject({ status: 'READY', intent: false, remoteReviewId: '70' })
  await publishNext(db, connect)
  expect(await review.state()).toMatchObject({ intent: true, remoteCheckId: null })
  await review.due()
  await publishNext(db, connect)
  await send('pull_request', pr(109))
  expect(await review.state()).toMatchObject({ status: 'PUBLISHED', remoteReviewId: '70', remoteCheckId: '71' })
  expect(await publishNext(db, connect)).toBe(false)
})

it('checks the live head again after resolving inline locations and before writing', async () => {
  const review = await preparePublication(110)
  const handle = vi.fn(async () => Response.json({ id: 1 }))
  let reads = 0
  const connect = publisherFor(110, handle, () => ++reads === 1 ? review.job.headSha : 'c'.repeat(40))
  await publishNext(db, connect)
  expect(reads).toBe(2)
  expect(handle).not.toHaveBeenCalled()
  expect(await review.state()).toMatchObject({ status: 'STALE', intent: false, reason: 'revision_changed' })
})

it('summarizes withheld claims and stops after repeated inconclusive delivery lookups', async () => {
  const review = await preparePublication(111, false)
  let writes = 0
  const connect = publisherFor(111, async (_url, init) => {
    if (init?.method === 'POST') {
      writes++
      const body = JSON.parse(String(init.body))
      expect(body.comments).toEqual([])
      expect(body.body).toContain('Withheld after claim validation: 1')
      throw new Error('Ambiguous delivery')
    }
    return Response.json([])
  })
  for (let attempt = 1; attempt <= 6; attempt++) {
    await review.due()
    await publishNext(db, connect)
  }
  expect(writes).toBe(1)
  expect(await review.state()).toMatchObject({ status: 'UNCERTAIN', attempts: 6, intent: true })
  expect(await publishNext(db, connect)).toBe(false)
})

it('cancels a partially published revision on push and preserves its confirmed review ID', async () => {
  const review = await preparePublication(112)
  const handle = vi.fn(async () => Response.json({ id: 78 }))
  const connect = publisherFor(112, handle)
  await publishNext(db, connect)
  expect(await review.state()).toMatchObject({ status: 'READY', remoteReviewId: '78' })
  await send('pull_request', pr(112, 'synchronize', 'c', '2026-12-01T01:01:00Z'))
  expect(await review.state()).toMatchObject({ status: 'STALE', reason: 'revision_changed', remoteCheckId: null })
  expect(await publishNext(db, connect)).toBe(false)
  expect(handle).toHaveBeenCalledOnce()
})

it('persists changed exports and unchanged callers, reuses same-head graphs and scopes lookups by installation', async () => {
  const load = vi.fn(async () => ['users.ts', 'profile.ts'].map(path => {
    const text = readFileSync(new URL('../fixtures/callers/' + path, import.meta.url), 'utf8')
    return { path, text, sha: createHash('sha1').update('blob ' + Buffer.byteLength(text) + '\0' + text).digest('hex') }
  }))
  const index = indexRevision(db, load, [])
  const diffText = readFileSync(new URL('../fixtures/callers/change.diff', import.meta.url), 'utf8')
  const read = async () => ({ ...fetched, diffText })
  for (const [installation, number, head] of [[114, 5, 'b'], [114, 6, 'b'], [115, 5, 'b'], [114, 5, 'd']] as const) {
    await send('pull_request', { ...pr(installation, 'opened', head, head === 'd' ? '2026-12-02T01:00:00Z' : undefined), number })
    const job = (await dueReviews(db)).find(j => j.installationId === String(installation) && j.number === number)!
    await processReview(db, job, read, undefined, false, index)
    const result = await reviewCallers(db, job)
    expect(result).toMatchObject({ headSha: head.repeat(40), skipReason: null, totalChanged: 1,
      changed: [{ name: 'findUser', path: 'users.ts', startLine: 1, endLine: 4, totalCallSites: 1,
        calls: [{ path: 'profile.ts', line: 4, column: 10 }] }] })
    if (installation === 114 && number === 5 && head === 'b') {
      const output = execFileSync('pnpm', ['review:callers', job.installationId, job.repositoryId, job.reviewId],
        { env: { ...process.env, DATABASE_URL: url.href }, encoding: 'utf8' })
      expect(output).toContain('"path": "profile.ts"')
    }
    expect(await reviewCallers(db, { ...job, installationId: '999' })).toBeNull()
    expect(await reviewCallers(db, { ...job, repositoryId: '999' })).toBeNull()
    await processReview(db, job, read, undefined, false, index)
  }
  expect(load).toHaveBeenCalledTimes(3)
  expect(await db.repositorySnapshot.count()).toBe(3)
})

it('records the skip reason for an incomplete diff and completes the ordinary fetch', async () => {
  await send('pull_request', pr(117))
  const job = (await dueReviews(db)).find(j => j.installationId === '117')!
  const load = vi.fn(async () => [])
  await processReview(db, job, async () => fetched, undefined, false, indexRevision(db, load, []))
  expect(await reviewCallers(db, job)).toMatchObject({ totalChanged: 0, skipReason: 'index_diff_limit' })
  expect(await db.review.findUnique({ where: { id: job.reviewId } })).toMatchObject({ status: 'FETCHED' })
  expect(load).not.toHaveBeenCalled()
})

it('discards an index if a webhook invalidates its lease during compilation', async () => {
  await send('pull_request', pr(116))
  const job = (await dueReviews(db)).find(j => j.installationId === '116')!
  await processReview(db, job, async () => fetched, undefined, false, async () => {
    await send('installation', { action: 'deleted', installation: { id: 116 } })
    return { profile: 'test', targets: [], snapshot: { graph: { files: [], symbols: [], calls: [] } } }
  })
  expect(await db.reviewIndex.count({ where: { reviewId: job.reviewId } })).toBe(0)
  expect(await db.repositorySnapshot.count({ where: { installationId: '116' } })).toBe(0)
})

it('passes caller evidence from two revisions through validation, storage and publication', async () => {
  const installation = 118
  await send('pull_request', pr(installation))
  const job = (await dueReviews(db)).find(j => j.installationId === String(installation))!
  const mergeBaseSha = 'e'.repeat(40)
  const old = 'export function read() { return 1 }'
  const caller = "import {read} from './lib'\nexport const value = read()"
  const diffText = 'diff --git a/lib.ts b/lib.ts\ndeleted file mode 100644\n--- a/lib.ts\n+++ /dev/null\n@@ -1 +0,0 @@\n-' + old
  const index = indexRevision(db, async (_job, _include, sha = job.headSha) => {
    const rows = [['consumer.ts', caller], ...(sha === mergeBaseSha ? [['lib.ts', old]] : [])]
    return rows.map(([path, source]) => ({ path: path!, text: source!, sha: createHash('sha1').update('blob ' + Buffer.byteLength(source!) + '\0' + source).digest('hex') }))
  }, [], async () => mergeBaseSha)
  const finding = { path: 'lib.ts', side: 'LEFT', startLine: 1, endLine: 1, evidence: old, title: 'Consumer imports the deleted module',
    description: 'The consumer fails to load.', severity: 'HIGH', confidence: 0.9, suggestedFix: 'Update the consumer import.',
    related: [{ path: 'consumer.ts', side: 'RIGHT', startLine: 2, endLine: 2, evidence: 'export const value = read()' }] }
  const generate = vi.fn().mockResolvedValueOnce({ value: { findings: [finding] }, model: 'test', inputTokens: 120, outputTokens: 46 })
    .mockResolvedValueOnce({ value: { verdicts: [{ index: 0, decision: 'SUPPORTED', changedLine: 1, quote: old,
      rationale: 'The unchanged consumer imports the deleted file.' }] }, model: 'test', inputTokens: 140, outputTokens: 20 })
  await processReview(db, job, async () => ({ ...fetched, diffText }),
    (diff, reserve, active, report) => analyzeDiff(diff, { name: 'fixture', generate }, { contextBytes: 24000, outputTokens: 2048, excludedPaths: [] },
      reserve, active, report), true, index)
  expect(generate).toHaveBeenCalledTimes(2)
  for (const [request] of generate.mock.calls) expect(JSON.parse(request.input).callers).toEqual(expect.arrayContaining([
    expect.objectContaining({ side: 'RIGHT', commitSha: job.headSha, path: 'consumer.ts' }),
    expect.objectContaining({ side: 'LEFT', commitSha: mergeBaseSha, path: 'consumer.ts' }),
  ]))
  expect(await reviewCallers(db, job)).toMatchObject({ comparison: { mergeBaseSha, changes: [{ kind: 'removed' }] } })
  const analysis = await db.bugAnalysis.findUniqueOrThrow({ where: { reviewId: job.reviewId }, include: { findings: true } })
  expect(analysis).toMatchObject({ callerExcerpts: 2, validationPrompt: 'bug-validation-callers-v1', findings: [{ validationStatus: 'SUPPORTED' }] })
  const { buildReport } = await import('../../apps/worker/src/publication.js')
  const stored = await db.reviewIndex.findUniqueOrThrow({ where: { reviewId: job.reviewId } })
  const report = buildReport(job.headSha, analysis, diffText, stored.comparison)
  expect(report.comments).toMatchObject([{ path: 'lib.ts', side: 'LEFT', line: 1 }])
  expect(report.comments[0]?.body).toContain('consumer.ts @ ' + job.headSha.slice(0, 12))
  expect(() => buildReport('f'.repeat(40), analysis, diffText, stored.comparison)).toThrow('pr_diff_location_changed')
})

it('retains the call chain from the compiler through both model requests and the published evidence', async () => {
  await send('pull_request', pr(119))
  const job = (await dueReviews(db)).find(j => j.installationId === '119')!
  const mergeBase = 'e'.repeat(40)
  const old = 'export function lookup() { return { name: "sample" } }'
  const next = 'export function lookup() { return null }'
  const outerCall = 'export const name = forward().name'
  const diffText = ['diff --git a/lib.ts b/lib.ts', '--- a/lib.ts', '+++ b/lib.ts', '@@ -1 +1 @@', '-' + old, '+' + next].join('\n')
  const index = indexRevision(db, async (_job, _include, sha = job.headSha) =>
    Object.entries({ 'lib.ts': sha === mergeBase ? old : next,
      'consumer.ts': "import {lookup} from './lib'\nexport function forward() { return lookup() }",
      'view.ts': "import {forward} from './consumer'\n" + outerCall,
    }).map(([path, text]) => ({ path, text, sha: createHash('sha1').update('blob ' + Buffer.byteLength(text) + '\0' + text).digest('hex') })),
  [], async () => mergeBase)
  const finding = { path: 'lib.ts', side: 'RIGHT', startLine: 1, endLine: 1, evidence: next, title: 'View reads name on null',
    description: 'forward passes through the null value.', severity: 'HIGH', confidence: 0.8, suggestedFix: 'Handle the missing value.',
    related: [{ path: 'view.ts', side: 'RIGHT', startLine: 2, endLine: 2, evidence: outerCall }] }
  const generate = vi.fn().mockResolvedValueOnce({ value: { findings: [finding] }, model: 'fixture', inputTokens: 100, outputTokens: 60 })
    .mockResolvedValueOnce({ value: { verdicts: [{ index: 0, decision: 'SUPPORTED', changedLine: 1, quote: next,
      rationale: 'The wrapper returns the lookup result unchanged and the view dereferences it.' }] }, model: 'fixture', inputTokens: 100, outputTokens: 20 })
  await processReview(db, job, async () => ({ ...fetched, diffText }),
    (diff, reserve, active, report) => analyzeDiff(diff, { name: 'fixture', generate },
      { contextBytes: 24000, outputTokens: 2048, excludedPaths: [] }, reserve, active, report), true, index)
  expect(generate).toHaveBeenCalledTimes(2)
  for (const [request] of generate.mock.calls) expect(JSON.parse(request.input).callers).toEqual(expect.arrayContaining([
    expect.objectContaining({ path: 'view.ts', commitSha: job.headSha, via: { path: 'consumer.ts', name: 'forward', callLine: 2 } }),
  ]))
  const stored = await db.reviewIndex.findUniqueOrThrow({ where: { reviewId: job.reviewId } })
  const edge = await db.callSite.findFirstOrThrow({ where: { snapshotId: stored.snapshotId!, path: 'consumer.ts' }, include: { caller: true, symbol: true } })
  expect(edge).toMatchObject({ caller: { name: 'forward' }, symbol: { name: 'lookup' } })
  const analysis = await db.bugAnalysis.findUniqueOrThrow({ where: { reviewId: job.reviewId }, include: { findings: true } })
  expect(analysis.validationPrompt).toBe('bug-validation-call-chain-v1')
  const { buildReport } = await import('../../apps/worker/src/publication.js')
  expect(buildReport(job.headSha, analysis, diffText, stored.comparison).comments[0]?.body).toContain(outerCall)
})
