import { describe, expect, it } from 'vitest'
import { parse } from 'yaml'

import { tableAsBase } from '../../ui/TableView'
import { changeBase, newBase, readBase } from './baseFile'
import type { BaseChange, BaseModel, BaseViewModel } from './types'

/** A file as another program writes it. */
const BOOKS = `filters:
  and:
    - file.hasTag("book")
formulas:
  ppu: "(price / pages).toFixed(2)"
properties:
  note.status:
    displayName: Status
  formula.ppu:
    displayName: Price per page
views:
  - type: kanban
    name: Reading
    groupBy:
      property: note.status
      direction: ASC
    groupOrder:
      - Planned
      - Reading
      - Done
      - null
    order: [file.name, note.author, formula.ppu]
  - type: cards
    name: Shelf
    image: note.cover
    imageFit: contain
    imageAspectRatio: 1.35
    cardSize: 200
    order: [file.name, note.author]
  - type: table
    name: All
    limit: 100
    sort:
      - property: file.mtime
        direction: DESC
    summaries:
      note.price: Sum
    columnSize:
      file.name: 260
`

/** Written by hand: comments, unknown keys, names without a prefix, quotes, spaces. */
const BY_HAND = `# My books

version:   3        # somebody's own
filters:   # what is in it
    or:
        - 'status != "done"'   # still to read
        - "file.inFolder('A')"
        - not:
            - file.hasTag("x")


formulas:
    b:   "1 + 1"
    a: price * 2   # doubled
views:
# the first
- type: table
  name:   "Main"     # shown first
  plugin: {deep: [1,2, {x: y}], other: ~}
  order:
  - file.name
  - status    # by hand
  - note.author

  - "price"
  sort:
  - property: status
    direction: desc
  columnSize:
    status: 120
    file.name: 200
# the second
- type: map
  coordinates: note.geo
  name: Where
  # at the end of the view
summaries:
    avg: values.mean()
# the end
`

const model = (text: string): BaseModel => {
  const result = readBase(text)
  if (!result.ok) throw new Error(`${result.line}: ${result.message}`)
  return result.model
}

/** The lines that are only in one of the two. */
function differing(before: string, after: string): { gone: string[]; added: string[] } {
  const left = after.split('\n')
  const gone = before.split('\n').filter((line) => {
    const at = left.indexOf(line)
    if (at !== -1) left.splice(at, 1)
    return at === -1
  })
  return { gone, added: left }
}

describe('readBase', () => {
  it('reads a file as other programs write it', () => {
    const result = readBase(BOOKS)
    expect(result).toEqual({
      ok: true,
      warnings: [],
      model: {
        filters: { and: ['file.hasTag("book")'] },
        formulas: { ppu: '(price / pages).toFixed(2)' },
        properties: { 'note.status': { displayName: 'Status' }, 'formula.ppu': { displayName: 'Price per page' } },
        summaries: {},
        views: [
          {
            type: 'kanban',
            name: 'Reading',
            groupBy: { property: 'note.status', direction: 'ASC' },
            groupOrder: ['Planned', 'Reading', 'Done', null],
            order: ['file.name', 'note.author', 'formula.ppu'],
            sort: [],
            summaries: {},
            columnSize: {},
            extra: {},
          },
          {
            type: 'cards',
            name: 'Shelf',
            order: ['file.name', 'note.author'],
            sort: [],
            summaries: {},
            columnSize: {},
            extra: { image: 'note.cover', imageFit: 'contain', imageAspectRatio: 1.35, cardSize: 200 },
          },
          {
            type: 'table',
            name: 'All',
            limit: 100,
            order: ['file.name'],
            sort: [{ property: 'file.mtime', direction: 'DESC' }],
            summaries: { 'note.price': 'Sum' },
            columnSize: { 'file.name': 260 },
            extra: {},
          },
        ],
      },
    })
  })

  it('reads names without a prefix as properties of the note, and keeps the rest', () => {
    const { views, filters, summaries } = model(BY_HAND)
    expect(views[0]).toMatchObject({
      order: ['file.name', 'note.status', 'note.author', 'note.price'],
      sort: [{ property: 'note.status', direction: 'DESC' }],
      columnSize: { 'note.status': 120, 'file.name': 200 },
      extra: { plugin: { deep: [1, 2, { x: 'y' }], other: null } },
    })
    expect(views[1]).toMatchObject({ type: 'map', name: 'Where', extra: { coordinates: 'note.geo' } })
    expect(filters).toEqual({ or: ['status != "done"', "file.inFolder('A')", { not: ['file.hasTag("x")'] }] })
    expect(summaries).toEqual({ avg: 'values.mean()' })
  })

  it.each(['', '\n', '# only a comment\n', '\uFEFF', 'views: []', 'views:', '{}', 'views: [null]'])(
    'takes %j for one table of every file',
    (text) => {
      expect(model(text).views).toEqual([
        { type: 'table', name: 'Table', order: ['file.name'], sort: [], summaries: {}, columnSize: {}, extra: {} },
      ])
    },
  )

  it('names a view that has no name by what it is', () => {
    const types = ['table', 'list', 'cards', 'kanban', 'spacelink-calendar', 'map']
    const text = `views:\n${types.map((type) => `  - type: ${type}\n`).join('')}  - order: []\n`
    expect(model(text).views.map((view) => view.name)).toEqual(['Table', 'List', 'Cards', 'Board', 'Calendar', 'Map', 'Table'])
    expect(model(text).views.at(-1)).toMatchObject({ type: 'table', order: [] })
  })

  it('reads what the folder table saves', () => {
    const text = tableAsBase('A: "b"/c', ['status', 'due #1', 'null'], { key: 'status', direction: 'desc' })
    expect(readBase(text)).toMatchObject({
      ok: true,
      warnings: [],
      model: {
        filters: { and: ['file.inFolder("A: \\"b\\"/c")', 'file.ext == "md"'] },
        views: [
          {
            type: 'table',
            name: 'Table',
            order: ['file.name', 'note.status', 'note.due #1', 'note.null'],
            sort: [{ property: 'note.status', direction: 'DESC' }],
          },
        ],
      },
    })
  })

  it.each([
    ['views:\n  - type: table\n   name: x\n', 3, /^This is not YAML that can be read: /],
    ['views: [\n', 2, /^This is not YAML that can be read: /],
    ['- a\n- b\n', 1, 'This is not a base: it has no "views", "filters" or "formulas".'],
    ['just text', 1, 'This is not a base: it has no "views", "filters" or "formulas".'],
    ['formulas:\n  a: 1\n  a: 2\n', 3, '"a" is there twice.'],
    ['views:\n  - filters:\n      and:\n        - a\n        - xor: [b]\n', 5, '"xor" is not a kind of filter. A filter is a text, "and", "or" or "not".'],
    ['filters:\n  - a\n', 2, 'A filter must be a text, "and", "or" or "not".'],
    ['? [a]\n: b\n', 1, 'A name in this base is not a text.'],
    [`views:\n${'  - type: table\n'.repeat(130)}`, 2, 'This base has 130 views. SpaceLink reads up to 100.'],
    [`formulas:\n${Array.from({ length: 201 }, (_, i) => `  f${i}: "1"\n`).join('')}`, 2, 'This base has 201 formulas. SpaceLink reads up to 200.'],
    [`filters: ${'{and: ['.repeat(21)}a${']}'.repeat(21)}`, 1, 'The filters of this base are too deep. SpaceLink reads up to 20 levels.'],
    [`a: "${'x'.repeat(1_048_576)}"`, 1, 'This base is larger than 1 MB. SpaceLink reads up to 1 MB.'],
    ['a: *nowhere\n', 1, /^This is not YAML|^This base repeats/],
  ])('says why it cannot read %#', (text, line, message) => {
    const result = readBase(text)
    expect(result).toEqual({ ok: false, line, message: typeof message === 'string' ? message : expect.stringMatching(message) as string })
  })

  it('leaves out what is not what it should be, and says so', () => {
    const result = readBase('formulas: 3\nviews:\n  - name: A\n    limit: many\n    sort: x\n    groupOrder: 1\n    order: {}\n')
    expect(result).toMatchObject({
      ok: true,
      warnings: [
        'The formulas cannot be read, so nothing there is used.',
        'The "order" of the view "A" is not a list and is not used.',
        'The "sort" of the view "A" is not a list and is not used.',
        'The "groupOrder" of the view "A" is not a list and is not used.',
        'The "limit" of the view "A" is not a whole number above 0 and is not used.',
      ],
    })
  })

  it('does not reach into the prototype', () => {
    const { formulas, views } = model('formulas:\n  __proto__: "1"\n  constructor: "2"\nviews:\n  - __proto__: {polluted: 1}\n')
    expect(Object.entries(formulas)).toEqual([['__proto__', '1'], ['constructor', '2']])
    expect(Object.keys(views[0]!.extra)).toEqual(['__proto__'])
    expect(({} as Record<string, unknown>).polluted).toBeUndefined()
  })

  const hostile: Record<string, () => string> = {
    'open lists': () => '['.repeat(1_000_000),
    'lists in lists on one line': () => '- '.repeat(500_000),
    'keys that are keys': () => '? '.repeat(300_000),
    'keys that are keys, not too deep': () => '? '.repeat(90),
    'groups that are keys': () => `${'{'.repeat(300)}a${':1}'.repeat(300)}`,
    'open groups': () => '{a: '.repeat(250_000),
    'very many keys': () => Array.from({ length: 120_000 }, (_, i) => `k${i}: 1`).join('\n'),
    'aliases of aliases': () =>
      ['a: &a [x,x,x,x,x,x,x,x,x]', ...Array.from('bcdefghij', (name, i) => `${name}: &${name} [${Array(9).fill(`*${'abcdefghi'[i]}`).join()}]`)].join('\n'),
    'very many aliases': () => `a: &a 1\nb: [${'*a,'.repeat(300_000)}]`,
    'very many tags': () => '!a '.repeat(300_000),
  }
  it.each(Object.keys(hostile))('is done in time with %s', (name) => {
    const text = hostile[name]!()
    const started = performance.now()
    readBase(text)
    // Seconds, on a busy machine; without the care taken these take minutes, or end the browser.
    expect(performance.now() - started).toBeLessThan(15_000)
  }, 30_000)
})

describe('changeBase', () => {
  it('changes one line when a view gets another name', () => {
    expect(differing(BOOKS, changeBase(BOOKS, [{ kind: 'view', index: 1, key: 'name', value: 'On the shelf' }]))).toEqual({
      gone: ['    name: Shelf'],
      added: ['    name: On the shelf'],
    })
  })

  it('leaves every other line of a file as somebody wrote it', () => {
    expect(differing(BY_HAND, changeBase(BY_HAND, [{ kind: 'view', index: 0, key: 'name', value: 'First' }]))).toEqual({
      gone: ['  name:   "Main"     # shown first'],
      added: ['  name: "First" # shown first'],
    })
    expect(differing(BY_HAND, changeBase(BY_HAND, [{ kind: 'formula', name: 'a', value: 'price * 3' }]))).toEqual({
      gone: ['    a: price * 2   # doubled'],
      added: ['    a: price * 3 # doubled'],
    })
    expect(differing(BY_HAND, changeBase(BY_HAND, [{ kind: 'view', index: 1, key: 'limit', value: 5 }]))).toEqual({
      gone: [],
      added: ['  limit: 5'],
    })
  })

  it('keeps how the names of properties are written', () => {
    const order = ['note.price', 'note.status', 'file.name', 'note.new', 'formula.a']
    const changed = changeBase(BY_HAND, [{ kind: 'view', index: 0, key: 'order', value: order }])
    expect(changed).toContain('  - "price"\n  - status # by hand\n  - file.name\n  - note.new\n  - formula.a\n')
    expect(model(changed).views[0]!.order).toEqual(order)
    const sized = changeBase(BY_HAND, [{ kind: 'view', index: 0, key: 'columnSize', value: { 'note.status': 130, 'file.name': 200, 'note.x': 90 } }])
    expect(differing(BY_HAND, sized)).toEqual({ gone: ['    status: 120'], added: ['    status: 130', '    note.x: 90'] })
    const sorted = changeBase(BY_HAND, [{ kind: 'view', index: 0, key: 'sort', value: [{ property: 'note.status', direction: 'ASC' }] }])
    expect(differing(BY_HAND, sorted)).toEqual({ gone: ['    direction: desc'], added: ['    direction: ASC'] })
  })

  it('says the same as before when nothing is new', () => {
    const { views } = model(BY_HAND)
    const same: BaseChange[] = [
      { kind: 'view', index: 0, key: 'order', value: views[0]!.order },
      { kind: 'view', index: 0, key: 'sort', value: views[0]!.sort },
      { kind: 'view', index: 0, key: 'columnSize', value: views[0]!.columnSize },
      { kind: 'view', index: 1, key: 'summaries', value: {} },
      { kind: 'formula', name: 'b', value: '1 + 1' },
      { kind: 'displayName', property: 'note.x', value: undefined },
      { kind: 'filters', value: model(BY_HAND).filters },
    ]
    expect(changeBase(BY_HAND, same)).toBe(BY_HAND)
  })

  it('keeps the comments of filters that stay', () => {
    const changed = changeBase(BY_HAND, [{ kind: 'filters', value: { or: ['status != "done"', 'file.hasTag("y")'] } }])
    expect(changed).toContain('\'status != "done"\'   # still to read')
    expect(model(changed).filters).toEqual({ or: ['status != "done"', 'file.hasTag("y")'] })
    expect(changed).toContain('filters:   # what is in it')
    // Another list, as far in as the one that was there.
    expect(changeBase(BY_HAND, [{ kind: 'filters', value: { and: ['a', { or: ['b'] }] } }])).toContain(
      'filters:   # what is in it\n    and:\n        - a\n        - or:\n            - b\n',
    )
  })

  it('adds, moves and takes out views', () => {
    const list: BaseViewModel = {
      type: 'list',
      name: 'New: one',
      order: ['file.name'],
      sort: [],
      summaries: {},
      columnSize: {},
      extra: { image: 'note.x', nested: { a: [1] } },
    }
    const added = changeBase(BOOKS, [{ kind: 'addView', view: list }])
    expect(added.startsWith(BOOKS)).toBe(true)
    expect(added.slice(BOOKS.length)).toBe(
      '  - type: list\n    name: "New: one"\n    order:\n      - file.name\n    image: note.x\n    nested:\n      a:\n        - 1\n',
    )
    const moved = changeBase(BY_HAND, [{ kind: 'moveView', from: 1, to: 0 }])
    expect(model(moved).views.map((view) => view.name)).toEqual(['Where', 'Main'])
    for (const comment of BY_HAND.match(/#.*/g)!) expect(moved).toContain(comment)
    expect(model(changeBase(BOOKS, [{ kind: 'removeView', index: 0 }])).views.map((view) => view.name)).toEqual(['Shelf', 'All'])
  })

  it('writes the view of an empty base with the first change to it', () => {
    expect(changeBase('', [{ kind: 'view', index: 0, key: 'limit', value: 10 }])).toBe(
      'views:\n  - type: table\n    name: Table\n    order:\n      - file.name\n    limit: 10\n',
    )
    const view: BaseViewModel = { ...model('').views[0]!, type: 'list', name: 'List' }
    expect(model(changeBase('# mine\n', [{ kind: 'addView', view }])).views.map((one) => one.name)).toEqual(['Table', 'List'])
    expect(changeBase('# mine\n', [{ kind: 'addView', view }])).toContain('# mine')
    expect(changeBase('', [{ kind: 'filters', value: 'a == 1' }])).toBe('filters: a == 1\n')
  })

  it('puts new parts of the file where they belong, and takes empty ones out', () => {
    const changes: BaseChange[] = [
      { kind: 'displayName', property: 'note.a', value: 'A' },
      { kind: 'formula', name: 'x', value: '1' },
      { kind: 'filters', value: { and: ['a'] } },
    ]
    const text = 'views:\n  - type: table\n    name: T\n'
    const changed = changeBase(text, changes)
    expect(Object.keys(parse(changed) as object)).toEqual(['filters', 'formulas', 'properties', 'views'])
    const back: BaseChange[] = [
      { kind: 'displayName', property: 'note.a', value: undefined },
      { kind: 'formula', name: 'x', value: undefined },
      { kind: 'filters', value: undefined },
    ]
    expect(changeBase(changed, back)).toBe(text)
  })

  it('writes texts that could be read as something else so that they stay texts', () => {
    const texts = ['null', 'true', '12', '- a', 'a: b', '# a', '', ' x ', '"', '@a', '2026-01-02', 'é 😀', 'a\nb', '*a', '!x.isEmpty()']
    for (const value of texts) {
      expect(model(changeBase(BOOKS, [{ kind: 'view', index: 0, key: 'name', value }])).views[0]!.name).toBe(value)
      expect(model(changeBase(BOOKS, [{ kind: 'view', index: 0, key: 'groupOrder', value: [value, null] }])).views[0]!.groupOrder).toEqual([value, null])
    }
  })

  it('keeps the ends of the lines, the mark at the beginning and a last line without an end', () => {
    const windows = `\uFEFF${BOOKS.replace(/\n/g, '\r\n')}`
    const change: BaseChange = { kind: 'view', index: 2, key: 'limit', value: 7 }
    expect(changeBase(windows, [change])).toBe(windows.replace('limit: 100', 'limit: 7'))
    const mixed = BOOKS.replace('formulas:\n', 'formulas:\r\n')
    expect(changeBase(mixed, [change])).toBe(mixed.replace('limit: 100', 'limit: 7'))
    expect(changeBase(BOOKS.trimEnd(), [change])).toBe(BOOKS.trimEnd().replace('limit: 100', 'limit: 7'))
  })

  it('changes a file it cannot read, or a view that is not there, not at all', () => {
    const rename: BaseChange = { kind: 'view', index: 9, key: 'name', value: 'x' }
    expect(() => changeBase('views: [', [rename])).toThrow('This is not YAML that can be read')
    expect(() => changeBase(BOOKS, [rename])).toThrow('This base could not be changed safely. Use "Edit as text".')
    expect(() => changeBase(BOOKS, [{ kind: 'removeView', index: 3 }])).toThrow('could not be changed safely')
    expect(() => changeBase(BOOKS, [{ kind: 'view', index: 0, key: 'limit', value: -1 }])).toThrow('could not be changed safely')
  })

  it('does not change one place through another', () => {
    const shared = 'a: &order [file.name, note.a]\nviews:\n  - name: A\n    order: *order\n  - name: B\n    order: *order\n'
    const changed = changeBase(shared, [{ kind: 'view', index: 0, key: 'order', value: ['file.name'] }])
    expect(model(changed).views.map((view) => view.order)).toEqual([['file.name'], ['file.name', 'note.a']])
    // Here the first view is what the second repeats.
    const first = 'views:\n  - name: A\n    order: &order [file.name, note.a]\n  - name: B\n    order: *order\n'
    expect(() => changeBase(first, [{ kind: 'view', index: 0, key: 'order', value: ['file.name'] }])).toThrow('could not be changed safely')
  })

  it('holds for changes made by chance: the model is what was wanted, and what is unknown stays', () => {
    let seed = 11
    const upTo = (count: number): number => {
      seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648
      return Math.floor((seed / 2_147_483_648) * count)
    }
    const one = <T>(from: readonly T[]): T => from[upTo(from.length)]!
    const ids = ['file.name', 'note.status', 'note.author', 'formula.a', 'note.x y', 'note.price']
    const some = <T>(from: readonly T[]): T[] => from.filter(() => upTo(2) === 0)
    for (let round = 0; round < 150; round += 1) {
      let text = one([BOOKS, BY_HAND, BY_HAND.replace(/\n/g, '\r\n'), 'views:\n- type: table\n- {type: list, name: L, own: [ 1,2 ]}\n'])
      for (let step = 0; step < 6; step += 1) {
        const before = model(text)
        const index = upTo(before.views.length)
        const change = one<() => BaseChange>([
          () => ({ kind: 'view', index, key: 'order', value: some(ids) }),
          () => ({ kind: 'view', index, key: 'sort', value: some(ids).map((property) => ({ property, direction: one(['ASC', 'DESC'] as const) })) }),
          () => ({ kind: 'view', index, key: 'columnSize', value: Object.fromEntries(some(ids).map((id) => [id, upTo(500)])) }),
          () => ({ kind: 'view', index, key: 'summaries', value: Object.fromEntries(some(ids).map((id) => [id, 'Sum'])) }),
          () => ({ kind: 'view', index, key: 'groupBy', value: one([undefined, { property: one(ids), direction: 'ASC' }]) }),
          () => ({ kind: 'view', index, key: 'groupOrder', value: one([undefined, [], ['a', null, '1'], [null]]) }),
          () => ({ kind: 'view', index, key: 'filters', value: one([undefined, 'a == 1', { or: some(['a', '!b', 'c != "x: #y"']) }]) }),
          () => ({ kind: 'view', index, key: 'name', value: one([undefined, 'N', '# n']) }),
          () => ({ kind: 'view', index, key: 'cardSize', value: one([undefined, 100, 'x']) }),
          () => ({ kind: 'addView', view: { ...before.views[index]!, name: 'Copy' } }),
          () => ({ kind: 'moveView', from: index, to: upTo(before.views.length) }),
          () => ({ kind: 'filters', value: one([undefined, { and: some(['a', 'b', '"c" == d']) }]) }),
          () => ({ kind: 'formula', name: one(['a', 'b', 'new one']), value: one([undefined, '1 + 1', '"x"']) }),
          () => ({ kind: 'displayName', property: one(ids), value: one([undefined, 'Shown', 'a: b']) }),
          ...(before.views.length > 1 ? [(): BaseChange => ({ kind: 'removeView', index })] : []),
        ])()
        const changed = changeBase(text, [change])
        const after = model(changed)
        if (change.kind === 'view' && change.value !== undefined) {
          const view = after.views[index]!
          expect(change.key in view ? view[change.key as 'order'] : view.extra[change.key]).toEqual(change.value)
        }
        const [was, is] = [text, changed].map((source) => parse(source) as Record<string, unknown>)
        expect(is!.version).toEqual(was!.version)
        // Every comment that does not stand in a part that was replaced or taken out.
        if (change.kind !== 'removeView' && text.includes('My books')) {
          for (const comment of ['# My books', "# somebody's own", '# the end', '# at the end of the view', '# shown first']) {
            if (text.includes(comment) && !(change.kind === 'view' && change.value === undefined)) expect(changed).toContain(comment)
          }
        }
        if (text.includes('\r\n')) expect(changed.replace(/\r\n/g, '')).not.toContain('\n')
        text = changed
      }
    }
    // Two seconds by itself; a machine busy with other work takes many times that.
  }, 60_000)
})

describe('a file with mistakes in it', () => {
  it('is read, or refused with a sentence and a line, and never changed for the worse', () => {
    let seed = 5
    const upTo = (count: number): number => {
      seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648
      return Math.floor((seed / 2_147_483_648) * count)
    }
    const parts = ['\n', '  ', ': ', '- ', '#', '"', "'", '{', '}', '[', ']', '&a ', '*a', '|\n', '>', '? ', '!x ', '%', '\t', '---\n', '...', 'null', '<<: ']
    let changed = 0
    for (let i = 0; i < 1_500; i += 1) {
      let text = upTo(2) === 0 ? BOOKS : BY_HAND
      for (let k = upTo(3); k >= 0; k -= 1) {
        const at = upTo(text.length)
        text = text.slice(0, at) + parts[upTo(parts.length)]! + text.slice(at + upTo(6))
      }
      const result = readBase(text)
      if (!result.ok) {
        expect(result.message).toMatch(/^[A-Z"].*\.$/)
        expect(result.line).toBeGreaterThan(0)
        expect(result.line).toBeLessThanOrEqual(text.split('\n').length)
        continue
      }
      try {
        const after = model(changeBase(text, [{ kind: 'view', index: 0, key: 'limit', value: 3 }]))
        expect(after.views[0]!.limit).toBe(3)
        expect({ ...after, views: after.views.slice(1) }).toEqual({ ...result.model, views: result.model.views.slice(1) })
        changed += 1
      } catch (error) {
        expect((error as Error).message).toContain('could not be changed safely')
      }
    }
    expect(changed).toBeGreaterThan(300)
  }, 60_000)
})

describe('newBase', () => {
  it('shows the notes of a folder', () => {
    expect(newBase('Projects')).toBe(`filters:
  and:
    - file.inFolder("Projects")
    - file.ext == "md"
views:
  - type: table
    name: Table
    order:
      - file.name
`)
  })

  it('takes a folder of any name, and none', () => {
    for (const folder of ['A: b', 'x "y" \\ z', "it's #1", 'é\t']) {
      expect(model(newBase(folder)).filters).toEqual({ and: [`file.inFolder(${JSON.stringify(folder)})`, 'file.ext == "md"'] })
    }
    expect(model(newBase()).filters).toEqual({ and: ['file.ext == "md"'] })
  })
})
