/**
 * A formula as a tree.
 *
 *   or         and ( '||' and )*
 *   and        equal ( '&&' equal )*
 *   equal      compare ( ('==' | '!=') compare )*
 *   compare    add ( ('>' | '<' | '>=' | '<=') add )*
 *   add        multiply ( ('+' | '-') multiply )*
 *   multiply   unary ( ('*' | '/' | '%') unary )*
 *   unary      ('!' | '-') unary | postfix
 *   postfix    primary ( '.' name | '.' name '(' list ')' | '[' or ']' )*
 *   primary    number | text | pattern | true | false | null | name | name '(' list ')' | '(' or ')' | '[' list ']'
 *              | '{' ( (text | name) ':' or ),* '}'
 *
 * What stands in a row (`a + b + c`, `a.b.c`) is one node and not a deep one, so
 * that only brackets make a tree deep, and those are counted.
 */
import { FUNCTIONS, METHODS } from './functions'
import { ReadError, tokensOf, type Token } from './lexer'
import type { Value } from './types'

export type BinarySign = '==' | '!=' | '>' | '<' | '>=' | '<=' | '+' | '-' | '*' | '/' | '%'

export type Tree =
  | { k: 'value'; value: Value }
  | { k: 'list'; items: Tree[] }
  /** `{"name": value}`: `names` and `items` go in pairs. */
  | { k: 'object'; names: string[]; items: Tree[] }
  /** `value`, `index` and `acc` inside `filter`, `map` and `reduce`. */
  | { k: 'local'; name: 'value' | 'index' | 'acc' }
  /** A property of the note. */
  | { k: 'property'; name: string }
  | { k: 'root'; name: 'note' | 'file' | 'this' }
  | { k: 'formula'; name: string }
  /** `this.name` */
  | { k: 'own'; name: string }
  | { k: 'call'; name: string; args: Tree[] }
  | { k: 'steps'; first: Tree; steps: Step[] }
  | { k: 'and' | 'or'; items: Tree[] }
  | { k: 'binary'; first: Tree; rest: { sign: BinarySign; right: Tree }[] }
  | { k: 'not' | 'minus'; of: Tree }

export type Step =
  | { k: 'field'; name: string }
  | { k: 'method'; name: string; args: Tree[] }
  | { k: 'index'; of: Tree }

const MAX_DEPTH = 64

const LEVELS: readonly (readonly BinarySign[])[] = [
  ['==', '!='],
  ['>', '<', '>=', '<='],
  ['+', '-'],
  ['*', '/', '%'],
]

const LOCALS: Readonly<Record<string, readonly string[]>> = {
  filter: ['value', 'index'],
  map: ['value', 'index'],
  reduce: ['value', 'index', 'acc'],
}

export function parse(source: string): Tree {
  if (source.trim() === '') throw new ReadError('There is no formula.')
  return new Parser(source).whole()
}

class Parser {
  private readonly tokens: Token[]
  private at = 0
  private depth = 0
  /** The names that mean something only here. */
  private locals: readonly string[] = []

  constructor(private readonly source: string) {
    this.tokens = tokensOf(source)
  }

  whole(): Tree {
    const tree = this.either()
    if (this.next.k !== 'end') throw this.unexpected()
    return tree
  }

  private get next(): Token {
    return this.tokens[this.at]!
  }

  private take(sign: string): boolean {
    if (this.next.k !== 'sign' || this.next.text !== sign) return false
    this.at += 1
    return true
  }

  private written(token: Token): string {
    return this.source.slice(token.from, token.to)
  }

  private unexpected(): ReadError {
    if (this.next.k !== 'end') return new ReadError(`"${this.written(this.next)}" is not expected here.`)
    const last = this.tokens[this.at - 1]
    return new ReadError(last ? `Something is missing after "${this.written(last)}".` : 'There is no formula.')
  }

  private close(sign: ')' | ']' | '}' | ':'): void {
    if (this.take(sign)) return
    throw new ReadError(`"${sign}" is missing after "${this.written(this.tokens[this.at - 1]!)}".`)
  }

  private deeper<T>(read: () => T): T {
    this.depth += 1
    if (this.depth > MAX_DEPTH) throw new ReadError('This formula has too many brackets inside each other.')
    const result = read()
    this.depth -= 1
    return result
  }

  private either(): Tree {
    return this.deeper(() => this.joined('||', 'or', () => this.joined('&&', 'and', () => this.binary(0))))
  }

  private joined(sign: string, k: 'and' | 'or', read: () => Tree): Tree {
    const items = [read()]
    while (this.take(sign)) items.push(read())
    return items.length === 1 ? items[0]! : { k, items }
  }

  private binary(level: number): Tree {
    const signs = LEVELS[level]
    if (!signs) return this.unary()
    const first = this.binary(level + 1)
    const rest: { sign: BinarySign; right: Tree }[] = []
    for (;;) {
      const sign = signs.find((one) => this.take(one))
      if (sign === undefined) break
      rest.push({ sign, right: this.binary(level + 1) })
    }
    return rest.length === 0 ? first : { k: 'binary', first, rest }
  }

  private unary(): Tree {
    if (this.take('!')) return { k: 'not', of: this.deeper(() => this.unary()) }
    if (this.take('-')) return { k: 'minus', of: this.deeper(() => this.unary()) }
    return this.postfix()
  }

  private postfix(): Tree {
    let first = this.primary()
    const steps: Step[] = []
    for (;;) {
      let step: Step
      if (this.take('.')) {
        const token = this.next
        if (token.k !== 'name') throw this.unexpected()
        this.at += 1
        step = this.take('(') ? this.method(token.text) : { k: 'field', name: token.text }
      } else if (this.take('[')) {
        step = { k: 'index', of: this.either() }
        this.close(']')
      } else break

      const direct = steps.length === 0 ? named(first, step) : null
      if (direct) first = direct
      else steps.push(step)
    }
    if (first.k === 'formula' && first.name === '') {
      throw new ReadError('Write which formula is meant, such as formula.price.')
    }
    return steps.length === 0 ? first : { k: 'steps', first, steps }
  }

  private primary(): Tree {
    const token = this.next
    if (token.k === 'number' || token.k === 'string') {
      this.at += 1
      return { k: 'value', value: token.k === 'number' ? token.number! : token.text }
    }
    if (token.k === 'regexp') {
      this.at += 1
      return { k: 'value', value: { t: 'regexp', source: token.text, flags: token.flags! } }
    }
    if (token.k === 'name') {
      this.at += 1
      return this.take('(') ? this.call(token.text) : this.name(token.text)
    }
    if (this.take('(')) {
      const tree = this.either()
      this.close(')')
      return tree
    }
    if (this.take('[')) return { k: 'list', items: this.list(']') }
    if (this.take('{')) return this.object()
    throw this.unexpected()
  }

  private object(): Tree {
    const names: string[] = []
    const items: Tree[] = []
    if (this.take('}')) return { k: 'object', names, items }
    do {
      if (this.next.k !== 'string' && this.next.k !== 'name') throw this.unexpected()
      names.push(this.next.text)
      this.at += 1
      this.close(':')
      items.push(this.either())
    } while (this.take(','))
    this.close('}')
    return { k: 'object', names, items }
  }

  private name(name: string): Tree {
    if (name === 'true' || name === 'false') return { k: 'value', value: name === 'true' }
    if (name === 'null') return { k: 'value', value: null }
    if (this.locals.includes(name)) return { k: 'local', name: name as 'value' | 'index' | 'acc' }
    if (name === 'note' || name === 'file' || name === 'this') return { k: 'root', name }
    // Which one follows; `named` reads it.
    if (name === 'formula') return { k: 'formula', name: '' }
    return { k: 'property', name }
  }

  /** What stands in brackets, up to the one that closes them. */
  private list(end: ')' | ']', first?: () => Tree): Tree[] {
    const items: Tree[] = []
    if (this.take(end)) return items
    do {
      items.push(items.length === 0 && first ? first() : this.either())
    } while (this.take(','))
    this.close(end)
    return items
  }

  private call(name: string): Tree {
    const entry = FUNCTIONS[name]
    if (!entry) throw new ReadError(`Unknown function "${name}".`)
    const args = this.list(')')
    enough(name, args, entry.needs)
    return { k: 'call', name, args }
  }

  private method(name: string): Step {
    const entry = METHODS[name]
    if (!entry) throw new ReadError(`Unknown function "${name}".`)
    const added = Object.hasOwn(LOCALS, name) ? LOCALS[name]! : []
    const args = this.list(')', () => {
      const before = this.locals
      this.locals = [...before, ...added]
      const tree = this.either()
      this.locals = before
      return tree
    })
    enough(name, args, entry.needs)
    return { k: 'method', name, args }
  }
}

function enough(name: string, args: readonly Tree[], needs: number): void {
  if (args.length >= needs) return
  throw new ReadError(`"${name}" needs ${needs === 1 ? 'a value' : `${needs} values`} in its brackets.`)
}

/** `note.x`, `note["x"]`, `formula.x` and `this.x` name one thing; as such they are known before they run. */
function named(first: Tree, step: Step): Tree | null {
  if (first.k === 'formula' && first.name === '') {
    const name = nameIn(step)
    // Worked out only while running, it could lead round in a circle.
    if (name === null || name === '') throw new ReadError('Write which formula is meant, such as formula.price.')
    return { k: 'formula', name }
  }
  if (first.k !== 'root' || first.name === 'file') return null
  const name = nameIn(step)
  if (name === null) return null
  return { k: first.name === 'note' ? 'property' : 'own', name }
}

function nameIn(step: Step): string | null {
  if (step.k === 'field') return step.name
  if (step.k === 'index' && step.of.k === 'value' && typeof step.of.value === 'string') return step.of.value
  return null
}

/** The formulas a tree asks for. */
export function formulasIn(tree: Tree, found: Set<string> = new Set()): Set<string> {
  const all = (trees: readonly Tree[]): void => trees.forEach((one) => formulasIn(one, found))
  switch (tree.k) {
    case 'formula':
      found.add(tree.name)
      break
    case 'list':
    case 'object':
    case 'and':
    case 'or':
      all(tree.items)
      break
    case 'call':
      all(tree.args)
      break
    case 'not':
    case 'minus':
      formulasIn(tree.of, found)
      break
    case 'binary':
      formulasIn(tree.first, found)
      all(tree.rest.map((one) => one.right))
      break
    case 'steps':
      formulasIn(tree.first, found)
      for (const step of tree.steps) {
        if (step.k === 'method') all(step.args)
        else if (step.k === 'index') formulasIn(step.of, found)
      }
  }
  return found
}
