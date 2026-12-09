import ts from 'typescript'
import { snapshotLimits, type SourceBlob, type SymbolGraph } from '@trace/shared/snapshot'

function unalias(symbol: ts.Symbol, checker: ts.TypeChecker) {
  return symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol
}

// Every compiler read goes through this in-memory map, including relative imports.
export function indexSymbols(files: SourceBlob[]): SymbolGraph {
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
  const graph: SymbolGraph = { files: files.map(({ path, sha }) => ({ path, sha })), symbols: [], calls: [] }
  const targets = new Map<ts.Symbol, number>()
  for (const source of program.getSourceFiles()) {
    const mod = checker.getSymbolAtLocation(source)
    if (!mod) continue
    for (const exp of checker.getExportsOfModule(mod)) {
      const symbol = unalias(exp, checker)
      if (targets.has(symbol)) continue
      const declarations = symbol.declarations ?? []
      const decl = declarations.find(d => ts.isFunctionDeclaration(d) && d.body) ?? symbol.valueDeclaration
      if (!decl || !sources.has(decl.getSourceFile().fileName)) continue
      const value = ts.isVariableDeclaration(decl) ? decl.initializer : ts.isExportAssignment(decl) ? decl.expression : undefined
      if (!ts.isFunctionDeclaration(decl) && !(value && (ts.isArrowFunction(value) || ts.isFunctionExpression(value)))) continue
      const file = decl.getSourceFile()
      const first = declarations.find(d => d.getSourceFile() === file) ?? decl
      const ordinal = graph.symbols.length
      targets.set(symbol, ordinal)
      graph.symbols.push({ ordinal, name: symbol.getName(), path: file.fileName.slice(1),
        startLine: file.getLineAndCharacterOfPosition(first.getStart(file)).line + 1,
        endLine: file.getLineAndCharacterOfPosition(decl.end - 1).line + 1 })
      if (graph.symbols.length > snapshotLimits.graphRows) throw new Error('index_graph_limit')
    }
  }
  for (const source of program.getSourceFiles()) {
    function visit(node: ts.Node) {
      if (ts.isCallExpression(node)) {
        const callee = ts.isPropertyAccessExpression(node.expression) ? node.expression.name : node.expression
        const symbol = checker.getSymbolAtLocation(callee)
        const target = symbol && targets.get(unalias(symbol, checker))
        if (target !== undefined) {
          const { line, character } = source.getLineAndCharacterOfPosition(callee.getStart(source))
          graph.calls.push({ target, path: source.fileName.slice(1), line: line + 1, column: character + 1 })
          if (graph.calls.length + targets.size > snapshotLimits.graphRows) throw new Error('index_graph_limit')
        }
      }
      ts.forEachChild(node, visit)
    }
    visit(source)
  }
  return graph
}
