import { createHash } from 'node:crypto'
import { createAppAuth } from '@octokit/auth-app'
import { request } from '@octokit/request'
import { z } from 'zod'
import { commitSha, type ReviewMessage } from '@trace/shared/github'

const pull = z.object({
  number: z.number().int(), state: z.enum(['open', 'closed']), title: z.string(),
  base: z.object({ sha: commitSha, repo: z.object({ id: z.number().int() }) }),
  head: z.object({ sha: commitSha }),
})
export type Retrieval = { title: string, diffBytes: number, diffSha256: string, diffText?: string }

export class GitHubFailure extends Error {
  constructor(readonly code: string, readonly disposition: 'STALE' | 'FAILED' | 'RETRY', readonly retryAt?: Date) {
    super(code)
  }
}

function httpFailure(status: number, headers: Headers) {
  if (status === 429 || status === 403) {
    const after = Number(headers.get('retry-after')) * 1000
    const reset = headers.get('x-ratelimit-remaining') === '0' ? Number(headers.get('x-ratelimit-reset')) * 1000 : 0
    const until = Math.max(Date.now() + (Number.isFinite(after) && after > 0 ? after : 60_000), reset || 0)
    return new GitHubFailure('github_throttled_or_forbidden', 'RETRY', new Date(until))
  }
  if (status === 404 || status === 410) return new GitHubFailure('resource_unavailable', 'STALE')
  if (status >= 500 || status === 408) return new GitHubFailure('github_unavailable', 'RETRY')
  return new GitHubFailure('github_http_' + status, 'FAILED')
}

export function githubSession(appId: string, privateKey: string, transport: typeof fetch = fetch) {
  const timedFetch: typeof fetch = (url, init) => transport(url, {
    ...init, signal: init?.signal ? AbortSignal.any([init.signal, AbortSignal.timeout(8000)]) : AbortSignal.timeout(8000), redirect: 'error',
  })
  const auth = createAppAuth({
    appId, privateKey, request: request.defaults({ request: { fetch: timedFetch } }),
  })
  return async (job: ReviewMessage, write = false) => {
    const deadline = AbortSignal.timeout(45000)
    const options = {
      type: 'installation' as const, installationId: Number(job.installationId),
      repositoryIds: [Number(job.repositoryId)], permissions: write
        ? { pull_requests: 'write', checks: 'write' } as const
        : { contents: 'read', pull_requests: 'read' } as const,
    }
    async function token(refresh = false): Promise<string> {
      try {
        const result = await auth({ ...options, refresh })
        if (!refresh && Date.parse(result.expiresAt) < Date.now() + 30000) return token(true)
        return result.token
      } catch (err) {
        const response = z.object({ status: z.number(), response: z.object({
          headers: z.record(z.string(), z.string()),
        }).optional() }).safeParse(err)
        if (response.success) throw httpFailure(response.data.status, new Headers(response.data.response?.headers))
        throw new GitHubFailure('token_request_failed', 'RETRY')
      }
    }
    let credential = await token()
    const root = 'https://api.github.com/repos/' + encodeURIComponent(job.owner) + '/' + encodeURIComponent(job.name)
    const call = async (path: string, accept: string, body?: unknown) => {
      for (let attempt = 0; ; attempt++) {
        deadline.throwIfAborted()
        const response = await timedFetch(root + path, { signal: deadline, ...(body === undefined ? {} : { method: 'POST', body: JSON.stringify(body) }), headers: {
          'content-type': 'application/json',
          authorization: 'Bearer ' + credential, accept, 'user-agent': 'trace-review',
          'x-github-api-version': '2022-11-28',
        } })
        if (response.ok) return response
        await response.body?.cancel()
        if (response.status !== 401 || attempt > 0) {
          const failure = httpFailure(response.status, response.headers)
          if (body !== undefined && response.status < 500 && response.status !== 408)
            throw new RejectedWrite(failure.code, failure.disposition, failure.retryAt)
          throw failure
        }
        credential = await token(true)
      }
    }
    const current = async () => {
      const response = await call('/pulls/' + job.number, 'application/vnd.github+json')
      const data = pull.parse(await response.json())
      if (String(data.base.repo.id) !== job.repositoryId || data.number !== job.number)
        throw new GitHubFailure('repository_mismatch', 'STALE')
      if (data.state !== 'open') throw new GitHubFailure('pr_closed', 'STALE')
      if (data.base.sha !== job.baseSha || data.head.sha !== job.headSha)
        throw new GitHubFailure('revision_changed', 'STALE')
      return data
    }
    async function botLogin() {
      const app = await auth({ type: 'app' })
      const response = await timedFetch('https://api.github.com/app', { headers: {
        authorization: 'Bearer ' + app.token, 'user-agent': 'trace-review',
      } })
      if (!response.ok) {
        await response.body?.cancel()
        throw httpFailure(response.status, response.headers)
      }
      const data = z.object({ id: z.number().int(), slug: z.string() }).parse(await response.json())
      if (String(data.id) !== appId) throw new GitHubFailure('app_mismatch', 'FAILED')
      return data.slug + '[bot]'
    }
    return { call, current, botLogin }
  }
}

export class RejectedWrite extends GitHubFailure {}

export function githubReader(appId: string, privateKey: string, transport: typeof fetch = fetch) {
  const session = githubSession(appId, privateKey, transport)
  return async (job: ReviewMessage, captureBytes = 0): Promise<Retrieval> => {
    const { call: get, current } = await session(job)
    await current()
    const diff = await get('/compare/' + job.baseSha + '...' + job.headSha, 'application/vnd.github.diff')
    if (!diff.body) throw new GitHubFailure('missing_diff', 'FAILED')
    const hash = createHash('sha256')
    let chunks: Uint8Array[] | undefined = captureBytes > 0 ? [] : undefined
    let diffBytes = 0
    const reader = diff.body.getReader()
    try {
      for (;;) {
        const { value, done } = await reader.read()
        if (done) break
        diffBytes += value.byteLength
        if (diffBytes > 16 * 1024 * 1024) {
          await reader.cancel()
          throw new GitHubFailure('diff_too_large', 'FAILED')
        }
        if (diffBytes > captureBytes) chunks = undefined
        chunks?.push(value)
        hash.update(value)
      }
    } finally {
      reader.releaseLock()
    }
    let diffText: string | undefined
    if (chunks) {
      try { diffText = new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)) } catch {
        throw new GitHubFailure('invalid_diff_encoding', 'FAILED')
      }
    }
    const { title } = await current()
    return { title, diffBytes, diffSha256: hash.digest('hex'),
      ...(diffText !== undefined && { diffText }) }
  }
}
