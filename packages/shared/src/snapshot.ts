export type SourceBlob = { path: string, sha: string, text: string }
export type IndexedFile = Pick<SourceBlob, 'path' | 'sha'>
export type IndexedSymbol = { ordinal: number, path: string, name: string, startLine: number, endLine: number }
export type CallSite = { target: number, owner?: number, path: string, line: number, column: number }
export type SymbolGraph = { files: IndexedFile[], symbols: IndexedSymbol[], calls: CallSite[] }

export type PublicExport = { path: string, name: string, target: number, fingerprint: string, exportLines: [number, number] | null }
export type CompiledGraph = SymbolGraph & { exports: PublicExport[] }

export type IndexResult =
  | { reason: string }
  | { profile: string, comparison?: import('./comparison.js').Comparison, targets: number[], snapshot: { id: string } | { graph: SymbolGraph } }

// Bump when discovery, compiler settings, graph semantics or limits change.
export const indexVersion = 'typescript-call-owners-v2'
export const snapshotLimits = { files: 80, bytes: 1024 * 1024, fileBytes: 96 * 1024, entries: 20000, graphRows: 12000 }
