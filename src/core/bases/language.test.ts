import { describe, expect, it } from 'vitest'

import conformance from './conformance.json'
import { compile, compileFormulas, propertyValue, STEPS } from './evaluate'
import type { Compiled, EvaluateContext, FileFacts, Value } from './types'
import { compareValues, emptyEntries, isEmpty, isTruthy, readDate, readDuration, sameValue, textOf, valueOf } from './values'

const stem = (path: string): string => path.slice(path.lastIndexOf('/') + 1).replace(/\.\w+$/, '')

/** The files that conformance.json tells of. */
const FILES = new Map<string, FileFacts>(
  conformance.files.map((file) => [
    file.path,
    {
      ...file,
      name: file.path.slice(file.path.lastIndexOf('/') + 1),
      basename: stem(file.path),
      folder: file.path.slice(0, Math.max(0, file.path.lastIndexOf('/'))),
      ext: file.path.slice(file.path.lastIndexOf('.') + 1),
      mtime: new Date(file.mtime).getTime(),
      ctime: null,
    },
  ]),
)

function contextWith(properties: Record<string, unknown> = {}, more: Partial<EvaluateContext> = {}): EvaluateContext {
  const file = { ...FILES.get(conformance.file)!, properties }
  const facts = (path: string): FileFacts | null => (path === file.path ? file : (FILES.get(path) ?? null))
  return {
    file,
    self: FILES.get(conformance.this)!,
    formulas: {},
    facts,
    resolve: (target) => {
      const wanted = target.toLowerCase()
      const all = [...FILES.keys()]
      return (
        all.find((path) => [path, path.replace(/\.md$/, '')].some((one) => one.toLowerCase() === wanted)) ??
        all.find((path) => stem(path).toLowerCase() === wanted) ??
        null
      )
    },
    backlinks: (path) => [...FILES.values()].filter((one) => one.links.includes(path)).map((one) => one.path),
    now: new Date(conformance.now),
    steps: { left: STEPS },
    ...more,
  }
}

function run(source: string, properties?: Record<string, unknown>, more?: Partial<EvaluateContext>): Value {
  const result = compile(source)
  if (!result.ok) throw new Error(result.message)
  return result.compiled.run(contextWith(properties, more))
}

const two = (value: number): string => String(value).padStart(2, '0')

/** A value as `gives` writes it. */
function given(value: Value): unknown {
  if (value === null || typeof value !== 'object') return value
  switch (value.t) {
    case 'date': {
      const { at, time } = value
      const day = `${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())}`
      return { date: time ? `${day}T${two(at.getHours())}:${two(at.getMinutes())}:${two(at.getSeconds())}` : day }
    }
    case 'duration':
      return { duration: { months: value.months, ms: value.ms } }
    case 'list':
      return value.items.map(given)
    case 'object':
      return { object: Object.fromEntries(Object.entries(value.entries).map(([key, item]) => [key, given(item)])) }
    case 'link':
      return value.display === undefined ? { link: value.target } : { link: value.target, display: value.display }
    case 'file':
      return { file: value.path }
    case 'regexp':
      return { regexp: value.source, flags: value.flags }
    case 'image':
      return { image: value.source }
    case 'icon':
      return { icon: value.name }
    case 'html':
      return { html: value.html }
    case 'error':
      return { error: value.message }
  }
}

interface Case {
  expression: string
  properties?: Record<string, unknown>
  now?: string
  gives: unknown
}

describe('conformance.json', () => {
  const cases = conformance.cases as Case[]

  it('has enough of them', () => {
    expect(cases.length).toBeGreaterThanOrEqual(250)
  })

  it.each(cases.map((one) => [one.expression, one] as const))('%s', (expression, { properties, now, gives }) => {
    const result = compile(expression)
    if (!result.ok) return expect({ cannotRead: result.message }).toEqual(gives)
    const context = contextWith(properties, now ? { now: new Date(now) } : {})
    expect(given(result.compiled.run(context))).toEqual(gives)
  })
})

describe('compileFormulas', () => {
  const cell = (formulas: Record<string, string>, name: string, properties?: Record<string, unknown>): Value =>
    propertyValue(`formula.${name}`, contextWith(properties, { formulas: compileFormulas(formulas).compiled }))

  it('lets one formula use another', () => {
    const formulas = { ppu: 'price / pages', shown: 'formula.ppu.toFixed(2) + " each"', again: 'formula["shown"].length' }
    expect(cell(formulas, 'shown', { price: 10, pages: 4 })).toBe('2.50 each')
    expect(cell(formulas, 'again', { price: 10, pages: 4 })).toBe(9)
  })

  it('finds the circles, and who only leads into one', () => {
    const { compiled, problems } = compileFormulas({
      a: 'formula.b + 1',
      b: '[1].map(formula["a"])',
      self: 'if(true, 1, formula.self)',
      outside: 'formula.a',
      fine: '1',
    })
    expect({ ...problems }).toEqual({
      a: 'The formula goes round in a circle: a, b, a.',
      b: 'The formula goes round in a circle: b, a, b.',
      self: 'The formula goes round in a circle: self, self.',
    })
    const context = contextWith({}, { formulas: compiled })
    expect(compiled.a!.run(context)).toEqual({ t: 'error', message: 'The formula goes round in a circle: a, b, a.' })
    expect(compiled.outside!.run(context)).toEqual({ t: 'error', message: 'The formula goes round in a circle: a, b, a.' })
    expect(compiled.fine!.run(context)).toBe(1)
  })

  it('shows what is wrong with a formula in its cells, and in those of others', () => {
    expect(cell({ a: 'foo(1)', b: 'formula.a + 1' }, 'b')).toEqual({ t: 'error', message: 'Unknown function "foo".' })
    expect(cell({ a: 'formula.c' }, 'a')).toEqual({ t: 'error', message: 'There is no formula "c".' })
    expect(cell({ a: 'formula.constructor' }, 'a')).toEqual({ t: 'error', message: 'There is no formula "constructor".' })
    expect(cell({ constructor: '1', ['__proto__']: '2' }, 'constructor')).toBe(1)
  })

  it('works a formula out once for a cell, however often it is asked for', () => {
    const formulas: Record<string, string> = { f0: 'random()' }
    // Without that, 2 to the 40th times.
    for (let i = 1; i <= 40; i += 1) formulas[`f${i}`] = `(formula.f${i - 1} + formula.f${i - 1}) / 2`
    expect(cell(formulas, 'f40')).toBeTypeOf('number')
  })
})

describe('propertyValue', () => {
  it('reads all three kinds, and nothing from what it does not know', () => {
    const { compiled } = compileFormulas({ twice: 'n * 2' })
    const context = contextWith({ n: 4, 'a.b': 'c' }, { formulas: compiled })
    expect(propertyValue('note.n', context)).toBe(4)
    expect(propertyValue('note.a.b', context)).toBe('c')
    expect(propertyValue('note.constructor', context)).toBeNull()
    expect(propertyValue('file.name', context)).toBe('Dune.md')
    expect(propertyValue('file.constructor', context)).toBeNull()
    expect(propertyValue('formula.twice', context)).toBe(8)
    expect(propertyValue('formula.none', context)).toEqual({ t: 'error', message: 'There is no formula "none".' })
  })
})

describe('values of a summary', () => {
  it('are `values`, and a property of that name anywhere else', () => {
    const values: Value = { t: 'list', items: [1, 2, 4] }
    expect(run('values.mean().round(3)', {}, { values })).toBe(2.333)
    expect(run('values', { values: 'mine' })).toBe('mine')
  })
})

describe('formulas made to do harm', () => {
  const many = (count: number, part: string, between = ''): string => Array.from({ length: count }, () => part).join(between)
  const long = `"${'x'.repeat(9_000)}"`

  it.each([
    ['nested maps', '[1,1,1,1,1,1,1,1,1,1].map([1,1,1,1,1,1,1,1,1,1].map([1,1,1,1,1,1,1,1,1,1].map([1,1,1,1,1,1,1,1,1,1].map([1,1,1,1,1,1,1,1,1,1].map(1)))))'],
    ['a list that doubles', '[1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1].reduce(acc + acc, [1])'],
    ['a text that doubles', '[1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1].reduce(acc + acc, "xxxx")'],
    ['a long repeat', '"xxxxxxxxxxxxxxxxxxxx".repeat(10000)'],
    ['a repeat of a repeat', `"x"${many(8, '.repeat(9)')}`],
    ['a replacement that grows', '"a".repeat(10000).replace(/a/g, "a".repeat(10000))'],
    ['the same without a pattern', '"a".repeat(10000).replace("a", "a".repeat(10000))'],
    ['a join that grows', '"a".repeat(10000).split("").join("b".repeat(10000))'],
    ['a slow pattern', '"a".repeat(10000).replace(/a*a*a*a*b/g, "")'],
    ['a pattern on every letter', '"a".repeat(5000).split("").map(/a.*b/.matches("a".repeat(5000)))'],
    ['much sorting', '"b,a,".repeat(2500).split(",").map(value + "x".repeat(5000)).sort()'],
    ['much comparing', '"a".repeat(9999).split("").map([value, index]).unique()'],
    ['lists full of lists', `"a".repeat(5000).split("").map("a".repeat(5000).split(""))`],
    ['a tag for each word', `file.hasTag(${many(1500, '"a"', ',')})`],
  ])('%s', (_, source) => {
    const started = performance.now()
    const value = run(source)
    expect(performance.now() - started).toBeLessThan(1_500)
    if (isTruthy(value)) expect(textOf(value).length).toBeLessThanOrEqual(100_001)
    else if (value !== null && typeof value === 'object') {
      expect(value).toEqual({ t: 'error', message: expect.stringMatching(/too long/) as string })
    }
  })

  it.each([
    [`${'('.repeat(5_000)}1`, 'This formula has too many brackets inside each other.'],
    ['!'.repeat(10_000), 'This formula has too many brackets inside each other.'],
    [`${'-'.repeat(9_000)}1`, 'This formula has too many brackets inside each other.'],
    [`${'['.repeat(65)}`, 'This formula has too many brackets inside each other.'],
    [many(70, 'if(1,') + '1', 'This formula has too many brackets inside each other.'],
    ['x'.repeat(10_001), 'This formula is too long. It may have up to 10,000 characters.'],
  ])('is not read: %.20s', (source, message) => {
    expect(compile(source)).toEqual({ ok: false, message })
  })

  it('reads and runs a very long row', () => {
    expect(run(many(5_000, '1', '+'))).toBe(5_000)
    expect(run(`x${many(1_200, '.lower()')}`, { x: 'A' })).toBe('a')
    expect(run(many(2_400, 'x', '&&'), { x: 1 })).toBe(1)
    expect(run('['.repeat(60) + '1' + ']'.repeat(60))).not.toBeNull()
  })

  it('stops formulas that ask for each other very deep, and values in values', () => {
    const formulas: Record<string, string> = { f0: '1' }
    for (let i = 1; i < 200; i += 1) formulas[`f${i}`] = `${'['.repeat(50)}formula.f${i - 1}${']'.repeat(50)}`
    const { compiled } = compileFormulas(formulas)
    const value = compiled.f199!.run(contextWith({}, { formulas: compiled }))
    expect(textOf(value).length).toBeLessThan(200)
    const deep = run(`"${'a'.repeat(3_000)}".split("").reduce([acc], 1)`)
    expect(textOf(deep)).toBe('…')
    expect(sameValue(deep, deep, contextWith())).toBe(true)
    expect(sameValue(deep, run(`"${'a'.repeat(3_000)}".split("").reduce([acc], 1)`), contextWith())).toBe(false)
  })

  it('reaches nothing outside its tables', () => {
    const secrets = ['window', 'globalThis', 'process', 'fetch', 'document', 'eval', 'Function', 'arguments', 'self']
    for (const name of secrets) {
      expect(run(name)).toBeNull()
      expect(run(`this.${name}`)).toBeNull()
      expect(compile(`${name}("1")`)).toEqual({ ok: false, message: `Unknown function "${name}".` })
    }
    for (const name of ['__proto__', 'constructor', 'prototype', 'valueOf', 'hasOwnProperty', '__defineGetter__']) {
      for (const before of ['""', '1', '[]', 'geo', 'note', 'x']) {
        expect(run(`${before}.${name}`.replace(/^1/, '(1)'), { geo: {} })).toBeNull()
        expect(run(`(${before})["${name}"]`, { geo: {} })).toBeNull()
      }
      expect(compile(`"".${name}()`)).toEqual({ ok: false, message: `Unknown function "${name}".` })
      expect(run(`file.${name}`)).toMatchObject({ t: 'error' })
      expect(run(`now().${name}`)).toMatchObject({ t: 'error' })
      expect(run(`duration("1d").${name}`)).toMatchObject({ t: 'error' })
    }
    run('[1].map(value.length)', JSON.parse('{"__proto__":{"polluted":1}}') as Record<string, unknown>)
    expect(({} as Record<string, unknown>).polluted).toBeUndefined()
    expect(long.length).toBeGreaterThan(9_000)
  })

  it('answers thousands of formulas made by chance with a value or a sentence', () => {
    let seed = 3
    const upTo = (count: number): number => {
      seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648
      return Math.floor((seed / 2_147_483_648) * count)
    }
    // Whole formulas cut into pieces and put together again.
    const pieces = conformance.cases.flatMap(({ expression }) => expression.match(/"[^"]*"|\w+|\s+|[^\w\s]/g) ?? [])
    const whole = conformance.cases.map(({ expression }) => expression)
    const properties = { price: 2, tags: ['a'], due: '2026-01-20', geo: { a: 1 }, author: '[[Frank Herbert]]' }
    const errors = new Set<string>()
    let read = 0
    for (let i = 0; i < 20_000; i += 1) {
      const one = whole[upTo(whole.length)]!
      const source = [
        () => Array.from({ length: 1 + upTo(8) }, () => pieces[upTo(pieces.length)]).join(''),
        () => one.slice(0, upTo(one.length)) + pieces[upTo(pieces.length)] + one.slice(upTo(one.length)),
        () => `(${one})${['+', '-', '*', '==', '<', '&&', '%'][upTo(7)]}(${whole[upTo(whole.length)]})`,
        () => `(${one}).${['length', 'toString()', 'sort()', 'contains(1)', 'map(value)', 'year', 'isEmpty()'][upTo(7)]}`,
      ][upTo(4)]!()
      const result = compile(source)
      if (!result.ok) {
        errors.add(result.message)
        continue
      }
      read += 1
      const value = result.compiled.run(contextWith(properties))
      expect(textOf(value)).toBeTypeOf('string')
      if (value !== null && typeof value === 'object' && value.t === 'error') errors.add(value.message)
    }
    expect(read).toBeGreaterThan(5_000)
    // Nothing of the machinery comes through.
    for (const message of errors) expect(message).not.toMatch(/undefined|\[object|is not a function|Cannot read|NaN|Invalid/)
  })

  it('counts a cell for itself', () => {
    const slow = run('"a".repeat(9999).split("").map(value + value + value + value)')
    expect(slow).toEqual({ t: 'error', message: 'This formula takes too long.' })
  })
})

describe('values', () => {
  it('are shown the same everywhere', () => {
    expect(textOf(null)).toBe('')
    expect(textOf(0)).toBe('0')
    expect(textOf(false)).toBe('false')
    expect(textOf(valueOf(['a', 2, null, ['b']]))).toBe('a, 2, , b')
    expect(textOf(valueOf({ lat: 1.5, names: ['x'] }))).toBe('lat: 1.5, names: x')
    expect(textOf(valueOf('2026-01-02'))).toBe('2026-01-02')
    expect(textOf(valueOf('2026-01-02T09:45'))).toBe('2026-01-02 09:45')
    expect(textOf(valueOf('2026-01-02 09:45:07'))).toBe('2026-01-02 09:45:07')
    expect(textOf(valueOf('[[A/B|shown]]'))).toBe('shown')
    expect(textOf({ t: 'file', path: 'A/Dune.md' })).toBe('Dune')
    expect(textOf({ t: 'file', path: 'A/x.png' })).toBe('x.png')
    expect(textOf({ t: 'error', message: 'x' })).toBe('Error')
    expect(textOf('x'.repeat(100_010))).toBe(`${'x'.repeat(100_000)}…`)
  })

  it('reads a time with its zone', () => {
    expect(readDate('2026-12-23T18:05:00Z')!.at.toISOString()).toBe('2026-12-23T18:05:00.000Z')
    expect(readDate('2026-12-23T18:05:00.25+07:00')!.at.toISOString()).toBe('2026-12-23T11:05:00.250Z')
    expect(readDate('2026-12-23T18:05-0330')!.at.toISOString()).toBe('2026-12-23T21:35:00.000Z')
    expect(readDate('0026-01-02')!.at.getFullYear()).toBe(26)
    for (const text of ['2026-13-01', '2026-01-32', '2026-01-02T24:00', '2026-01-02T10:60', '2026-1-2', ' 2026-01-02', '2026-01']) {
      expect([text, readDate(text)]).toEqual([text, null])
    }
  })

  it('writes a duration as it can be read again', () => {
    for (const text of ['1 year 2 months', '3 days', '-3 days', '1 month -2 days', '-1 month +2 days 3 hours', '5 minutes 1 second', '0.25 seconds']) {
      expect(textOf(readDuration(text)!)).toBe(text)
    }
    expect(textOf({ t: 'duration', ms: 0, months: 1.5 })).toBe('1 month 15 days 5 hours 14 minutes 33 seconds')
  })

  it('tells nothing from false', () => {
    expect([null, '', valueOf([]), valueOf({})].map(isEmpty)).toEqual([true, true, true, true])
    expect([0, false, ' ', valueOf([null])].map(isEmpty)).toEqual([false, false, false, false])
    expect([0, false, null, ''].map(isTruthy)).toEqual([false, false, false, false])
  })

  it('puts numbers first, then dates, texts and the rest, and nothing last', () => {
    const values = [null, true, 'b10', valueOf('2026-01-02'), 'B2', 3, '', valueOf('2025-01-02'), 1, valueOf('[[a]]'), 'é', 'f']
    expect(values.sort(compareValues).map(textOf)).toEqual(['1', '3', '2025-01-02', '2026-01-02', 'a', 'B2', 'b10', 'é', 'f', 'true', '', ''])
  })

  it('does not follow the prototype of a property', () => {
    const value = valueOf(JSON.parse('{"__proto__":1,"constructor":2}'))
    expect(textOf(value)).toBe('__proto__: 1, constructor: 2')
    expect(Object.getPrototypeOf(emptyEntries())).toBeNull()
  })
})

/* Node takes the zone from TZ at any time. In these two nights a clock is changed. */
describe('dates where the clocks change', () => {
  const zoned = (zone: string, test: () => void): void => {
    const before = process.env.TZ
    process.env.TZ = zone
    try {
      test()
    } finally {
      if (before === undefined) delete process.env.TZ
      else process.env.TZ = before
    }
  }

  it.each(['Europe/Berlin', 'America/New_York', 'Australia/Lord_Howe', 'Africa/Cairo', 'Asia/Jakarta'])('in %s', (zone) => {
    zoned(zone, () => {
      const properties = { a: '2026-01-15', b: '2026-07-15' }
      expect(given(run('a + "181d"', properties))).toEqual({ date: '2026-07-15' })
      expect(run('(b - a).days', properties)).toBe(181)
      expect(run('a + (b - a) == b', properties)).toBe(true)
      for (let day = 0; day < 366; day += 1) {
        const next = given(run(`a + "${day}d"`, properties)) as { date: string }
        expect(next.date).toHaveLength(10)
        expect(run('(a + (d - a)) == d', { ...properties, d: next.date })).toBe(true)
      }
      const compiled: Record<string, Compiled> = {}
      expect(run('(now() + "1 day" - now()).hours', {}, { formulas: compiled, now: new Date('2026-03-28T12:00:00') })).toBe(24)
    })
  })

  it('really has another zone', () => {
    zoned('Asia/Jakarta', () => expect(new Date(2026, 0, 1).getTimezoneOffset()).toBe(-420))
  })
})
