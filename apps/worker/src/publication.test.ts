import { expect, it } from 'vitest'
import { buildReport } from './publication.js'

const head = 'b'.repeat(40)
const diff = [
  'diff --git a/before.ts b/after.ts', 'rename from before.ts', 'rename to after.ts',
  '--- a/before.ts', '+++ b/after.ts', '@@ -1 +1 @@', '-guard()', '+run()',
].join('\n')
const finding = { id: '1', path: 'before.ts', side: 'LEFT', startLine: 1, endLine: 1, evidence: 'guard()',
  related: [], severity: 'HIGH', title: 'Removed guard', description: '@someone\n\n# forged heading',
  suggestedFix: 'Restore guard()', confidence: 0.6, validationStatus: 'SUPPORTED', validationLine: 1,
  validationRationale: 'The guard is required.' }
const summary = { includedHunks: 1, omittedHunks: 0, rejectedCount: 0, excludedFiles: 0 }

it('maps a deleted line of a rename to the current path and keeps untrusted Markdown inside a code block', () => {
  const report = buildReport(head, { ...summary, findings: [finding] }, diff)
  expect(report.comments).toMatchObject([{ path: 'after.ts', side: 'LEFT', line: 1 }])
  expect(report.comments[0]?.body).toContain('    @someone\n    \n    # forged heading')
  expect(report.annotations).toEqual([])
})

it('caps distinct inline locations and keeps the highest-severity finding at a shared location', () => {
  const rows = Array.from({ length: 7 }, (_, i) => ({ ...finding, id: String(i), path: 'after.ts', evidence: 'line ' + i,
    validationLine: i + 1, startLine: i + 1, endLine: i + 1, side: 'RIGHT', severity: 'MEDIUM' }))
  const patch = ['diff --git a/after.ts b/after.ts', '--- a/after.ts', '+++ b/after.ts', '@@ -1 +1,7 @@', '-old',
    ...rows.map(r => '+' + r.evidence)].join('\n')
  const report = buildReport(head, { ...summary, findings: [...rows, { ...rows[6]!, title: 'Urgent', severity: 'CRITICAL' }] }, patch)
  expect(report.comments.map(c => c.line)).toEqual([7, 1, 2, 3, 4])
  expect(report.annotations.map(a => a.title)[0]).toBe('Urgent')
})

it('withholds delivery when primary or related evidence has moved outside the PR diff', () => {
  for (const row of [{ ...finding, validationLine: null }, { ...finding, evidence: 'other()' }, { ...finding, related: [
    { path: 'other.ts', side: 'LEFT', startLine: 1, endLine: 1, evidence: 'guard()' },
  ] }]) expect(() => buildReport(head, { ...summary, findings: [row] }, diff)).toThrow('pr_diff_location_changed')
})
