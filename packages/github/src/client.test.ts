import { createHash, generateKeyPairSync, randomUUID } from 'node:crypto'
import { expect, it, vi } from 'vitest'
import type { ReviewMessage } from '@trace/shared/github'
import { githubReader } from './client.js'

const pem = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ type: 'pkcs8', format: 'pem' }).toString()
const job: ReviewMessage = {
  reviewId: randomUUID(), installationId: '14', repositoryId: '230', owner: 'trace-test', name: 'sample',
  number: 8, baseSha: 'a'.repeat(40), headSha: 'b'.repeat(40), configVersion: 1,
}
function metadata(head = job.headSha, id = Number(job.repositoryId)) {
  return Response.json({ number: 8, state: 'open', title: 'Change parser',
    base: { sha: job.baseSha, repo: { id } }, head: { sha: head } })
}
function fixture(replies: Response[]) {
  const tokens: RequestInit[] = []
  const transport = vi.fn<typeof fetch>(async (url, init) => {
    if (String(url).includes('/access_tokens')) {
      tokens.push(init!)
      return Response.json({ token: 'test-token-' + tokens.length, expires_at: new Date(Date.now() + 3600000).toISOString(),
        permissions: { contents: 'read', pull_requests: 'read' }, repository_selection: 'selected' })
    }
    const response = replies.shift()
    if (!response) throw new Error('Unexpected request')
    return response
  })
  return { read: githubReader('123', pem, transport), transport, tokens }
}
it('scopes the installation token and requests a diff between immutable commits', async () => {
  const diff = '@@ changed @@'
  const { read, transport, tokens } = fixture([metadata(), new Response(diff), metadata()])
  expect(await read(job)).toEqual({ title: 'Change parser', diffBytes: diff.length,
    diffSha256: createHash('sha256').update(diff).digest('hex') })
  expect(JSON.parse(String(tokens[0]?.body))).toEqual({
    repository_ids: [230], permissions: { contents: 'read', pull_requests: 'read' },
  })
  expect(String(transport.mock.calls[0]?.[0])).toContain('/installations/14/access_tokens')
  expect(String(transport.mock.calls[2]?.[0])).toContain('/compare/' + job.baseSha + '...' + job.headSha)
})
it('discards a diff when the head changes during retrieval', async () => {
  const { read } = fixture([metadata(), new Response('old'), metadata('c'.repeat(40))])
  await expect(read(job)).rejects.toMatchObject({ disposition: 'STALE', code: 'revision_changed' })
})
it('rejects a response belonging to a different repository', async () => {
  const { read } = fixture([metadata(job.headSha, 15)])
  await expect(read(job)).rejects.toMatchObject({ code: 'repository_mismatch' })
})
it('renews an invalid token once and honors the server retry time', async () => {
  const reset = Math.ceil(Date.now() / 1000) + 300
  const { read, tokens } = fixture([new Response(null, { status: 401 }), new Response(null, {
    status: 403, headers: { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String(reset) },
  })])
  await expect(read(job)).rejects.toMatchObject({ disposition: 'RETRY', retryAt: new Date(reset * 1000) })
  expect(tokens).toHaveLength(2)
})
it('treats a missing installation or inaccessible repository as stale', async () => {
  const { read } = fixture([new Response(null, { status: 404 })])
  await expect(read(job)).rejects.toMatchObject({ code: 'resource_unavailable', disposition: 'STALE' })
})
it('captures the complete immutable diff only within the requested analysis budget', async () => {
  const patch = 'complete diff'
  for (const limit of [patch.length - 1, patch.length]) {
    const { read } = fixture([metadata(), new Response(patch), metadata()])
    const result = await read(job, limit)
    expect(result.diffBytes).toBe(patch.length)
    expect(result.diffText).toBe(limit === patch.length ? patch : undefined)
  }
})
