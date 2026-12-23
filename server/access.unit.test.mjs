// @vitest-environment node
import { readFileSync } from 'node:fs'

import { describe, expect, it } from 'vitest'

import { accessFor, can, isRestricted, sameActor } from './access.mjs'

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
