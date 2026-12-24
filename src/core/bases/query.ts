/**
 * SpaceLink — a view of a base, worked out: which files, in which order, in
 * which groups.
 *
 * A pure function of the base and what is known of the files, run again on
 * every key typed in a filter. So a value is worked out only where it is
 * needed (`Reader`).
 */
import type { NotePath } from '../../types'
import { comparePaths, displayName } from '../vault/paths'
import { compile, compileFormulas, propertyValue, STEPS } from './evaluate'
import { propertyId } from './source'
import { summarize } from './summaries'
import type {
  BaseFilter,
  BaseGroup,
  BaseModel,
  BaseResult,
  BaseRow,
  BaseViewModel,
  Direction,
  EvaluateContext,
  FileFacts,
  PropertyId,
  Value,
} from './types'
import { compareValues, isEmpty, isKind, isTruthy, readLink, textOf, valueOf } from './values'

export interface QueryInput extends Pick<EvaluateContext, 'self' | 'now' | 'facts' | 'resolve' | 'backlinks'> {
  files: readonly FileFacts[]
}

/** The keys of a view that name a property a layout shows: a picture, the dates of a calendar. */
const LAYOUT_KEYS = ['image', 'dateProperty', 'endProperty']

/* ------------------------------------------------------------------ *
 * Time
 * ------------------------------------------------------------------ */

/** A vault of 5,000 notes takes a tenth of a second, and a phone some times that. */
const LONGEST_MS = 2_000
const LONGEST_MS_FOR_EACH = 0.5

class TooLong extends Error {}

/**
 * `STEPS` ends one cell. But a base made for it can have thousands of filters,
 * each just short of that, for every file: minutes, and again after each reload,
 * as its tab is opened again. So all of a view together has an end as well.
 */
class Clock {
  private readonly end: number
  private running = true

  constructor(files: number) {
    this.end = performance.now() + LONGEST_MS + LONGEST_MS_FOR_EACH * files
  }

  look(): void {
    if (this.running && performance.now() > this.end) throw new TooLong()
  }

  /** What is asked for from now on is for the few rows in sight. */
  stop(): void {
    this.running = false
  }
}

/* ------------------------------------------------------------------ *
 * Values
 * ------------------------------------------------------------------ */

type Read = (facts: FileFacts) => Value

/** The values of a row that have been asked for, and how to get the others. */
interface Cells {
  facts: FileFacts
  reads: ReadonlyMap<PropertyId, Read>
  known: Map<PropertyId, Value>
}

function cellOf({ facts, reads, known }: Cells, id: string | symbol): Value | undefined {
  const there = known.get(id as PropertyId)
  if (there !== undefined) return there
  const value = reads.get(id as PropertyId)?.(facts)
  if (value !== undefined) known.set(id as PropertyId, value)
  return value
}

/** Makes of `Cells` what `BaseRow.values` is to everybody else: an object with a value for each property. */
const AS_VALUES: ProxyHandler<Cells> = {
  get: cellOf,
  has: ({ reads }, id) => reads.has(id as PropertyId),
  ownKeys: ({ reads }) => [...reads.keys()],
  getOwnPropertyDescriptor: (cells, id) => {
    const value = cellOf(cells, id)
    return value === undefined ? undefined : { value, enumerable: true, configurable: true }
  },
  getPrototypeOf: () => Object.prototype,
  set: () => false,
}

/**
 * The files of one run of a view as rows. A value of a row is worked out when
 * it is first asked for and then kept: of 5,000 rows only those in sight are
 * drawn, and nobody asks for the columns of the others.
 */
class Reader {
  private readonly formulas: EvaluateContext['formulas']
  private readonly reads: ReadonlyMap<PropertyId, Read>

  constructor(
    model: BaseModel,
    private readonly input: QueryInput,
    ids: ReadonlySet<PropertyId>,
    private readonly clock: Clock,
  ) {
    // One that cannot be read says so in its cells, and stops nothing else.
    this.formulas = compileFormulas(model.formulas).compiled
    this.reads = new Map([...ids].map((id) => [id, this.read(id)]))
  }

  /** A new one for each cell: `steps` counts down while it is worked out. */
  context(file: FileFacts): EvaluateContext {
    this.clock.look()
    const { self, now, facts, resolve, backlinks } = this.input
    return { file, self, now, facts, resolve, backlinks, formulas: this.formulas, steps: { left: STEPS } }
  }

  /** How to get the value of `id`. A property of a note, as most are, needs nothing but the note. */
  read(id: PropertyId): Read {
    if (!id.startsWith('note.')) return (facts) => propertyValue(id, this.context(facts))
    const name = id.slice('note.'.length)
    return ({ properties }) => (Object.hasOwn(properties, name) ? valueOf(properties[name]) : null)
  }

  row(facts: FileFacts): BaseRow {
    const values = new Proxy<Cells>({ facts, reads: this.reads, known: new Map() }, AS_VALUES)
    return { path: facts.path, facts, values: values as unknown as BaseRow['values'] }
  }
}

/** Everything the view shows, sorts, groups, sums up or draws by. */
function propertiesOf(view: BaseViewModel): Set<PropertyId> {
  return new Set([
    'file.name',
    ...view.order,
    ...view.sort.map((one) => one.property),
    ...(view.groupBy ? [view.groupBy.property] : []),
    ...Object.keys(view.summaries),
    ...LAYOUT_KEYS.map((key) => propertyId(view.extra[key])).filter((id) => id !== null),
  ])
}

/* ------------------------------------------------------------------ *
 * Filters
 * ------------------------------------------------------------------ */

/** Null: the filter failed for this file. */
type Answer = boolean | null
type Test = (context: EvaluateContext) => Answer

/** A filter that cannot be read. The message is what the reader is told. */
class FilterProblem extends Error {}

/**
 * The parts are asked until one settles it. One that failed settles nothing: a
 * file that another part keeps out is out, whichever of the two comes first.
 */
function until(parts: readonly Test[], settles: boolean): Test {
  return (context) => {
    let failed = false
    for (const part of parts) {
      const answer = part(context)
      if (answer === settles) return settles
      if (answer === null) failed = true
    }
    return failed ? null : !settles
  }
}

/** Undefined for a filter with nothing in it, such as a group somebody has just added: it keeps no file out. */
function testOf(filter: BaseFilter | undefined, clock: Clock): Test | undefined {
  if (filter === undefined) return undefined
  if (typeof filter === 'string') {
    if (filter.trim() === '') return undefined
    const answer = compile(filter)
    if (!answer.ok) throw new FilterProblem(answer.message)
    return (context) => {
      clock.look()
      context.steps = { left: STEPS }
      const value = answer.compiled.run(context)
      return isKind(value, 'error') ? null : isTruthy(value)
    }
  }
  const parts = (filters: readonly BaseFilter[]): Test[] =>
    filters.map((one) => testOf(one, clock)).filter((test) => test !== undefined)
  if ('and' in filter) {
    const all = parts(filter.and)
    return all.length === 0 ? undefined : until(all, false)
  }
  const any = parts('or' in filter ? filter.or : filter.not)
  if (any.length === 0) return undefined
  const some = until(any, true)
  if ('or' in filter) return some
  return (context) => {
    const answer = some(context)
    return answer === null ? null : !answer
  }
}

/* ------------------------------------------------------------------ *
 * Order
 * ------------------------------------------------------------------ */

/** `compareValues` either way round. Nothing goes last in both. */
function compareIn(direction: Direction): (a: Value, b: Value) => number {
  if (direction !== 'DESC') return compareValues
  return (a, b) => (isEmpty(a) || isEmpty(b) ? compareValues(a, b) : compareValues(b, a))
}

/** The place of each file in an order: the same number for equal ones, `LAST` for those without a value. */
type Places = Map<NotePath, number>
const LAST = Infinity

function placesBy(files: readonly FileFacts[], read: Read): Places {
  const all = files.map((one) => ({ path: one.path, value: read(one) }))
  all.sort((a, b) => compareValues(a.value, b.value))
  let place = 0
  return new Map(
    all.map(({ path, value }, i) => {
      if (i > 0 && compareValues(all[i - 1]!.value, value) !== 0) place = i
      return [path, isEmpty(value) ? LAST : place]
    }),
  )
}

const byName = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' })

function placesByPath(files: readonly FileFacts[]): Places {
  const paths = files.map((one) => one.path)
  paths.sort((a, b) => byName.compare(a, b) || comparePaths(a, b))
  return new Map(paths.map((path, i) => [path, i]))
}

/**
 * The orders already worked out for a list of files. Comparing texts is most of
 * the work of a view, and the order of all files by one property is the same
 * whichever of them a filter lets through.
 */
const ordersOf = new WeakMap<readonly FileFacts[], Map<PropertyId, Places>>()

function sorted(rows: BaseRow[], view: BaseViewModel, reader: Reader, files: readonly FileFacts[]): BaseRow[] {
  let orders = ordersOf.get(files)
  if (!orders) ordersOf.set(files, (orders = new Map()))
  const once = (name: string, make: () => Places): Places => {
    let places = orders.get(name)
    if (!places) orders.set(name, (places = make()))
    return places
  }

  const keys = view.sort.map(({ property, direction }) => {
    // A formula may ask for the time, or for the file the base is shown in.
    const fixed = property.startsWith('note.') || (property.startsWith('file.') && property !== 'file.backlinks')
    const places = fixed
      ? once(property, () => placesBy(files, reader.read(property)))
      : placesBy(rows.map((row) => row.facts), reader.read(property))
    return { places, sign: direction === 'DESC' ? -1 : 1 }
  })
  keys.push({ places: once('', () => placesByPath(files)), sign: 1 })

  return rows
    .map((row) => ({ row, at: keys.map(({ places }) => places.get(row.path)!) }))
    .sort((a, b) => {
      for (let i = 0; i < keys.length; i += 1) {
        const [mine, other] = [a.at[i]!, b.at[i]!]
        if (mine === other) continue
        return mine === LAST ? 1 : other === LAST ? -1 : keys[i]!.sign * (mine - other)
      }
      return 0
    })
    .map((one) => one.row)
}

/* ------------------------------------------------------------------ *
 * Groups
 * ------------------------------------------------------------------ */

/** A group before its rows are cut to the limit. */
interface Gathered {
  key: string | null
  value: Value
  rows: BaseRow[]
}

/**
 * The value of a group no file is in, of which only the text is known. It gets
 * the kind of the `others`: a card moved to an empty column `3`, beside others
 * that are numbers, must get the number 3.
 */
function valueLike(key: string, others: readonly Value[]): Value {
  const all = (test: (value: Value) => boolean): boolean => others.length > 0 && others.every(test)
  if (all((value) => typeof value === 'number') && key.trim() !== '' && Number.isFinite(Number(key))) return Number(key)
  if (all((value) => typeof value === 'boolean') && (key === 'true' || key === 'false')) return key === 'true'
  if (all((value) => isKind(value, 'link'))) return readLink(key) ?? { t: 'link', target: key }
  if (all((value) => isKind(value, 'list'))) return { t: 'list', items: key.split(',').map((item) => item.trim()) }
  return valueOf(key)
}

function gather(rows: readonly BaseRow[], view: BaseViewModel, reader: Reader, files: readonly FileFacts[]): Gathered[] {
  if (!view.groupBy) return [{ key: null, value: null, rows: [...rows] }]
  const { property, direction } = view.groupBy

  const found = new Map<string | null, Gathered>()
  for (const row of rows) {
    const value = row.values[property]!
    const key = textOf(value) || null
    const group = found.get(key)
    if (group) group.rows.push(row)
    else found.set(key, { key, value: key === null ? null : value, rows: [row] })
  }

  if (view.groupOrder) {
    const values = [...found.values()].filter((group) => group.key !== null).map((group) => group.value)
    /** Every column may be empty by now: then what the property is in any other file tells its kind. */
    const others = (): Value[] => {
      if (values.length === 0 && property.startsWith('note.')) {
        for (const value of files.map(reader.read(property))) {
          if (textOf(value) !== '') values.push(value)
        }
      }
      return values
    }
    const order = new Set(view.groupOrder)
    const taken = new Set<string | null>()
    const groups: Gathered[] = []
    for (const key of order) {
      let group = found.get(key)
      if (!group && key !== null) {
        // Another program may write the group as the notes do: `[[Ann]]`, and not the `Ann` that is shown.
        const shown = textOf(valueOf(key))
        if ((shown !== key && order.has(shown)) || taken.has(shown)) continue
        taken.add(shown)
        const same = found.get(shown)
        // The spelling stays, for when the order is written again.
        group = same ? { ...same, key } : undefined
      }
      groups.push(group ?? { key, value: key === null ? null : valueLike(key, others()), rows: [] })
    }
    return groups
  }
  const compare = compareIn(direction)
  return [...found.values()].sort((a, b) => compare(a.value, b.value) || comparePaths(a.key ?? '', b.key ?? ''))
}

/* ------------------------------------------------------------------ *
 * Summaries
 * ------------------------------------------------------------------ */

type Summarise = (rows: readonly BaseRow[]) => Record<PropertyId, Value>

/** A summary is of all the files and of none, so there is no file for `file` to mean. */
const NO_FILE: FileFacts = {
  path: '',
  name: '',
  basename: '',
  folder: '',
  ext: '',
  size: 0,
  mtime: 0,
  ctime: null,
  tags: [],
  links: [],
  embeds: [],
  properties: {},
}

const STEPS_FOR_EACH = 50

function summariser(model: BaseModel, view: BaseViewModel, reader: Reader): Summarise {
  const columns = Object.entries(view.summaries).map(([id, name]): [PropertyId, (values: Value[]) => Value] => {
    if (!Object.hasOwn(model.summaries, name)) {
      const unknown: Value = { t: 'error', message: `This base has no summary called "${name}".` }
      return [
        id,
        (values) => {
          // Null is an answer: there was nothing to sum up. Only undefined is a name that is not there.
          const value = summarize(name, values)
          return value === undefined ? unknown : value
        },
      ]
    }
    // One of the base's own goes first, also when it is called as one of ours.
    const answer = compile(model.summaries[name]!)
    if (!answer.ok) return [id, () => ({ t: 'error', message: answer.message })]
    return [
      id,
      (items) => {
        // What is enough for a cell is not for a formula that goes over the values of every file.
        const steps = { left: STEPS + STEPS_FOR_EACH * items.length }
        return answer.compiled.run({ ...reader.context(NO_FILE), steps, values: { t: 'list', items } })
      },
    ]
  })
  return (rows) =>
    Object.fromEntries(columns.map(([id, compute]) => [id, compute(rows.map((row) => row.values[id]!))]))
}

/* ------------------------------------------------------------------ *
 * The view
 * ------------------------------------------------------------------ */

const nothing = (problems: string[]): BaseResult => ({ groups: [], total: 0, shown: 0, summaries: {}, problems })

/** The rows of the view `viewIndex`, in their groups. See the top of this file. */
export function runView(model: BaseModel, viewIndex: number, input: QueryInput): BaseResult {
  const clock = new Clock(input.files.length)
  try {
    return run(model, viewIndex, input, clock)
  } catch (error) {
    if (!(error instanceof TooLong)) throw error
    return nothing(['This view takes too long to work out, so it is not shown.'])
  } finally {
    clock.stop()
  }
}

function run(model: BaseModel, viewIndex: number, input: QueryInput, clock: Clock): BaseResult {
  const view = model.views[viewIndex]
  if (!view) return nothing([])

  const tests: Test[] = []
  const problems: string[] = []
  for (const [filter, of] of [
    [model.filters, 'all views'],
    [view.filters, 'this view'],
  ] as const) {
    try {
      const test = testOf(filter, clock)
      if (test) tests.push(test)
    } catch (error) {
      if (!(error instanceof FilterProblem)) throw error
      problems.push(`The filter of ${of} cannot be read: ${error.message}`)
    }
  }
  // Without its filter a view would show files it is meant to keep out.
  if (problems.length > 0) return nothing(problems)

  const reader = new Reader(model, input, propertiesOf(view), clock)
  const passes = until(tests, false)
  const rows: BaseRow[] = []
  let failed = 0
  for (const facts of input.files) {
    const answer = tests.length === 0 || passes(reader.context(facts))
    if (answer) rows.push(reader.row(facts))
    else if (answer === null) failed += 1
  }
  if (failed === 1) problems.push('1 file was left out because the filter failed for it.')
  if (failed > 1) problems.push(`${failed} files were left out because the filter failed for them.`)

  const summarise = summariser(model, view, reader)
  const gathered = gather(sorted(rows, view, reader, input.files), view, reader, input.files)
  let left = view.limit !== undefined && view.limit > 0 ? view.limit : Infinity
  let shown = 0
  const groups: BaseGroup[] = []
  for (const { key, value, rows: all } of gathered) {
    const some = all.length > left ? all.slice(0, left) : all
    left -= some.length
    shown += some.length
    // Emptied by the limit alone, and nobody asked for it by name: only a heading over nothing.
    if (view.groupBy && !view.groupOrder && some.length === 0) continue
    const label = view.groupBy ? (key === null ? 'None' : textOf(value) || key) : ''
    groups.push({ key, label, value, rows: some, summaries: summarise(all) })
  }
  return { groups, total: rows.length, shown, summaries: summarise(rows), problems }
}

/* ------------------------------------------------------------------ *
 * The search field
 * ------------------------------------------------------------------ */

/** What a cell shows, as text. A note goes by its name everywhere, and not by that of its file. */
export function shownText(row: BaseRow, id: PropertyId): string {
  return id === 'file.name' ? displayName(row.path) : textOf(row.values[id] ?? null)
}

/** The text of a row, kept with it: the next key typed looks through the same rows. */
const rowTexts = new WeakMap<BaseRow, { order: readonly PropertyId[]; text: string }>()

function rowText(row: BaseRow, order: readonly PropertyId[]): string {
  const was = rowTexts.get(row)
  if (was?.order === order) return was.text
  const text = order
    .map((id) => shownText(row, id))
    .join('\n')
    .toLowerCase()
  rowTexts.set(row, { order, text })
  return text
}

/**
 * `result` with only the rows whose shown text holds `text`. Summaries and
 * totals stay those of the view: this is somebody looking for something in it.
 *
 * Groups left without a row go, unless `keepGroups`: the columns of a board
 * must not come and go while somebody types.
 */
export function searchResult(
  result: BaseResult,
  order: readonly PropertyId[],
  text: string,
  keepGroups = false,
): BaseResult {
  const needle = text.trim().toLowerCase()
  if (needle === '') return result
  const groups = result.groups
    .map((group) => ({ ...group, rows: group.rows.filter((row) => rowText(row, order).includes(needle)) }))
    .filter((group) => keepGroups || group.rows.length > 0)
  return { ...result, groups, shown: groups.reduce((count, group) => count + group.rows.length, 0) }
}
