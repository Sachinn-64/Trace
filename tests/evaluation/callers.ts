import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { openAI } from '../../packages/ai/src/index.js'
import { indexSymbols } from '../../packages/code-intelligence/src/index.js'
import { parseDiff } from '../../packages/diff-engine/src/index.js'
import { analyzeDiff } from '../../packages/review-engine/src/index.js'
import { compareExports } from '../../apps/worker/src/compare-exports.js'
import { readConfig, workerConfig } from '@trace/shared/config'

const oldExport = 'export function lookup() { return 1 }'
const newExport = 'export function find() { return 1 }'
const oldCaller = "import {lookup} from './lib.js'\nexport const value = lookup()"
const fixedCaller = oldCaller.replaceAll('lookup', 'find')

function snapshot(lib: string, caller: string, other: { path: string, text: string }[] = []) {
  const files = [{ path: 'lib.js', text: lib }, { path: 'consumer.js', text: caller }, ...other].map(file => ({
    ...file, sha: createHash('sha1').update('blob ' + Buffer.byteLength(file.text) + '\0' + file.text).digest('hex'),
  }))
  // Synthetic fixture revision IDs, derived solely from the supplied source files.
  return { files, graph: indexSymbols(files), sha: createHash('sha1').update(JSON.stringify(files)).digest('hex') }
}
function patch(path: string, old: string, next: string) {
  const lines = old.split('\n'), updated = next.split('\n')
  return ['diff --git a/' + path + ' b/' + path, '--- a/' + path, '+++ b/' + path,
    '@@ -1,' + lines.length + ' +1,' + updated.length + ' @@', ...lines.map(l => '-' + l), ...updated.map(l => '+' + l)].join('\n') + '\n'
}

const live = process.argv.includes('--live')
const env = live ? readConfig(workerConfig) : undefined
if (live && !(env?.OPENAI_API_KEY && env.OPENAI_REVIEW_MODEL)) throw new Error('Configure the OpenAI reviewer before running a live evaluation.')
const provider = env?.OPENAI_API_KEY && env.OPENAI_REVIEW_MODEL ? openAI(env.OPENAI_API_KEY, env.OPENAI_REVIEW_MODEL) : null
const base = snapshot(oldExport, oldCaller)
for (const repaired of [false, true]) {
  const head = snapshot(newExport, repaired ? fixedCaller : oldCaller)
  const diff = patch('lib.js', oldExport, newExport) + (repaired ? patch('consumer.js', oldCaller, fixedCaller) : '')
  const comparison = compareExports(base, head, parseDiff(diff), new Set([0]))
  const caseName = repaired ? 'caller updated' : 'caller still imports lookup'
  if (!provider || !env) {
    process.stdout.write(JSON.stringify({ case: caseName, expectedImportFailure: !repaired,
      headCallerEvidence: comparison.callers.filter(c => c.side === 'RIGHT').map(c => c.evidence) }) + '\n')
    continue
  }
  for (const mode of ['diff', 'callers']) {
    const start = performance.now()
    const pricing = env.REVIEW_MAX_COST_USD && env.REVIEW_INPUT_USD_PER_MTOK && env.REVIEW_OUTPUT_USD_PER_MTOK
      ? { maxCost: env.REVIEW_MAX_COST_USD, input: env.REVIEW_INPUT_USD_PER_MTOK, output: env.REVIEW_OUTPUT_USD_PER_MTOK } : undefined
    const result = await analyzeDiff(diff, provider, { contextBytes: env.REVIEW_CONTEXT_BYTES, outputTokens: env.REVIEW_OUTPUT_TOKENS,
      excludedPaths: [], pricing }, async () => true, async () => true, mode === 'callers' ? comparison : undefined)
    // Keep the expected outcome out of both model requests. Print the claims for manual adjudication.
    process.stdout.write(JSON.stringify({ case: caseName, mode, expectedImportFailure: !repaired,
      latencyMs: Math.round(performance.now() - start), result }) + '\n')
  }
}

// Compare retrieval itself on identical revisions. No model is needed to check
// whether the review contains the downstream dereference (or its guard).
for (const guarded of [false, true]) {
  const view = { path: 'view.js', text: "import {forward} from './consumer.js'\n" +
    (guarded ? 'export const name = forward()?.name' : 'export const name = forward().name') }
  const wrapper = "import {lookup} from './lib.js'\nexport function forward() { return lookup() }"
  const original = 'export function lookup() { return { name: "sample" } }'
  const modified = 'export function lookup() { return null }'
  const before = snapshot(original, wrapper, [view]), after = snapshot(modified, wrapper, [view])
  const changes = parseDiff(patch('lib.js', original, modified))
  for (const depth of [1, 2] as const) {
    const report = compareExports(before, after, changes, new Set(), depth)
    const downstream = report.callers.find(c => c.side === 'RIGHT' && c.path === view.path)
    assert.equal(Boolean(downstream), depth === 2)
    if (downstream) {
      assert.equal(downstream.evidence, view.text)
      assert.equal(downstream.via?.name, 'forward')
    }
    process.stdout.write(JSON.stringify({ case: guarded ? 'guarded downstream read' : 'unguarded downstream read',
      depth, retrievedDownstream: Boolean(downstream), excerpts: report.callers.length }) + '\n')
  }
}
