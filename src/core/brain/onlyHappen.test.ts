/** Nothing lights up that did not happen: there is one way in, and it is the only one. */
import { readFileSync, readdirSync } from 'node:fs'
import { join, relative } from 'node:path'
import { describe, expect, it } from 'vitest'

import type { Actor, HistoryNews } from '../../types'
import { happeningsOf } from './lights'
import type { BrainNews, BrainWorld, Word } from './lights'
import { dice } from './numbers'

const SOURCE = join(import.meta.dirname, '../..')
const WORDS: readonly Word[] = ['read', 'found', 'made', 'changed', 'renamed', 'removed', 'suggested', 'link', 'took', 'finished', 'crossed', 'source']

/** The files that the app is made of, without what only tests read, and without comments. */
const sources = new Map(
  readdirSync(SOURCE, { recursive: true, encoding: 'utf8' })
    .filter((name) => /\.tsx?$/.test(name) && !/\.test\.tsx?$|(^|[/\\])testing\.ts$/.test(name))
    .map((name) => {
      const text = readFileSync(join(SOURCE, name), 'utf8').replace(/\/\*[\s\S]*?\*\/|(^|\s)\/\/.*$/gm, '')
      return [relative('.', name).replaceAll('\\', '/'), text] as const
    }),
)
const filesWith = (what: RegExp): string[] => [...sources].filter(([, text]) => what.test(text)).map(([name]) => name)

describe('the source', () => {
  it('is there to be read', () => {
    expect(sources.size).toBeGreaterThan(200)
    expect(sources.has('core/brain/lights.ts')).toBe(true)
  })

  it('has one place where something that happened gets its word', () => {
    expect(filesWith(new RegExp(`\\bword:\\s*['"\`](${WORDS.join('|')})['"\`]`))).toEqual(['core/brain/lights.ts'])
  })

  it('lights only what came from there', () => {
    for (const name of filesWith(/\.happen\(/)) {
      const text = sources.get(name)!
      // The picture passes on what it is given, and is given it by whoever asked what happened.
      const isPicture = /^ui\/brain\/(lit|scene)\.ts$/.test(name)
      expect(isPicture || /import \{[^}]*\b(happeningsOf|played)\b[^}]*\} from '[^']*brain\/(lights|today)'/.test(text), name).toBe(true)
    }
  })

  it('lets a neuron glow and a spark run only where something happens', () => {
    const calls = /\.(glow|run)\(/g
    for (const [name, text] of sources) {
      if (!name.startsWith('ui/brain/')) continue
      // `this.glow(` and `this.run(` inside `happen`, and no other.
      const happen = /\n  happen\(one: Happening\)[^\n]*\{\n[\s\S]*?\n  \}\n/.exec(text)?.[0] ?? ''
      const outside = text.replace(happen, '')
      if (name === 'ui/brain/lit.ts') expect([...happen.matchAll(calls)].length).toBeGreaterThan(5)
      expect([...outside.matchAll(calls)].filter(([, what]) => what === 'glow'), name).toEqual([])
      if (name === 'ui/brain/lit.ts') expect(outside).not.toMatch(/this\.run\(/)
      // What a glow does to a cell nobody else asks for.
      else expect(text, name).not.toMatch(/\.shine\(/)
    }
  })
})

describe('whatever comes in', () => {
  const NOTES = ['A.md', 'B.md', 'Work/C.md', 'Work/D.md']
  const PATHS = [...NOTES, 'Private/E.md', 'Private/F.md', '', '../x.md']
  const random = dice(77)
  const one = <T,>(of: readonly T[]): T => of[Math.floor(random() * of.length)]!
  const actors: Actor[] = [
    { kind: 'person', id: 'owner', name: 'Owner', via: 'token' },
    { kind: 'ai', id: 'claude-code', name: 'Claude Code', via: 'app' },
    { kind: 'outside', id: 'outside', name: 'Outside SpaceLink' },
  ]
  const world: BrainWorld = { knows: (path) => NOTES.includes(path), isYou: ({ id }) => id === 'owner', shown: [] }
  const news = (at: number): BrainNews => {
    switch (Math.floor(random() * 4)) {
      case 0: {
        const action = one<HistoryNews['action']>(['create', 'edit', 'rename', 'remove'])
        return { kind: 'entry', at, entry: { id: `${at}`, action, path: one(PATHS), actor: one(actors), ...(action === 'rename' && { from: one(PATHS) }) } }
      }
      case 1:
        return { kind: 'proposal', at, proposal: { id: `${at}`, path: one(PATHS), state: one(['waiting', 'settled'] as const) } }
      case 2:
        return { kind: 'touched', at, path: one(PATHS), from: one(PATHS), what: one(['made', 'changed', 'renamed', 'removed'] as const), who: null }
      default:
        return { kind: 'links', at, path: one(PATHS), before: [one(PATHS)], after: [one(PATHS), one(PATHS)], who: null }
    }
  }

  it('nothing is said of a note the reader has not', () => {
    let lights = 0
    for (let i = 0; i < 5000; i++) {
      const given = news(i * 60_000)
      const shown = happeningsOf(given, world)
      lights += shown.length
      expect(JSON.stringify(shown)).not.toMatch(/Private|\.\.\//)
      for (const { word, at, note, to } of shown) {
        expect(WORDS).toContain(word)
        expect(at).toBe(given.at)
        expect(NOTES).toContain(note)
        if (to !== undefined) expect(NOTES).toContain(to)
      }
      // One thing is one light, and a note that got two links has two new fibres.
      expect(shown.length).toBeLessThanOrEqual(given.kind === 'links' ? 2 : 1)
    }
    expect(lights).toBeGreaterThan(1000)
  })

  it('nothing that is settled, gone or not new lights anything', () => {
    expect(happeningsOf({ kind: 'proposal', at: 1, proposal: { id: 'p', path: 'A.md', state: 'settled' } }, world)).toEqual([])
    expect(happeningsOf({ kind: 'links', at: 1, path: 'A.md', before: ['B.md'], after: ['B.md'], who: null }, world)).toEqual([])
    expect(happeningsOf({ kind: 'task', at: 1, path: 'A.md', before: null, after: null }, world)).toEqual([])
  })
})
