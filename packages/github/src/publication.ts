import { z } from 'zod'
import type { ReviewMessage } from '@trace/shared/github'
import { githubSession, GitHubFailure } from './client.js'

export interface InlineNote { path: string, side: 'LEFT' | 'RIGHT', line: number, body: string }
export interface CheckAnnotation {
  path: string, start_line: number, end_line: number, annotation_level: 'notice', message: string, title: string
}
export type Report = { summary: string, comments: InlineNote[], annotations: CheckAnnotation[] }
const json = 'application/vnd.github+json'
const remoteId = z.object({ id: z.number().int().positive() })
const reviewRow = remoteId.extend({
  commit_id: z.string().nullable(), body: z.string().nullable(), state: z.string(),
  user: z.object({ login: z.string() }).nullable(),
})
const checkRow = remoteId.extend({ head_sha: z.string(), external_id: z.string().nullable(), app: remoteId.nullable() })
const marker = (id: string) => '<!-- trace-publication:' + id + ' -->'

export function githubPublisher(appId: string, pem: string, transport: typeof fetch = fetch) {
  const connect = githubSession(appId, pem, transport)
  return async (job: ReviewMessage) => {
    const api = await connect(job, true)
    const pullPath = '/pulls/' + job.number
    async function find(stage: 'review' | 'check', id: string) {
      const login = stage === 'review' ? await api.botLogin() : undefined
      for (let page = 1; ; page++) {
        const path = stage === 'review' ? pullPath + '/reviews?' :
          '/commits/' + job.headSha + '/check-runs?filter=all&app_id=' + appId + '&check_name=Trace%20review&'
        const res = await api.call(path + 'per_page=100&page=' + page, json)
        const data: unknown = await res.json()
        if (stage === 'review') {
          const rows = z.array(reviewRow).parse(data)
          const found = rows.find(r => r.user?.login === login && r.commit_id === job.headSha &&
            r.state === 'COMMENTED' && r.body?.endsWith(marker(id)))
          if (found) return String(found.id)
          if (rows.length < 100) return null
        } else {
          const rows = z.object({ check_runs: z.array(checkRow) }).parse(data).check_runs
          const found = rows.find(r => String(r.app?.id) === appId && r.head_sha === job.headSha && r.external_id === id)
          if (found) return String(found.id)
          if (rows.length < 100) return null
        }
      }
    }
    return {
      current: api.current, find,
      async diff() {
        const res = await api.call(pullPath, 'application/vnd.github.diff')
        const reader = res.body?.getReader()
        if (!reader) throw new GitHubFailure('missing_pr_diff', 'FAILED')
        const chunks: Uint8Array[] = []
        let size = 0
        try {
          for (;;) {
            const { done, value } = await reader.read()
            if (done) break
            size += value.byteLength
            if (size > 512 * 1024) {
              await reader.cancel()
              throw new GitHubFailure('publication_diff_limit', 'FAILED')
            }
            chunks.push(value)
          }
        } finally { reader.releaseLock() }
        return new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks))
      },
      async send(stage: 'review' | 'check', id: string, report: Report) {
        const response = stage === 'review'
          ? await api.call(pullPath + '/reviews', json, {
            commit_id: job.headSha, event: 'COMMENT', body: report.summary + '\n\n' + marker(id), comments: report.comments,
          })
          : await api.call('/check-runs', json, {
            name: 'Trace review', head_sha: job.headSha, external_id: id, status: 'completed', conclusion: 'neutral',
            output: { title: 'Trace review', summary: report.summary, annotations: report.annotations },
          })
        return String(remoteId.parse(await response.json()).id)
      },
    }
  }
}
export type Publisher = ReturnType<typeof githubPublisher>
