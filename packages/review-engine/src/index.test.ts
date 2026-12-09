import { readFileSync } from 'node:fs'
import { expect, it, vi } from 'vitest'
import { analyzeDiff } from './index.js'
import { openAI } from '@trace/ai'

const diff = readFileSync(new URL('../../../tests/fixtures/inventory.diff', import.meta.url), 'utf8')
const finding = { path: 'src/inventory.ts', severity: 'MEDIUM', side: 'RIGHT', startLine: 5, endLine: 5,
  title: 'Exact-stock reservations fail', evidence: '  return stock > requested',
  description: 'A customer requesting the remaining stock gets false.', suggestedFix: 'Restore the inclusive comparison.',
  confidence: 0.85, related: [] }
const limits = { contextBytes: 24000, outputTokens: 2048, excludedPaths: [] }
function fixture(findings: unknown[]) {
  const generate = vi.fn(async () => ({ model: 'fixture-model', value: { findings }, inputTokens: 350, outputTokens: 74 }))
  return { name: 'test', generate }
}
it('keeps the anchored fixture finding and records why other candidates were dropped', async () => {
  const provider = fixture([finding, finding, { ...finding, path: 'invented.ts' },
    { ...finding, evidence: 'different' }, { ...finding, related: [{
      path: finding.path, side: 'RIGHT', startLine: 19, endLine: 19, evidence: 'never here',
    }] }])
  const result = await analyzeDiff(diff, provider, limits, async () => true)
  expect(result).toMatchObject({ status: 'ANALYZED', analysis: { findings: [finding], rejectedCount: 4,
    rejected: { duplicate: 1, primary_evidence_mismatch: 2, related_evidence_mismatch: 1 }, includedHunks: 1 } })
})
it('skips over-budget or excluded inputs before reserving a paid call', async () => {
  const provider = fixture([])
  const reserve = vi.fn(async () => true)
  for (const [source, settings, reason] of [
    [undefined, limits, 'diff_capture_limit'], [diff, { ...limits, excludedPaths: ['src'] }, 'no_eligible_hunks'],
    [diff, { ...limits, contextBytes: 10 }, 'context_budget'],
    [diff, { ...limits, pricing: { input: 1, output: 4, maxCost: 0.00001 } }, 'cost_budget'],
  ] as const) expect(await analyzeDiff(source, provider, settings, reserve)).toEqual({ status: 'SKIPPED', reason })
  expect(reserve).not.toHaveBeenCalled()
  expect(provider.generate).not.toHaveBeenCalled()
})
it('fails closed on an expired lease or invalid finding schema', async () => {
  const provider = fixture([{ title: 'missing evidence' }])
  await expect(analyzeDiff(diff, provider, limits, async () => false)).rejects.toThrow('analysis_claim_expired')
  expect(provider.generate).not.toHaveBeenCalled()
  await expect(analyzeDiff(diff, provider, limits, async () => true)).rejects.toThrow('invalid_finding_schema')
})
it('counts only the hunks supplied to the provider when the budget is partial', async () => {
  const result = await analyzeDiff(diff + '@@ -30 +30 @@\n-a\n+' + 'x'.repeat(1500) + '\n', fixture([]),
    { ...limits, contextBytes: 1024 }, async () => true)
  expect(result).toMatchObject({ analysis: { includedHunks: 1, omittedHunks: 1 } })
})
it('uses strict structured output with tool-free untrusted code and tracks the returned model', async () => {
  const transport = vi.fn<typeof fetch>(async (_url, init) => {
    const body = JSON.parse(String(init?.body))
    expect(body).toMatchObject({ store: false, model: 'test-model', text: { format: { strict: true, type: 'json_schema' } } })
    expect(body.tools).toBeUndefined()
    expect(body.instructions).not.toContain('return stock')
    expect(body.input).toContain('return stock > requested')
    return Response.json({ status: 'completed', model: 'snapshot-model', usage: { input_tokens: 10, output_tokens: 20 },
      output: [{ type: 'message', content: [{ type: 'output_text', text: JSON.stringify({ findings: [] }) }] }] })
  })
  const result = await analyzeDiff(diff, openAI('fixture', 'test-model', transport), limits, async () => true)
  expect(result).toMatchObject({ status: 'ANALYZED', analysis: { model: 'snapshot-model', inputTokens: 10, outputTokens: 20 } })
})
it('keeps provider refusal and HTTP failures out of review results and error messages', async () => {
  const refused = openAI('fixture', 'test-model', async () => Response.json({ status: 'incomplete', output: [] }))
  await expect(analyzeDiff(diff, refused, limits, async () => true)).rejects.toThrow('invalid_or_incomplete_output')
  const limited = openAI('fixture', 'test-model', async () => new Response('sensitive body', { status: 429 }))
  await expect(analyzeDiff(diff, limited, limits, async () => true)).rejects.toThrow(/^provider_http_429$/)
})

const supported = { index: 0, decision: 'SUPPORTED', changedLine: 5, quote: finding.evidence,
  rationale: 'The equality case now returns false.' }
it.each([
  [supported, 'SUPPORTED'],
  [{ ...supported, decision: 'REJECTED', rationale: 'The diff does not establish the inventory policy.' }, 'REJECTED'],
  [{ ...supported, changedLine: 4 }, 'INCONCLUSIVE'],
  [{ ...supported, quote: 'return true' }, 'INCONCLUSIVE'],
  [{ ...supported, index: 1 }, 'INCONCLUSIVE'],
])('independently validates a diff-matched claim (%j)', async (verdict, status) => {
  const generate = vi.fn().mockResolvedValueOnce({ value: { findings: [finding] }, model: 'generator', inputTokens: 12, outputTokens: 300 })
    .mockResolvedValueOnce({ value: { verdicts: [verdict] }, model: 'verifier', inputTokens: 42, outputTokens: 100 })
  const result = await analyzeDiff(diff, { name: 'test', generate }, limits, async () => true, async () => true)
  expect(result).toMatchObject({ analysis: { validationModel: 'verifier', validationPrompt: 'bug-validation-v1',
    validationInputTokens: 42, validationOutputTokens: 100, findings: [{ validationStatus: status,
      ...(status === 'SUPPORTED' && { validationLine: 5 }) }] } })
  expect(generate.mock.calls[1]?.[0].maxOutputTokens).toBe(limits.outputTokens - 300)
})

it('preserves the original result and withholds claims when the validator fails or loses its lease', async () => {
  for (const active of [true, false]) {
    const generate = vi.fn().mockResolvedValueOnce({ value: { findings: [finding] }, model: 'generator', inputTokens: 20, outputTokens: 30 })
      .mockRejectedValueOnce(new Error('unavailable'))
    const result = await analyzeDiff(diff, { name: 'test', generate }, limits, async () => true, async () => active)
    expect(result).toMatchObject({ analysis: { findings: [{ validationStatus: 'INCONCLUSIVE' }], outputTokens: 30 } })
    expect(generate).toHaveBeenCalledTimes(active ? 2 : 1)
  }
})

it('accepts an off-diff related quote only when the corresponding caller was supplied, with a diff-only primary anchor', async () => {
  const declarationLines: [number, number] = [3, 6]
  const ref = { declarationLines, exportLines: declarationLines, name: 'canReserve', path: finding.path, declarationPath: finding.path }
  const caller = { path: 'cart.ts', side: 'RIGHT' as const, startLine: 9, endLine: 9, evidence: 'canReserve(1, 1)' }
  const headSha = 'b'.repeat(40), mergeBaseSha = 'c'.repeat(40)
  const comparison = { headSha, mergeBaseSha, totalChanges: 1, changes: [{ kind: 'modified' as const, before: ref, after: ref }],
    callers: [{ ...caller, origin: 'resolved' as const, commitSha: headSha, blobSha: 'd'.repeat(40), callLine: 9, change: 0 }] }
  const claim = { ...finding, related: [caller] }
  const run = (findings: unknown[], report = comparison, contextBytes = limits.contextBytes) =>
    analyzeDiff(diff, fixture(findings), { ...limits, contextBytes }, async () => true, undefined, report)
  expect(await run([claim])).toMatchObject({ analysis: { findings: [claim], callerExcerpts: 1, promptVersion: 'bug-callers-v1' } })
  expect(await run([claim], comparison, 720)).toMatchObject({ analysis: { findings: [], callerExcerpts: 0 } })
  expect(await run([claim], { ...comparison, callers: [{ ...comparison.callers[0]!, commitSha: mergeBaseSha }] }))
    .toMatchObject({ analysis: { findings: [], callerExcerpts: 0 } })
  expect(await run([{ ...claim, related: [{ ...caller, evidence: 'fiction' }] }, { ...claim, ...caller }]))
    .toMatchObject({ analysis: { rejected: { primary_evidence_mismatch: 1, related_evidence_mismatch: 1 } } })
})
