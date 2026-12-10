import ts from 'typescript'

// A star export inherits the target symbol's declarations. Walk the module edges
// to find the statement that actually makes this value available at runtime.
export function runtimeExports(checker: ts.TypeChecker) {
  const modules = new Map<ts.Symbol, { names: Map<string, ts.Symbol>, stars: ts.ExportDeclaration[] }>()
  function exportsOf(mod: ts.Symbol) {
    const cached = modules.get(mod)
    if (cached) return cached
    const source = mod.declarations?.find(ts.isSourceFile)
    const stars = source?.statements.filter(ts.isExportDeclaration)
      .filter(d => !d.exportClause && !d.isTypeOnly && d.moduleSpecifier) ?? []
    const names = new Map(checker.getExportsOfModule(mod).map(s => [s.getName(), s]))
    const result = { names, stars }
    modules.set(mod, result)
    return result
  }

  return function declaration(mod: ts.Symbol, name: string): ts.Node | undefined {
    type Step = { mod: ts.Symbol, name: string, first?: ts.Node }
    const pending: Step[] = [{ mod, name }]
    const visited = new Map<ts.Symbol, Set<string>>()
    for (let i = 0; i < pending.length; i++) {
      const step = pending[i]!
      const names = visited.get(step.mod) ?? new Set<string>()
      if (names.has(step.name)) continue
      names.add(step.name)
      visited.set(step.mod, names)
      const table = exportsOf(step.mod)
      const exp = table.names.get(step.name)
      if (!exp) continue
      const source = step.mod.declarations?.find(ts.isSourceFile)
      const local = exp.declarations?.find(d => d.getSourceFile() === source)
      if (local) {
        if (ts.isTypeOnlyExportDeclaration(local)) continue
        if (ts.isExportSpecifier(local)) {
          let specifier = local.parent.parent.moduleSpecifier
          let remoteName = (local.propertyName ?? local.name).text
          if (!specifier) {
            const imported = checker.getExportSpecifierLocalTargetSymbol(local)?.declarations?.[0]
            if (imported && ts.isTypeOnlyImportDeclaration(imported)) continue
            if (imported && ts.isImportSpecifier(imported)) {
              specifier = imported.parent.parent.parent.moduleSpecifier
              remoteName = (imported.propertyName ?? imported.name).text
            } else if (imported && ts.isImportClause(imported)) {
              specifier = imported.parent.moduleSpecifier
              remoteName = 'default'
            }
          }
          if (specifier) {
            const remote = checker.getSymbolAtLocation(specifier)
            if (remote) pending.push({ mod: remote, name: remoteName, first: step.first ?? local })
            continue
          }
        }
        return step.first ?? local
      }
      if (step.name === 'default') continue
      for (const star of table.stars) {
        const remote = checker.getSymbolAtLocation(star.moduleSpecifier!)
        if (remote && exportsOf(remote).names.get(step.name) === exp)
          pending.push({ mod: remote, name: step.name, first: step.first ?? star })
      }
    }
  }
}
