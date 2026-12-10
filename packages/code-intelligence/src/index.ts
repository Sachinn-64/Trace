import ts from 'typescript'
import { runtimeExports } from './runtime-export.js'
import { createHash } from 'node:crypto'
import { snapshotLimits, type SourceBlob, type CompiledGraph } from '@trace/shared/snapshot'

function unalias(symbol: ts.Symbol, checker: ts.TypeChecker) {
  return symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol
}

// Every compiler read goes through this in-memory map, including relative imports.
export function indexSymbols(files: SourceBlob[], compare = true): CompiledGraph {
  const sources = new Map(files.map(f => ['/' + f.path, f.text]))
  const options: ts.CompilerOptions = { allowJs: true, noLib: true, noEmit: true, types: [],
    target: ts.ScriptTarget.ESNext, module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler,
    jsx: ts.JsxEmit.Preserve }
  const host: ts.CompilerHost = {
    fileExists: path => sources.has(path), readFile: path => sources.get(path),
    getSourceFile: (path, version) => {
      const source = sources.get(path)
      return source === undefined ? undefined : ts.createSourceFile(path, source, version, true)
    },
    getCurrentDirectory: () => '/', getDefaultLibFileName: () => '', getCanonicalFileName: p => p,
    useCaseSensitiveFileNames: () => true, getNewLine: () => '\n', writeFile: () => {},
    resolveModuleNames: (names, file) => names.map(name => /^(?:\.\/|\.\.\/)/.test(name)
      ? ts.resolveModuleName(name, file, options, host).resolvedModule : undefined),
  }
  const program = ts.createProgram([...sources.keys()].sort(), options, host)
  if (program.getSyntacticDiagnostics().length) throw new Error('index_syntax_error')
  const checker = program.getTypeChecker()
  const graph: CompiledGraph = { files: files.map(({ path, sha }) => ({ path, sha })), symbols: [], calls: [], exports: [] }
  const runtimeDeclaration = runtimeExports(checker)
  const owners = new Map<ts.Node, number>()
  const fingerprints: string[] = []
  const targets = new Map<ts.Symbol, number>()
  for (const source of program.getSourceFiles()) {
    const mod = checker.getSymbolAtLocation(source)
    if (!mod) continue
    for (const exp of checker.getExportsOfModule(mod)) {
      const symbol = unalias(exp, checker)
      const addExport = (target: number) => {
        if (!compare) return
        const decl = runtimeDeclaration(mod, exp.getName())
        if (!decl) return
        if (exp.getName().includes('\0') || Buffer.byteLength(exp.getName()) > 1024) throw new Error('index_graph_limit')
        if (graph.exports.length >= snapshotLimits.graphRows) throw new Error('index_graph_limit')
        graph.exports.push({ path: source.fileName.slice(1), name: exp.getName(), target, fingerprint: fingerprints[target]!,
          exportLines: [source.getLineAndCharacterOfPosition(decl.getStart(source)).line + 1,
            source.getLineAndCharacterOfPosition(decl.end - 1).line + 1] })
      }
      const existing = targets.get(symbol)
      if (existing !== undefined) { addExport(existing); continue }
      const declarations = symbol.declarations ?? []
      const decl = declarations.find(d => ts.isFunctionDeclaration(d) && d.body) ?? symbol.valueDeclaration
      if (!decl || !sources.has(decl.getSourceFile().fileName)) continue
      const value = ts.isVariableDeclaration(decl) ? decl.initializer : ts.isExportAssignment(decl) ? decl.expression : undefined
      if (!ts.isFunctionDeclaration(decl) && !(value && (ts.isArrowFunction(value) || ts.isFunctionExpression(value)))) continue
      const file = decl.getSourceFile()
      const first = declarations.find(d => d.getSourceFile() === file) ?? decl
      const ordinal = graph.symbols.length
      if (compare) {
        const name = ts.isFunctionDeclaration(decl) || ts.isVariableDeclaration(decl) ? decl.name : undefined
        const text = name ? file.text.slice(decl.getStart(file), name.getStart(file)) + '#' + file.text.slice(name.end, decl.end) : decl.getText(file)
        fingerprints.push(createHash('sha256').update(text).digest('hex'))
        addExport(ordinal)
      }
      owners.set(value ?? decl, ordinal)
      targets.set(symbol, ordinal)
      graph.symbols.push({ ordinal, name: symbol.getName(), path: file.fileName.slice(1),
        startLine: file.getLineAndCharacterOfPosition(first.getStart(file)).line + 1,
        endLine: file.getLineAndCharacterOfPosition(decl.end - 1).line + 1 })
      if (graph.symbols.length > snapshotLimits.graphRows) throw new Error('index_graph_limit')
    }
  }
  for (const source of program.getSourceFiles()) {
    function visit(node: ts.Node, owner?: number) {
      if (ts.isFunctionLike(node) || ts.isClassLike(node)) owner = owners.get(node)
      if (ts.isCallExpression(node)) {
        const callee = ts.isPropertyAccessExpression(node.expression) ? node.expression.name : node.expression
        const symbol = checker.getSymbolAtLocation(callee)
        const target = symbol && targets.get(unalias(symbol, checker))
        if (target !== undefined) {
          const { line, character } = source.getLineAndCharacterOfPosition(callee.getStart(source))
          graph.calls.push({ target, ...(owner !== undefined && { owner }), path: source.fileName.slice(1), line: line + 1, column: character + 1 })
          if (graph.calls.length + targets.size > snapshotLimits.graphRows) throw new Error('index_graph_limit')
        }
      }
      ts.forEachChild(node, child => visit(child, owner))
    }
    visit(source)
  }
  return graph
}
