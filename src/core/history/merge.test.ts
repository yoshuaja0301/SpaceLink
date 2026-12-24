import { describe, expect, it } from 'vitest'

import { diffLines, splitLines } from './diff'
import { merge3, mergedText, mergeFile, textIn } from './merge'
import { below, edited, pick, randomFrom, randomText } from './testing'

const clean = (base: string, ours: string, theirs: string): string => {
  const merge = merge3(base, ours, theirs)
  expect(merge.conflicts).toBe(0)
  return mergedText(merge)
}

describe('merge3', () => {
  it('keeps what both sides did in different places', () => {
    expect(clean('a\nb\nc\nd\ne\n', 'A\nb\nc\nd\ne\n', 'a\nb\nc\nd\nE\nf\n')).toBe('A\nb\nc\nd\nE\nf\n')
  })

  it('has no conflict where both did the same', () => {
    expect(clean('a\nb\nc\nd\n', 'a\nX\nc\nd\n', 'a\nX\nc\nD\n')).toBe('a\nX\nc\nD\n')
  })

  it('leaves the place to the reader where both changed the same lines', () => {
    const merge = merge3('a\nb\nc\n', 'a\nours\nc\n', 'a\ntheirs\nc\n')
    expect(merge).toEqual({
      pieces: [{ text: 'a\n' }, { conflict: { ours: 'ours\n', theirs: 'theirs\n', base: 'b\n' } }, { text: 'c\n' }],
      conflicts: 1,
    })
    expect(mergedText(merge)).toBe('a\nours\nc\n')
    expect(mergedText(merge, new Set([0]))).toBe('a\ntheirs\nc\n')
  })

  it('takes changes on touching lines, or put in at one place, for a conflict', () => {
    expect(merge3('a\nb\nc\nd\n', 'a\nB\nc\nd\n', 'a\nb\nC\nd\n').conflicts).toBe(1)
    expect(merge3('a\nb\n', 'a\nours\nb\n', 'a\ntheirs\nb\n').conflicts).toBe(1)
    expect(merge3('a\nb\nc\nd\n', 'a\nB\nc\nd\n', 'a\nb\nc\nD\n').conflicts).toBe(0)
  })

  it('chooses for each conflict by itself', () => {
    const merge = merge3('1\nx\n2\nx\n3\n', 'a\nx\n2\nx\nc\n', 'A\nx\n2\nx\nC\n')
    expect(merge.conflicts).toBe(2)
    expect(mergedText(merge, new Set([1]))).toBe('a\nx\n2\nx\nC\n')
  })

  it('keeps CRLF, and a last line without an ending', () => {
    expect(clean('a\r\nb\r\nc\r\nd', 'A\r\nb\r\nc\r\nd', 'a\r\nb\r\nc\r\nd\r\ne')).toBe('A\r\nb\r\nc\r\nd\r\ne')
    expect(clean('', '', 'new')).toBe('new')
    expect(clean('old\n', '', 'old\n')).toBe('')
  })

  it('undoes what was just done to the letter, and nothing twice (2,000 random texts)', () => {
    const random = randomFrom(2)
    for (let round = 0; round < 2000; round += 1) {
      const before = randomText(random)
      const after = randomText(random)
      const other = randomText(random)
      // Right after the change, the undo is the text from before.
      expect(clean(after, after, before)).toBe(before)
      expect(clean(after, other, after)).toBe(other)
      expect(clean(after, other, other)).toBe(other)
      expect(mergedText(mergeFile('Plan.md', after, after, before))).toBe(before)
      expect(mergedText(mergeFile('Plan.md', after, other, after))).toBe(other)
      const merge = merge3(before, after, other)
      const mirror = merge3(before, other, after)
      expect(mirror.conflicts).toBe(merge.conflicts)
      if (merge.conflicts === 0) expect(mergedText(mirror)).toBe(mergedText(merge))
      // No line of either side is out of sight: it is in the text or in a conflict.
      const seen = merge.pieces.map((piece) => ('text' in piece ? piece.text : piece.conflict.ours + piece.conflict.theirs)).join('')
      for (const line of splitLines(after)) if (!before.includes(line)) expect(seen).toContain(line)
      for (const line of splitLines(other)) if (!before.includes(line)) expect(seen).toContain(line)
    }
  })

  it('gives exactly both changes when they are apart, and never without a word when they are not (2,000 random edits)', () => {
    const random = randomFrom(3)
    let apart = 0
    for (let round = 0; round < 2000; round += 1) {
      // Every line is another one, so that there is one right answer.
      const count = 3 + below(random, 12)
      const ending = pick(random, ['\n', '\r\n'])
      const lines = Array.from({ length: count }, (_, index) => `line ${index}${ending}`)
      const change = (who: string): { at: number; out: number; text: string } => {
        const at = below(random, count)
        return { at, out: below(random, count - at + 1), text: random() < 0.7 ? `${who} ${round}${ending}` : '' }
      }
      const apply = (changes: { at: number; out: number; text: string }[]): string => {
        const result = [...lines]
        const real = changes.filter(({ out, text }) => out > 0 || text !== '')
        for (const { at, out, text } of real.sort((a, b) => b.at - a.at)) result.splice(at, out, ...(text ? [text] : []))
        return result.join('')
      }
      const [one, two] = [change('ours'), change('theirs')]
      const nothing = [one, two].some(({ out, text }) => out === 0 && text === '')
      const merge = merge3(lines.join(''), apply([one]), apply([two]))
      if (nothing || one.at + one.out < two.at || two.at + two.out < one.at) {
        apart += 1
        expect(merge.conflicts).toBe(0)
        expect(mergedText(merge)).toBe(apply([one, two]))
      } else if (apply([one]) !== apply([two])) {
        expect(merge.conflicts).toBe(1)
        expect(mergedText(merge)).toBe(apply([one]))
        expect(mergedText(merge, new Set([0]))).toBe(apply([two]))
      }
    }
    expect(apart).toBeGreaterThan(300)
  })

  it('keeps every line typed since when a change before it is undone (2,000 random edits)', () => {
    const random = randomFrom(4)
    for (let round = 0; round < 2000; round += 1) {
      const before = randomText(random)
      const after = edited(random, before, () => `ai ${random()}\n`)
      const now = edited(random, after, () => `typed ${random()}\n`)
      const text = mergedText(merge3(after, now, before))
      for (const typed of now.match(/typed [\d.e-]+/g) ?? []) expect(text).toContain(typed)
      // And only the reader's choice takes any of it away.
      if (merge3(after, now, before).conflicts === 0 && diffLines(after, now).length === 0) expect(text).toBe(before)
    }
  })
})

describe('mergeFile', () => {
  it('takes a canvas that would be no JSON for one conflict', () => {
    const base = '{"nodes":[\n"a",\n"b",\n"c"\n]}'
    // The one takes the last node out, the other the first two: each is JSON, both together end in a comma.
    const ours = '{"nodes":[\n"c"\n]}'
    const theirs = '{"nodes":[\n"a",\n"b"\n]}'
    const merge = mergeFile('Plan.canvas', base, ours, theirs)
    expect(merge).toEqual({ pieces: [{ conflict: { ours, theirs, base } }], conflicts: 1 })
  })

  it('merges a canvas that stays one, and leaves everything else to merge3', () => {
    const base = '{\n"a":1,\n"b":2,\n"c":3,\n"d":4\n}\n'
    const merge = mergeFile('Plan.canvas', base, base.replace('1', '9'), base.replace('4', '8'))
    expect(mergedText(merge)).toBe('{\n"a":9,\n"b":2,\n"c":3,\n"d":8\n}\n')
    expect(mergeFile('Note.md', '{\nb\nc\n', 'x\nb\nc\n', '{\nb\ny\n').conflicts).toBe(0)
  })
})

describe('mergeFile, for a canvas', () => {
  const card = (id: string, x: number, text = id) => `{"id":"${id}","type":"text","text":"${text}","x":${x},"y":0,"width":200,"height":100}`
  const canvas = (...cards: string[]) => `{\n\t"nodes":[\n\t\t${cards.join(',\n\t\t')}\n\t],\n\t"edges":[]\n}`
  const before = canvas(card('a', 0), card('b', 300))
  const after = canvas(card('a', 0, 'by the AI'), card('b', 300))

  it('takes back what was done to one card, and leaves the card on the next line where it was put since', () => {
    const merge = mergeFile('Plan.canvas', after, canvas(card('a', 0, 'by the AI'), card('b', 340)), before)
    expect(merge.conflicts).toBe(0)
    expect(mergedText(merge)).toBe(canvas(card('a', 0), card('b', 340)))
  })

  it('takes a new card away though one more was made behind it', () => {
    const merge = mergeFile('Plan.canvas', canvas(card('a', 0), card('n', 600)), canvas(card('a', 0), card('n', 600), card('mine', 900)), canvas(card('a', 0)))
    expect(mergedText(merge)).toBe(canvas(card('a', 0), card('mine', 900)))
  })

  it('asks when the same card was worked on since, and when that is a card the change made', () => {
    const typed = canvas(card('a', 0, 'typed since'), card('b', 300))
    expect(mergeFile('Plan.canvas', after, typed, before).conflicts).toBe(1)
    const made = canvas(card('a', 0), card('n', 600))
    expect(mergeFile('Plan.canvas', made, canvas(card('a', 0), card('n', 600, 'typed since')), canvas(card('a', 0))).conflicts).toBe(1)
  })
})

describe('mergeFile, for a base', () => {
  const base = 'views:\n  - type: table\n    name: Shelf\n    order:\n      - file.name\n      - status\n    limit: 5\n'

  it('merges what two have changed in other places', () => {
    const merge = mergeFile('Books.base', base, base.replace('Shelf', 'Books'), base.replace('5', '9'))
    expect(merge.conflicts).toBe(0)
    expect(mergedText(merge)).toBe(base.replace('Shelf', 'Books').replace('5', '9'))
  })

  it('takes one that could not be read any more for one conflict', () => {
    // Each adds a limit in its own place: apart they are read, together the key is there twice.
    const plain = base.replace('    limit: 5\n', '')
    const ours = plain.replace('    order:', '    limit: 5\n    order:')
    const theirs = `${plain}    limit: 9\n`
    for (const path of ['Books.base', 'Lists/BOOKS.BASE']) {
      expect(mergeFile(path, plain, ours, theirs)).toEqual({ pieces: [{ conflict: { ours, theirs, base: plain } }], conflicts: 1 })
    }
    // The same in a note is nobody's business.
    expect(mergeFile('Books.md', plain, ours, theirs).conflicts).toBe(0)
  })

  it('leaves a choice line by line only where either choice can be read', () => {
    const merge = mergeFile('Books.base', base, base.replace('5', '6'), base.replace('5', '7'))
    expect(merge.conflicts).toBe(1)
    expect(merge.pieces.length).toBeGreaterThan(1)
  })
})

describe('mergeFile, when a side has all its lines end another way', () => {
  const crlf = (text: string): string => text.replace(/\n/g, '\r\n')
  // An AI wrote the whole note anew with `\n`, as most do, and a person wrote on in that.
  const before = 'one\ntwo\nthree\nfour\nfive\n'
  const after = 'one\nTWO\nthree\nfour\nfive\n'
  const now = 'one\nTWO\nthree\nfour\nfive, and more\n'
  const undone = 'one\ntwo\nthree\nfour\nfive, and more\n'

  it('takes that back as well, and only the lines that say something else are compared', () => {
    const merge = mergeFile('Plan.md', after, now, crlf(before))
    expect(merge.conflicts).toBe(0)
    expect(mergedText(merge)).toBe(crlf(undone))
  })

  it('keeps the ending somebody gave it since', () => {
    expect(mergedText(mergeFile('Plan.md', after, crlf(now), before))).toBe(crlf(undone))
    expect(mergedText(mergeFile('Plan.md', crlf(after), now, crlf(before)))).toBe(undone)
  })

  it('shows the places in the ending they will have', () => {
    const merge = mergeFile('Plan.md', after, now.replace('TWO', '2'), crlf(before))
    expect(merge.pieces[1]).toEqual({ conflict: { ours: '2\r\n', theirs: 'two\r\n', base: 'TWO\r\n' } })
  })

  it('learns nothing from a text of one line', () => {
    expect(mergedText(mergeFile('Plan.md', 'a\r\nb', 'a\r\nb\r\nc', 'a\r\nb'))).toBe('a\r\nb\r\nc')
    expect(mergeFile('Plan.md', crlf(after), crlf(after), 'one')).toEqual(merge3(crlf(after), crlf(after), 'one'))
    expect(mergedText(mergeFile('Plan.md', 'one', 'one', 'one\r\ntwo\r\n'))).toBe('one\r\ntwo\r\n')
  })

  it('leaves a text with a mix of endings to the letter', () => {
    const mixed = 'one\r\ntwo\nthree\nfour\nfive\n'
    expect(mergedText(mergeFile('Plan.md', mixed, mixed, before))).toBe(before)
    expect(mergedText(mergeFile('Plan.md', mixed, `${mixed}six\n`, mixed.replace('two', '2')))).toBe(`${mixed.replace('two', '2')}six\n`)
  })
})

describe('textIn', () => {
  it('keeps a byte order mark, and knows what is no text', () => {
    expect(textIn(new TextEncoder().encode('\uFEFFä\r\n'))).toBe('\uFEFFä\r\n')
    expect(textIn(new Uint8Array([0x89, 0x50, 0x4e, 0x47]))).toBeNull()
  })
})
