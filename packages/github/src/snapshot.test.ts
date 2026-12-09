import { createHash, generateKeyPairSync, randomUUID } from 'node:crypto'
import { expect, it, vi } from 'vitest'
import { githubMergeBase, githubSnapshot } from './snapshot.js'

const job = { installationId: '8', repositoryId: '9', name: 'demo', owner: 'test', reviewId: randomUUID(),
  headSha: 'b'.repeat(40), baseSha: 'a'.repeat(40), number: 2, configVersion: 1 as const }
const pem = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ type: 'pkcs8', format: 'pem' }).toString()
const tree = 'c'.repeat(40)
const src = 'export function load() {}'
const blob = createHash('sha1').update('blob ' + Buffer.byteLength(src) + '\0' + src).digest('hex')
const file = { mode: '100644', type: 'blob', path: 'lib.ts', sha: blob, size: src.length }
function fixture(entries: typeof file[], truncated = false, raw = src) {
  const transport = vi.fn<typeof fetch>(async (url, init) => {
    const path = new URL(String(url)).pathname
    if (path.endsWith('/access_tokens')) return Response.json({ token: 'fixture',
      expires_at: new Date(Date.now() + 3600000).toISOString(), permissions: { contents: 'read', pull_requests: 'read' } })
    if (path.endsWith('/pulls/2')) return Response.json({ number: 2, state: 'open', title: 'fixture',
      base: { sha: job.baseSha, repo: { id: 9 } }, head: { sha: job.headSha } })
    if (path.endsWith('/compare/' + job.baseSha + '...' + job.headSha)) return Response.json({
      base_commit: { sha: job.baseSha }, merge_base_commit: { sha: 'e'.repeat(40) },
    })
    if (path.endsWith('/git/commits/' + 'e'.repeat(40))) return Response.json({ sha: 'e'.repeat(40), tree: { sha: tree } })
    if (path.endsWith('/git/commits/' + job.headSha)) return Response.json({ sha: job.headSha, tree: { sha: tree } })
    if (path.endsWith('/git/trees/' + tree)) return Response.json({ sha: tree, truncated, tree: entries })
    if (path.endsWith('/git/blobs/' + blob)) {
      expect(new Headers(init?.headers).get('accept')).toBe('application/vnd.github.raw+json')
      return new Response(raw)
    }
    throw new Error('unexpected request')
  })
  return { read: () => githubSnapshot('12', pem, transport)(job, p => p.endsWith('.ts')), transport }
}
it('reads the exact commit tree and verifies regular files against their Git object IDs', async () => {
  const f = fixture([file, { ...file, mode: '120000', path: 'link.ts' }, { ...file, path: 'private.txt' }])
  expect(await f.read()).toEqual([{ path: 'lib.ts', sha: blob, text: src }])
  expect(f.transport.mock.calls.filter(([url]) => String(url).includes('/git/blobs/'))).toHaveLength(1)
})
it('rejects altered blobs and records an incomplete or oversized tree before loading its files', async () => {
  await expect(fixture([file], false, src.replace('load', 'lost')).read()).rejects.toThrow('index_blob_mismatch')
  for (const f of [fixture([file], true), fixture([{ ...file, size: 1024 * 1024 }])]) {
    await expect(f.read()).rejects.toThrow(/index_(size|tree)_limit/)
    expect(f.transport.mock.calls.some(([url]) => String(url).includes('/git/blobs/'))).toBe(false)
  }
})

it('reads the merge-base snapshot without weakening the live PR head check', async () => {
  const { transport } = fixture([file])
  const sha = await githubMergeBase('12', pem, transport)(job)
  expect(sha).toBe('e'.repeat(40))
  expect(await githubSnapshot('12', pem, transport)(job, () => true, sha)).toHaveLength(1)
  expect(transport.mock.calls.some(([url]) => String(url).endsWith('/git/commits/' + sha))).toBe(true)
})
