/**
 * Formulas and filters: made ready once, then run for each file.
 *
 * Nothing here is given to the browser to run, and a formula sees no object of
 * JavaScript: every name is looked up in the tables of functions.ts or among a
 * note's own properties. Each part of a formula that runs counts as a step, and
 * a cell has only so many of them, whatever is written in it.
 */
import { FILE_FIELDS, fieldOf, finite, FUNCTIONS, METHODS, nameOf, type Later } from './functions'
import { ReadError } from './lexer'
import { formulasIn, parse, type BinarySign, type Step, type Tree } from './parser'
import type { Compiled, EvaluateContext, PropertyId, Value } from './types'
import {
  dateMinusDate,
  emptyEntries,
  equal,
  Fault,
  isAddress,
  isKind,
  isNumeric,
  isTruthy,
  kindOf,
  lengthOf,
  listOf,
  MAX_LIST,
  moveDate,
  readDate,
  readDuration,
  shown,
  spend,
  TOO_LONG,
  valueOf,
  type Kind,
} from './values'

/** What a cell may cost. A new `{ left: STEPS }` for each. */
export const STEPS = 20_000

export type CompileResult = { ok: true; compiled: Compiled } | { ok: false; message: string }

interface Scope {
  context: EvaluateContext
  value: Value
  index: Value
  acc: Value
}
type Run = (scope: Scope) => Value

/* ---- operators ------------------------------------------------------------------- */

const wrong = (sign: string, a: Value, b: Value): Fault =>
  new Fault(`"${sign}" does not work on ${nameOf(a)} and ${nameOf(b)}.`)

function add(a: Value, b: Value, context: EvaluateContext): Value {
  if (typeof a === 'number' && typeof b === 'number') return finite(a + b)
  // `"1d" + due` is the same as `due + "1d"`.
  const [date, other] = isKind(a, 'date') ? [a, b] : [b, a]
  if (isKind(date, 'date')) {
    const duration = isKind(other, 'duration') ? other : typeof other === 'string' ? readDuration(other) : null
    if (duration) return moveDate(date, duration, 1)
  }
  if (typeof a === 'string' || typeof b === 'string') {
    const text = shown(a, context) + shown(b, context)
    return shown(text, context)
  }
  if (a === null || b === null) return null
  if (isKind(a, 'duration') && isKind(b, 'duration')) return { t: 'duration', ms: a.ms + b.ms, months: a.months + b.months }
  if (isKind(a, 'list') && isKind(b, 'list')) {
    if (a.items.length + b.items.length > MAX_LIST) throw new Fault('The list is too long.')
    spend(context, (a.items.length + b.items.length) / 10)
    return listOf([...a.items, ...b.items])
  }
  throw wrong('+', a, b)
}

function subtract(a: Value, b: Value): Value {
  if (typeof a === 'number' && typeof b === 'number') return finite(a - b)
  if (a === null || b === null) return null
  if (isKind(a, 'date')) {
    const duration = isKind(b, 'duration') ? b : typeof b === 'string' ? readDuration(b) : null
    if (duration) return moveDate(a, duration, -1)
  }
  const from = typeof a === 'string' ? readDate(a) : a
  const to = typeof b === 'string' ? readDate(b) : b
  if (isKind(from, 'date') && isKind(to, 'date')) return dateMinusDate(from, to)
  if (isKind(a, 'duration') && isKind(b, 'duration')) return { t: 'duration', ms: a.ms - b.ms, months: a.months - b.months }
  throw wrong('-', a, b)
}

function multiply(sign: '*' | '/' | '%', a: Value, b: Value): Value {
  if (a === null || b === null) return null
  if (typeof b === 'number') {
    if (typeof a === 'number') return finite(sign === '*' ? a * b : sign === '/' ? a / b : a % b)
    if (isKind(a, 'duration') && sign !== '%') {
      const by = sign === '*' ? b : 1 / b
      const longer = { ms: a.ms * by + 0, months: a.months * by + 0 }
      return Number.isFinite(longer.ms) && Number.isFinite(longer.months) ? { t: 'duration', ...longer } : null
    }
  }
  if (sign === '*' && typeof a === 'number' && isKind(b, 'duration')) {
    throw new Fault('Write the duration first, such as duration("5h") * 2.')
  }
  throw wrong(sign, a, b)
}

/** Below zero, zero or above; null when the two have no order between them. */
function compared(a: Value, b: Value): number | null {
  if (typeof a === 'number' && typeof b === 'number') return a - b
  if (typeof a === 'string' && typeof b === 'string') return a < b ? -1 : a > b ? 1 : 0
  // What `toFixed` gives is a text, and is meant as the number it shows.
  if (typeof a === 'string' && typeof b === 'number') return isNumeric(a) ? Number(a) - b : null
  if (typeof a === 'number' && typeof b === 'string') return isNumeric(b) ? a - Number(b) : null
  const left = typeof a === 'string' && isKind(b, 'date') ? readDate(a) : a
  const right = typeof b === 'string' && isKind(a, 'date') ? readDate(b) : b
  if (isKind(left, 'date') && isKind(right, 'date')) return left.at.getTime() - right.at.getTime()
  if (isKind(a, 'duration') && isKind(b, 'duration')) return lengthOf(a) - lengthOf(b)
  return null
}

function operate(sign: BinarySign, a: Value, b: Value, context: EvaluateContext): Value {
  switch (sign) {
    case '+':
      return add(a, b, context)
    case '-':
      return subtract(a, b)
    case '*':
    case '/':
    case '%':
      return multiply(sign, a, b)
    case '==':
      return equal(a, b, context)
    case '!=':
      return !equal(a, b, context)
  }
  const order = compared(a, b)
  if (order === null) return false
  if (sign === '<') return order < 0
  if (sign === '>') return order > 0
  return sign === '<=' ? order <= 0 : order >= 0
}

/* ---- a tree as something that runs ----------------------------------------------------- */

function propertyOf(properties: Readonly<Record<string, unknown>>, name: string): Value {
  return Object.hasOwn(properties, name) ? valueOf(properties[name]) : null
}

/** What the formulas of a cell gave, so that one which others ask for often is worked out once. */
const results = new WeakMap<EvaluateContext['steps'], { context: EvaluateContext; values: Map<string, Value> }>()

function formulaValue(name: string, context: EvaluateContext): Value {
  let known = results.get(context.steps)
  if (!known || known.context !== context) {
    known = { context, values: new Map() }
    results.set(context.steps, known)
  }
  let value = known.values.get(name)
  if (value === undefined) {
    if (!Object.hasOwn(context.formulas, name)) throw new Fault(`There is no formula "${name}".`)
    value = context.formulas[name]!.run(context)
    known.values.set(name, value)
  }
  if (isKind(value, 'error')) throw new Fault(value.message)
  return value
}

/** Each part of a formula counts, before it does anything. */
const counted =
  (run: Run): Run =>
  (scope) => {
    spend(scope.context)
    return run(scope)
  }

const make = (tree: Tree): Run => counted(bare(tree))

function bare(tree: Tree): Run {
  switch (tree.k) {
    case 'value':
      return () => tree.value
    case 'list': {
      const items = tree.items.map(make)
      return (scope) => listOf(items.map((item) => item(scope)))
    }
    case 'object': {
      const items = tree.items.map(make)
      return (scope) => {
        const entries = emptyEntries<Value>()
        items.forEach((item, i) => (entries[tree.names[i]!] = item(scope)))
        return { t: 'object', entries }
      }
    }
    case 'local':
      return (scope) => scope[tree.name]
    case 'property': {
      const { name } = tree
      if (name === 'values') return ({ context }) => context.values ?? propertyOf(context.file.properties, name)
      return ({ context }) => propertyOf(context.file.properties, name)
    }
    case 'own':
      return ({ context }) => {
        if (!context.self) return null
        return tree.name === 'file' ? { t: 'file', path: context.self.path } : propertyOf(context.self.properties, tree.name)
      }
    case 'root':
      if (tree.name === 'note') return ({ context }) => FILE_FIELDS.properties!(context.file, context)
      if (tree.name === 'file') return ({ context }) => ({ t: 'file', path: context.file.path })
      return ({ context }) => (context.self ? { t: 'file', path: context.self.path } : null)
    case 'formula':
      return ({ context }) => formulaValue(tree.name, context)
    case 'and':
    case 'or': {
      const items = tree.items.map(make)
      const stopsAt = tree.k === 'or'
      return (scope) => {
        let value: Value = null
        for (const item of items) {
          value = item(scope)
          if (isTruthy(value) === stopsAt) break
        }
        return value
      }
    }
    case 'not': {
      const of = make(tree.of)
      return (scope) => !isTruthy(of(scope))
    }
    case 'minus': {
      const of = make(tree.of)
      return (scope) => {
        const value = of(scope)
        if (value === null) return null
        if (typeof value === 'number') return 0 - value
        if (isKind(value, 'duration')) return { t: 'duration', ms: 0 - value.ms, months: 0 - value.months }
        throw new Fault(`"-" does not work on ${nameOf(value)}.`)
      }
    }
    case 'binary': {
      const first = make(tree.first)
      const rest = tree.rest.map(({ sign, right }) => ({ sign, right: make(right) }))
      return (scope) => {
        let value = first(scope)
        for (const { sign, right } of rest) {
          spend(scope.context)
          value = operate(sign, value, right(scope), scope.context)
        }
        return value
      }
    }
    case 'call': {
      const entry = FUNCTIONS[tree.name]!
      const args = argumentsOf(tree.args, entry.lazy)
      return (scope) => entry.run(args.values(scope), scope.context, args.later(scope))
    }
    case 'steps': {
      const first = make(tree.first)
      const steps = tree.steps.map(stepOf)
      return (scope) => {
        let value = first(scope)
        for (const step of steps) {
          spend(scope.context)
          value = step(value, scope)
        }
        return value
      }
    }
  }
}

function argumentsOf(trees: readonly Tree[], lazy = 0): { values: (scope: Scope) => Value[]; later: (scope: Scope) => Later[] } {
  const later = trees.slice(0, lazy).map(make)
  const now = trees.slice(lazy === Infinity ? trees.length : lazy).map(make)
  return {
    values: (scope) => now.map((run) => run(scope)),
    later: (scope) =>
      later.map((run) => (item) => {
        if (!item) return run(scope)
        // `acc` stays that of the `reduce` around it, where there is one.
        return run({ context: scope.context, value: item.value, index: item.index, acc: item.acc === undefined ? scope.acc : item.acc })
      }),
  }
}

function stepOf(step: Step): (value: Value, scope: Scope) => Value {
  if (step.k === 'field') return (value, { context }) => fieldOf(value, step.name, context)
  if (step.k === 'index') {
    const of = make(step.of)
    return (value, scope) => itemOf(value, of(scope), scope.context)
  }
  const entry = METHODS[step.name]!
  const args = argumentsOf(step.args, entry.lazy)
  return (value, scope) => {
    let self = value
    if (self === null && entry.onNothing !== undefined) return entry.onNothing
    let run = entry.on[kindOf(self)] ?? entry.on.any
    if (self === null && !run) return null
    if (!run && isKind(self, 'link') && isAddress(self.target)) {
      // To the functions an address is a text.
      self = self.target
      run = entry.on.string
    }
    if (!run) throw new Fault(notFor(step.name, self, Object.keys(entry.on) as Kind[]))
    return run(self as never, args.values(scope), scope.context, args.later(scope))
  }
}

function notFor(name: string, self: Value, kinds: readonly Kind[]): string {
  // The usual cause: a property that is a list in one note and a single value in the next.
  const hint = kinds.includes('list') && !isKind(self, 'list') ? ' Put list(…) around it to make it one.' : ''
  return `"${name}" does not work on ${nameOf(self)}.${hint}`
}

function itemOf(value: Value, at: Value, context: EvaluateContext): Value {
  if (typeof at === 'string') return fieldOf(value, at, context)
  if (typeof at !== 'number') return null
  if (isKind(value, 'list')) return value.items[at] ?? null
  return typeof value === 'string' ? (value[at] ?? null) : null
}

/* ---- what the others use ------------------------------------------------------------------- */

const errorOf = (message: string): Value => ({ t: 'error', message })

function safely(run: () => Value): Value {
  try {
    return run()
  } catch (error) {
    if (error instanceof Fault) return errorOf(error.message)
    // Formulas that ask for formulas, very many of them deep.
    if (error instanceof RangeError) return errorOf(TOO_LONG)
    throw error
  }
}

function read(source: string): { tree: Tree } | { message: string } {
  try {
    return { tree: parse(source) }
  } catch (error) {
    if (error instanceof ReadError) return { message: error.message }
    throw error
  }
}

function ready(source: string, tree: Tree): Compiled {
  const run = make(tree)
  return { source, run: (context) => safely(() => run({ context, value: null, index: null, acc: null })) }
}

/** A formula or a filter, ready to run. Running it never throws: what goes wrong is an `error` value. */
export function compile(source: string): CompileResult {
  const result = read(source)
  return 'tree' in result ? { ok: true, compiled: ready(source, result.tree) } : { ok: false, message: result.message }
}

/**
 * All formulas of a base. One that cannot be read is among the compiled ones
 * too, and gives its problem as an error in every cell, also in those of the
 * formulas that ask for it.
 */
export function compileFormulas(formulas: Readonly<Record<string, string>>): {
  compiled: Record<string, Compiled>
  problems: Record<string, string>
} {
  const compiled = emptyEntries<Compiled>()
  const problems = emptyEntries<string>()
  const asks = new Map<string, readonly string[]>()
  const trees = new Map<string, Tree>()
  for (const [name, source] of Object.entries(formulas)) {
    const result = read(source)
    if ('tree' in result) {
      trees.set(name, result.tree)
      asks.set(name, [...formulasIn(result.tree)])
    } else problems[name] = result.message
  }
  for (const [name, tree] of trees) {
    const circle = circleOf(name, asks)
    if (circle) problems[name] = `The formula goes round in a circle: ${circle.join(', ')}.`
    else compiled[name] = ready(formulas[name]!, tree)
  }
  for (const name of Object.keys(problems)) {
    const error = errorOf(problems[name]!)
    compiled[name] = { source: formulas[name]!, run: () => error }
  }
  return { compiled, problems }
}

/** The shortest way from a formula back to itself. */
function circleOf(name: string, asks: ReadonlyMap<string, readonly string[]>): string[] | null {
  const from = new Map<string, string>()
  const next = [name]
  for (const one of next) {
    for (const asked of asks.get(one) ?? []) {
      if (asked === name) {
        const way = [name]
        for (let at = one; at !== name; at = from.get(at)!) way.unshift(at)
        return [name, ...way]
      }
      if (from.has(asked)) continue
      from.set(asked, one)
      next.push(asked)
    }
  }
  return null
}

/** A property by its id: `note.status`, `file.name`, `formula.price`. */
export function propertyValue(id: PropertyId, context: EvaluateContext): Value {
  const cut = id.indexOf('.')
  const name = id.slice(cut + 1)
  return safely(() => {
    switch (id.slice(0, Math.max(cut, 0))) {
      case 'file':
        // What another program knows of a file and SpaceLink does not is nothing, not an error in each row.
        return FILE_FIELDS[name]?.(context.file, context) ?? null
      case 'formula':
        return formulaValue(name, context)
      default:
        return propertyOf(context.file.properties, id.startsWith('note.') ? name : id)
    }
  })
}
