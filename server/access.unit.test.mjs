// @vitest-environment node
import { readFileSync } from 'node:fs'

import { describe, expect, it } from 'vitest'

import { accessFor, can, isRestricted, keyOf, lowerOf, mayBeSecondName, mayLookInto, openedSince, rulesOf, sameActor, toldOf } from './access.mjs'

const LEVELS = ['none', 'read', 'propose', 'write']

/**
 * The cases the Rust program is held to as well. `restricted` is what
 * `isRestricted` says about the same rules.
 * @type {{ about: string, rules: any, kind: any, path: string, expect: string, restricted: boolean }[]}
 */
const cases = JSON.parse(readFileSync(new URL('./testing/fixtures/access-cases.json', import.meta.url), 'utf8'))

describe('the rules of access', () => {
  it.each(cases.map((one) => [`${one.about}: ${one.kind} ${JSON.stringify(one.path)}`, one]))('%s', (_name, one) => {
    const { rules, kind, path, expect: level } = /** @type {(typeof cases)[number]} */ (one)
    expect(accessFor(rules, kind, path)).toBe(level)
    expect(LEVELS.filter((wanted) => can(rules, kind, path, /** @type {any} */ (wanted)))).toEqual(
      LEVELS.slice(0, LEVELS.indexOf(level) + 1),
    )
    expect(isRestricted(rules, kind)).toBe(one.restricted)
  })

  it('takes a list left out for no list', () => {
    expect(accessFor(undefined, 'ai', 'Home.md')).toBe('write')
    expect(isRestricted(undefined, 'ai')).toBe(false)
  })

  // Files are edited by hand, and what a mistake in one meant to hide stays hidden.
  it.each([
    ['a word in place of the list', 'none'],
    ['one rule without the brackets', { folder: 'Private', access: 'none' }],
    ['something that is no rule', [{ folder: '', access: 'write' }, null]],
    ['a rule that names no folder', [{ folder: '', access: 'write' }, { access: 'none' }]],
    [
      'a folder that is no text',
      [
        { folder: '', access: 'write' },
        { folder: 7, access: 'write' },
      ],
    ],
    ['a rule that does not say what', [{ folder: '' }]],
    ['a word that is on every object', [{ folder: '', access: 'toString' }]],
  ])('lets nobody through for %s', (_name, rules) => {
    for (const kind of /** @type {const} */ (['person', 'ai'])) {
      expect(accessFor(/** @type {any} */ (rules), kind, 'Private/Diary.md')).toBe('none')
      expect(isRestricted(/** @type {any} */ (rules), kind)).toBe(true)
    }
  })

  it('knows no level but its own', () => {
    expect(can(null, 'person', 'Home.md', /** @type {any} */ ('erase'))).toBe(false)
  })

  it('answers for each list and each kind by itself', () => {
    const rules = [{ folder: 'Memory', access: 'write' }]
    for (const _again of [1, 2]) {
      expect(accessFor(rules, 'person', 'Home.md')).toBe('write')
      expect(accessFor(rules, 'ai', 'Home.md')).toBe('none')
      expect(accessFor([{ folder: '', access: 'read' }], 'ai', 'Home.md')).toBe('read')
    }
  })
})

describe('somebody held to two lists', () => {
  const person = [{ folder: 'Private', access: 'none' }, { folder: 'Work', access: 'read' }]
  const app = [
    { folder: '', access: 'read' },
    { folder: 'work/', access: 'write' },
    { folder: 'Private/Shared', access: 'write' },
    { folder: 'Memory', access: 'write' },
    { folder: 'Old', access: 'none' },
  ]
  const both = lowerOf([{ rules: person, kind: 'person' }, { rules: app, kind: 'ai' }])

  it('may do the least of them, folder by folder', () => {
    expect(both).toEqual([
      { folder: '', access: 'read' },
      { folder: 'Private', access: 'none' },
      { folder: 'Work', access: 'read' },
      { folder: 'Private/Shared', access: 'none' },
      { folder: 'Memory', access: 'write' },
      { folder: 'Old', access: 'none' },
    ])
  })

  it('is not told of a folder that is hidden', () => {
    expect(toldOf(both).map(({ folder }) => folder)).toEqual(['', 'Work', 'Memory'])
    expect(toldOf(null)).toEqual([{ folder: '', access: 'write' }])
    expect(toldOf([{ folder: '', access: 'none' }])).toEqual([{ folder: '', access: 'none' }])
  })

  // Every list against every other: one list has to say what the two say.
  it('may nowhere do more, or less, by the one list than by the two', () => {
    const lists = [...new Set(cases.map(({ rules }) => JSON.stringify(rules)))].map((text) => JSON.parse(text)).filter((rules) => rules !== null)
    const paths = [...new Set(cases.map(({ path }) => path))]
    const wrong = []
    for (const one of lists) {
      for (const other of lists) {
        const list = lowerOf([{ rules: one, kind: 'person' }, { rules: other, kind: 'ai' }])
        for (const path of paths) {
          const least = LEVELS[Math.min(LEVELS.indexOf(accessFor(one, 'person', path)), LEVELS.indexOf(accessFor(other, 'ai', path)))]
          // The kind makes no difference any more, but that a person suggests nothing.
          for (const kind of /** @type {const} */ (['person', 'ai'])) {
            const most = kind === 'person' && least === 'propose' ? 'read' : least
            if (accessFor(list, kind, path) !== most) wrong.push({ one, other, path, kind, is: accessFor(list, kind, path), most })
          }
        }
      }
    }
    expect(wrong.slice(0, 5)).toEqual([])
  })

  it('may suggest where one of the two lets an AI do no more, and a person never does', () => {
    const propose = [{ folder: '', access: 'propose' }, { folder: 'Memory', access: 'write' }]
    const change = [{ folder: '', access: 'write' }]
    expect(lowerOf([{ rules: change, kind: 'person' }, { rules: propose, kind: 'ai' }])).toEqual(propose)
    expect(lowerOf([{ rules: propose, kind: 'ai' }, { rules: change, kind: 'ai' }])).toEqual(propose)
    // What a person was given by hand is reading, and an app that comes in with it may do no more.
    const read = [{ folder: '', access: 'read' }, { folder: 'Memory', access: 'write' }]
    expect(lowerOf([{ rules: propose, kind: 'person' }])).toEqual(read)
    expect(lowerOf([{ rules: propose, kind: 'person' }, { rules: propose, kind: 'ai' }])).toEqual(read)
  })

  it('is held to nothing without a list, and to the other with one', () => {
    expect(lowerOf([{ rules: null, kind: 'person' }, { rules: undefined, kind: 'ai' }])).toBeNull()
    expect(lowerOf([{ rules: null, kind: 'person' }, { rules: [], kind: 'ai' }])).toEqual([{ folder: '', access: 'none' }])
    expect(lowerOf([{ rules: /** @type {any} */ ('none'), kind: 'person' }])).toEqual([{ folder: '', access: 'none' }])
  })

  it('has rules when nobody made any only as an AI', () => {
    expect([rulesOf('person', undefined), rulesOf('person', null), rulesOf('ai', undefined), rulesOf('ai', null)]).toEqual([null, null, [], []])
    expect(rulesOf('person', 'none')).toBe('none')
  })
})

describe('since when a folder may be read', () => {
  const NOW = 1_796_400_000_000
  const THEN = 1_782_200_000_000
  const [ALL, NOTHING] = [{ folder: '', access: 'write' }, { folder: '', access: 'none' }]
  const team = (/** @type {string} */ access, folder = 'Team') => ({ folder, access })
  /** @param {any} had @param {any} opened @param {any} is @param {'person' | 'ai'} [kind] */
  const after = (had, opened, is, kind = 'person') => openedSince({ rules: had, opened }, is, kind, NOW)

  /** @type {{ about: string, had: any, opened?: any, now: any, since: Record<string, 'now' | number> }[]} */
  const shared = JSON.parse(readFileSync(new URL('./testing/fixtures/opened-cases.json', import.meta.url), 'utf8'))
  it.each(shared.map((one) => [one.about, one]))('%s', (_name, one) => {
    const { had, opened, now, since } = /** @type {(typeof shared)[number]} */ (one)
    const said = after(had, opened, now) ?? {}
    for (const [path, time] of Object.entries(since)) {
      const holds = Object.keys(said).filter((folder) => folder === '' || path.toLowerCase().startsWith(`${folder.toLowerCase()}/`))
      expect(said[holds.sort((a, b) => b.length - a.length)[0]] ?? 0, path).toBe(time === 'now' ? NOW : time)
    }
  })

  it('says only what differs from the folder around it, and nothing when nothing was hidden', () => {
    expect(after([ALL, team('none')], undefined, [ALL, team('read')])).toEqual({ Team: NOW })
    expect(after([ALL, team('read')], undefined, [ALL])).toBeUndefined()
    expect(after(null, undefined, [ALL, team('none')])).toBeUndefined()
    expect(after([NOTHING, team('read')], undefined, [ALL])).toEqual({ '': NOW, Team: 0 })
    expect(after([ALL, team('read')], { Team: THEN }, [ALL, team('read'), team('write', 'Team/Pay')])).toEqual({ Team: THEN })
    expect(after([ALL, team('read')], { Team: THEN }, [ALL, team('none')])).toBeUndefined()
    expect(after([ALL, team('read')], { Team: THEN }, [ALL, team('none'), team('read', 'Team/Pay')])).toEqual({ 'Team/Pay': THEN })
  })

  it('is asked in the same words again and stays as it was', () => {
    const rules = [ALL, team('read'), team('none', 'Team/Pay')]
    const first = after([ALL, team('none')], undefined, rules)
    expect(openedSince({ rules, opened: first }, rules, 'person', NOW + 5)).toEqual({ Team: NOW })
  })

  it('goes from the outer folder to the inner one, in the letters it was written in first', () => {
    const said = after([NOTHING], { TEAM: 5 }, [ALL, team('read', 'Z/Deep/er'), team('read', 'team'), team('none', 'Z/Deep'), team('read', 'A')])
    expect(JSON.stringify(said)).toBe(JSON.stringify({ '': NOW, A: NOW, 'Z/Deep/er': NOW, TEAM: NOW }).replace(/"A".*/, `"team":${NOW},"A":${NOW},"Z/Deep/er":${NOW}}`).replace('"team"', '"TEAM"'))
  })

  it('takes an AI without a list for one that could read nothing', () => {
    expect(after(rulesOf('ai', undefined), undefined, [{ folder: '', access: 'read' }], 'ai')).toEqual({ '': NOW })
    expect(after(rulesOf('person', undefined), undefined, [{ folder: '', access: 'read' }])).toBeUndefined()
  })

  it('passes over what somebody wrote in it by hand that is none', () => {
    const rules = [ALL, team('read')]
    for (const opened of [null, 'Team', 7, [5], { Team: 'soon' }, { Team: -1 }, { Team: 1.5 }, { Team: null }, { '..': 5 }]) {
      expect(after(rules, opened, rules), JSON.stringify(opened)).toBeUndefined()
    }
    expect(after([ALL, null, { access: 'read' }, { folder: 7, access: 'read' }], { Team: THEN }, rules)).toEqual({ '': NOW, Team: NOW })
  })
})

it('has one form for all the ways to write a folder, and none for what is no folder', () => {
  for (const same of ['Work/Pay', '/work//PAY/', 'Work\\Pay', 'Work. /Pay...']) expect(keyOf(same), same).toBe('work/pay')
  expect(keyOf('Cafe\u0301')).toBe(keyOf('CAF\u00c9'))
  expect(['', '/', '//'].map(keyOf)).toEqual(['', '', ''])
  for (const none of ['..', 'Work/../Pay', '.', ' ', 'a\0b', null, undefined, 7, ['Work']]) expect(keyOf(none), String(none)).toBeNull()
})

it('looks into a folder that is hidden only for one in it that is not', () => {
  const rules = [{ folder: 'Private', access: 'none' }, { folder: 'private/Shared/Now', access: 'read' }, { folder: 'Private/Old', access: 'none' }]
  const into = ['Work', 'Private', 'Private/Shared', 'Private/Shared/Now', 'Private/Old', 'Private/Share'].filter((folder) => mayLookInto(rules, 'person', folder))
  expect(into).toEqual(['Work', 'Private', 'Private/Shared', 'Private/Shared/Now'])
})

it('knows the names Windows may have for something else', () => {
  const names = JSON.parse(readFileSync(new URL('./testing/fixtures/windows-names.json', import.meta.url), 'utf8'))
  expect(names.map((/** @type {any} */ { path }) => ({ path, second: mayBeSecondName(path) }))).toEqual(names)
})

describe('two actors', () => {
  const key = { kind: /** @type {const} */ ('ai'), id: 'claude', name: 'Claude', via: /** @type {const} */ ('key') }

  it('are one whatever they are called, on whatever device', () => {
    expect(sameActor(key, { ...key, name: 'Claude on the server', device: 'a server' })).toBe(true)
  })

  it('are two when only the id is the same', () => {
    expect(sameActor(key, { ...key, via: 'app' })).toBe(false)
    expect(sameActor(key, { ...key, kind: 'person' })).toBe(false)
    expect(sameActor(key, { ...key, id: 'claude-2' })).toBe(false)
  })
})
