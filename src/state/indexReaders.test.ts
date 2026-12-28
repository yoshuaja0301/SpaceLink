/// <reference types="node" />
/**
 * Who reads the index of the links from the store. While many notes arrive in
 * one go it is behind the notes, so only what draws goes by it, and draws again
 * once it is another; all else asks `indexNow()`. A place that does neither
 * works in every other test, and opens or writes a wrong link while an AI is
 * at work in the vault.
 */
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

import ts from 'typescript'
import { describe, expect, it } from 'vitest'

const SOURCES = join(process.cwd(), 'src')
/** They draw, and look at every change of the store whether links lead elsewhere now. */
const DRAWS = ['ui/Editor.tsx', 'ui/bases/useBase.ts', 'ui/brain/useBrain.ts', 'ui/editor/noteDrawing.ts']
/** Offers the tags there are while one is typed, when an index of this moment would be built at every key. */
const OFFERS = ['ui/editor/wikilinkComplete.ts']

/** What a name was given where it is used, by the scopes around it. */
function givenTo(name: ts.Identifier): ts.Expression | null {
  for (let scope: ts.Node | undefined = name.parent; scope; scope = scope.parent) {
    if (ts.isFunctionLike(scope) && scope.parameters.some((one) => ts.isIdentifier(one.name) && one.name.text === name.text)) return null
    if (!ts.isBlock(scope) && !ts.isSourceFile(scope)) continue
    for (const line of scope.statements) {
      if (!ts.isVariableStatement(line)) continue
      for (const { name: known, initializer } of line.declarationList.declarations) {
        if (!initializer) continue
        if (ts.isIdentifier(known) && known.text === name.text) return initializer
        // `const { getState: store } = useAppStore`
        if (!ts.isObjectBindingPattern(known)) continue
        const part = known.elements.find((one) => ts.isIdentifier(one.name) && one.name.text === name.text)
        if (part) return ts.factory.createPropertyAccessExpression(initializer, (part.propertyName ?? part.name).getText())
      }
    }
  }
  return null
}

const isGetState = (one: ts.Expression): boolean => {
  if (ts.isPropertyAccessExpression(one)) return one.name.text === 'getState' && ts.isIdentifier(one.expression) && one.expression.text === 'useAppStore'
  if (ts.isArrowFunction(one)) return !ts.isBlock(one.body) && isState(one.body)
  if (!ts.isIdentifier(one)) return false
  const given = givenTo(one)
  return given !== null && isGetState(given)
}
/** Whether this is the state of the store, read at once. */
function isState(one: ts.Expression): boolean {
  if (ts.isCallExpression(one)) return isGetState(one.expression)
  if (!ts.isIdentifier(one)) return false
  const given = givenTo(one)
  return given !== null && isState(given)
}

/** The lines of a text that take the index out of the store. */
function readersIn(text: string, name = 'some.tsx'): number[] {
  const file = ts.createSourceFile(name, text, ts.ScriptTarget.Latest, true, name.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS)
  const found: number[] = []
  const visit = (node: ts.Node): void => {
    const isRead =
      (ts.isPropertyAccessExpression(node) && node.name.text === 'index' && isState(node.expression)) ||
      (ts.isVariableDeclaration(node) &&
        ts.isObjectBindingPattern(node.name) &&
        node.name.elements.some((one) => (one.propertyName ?? one.name).getText() === 'index') &&
        node.initializer !== undefined &&
        isState(node.initializer))
    if (isRead) found.push(file.getLineAndCharacterOfPosition(node.getStart()).line + 1)
    ts.forEachChild(node, visit)
  }
  visit(file)
  return found
}

describe('the index in the store', () => {
  it('is found wherever it is read', () => {
    for (const text of [
      'useAppStore.getState().index',
      'const { notes, index } = useAppStore.getState()',
      'const { index: links } = useAppStore.getState()',
      'const store = () => useAppStore.getState()\nconst f = () => store().index.tags',
      'const store = (): AppState => useAppStore.getState()\nfunction f() {\n  const state = store()\n  if (a) { const { index } = state }\n}',
      'const { getState: get } = useAppStore\nconst { index } = get()',
      'const get = useAppStore.getState\nconst state = get()\nuse(state.index)',
    ]) {
      expect(readersIn(text), text).toHaveLength(1)
    }
    for (const text of [
      'const index = useAppStore((state) => state.index)',
      'const index = indexNow()',
      'const { index } = match',
      'const state = useAppStore.getState()\nconst at = useAppStore((state) => state.index)',
      'useAppStore.subscribe((state, before) => state.index !== before.index)',
      'const { notes } = useAppStore.getState()',
    ]) {
      expect(readersIn(text), text).toEqual([])
    }
  })

  it('is read outside the store by nobody but those who draw by it', () => {
    const files = (readdirSync(SOURCES, { recursive: true }) as string[])
      .map((path) => path.replaceAll('\\', '/'))
      .filter((path) => /\.tsx?$/.test(path) && !/\.(test|d)\.tsx?$/.test(path) && path !== 'state/store.ts')
    const readers = files.flatMap((path) => {
      const text = readFileSync(join(SOURCES, path), 'utf8')
      return text.includes('index') && text.includes('useAppStore') ? readersIn(text, path).map((line) => ({ path, line })) : []
    })
    expect(readers.map(({ path }) => path)).toContain('ui/Editor.tsx')
    expect(readers.filter(({ path }) => ![...DRAWS, ...OFFERS].includes(path))).toEqual([])
  })

  it.each(DRAWS)('is compared with the one before in %s, which draws again then', (path) => {
    const text = readFileSync(join(SOURCES, path), 'utf8')
    if (readersIn(text, path).length === 0) return
    expect(text).toMatch(/\.subscribe\(/)
    expect(text).toMatch(/\b\w+\.index(?:,| [!=]==) \w+\.index\b/)
  })
})
