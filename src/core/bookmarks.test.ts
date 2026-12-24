import { describe, expect, it } from 'vitest'

import {
  addBookmark,
  allBookmarks,
  fileLink,
  folderLink,
  followFolder,
  groupBookmark,
  groupsIn,
  moveBookmark,
  newBlockId,
  readBookmarks,
  readLink,
  removeBookmark,
  searchLink,
  stepBookmark,
} from './bookmarks'
import type { BookmarkItem, BookmarkRef } from './bookmarks'

const NOTE = `# Bookmarks

- [[Plans/Launch]]
- [[Plans/Launch#Risks|The risks]]
- [Open tasks](spacelink:search?q=%5Bstatus%3Aopen%5D)
- Reading
  - [[Books.base#Shelf|Shelf]]
  - [Papers](spacelink:folder?path=Papers)
  - [Format of canvases](https://jsoncanvas.org/)
`

/** `a, b(c, d)`: what is shown, in its order. */
const shape = (items: readonly BookmarkItem[]): string =>
  items.map((item) => item.label + (item.items.length > 0 ? `(${shape(item.items)})` : '')).join(', ')
const shapeOf = (text: string): string => shape(readBookmarks(text))

function ref(text: string, label: string, nth = 0): BookmarkRef {
  const found: BookmarkItem[] = []
  const walk = (items: readonly BookmarkItem[]): void =>
    items.forEach((item) => {
      if (item.label === label) found.push(item)
      walk(item.items)
    })
  walk(readBookmarks(text))
  return found[nth]!.ref
}

const texts = (edited: unknown): string => {
  expect(typeof edited).toBe('string')
  return edited as string
}

describe('reading', () => {
  it('reads the example of the specification', () => {
    const items = readBookmarks(NOTE)
    expect(shape(items)).toBe('Launch, The risks, Open tasks, Reading(Shelf, Papers, Format of canvases)')
    expect(items[1]!.target).toEqual({ kind: 'file', target: 'Plans/Launch', subpath: 'Risks' })
    expect(items[2]!.target).toEqual({ kind: 'app', href: 'spacelink:search?q=%5Bstatus%3Aopen%5D' })
    expect(items[3]!.target).toBeNull()
    expect(items[3]!.items[2]!.target).toEqual({ kind: 'web', href: 'https://jsoncanvas.org/' })
  })

  it('shows nothing else', () => {
    expect(
      shapeOf(
        [
          '---',
          'list:',
          '  - "[[Not me]]"',
          '---',
          'Text with [[a link]].',
          '',
          '- see [[Plan]] first',
          '- [ ] [[A box]]',
          '- ![[picture.png]]',
          '- plain',
          '- things to do',
          '  - buy milk',
          '- [[With more]]',
          '  and text under it',
          '- - [[Twice a list]]',
          '- [[#Here]]',
          '',
          '```',
          '- [[In a fence]]',
          '```',
          '',
          '    - [[In code]]',
          '',
          '%%',
          '- [[In a comment]]',
          '%%',
          '',
          '<!--',
          '- [[In another]]',
          '-->',
          '',
          '<div>',
          '- [[In HTML]]',
          '</div>',
          '',
          '- - -',
          '> - [[Quoted]]',
          '',
          '* [[Yes]]',
        ].join('\n'),
      ),
    ).toBe('Yes')
  })

  it('reads lists of every kind, with tabs, numbers and blank lines', () => {
    expect(shapeOf('1. [[a]]\n2. Group\n   * [[b]]\n\n   * [[c]] %%mine%%\n\n10) [[d]]\n')).toBe('a, Group(b, c), d')
    expect(shapeOf('- One\n\t- Two\n\t\t- [[deep]]\n- [[after]]')).toBe('One(Two(deep)), after')
    // Under a number, two spaces are not enough: a list of its own.
    expect(shapeOf('1. Group\n  - [[b]]')).toBe('b')
  })

  it('goes on after a fence in an item', () => {
    expect(shapeOf('- text\n  ```\n  - [[no]]\n  ```\n- [[yes]]')).toBe('yes')
    expect(shapeOf('- text\n  ```\n  - [[no]]\n- [[yes]]')).toBe('yes')
  })

  it('keeps what hangs under a bookmark', () => {
    expect(shapeOf('- [[a]]\n  - [[b]]')).toBe('a(b)')
  })

  it('opens only what is safe to open', () => {
    expect(readLink('[x](javascript:alert(1))')).toEqual({ label: 'x', target: { kind: 'none' } })
    expect(readLink('[x](spacelink:delete?path=a)')!.target.kind).toBe('none')
    expect(readLink('[x](//evil.example)')!.target.kind).toBe('none')
    expect(readLink('[x](data:text/html,1)')!.target.kind).toBe('none')
    expect(readLink('[x](mailto:a@b.example)')!.target.kind).toBe('web')
    expect(readLink('https://a.example/x')!.target).toEqual({ kind: 'web', href: 'https://a.example/x' })
    expect(readLink('[x](Plans/A%20plan.md#Part%20one)')!.target).toEqual({
      kind: 'file',
      target: 'Plans/A plan.md',
      subpath: 'Part one',
    })
  })

  it('is quick on a long note', () => {
    const text = '- Group\n  - [[a]]\n'.repeat(5000)
    const start = performance.now()
    expect(readBookmarks(text)).toHaveLength(5000)
    expect(performance.now() - start).toBeLessThan(1500)
  })
})

describe('writing a link', () => {
  it('reads back what it wrote', () => {
    expect(fileLink('Plans/Launch')).toBe('[[Plans/Launch]]')
    expect(fileLink('Plans/Launch', 'Risks', 'The risks')).toBe('[[Plans/Launch#Risks|The risks]]')
    expect(fileLink('Plans/Launch', '^a1b2c3', 'We [go] | now')).toBe('[[Plans/Launch#^a1b2c3|We go now]]')
    for (const target of ['Odd #1', 'a|b', '50% [x] (new)', "it's"]) {
      const link = fileLink(target, 'Part (2)', 'Name [1]')
      expect(readLink(link)!.target).toEqual({ kind: 'file', target, subpath: 'Part (2)' })
    }
    const query = '[status:"in progress"] (a) -b & c=ü'
    const read = readLink(searchLink(query))!
    expect(read.label).toBe(query)
    expect(read.target.kind === 'app' && new URLSearchParams(read.target.href.split('?')[1]).get('q')).toBe(query)
    expect(readLink(folderLink('A (b)/ü', 'ü'))!.target.kind).toBe('app')
  })

  it('takes a name for a block that is free', () => {
    const id = newBlockId('text')
    expect(id).toMatch(/^[a-z0-9]{6}$/)
    expect(newBlockId(`x ^${id}`)).not.toBe(id)
  })
})

describe('adding', () => {
  it('starts the note', () => {
    expect(addBookmark('', '[[a]]')).toBe('# Bookmarks\n\n- [[a]]\n')
    expect(addBookmark('# Bookmarks\n', '[[a]]')).toBe('# Bookmarks\n\n- [[a]]\n')
    expect(addBookmark('# Mine', '[[a]]')).toBe('# Mine\n\n- [[a]]\n')
  })

  it('goes to the end of the bookmarks, and touches nothing else', () => {
    expect(addBookmark(NOTE, '[[New]]')).toBe(`${NOTE}- [[New]]\n`)
    expect(addBookmark('* [[a]]\n  * [[b]]\n\nThe end.', '[[c]]')).toBe('* [[a]]\n  * [[b]]\n* [[c]]\n\nThe end.')
    expect(addBookmark('1. [[a]]', '[[c]]')).toBe('1. [[a]]\n2. [[c]]')
  })

  it('says null for what is there already', () => {
    expect(addBookmark(NOTE, '[[Plans/Launch|Other name]]')).toBeNull()
    expect(addBookmark(NOTE, '[[plans/launch.md]]')).toBeNull()
    expect(addBookmark(NOTE, '[Papers again](spacelink:folder?path=Papers)')).toBeNull()
    expect(typeof addBookmark(NOTE, '[[Plans/Launch#Costs]]')).toBe('string')
  })

  it('refuses where it would not be one', () => {
    expect(addBookmark('```\ncode', '[[a]]')).toHaveProperty('refused')
  })
})

describe('removing', () => {
  it('takes one line', () => {
    expect(removeBookmark(NOTE, ref(NOTE, 'The risks'))).toBe(NOTE.replace('- [[Plans/Launch#Risks|The risks]]\n', ''))
    expect(removeBookmark(NOTE, ref(NOTE, 'Papers'))).toBe(NOTE.replace('  - [Papers](spacelink:folder?path=Papers)\n', ''))
  })

  it('keeps what is in a group', () => {
    const next = texts(removeBookmark(NOTE, ref(NOTE, 'Reading')))
    expect(shapeOf(next)).toBe('Launch, The risks, Open tasks, Shelf, Papers, Format of canvases')
    expect(next).toContain('\n- [Papers]')
  })

  it('keeps text that somebody wrote in a group', () => {
    const text = '- Reading\n  since May\n  - [[a]]\n'
    expect(removeBookmark(text, ref(text, 'Reading'))).toHaveProperty('refused')
  })

  it('is content when it is gone', () => {
    expect(removeBookmark('# Bookmarks\n', ref(NOTE, 'Papers'))).toBeNull()
  })
})

describe('moving', () => {
  it('goes up and down among its own', () => {
    const down = texts(stepBookmark(NOTE, ref(NOTE, 'Launch'), 1))
    expect(shapeOf(down)).toBe('The risks, Launch, Open tasks, Reading(Shelf, Papers, Format of canvases)')
    expect(stepBookmark(down, ref(down, 'Launch'), -1)).toBe(NOTE)
    expect(stepBookmark(NOTE, ref(NOTE, 'Launch'), -1)).toBeNull()
    const group = texts(stepBookmark(NOTE, ref(NOTE, 'Reading'), -1))
    expect(shapeOf(group)).toBe('Launch, The risks, Reading(Shelf, Papers, Format of canvases), Open tasks')
    expect(stepBookmark(NOTE, ref(NOTE, 'Format of canvases'), 1)).toBeNull()
  })

  it('goes into a group and out of it', () => {
    const into = texts(moveBookmark(NOTE, ref(NOTE, 'Launch'), { into: ref(NOTE, 'Reading') }))
    expect(shapeOf(into)).toBe('The risks, Open tasks, Reading(Shelf, Papers, Format of canvases, Launch)')
    expect(into).toContain('\n  - [[Plans/Launch]]\n')
    const out = texts(moveBookmark(into, ref(into, 'Launch'), { into: null }))
    expect(shapeOf(out)).toBe('The risks, Open tasks, Reading(Shelf, Papers, Format of canvases), Launch')
    expect(shapeOf(texts(moveBookmark(NOTE, ref(NOTE, 'Shelf'), { before: ref(NOTE, 'Launch') })))).toBe(
      'Shelf, Launch, The risks, Open tasks, Reading(Papers, Format of canvases)',
    )
  })

  it('takes along what is under it, with its spaces', () => {
    const text = '1. One\n   - [[a]]\n     - Deep\n       - [[b]]\n2. Two\n\t- [[c]]\n'
    const next = texts(moveBookmark(text, ref(text, 'One'), { into: ref(text, 'Two') }))
    expect(shapeOf(next)).toBe('Two(c, One(a(Deep(b))))')
  })

  it('does not go into itself', () => {
    const text = '- A\n  - B\n    - [[c]]\n'
    expect(moveBookmark(text, ref(text, 'A'), { into: ref(text, 'B') })).toBeNull()
    expect(moveBookmark(text, ref(text, 'A'), { after: ref(text, 'c') })).toBeNull()
    expect(moveBookmark(text, ref(text, 'A'), { into: ref(text, 'A') })).toBeNull()
  })

  it('leaves the lines between them where they are', () => {
    const text = '- [[a]]\n- buy milk\n- [[b]]\n\n## Later\n\n- [[c]]\n'
    expect(stepBookmark(text, ref(text, 'a'), 1)).toBe('- buy milk\n- [[b]]\n- [[a]]\n\n## Later\n\n- [[c]]\n')
    expect(stepBookmark(text, ref(text, 'c'), -1)).toBe('- [[a]]\n- buy milk\n- [[c]]\n- [[b]]\n\n## Later\n\n')
  })

  it('finds it again in a text that has changed, and otherwise does nothing', () => {
    const changed = `- [[First]]\n${NOTE.replace('  - [Papers]', '- [Papers]')}`
    expect(shapeOf(texts(stepBookmark(changed, ref(NOTE, 'Launch'), 1)))).toContain('First, The risks, Launch')
    expect(stepBookmark('- [[x]]\n', ref(NOTE, 'Launch'), 1)).toHaveProperty('refused')
    const twice = '- A\n  - [[x]]\n- B\n  - [[x]]\n'
    expect(shapeOf(texts(removeBookmark(twice, ref(twice, 'x', 1))))).toBe('A(x)')
  })

  it('never loses a line, whatever is moved where', () => {
    const text = '- A\n  - [[a]]\n    - [[aa]]\n  - [[b]]\n\n- [[c]]\n- text\n- B\n\t- [[d]]\n\n1. C\n   1. [[e]]\nEnd'
    const lines = (one: string): string => one.split('\n').map((line) => line.trim()).filter(Boolean).sort().join('\n')
    const everything = [...groupsIn(readBookmarks(text)).map((group) => group.ref), ...[...allBookmarks(readBookmarks(text))].map((one) => one.ref)]
    let moved = 0
    for (const one of everything) {
      for (const other of everything) {
        for (const place of [{ before: other }, { after: other }, { into: other }]) {
          const next = moveBookmark(text, one, place)
          if (typeof next !== 'string') continue
          moved += 1
          expect(lines(next)).toBe(lines(text))
          expect([...allBookmarks(readBookmarks(next))]).toHaveLength(5)
        }
      }
    }
    expect(moved).toBeGreaterThan(80)
  })
})

describe('groups', () => {
  it('makes one around a bookmark', () => {
    const next = texts(groupBookmark(NOTE, ref(NOTE, 'Launch'), ' Work  now '))
    expect(shapeOf(next)).toBe('Work now(Launch), The risks, Open tasks, Reading(Shelf, Papers, Format of canvases)')
    const deep = texts(groupBookmark(next, ref(next, 'Papers'), 'Science'))
    expect(groupsIn(readBookmarks(deep)).map((group) => group.label)).toEqual(['Work now', 'Reading', 'Reading / Science'])
  })

  it('refuses a name that is none', () => {
    for (const name of ['', '[[x]]', '```']) expect(groupBookmark(NOTE, ref(NOTE, 'Launch'), name)).toHaveProperty('refused')
  })
})

describe('a folder that moves', () => {
  it('is followed, with those in it', () => {
    const text = '- [a](spacelink:folder?path=A%20b)\n- [c](spacelink:folder?path=A%20b/c)\n- [d](spacelink:folder?path=A%20bc)\n'
    expect(followFolder(text, 'A b', 'Z/(b)')).toBe(
      '- [a](spacelink:folder?path=Z%2F%28b%29)\n- [c](spacelink:folder?path=Z%2F%28b%29%2Fc)\n- [d](spacelink:folder?path=A%20bc)\n',
    )
    expect(followFolder(text, 'X', 'Y')).toBeNull()
    expect(followFolder('- [a](<spacelink:folder?path=A b (c)>)\n', 'A b (c)', 'Z')).toBe('- [a](spacelink:folder?path=Z)\n')
  })
})
