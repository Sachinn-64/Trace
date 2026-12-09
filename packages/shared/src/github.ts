import { z } from 'zod'

const id = z.number().int().positive().max(Number.MAX_SAFE_INTEGER).transform(String)
const slug = z.string().min(1).max(100).regex(/^[\w.-]+$/).refine(s => s !== '.' && s !== '..')
const repo = z.object({ id, full_name: z.string() }).transform((value, ctx) => {
  const parts = z.tuple([slug, slug]).safeParse(value.full_name.split('/'))
  if (!parts.success) {
    ctx.addIssue({ code: 'custom', message: 'Invalid repository name' })
    return z.NEVER
  }
  return { id: value.id, owner: parts.data[0], name: parts.data[1] }
})
export type Repo = z.output<typeof repo>
export const commitSha = z.string().regex(/^[a-f0-9]{40}$/)
export const deliveryId = z.uuid()
export const reviewMessage = z.object({
  reviewId: z.uuid(), installationId: z.string().regex(/^\d+$/), repositoryId: z.string().regex(/^\d+$/),
  owner: slug, name: slug, number: z.number().int().positive(), baseSha: commitSha, headSha: commitSha,
  configVersion: z.literal(1),
}).strict()
export type ReviewMessage = z.infer<typeof reviewMessage>
const installation = z.object({ id })
const prPayload = z.object({
  action: z.enum(['opened', 'synchronize', 'reopened', 'closed']),
  installation, repository: repo, number: z.number().int().positive().max(2147483647),
  pull_request: z.object({
    state: z.enum(['open', 'closed']), updated_at: z.iso.datetime({ offset: true }),
    base: z.object({ sha: commitSha, repo: z.object({ id }) }), head: z.object({ sha: commitSha }),
  }),
}).refine(p => p.repository.id === p.pull_request.base.repo.id)
const installPayload = z.object({
  installation, action: z.enum(['created', 'deleted', 'suspend', 'unsuspend']),
  repositories: z.array(repo).default([]),
})
const membershipPayload = z.object({
  installation, action: z.enum(['added', 'removed']),
  repositories_added: z.array(repo), repositories_removed: z.array(repo),
})
const envelopes = {
  pull_request: prPayload, installation: installPayload, installation_repositories: membershipPayload,
}
const actionOnly = z.object({ action: z.string() })

export function parseEvent(event: string, input: unknown) {
  if (event !== 'pull_request' && event !== 'installation' && event !== 'installation_repositories') return null
  const { action } = actionOnly.parse(input)
  if (!envelopes[event].shape.action.safeParse(action).success) return null
  if (event === 'pull_request') return { kind: event, ...prPayload.parse(input) } as const
  if (event === 'installation') return { kind: event, ...installPayload.parse(input) } as const
  return { kind: event, ...membershipPayload.parse(input) } as const
}
export type GitHubEvent = NonNullable<ReturnType<typeof parseEvent>>
