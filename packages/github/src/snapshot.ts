import { createHash } from 'node:crypto'
import { z } from 'zod'
import { commitSha, type ReviewMessage } from '@trace/shared/github'
import { snapshotLimits, type SourceBlob } from '@trace/shared/snapshot'
import { githubSession, GitHubFailure } from './client.js'

const json = 'application/vnd.github+json'
const treeSchema = z.object({ sha: commitSha, truncated: z.boolean(), tree: z.array(z.object({
  path: z.string(), sha: commitSha, type: z.string(), mode: z.string(), size: z.int().nonnegative().optional(),
})) })
export class SnapshotLimit extends Error {}
async function bytes(response: Response, limit: number) {
  const reader = response.body?.getReader()
  if (!reader) throw new Error('missing_snapshot_body')
  let length = 0
  const chunks: Uint8Array[] = []
  try {
    for (;;) {
      const { value, done } = await reader.read()
      if (done) break
      length += value.length
      if (length > limit) { await reader.cancel(); throw new SnapshotLimit('index_size_limit') }
      chunks.push(value)
    }
  } finally { reader.releaseLock() }
  return Buffer.concat(chunks)
}

export function githubSnapshot(appId: string, pem: string, transport: typeof fetch = fetch) {
  const connect = githubSession(appId, pem, transport)
  return async (job: ReviewMessage, include: (path: string) => boolean, revision = job.headSha): Promise<SourceBlob[]> => {
    const api = await connect(job)
    await api.current()
    async function readObject(path: string, accept: string) {
      try { return await api.call(path, accept) } catch (error) {
        if (!(error instanceof GitHubFailure) || error.code !== 'resource_unavailable') throw error
        // Some fork heads are visible on the PR but inaccessible through the base repository's Git API.
        await api.current()
        throw new SnapshotLimit('index_objects_unavailable')
      }
    }
    const commit = z.object({ sha: commitSha, tree: z.object({ sha: commitSha }) })
      .parse(await (await readObject('/git/commits/' + commitSha.parse(revision), json)).json())
    if (commit.sha !== revision) throw new Error('index_commit_mismatch')
    const response = await readObject('/git/trees/' + commit.tree.sha + '?recursive=1', json)
    const tree = treeSchema.parse(JSON.parse((await bytes(response, 4 * 1024 * 1024)).toString('utf8')))
    if (tree.sha !== commit.tree.sha) throw new Error('index_tree_mismatch')
    if (tree.truncated || tree.tree.length > snapshotLimits.entries) throw new SnapshotLimit('index_tree_limit')
    const eligible = tree.tree.filter(e => e.type === 'blob' && ['100644', '100755'].includes(e.mode) && include(e.path))
    if (eligible.length > snapshotLimits.files || eligible.some(e => e.size === undefined || e.size > snapshotLimits.fileBytes) ||
      eligible.reduce((n, e) => n + e.size!, 0) > snapshotLimits.bytes) throw new SnapshotLimit('index_size_limit')
    const files: SourceBlob[] = []
    for (let i = 0; i < eligible.length; i += 4) {
      const batch = await Promise.all(eligible.slice(i, i + 4).map(async entry => {
        if (entry.path.includes('\\') || entry.path.includes('\0') || Buffer.byteLength(entry.path) > 1024 ||
          entry.path.split('/').some(s => !s || s === '.' || s === '..')) throw new SnapshotLimit('index_invalid_path')
        const raw = await bytes(await readObject('/git/blobs/' + entry.sha, 'application/vnd.github.raw+json'), entry.size!)
        const sha = createHash('sha1').update('blob ' + raw.length + '\0').update(raw).digest('hex')
        if (raw.length !== entry.size || sha !== entry.sha) throw new Error('index_blob_mismatch')
        try {
          const text = new TextDecoder('utf8', { fatal: true }).decode(raw)
          if (text.includes('\0')) throw new Error()
          return { path: entry.path, sha, text }
        } catch { throw new SnapshotLimit('index_invalid_text') }
      }))
      files.push(...batch)
    }
    await api.current()
    return files
  }
}

export function githubMergeBase(appId: string, pem: string, transport: typeof fetch = fetch) {
  const connect = githubSession(appId, pem, transport)
  return async (job: ReviewMessage) => {
    const api = await connect(job)
    await api.current()
    const path = '/compare/' + job.baseSha + '...' + job.headSha + '?per_page=1'
    const data = JSON.parse((await bytes(await api.call(path, json), 4 * 1024 * 1024)).toString('utf8'))
    const result = z.object({ base_commit: z.object({ sha: commitSha }), merge_base_commit: z.object({ sha: commitSha }) }).parse(data)
    if (result.base_commit.sha !== job.baseSha) throw new Error('index_compare_mismatch')
    return result.merge_base_commit.sha
  }
}
