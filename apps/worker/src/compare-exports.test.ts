import { createHash } from 'node:crypto'
import { expect, it } from 'vitest'
import { indexSymbols } from '@trace/code-intelligence'
import { parseDiff } from '@trace/diff-engine'
import { callerContext } from '@trace/shared/comparison'
import { compareExports } from './compare-exports.js'

function revision(sha: string, sources: Record<string, string>) {
  const files = Object.entries(sources).map(([path, text]) => ({
    path, text, sha: createHash('sha1').update('blob ' + Buffer.byteLength(text) + '\0' + text).digest('hex'),
  }))
  return { sha: sha.repeat(40), files, graph: indexSymbols(files) }
}
const original = 'export function lookup() { return 1 }'
const renamed = 'export function find() { return 1 }'
const using = "import {lookup} from './users'\nexport const value = lookup()"
const old = revision('a', { 'users.ts': original, 'profile.ts': using })
const patch = parseDiff(['diff --git a/users.ts b/users.ts', '--- a/users.ts', '+++ b/users.ts', '@@ -1 +1 @@', '-' + original, '+' + renamed].join('\n'))
it('traces a public rename and pins an unresolved surviving call to the identical head blob', () => {
  const head = revision('b', { 'users.ts': renamed, 'profile.ts': using })
  const report = compareExports(old, head, patch, new Set())
  expect(report.changes).toMatchObject([{ kind: 'renamed', before: { name: 'lookup' }, after: { name: 'find' } }])
  expect(callerContext(report)).toMatchObject([
    { side: 'RIGHT', path: 'profile.ts', callLine: 2, commitSha: head.sha, origin: 'unchanged_blob' },
    { side: 'LEFT', path: 'profile.ts', callLine: 2, commitSha: old.sha, origin: 'resolved' },
  ])
})
it('supplies the repaired import and call from the head of a rename', () => {
  const head = revision('b', { 'users.ts': renamed, 'profile.ts': using.replaceAll('lookup', 'find') })
  const report = compareExports(old, head, patch, new Set())
  expect(report.callers.map(c => [c.side, c.origin, c.evidence])).toEqual([
    ['RIGHT', 'resolved', using.replaceAll('lookup', 'find')], ['LEFT', 'resolved', using],
  ])
})
it('retains only historical evidence for a deleted export when the caller file also disappears', () => {
  const deleted = parseDiff('diff --git a/users.ts b/users.ts\ndeleted file mode 100644\n--- a/users.ts\n+++ /dev/null\n@@ -1 +0,0 @@\n-' + original)
  const report = compareExports(old, revision('b', {}), deleted, new Set())
  expect(report.changes).toMatchObject([{ kind: 'removed', after: null }])
  expect(report.callers.map(c => c.side)).toEqual(['LEFT'])
})
it('compares public aliases and leaves ambiguous renames unpaired', () => {
  const lib = 'function internal() {}\nexport {internal as '
  const before = revision('a', { 'users.ts': lib + 'x, internal as y}' })
  const after = revision('b', { 'users.ts': lib + 'u, internal as v}' })
  expect(compareExports(before, after, patch, new Set()).changes.map(c => c.kind)).toEqual(['removed', 'removed', 'added', 'added'])
})
it('recognizes removal of a runtime export when a barrel changes to an explicit type-only re-export', () => {
  const files = { 'lib.ts': original, 'users.ts': "export { lookup } from './lib'" }
  const base = revision('a', files)
  const head = revision('b', { ...files, 'users.ts': "export type { lookup } from './lib'" })
  expect(compareExports(base, head, patch, new Set()).changes).toMatchObject([
    { kind: 'removed', before: { path: 'users.ts', name: 'lookup' }, after: null },
  ])
})
