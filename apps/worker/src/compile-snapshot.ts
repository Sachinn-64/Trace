import { indexSymbols } from '@trace/code-intelligence'
import type { SourceBlob } from '@trace/shared/snapshot'

process.once('message', ({ files, compare }: { files: SourceBlob[], compare: boolean }) => {
  try {
    process.send!({ graph: indexSymbols(files, compare) })
  } catch (err) {
    const reason = err instanceof Error && ['index_syntax_error', 'index_graph_limit'].includes(err.message)
      ? err.message : 'index_compiler_failed'
    process.send!({ reason })
  } finally { process.disconnect() }
})
