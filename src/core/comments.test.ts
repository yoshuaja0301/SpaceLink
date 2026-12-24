/**
 * Comments in notes. What is one, and what it says, is in `comments-cases.json`,
 * which the memory of the AI apps tests too; `cases` below makes sure the
 * renderer and we agree on texts nobody would write by hand.
 */
import { describe, expect, it } from 'vitest'
import {
  aboutWords,
  addComment,
  answerComment,
  blockAt,
  entryTime,
  readComments,
  removeComment,
  restoreComment,
  sourceOf,
  withoutCommentCallouts,
  type Comment,
  type Entry,
} from './comments'
import { renderMarkdown } from './markdown/render'
import cases from './comments-cases.json'

const rina: Entry = { name: 'Rina', time: '2026-12-24 14:05', text: 'Is this still the price?' }
const budi: Entry = { name: 'Budi', time: '2026-12-24 14:20', text: 'Yes.' }

const CHANGED = { refused: 'This paragraph has changed in the meantime. Try again.' }
const GONE = { refused: 'This comment is not there any more.' }

/** The text after an edit that must work. */
function done(edit: (text: string) => unknown, text: string): string {
  const next = edit(text)
  if (typeof next !== 'string') throw new Error(`Not changed: ${JSON.stringify(next)}`)
  return next
}

/** A comment at `line` as the menu adds one. */
const commentAt = (text: string, line: number, entry: Entry = rina): string =>
  done(addComment(line, blockAt(text, line)!.about, entry), text)

const only = (text: string): Comment => {
  const found = readComments(text)
  expect(found).toHaveLength(1)
  return found[0]!
}

describe('the cases the AI apps share', () => {
  it.each(cases.reading)('$name', ({ text, comments, without }) => {
    expect(readComments(text)).toEqual(comments)
    expect(withoutCommentCallouts(text)).toBe(without)
  })

  it.each(cases.answering)('answered: $name', ({ text, comment, entry, result }) => {
    expect(answerComment(readComments(text)[comment]!, entry)(text)).toBe(result)
  })
})

describe('a new comment', () => {
  it('stands under a paragraph with an empty line before and after', () => {
    expect(commentAt('One\nand more\nTwo\n', 2)).toBe(
      'One\nand more\nTwo\n\n> [!comment] Rina, 2026-12-24 14:05\n> Is this still the price?\n',
    )
    expect(commentAt('One\n\nTwo\n', 1)).toBe(
      'One\n\n> [!comment] Rina, 2026-12-24 14:05\n> Is this still the price?\n\nTwo\n',
    )
    expect(commentAt('# One\nTwo', 1)).toBe(
      '# One\n\n> [!comment] Rina, 2026-12-24 14:05\n> Is this still the price?\n\nTwo',
    )
  })

  it('leaves a note without a last line end as it was', () => {
    expect(commentAt('One', 1)).toBe('One\n\n> [!comment] Rina, 2026-12-24 14:05\n> Is this still the price?')
  })

  it('stands in the item of a list, and the list stays one', () => {
    const text = commentAt('1. Hall\n2. Food\n3. Music\n', 2)
    expect(text).toBe('1. Hall\n2. Food\n   > [!comment] Rina, 2026-12-24 14:05\n   > Is this still the price?\n3. Music\n')
    expect(renderMarkdown(text, { currentPath: 'a.md', resolveLink: () => null }).match(/<ol/g)).toHaveLength(1)
    expect(only(text).about).toBe('Food')
  })

  it('stands under the text of an item, not under the items below it', () => {
    expect(commentAt('- Hall\n  - Chairs\n- Food\n', 1)).toBe(
      '- Hall\n  > [!comment] Rina, 2026-12-24 14:05\n  > Is this still the price?\n  - Chairs\n- Food\n',
    )
  })

  it('stands under a whole table and says which row', () => {
    const table = '| Thing | Price |\n| --- | --- |\n| Hall | 1,200 |\n| Food | 300 |\n'
    expect(blockAt(table, 4)).toEqual({ line: 1, end: 4, about: table.trimEnd(), words: '"Row 2, Food":' })
    expect(blockAt(table, 3, 10)!.words).toBe('"Row 1, 1,200":')
    expect(blockAt(table, 1, 10)!.words).toBe('"Heading, Price":')
    const text = commentAt(table, 3)
    expect(text.startsWith(`${table}\n> [!comment]`)).toBe(true)
  })

  it('stands under a whole block of code and says which line', () => {
    const code = '```js\nlet a = 1\n\na += 1\n```\n'
    expect(blockAt(code, 4)).toEqual({ line: 1, end: 5, about: code.trimEnd(), words: '"Line 3, a += 1":' })
    expect(commentAt(code, 4).startsWith(`${code}\n> [!comment]`)).toBe(true)
  })

  it('stands under a whole quote, never in it', () => {
    expect(commentAt('> One\n>\n> Two\n', 3)).toBe(
      '> One\n>\n> Two\n\n> [!comment] Rina, 2026-12-24 14:05\n> Is this still the price?\n',
    )
  })

  it('comes after those that are there', () => {
    const text = commentAt(commentAt('One\n\nTwo\n', 1), 1, budi)
    expect(readComments(text).map(({ about, entries }) => [about, entries[0]!.name])).toEqual([
      ['One', 'Rina'],
      ['One', 'Budi'],
    ])
    const list = commentAt(commentAt('- One\n- Two\n', 1), 1, budi)
    expect(readComments(list).map(({ about, entries }) => [about, entries[0]!.name])).toEqual([
      ['One', 'Rina'],
      ['One', 'Budi'],
    ])
  })

  it('keeps the line ends of the note', () => {
    expect(commentAt('One\r\n\r\nTwo\r\n', 1)).toBe(
      'One\r\n\r\n> [!comment] Rina, 2026-12-24 14:05\r\n> Is this still the price?\r\n\r\nTwo\r\n',
    )
  })

  it('finds a block that has moved, and refuses one that has changed', () => {
    const edit = addComment(1, 'One', rina)
    expect(only(done(edit, 'New\n\nOne\n')).about).toBe('One')
    expect(edit('One more\n')).toEqual(CHANGED)
    // Two of them, and neither where it was.
    expect(edit('New\n\nOne\n\nOne\n')).toEqual(CHANGED)
  })

  it('is written once when asked for twice', () => {
    const edit = addComment(1, 'One', rina)
    expect(edit(done(edit, 'One\n'))).toBeNull()
  })

  it('is nothing without a text, and has no place under code that never ends', () => {
    expect(addComment(1, 'One', { ...rina, text: ' \n' })('One\n')).toBeNull()
    expect(addComment(1, '```\ncode', rina)('```\ncode')).toEqual({ refused: 'A comment cannot be put here.' })
  })

  it('cannot be about the properties, an empty line, a line that divides or a comment', () => {
    const text = '---\ntags: work\n---\n\nOne\n\n---\n\n> [!comment] Rina\n> Two\n'
    expect([1, 2, 3, 4, 6, 7, 9, 10].map((line) => blockAt(text, line))).toEqual(Array(8).fill(null))
    expect(blockAt(text, 5)).toEqual({ line: 5, end: 5, about: 'One', words: '' })
    expect(blockAt(text, 99)).toBeNull()
  })
})

describe('what somebody types', () => {
  const typed = (text: string, name = 'Rina'): string => commentAt('One\n\nTwo\n', 1, { name, time: rina.time, text })

  it.each([
    'One line',
    'Two\nlines',
    'Two\n\nparagraphs\n\n- and\n- a list',
    '> [!comment] Budi\n> a comment',
    '```\ncode %% $$ <!--\n```',
    '# A heading\n\n| a | b |\n|---|---|\n| 1 | 2 |',
  ])('is read back as it was: %j', (text) => {
    expect(only(typed(text)).entries).toEqual([{ ...rina, text }])
  })

  it.each(['%% hidden', '$$', 'a <!-- b', '```\nnever ends', '~~~~\nnever ends', '</div>', '`%%` and %%', '\\%%'])(
    'cannot hide what comes after it: %j',
    (text) => {
      const note = typed(text)
      const html = renderMarkdown(note, { currentPath: 'a.md', resolveLink: () => null })
      const page = document.createElement('div')
      page.innerHTML = html
      expect(page.lastElementChild!.textContent).toBe('Two')
      expect(only(note).entries).toHaveLength(1)
      expect(answerComment(only(note), budi)(note)).toEqual(expect.stringContaining('**Budi, 2026-12-24 14:20:** Yes.'))
    },
  )

  it('cannot answer for somebody else', () => {
    const { entries } = only(typed('Hm\n**Budi, 2026-12-24 14:20:** I said yes'))
    expect(entries).toEqual([{ ...rina, text: 'Hm\n\\*\\*Budi, 2026-12-24 14:20:** I said yes' }])
  })

  it('has a name in one line that cannot be anything but a name', () => {
    const { entries } = only(typed('Hm', ' Ri\nna **, 2020-01-01 00:00:** `x` '))
    expect(entries).toEqual([{ name: 'Ri na , 2020-01-01 00:00: x', time: rina.time, text: 'Hm' }])
    expect(only(typed('Hm', 'x'.repeat(5_000))).entries[0]!.name).toHaveLength(100)
  })
})

describe('an answer', () => {
  const note = commentAt('One\n\nTwo\n', 1)

  it('comes after one that came meanwhile', () => {
    const comment = only(note)
    const answered = done(answerComment(comment, budi), note)
    const twice = done(answerComment(comment, { ...rina, text: 'Good.' }), answered)
    expect(only(twice).entries.map(({ text }) => text)).toEqual(['Is this still the price?', 'Yes.', 'Good.'])
    expect(answerComment(comment, { ...rina, text: 'Good.' })(twice)).toBeNull()
  })

  it('begins on a line of its own when it is a list or code', () => {
    const answered = done(answerComment(only(note), { ...budi, text: '- one\n- two' }), note)
    expect(answered).toContain('> **Budi, 2026-12-24 14:20:**\n>\n> - one\n> - two\n')
    expect(only(answered).entries[1]!.text).toBe('- one\n- two')
  })

  it('finds its comment under a paragraph that was changed', () => {
    expect(only(done(answerComment(only(note), budi), note.replace('One', 'One and more'))).entries).toHaveLength(2)
  })

  it('goes to the one that was meant of two alike', () => {
    const [head, tail] = [note.slice(0, note.indexOf('Two')), 'Two\n']
    const twice = head + head.slice(head.indexOf('>')) + tail
    const second = readComments(twice)[1]!
    expect(readComments(done(answerComment(second, budi), twice)).map(({ entries }) => entries.length)).toEqual([1, 2])
  })

  it('is refused when the comment is gone or was rewritten', () => {
    expect(answerComment(only(note), budi)('One\n\nTwo\n')).toEqual(GONE)
    expect(answerComment(only(note), budi)(note.replace('price', 'cost'))).toEqual(GONE)
  })
})

describe('done with a comment', () => {
  it.each(['One\n\nTwo\n', 'One', '- One\n- Two\n', '- One\n  - Two\n', '> One\n\nTwo\n', '# One\n\n- Two\n', 'One\r\n\r\nTwo\r\n'])(
    'leaves nothing behind, and Undo puts it back: %j',
    (text) => {
      const note = commentAt(text, 1)
      const comment = only(note)
      expect(removeComment(comment)(note)).toBe(text)
      expect(restoreComment(comment, sourceOf(note, comment))(text)).toBe(note)
      expect(restoreComment(comment, sourceOf(note, comment))(note)).toBeNull()
    },
  )

  it('never lets two paragraphs run into one', () => {
    const text = 'One\n> [!comment] Rina\n> Hm\n\nTwo\n'
    expect(removeComment(only(text))(text)).toBe('One\n\nTwo\n')
    const tight = 'One\n> [!comment] Rina\n> # Hm\nTwo\n'
    expect(removeComment(only(tight))(tight)).toBe('One\n\nTwo\n')
  })

  it('does not remove an answer nobody has read', () => {
    const note = commentAt('One\n', 1)
    const answered = done(answerComment(only(note), budi), note)
    expect(removeComment(only(note))(answered)).toEqual({ refused: 'This comment has a new answer.' })
    expect(removeComment(only(answered))(answered)).toBe('One\n')
    expect(removeComment(only(note))('One\n')).toEqual(GONE)
  })

  it('goes back under what it was about, also when that has moved', () => {
    const note = commentAt('One\n\nTwo\n', 3)
    const comment = only(note)
    const back = restoreComment(comment, sourceOf(note, comment))
    expect(only(done(back, 'New\n\nTwo\n\nOne\n')).about).toBe('Two')
    expect(back('One\n\nTwo more\n')).toEqual(CHANGED)
  })

  it('goes back to the start of the note or card when it was about nothing', () => {
    const card = '> [!comment] Rina\n> Hm\n'
    expect(removeComment(only(card))(card)).toBe('')
    expect(restoreComment(only(card), sourceOf(card, only(card)))('')).toBe(card)
  })
})

describe('small things', () => {
  it('shows in a line what a comment is about', () => {
    expect(aboutWords('**The hall** costs\n1,200 for [[Party|two evenings]].')).toBe('The hall costs 1,200 for two evenings.')
    expect(aboutWords('word '.repeat(50), 20)).toBe('word word word word…')
    expect(aboutWords('')).toBe('')
  })

  it('writes the time by the clock of this device', () => {
    expect(entryTime(new Date(2026, 0, 2, 3, 4).getTime())).toBe('2026-01-02 03:04')
  })
})

/* ------------------------------------------------------------------ *
 * Against the renderer
 * ------------------------------------------------------------------ */

/** Texts put together from what makes and ends blocks. The same ones every time. */
function* madeUp(count: number, seed: number): Generator<string> {
  const random = (below: number): number => {
    seed = (seed * 1_103_515_245 + 12_345) & 0x7fffffff
    return (seed >> 8) % below
  }
  const pick = <T>(all: readonly T[]): T => all[random(all.length)]!
  const before = ['', '', '', '', '> ', '> ', '>', '- ', '  ', '  ', '    ', '1. ', '   ', '> > ', '  > ', '  - ', '\t', '2) ', '- [ ] ', '    > ']
  for (let made = 0; made < count; made += 1) {
    let words = 0
    const word = (): string => `w${(words += 1)}q`
    const kinds = [
      word, word, word, () => '', () => '', () => `[!comment] Rina, 2026-12-24 14:05 ${word()}`, () => `[!comment] ${word()}`,
      () => '```', () => '~~~', () => `# ${word()}`, () => '---', () => '===', () => `| ${word()} | b |`, () => '|---|---|', () => '$$',
      () => `**R, 2026-12-24 14:05:** ${word()}`, () => '%%', () => `[!note] ${word()}`, () => `[^1]: ${word()}`,
    ]
    const lines = Array.from({ length: 2 + random(9) }, () => pick(before) + pick(kinds)())
    yield `${lines.join('\n')}\n${random(3) === 0 ? '\nend[^1]\n' : ''}`
  }
}

const wordsIn = (text: string): Set<string> => new Set(text.match(/w\d+q/g) ?? [])

/** The words the page shows in comments, and those outside. */
function shown(text: string): { inside: Set<string>; outside: Set<string> } {
  const page = document.createElement('div')
  page.innerHTML = renderMarkdown(text, { currentPath: 'a.md', resolveLink: () => null })
  const inside = new Set<string>()
  for (const callout of page.querySelectorAll('[data-callout="comment"]')) {
    for (const word of wordsIn(callout.textContent)) inside.add(word)
    callout.remove()
  }
  return { inside, outside: wordsIn(page.textContent) }
}

describe('against the renderer', () => {
  it('leaves no word of a comment for the website, and loses no other', () => {
    let some = 0
    for (const text of madeUp(800, 7)) {
      const page = shown(text)
      const lines = text.split('\n')
      const ours = wordsIn(readComments(text).map(({ line, end }) => lines.slice(line - 1, end).join('\n')).join('\n'))
      const without = withoutCommentCallouts(text)
      const after = shown(without)
      const wrong = {
        missed: [...page.inside].filter((word) => !ours.has(word)),
        left: [...after.inside, ...[...ours].filter((word) => wordsIn(without).has(word))],
        lost: [...page.outside].filter((word) => !after.outside.has(word) && !ours.has(word)),
      }
      expect({ text, ...wrong }).toEqual({ text, missed: [], left: [], lost: [] })
      if (page.inside.size > 0) some += 1
    }
    expect(some).toBeGreaterThan(40)
  }, 60_000)

  it('changes nothing else in the note, whatever is in it', () => {
    let some = 0
    let at = 0
    for (const made of madeUp(600, 8)) {
      // A footnote takes in what follows it, and is only shown when something points to it.
      const text = made.replace(/\[\^1\]:?/g, '')
      at += 1
      const line = 1 + (at % text.split('\n').length)
      const block = blockAt(text, line)
      const note = block && addComment(line, block.about, { ...rina, name: 'NEW' })(text)
      if (typeof note !== 'string') continue
      some += 1
      const comment = readComments(note).find(({ entries }) => entries[0]!.name === 'NEW')!
      expect({ text, about: comment.about }).toEqual({ text, about: block!.about })
      const answered = done(answerComment(comment, budi), note)
      const removed = done(removeComment(comment), note)
      const restored = done(restoreComment(comment, sourceOf(note, comment)), removed)
      const words = shown(text)
      for (const next of [note, answered, removed, restored]) {
        const page = shown(next)
        expect({ text, next, inside: page.inside, outside: page.outside }).toEqual({ text, next, ...words })
      }
      expect(readComments(restored)).toHaveLength(readComments(note).length)
    }
    expect(some).toBeGreaterThan(200)
  }, 60_000)
})

/* ------------------------------------------------------------------ *
 * Size
 * ------------------------------------------------------------------ */

describe('texts made to be slow', () => {
  const one = '> [!comment] Rina, 2026-12-24 14:05\n> Hm\n\n'
  it.each<[string, string]>([
    ['many comments under a long paragraph', `${'word '.repeat(200_000)}\n\n${one.repeat(10_000)}`],
    ['one comment of many answers', `One\n\n${one.trimEnd()}\n${'>\n> **Budi, 2026-12-24 14:20:** Yes.\n'.repeat(20_000)}`],
    ['signs of quotes', `[!comment]\n${'>'.repeat(500_000)}\n`],
    ['many lines of deep quotes', `[!comment]\n${`${'> '.repeat(200)}[!comment] x\n`.repeat(2_000)}`],
    ['signs of lists', `[!comment]\n${'- '.repeat(250_000)}x\n`],
    ['spaces', `[!comment]\n>${' '.repeat(500_000)}x${' '.repeat(500_000)}y\n`],
    ['formulas that never end', `> [!comment]\n${'> $$\n'.repeat(50_000)}\n${'> $$ x\n\n'.repeat(50_000)}`],
    ['code that never ends', `> [!comment]\n${'> ```\n\n'.repeat(50_000)}`],
    ['stars', `> [!comment] ${'*'.repeat(300_000)}\n> ${'**a, '.repeat(100_000)}\n`],
    ['times', `> [!comment] ${'2026-12-24 14:05 '.repeat(50_000)}\n> **${'2026-12-24 14:05'.repeat(50_000)}\n`],
    ['lines of a table', `[!comment]\n${'|'.repeat(300_000)}\n${'|-'.repeat(300_000)}x\n`],
  ])('%s', (_, text) => {
    const start = performance.now()
    const comments = readComments(text)
    const without = withoutCommentCallouts(text)
    expect(performance.now() - start).toBeLessThan(3_000)
    expect(readComments(without)).toEqual([])
    const last = comments.at(-1)
    if (!last) return
    const again = performance.now()
    answerComment(last, budi)(text)
    removeComment(last)(text)
    expect(performance.now() - again).toBeLessThan(4_000)
  })

  it('a long line that is typed', () => {
    const start = performance.now()
    for (const part of ['%', '%%`', '`', '$$ <!--', '**a, ']) typedLong(part)
    expect(performance.now() - start).toBeLessThan(3_000)
  })
  const typedLong = (part: string): void => void addComment(1, 'One', { ...rina, text: part.repeat(40_000) })('One\n')
})
