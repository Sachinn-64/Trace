import { z } from 'zod'
import { commitSha } from './github.js'
import { location, type Location } from './analysis.js'

const range = z.tuple([z.int().positive(), z.int().positive()])
const symbol = z.object({ path: z.string(), name: z.string(), declarationPath: z.string(), declarationLines: range, exportLines: range.nullable() })
export const exportChange = z.object({
  kind: z.enum(['added', 'modified', 'removed', 'renamed', 'moved']),
  before: symbol.nullable(), after: symbol.nullable(),
})
const excerpt = location.extend({
  commitSha, blobSha: commitSha, callLine: z.int().positive(), change: z.int().nonnegative(),
  via: z.object({ path: z.string(), name: z.string(), callLine: z.int().positive() }).optional(),
  origin: z.enum(['resolved', 'unchanged_blob']),
})
export const comparisonSchema = z.object({
  mergeBaseSha: commitSha, headSha: commitSha, totalChanges: z.int().nonnegative(),
  changes: z.array(exportChange).max(50), callers: z.array(excerpt).max(16),
})
export type ExportChange = z.infer<typeof exportChange>
export type CallerExcerpt = z.infer<typeof excerpt>
export type Comparison = z.infer<typeof comparisonSchema>
export type CallerContext = Omit<CallerExcerpt, 'change'> & { change: ExportChange }

export function hasDirectLink(caller: CallerContext, included: CallerContext[]) {
  const via = caller.via
  return !via || included.some(c => !c.via && c.origin === 'resolved' && c.change === caller.change &&
    c.path === via.path && c.callLine === via.callLine && c.commitSha === caller.commitSha && c.side === caller.side)
}

export function callerContext(report: Comparison): CallerContext[] {
  const callers = report.callers.flatMap(({ change, ...caller }) => {
    const target = report.changes[change]
    if (!target || caller.commitSha !== (caller.side === 'LEFT' ? report.mergeBaseSha : report.headSha)) return []
    return [{ ...caller, change: target }]
  })
  return callers.filter(c => hasDirectLink(c, callers))
}

export function pertainsTo(caller: CallerContext, anchor: Pick<Location, 'path' | 'side'> & Partial<Pick<Location, 'startLine' | 'endLine'>>) {
  const ref = anchor.side === 'LEFT' ? caller.change.before : caller.change.after
  if (!ref) return false
  const overlaps = (lines: [number, number] | null) => lines && (anchor.startLine === undefined ||
    (anchor.startLine <= lines[1] && anchor.endLine! >= lines[0]))
  return Boolean((ref.path === anchor.path && overlaps(ref.exportLines)) ||
    (ref.declarationPath === anchor.path && overlaps(ref.declarationLines)))
}

export function matchingCaller(loc: Location, callers: CallerContext[]) {
  return callers.find(c => loc.path === c.path && loc.side === c.side &&
    loc.startLine >= c.startLine && loc.endLine <= c.endLine && loc.startLine <= c.callLine && loc.endLine >= c.callLine &&
    c.evidence.split('\n').slice(loc.startLine - c.startLine, loc.endLine - c.startLine + 1).join('\n') === loc.evidence)
}
