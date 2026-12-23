/**
 * Writing frontmatter back.
 *
 * The assertion that matters most in here is not about YAML at all: it is that
 * everything but the lines of the edited property comes back byte for byte, the
 * other properties as much as the body. The value itself has to read back as
 * itself, which is checked by parsing what was written — a round trip, not a
 * string comparison against what the author of the test happened to expect the
 * quoting to look like.
 */
import { describe, expect, it } from 'vitest'

import {
  editProperty,
  editPropertyName,
  hasProperty,
  lockedProperties,
  readProperties,
  renameProperty,
  serializeFrontmatter,
  setProperty,
  withFrontmatter,
} from './frontmatter'

/** What a note's properties read back as after being written. */
function roundTrip(properties: Record<string, unknown>, body = 'body\n'): Record<string, unknown> {
  return readProperties(withFrontmatter(body, properties)) as Record<string, unknown>
}

describe('writing frontmatter', () => {
  it('leaves the body exactly as it was', () => {
    // The one thing that must never go wrong: a property edit cannot disturb a
    // character of what somebody wrote.
    const body = '# Title\n\nA line with --- in it, and a `---` fence:\n\n```\n---\nnot frontmatter\n---\n```\n\nEnd.\n'
    const written = withFrontmatter(`---\nold: value\n---\n\n${body}`, { fresh: 'value' })
    expect(written.endsWith(body)).toBe(true)
  })

  it('adds a block to a note that had none', () => {
    expect(withFrontmatter('# Title\n', { title: 'One' })).toBe('---\ntitle: One\n---\n\n# Title\n')
  })

  it('removes the block, and the blank line with it, when nothing is left', () => {
    // A note whose properties were all deleted should look like a note that
    // never had any.
    expect(withFrontmatter('---\ntitle: One\n---\n\n# Title\n', {})).toBe('# Title\n')
    expect(withFrontmatter('---\ntitle: One\n---\n# Title\n', {})).toBe('# Title\n')
  })

  it('keeps whatever separated the block from the body', () => {
    // Both shapes are notes people write. An edit to a property must not
    // insert — or remove — a line they never typed.
    expect(setProperty('---\na: 1\n---\n# Body\n', 'a', 2)).toBe('---\na: 2\n---\n# Body\n')
    expect(setProperty('---\na: 1\n---\n\n# Body\n', 'a', 2)).toBe('---\na: 2\n---\n\n# Body\n')
  })

  it('does not push the note further down on every edit', () => {
    let source = '---\na: 1\n---\n\n# Title\n'
    for (let i = 0; i < 5; i += 1) source = setProperty(source, 'a', i)
    expect(source).toBe('---\na: 4\n---\n\n# Title\n')
  })

  it('reads back every kind of value as itself', () => {
    expect(
      roundTrip({
        title: 'A plain title',
        count: 42,
        done: true,
        nothing: null,
        tags: ['one', 'two'],
        empty: [],
      }),
    ).toEqual({
      title: 'A plain title',
      count: 42,
      done: true,
      nothing: null,
      tags: ['one', 'two'],
      empty: [],
    })
  })

  it('quotes a value that would otherwise mean something else', () => {
    // Each of these reads back as a different type, or not at all, unquoted.
    const awkward = {
      looksNumeric: '007',
      looksBoolean: 'true',
      looksNull: 'null',
      hasColon: 'ratio: 3',
      hasHash: 'a # b',
      leadingSpace: ' padded',
      trailingSpace: 'padded ',
      empty: '',
      startsWithDash: '- not a list',
      startsWithBracket: '[not a list]',
      startsWithComma: ', then',
      endsWithColon: 'as follows:',
      hasTag: 'about #this',
      looksHex: '0x1F',
      hasBreak: 'one\ntwo',
      hasTab: 'one\ttwo',
      hasBackslash: 'C:\\new',
      hasQuote: 'she said "hi"',
      hasApostrophe: "it's fine",
    }
    expect(roundTrip(awkward)).toEqual(awkward)
  })

  it('quotes list items on the same terms as any other value', () => {
    // A neutral key on purpose. `tags` and `aliases` are normalised on the way
    // back in — see below — so they cannot tell a quoting bug from that.
    expect(roundTrip({ people: ['plain', 'true', '2024', 'has: colon', ''] }).people).toEqual([
      'plain',
      'true',
      '2024',
      'has: colon',
      '',
    ])
  })

  it('writes tags and aliases in the shape the parser normalises them into', () => {
    // These two keys are not plain lists on the way in: the parser strips a
    // leading `#`, drops blanks and de-duplicates. Writing them and reading
    // them back has to settle, or every save would churn the file.
    const once = withFrontmatter('body\n', { tags: ['one', 'two'], aliases: ['A', 'B'] })
    expect(withFrontmatter(once, readProperties(once) as Record<string, unknown>)).toBe(once)
    // And what the parser drops stays dropped rather than coming back empty.
    expect(roundTrip({ tags: ['keep', ''] }).tags).toEqual(['keep'])
  })

  it('quotes a key that would not read back as itself, and skips an empty one', () => {
    const keys = { 'has space': 1, 'has:colon': 2, 'a: b': 3, 'c #d': 4, '- e': 5, "it's": 6, 'say "f"': 7, 'g:': 8 }
    expect(serializeFrontmatter({ 'has space': 1, '': 2, good: 3 })).toBe('has space: 1\ngood: 3')
    expect(roundTrip(keys)).toEqual(keys)
  })

  it('drops a number with no YAML spelling rather than writing nonsense', () => {
    expect(serializeFrontmatter({ n: Number.NaN, i: Number.POSITIVE_INFINITY, ok: 1 })).toBe('ok: 1')
  })
})

describe('setting one property', () => {
  const note = '---\ntitle: One\ntags:\n  - a\nstatus: draft\n---\n\n# Body\n'

  it('keeps a property where it was rather than moving it to the end', () => {
    // Somebody watching the file should see a value change, not a reshuffle.
    expect(setProperty(note, 'title', 'Two')).toBe('---\ntitle: Two\ntags:\n  - a\nstatus: draft\n---\n\n# Body\n')
  })

  it('puts a new property last', () => {
    expect(setProperty(note, 'icon', '📘')).toContain('status: draft\nicon: 📘\n')
  })

  it('removes a property when given undefined', () => {
    const without = setProperty(note, 'tags', undefined)
    expect(readProperties(without).tags).toBeUndefined()
    expect(readProperties(without).title).toBe('One')
  })

  it('adds a block to a note that had none', () => {
    expect(setProperty('# Body\n', 'icon', '📘')).toBe('---\nicon: 📘\n---\n\n# Body\n')
  })
})

describe('renaming a property', () => {
  const note = '---\na: 1\nb: 2\nc: 3\n---\n\nBody\n'

  it('keeps its place among the others', () => {
    // Delete-then-add would send it to the end, which reads as the property
    // having moved rather than been renamed.
    expect(renameProperty(note, 'b', 'beta')).toBe('---\na: 1\nbeta: 2\nc: 3\n---\n\nBody\n')
  })

  it('leaves the note alone when there is nothing to rename', () => {
    expect(renameProperty(note, 'missing', 'x')).toBe(note)
    expect(renameProperty(note, 'b', 'b')).toBe(note)
  })

  it('removes the property when renamed to nothing', () => {
    expect(renameProperty(note, 'b', '')).toBe('---\na: 1\nc: 3\n---\n\nBody\n')
  })

  it('refuses a name that is in use, rather than lose the value under it', () => {
    expect(renameProperty(note, 'a', 'b')).toBe(note)
    expect(editPropertyName(note, 'a', 'b')).toEqual({
      source: note,
      refused: 'This note already has a property called "b".',
    })
  })

  it('changes only the characters of the key', () => {
    const odd = '---\n# c\n"old name" :   [1,  "2"] # why\ngeo:\n  lat: 1.5\n---\nBody\n'
    expect(renameProperty(odd, 'old name', 'new name')).toBe(odd.replace('"old name"', 'new name'))
    expect(renameProperty(odd, 'geo', 'a: b')).toBe(odd.replace('geo', '"a: b"'))
  })
})

const UNSAFE = 'These properties are written in a way SpaceLink cannot change safely. Edit them in the text of the note.'
const LEVELS = 'This property has several levels. Edit it in the text of the note.'
const LINES = 'This property has several lines. Edit it in the text of the note.'

describe('editing one property leaves the others alone', () => {
  /** One of everything a vault from Obsidian brings, by key. */
  const entries: Record<string, string> = {
    status: '# a comment\nstatus:   draft   # beside\n',
    'Due date': '\nDue date: 2026-01-02\n',
    geo: 'geo:\n  lat: 1.5\n  # inside\n  lon: 2\n',
    ratings: 'ratings: [1, 2]\n',
    up: 'up: [[Home]]\n',
    summary: 'summary: |\n  two\n\n    lines: "x\n',
    isbn: 'isbn: 0012\n',
    version: 'version: 1.10\n',
    'quoted: key': '"quoted: key": \'it\'\'s\'\n',
    people: 'people:\n- Ann   # first\n- "Bob"\n',
    empty: 'empty:\n',
    base: 'base: &b { a: 1 }\n',
    more: 'more:\n  <<: *b\n  c: [x,\n    y]\n',
  }
  const tail = '# at the end\n---\n\n# Body\n---\nstatus: not this\n'
  const note = `---\n${Object.values(entries).join('')}${tail}`
  const refused: Record<string, string> = { geo: LEVELS, up: LEVELS, base: UNSAFE, more: UNSAFE }

  for (const key of Object.keys(entries)) {
    it(`keeps every other line when "${key}" changes`, () => {
      const next = editProperty(note, key, 'done')
      if (refused[key]) {
        expect(next).toEqual({ source: note, refused: refused[key] })
        return
      }
      expect(next.refused).toBeUndefined()
      for (const [other, text] of Object.entries(entries)) if (other !== key) expect(next.source).toContain(text)
      expect(next.source.endsWith(tail)).toBe(true)
      expect(readProperties(next.source)[key]).toBe('done')
    })

    it(`keeps every other line when "${key}" is removed`, () => {
      const next = editProperty(note, key, undefined)
      if (key === 'base' || key === 'more') {
        // Something else may use the anchor.
        expect(next).toEqual({ source: note, refused: UNSAFE })
        return
      }
      const rest = Object.entries(entries).filter(([other]) => other !== key)
      expect(next).toEqual({ source: `---\n${rest.map(([, text]) => text).join('')}${tail}` })
    })
  }

  it('changes a value and nothing beside it', () => {
    const at = (key: string, value: Parameters<typeof setProperty>[2]): string => setProperty(note, key, value)
    expect(at('status', 'done')).toBe(note.replace('draft', 'done'))
    expect(at('status', null)).toBe(note.replace('   draft', ''))
    expect(at('ratings', [1, 2, 3])).toBe(note.replace('[1, 2]', '[1, 2, 3]'))
    expect(at('people', ['Ann', 'Bob', 'Cy'])).toBe(note.replace('- "Bob"\n', '- "Bob"\n- Cy\n'))
    expect(at('people', ['Bob', 'Ann'])).toBe(
      note.replace('- Ann   # first\n- "Bob"\n', '- "Bob"\n- Ann   # first\n'),
    )
    expect(at('people', ['Al', 'Bob'])).toBe(note.replace('- Ann ', '- Al '))
    expect(at('summary', 'short')).toBe(note.replace(entries.summary!, 'summary: short\n'))
    expect(at('fresh', 'x')).toBe(note.replace('# at the end\n', '# at the end\nfresh: x\n'))
  })

  it('writes nothing for a value that is already there', () => {
    expect(setProperty(note, 'status', 'draft')).toBe(note)
    expect(setProperty(note, 'ratings', [1, 2])).toBe(note)
  })

  it('keeps Windows line endings, and gives them to a new line', () => {
    const windows = '---\r\n# c\r\nstatus: draft\r\ntags:\r\n  - a\r\n---\r\n\r\nBody\r\n'
    expect(setProperty(windows, 'status', 'done')).toBe(windows.replace('draft', 'done'))
    expect(setProperty(windows, 'tags', ['a', 'b'])).toBe(windows.replace('  - a\r\n', '  - a\r\n  - b\r\n'))
    expect(setProperty(windows, 'n', 1)).toBe(windows.replace('  - a\r\n', '  - a\r\nn: 1\r\n'))
    expect(setProperty('Body\r\n', 'n', 1)).toBe('---\r\nn: 1\r\n---\r\n\r\nBody\r\n')
  })

  it('sees the block behind a byte order mark, and keeps the mark first', () => {
    expect(setProperty('\uFEFF---\na: 1\nb: 2\n---\nBody\n', 'a', 3)).toBe('\uFEFF---\na: 3\nb: 2\n---\nBody\n')
    expect(setProperty('\uFEFFBody\n', 'a', 1)).toBe('\uFEFF---\na: 1\n---\n\nBody\n')
    expect(setProperty('\uFEFF---\na: 1\n---\nBody\n', 'a', undefined)).toBe('\uFEFFBody\n')
  })

  it('keeps comments in a list with their items', () => {
    const list = '---\ntags: # mine\n    # first\n    - "#a"\n    # second\n    - b # why\n    # last\nz: 1\n---\n'
    expect(setProperty(list, 'tags', ['a', 'c', 'd'])).toBe(list.replace('- b # why\n', '- c # why\n    - d\n'))
    expect(setProperty(list, 'tags', ['b'])).toBe(list.replace('    # first\n    - "#a"\n', ''))
    expect(setProperty(list, 'tags', [])).toBe('---\ntags: [] # mine\nz: 1\n---\n')
  })

  it('keeps a comment that is not about the removed property', () => {
    const headed = '---\n# People\n\n# the owner\na: 1\nb: 2\n---\n'
    expect(setProperty(headed, 'a', undefined)).toBe('---\n# People\nb: 2\n---\n')
    expect(setProperty('---\n# People\n\na: 1\n---\n', 'a', undefined)).toBe('---\n# People\n---\n')
  })

  it('does not let the text below become the properties', () => {
    const next = setProperty('---\na: 1\n---\n---\nb: 2\n---\n', 'a', undefined)
    expect(next).toBe('---\n---\n---\nb: 2\n---\n')
    expect(readProperties(next)).toEqual({})
  })
})

describe('refusing what cannot be changed safely', () => {
  const refuses = (block: string, key = 'a', reason = UNSAFE): void => {
    const source = `---\n${block}\n---\nBody\n`
    expect(editProperty(source, key, 'new'), block).toEqual({ source, refused: reason })
    expect(setProperty(source, key, 'new')).toBe(source)
  }

  it('refuses a block that is not `key: value` lines', () => {
    refuses('{a: 1}')
    refuses('- a')
    refuses('  a: 1')
    refuses('a: 1\njust text')
    refuses('a:\n\tb: 1', 'z')
    refuses('? a\n: 1')
    refuses('a: 1\rb: 2')
    refuses('a: 1\n- b')
    refuses('b:\n# a: |\n  the text of a', 'c')
  })

  it('refuses when nobody can say where a value ends', () => {
    refuses('b: "open\na: 1')
    refuses("b: 'open\na: 1\nc: it's'")
    refuses('b: [1,\na: 1')
    refuses('b:\n  - "open\na: 1')
    refuses('b:\n  c: {d: 1\na: 1')
  })

  it('refuses a value the parser does not read as YAML does', () => {
    refuses('a: *other')
    refuses('a: !!str 1')
    refuses('a: "caf\\u00e9"')
    refuses("a: [it's, b]")
    refuses("a: it's # a comment")
    refuses('a: "x" y')
    refuses('a: "one\n  two"', 'a', LINES)
    refuses('a: [1,\n  2]', 'a', LINES)
    refuses('a: [\n  1\n]', 'a', LINES)
    refuses('a:\n  one\n  two', 'a', LINES)
    refuses('a:\n  - one\n    two', 'a', LINES)
    refuses('a:\n  - b: 1\n    c: 2', 'a', LEVELS)
  })

  it('does not take text for a comment, in a value of several lines', () => {
    // Inside quotes and under `|`, a line that begins with # is text.
    refuses('a: "one\n  # two"', 'a', UNSAFE)
    refuses('a: [one,\n  # a comment\n  two]', 'a', LINES)
    refuses('a:\n  - "one\n    # two"', 'a', UNSAFE)
    refuses('a:\n  - one\n  - |\n    # two', 'a', LINES)
    expect([...lockedProperties('---\na:\n  - |\n    # x\nb: "x\n  # y"\n---\n').keys()]).toEqual(['a', 'b'])
  })

  it('reads on after an escaped quote', () => {
    // Shown without its end, the value would be cut there by the next edit.
    const source = '---\na: "5\\" pipe #2" # inches\nb: ["say \\"a", c]\n"k\\": x": 1\n---\n'
    expect(readProperties(source)).toEqual({ a: '5" pipe #2', b: ['say "a', 'c'], 'k": x': 1 })
    expect(lockedProperties(source).size).toBe(0)
    expect(setProperty(source, 'b', ['say "a', 'd'])).toBe(source.replace(', c]', ', d]'))
    expect(setProperty(source, 'a', 'x')).toBe(source.replace('"5\\" pipe #2"', 'x'))
  })

  it('leaves the blank lines that are part of a text with the text', () => {
    const source = '---\na:\n  b: |+\n    one\n\nc: 1\n---\n'
    expect(setProperty(source, 'c', undefined)).toBe(source.replace('c: 1\n', ''))
  })

  it('still changes the property next to one of those', () => {
    for (const other of ['b: "one\n  a: two"', 'b: [\n  1\n]', 'b: "caf\\u00e9"', 'b: |+\n  # x\n\n', "b: it's"]) {
      const source = `---\n${other}\na: 1\n---\nBody\n`
      expect(editProperty(source, 'a', 2), other).toEqual({ source: source.replace('a: 1', 'a: 2') })
    }
  })

  it('refuses a key that is there twice', () => {
    const reason = '"status" is there twice. Edit the properties in the text of the note.'
    refuses('status: a\nb: 1\nstatus: c', 'status', reason)
  })

  it('refuses a value that has no spelling', () => {
    for (const value of [Number.NaN, Number.POSITIVE_INFINITY, 'bell \u0007', { a: 1 }, [[1]]]) {
      const next = editProperty('---\na: 1\n---\n', 'a', value as number)
      expect(next).toEqual({ source: '---\na: 1\n---\n', refused: UNSAFE })
    }
    expect(setProperty('Body\n', '', 1)).toBe('Body\n')
    expect(setProperty('Body\n', '__proto__', 1)).toBe('Body\n')
  })

  it('refuses to remove tags that are read from another key', () => {
    // `tag: a` is shown as `tags`, and there is no `tags` line to take away.
    expect(editProperty('---\ntag: a\n---\n', 'tags', undefined).refused).toBe(UNSAFE)
    expect(setProperty('---\ntag: a\n---\n', 'tag', undefined)).toBe('')
  })

  it('names the properties one line cannot show in full', () => {
    const source =
      '---\na: 1\nb: [1, x]\nc:\n  d: 1\ne: |\n  one\nf: "one\\ntwo"\ng: [[Home]]\nh: "\\u00e9"\ni:\n  - x\n---\n'
    expect([...lockedProperties(source)]).toEqual([
      ['c', LEVELS],
      ['e', LINES],
      ['f', LINES],
      ['g', LEVELS],
      ['h', UNSAFE],
    ])
  })

  it('knows a property the parser does not read', () => {
    expect(hasProperty("---\nit's: 1\n---\n", "it's")).toBe(true)
    expect(hasProperty('---\na: 1\n---\n', 'constructor')).toBe(false)
  })
})

/* ------------------------------------------------------------------ *
 * Made-up blocks
 * ------------------------------------------------------------------ */

/** A small generator with a seed, so that a failure can be run again. */
function randomFrom(seed: number): <T>(from: readonly T[]) => T {
  let state = seed
  return (from) => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0
    return from[Math.floor((state / 2 ** 32) * from.length)]!
  }
}

describe('any block, any change', () => {
  const KEYS = ['a', 'b c', 'tags', 'aliases', 'title', '"d: e"', "'f #g'", 'h:i', '2024', 'Zoë', 'j-k', 'status']
  const VALUES = [
    ' x', ' 0012', ' 1.10', ' -3', ' true', '', ' ~', ' "q: \\"r\\" # s"', " 'it''s'", ' [1, 2]', ' [ a,"b, c",  3 ]',
    ' []', ' [[Home]]', ' {a: 1, b: "c"}', ' 2026-01-02', '   spaced   ', ' say it\'s', ' a: b', ' "\\u00e9"',
    ' \ttab', '\n  - a\n  - 2\n  - "c: d"', '\n- a\n-   true', '\n    # first\n    - a # one\n\n    - ~\n    # last',
    '\n  - a: 1\n    b: 2\n  - c', '\n  lat: 1.5\n  deep:\n    - "x\n      y"\n    - z',
    ' |\n  one\n\n    two: "\n  # three', ' >-\n  one\n  two', ' |+\n  one\n\n', ' "one\n  b: two"', ' [1,\n  2]',
    ' [\n  1\n]', ' plain\n  goes on', '\n  below', ' &anchor 1', ' *anchor',
  ] as const
  const COMMENTS = ['', '', '', '# note\n', '\n', '# head: 1\n\n# note "x\n']
  const WANTED: Parameters<typeof setProperty>[2][] = [
    undefined, null, 'done', '', 'a: b', 'a # b', "it's", 'say "x: y" # z', 'one\ntwo', '0012', '[x]', 'C:\\dir\\',
    7, -1.5, 1e21, false, [], ['a'], ['a', '2', 'c: d'], [1, 2, 3], ['b, c', 'a', 3], ["it's", null, true, 'x]'], ['two\nlines', '- a', ''],
  ]
  const NAMES = ['new', 'new name', 'k: l', '#m', "it's", '"n"', 'a', 'constructor']

  it('changes the one property, or nothing at all', () => {
    const counts = { changed: 0, refused: 0, same: 0 }
    for (let seed = 1; seed <= 4000; seed += 1) {
      const pick = randomFrom(seed)
      const ending = pick(['\n', '\n', '\r\n'])
      const mark = pick(['', '', '\uFEFF'])
      const keys = KEYS.filter(() => pick([true, false]))
      const entries = keys.map((key) => {
        const value = pick(VALUES)
        const beside = /^ [^[|>\n]*$/.test(value) && pick([true, false, false]) ? '  # beside' : ''
        return { key: key.replace(/^(["'])(.*)\1$/, '$2'), above: pick(COMMENTS), text: `${key}:${value}${beside}\n` }
      })
      const lines = (parts: readonly string[]): string => parts.join('').replaceAll('\n', ending)
      const open = mark + lines(['---\n'])
      const close = lines([pick(['', '# end\n']), '---\n', pick(['', '\n']), 'Body\n---\na: 9\n'])
      const source = open + lines(entries.map((one) => one.above + one.text)) + close

      const at = entries.findIndex((one) => one === pick(entries))
      const entry = entries[at]
      const others = (note: string, except: string): unknown[] =>
        entries.filter((one) => one.key !== except).map((one) => readProperties(note)[one.key])

      // One value.
      const key = entry && pick([true, true, false]) ? entry.key : 'fresh'
      const value = pick(WANTED)
      const next = editProperty(source, key, value)
      const label = `seed ${seed}: ${JSON.stringify(source)}, ${key} = ${JSON.stringify(value)}`
      if (next.refused !== undefined || next.source === source) {
        expect(next.source, label).toBe(source)
        counts[next.refused === undefined ? 'same' : 'refused'] += 1
      } else {
        counts.changed += 1
        const index = key === 'fresh' ? entries.length : at
        const front = entries.slice(0, index).map((one) => one.above + one.text)
        const back = entries.slice(index + 1).map((one) => one.above + one.text)
        if (value !== undefined && entry && key !== 'fresh') front.push(entry.above)
        const gone = value === undefined && entries.length === 1
        if (!gone) {
          expect(next.source.startsWith(open + lines(front)), label).toBe(true)
          const end = lines(back) + (key === 'fresh' ? close.slice(close.indexOf('---')) : close)
          expect(next.source.endsWith(end), label).toBe(true)
        }
        expect(others(next.source, key), label).toEqual(others(source, key))
        const read = readProperties(next.source)[key]
        if (value === undefined) expect(read, label).toBeUndefined()
        else if (key === 'tags' || key === 'aliases') expect(read, label).toEqual(roundTrip({ [key]: value })[key])
        else if (key === 'title') expect(read, label).toEqual(roundTrip({ title: value }).title)
        else expect(read, label).toEqual(value)
        // And once more is no change at all.
        if (value !== undefined) expect(setProperty(next.source, key, value), label).toBe(next.source)
      }

      // One name.
      if (!entry) continue
      const name = pick(NAMES)
      const renamed = editPropertyName(source, entry.key, name)
      if (renamed.refused !== undefined) {
        expect(renamed.source, label).toBe(source)
        continue
      }
      const head = open + lines(entries.slice(0, at).map((one) => one.above + one.text)) + lines([entry.above])
      const from = head.length + lines([entry.text]).length
      const tail = lines([entry.text.slice(entry.text.indexOf(':', entry.key.length))]) + source.slice(from)
      expect(renamed.source.startsWith(head) && renamed.source.endsWith(tail), `${label} renamed to ${name}`).toBe(true)
      expect(others(renamed.source, entry.key), label).toEqual(others(source, entry.key))
      expect(Object.hasOwn(readProperties(renamed.source), name), label).toBe(true)
    }
    // The made-up blocks must not be so strange that all of them are refused.
    expect(counts.changed).toBeGreaterThan(1500)
    expect(counts.refused).toBeGreaterThan(200)
  })
})
