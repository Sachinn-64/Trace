import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'
import { parseDiff, reviewable } from './index.js'

const diff = readFileSync(new URL('../../../tests/fixtures/inventory.diff', import.meta.url), 'utf8')
it('maps both sides and preserves indentation', () => {
  const [file] = parseDiff(diff)
  expect(file?.hunks[0]?.lines).toEqual([
    { kind: 'context', oldLine: 4, newLine: 4, text: '  if (requested <= 0) return false' },
    { kind: 'delete', oldLine: 5, newLine: null, text: '  return stock >= requested' },
    { kind: 'add', oldLine: null, newLine: 5, text: '  return stock > requested' },
    { kind: 'context', oldLine: 6, newLine: 6, text: '}' },
  ])
})
it('recognizes renames, quoted UTF-8, binary changes, additions and deletions', () => {
  const patch = [
    'diff --git "a/caf\\303\\251.ts" "b/hot coffee.ts"', 'similarity index 100%',
    'rename from "caf\\303\\251.ts"', 'rename to hot coffee.ts',
    'diff --git a/img.png b/img.png', 'Binary files a/img.png and b/img.png differ',
    'diff --git a/new.ts b/new.ts', 'new file mode 100644', '--- /dev/null', '+++ b/new.ts',
    '@@ -0,0 +1 @@', '+abc', '\\ No newline at end of file',
    'diff --git a/old.ts b/old.ts', 'deleted file mode 100644', '--- a/old.ts', '+++ /dev/null',
    '@@ -1 +0,0 @@', '-old',
  ].join('\n')
  const [rename, binary, added, deleted] = parseDiff(patch)
  expect(rename).toMatchObject({ kind: 'renamed', oldPath: 'café.ts', newPath: 'hot coffee.ts' })
  expect(binary?.binary).toBe(true)
  expect(added).toMatchObject({ kind: 'added', oldPath: null })
  expect(deleted).toMatchObject({ kind: 'deleted', newPath: null })
})
it('detects a truncated hunk and an unexpected patch format', () => {
  expect(() => parseDiff(diff.replace(' }\n', ''))).toThrow('invalid_or_truncated_diff')
  expect(() => parseDiff('HTTP error page')).toThrow()
})
it('resets line numbers between hunks and excludes generated and configured files', () => {
  const [file] = parseDiff(diff + '@@ -22 +30 @@\n-a\n+b\n')
  expect(file?.hunks[1]?.lines.at(-1)?.newLine).toBe(30)
  expect(reviewable(file!, ['src'])).toBe(false)
  expect(reviewable({ ...file!, newPath: 'lib/client.generated.ts' }, [])).toBe(false)
  expect(reviewable(file!, ['src/client'])).toBe(true)
})
it('rejects missing hunks and honors exclusions on both sides of a rename', () => {
  expect(() => parseDiff('diff --git a/a.js b/a.js\n--- a/a.js\n+++ b/a.js\n')).toThrow()
  const [renamed] = parseDiff('diff --git a/private/a.js b/a.js\nrename from private/a.js\nrename to a.js\n')
  expect(reviewable(renamed!, ['private'])).toBe(false)
})
