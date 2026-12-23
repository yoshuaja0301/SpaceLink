/**
 * The `.base` file: YAML that other programs write too.
 *
 * Reading makes a model of what is known here. Changing never writes the file
 * from that model: it changes the YAML document, which holds the comments, the
 * unknown keys and the order as well, and of the text that comes out takes only
 * the lines that are different. The result is read again before anybody gets it.
 */
import { Document, isAlias, isMap, isScalar, isSeq, Pair, parseDocument, Scalar, YAMLMap, YAMLSeq, type Node } from 'yaml'

import { diffOf, splitLines, type Hunk } from '../history/diff'
import type { BaseChange, BaseFilter, BaseModel, BaseReadResult, BaseViewModel, Direction, PropertyId } from './types'

const MAX_BYTES = 1_048_576
const MAX_VIEWS = 100
const MAX_FORMULAS = 200
const MAX_FILTER_DEPTH = 20
/** Levels of any kind. A real base has about eight, and beyond some hundreds the browser gives up. */
const MAX_LEVELS = 100

const NOT_SAFE = 'This base could not be changed safely. Use "Edit as text".'

type Entries = Record<string, unknown>

/** Entries by any name, also `__proto__`, with nothing behind them. */
const emptyEntries = <T>(): Record<string, T> => Object.create(null) as Record<string, T>

const isEntries = (value: unknown): value is Entries =>
  typeof value === 'object' && value !== null && !Array.isArray(value) && !(value instanceof Date)

/** `status` is `note.status`. */
const idOf = (name: string): PropertyId => (/^(?:note|file|formula)\../.test(name) ? name : `note.${name}`)

/* ---- the document --------------------------------------------------------------- */

/** Why a file is no base. `path` leads to the place in it. */
class Unreadable {
  constructor(
    readonly message: string,
    readonly at: number | readonly (string | number)[] = 0,
  ) {}
}

interface Opened {
  doc: Document.Parsed
  /** What is in it, as plain values. */
  raw: unknown
}

function open(text: string): Opened {
  if (text.length > MAX_BYTES || (text.length > MAX_BYTES / 3 && new TextEncoder().encode(text).length > MAX_BYTES)) {
    throw new Unreadable('This base is larger than 1 MB. SpaceLink reads up to 1 MB.')
  }
  // Both checks of the library take minutes on a file that is made for it; ours is `check`.
  const doc = parseDocument(text, { prettyErrors: false, uniqueKeys: false, logLevel: 'error' })
  const error = doc.errors[0]
  if (error) {
    if (error.message.includes('call stack')) throw new Unreadable('This base has too many levels inside each other.', error.pos[0])
    const [message] = error.message.split('\n')
    throw new Unreadable(`This is not YAML that can be read: ${message!.replace(/[.:]$/, '')}.`, error.pos[0])
  }
  check(doc.contents, 0)
  try {
    return { doc, raw: doc.toJS({ maxAliasCount: 100 }) }
  } catch {
    // An alias to nowhere, or aliases of aliases that would fill the memory.
    throw new Unreadable('This base repeats parts of itself in a way SpaceLink cannot read.')
  }
}

function check(node: unknown, level: number): void {
  if (level > MAX_LEVELS) throw new Unreadable('This base has too many levels inside each other.', startOf(node))
  if (isSeq(node)) for (const item of node.items) check(item, level + 1)
  if (!isMap(node)) return
  const names = new Set<string>()
  for (const { key, value } of node.items) {
    if (!isScalar(key)) throw new Unreadable('A name in this base is not a text.', startOf(key ?? node))
    const name = String(key.value)
    if (names.has(name)) throw new Unreadable(`"${name}" is there twice.`, startOf(key))
    names.add(name)
    check(value, level + 1)
  }
}

const startOf = (node: unknown): number => (node as Node | null)?.range?.[0] ?? 0

/** The line of a problem, from 1. */
function lineOf(text: string, doc: Document | null, at: Unreadable['at']): number {
  let offset = 0
  if (typeof at === 'number') offset = at
  else {
    // The nearest place that is there.
    for (let length = at.length; length > 0 && doc; length -= 1) {
      const node = doc.getIn(at.slice(0, length), true)
      if ((node as Node | undefined)?.range) {
        offset = startOf(node)
        break
      }
    }
  }
  let line = 1
  for (let i = text.indexOf('\n'); i !== -1 && i < offset; i = text.indexOf('\n', i + 1)) line += 1
  return line
}

/* ---- the model --------------------------------------------------------------------- */

const VIEW_NAMES: Readonly<Record<string, string>> = {
  table: 'Table',
  list: 'List',
  cards: 'Cards',
  kanban: 'Board',
  'spacelink-calendar': 'Calendar',
}

function nameFor(type: string): string {
  if (Object.hasOwn(VIEW_NAMES, type)) return VIEW_NAMES[type]!
  return type === '' ? 'View' : type[0]!.toUpperCase() + type.slice(1)
}

const FIRST_ORDER: readonly PropertyId[] = ['file.name']

/** What a base without views shows, and what the first change to it writes. */
const impliedView = (): BaseViewModel => ({
  type: 'table',
  name: 'Table',
  order: [...FIRST_ORDER],
  sort: [],
  summaries: {},
  columnSize: {},
  extra: {},
})

/** What `BaseViewModel` has a place for; every other key of a view is `extra`. */
const VIEW_KEYS: readonly string[] = [
  'type',
  'name',
  'filters',
  'groupBy',
  'groupOrder',
  'order',
  'sort',
  'limit',
  'summaries',
  'columnSize',
]

type Place = readonly (string | number)[]

function filterOf(raw: unknown, place: Place, warn: (text: string) => void, depth = 0): BaseFilter | undefined {
  if (raw === null || raw === undefined) return undefined
  if (typeof raw === 'string') return raw
  if (typeof raw === 'boolean' || typeof raw === 'number') return String(raw)
  if (depth >= MAX_FILTER_DEPTH) {
    throw new Unreadable(`The filters of this base are too deep. SpaceLink reads up to ${MAX_FILTER_DEPTH} levels.`, place)
  }
  if (!isEntries(raw)) throw new Unreadable('A filter must be a text, "and", "or" or "not".', place)
  const groups = Object.entries(raw).map(([kind, items]): BaseFilter => {
    // Left out, it would show files that somebody meant to keep out.
    if (kind !== 'and' && kind !== 'or' && kind !== 'not') {
      throw new Unreadable(`"${kind}" is not a kind of filter. A filter is a text, "and", "or" or "not".`, [...place, kind])
    }
    const list = Array.isArray(items) ? items : items === null ? [] : [items]
    const filters = list.flatMap((item, i) => {
      const filter = filterOf(item, Array.isArray(items) ? [...place, kind, i] : [...place, kind], warn, depth + 1)
      if (filter === undefined) warn('A filter without a text is not used.')
      return filter === undefined ? [] : [filter]
    })
    return { [kind]: filters } as unknown as BaseFilter
  })
  if (groups.length === 0) return undefined
  if (groups.length === 1) return groups[0]
  warn('A filter has more than one of "and", "or" and "not". All of them must be true.')
  return { and: groups }
}

const directionOf = (raw: unknown): Direction => (String(raw).toUpperCase() === 'DESC' ? 'DESC' : 'ASC')

/** `{ property, direction }`, or only the name of the property. */
function sortOf(raw: unknown): { property: PropertyId; direction: Direction } | null {
  if (typeof raw === 'string' && raw !== '') return { property: idOf(raw), direction: 'ASC' }
  if (!isEntries(raw) || typeof raw.property !== 'string' || raw.property === '') return null
  return { property: idOf(raw.property), direction: directionOf(raw.direction) }
}

function modelOf(raw: unknown): { model: BaseModel; warnings: string[] } {
  const warnings: string[] = []
  const warn = (text: string): void => void (warnings.includes(text) || warnings.push(text))
  if (raw !== null && raw !== undefined && !isEntries(raw)) {
    throw new Unreadable('This is not a base: it has no "views", "filters" or "formulas".')
  }
  const root = raw ?? emptyEntries()

  /** The entries under a key, or none, said when something else is there. */
  const entriesOf = (value: unknown, what: string): [string, unknown][] => {
    if (value === undefined || value === null) return []
    if (isEntries(value)) return Object.entries(value)
    warn(`${what} cannot be read, so nothing there is used.`)
    return []
  }
  const listOf = (value: unknown, what: string): unknown[] => {
    if (value === undefined || value === null) return []
    if (Array.isArray(value)) return value
    warn(`${what} is not a list and is not used.`)
    return []
  }
  const textsOf = (value: unknown, what: string, id: (name: string) => string = (name) => name): Record<string, string> => {
    const texts = emptyEntries<string>()
    for (const [name, text] of entriesOf(value, what)) {
      if (typeof text === 'string' || typeof text === 'number' || typeof text === 'boolean') texts[id(name)] = String(text)
      else warn(`"${name}" in ${what[0]!.toLowerCase()}${what.slice(1)} is not a text and is not used.`)
    }
    return texts
  }

  const formulas = textsOf(root.formulas, 'The formulas')
  const count = Object.keys(formulas).length
  if (count > MAX_FORMULAS) {
    throw new Unreadable(`This base has ${count} formulas. SpaceLink reads up to ${MAX_FORMULAS}.`, ['formulas'])
  }
  const properties = emptyEntries<{ displayName?: string }>()
  for (const [name, settings] of entriesOf(root.properties, 'The properties')) {
    const shown = isEntries(settings) ? settings.displayName : undefined
    properties[idOf(name)] = shown === undefined || shown === null ? {} : { displayName: String(shown) }
  }

  const rawViews = listOf(root.views, 'The list of views')
  if (rawViews.length > MAX_VIEWS) {
    throw new Unreadable(`This base has ${rawViews.length} views. SpaceLink reads up to ${MAX_VIEWS}.`, ['views'])
  }
  const views = rawViews.flatMap((rawView, i): BaseViewModel[] => {
    if (!isEntries(rawView)) {
      warn('A view without anything in it is not shown.')
      return []
    }
    const type = typeof rawView.type === 'string' && rawView.type !== '' ? rawView.type : 'table'
    const name = rawView.name === undefined || rawView.name === null ? nameFor(type) : String(rawView.name)
    const of = (key: string): string => `The "${key}" of the view "${name}"`
    const view: BaseViewModel = {
      type,
      name,
      order:
        rawView.order === undefined || rawView.order === null
          ? [...FIRST_ORDER]
          : listOf(rawView.order, of('order'))
              .filter((id): id is string => typeof id === 'string' && id !== '')
              .map(idOf),
      sort: listOf(rawView.sort, of('sort')).flatMap((item) => {
        const sort = sortOf(item)
        if (!sort) warn(`${of('sort')} has a part without a property. It is not used.`)
        return sort ?? []
      }),
      summaries: textsOf(rawView.summaries, of('summaries'), idOf),
      columnSize: emptyEntries(),
      extra: emptyEntries(),
    }
    const filters = filterOf(rawView.filters, ['views', i, 'filters'], warn)
    if (filters !== undefined) view.filters = filters
    if (rawView.groupBy !== undefined && rawView.groupBy !== null) {
      const groupBy = sortOf(rawView.groupBy)
      if (groupBy) view.groupBy = groupBy
      else warn(`${of('groupBy')} names no property and is not used.`)
    }
    if (rawView.groupOrder !== undefined && rawView.groupOrder !== null) {
      if (Array.isArray(rawView.groupOrder)) view.groupOrder = rawView.groupOrder.map((key) => (key === null ? null : String(key)))
      else warn(`${of('groupOrder')} is not a list and is not used.`)
    }
    if (rawView.limit !== undefined && rawView.limit !== null) {
      if (Number.isInteger(rawView.limit) && (rawView.limit as number) > 0) view.limit = rawView.limit as number
      else warn(`${of('limit')} is not a whole number above 0 and is not used.`)
    }
    for (const [id, size] of entriesOf(rawView.columnSize, of('columnSize'))) {
      if (typeof size === 'number' && Number.isFinite(size)) view.columnSize[idOf(id)] = size
    }
    for (const [key, value] of Object.entries(rawView)) if (!VIEW_KEYS.includes(key)) view.extra[key] = value
    return [view]
  })

  const model: BaseModel = {
    formulas,
    properties,
    summaries: textsOf(root.summaries, 'The summaries'),
    views: views.length > 0 ? views : [impliedView()],
  }
  const filters = filterOf(root.filters, ['filters'], warn)
  if (filters !== undefined) model.filters = filters
  return { model, warnings }
}

const withoutMark = (text: string): string => (text.startsWith('\uFEFF') ? text.slice(1) : text)

/** What a `.base` file says, or the line where it cannot be read. */
export function readBase(text: string): BaseReadResult {
  const source = withoutMark(text)
  let doc: Document | null = null
  try {
    const opened = open(source)
    doc = opened.doc
    return { ok: true, ...modelOf(opened.raw) }
  } catch (error) {
    if (!(error instanceof Unreadable)) throw error
    return { ok: false, line: lineOf(source, doc, error.at), message: error.message }
  }
}

/* ---- changing the document --------------------------------------------------------------- */

const valueIn = (node: unknown, doc: Document): unknown => (node as Node | null)?.toJS(doc) ?? null

/** The same content, whatever the order of the keys. A key without a value is no key. */
function same(a: unknown, b: unknown): boolean {
  if (a === b) return true
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((item, i) => same(item, b[i]))
  if (a instanceof Date && b instanceof Date) return a.getTime() === b.getTime()
  if (!isEntries(a) || !isEntries(b)) return false
  const keys = (entries: Entries): string[] => Object.keys(entries).filter((key) => entries[key] !== undefined)
  const own = keys(a)
  return own.length === keys(b).length && own.every((key) => Object.hasOwn(b, key) && same(a[key], b[key]))
}

/** How something is written in the file, for telling whether it is there already. */
interface Spelling {
  /** The key of an item of a list, or of an entry. */
  item?: (value: unknown) => string
  name?: (name: string) => string
}

const asId = (value: unknown): string => (typeof value === 'string' ? idOf(value) : JSON.stringify(value))
const asSort = (value: unknown): string => {
  const sort = sortOf(value)
  return sort ? `${sort.direction} ${sort.property}` : JSON.stringify(value)
}
const SPELLINGS: Readonly<Record<string, Spelling>> = {
  order: { item: asId },
  sort: { item: asSort },
  groupOrder: { item: (value) => (value === null ? 'null' : `=${String(value)}`) },
  summaries: { name: idOf },
  columnSize: { name: idOf },
}

/**
 * `value` as a node, made from the one that is there as far as it can be: what
 * is the same stays the same node, with its comments and its quotes.
 */
function fit(doc: Document, old: unknown, value: unknown, spelling: Spelling = {}): Node | null {
  if (old && same(valueIn(old, doc), value)) return old as Node
  if (Array.isArray(value) && isSeq(old)) return fitList(doc, old, value, spelling.item ?? JSON.stringify)
  if (isEntries(value) && isMap(old)) return fitEntries(doc, old, value, spelling.name ?? ((name) => name))
  if (isScalar(old) && !Array.isArray(value) && !isEntries(value)) {
    const scalar = new Scalar(value)
    // `"Shelf"` stays in quotes; a number has none.
    if (typeof value === 'string' && typeof old.value === 'string' && old.type) scalar.type = old.type
    return dressed(scalar, old)
  }
  return dressed(doc.createNode(value) as Node, old)
}

/** With the comments of the one it stands for. */
function dressed(node: Node, old: unknown): Node {
  const { comment, commentBefore, spaceBefore } = (old ?? {}) as Node
  if (comment) node.comment = comment
  if (commentBefore) node.commentBefore = commentBefore
  if (spaceBefore) node.spaceBefore = spaceBefore
  return node
}

function fitList(doc: Document, old: YAMLSeq, items: readonly unknown[], key: (value: unknown) => string): YAMLSeq {
  const before = [...old.items]
  const free = new Map<string, unknown[]>()
  for (const node of before) {
    const name = key(valueIn(node, doc))
    free.set(name, [...(free.get(name) ?? []), node])
  }
  const kept = items.map((item) => free.get(key(item))?.shift())
  const used = new Set(kept)
  old.items = items.map((item, i) => {
    if (kept[i]) return kept[i]
    // Another value in the same place: the one that was there has been changed.
    const here = before[i]
    if (here === undefined || used.has(here)) return doc.createNode(item)
    used.add(here)
    return fit(doc, here, item)
  })
  return old
}

function fitEntries(doc: Document, old: YAMLMap, entries: Entries, name: (written: string) => string): YAMLMap {
  const wanted = new Map(Object.entries(entries).flatMap(([key, value]) => (value === undefined ? [] : [[name(key), { key, value }] as const])))
  old.items = old.items.filter((pair) => {
    const written = name(keyOf(pair))
    const now = wanted.get(written)
    if (!now) return false
    if (!sameSetting(written, valueIn(pair.value, doc), now.value)) pair.value = fit(doc, pair.value, now.value)
    wanted.delete(written)
    return true
  })
  for (const { key, value } of wanted.values()) old.items.push(doc.createPair(key, value))
  return old
}

/** In `groupBy` and `sort`: `status` for `note.status`, or `asc`, is the same and keeps its spelling. */
function sameSetting(name: string, there: unknown, value: unknown): boolean {
  if (name === 'property' && typeof there === 'string' && typeof value === 'string') return idOf(there) === idOf(value)
  return name === 'direction' && typeof there === 'string' && there.toUpperCase() === value
}

const keyOf = (pair: Pair): string => String(isScalar(pair.key) ? pair.key.value : pair.key)
const pairOf = (map: YAMLMap, key: string): Pair | undefined => map.items.find((pair) => keyOf(pair) === key)

function setKey(doc: Document, map: YAMLMap, key: string, value: unknown, spelling?: Spelling): Pair | null {
  const pair = pairOf(map, key)
  if (value === undefined) {
    map.items = map.items.filter((one) => one !== pair)
    return null
  }
  if (pair) {
    // What others point to cannot be changed for one place alone.
    if (isAlias(pair.value)) pair.value = doc.createNode(value)
    else pair.value = fit(doc, pair.value, value, spelling)
    return pair
  }
  const added = doc.createPair(key, value)
  map.items.push(added)
  return added
}

const TOP_KEYS: readonly string[] = ['filters', 'formulas', 'properties', 'summaries', 'views']

/** Set a key of the file itself. A new one goes where other programs write it. */
function setTop(doc: Document, key: string, value: unknown): void {
  const root = rootOf(doc)
  const isNew = pairOf(root, key) === undefined
  const pair = setKey(doc, root, key, value)
  if (!pair || !isNew) return
  root.items.pop()
  const next = root.items.findIndex((other) => TOP_KEYS.indexOf(keyOf(other)) > TOP_KEYS.indexOf(key))
  root.items.splice(next === -1 ? root.items.length : next, 0, pair)
}

function rootOf(doc: Document): YAMLMap {
  if (!isMap(doc.contents)) doc.contents = dressed(new YAMLMap(doc.schema), doc.contents) as YAMLMap
  return doc.contents as YAMLMap
}

/** A view as the file has it: only what is set. */
function viewEntries(view: BaseViewModel): Entries {
  const entries = emptyEntries<unknown>()
  const { extra, ...known } = view
  for (const key of VIEW_KEYS) {
    const value = (known as Entries)[key]
    if (value !== undefined && !(key !== 'order' && key !== 'groupOrder' && isBare(value))) entries[key] = value
  }
  for (const [key, value] of Object.entries(extra)) if (!VIEW_KEYS.includes(key)) entries[key] = value
  return entries
}

const isBare = (value: unknown): boolean =>
  Array.isArray(value) ? value.length === 0 : isEntries(value) && Object.keys(value).length === 0

/** The list of views. What is only implied so far is written down. */
function viewsOf(doc: Document): YAMLSeq {
  const root = rootOf(doc)
  const there = pairOf(root, 'views')?.value
  if (isSeq(there) && there.items.some((item) => isMap(item))) return there
  setTop(doc, 'views', [viewEntries(impliedView())])
  return pairOf(root, 'views')!.value as YAMLSeq
}

/** Where in the list the views are that can be read. */
const placesIn = (views: YAMLSeq): number[] => views.items.flatMap((item, i) => (isMap(item) ? [i] : []))

function changeDocument(doc: Document, change: BaseChange): void {
  switch (change.kind) {
    case 'filters':
      return setTop(doc, 'filters', change.value)
    case 'formula': {
      const formulas = pairOf(rootOf(doc), 'formulas')?.value
      if (!isMap(formulas)) return setTop(doc, 'formulas', change.value === undefined ? undefined : { [change.name]: change.value })
      setKey(doc, formulas, change.name, change.value)
      if (formulas.items.length === 0) setTop(doc, 'formulas', undefined)
      return
    }
    case 'displayName': {
      const properties = pairOf(rootOf(doc), 'properties')?.value
      if (!isMap(properties)) {
        return change.value === undefined ? undefined : setTop(doc, 'properties', { [change.property]: { displayName: change.value } })
      }
      const id = idOf(change.property)
      const pair = properties.items.find((one) => idOf(keyOf(one)) === id)
      if (pair && isMap(pair.value)) setKey(doc, pair.value, 'displayName', change.value)
      else if (change.value !== undefined) setKey(doc, properties, pair ? keyOf(pair) : id, { displayName: change.value })
      properties.items = properties.items.filter((one) => one !== pair || !isMap(one.value) || one.value.items.length > 0)
      if (properties.items.length === 0) setTop(doc, 'properties', undefined)
      return
    }
    case 'addView':
      viewsOf(doc).items.push(doc.createNode(viewEntries(change.view)))
      return
    case 'view': {
      const views = viewsOf(doc)
      const view = views.items[placesIn(views)[change.index] ?? -1] as YAMLMap | undefined
      if (!view) throw new Error(NOT_SAFE)
      // Nothing to sort by is written as nothing; no columns and no groups are something.
      const left = change.key !== 'order' && change.key !== 'groupOrder' && VIEW_KEYS.includes(change.key) && isBare(change.value)
      setKey(doc, view, change.key, left ? undefined : change.value, SPELLINGS[change.key])
      return
    }
    case 'removeView':
    case 'moveView': {
      const views = viewsOf(doc)
      const places = placesIn(views)
      const from = places[change.kind === 'moveView' ? change.from : change.index]
      if (from === undefined) throw new Error(NOT_SAFE)
      const [view] = views.items.splice(from, 1)
      if (change.kind === 'removeView') return
      const to = places[change.to]
      if (to === undefined) throw new Error(NOT_SAFE)
      views.items.splice(to, 0, view)
    }
  }
}

/* ---- the same change to the model, to compare with --------------------------------------------- */

function changeModel(model: BaseModel, change: BaseChange): void {
  switch (change.kind) {
    case 'filters':
      model.filters = change.value
      return
    case 'formula':
      if (change.value === undefined) delete model.formulas[change.name]
      else model.formulas[change.name] = change.value
      return
    case 'displayName': {
      const id = idOf(change.property)
      if (change.value !== undefined) model.properties[id] = { displayName: change.value }
      else if (model.properties[id]) model.properties[id] = {}
      return
    }
    case 'addView':
      model.views.push(change.view)
      return
    case 'removeView':
      model.views.splice(change.index, 1)
      return
    case 'moveView':
      model.views.splice(change.to, 0, ...model.views.splice(change.from, 1))
      return
    case 'view': {
      const { index, key, value } = change
      const view = { ...model.views[index]! } as BaseViewModel & Entries
      model.views[index] = view
      if (!VIEW_KEYS.includes(key)) view.extra = { ...view.extra, [key]: value }
      else if (value !== undefined) view[key] = value
      else {
        if (key === 'type') view.type = 'table'
        else if (key === 'name') view.name = nameFor(view.type)
        else if (key === 'order') view.order = [...FIRST_ORDER]
        else if (key === 'sort') view.sort = []
        else if (key === 'summaries' || key === 'columnSize') view[key] = {}
        else delete view[key]
      }
    }
  }
}

/** Property names without a prefix, and entries without a display name, count as what they are read as. */
function plain(model: BaseModel): unknown {
  return {
    ...model,
    properties: Object.fromEntries(Object.entries(model.properties).filter(([, settings]) => settings.displayName !== undefined)),
    views: model.views.map((view) => ({
      ...view,
      order: view.order.map(idOf),
      sort: view.sort.map((sort) => ({ ...sort, property: idOf(sort.property) })),
      ...(view.groupBy ? { groupBy: { ...view.groupBy, property: idOf(view.groupBy.property) } } : {}),
      summaries: Object.fromEntries(Object.entries(view.summaries).map(([id, name]) => [idOf(id), name])),
      columnSize: Object.fromEntries(Object.entries(view.columnSize).map(([id, size]) => [idOf(id), size])),
    })),
  }
}

/* ---- the text ------------------------------------------------------------------------------------- */

/** How far a line stands in. */
const depthOf = (line: string): number => line.length - line.trimStart().length

/** How the file is written: how far in, whether lists stand under their name, and `{a: 1}` or `{ a: 1 }`. */
function styleOf(text: string): { indent: number; indentSeq: boolean; flowCollectionPadding: boolean } {
  const all = text.split('\n').filter((line) => line.trim() !== '' && !/^\s*#/.test(line))
  // Most changes are to views; the rest of the file may be written in another way.
  const views = all.findIndex((line) => /^views:/.test(line))
  const lines = all.slice(Math.max(0, views))
  let indent = 0
  let indentSeq: boolean | undefined
  lines.forEach((line, i) => {
    const next = lines[i + 1]
    if (next === undefined || !/^[^#]*:\s*(?:#.*)?$/.test(line)) return
    // In `- order:` the name stands after the mark.
    const deep = depthOf(next) - /^[\s-]*/.exec(line)![0].length
    if (/^\s*-\s/.test(next)) indentSeq ??= deep > 0
    if (deep > 0 && deep <= 8 && indent === 0) indent = deep
  })
  return {
    indent: indent || 2,
    indentSeq: indentSeq ?? true,
    flowCollectionPadding: !/[[{][^\s\]}]/.test(text.replace(/"[^"\n]*"|'[^'\n]*'|\([^\n]*\)/g, '')),
  }
}

const endOf = (hunk: Hunk): number => hunk.at + hunk.removed.length

/**
 * `text` with what changed between `before` and `after`, which are `text` as
 * the library writes it. So a line that did not change stays as somebody wrote
 * it, and a new one stands as far in as those beside it. Only where the library
 * had written that very place in its own way, its way stays.
 */
function onlyChanged(text: string, before: string, after: string): string {
  const own = splitLines(text)
  const wasLines = splitLines(before)
  // Spaces do not count for telling which line is which.
  const bare = (line: string): string => line.replace(/\s+/g, '')
  const mine = diffOf(wasLines.map(bare), own.map(bare))
  /** The lines of `before`, as they are in `text` where they are there. */
  const lines = [...wasLines]
  const known = new Set<number>()
  const extra = new Map<Hunk, string[]>()
  let read = 0
  let at = 0
  for (const hunk of [...mine, null]) {
    for (; at < (hunk?.at ?? wasLines.length); at += 1) {
      known.add(at)
      lines[at] = own[read++]!
    }
    if (!hunk) break
    extra.set(hunk, own.slice(read, read + hunk.added.length))
    read += hunk.added.length
    at = endOf(hunk)
  }

  /** A new line of `after` at the depth that this depth has here. */
  const placed = (line: string, hunk: Hunk): string => {
    if (line.trim() === '') return line.endsWith('\n') ? '\n' : ''
    const deep = depthOf(line)
    const isItem = (one: string): boolean => /^\s*-\s/.test(one)
    let like: number | undefined
    for (let i = endOf(hunk) - 1; i >= 0; i -= 1) {
      if (!known.has(i) || bare(lines[i]!) === '' || depthOf(wasLines[i]!) > deep) continue
      // `- a` may stand under its name without being further in, so it says little of where a name belongs.
      if (depthOf(wasLines[i]!) === deep && isItem(lines[i]!) !== isItem(line)) continue
      like = i
      break
    }
    if (like === undefined) return line
    return ' '.repeat(Math.max(0, deep + depthOf(lines[like]!) - depthOf(wasLines[like]!))) + line.trimStart()
  }

  const changed = diffOf(wasLines, splitLines(after))
  let out = ''
  at = 0
  let i = 0
  let j = 0
  while (i < mine.length || j < changed.length) {
    const from = Math.min(mine[i]?.at ?? Infinity, changed[j]?.at ?? Infinity)
    out += lines.slice(at, from).join('')
    let to = from
    const ours: Hunk[] = []
    const theirs: Hunk[] = []
    // Lines that only `text` has, such as a second empty one, stay beside what is new.
    const touches = (hunk: Hunk | undefined): hunk is Hunk => hunk !== undefined && (hunk.at < to || hunk.at === from)
    for (;;) {
      const [next, side] = touches(mine[i]) ? [mine[i++]!, ours] : touches(changed[j]) ? [changed[j++]!, theirs] : [null, ours]
      if (!next) break
      side.push(next)
      to = Math.max(to, endOf(next))
    }
    let done = from
    const take = theirs.length > 0 ? theirs : ours
    if (theirs.length > 0) for (const hunk of ours) if (hunk.removed.length === 0) out += extra.get(hunk)!.join('')
    for (const hunk of take) {
      const added = extra.get(hunk) ?? hunk.added.map((line) => placed(line, hunk))
      out += lines.slice(done, hunk.at).join('') + added.join('')
      done = endOf(hunk)
    }
    out += lines.slice(done, to).join('')
    at = to
  }
  return out + lines.slice(at).join('')
}

/** The endings of the lines as they were, `\r\n` or a mix; new lines end as most do. */
function withEndings(text: string, original: string): string {
  if (!original.includes('\r\n')) return text
  const were = splitLines(original)
  const plainLines = were.map((line) => line.replace(/\r\n$/, '\n'))
  const usual = were.filter((line) => line.endsWith('\r\n')).length * 2 >= were.length ? '\r\n' : '\n'
  let out = ''
  let at = 0
  for (const hunk of diffOf(plainLines, splitLines(text))) {
    out += were.slice(at, hunk.at).join('') + hunk.added.join('').replace(/\n/g, usual)
    at = endOf(hunk)
  }
  return out + were.slice(at).join('')
}

/**
 * The file with `changes` made to it, one after the other. Everything else in
 * it stays: comments, unknown keys, the order, how it is written. Throws when
 * that cannot be made sure of; the message is for the reader.
 */
export function changeBase(text: string, changes: readonly BaseChange[]): string {
  const source = withoutMark(text)
  const lined = source.replace(/\r\n/g, '\n')
  try {
    const { doc, raw } = open(lined)
    const { model } = modelOf(raw)
    const style = { lineWidth: 0, ...styleOf(lined) }
    const write = (): string => (doc.contents === null && !doc.comment && !doc.commentBefore ? '' : doc.toString(style))
    const before = write()
    for (const change of changes) {
      changeDocument(doc, change)
      changeModel(model, change)
    }
    const after = write()
    if (after === before) return text
    const views = pairOf(rootOf(doc), 'views')?.value
    if (isSeq(views)) {
      // A view that has no name in the file is called by what it is.
      placesIn(views).forEach((place, i) => {
        if (model.views[i] && !pairOf(views.items[place] as YAMLMap, 'name')) model.views[i]!.name = nameFor(model.views[i]!.type)
      })
    }
    const wanted = plain(model)
    const content = doc.toJS({ maxAliasCount: 100 }) as unknown
    for (const result of [onlyChanged(lined, before, after), after]) {
      if (!holds(result, wanted, content)) continue
      return (source === text ? '' : '\uFEFF') + withEndings(result, source)
    }
  } catch (error) {
    // The library, on something that is written in a way it cannot write.
    throw new Error(error instanceof Unreadable ? error.message : NOT_SAFE)
  }
  throw new Error(NOT_SAFE)
}

function holds(text: string, wanted: unknown, content: unknown): boolean {
  try {
    const { raw } = open(text)
    return same(raw, content) && same(plain(modelOf(raw).model), wanted)
  } catch {
    return false
  }
}

/** A base with one table: the notes of a folder, or all of them. */
export function newBase(folder = ''): string {
  const doc = new Document({
    filters: { and: [...(folder === '' ? [] : [`file.inFolder(${JSON.stringify(folder)})`]), 'file.ext == "md"'] },
    views: [{ type: 'table', name: 'Table', order: FIRST_ORDER }],
  })
  return doc.toString({ lineWidth: 0 })
}
