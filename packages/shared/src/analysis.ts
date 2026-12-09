import { z } from 'zod'

export const location = z.strictObject({
  path: z.string(), side: z.enum(['LEFT', 'RIGHT']), startLine: z.int(), endLine: z.int(), evidence: z.string(),
})
export const candidate = z.strictObject({
  ...location.shape,
  severity: z.enum(['CRITICAL', 'HIGH', 'MEDIUM', 'LOW', 'INFO']),
  title: z.string(), description: z.string(), suggestedFix: z.string(), confidence: z.number(),
  related: z.array(location),
})
export const candidates = z.strictObject({ findings: z.array(candidate) })
export type Candidate = z.infer<typeof candidate>
export type Location = z.infer<typeof location>
export type Analysis = {
  provider: string, model: string, promptVersion: string, inputTokens: number, outputTokens: number,
  includedHunks: number, omittedHunks: number, excludedFiles: number, rejectedCount: number,
  rejected: Record<string, number>, estimatedCostUsd: number | null, findings: (Candidate & {
    validationStatus?: 'SUPPORTED' | 'REJECTED' | 'INCONCLUSIVE', validationRationale?: string, validationLine?: number,
  })[],
  callerExcerpts?: number, validationModel?: string, validationPrompt?: string, validationInputTokens?: number, validationOutputTokens?: number,
}
