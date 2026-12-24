/// <reference types="node" />
/**
 * `cases.json` holds two programs together: this one, and the AI memory, which
 * changes canvases in Rust (`crates/spacelink-memory/src/canvas`). Each case is
 * a canvas, changes, and the bytes that must come out.
 *
 * Here the same changes are made with the app's own `ops.ts` and written by its
 * own `writeCanvas`. Only what the app does not decide is taken from the case:
 * the new ids, the places, and the words of a comment.
 *
 * Thousands of canvases more, made up here and changed over there:
 *
 *     mkdir /tmp/canvases; export SPACELINK_CANVASES=/tmp/canvases
 *     npx vitest run src/core/canvas/cases.test.ts     (writes asked.json)
 *     cargo test -p spacelink-memory canvas            (reads it, writes answered.json)
 *     npx vitest run src/core/canvas/cases.test.ts     (reads both)
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

import { readCanvas, writeCanvas } from './canvasFile'
import cases from './cases.json'
import { boxOf, isInside, middleOf, nodesById, touches } from './geometry'
import { addEdge, addNode, removeEdge, removeNodes, updateEdge, updateNodes } from './ops'
import { below, modelOf, pick, randomFrom, randomValue } from './testing'
import { kindOf, textIn } from './types'
import type { CanvasEdge, CanvasModel, CanvasNode } from './types'

type Change = Record<string, unknown>

/** The new card and the new arrow of each change. */
type Made = (string | null)[][]

interface Edit {
  about?: string
  canvas: string
  changes: unknown
  files?: string[]
  after?: string | null
  made?: Made
  news?: string
  refused?: string
}

/** Half a letter, which only an escape can write, cannot leave the other program. */
const wellFormed = (text: string): string => text.replace(/\p{Surrogate}/gu, '\uFFFD')

/** What a text is read as, in the way the other side says it too. */
function reading(text: string): unknown {
  const read = readCanvas(text)
  if (!read.ok) return { line: read.line ?? null, message: wellFormed(read.message) }
  const id = (item: CanvasNode | CanvasEdge): string => JSON.stringify(item.id)
  const said = (item: CanvasNode | CanvasEdge, key: string): string => wellFormed(textIn(item, key))
  return {
    cards: read.model.nodes.map((node) => {
      const { x, y, width, height } = boxOf(node)
      return [id(node), x + 0, y + 0, width, height, said(node, 'text')]
    }),
    arrows: read.model.edges.map((edge) => [id(edge), said(edge, 'label')]),
  }
}

const COLOURS = ['red', 'orange', 'yellow', 'green', 'cyan', 'purple']

/** As an AI writes a colour, and as the file has it. `none` takes it away. */
function colourIn(change: Change): Change {
  const word = said(change, 'color')
  if (!word) return {}
  const at = COLOURS.indexOf(word.toLowerCase())
  return { color: word.toLowerCase() === 'none' ? undefined : at === -1 ? word : String(at + 1) }
}

/** What was sent empty was not sent. */
function said(change: Change, key: string): string {
  const value = change[key] ?? ''
  const text = typeof value === 'string' ? value : JSON.stringify(value)
  return text.trim() === '' ? '' : key === 'text' ? text : text.trim()
}

function fileIn(change: Change, files: readonly string[]): Change {
  const what = said(change, 'file')
  const file = files.includes(what) ? what : files.find((path) => what.startsWith(`${path}#`))!
  return { file, subpath: what === file ? undefined : what.slice(file.length) }
}

/** What a change puts into a card, in the order of the file. */
function contentOf(change: Change, files: readonly string[]): Change {
  if (said(change, 'text')) return { text: said(change, 'text') }
  if (said(change, 'file')) return fileIn(change, files)
  if (said(change, 'url')) return { url: said(change, 'url') }
  return said(change, 'group') ? { label: said(change, 'group') } : {}
}

/** `id` without the quotes of JSON around it. */
const inner = (id: string): string => JSON.stringify(id).slice(1, -1)

/** What an id means: a name of these changes, a whole id, or the beginning of one. */
function found(given: string, model: CanvasModel, names: ReadonlyMap<string, string>, old: CanvasModel): string {
  const name = names.get(given)
  if (name !== undefined) return name
  const start = given.startsWith('"') ? given.slice(1, -1) : inner(given)
  const ids = [...model.nodes, ...model.edges].map(({ id }) => id)
  const was = new Set([...old.nodes, ...old.edges].map(({ id }) => id))
  return ids.find((id) => inner(id) === start) ?? ids.find((id) => was.has(id) && inner(id).startsWith(start))!
}

/** The changes made with the app's own means. */
function changedHere(one: Edit): CanvasModel {
  const old = modelOf(one.canvas)
  // A copy: what `modelOf` gives remembers the text it was read from.
  const after = structuredClone(modelOf(one.after!))
  const at = nodesById(after.nodes)
  const files = one.files ?? []
  const changes = (typeof one.changes === 'string' ? JSON.parse(one.changes) : one.changes) as Change[]
  const names = new Map<string, string>()
  let model = old

  const put = (id: string, type: string, more: Change): void => {
    // One that is taken out again in the same call has no place to be found.
    const { x, y, width, height } = at.get(id) ?? { x: 0, y: 0, width: 1, height: 1 }
    const has = Object.fromEntries(Object.entries(more).filter(([, value]) => value !== undefined))
    model = addNode(model, { id, type, x, y, width, height, ...has })
  }

  changes.forEach((change, nth) => {
    const [card, arrow] = one.made![nth]!
    const of = (key: string): string => found(said(change, key), model, names, old)
    if (change.do === 'add') {
      const content = contentOf(change, files)
      const type = 'text' in content ? 'text' : 'file' in content ? 'file' : 'url' in content ? 'link' : 'group'
      put(card!, type, { ...content, ...colourIn(change) })
      if (said(change, 'id')) names.set(said(change, 'id'), card!)
    } else if (change.do === 'connect') {
      if (!arrow) return
      const label = said(change, 'label')
      const ends = { fromNode: of('from'), toNode: of('to') }
      const colour = colourIn(change)
      model = addEdge(model, {
        id: arrow,
        ...ends,
        ...(label ? { label } : {}),
        ...(colour.color === undefined ? {} : colour),
      } as CanvasEdge)
    } else if (change.do === 'comment') {
      const about = of('id')
      if (card && arrow) {
        put(card, 'text', { text: at.get(card)?.text ?? '', color: '3' })
        model = addEdge(model, { id: arrow, fromNode: card, toNode: about, toEnd: 'none' })
      } else model = updateNodes(model, [about], { text: at.get(about)?.text ?? '' })
    } else {
      const id = of('id')
      const isCard = model.nodes.some((node) => node.id === id)
      if (change.do === 'remove') model = isCard ? removeNodes(model, [id]) : removeEdge(model, id)
      else if (isCard) model = updateNodes(model, [id], { ...contentOf(change, files), ...colourIn(change) })
      else {
        const label = change.label === undefined ? {} : { label: said(change, 'label') || undefined }
        model = updateEdge(model, id, { ...label, ...colourIn(change) })
      }
    }
  })
  const ids = model.nodes.map(({ id }) => id)
  return updateNodes(model, ids, ({ id }) => {
    const { x, y, width, height } = at.get(id)!
    return { x, y, width, height }
  })
}

/** What may be said of the places, whoever chose them. */
function checkPlaces(one: Edit): void {
  const [before, after] = [modelOf(one.canvas), modelOf(one.after!)]
  const changes = (typeof one.changes === 'string' ? JSON.parse(one.changes) : one.changes) as Change[]
  // What was asked to move may: those cards, and what is in a group.
  const mayMove = changes.some((change) => change.do === 'change' && (said(change, 'near') || said(change, 'in')))
  const [was, now] = [nodesById(before.nodes), nodesById(after.nodes)]
  if (!mayMove)
    for (const node of after.nodes) {
      const old = was.get(node.id)
      if (old) expect([node.x, node.y]).toEqual([old.x, old.y])
    }
  const isGroup = (node: CanvasNode): boolean => kindOf(node) === 'group'
  const cards = after.nodes.filter((node) => !isGroup(node))
  for (const [nth, [id]] of (one.made ?? []).entries()) {
    const node = id ? now.get(id) : undefined
    if (!node) continue
    if (!mayMove) expect([node.x % 20, node.y % 20].map(Math.abs)).toEqual([0, 0])
    // An answer makes its card higher, and what is below stays where it is.
    const grew = changes.some((change) => change.do === 'comment')
    if (!mayMove && !grew && !isGroup(node))
      for (const other of cards) if (other !== node) expect(touches(boxOf(node), boxOf(other))).toBe(false)
    const into = changes[nth]!.do === 'add' && said(changes[nth]!, 'in')
    if (!into || mayMove) continue
    const holds = after.nodes.some((group) => isGroup(group) && isInside(middleOf(boxOf(node)), boxOf(group)))
    const gone = changes.some((change) => change.do === 'remove')
    expect(holds || gone).toBe(true)
  }
}

function check(one: Edit): void {
  if (one.after === null || one.after === undefined) return
  expect(writeCanvas(changedHere(one), one.canvas)).toBe(one.after)
  checkPlaces(one)
}

describe('the cases both programs share', () => {
  it.each(cases.read.map(({ text, ...is }) => [text.slice(0, 60), text, is] as const))('reads %j', (_, text, is) => {
    expect(reading(text)).toEqual(is)
  })

  it.each((cases.edit as Edit[]).map((one) => [one.about, one] as const))('changes: %s', (_, one) => {
    expect(one.after === undefined).toBe(one.refused !== undefined)
    check(one)
  })
})

/** JSON as other programs write it: spaces and lines anywhere, keys twice, letters as escapes. */
function written(random: () => number, value: unknown, spaces: readonly string[]): string {
  const space = (): string => pick(random, spaces)
  const within = (open: string, parts: string[], close: string): string =>
    `${open}${parts.length > 0 ? parts.map((part) => `${space()}${part}${space()}`).join(',') : space()}${close}`
  const word = (text: string): string => {
    const raw = JSON.stringify(text)
    if (below(random, 6) > 0 || !/^"[a-z]/.test(raw)) return raw
    return `"\\u00${raw.charCodeAt(1).toString(16)}${raw.slice(2)}`
  }
  if (typeof value === 'string') return word(value)
  if (Array.isArray(value))
    return within(
      '[',
      value.map((one) => written(random, one, spaces)),
      ']',
    )
  if (typeof value !== 'object' || value === null)
    return value === 100 ? pick(random, ['100', '1e2', '100.0', '1E+2']) : JSON.stringify(value)
  const members = Object.entries(value).flatMap(([key, one]) => {
    const member = `${word(key)}${space()}:${space()}${written(random, one, spaces)}`
    // The first of two does not count, whatever it says.
    return key !== 'id' && below(random, 40) === 0 ? [`${word(key)}:"first"`, member] : [member]
  })
  return within('{', members, '}')
}

const IDS = ['a', 'ab', 'abcd', 'abcde', 'card1', 'card10', '__proto__', 'a "b" \\', 'ä𝄞\n', '\ud800', ' x ', '7']
const WORDS = [
  '',
  'word',
  '# Plan\n\n- one\r\n- two',
  'a "b" \\ \t',
  '漢字 🙂',
  '> [!comment] Rina\n> Food?',
  '</script>\u2028',
]
const FILES = ['Work/Budget.md', 'Work/C# notes.pdf', 'Hall.png']

function randomCanvas(random: () => number): CanvasModel {
  const ids = IDS.filter(() => below(random, 3) === 0)
  while (ids.length < 3 + below(random, 8)) ids.push(below(random, 2 ** 31).toString(16).padStart(16, '0'))
  const number = (most: number): number => pick(random, [below(random, most) - most / 4, 100, below(random, most) / 2])
  const cut = below(random, ids.length + 1)
  const foreign = (): Change =>
    below(random, 3) === 0 ? { [pick(random, ['2', 'zz', 'styleAttributes', '__proto__x'])]: randomValue(random) } : {}
  const nodes = ids.slice(0, cut).map((id) => {
    const type = pick(random, ['text', 'text', 'file', 'link', 'group', 'group', 'sticker'])
    const size = type === 'group' ? 1500 : 400
    const contents: Record<string, Change> = {
      text: { text: pick(random, WORDS) },
      file: { file: pick(random, FILES) },
      link: { url: 'https://example.com/' },
    }
    const own = contents[type] ?? {}
    const colour = below(random, 3) === 0 ? { color: pick(random, ['1', '#Ab3', 4, 'red;x']) } : {}
    const place = { x: number(2000), y: number(2000), width: Math.abs(number(size)), height: Math.abs(number(size)) }
    const node = { ...foreign(), id, type, ...place, ...own, ...colour, ...foreign() }
    const entries = Object.entries(node)
    return Object.fromEntries(below(random, 3) === 0 ? entries.reverse() : entries) as CanvasNode
  })
  const edges = ids.slice(cut).map((id) => {
    const end = (): string => (nodes.length > 0 && below(random, 8) > 0 ? pick(random, nodes).id : 'nowhere')
    const label = below(random, 2) === 0 ? { label: pick(random, WORDS) } : {}
    return { ...foreign(), id, fromNode: end(), toNode: end(), ...label, ...foreign() } as CanvasEdge
  })
  return { nodes, edges }
}

function randomChanges(random: () => number, { nodes, edges }: CanvasModel): Change[] {
  const names: string[] = []
  const given = (id: string): string => JSON.stringify(id)
  const some = (from: readonly { id: string }[]): string => {
    if (names.length > 0 && below(random, 3) === 0) return pick(random, names)
    return from.length > 0 ? given(pick(random, from).id) : 'none'
  }
  const groups = nodes.filter((node) => kindOf(node) === 'group')
  const colour = (): Change =>
    below(random, 3) === 0 ? { color: pick(random, ['Red', 'purple', 'none', '#123456', '3', '']) } : {}
  const place = (): Change =>
    pick(random, [{}, {}, { near: some(nodes) }, groups.length > 0 ? { in: given(pick(random, groups).id) } : {}])
  const content = (type: string): Change =>
    ({
      text: { text: pick(random, WORDS) || 'x' },
      file: { file: pick(random, [...FILES, 'Work/Budget.md#Risks', 'Work/C# notes.pdf#page=2']) },
      link: { url: 'https://example.org/a?b=c' },
      group: { group: pick(random, ['Frame', 'a "b"\n']) },
    })[type] ?? {}
  return Array.from({ length: 1 + below(random, 6) }, (_, nth): Change => {
    const what = below(random, 10)
    if (what < 4) {
      const name = `n${nth}`
      const kind = pick(random, ['text', 'file', 'link', 'group'])
      const change = { do: 'add', id: name, ...content(kind), ...colour(), ...place() }
      names.push(name)
      return change
    }
    if (what < 6) {
      const label = below(random, 2) === 0 ? { label: pick(random, WORDS) } : {}
      return { do: 'connect', from: some(nodes), to: some(nodes), ...label, ...colour() }
    }
    if (what === 6) return { do: 'comment', id: some(nodes), text: pick(random, WORDS) || 'x' }
    if (what === 7) return { do: 'remove', id: some(below(random, 2) === 0 ? nodes : edges) }
    if (edges.length > 0 && what === 8)
      return { do: 'change', id: given(pick(random, edges).id), label: pick(random, WORDS), ...colour() }
    const node = nodes.length > 0 ? pick(random, nodes) : undefined
    if (!node) return { do: 'add', text: 'x' }
    return { do: 'change', id: given(node.id), ...content(kindOf(node)), ...colour(), ...place() }
  })
}

const SPACES = [[''], ['', ' '], ['\n\t', ''], ['\r\n  ', ' ', ''], ['\n', '\n    ', '\t']]

/** `text` with a small harm done to it. */
function damaged(random: () => number, text: string): string {
  const at = below(random, text.length)
  const sign = pick(random, ['', '"', '{', '}', '[', ']', ',', ':', '\\', '0', '-', '.', 'e', '\n', '\u0001', 'null'])
  if (below(random, 4) === 0) return text.slice(0, at)
  return text.slice(0, at) + sign + text.slice(at + below(random, 3))
}

const folder = process.env.SPACELINK_CANVASES

describe.runIf(folder)('canvases made up here and changed by the other program', () => {
  it('come out the same', { timeout: 600_000 }, () => {
    const answered = `${folder}/answered.json`
    if (!existsSync(answered)) {
      const random = randomFrom(Number(process.env.SPACELINK_SEED ?? 1))
      const read: unknown[] = []
      const edit: Edit[] = []
      for (let nth = 0; nth < 6000; nth += 1) {
        const canvas = randomCanvas(random)
        const top = Object.entries({ ...canvas, view: randomValue(random) }).filter(() => below(random, 8) > 0)
        if (below(random, 2) === 0) top.reverse()
        const spaces = pick(random, SPACES)
        let text = written(random, Object.fromEntries(top), spaces)
        text = pick(random, ['', '', '\uFEFF', '\n']) + text + pick(random, ['', '\n'])
        // Never half a letter: the other side could not read the file at all.
        const harmed = wellFormed(damaged(random, text))
        read.push({ text, is: reading(text) }, { text: harmed, is: reading(harmed) })
        edit.push({ canvas: text, changes: randomChanges(random, modelOf(text)), files: FILES })
      }
      writeFileSync(`${folder}/asked.json`, JSON.stringify({ read, edit }))
      return
    }
    const asked = JSON.parse(readFileSync(`${folder}/asked.json`, 'utf8')) as { edit: Edit[] }
    const done = JSON.parse(readFileSync(answered, 'utf8')) as Partial<Edit>[]
    let made = 0
    asked.edit.forEach((one, nth) => {
      const answer = { ...one, ...done[nth] }
      if (answer.after) made += 1
      try {
        check(answer)
      } catch (error) {
        throw new Error(`Canvas ${nth}: ${JSON.stringify(answer)}`, { cause: error })
      }
    })
    // Enough of them have to say something.
    expect(made).toBeGreaterThan(asked.edit.length / 3)
  })
})
