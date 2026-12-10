import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'
import { indexSymbols } from './index.js'

function source(path: string, text: string) { return { path, sha: 'a'.repeat(40), text } }
it('resolves an aliased caller of the changed export to its location in the head snapshot', () => {
  const files = ['users.ts', 'profile.ts'].map(path => source(path,
    readFileSync(new URL('../../../tests/fixtures/callers/' + path, import.meta.url), 'utf8')))
  const graph = indexSymbols(files)
  const target = graph.symbols.find(s => s.name === 'findUser')!
  expect(target).toMatchObject({ path: 'users.ts', startLine: 1, endLine: 4 })
  expect(graph.calls).toEqual([{ path: 'profile.ts', line: 4, column: 10, target: target.ordinal, owner: graph.symbols.find(s => s.name === 'displayName')!.ordinal }])
})
it('follows local re-exports into namespaces and distinguishes shadowed and unresolved callees', () => {
  const graph = indexSymbols([source('user.js', 'export const load = () => 1'),
    source('index.ts', "export {load as lookup} from './user.js'"),
    source('view.ts', ["import * as users from './index'", "import {load} from 'external'",
      'users.lookup()', 'function local(lookup: () => void) { lookup() }', 'load()'].join('\n'))])
  expect(graph.calls).toEqual([{ path: 'view.ts', line: 3, column: 7, target: 0 }])
})
it('covers the implementation and declarations of an overloaded function', () => {
  const graph = indexSymbols([source('overload.ts', 'export function get(x: number): number\nexport function get(x: number) {\n  return x\n}')])
  expect(graph.symbols).toMatchObject([{ name: 'get', startLine: 1, endLine: 4 }])
})
it('indexes a default arrow function imported under a local name', () => {
  const graph = indexSymbols([source('lib.ts', 'export default () => 1'),
    source('caller.ts', "import run from './lib'; run()")])
  expect(graph.symbols).toMatchObject([{ path: 'lib.ts', name: 'default' }])
  expect(graph.calls).toMatchObject([{ path: 'caller.ts', target: 0 }])
})

it('follows runtime paths through cyclic barrels and drops type-only star and named paths', () => {
  const graph = indexSymbols([
    source('lib.ts', 'export function read() {}'),
    source('types.ts', "export type * from './lib'"),
    source('alias.ts', "export { read as get } from './types'"),
    source('front.ts', "export * from './loop'\nexport type * from './lib'"),
    source('loop.ts', "export * from './front'\nexport * from './lib'"),
  ])
  expect(graph.exports.map(e => e.path).sort()).toEqual(['front.ts', 'lib.ts', 'loop.ts'])
  expect(graph.exports.find(e => e.path === 'front.ts')?.exportLines).toEqual([1, 1])
})
