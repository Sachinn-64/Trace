export type ChangeLine = {
  kind: 'add' | 'delete' | 'context'
  oldLine: number | null
  newLine: number | null
  text: string
}
export type Hunk = { oldStart: number, newStart: number, lines: ChangeLine[] }
export type FileChange = {
  oldPath: string | null
  newPath: string | null
  kind: 'added' | 'deleted' | 'renamed' | 'copied' | 'modified'
  binary: boolean
  hunks: Hunk[]
}

export class InvalidDiff extends Error {
  constructor() { super('invalid_or_truncated_diff') }
}

// Git can quote paths using C escapes and octal UTF-8 bytes.
function unquote(raw: string) {
  if (!raw.startsWith('"')) return raw
  if (!raw.endsWith('"')) throw new InvalidDiff()
  const bytes: number[] = []
  const escapes: Record<string, number> = { a: 7, b: 8, t: 9, n: 10, v: 11, f: 12, r: 13, '"': 34, '\\': 92 }
  for (const part of raw.slice(1, -1).match(/\\[0-7]{3}|\\.|[^\\]+/gu) ?? []) {
    if (!part.startsWith('\\')) {
      for (const byte of Buffer.from(part)) bytes.push(byte)
    } else {
      const byte = part.length === 4 ? parseInt(part.slice(1), 8) : escapes[part[1]!]
      if (byte === undefined || byte > 255) throw new InvalidDiff()
      bytes.push(byte)
    }
  }
  return Buffer.from(bytes).toString('utf8')
}

function sidePath(raw: string, prefix: string) {
  const value = unquote(raw.replace(/\t$/, ''))
  if (value === '/dev/null') return null
  if (!value.startsWith(prefix) || value.length <= 2) throw new InvalidDiff()
  return value.slice(2)
}

function fileHeader(text: string): FileChange {
  const match = /^("(?:\\.|[^"\\])*"|a\/.*?) ("(?:\\.|[^"\\])*"|b\/.*)$/.exec(text)
  if (!match) throw new InvalidDiff()
  return { oldPath: sidePath(match[1]!, 'a/'), newPath: sidePath(match[2]!, 'b/'), kind: 'modified', binary: false, hunks: [] }
}

export function parseDiff(diff: string): FileChange[] {
  const files: FileChange[] = []
  const lines = diff.split('\n')
  if (lines.at(-1) === '') lines.pop()
  let expectingNewPath = false
  let expectingHunk = false
  let file: FileChange | undefined
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!.replace(/\r$/, '')
    if ((expectingNewPath && !line.startsWith('+++ ')) || (expectingHunk && !line.startsWith('@@ '))) throw new InvalidDiff()
    if (line.startsWith('diff --git ')) {
      file = fileHeader(line.slice(11))
      files.push(file)
      continue
    }
    if (!file) throw new InvalidDiff()
    if (line.startsWith('@@')) {
      const range = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@(?: .*)?$/.exec(line)
      if (!range || file.binary) throw new InvalidDiff()
      let old = Number(range[1]), next = Number(range[3])
      let removed = Number(range[2] ?? 1), added = Number(range[4] ?? 1)
      if (![old, next, old + removed, next + added].every(Number.isSafeInteger) ||
          (removed && old === 0) || (added && next === 0)) throw new InvalidDiff()
      expectingHunk = false
      const hunk: Hunk = { oldStart: old, newStart: next, lines: [] }
      file.hunks.push(hunk)
      while (removed || added) {
        const source = lines[++i]?.replace(/\r$/, '')
        if (source === '\\ No newline at end of file') continue
        const marker = source?.[0]
        if (marker !== '+' && marker !== '-' && marker !== ' ') throw new InvalidDiff()
        if (marker !== '+' && --removed < 0) throw new InvalidDiff()
        if (marker !== '-' && --added < 0) throw new InvalidDiff()
        hunk.lines.push({ kind: marker === '+' ? 'add' : marker === '-' ? 'delete' : 'context',
          oldLine: marker === '+' ? null : old++, newLine: marker === '-' ? null : next++, text: source!.slice(1) })
      }
    } else if (line.startsWith('--- ')) {
      if (file.hunks.length) throw new InvalidDiff()
      file.oldPath = sidePath(line.slice(4), 'a/')
      expectingNewPath = true
    } else if (line.startsWith('+++ ')) {
      if (!expectingNewPath) throw new InvalidDiff()
      file.newPath = sidePath(line.slice(4), 'b/')
      if (!file.oldPath) file.kind = 'added'
      if (!file.newPath) file.kind = 'deleted'
      expectingNewPath = false
      expectingHunk = true
    }
    else if (line.startsWith('new file mode ')) { file.kind = 'added'; file.oldPath = null }
    else if (line.startsWith('deleted file mode ')) { file.kind = 'deleted'; file.newPath = null }
    else if (line.startsWith('rename from ')) { file.kind = 'renamed'; file.oldPath = unquote(line.slice(12)) }
    else if (line.startsWith('rename to ')) file.newPath = unquote(line.slice(10))
    else if (line.startsWith('copy from ')) { file.kind = 'copied'; file.oldPath = unquote(line.slice(10)) }
    else if (line.startsWith('copy to ')) file.newPath = unquote(line.slice(8))
    else if (line === 'GIT binary patch' || /^Binary files .+ differ$/.test(line)) file.binary = true
    else if (!file.binary && !/^(index |old mode |new mode |similarity index |dissimilarity index |\\ No newline at end of file$)/.test(line))
      throw new InvalidDiff()
  }
  if (expectingHunk || expectingNewPath) throw new InvalidDiff()
  return files
}

export function reviewable(file: Pick<FileChange, 'oldPath' | 'newPath' | 'binary'>, exclude: readonly string[]) {
  const path = file.newPath ?? file.oldPath
  if (!path || file.binary || !/\.[cm]?[jt]sx?$/i.test(path)) return false
  return [file.oldPath, file.newPath].every(source => {
    if (!source) return true
    const parts = source.split('/')
    return !parts.some(part => ['node_modules', 'dist', 'build', '.next', 'coverage', 'vendor', '__generated__', 'generated'].includes(part))
      && !/\.(?:min|generated|bundle)\.[^.]+$/i.test(source)
      && !exclude.some(prefix => source === prefix || source.startsWith(prefix + '/'))
  })
}
