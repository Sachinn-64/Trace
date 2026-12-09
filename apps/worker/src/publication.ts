import { setTimeout as delay } from 'node:timers/promises'
import { claimPublication, confirmWrite, deferPublication, reserveWrite, type Database, type PublicationClaim } from '@trace/database'
import { GitHubFailure, RejectedWrite } from '@trace/github/client'
import type { Publisher, Report } from '@trace/github/publication'
import { changedAnchor, checkLocation, parseDiff, type Context } from '@trace/review-engine'
import { callerContext, comparisonSchema, matchingCaller, pertainsTo } from '@trace/shared/comparison'
import { candidate } from '@trace/shared/analysis'

const storedCandidate = candidate.strip()
const priority: Record<string, number> = { CRITICAL: 0, HIGH: 1, MEDIUM: 2, LOW: 3, INFO: 4 }
function block(text: string) {
  // Indent every line so untrusted Markdown, mentions and HTML render as code.
  return text.replace(/\r\n?/g, '\n').split('\n').map(line => '    ' + line).join('\n')
}

type Analysis = PublicationClaim['analysis']
type ReportFinding = Pick<Analysis['findings'][number], keyof typeof candidate.shape |
  'id' | 'validationStatus' | 'validationRationale' | 'validationLine'>
type ReportAnalysis = Pick<Analysis, 'includedHunks' | 'omittedHunks' | 'excludedFiles' | 'rejectedCount'> & { findings: ReportFinding[] }

export function buildReport(headSha: string, analysis: ReportAnalysis, diff: string, storedComparison?: unknown): Report {
  const comparison = comparisonSchema.safeParse(storedComparison)
  const callers = comparison.success && comparison.data.headSha === headSha ? callerContext(comparison.data) : []
  const contexts: Context[] = parseDiff(diff).flatMap(file =>
    file.hunks.map(h => ({ oldPath: file.oldPath, newPath: file.newPath, lines: h.lines })))
  const comments: Report['comments'] = []
  const annotations: Report['annotations'] = []
  const supported = analysis.findings.filter(f => f.validationStatus === 'SUPPORTED')
  const seen = new Set<string>()
  for (const row of supported.sort((a, b) => (priority[a.severity] ?? 5) - (priority[b.severity] ?? 5)
    || a.path.localeCompare(b.path) || a.startLine - b.startLine || a.id.localeCompare(b.id))) {
    const f = storedCandidate.parse(row)
    const anchor = changedAnchor(f, contexts, row.validationLine ?? undefined)
    if (!anchor || row.validationLine === null || !f.related.every(r => checkLocation(r, contexts, false) || matchingCaller(r, callers.filter(c => pertainsTo(c, f))))) throw new GitHubFailure('pr_diff_location_changed', 'STALE')
    const key = JSON.stringify([anchor.path, anchor.side, anchor.line])
    if (seen.has(key) || comments.length >= 5) continue
    seen.add(key)
    const related = f.related.map(r => {
      const caller = matchingCaller(r, callers.filter(c => pertainsTo(c, f)))
      const revision = caller ? ' @ ' + caller.commitSha.slice(0, 12) : ''
      return r.path + revision + ' (' + r.side + ' ' + r.startLine + '–' + r.endLine + ')\n' + r.evidence
    }).join('\n')
    const body = ['**' + f.severity + ' · Potential bug**', block(f.title + '\n' + f.description),
      'Evidence', block(f.evidence), 'Validation', block(row.validationRationale), 'Suggested fix', block(f.suggestedFix)]
    if (related) body.push('Related lines', block(related))
    comments.push({ ...anchor, body: body.join('\n\n') })
    if (anchor.side === 'RIGHT') annotations.push({ path: anchor.path, start_line: anchor.line, end_line: anchor.line,
      annotation_level: 'notice', title: f.title.slice(0, 200), message: f.description + '\nSuggested fix: ' + f.suggestedFix })
  }
  const withheld = analysis.findings.length - supported.length
  const summary = ['**Trace review** · `' + headSha.slice(0, 12) + '`',
    'Reviewed ' + analysis.includedHunks + ' diff hunks. Omitted hunks: ' + analysis.omittedHunks +
      '. Excluded files: ' + analysis.excludedFiles + '.',
    'Supported findings: ' + supported.length + '. Inline comments: ' + comments.length +
      '. Withheld after claim validation: ' + withheld + '. Discarded during evidence checks: ' + analysis.rejectedCount + '.',
  ].join('\n\n')
  return { summary, comments, annotations }
}

export async function publishNext(db: Database, connect: Publisher) {
  const claim = await claimPublication(db)
  if (!claim) return false
  let ambiguous = claim.intent
  try {
    const github = await connect(claim.job)
    if (claim.intent) {
      const remote = await github.find(claim.stage, claim.id)
      if (remote) await confirmWrite(db, claim, remote)
      else await deferPublication(db, claim, 'unconfirmed_' + claim.stage, 'RETRY', true)
      return true
    }
    await github.current()
    const report = buildReport(claim.job.headSha, claim.analysis, await github.diff(), claim.comparison)
    await github.current()
    if (!await reserveWrite(db, claim)) {
      await deferPublication(db, claim, 'revision_or_access_changed', 'STALE', false)
      return true
    }
    ambiguous = true
    const id = await github.send(claim.stage, claim.id, report)
    await confirmWrite(db, claim, id)
  } catch (err) {
    if (err instanceof RejectedWrite) ambiguous = false
    const failure = err instanceof GitHubFailure ? err : new GitHubFailure('publication_request_failed', 'RETRY')
    await deferPublication(db, claim, failure.code, failure.disposition, ambiguous, failure.retryAt)
  }
  return true
}

export function startPublisher(db: Database, connect: Publisher, onError: () => void) {
  const stop = new AbortController()
  async function poll() {
    while (!stop.signal.aborted) {
      try { if (await publishNext(db, connect)) continue } catch { onError() }
      await delay(1000, undefined, { signal: stop.signal }).catch(() => {})
    }
  }
  const done = poll()
  return async () => { stop.abort(); await done }
}
