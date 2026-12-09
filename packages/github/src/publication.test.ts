import { generateKeyPairSync, randomUUID } from 'node:crypto'
import { expect, it, vi } from 'vitest'
import type { ReviewMessage } from '@trace/shared/github'
import { githubPublisher } from './publication.js'
import { RejectedWrite } from './client.js'

const pem = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ type: 'pkcs8', format: 'pem' }).toString()
const job: ReviewMessage = { reviewId: randomUUID(), installationId: '19', repositoryId: '7', owner: 'sample', name: 'lib',
  number: 3, baseSha: 'a'.repeat(40), headSha: 'b'.repeat(40), configVersion: 1 }
const id = randomUUID()
const report = { summary: 'Reviewed one hunk.', comments: [{ path: 'index.ts', line: 3, side: 'RIGHT' as const, body: 'Evidence' }],
  annotations: [{ path: 'index.ts', start_line: 3, end_line: 3, annotation_level: 'notice' as const, message: 'Evidence', title: 'Finding' }] }

async function session(handle: typeof fetch) {
  const transport: typeof fetch = async (url, init) => {
    if (String(url).endsWith('/access_tokens')) {
      const permissions = { pull_requests: 'write', checks: 'write' }
      expect(JSON.parse(String(init?.body))).toEqual({ repository_ids: [7], permissions })
      return Response.json({ token: 'test-token', expires_at: new Date(Date.now() + 3600000).toISOString(), permissions })
    }
    if (String(url).endsWith('/app')) return Response.json({ id: 31, slug: 'trace-example' })
    return handle(url, init)
  }
  return githubPublisher('31', pem, transport)(job)
}

it('publishes a commit-pinned informational review and a neutral Check with notice annotations', async () => {
  const handle = vi.fn<typeof fetch>(async () => Response.json({ id: 90 }))
  const api = await session(handle)
  expect(await api.send('review', id, report)).toBe('90')
  expect(await api.send('check', id, report)).toBe('90')
  const [review, check] = handle.mock.calls
  expect(String(review![0])).toMatch(/\/pulls\/3\/reviews$/)
  expect(JSON.parse(String(review![1]?.body))).toEqual({ event: 'COMMENT', commit_id: job.headSha,
    body: report.summary + '\n\n<!-- trace-publication:' + id + ' -->', comments: report.comments })
  expect(String(check![0])).toMatch(/\/check-runs$/)
  expect(JSON.parse(String(check![1]?.body))).toMatchObject({ head_sha: job.headSha, conclusion: 'neutral',
    external_id: id, status: 'completed', output: { summary: report.summary, annotations: report.annotations } })
})

it('reconciles only matching App-owned writes on the reviewed head, including later pages', async () => {
  const own = { id: 1, commit_id: job.headSha, state: 'COMMENTED', body: '<!-- trace-publication:' + id + ' -->',
    user: { login: 'trace-example[bot]' } }
  const api = await session(async url => {
    if (String(url).includes('/check-runs')) return Response.json({ check_runs: [
      { id: 6, external_id: id, head_sha: job.headSha, app: { id: 1 } },
      { id: 7, external_id: id, head_sha: job.baseSha, app: { id: 31 } },
      { id: 8, external_id: id, head_sha: job.headSha, app: { id: 31 } },
    ] })
    return Response.json(String(url).endsWith('&page=1') ? Array(100).fill({ ...own, user: { login: 'contributor' } }) : [
      { ...own, commit_id: job.baseSha }, { ...own, state: 'DISMISSED' }, { ...own, id: 4 },
    ])
  })
  expect(await api.find('review', id)).toBe('4')
  expect(await api.find('check', id)).toBe('8')
})

it('distinguishes a definitive rejection from an ambiguous server error', async () => {
  const api = await session(async () => new Response(null, { status: 429, headers: { 'retry-after': '5' } }))
  await expect(api.send('review', id, report)).rejects.toBeInstanceOf(RejectedWrite)
  const unavailable = await session(async () => new Response(null, { status: 502 }))
  await expect(unavailable.send('review', id, report)).rejects.toMatchObject({ disposition: 'RETRY' })
  await expect(unavailable.send('review', id, report)).rejects.not.toBeInstanceOf(RejectedWrite)
})
