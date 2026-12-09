import type { FileChange } from '@trace/diff-engine'
import type { Comparison, ExportChange } from '@trace/shared/comparison'
import type { CallSite, CompiledGraph, PublicExport, SourceBlob } from '@trace/shared/snapshot'

export type Revision = { sha: string, graph: CompiledGraph, files: SourceBlob[] }
type Pair = { kind: ExportChange['kind'], before?: PublicExport, after?: PublicExport }

function key(path: string, value: string) { return JSON.stringify([path, value]) }

function group<T, K>(rows: T[], by: (row: T) => K) {
  const groups = new Map<K, T[]>()
  for (const row of rows) {
    const k = by(row)
    const found = groups.get(k)
    if (found) found.push(row)
    else groups.set(k, [row])
  }
  return groups
}

export function compareExports(base: Revision, head: Revision, diff: FileChange[], touched: Set<number>): Comparison {
  const renames = new Map(diff.filter(f => f.kind === 'renamed' && f.oldPath && f.newPath).map(f => [f.oldPath!, f.newPath!]))
  const paths = new Set(diff.flatMap(f => [f.oldPath, f.newPath]))
  const mapped = (path: string) => renames.get(path) ?? path
  const relevant = (rev: Revision, exp: PublicExport) => paths.has(exp.path) || paths.has(rev.graph.symbols[exp.target]!.path)
  const pending = new Map(head.graph.exports.map(e => [key(e.path, e.name), e]))
  const removed: PublicExport[] = []
  const pairs: Pair[] = []
  for (const prev of base.graph.exports) {
    const id = key(mapped(prev.path), prev.name)
    const next = pending.get(id)
    if (!next) {
      if (relevant(base, prev)) removed.push(prev)
      continue
    }
    pending.delete(id)
    if (prev.path !== next.path) pairs.push({ kind: 'moved', before: prev, after: next })
    else if (touched.has(next.target) || (relevant(head, next) && prev.fingerprint !== next.fingerprint))
      pairs.push({ kind: 'modified', before: prev, after: next })
  }
  const added = [...pending.values()].filter(e => relevant(head, e))
  // Pair names only when the declaration (apart from its name) uniquely matches in the mapped module.
  const oldShapes = group(removed, e => key(mapped(e.path), e.fingerprint))
  const newShapes = group(added, e => key(e.path, e.fingerprint))
  for (const prev of removed) {
    const shape = key(mapped(prev.path), prev.fingerprint)
    const matches = newShapes.get(shape)
    if (oldShapes.get(shape)!.length === 1 && matches?.length === 1) {
      const next = matches[0]!
      pairs.push({ kind: 'renamed', before: prev, after: next })
      pending.delete(key(next.path, next.name))
    } else pairs.push({ kind: 'removed', before: prev })
  }
  for (const next of added) if (pending.has(key(next.path, next.name))) pairs.push({ kind: 'added', after: next })
  const priority = { removed: 0, renamed: 1, moved: 2, modified: 3, added: 4 }
  pairs.sort((a, b) => priority[a.kind] - priority[b.kind])
  const report: Comparison = { headSha: head.sha, mergeBaseSha: base.sha, totalChanges: pairs.length, changes: [], callers: [] }
  const files = (rev: Revision) => new Map(rev.files.map(f => [f.path, f]))
  const oldFiles = files(base), newFiles = files(head)
  const oldCalls = group(base.graph.calls, c => c.target), newCalls = group(head.graph.calls, c => c.target)
  const ref = (rev: Revision, exp: PublicExport | undefined): ExportChange['before'] => {
    if (!exp) return null
    const decl = rev.graph.symbols[exp.target]!
    return { path: exp.path, name: exp.name, declarationPath: decl.path,
      declarationLines: [decl.startLine, decl.endLine], exportLines: exp.exportLines }
  }

  const lines = new Map<SourceBlob, string[]>()
  function excerpt(file: SourceBlob, call: CallSite, change: number, side: 'LEFT' | 'RIGHT', origin: 'resolved' | 'unchanged_blob') {
    const source = lines.get(file) ?? file.text.split(/\r\n|[\r\n\u2028\u2029]/)
    lines.set(file, source)
    if (call.line < 1 || call.line > source.length) return
    const startLine = Math.max(1, call.line - 2), endLine = Math.min(source.length, call.line + 1)
    const evidence = source.slice(startLine - 1, endLine).join('\n')
    if (Buffer.byteLength(evidence) > 1500 || !evidence.trim() || report.callers.length >= 16) return
    if (report.callers.some(c => c.change === change && c.path === file.path && c.side === side && c.callLine === call.line)) return
    report.callers.push({ change, path: file.path, side, startLine, endLine, callLine: call.line, evidence,
      blobSha: file.sha, commitSha: side === 'LEFT' ? base.sha : head.sha, origin })
  }
  for (const pair of pairs.slice(0, 50)) {
    const change = report.changes.length
    report.changes.push({ kind: pair.kind, before: ref(base, pair.before), after: ref(head, pair.after) })
    if (report.callers.length >= 16) continue
    const direct = pair.after ? newCalls.get(pair.after.target) ?? [] : []
    for (const c of direct.slice(0, 2)) excerpt(newFiles.get(c.path)!, c, change, 'RIGHT', 'resolved')
    const historical = pair.before ? oldCalls.get(pair.before.target) ?? [] : []
    for (const c of historical.slice(0, 2)) {
      const old = oldFiles.get(c.path)!
      const current = newFiles.get(mapped(c.path))
      if (current?.sha === old.sha) excerpt(current, c, change, 'RIGHT', 'unchanged_blob')
      excerpt(old, c, change, 'LEFT', 'resolved')
    }
  }
  return report
}
