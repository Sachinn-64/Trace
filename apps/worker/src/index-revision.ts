import { compareExports } from './compare-exports.js'
import { createRequire } from 'node:module'
import { fork } from 'node:child_process'
import { createHash } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { cachedSymbols, type Database } from '@trace/database'
import { InvalidDiff, parseDiff, reviewable, type FileChange } from '@trace/diff-engine'
import { SnapshotLimit, type githubSnapshot } from '@trace/github/snapshot'
import type { ReviewMessage } from '@trace/shared/github'
import { indexVersion, type IndexedSymbol, type IndexResult, type SourceBlob, type CompiledGraph } from '@trace/shared/snapshot'

type Range = Pick<IndexedSymbol, 'ordinal' | 'path' | 'startLine' | 'endLine'>

// Keep the compiler off the queue event loop and bound each process independently.
function compile(files: SourceBlob[], compare: boolean): Promise<{ graph: CompiledGraph } | { reason: string }> {
  return new Promise((resolve, reject) => {
    const child = fork(fileURLToPath(new URL('./compile-snapshot.ts', import.meta.url)), [], {
      cwd: fileURLToPath(new URL('..', import.meta.url)), execArgv: ['--max-old-space-size=192', '--import', createRequire(import.meta.url).resolve('tsx')],
      env: { TSX_DISABLE_CACHE: '1' }, stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
    })
    const timer = setTimeout(() => { child.kill('SIGKILL'); resolve({ reason: 'index_compiler_timeout' }) }, 12000)
    child.once('exit', () => { clearTimeout(timer); resolve({ reason: 'index_compiler_failed' }) })
    child.once('error', error => { clearTimeout(timer); reject(error) })
    child.once('message', resolve)
    child.send({ files, compare })
  })
}

function changedTargets(files: FileChange[], symbols: Range[]) {
  const ranges = new Map<string, { added: Set<number>, deletedAt: Set<number> }>()
  for (const file of files) {
    if (!file.newPath) continue
    const added = new Set<number>(), deletedAt = new Set<number>()
    for (const h of file.hunks) {
      let next = h.newStart
      for (const line of h.lines) {
        if (line.newLine === null) deletedAt.add(next)
        else {
          next = line.newLine + 1
          if (line.kind === 'add') added.add(line.newLine)
        }
      }
    }
    ranges.set(file.newPath, { added, deletedAt })
  }
  return symbols.filter(s => {
    const change = ranges.get(s.path)
    if (!change) return false
    for (let line = s.startLine; line <= s.endLine; line++) {
      if (change.added.has(line) || (line > s.startLine && change.deletedAt.has(line))) return true
    }
    return false
  }).map(s => s.ordinal)
}

export function indexRevision(db: Database, load: ReturnType<typeof githubSnapshot>, exclusions: readonly string[],
  mergeBase?: (job: ReviewMessage) => Promise<string>) {
  const profile = createHash('sha256').update(JSON.stringify([indexVersion, [...new Set(exclusions)].sort()])).digest('hex')
  return async (job: ReviewMessage, diff?: string): Promise<IndexResult> => {
    if (!diff || diff.split('\n', 20001).length > 20000) return { reason: 'index_diff_limit' }
    let changed
    try { changed = parseDiff(diff).filter(f => reviewable(f, exclusions)) } catch (err) {
      if (err instanceof InvalidDiff) return { reason: 'index_invalid_diff' }
      throw err
    }
    if (!changed.length || (!mergeBase && !changed.some(f => f.newPath && f.hunks.length))) return { reason: 'index_no_changed_source' }
    const cached = !mergeBase && await cachedSymbols(db, job, profile)
    if (cached) return { profile, snapshot: { id: cached.id }, targets: changedTargets(changed, cached.files.flatMap(f => f.symbols)) }
    try {
      const include = (path: string) => reviewable({ oldPath: null, newPath: path, binary: false }, exclusions)
      const files = await load(job, include)
      const result = await compile(files, Boolean(mergeBase))
      if ('reason' in result) return result
      const targets = changedTargets(changed, result.graph.symbols)
      if (!mergeBase) return { profile, targets, snapshot: result }
      const sha = await mergeBase(job)
      const oldFiles = await load(job, include, sha)
      const old = await compile(oldFiles, true)
      if ('reason' in old) return old
      const comparison = compareExports({ sha, graph: old.graph, files: oldFiles },
        { sha: job.headSha, graph: result.graph, files }, changed, new Set(targets))
      return { profile, targets, snapshot: result, comparison }
    } catch (err) {
      if (err instanceof SnapshotLimit) return { reason: err.message }
      throw err
    }
  }
}
