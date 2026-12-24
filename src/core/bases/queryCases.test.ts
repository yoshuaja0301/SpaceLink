/**
 * What the program for AIs has to show too, checked against the app.
 *
 * `query-cases.json` holds whole views and what a base knows of a note, and the
 * files in `crates/spacelink-bases/tests` hold answers for texts of bases and for
 * formulas made by chance. The program in Rust is tested with them. Here is
 * tested that they are still what the app gives; with `WRITE_ANSWERS=1` they are
 * written anew.
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { parse, parseDocument } from 'yaml'

import { makeNote, resolveFileTarget } from '../../state/store'
import type { Note, NotePath } from '../../types'
import { buildIndex } from '../graph'
import { toVaultFile } from '../vault/paths'
import { readBase } from './baseFile'
import conformance from './conformance.json'
import { compile, STEPS } from './evaluate'
import { runView, shownText, type QueryInput } from './query'
import { factsOf, queryInput } from './source'
import type { EvaluateContext, FileFacts, PropertyId, Value } from './types'
import { textOf } from './values'

const WRITES = process.env.WRITE_ANSWERS === '1'
const TESTS = 'crates/spacelink-bases/tests'

const read = (path: string): unknown => JSON.parse(readFileSync(path, 'utf8'))

/** JSON with as much on a line as fits. */
function neat(value: unknown, indent = ''): string {
  const line = JSON.stringify(value)
  if (value === null || typeof value !== 'object' || indent.length + line.length <= 120) return line
  const inside = `${indent}  `
  const list = Array.isArray(value)
  const parts = list
    ? value.map((item) => neat(item, inside))
    : Object.entries(value)
        .filter(([, item]) => item !== undefined)
        .map(([key, item]) => `${JSON.stringify(key)}: ${neat(item, inside)}`)
  return `${list ? '[' : '{'}\n${inside}${parts.join(`,\n${inside}`)}\n${indent}${list ? ']' : '}'}`
}

/** As JSON has it, so that what is not there and what is undefined are the same. */
const plain = (value: unknown): unknown => JSON.parse(JSON.stringify(value))

const two = (value: number): string => String(value).padStart(2, '0')

/** What JSON has no word for is a text. Half a character is what a program in Rust makes of it. */
const exactNumber = (value: number): unknown => (Number.isFinite(value) ? value + 0 : String(value))

/** A value as `conformance.json` writes it, or `exact`: to the millisecond, and with the order of names. */
function given(value: Value, exact = false): unknown {
  if (typeof value === 'number') return exact ? exactNumber(value) : value
  if (typeof value === 'string') return value.replace(/\p{Surrogate}/gu, '\ufffd')
  if (value === null || typeof value !== 'object') return value
  switch (value.t) {
    case 'date': {
      const { at, time } = value
      if (exact) return { date: at.getTime(), time }
      const day = `${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())}`
      return { date: time ? `${day}T${two(at.getHours())}:${two(at.getMinutes())}:${two(at.getSeconds())}` : day }
    }
    case 'duration':
      if (exact) return { duration: [exactNumber(value.months), exactNumber(value.ms)] }
      return { duration: { months: value.months, ms: value.ms } }
    case 'list':
      return value.items.map((item) => given(item, exact))
    case 'object': {
      const entries = Object.entries(value.entries).map(([name, item]) => [name, given(item, exact)] as const)
      return { object: exact ? entries : Object.fromEntries(entries) }
    }
    case 'link':
      return { link: value.target, display: value.display }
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

/* ------------------------------------------------------------------ *
 * Files
 * ------------------------------------------------------------------ */

interface FileCase {
  path: string
  size: number
  mtime: string
  ctime?: string
  tags: string[]
  links: string[]
  embeds: string[]
  properties: Record<string, unknown>
}

const stem = (path: string): string => path.slice(path.lastIndexOf('/') + 1).replace(/\.\w+$/, '')

function factsFrom({ ctime, mtime, ...file }: FileCase): FileFacts {
  return {
    ...file,
    name: file.path.slice(file.path.lastIndexOf('/') + 1),
    basename: stem(file.path),
    folder: file.path.slice(0, Math.max(0, file.path.lastIndexOf('/'))),
    ext: file.path.slice(file.path.lastIndexOf('.') + 1),
    mtime: new Date(mtime).getTime(),
    ctime: ctime === undefined ? null : new Date(ctime).getTime(),
  }
}

/** Files found by their path, then by their name: the vaults of all these examples are small. */
function vaultOf(files: readonly FileFacts[], self: string | undefined, now: string): QueryInput {
  const facts = (path: string): FileFacts | null => files.find((one) => one.path === path) ?? null
  return {
    files,
    self: self === undefined ? null : facts(self),
    now: new Date(now),
    facts,
    resolve: (target) => {
      const wanted = target.toLowerCase()
      const paths = files.map((one) => one.path)
      return (
        paths.find((path) => [path, path.replace(/\.md$/, '')].some((one) => one.toLowerCase() === wanted)) ??
        paths.find((path) => stem(path).toLowerCase() === wanted) ??
        null
      )
    },
    backlinks: (path) => files.filter((one) => one.links.includes(path)).map((one) => one.path),
  }
}

/* ------------------------------------------------------------------ *
 * query-cases.json
 * ------------------------------------------------------------------ */

interface ViewCase {
  name: string
  base: string[]
  view?: number
  this?: string
  /** What the app gets wrong today. `gives` is right, and written by hand. */
  fault?: string
  gives?: unknown
}

interface NoteCase {
  name: string
  path: string
  text: string[]
  read: { yaml: Record<string, unknown>; links: string[]; embeds: string[]; urls: string[] }
  facts?: unknown
}

interface Cases {
  now: string
  files: FileCase[]
  cases: ViewCase[]
  vault: string[]
  notes: NoteCase[]
  properties: { name: string; text: string; yaml: Record<string, unknown>; gives?: unknown }[]
}

const CASES = 'src/core/bases/query-cases.json'
const examples = read(CASES) as Cases

function shownBy({ base, view = 0, this: self }: ViewCase, files: readonly FileFacts[]): unknown {
  const answer = readBase(base.join('\n'))
  if (!answer.ok) return { cannotRead: answer.message, line: answer.line }
  const result = runView(answer.model, view, vaultOf(files, self, examples.now))
  const order = answer.model.views[view]?.order ?? []
  const summed = (summaries: Record<PropertyId, Value>): unknown =>
    Object.fromEntries(Object.entries(summaries).map(([id, value]) => [id, given(value)]))
  return plain({
    groups: result.groups.map(({ key, label, value, rows, summaries }) => ({
      key,
      label,
      value: given(value),
      rows: rows.map((row) => [row.path, ...order.map((id) => shownText(row, id))]),
      summaries: summed(summaries),
    })),
    total: result.total,
    shown: result.shown,
    summaries: summed(result.summaries),
    problems: result.problems,
  })
}

function knownOf({ path, text }: NoteCase): unknown {
  const notes = new Map<NotePath, Note>()
  for (const one of examples.vault) if (one.endsWith('.md')) notes.set(one, makeNote(one, '', 0))
  notes.set(path, makeNote(path, text.join('\n'), 0))
  const files = examples.vault.filter((one) => !one.endsWith('.md')).map((one) => toVaultFile(one, 1, 0))
  const index = buildIndex(notes)
  const { links, embeds, ctime } = queryInput({ notes, files, index, resolveFile: resolveFileTarget }, null).facts(path)!
  return { links, embeds, ctime: ctime === null ? null : given({ t: 'date', at: new Date(ctime), time: true }) }
}

function writtenIn({ path, text }: NoteCase): unknown {
  const { links, markdownLinks } = makeNote(path, text.join('\n'), 0).parsed
  return {
    yaml: parse(/^---\n([^]*?)\n---/.exec(text.join('\n'))?.[1] ?? '{}') as unknown,
    links: links.filter((link) => !link.embed).map((link) => link.target),
    embeds: links.filter((link) => link.embed).map((link) => link.target),
    urls: markdownLinks.filter((link) => link.internal).map((link) => link.url),
  }
}

describe('query-cases.json', () => {
  const files = examples.files.map(factsFrom)

  if (WRITES) {
    it('is written', () => {
      for (const one of examples.cases) if (!one.fault) one.gives = shownBy(one, files)
      for (const one of examples.notes) one.facts = knownOf(one)
      for (const one of examples.properties) {
        const note = makeNote('A.md', `---\n${one.text}\n---\n`, 0)
        one.gives = Object.entries(factsOf(note, buildIndex(new Map())).properties)
      }
      writeFileSync(CASES, `${neat(examples)}\n`)
    })
  }

  it('has enough of them', () => {
    expect(examples.cases.length).toBeGreaterThanOrEqual(35)
    expect(examples.properties.length).toBeGreaterThanOrEqual(20)
  })

  for (const one of examples.cases) {
    const test = one.fault ? it.fails : it
    test(one.name, () => expect(shownBy(one, files)).toEqual(one.gives))
  }

  it.each(examples.notes.map((one) => [one.name, one] as const))('%s', (_, one) => {
    expect(writtenIn(one)).toEqual(one.read)
    expect(knownOf(one)).toEqual(one.facts)
  })

  it.each(examples.properties.map((one) => [one.name, one] as const))('%s', (_, { text, yaml, gives }) => {
    expect(parse(text)).toEqual(yaml)
    const note = makeNote('A.md', `---\n${text}\n---\n`, 0)
    expect(Object.entries(note.parsed.frontmatter)).toEqual(gives)
  })
})

/* ------------------------------------------------------------------ *
 * The answers that only the program in Rust is tested with
 * ------------------------------------------------------------------ */

interface YamlCase {
  name: string
  text: string
  raw?: unknown
  base: unknown
}

/** With the order of the names. */
function inOrder(value: unknown): unknown {
  if (value === undefined) return null
  if (typeof value === 'number') return exactNumber(value)
  if (value === null || typeof value !== 'object') return value
  if (Array.isArray(value)) return value.map(inOrder)
  return { object: Object.entries(value).map(([name, item]) => [name, inOrder(item)]) }
}

function yamlAnswers({ name, text }: YamlCase): YamlCase {
  const answer = readBase(text)
  let base: unknown = answer
  if (answer.ok) {
    const { filters, formulas, properties, summaries, views } = answer.model
    const names = Object.entries(properties).filter(([, { displayName }]) => displayName !== undefined)
    base = inOrder({
      filters,
      formulas: Object.entries(formulas),
      names: names.map(([id, { displayName }]) => [id, displayName]),
      summaries: Object.entries(summaries),
      warnings: answer.warnings,
      views: views.map((view) => ({
        type: view.type,
        name: view.name,
        filters: view.filters,
        groupBy: view.groupBy,
        groupOrder: view.groupOrder,
        order: view.order,
        sort: view.sort,
        limit: view.limit,
        summaries: Object.entries(view.summaries),
        extra: Object.entries(view.extra),
      })),
    })
  }
  try {
    const document = parseDocument(text.replace(/^\ufeff/, ''), { prettyErrors: false, uniqueKeys: false, logLevel: 'error' })
    if (document.errors.length > 0) return { name, text, base }
    const raw = inOrder(document.toJS({ maxAliasCount: 100 }))
    return { name, text, raw, base }
  } catch {
    return { name, text, base }
  }
}

const byLine = (rows: readonly unknown[]): string => `[\n${rows.map((row) => JSON.stringify(row)).join(',\n')}\n]`

describe('the answers for texts of bases', () => {
  const path = `${TESTS}/yaml.json`
  const cases = read(path) as YamlCase[]
  if (WRITES) {
    it('are written', () => {
      cases.forEach((one, i) => (cases[i] = yamlAnswers(one)))
      writeFileSync(path, `${byLine(cases)}\n`)
    })
  }

  it.each(cases.map((one) => [one.name, one] as const))('%s', (name, one) => {
    // It stands in itself, which no JSON can say.
    if (name === 'an alias that stands in itself') return
    expect(plain(yamlAnswers(one))).toEqual(cases.find((other) => other.name === name))
  })
})

describe('the answers for formulas', () => {
  const before = process.env.TZ
  beforeAll(() => {
    vi.spyOn(Math, 'random').mockReturnValue(0.5)
  })
  afterAll(() => {
    if (before === undefined) delete process.env.TZ
    else process.env.TZ = before
    vi.restoreAllMocks()
  })

  /** The formula is the first of a row. On a computer in `zone`, wherever this one is. */
  function answered(rows: readonly unknown[][], properties: Record<string, unknown>, zone: string): unknown[] {
    process.env.TZ = zone
    const files = conformance.files.map((file) =>
      factsFrom(file.path === conformance.file ? { ...file, properties } : file),
    )
    const { files: _, ...vault } = vaultOf(files, conformance.this, conformance.now)
    const file = vault.facts(conformance.file)!
    return rows.map(([source]) => {
      const answer = compile(source as string)
      if (!answer.ok) return [source, { cannotRead: answer.message }]
      const context: EvaluateContext = { ...vault, file, formulas: {}, steps: { left: STEPS } }
      const value = answer.compiled.run(context)
      return [source, given(value, true), textOf(value).replace(/\p{Surrogate}/gu, '\ufffd')]
    })
  }

  it('made by chance are still right', () => {
    const path = `${TESTS}/formulas.json`
    const { properties, rows } = read(path) as { properties: Record<string, unknown>; rows: unknown[][] }
    const answers = answered(rows, properties, 'Europe/Berlin')
    if (WRITES) writeFileSync(path, `{"properties":${JSON.stringify(properties)},"rows":${byLine(answers)}}\n`)
    else expect(plain(answers)).toEqual(rows)
    expect(rows.length).toBeGreaterThanOrEqual(1_000)
  })

  it('about the days when clocks change are still right', () => {
    const path = `${TESTS}/zones.json`
    const zones = Object.entries(read(path) as Record<string, unknown[][]>)
    const answers = zones.map(([zone, rows]) => [zone, answered(rows, { at: '2026-03-29T01:30' }, zone)] as const)
    const text = answers.map(([zone, rows]) => `${JSON.stringify(zone)}:${byLine(rows)}`).join(',\n')
    if (WRITES) writeFileSync(path, `{${text}}\n`)
    else expect(plain(answers)).toEqual(zones)
    expect(zones.length).toBeGreaterThanOrEqual(4)
  })
})
