/**
 * Every link that led to a note leads to the same note after any round of
 * moves, in the notes, in the properties of the tasks and in the cards of the
 * canvases. Proved with vaults full of namesakes, for that is where it can go wrong.
 */
import { beforeEach, describe, expect, it } from 'vitest'

import { linksInText } from '../core/canvas/links'
import { knownBefore, relinker } from '../core/canvas/relink'
import type { Move } from '../core/canvas/relink'
import { card } from '../core/canvas/testing'
import { resolveLinkTarget } from '../core/graph/index'
import { accessBy } from '../core/vault/access'
import { createMemoryVault } from '../core/vault/memoryVault'
import type { Note, NotePath } from '../types'
import { basename, rewriteFileLinks, makeNote, resolveFileTarget, useAppStore, whenMoved } from './store'

const store = () => useAppStore.getState()
const open = (files: Record<NotePath, string>) => store().openVault(createMemoryVault({ ...files }, { name: 'Moves' }))
const text = (path: NotePath): string => store().notes.get(path)!.content

beforeEach(() => {
  localStorage.clear()
  useAppStore.setState({ toasts: [] })
})

describe('a link to a note that is moved', () => {
  it('says `.md` where only that finds a note at the top, and not its namesake next door', async () => {
    await open({ 'F/Work.md': 'x', 'F/Plan.md': 'x', 'F/Hub.md': '[[Work#Today|now]] ![[F/Work]] [[Work.md]]', 'Hub.md': '[[Work]]' })
    expect(await store().renameNote('F/Work.md', 'Plan.md')).toBe(true)
    expect(text('F/Hub.md')).toBe('[[Plan.md#Today|now]] ![[Plan.md]] [[Plan.md]]')
    expect(text('Hub.md')).toBe('[[Plan]]')
  })

  it('and so does a task that needs it', async () => {
    await open({
      'F/Work.md': 'x',
      'F/Plan.md': 'x',
      'F/Do.md': '---\ntype: task\nneeds: ["[[Work]]"]\npart_of: "[[F/Work]]"\n---\n# Do\n',
    })
    await store().renameNote('F/Work.md', 'Plan.md')
    expect(text('F/Do.md')).toContain('needs: ["[[Plan.md]]"]\npart_of: "[[Plan.md]]"')
  })
})

describe('a picture in a note that is moved', () => {
  it('stays the one it was, where the other folder has one of that name', async () => {
    await open({
      'A/Note.md': '![[x.png|200]] ![[img/y.png]] [[only.pdf]] [[Gone.png]]',
      ...{ 'A/x.png': '1', 'B/x.png': '2', 'A/img/y.png': '1', 'B/img/y.png': '2', 'A/only.pdf': '1' },
    })
    await store().renameNote('A/Note.md', 'B/Note.md')
    expect(text('B/Note.md')).toBe('![[A/x.png|200]] ![[A/img/y.png]] [[only.pdf]] [[Gone.png]]')
    await store().renameNote('B/Note.md', 'A/Note.md')
    expect(text('A/Note.md')).toBe('![[A/x.png|200]] ![[A/img/y.png]] [[only.pdf]] [[Gone.png]]')
  })
})

describe('a link in a table', () => {
  it('follows as every other does, and the table stays one', async () => {
    const table = (note: string, file: string): string => `| a | b |\n| --- | --- |\n| [[${note}\\|x]] [[${note}#Part\\|y]] | ![[${file}\\|100]] |`
    await open({ 'A/Work.md': 'x', 'Hub.md': table('Work', 'p.png'), 'p.png': '1' })
    expect(store().index.unresolved.size).toBe(0)
    await store().renameNote('A/Work.md', 'A/Plan.md')
    await store().renameFile('p.png', 'q.png')
    expect(text('Hub.md')).toBe(table('Plan', 'q.png'))
  })
})

describe('a link to another note, whose name a moved one takes', () => {
  it('goes on leading to the note it meant', async () => {
    await open({
      'Far/Away/Plan.md': '# The one that is meant',
      'Old.md': 'x',
      'Hub.md': '[[Plan]] and [[Plan#Part|the plan]], [[Old]], [[Far/Away/Plan]]',
      'Far/Away/Hub.md': '[[Plan]]',
    })
    await store().renameNote('Old.md', 'Plan.md')
    expect(text('Hub.md')).toBe('[[Far/Away/Plan]] and [[Far/Away/Plan#Part|the plan]], [[Plan]], [[Far/Away/Plan]]')
    expect(text('Far/Away/Hub.md')).toBe('[[Plan]]')
  })

  it('also when it was found by another name of it', async () => {
    await open({ 'Notes/Zettel.md': '---\naliases: [Slip]\n---\n', 'Old.md': 'x', 'Hub.md': '[[Slip]] [[Old]]' })
    await store().renameNote('Old.md', 'Slip.md')
    expect(text('Hub.md')).toBe('[[Zettel]] [[Slip]]')
  })

  it('is not counted as a link to the note that was moved', async () => {
    await open({ 'Far/Plan.md': 'x', 'Old.md': 'x', 'Hub.md': '[[Plan]]' })
    await store().renameNote('Old.md', 'Plan.md')
    expect(text('Hub.md')).toBe('[[Far/Plan]]')
    expect(store().toasts.map((toast) => toast.message)).toEqual(['Updated the links in 1 note'])
  })

  it('is said where the note may not be changed', async () => {
    const vault = createMemoryVault({ 'Far/Plan.md': 'x', 'Old.md': 'x', 'Hub.md': '[[Plan]]', 'Two.md': '[[Old]]' }, { name: 'Moves' })
    vault.accessOf = accessBy([{ folder: 'Hub', access: 'read' }, { folder: 'Two', access: 'read' }], 'person')
    await store().openVault(vault)
    await store().renameNote('Old.md', 'Plan.md')
    expect(store().toasts.map((toast) => toast.message)).toEqual([
      '1 note you are not allowed to change still links to Old. 1 note you are not allowed to change links to Plan now, and meant another note of that name.',
    ])
  })

  it('goes on leading to the file it meant', () => {
    const [before, after] = [['Far/x.png', 'Old.png'], ['Far/x.png', 'x.png']].map((all) => all.map((path) => ({ path })))
    const note = makeNote('Hub.md', '![[x.png|200]] ![[Old.png]] ![[Gone.png]]', 0)
    expect(rewriteFileLinks(note, 'Old.png', 'x.png', before!, after!)).toBe('![[Far/x.png|200]] ![[x.png]] ![[Gone.png]]')
    expect(resolveFileTarget('Far/x.png', 'Hub.md', after!)).toBe('Far/x.png')
  })
})

/* ------------------------------------------------------------------ *
 * Any vault, any round of moves
 * ------------------------------------------------------------------ */

let seed = 1
const below = (count: number): number => {
  seed = (seed * 48271) % 2147483647
  return seed % count
}
const pick = <T,>(from: readonly T[]): T => from[below(from.length)]!

const FOLDERS = ['', '', 'A', 'B', 'A/B', 'Long folder name']
const NAMES = ['Plan', 'Work', 'plan b', 'Log.2', 'Slip']
const somewhere = (): NotePath => [pick(FOLDERS), `${pick(NAMES)}.md`].filter(Boolean).join('/')
const isTaken = (path: NotePath): boolean => [...store().notes.keys()].some((one) => one.toLowerCase() === path.toLowerCase())

/** A link a person could write, that finds a note or does not. */
function written(paths: readonly NotePath[]): string {
  const to = pick(paths)
  const short = to.replace(/\.md$/, '')
  const target = pick([basename(to), basename(to), basename(to), short, to, `/${short}`, `./${to}`, `Wrong/${basename(to)}`, 'Slip', 'Work', 'Nowhere', `${basename(to)}.md`, basename(to).toLowerCase(), ''])
  const rest = target === '' ? '#Part' : pick(['', '', '#Part', '|shown', '#Part|shown', '#^b1'])
  return `${pick(['', '', '!'])}[[${target}${rest}]]`
}

const says = (paths: readonly NotePath[]): string => Array.from({ length: 1 + below(6) }, () => written(paths)).join(' and ')

/** Each link in `path`, with the note it leads to; the first word of a note's text says which one it is. */
const leads = (content: string, path: NotePath): (string | null)[] =>
  linksInText(content).map((link) => {
    const to = resolveLinkTarget(link.target, path, store().index)
    return to && (/^note\d+$/m.exec(store().notes.get(to)?.content ?? '')?.[0] ?? to)
  })
const idOf = (note: Note): string => /^note\d+$/m.exec(note.content)![0]
const neededBy = (content: string): string => /^needs: "(.*)"$/m.exec(content)?.[1] ?? ''

describe('any round of moves', () => {
  it('leaves every link leading to the note it led to, in notes, tasks and canvases', async () => {
    let [moved, bare] = [0, 0]
    for (let round = 0; round < 120; round += 1) {
      const paths = [...new Set(Array.from({ length: 3 + below(8) }, somewhere))].filter(
        (path, at, all) => all.findIndex((one) => one.toLowerCase() === path.toLowerCase()) === at,
      )
      const files = Object.fromEntries(
        paths.map((path, at) => {
          const alias = pick(['', '', 'aliases: [Slip]\n', 'aliases: [Work, Nowhere]\n'])
          const task = pick(['', `type: task\nneeds: "${written(paths).replace(/^!/, '')}"\n`])
          return [path, `---\n${alias}${task}up: 1\n---\nnote${at}\n${says(paths)}\n`]
        }),
      )
      await open(files)
      const canvases = ['Board.canvas', 'A/Board.canvas', 'A/B/Board.canvas'].map((path) => ({ path, text: says(paths) }))

      const all = () => ({
        notes: Object.fromEntries(
          [...store().notes.values()].map((note) => [idOf(note), leads(note.parsed.body, note.path)]),
        ),
        needs: Object.fromEntries(
          [...store().notes.values()].map((note) => [idOf(note), leads(neededBy(note.content), note.path)]),
        ),
        canvases: canvases.map(({ path, text }) => leads(text, path)),
      })
      const was = all()
      const said = Object.fromEntries([...store().notes.values()].map((note) => [idOf(note), note.parsed.body]))

      const moves: Move[] = []
      const stop = whenMoved((from, to, joined) => void moves.push({ from, to, joined }))
      if (below(3) === 0) {
        const folder = pick(['A', 'B', 'A/B'])
        for (const path of [...store().notes.keys()].filter((path) => path.startsWith(`${folder}/`))) {
          const to = `${pick(['C', 'Long folder name', ''])}/${path.slice(folder.length + 1)}`.replace(/^\//, '')
          if (!isTaken(to)) await store().renameNote(path, to)
        }
      } else {
        for (let count = 1 + below(4); count > 0; count -= 1) {
          const [from, to] = [pick([...store().notes.keys()]), somewhere()]
          if (from !== to && !isTaken(to)) await store().renameNote(from, to)
        }
      }
      stop()

      const files2 = store().attachments
      const relink = relinker(moves, knownBefore(store().notes, files2, moves), { index: store().index, files: files2 })
      const before = canvases.map(({ text }) => text)
      for (const canvas of canvases) {
        const next = relink({ nodes: [card('a', 0, 0, { text: canvas.text })], edges: [] }, canvas.path)
        canvas.text = next.nodes[0]!.text as string
      }
      moved += moves.length
      // What led to no note may find one by now, and is nobody's to change.
      const is = all()
      const led = (now: (string | null)[], then: (string | null)[]) => now.map((to, at) => then[at] === null ? null : to)
      const kept = {
        notes: Object.fromEntries(Object.entries(is.notes).map(([id, now]) => [id, led(now, was.notes[id]!)])),
        needs: Object.fromEntries(Object.entries(is.needs).map(([id, now]) => [id, led(now, was.needs[id]!)])),
        canvases: is.canvases.map((now, at) => led(now, was.canvases[at]!)),
      }
      expect({ files, before, moves, ...kept }).toEqual({ files, before, moves, ...was })

      // A bare name stays one wherever the bare name of its note finds that. In the notes,
      // which follow each move by itself, it may have been a path in between and stays one.
      const bodies = moves.length > 1 ? [] : [...store().notes.values()].map((note) => ({ path: note.path, text: note.parsed.body, old: said[idOf(note)]! }))
      for (const { path, text, old } of [...bodies, ...canvases.map((canvas, at) => ({ ...canvas, old: before[at]! }))]) {
        const were = linksInText(old)
        linksInText(text).forEach((link, nth) => {
          const to = resolveLinkTarget(link.target, path, store().index)
          if (to === null || link.target === '' || /[\\/]/.test(were[nth]!.target)) return
          const name = /\.md$/i.test(link.target) ? `${basename(to)}.md` : basename(to)
          if (resolveLinkTarget(name, path, store().index) !== to) return
          bare += 1
          expect({ link: link.target, old: were[nth]!.target, isBare: !link.target.includes('/') }).toMatchObject({ isBare: true })
        })
      }
      useAppStore.setState({ toasts: [] })
    }
    expect(moved).toBeGreaterThan(150)
    expect(bare).toBeGreaterThan(150)
  }, 60_000)
})
