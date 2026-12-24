import { describe, expect, it } from 'vitest'

import { addText, bodyStart, cutOut, findAgain, joinNotes, joinProperties } from './compose'
import { readProperties } from './markdown/frontmatter'

describe('joinProperties', () => {
  it('adds what is missing, in the characters it is written in', () => {
    const { text, differences, lost } = joinProperties('---\na: 1\n---\nText\n', '---\n# About it\nb:   "x" # why\nc:\n  - one\nd:\n  e: 1\n---\n')
    expect(text).toBe('---\na: 1\n# About it\nb:   "x" # why\nc:\n  - one\nd:\n  e: 1\n---\nText\n')
    expect({ differences, lost }).toEqual({ differences: [], lost: [] })
  })

  it('makes the block when there is none', () => {
    expect(joinProperties('Text\n', '---\na: 1\n---\n').text).toBe('---\na: 1\n---\n\nText\n')
  })

  it('keeps a value that is there, and says which one is left behind', () => {
    const joined = joinProperties('---\nstatus: done\nsame: 1\n---\n', '---\nstatus: todo\nsame: 1\n---\n')
    expect(joined.text).toBe('---\nstatus: done\nsame: 1\n---\n')
    expect(joined.differences).toEqual([{ key: 'status', from: 'todo', into: 'done' }])
  })

  it('gives a property without a value the one of the other note', () => {
    expect(readProperties(joinProperties('---\nstatus:\nb: 2\n---\n', '---\nstatus: todo\n---\n').text)).toEqual({ status: 'todo', b: 2 })
  })

  it('says which property it could not write', () => {
    const joined = joinProperties('---\na: 1\n---\n', '---\nb: &x\n  c: 1\nd: *x\n---\n')
    expect(joined.lost).toContain('b')
    expect(joined.text).toMatch(/^---\na: 1\n/)
  })

  it('puts the lists of names together, each name once', () => {
    const { text } = joinProperties('---\ntags: [a, B]\naliases: X\n---\n', '---\ntags: b c\naliases:\n  - Y\ncssclasses: wide\n---\n')
    expect(readProperties(text)).toEqual({ tags: ['a', 'B', 'c'], aliases: ['X', 'Y'], cssclasses: 'wide' })
  })
})

describe('addText', () => {
  it('puts it at the end or before the first line, one empty line apart', () => {
    expect(addText('One\n', '\n\nTwo\n\n', 'end')).toBe('One\n\nTwo\n')
    expect(addText('---\na: 1\n---\n\n\nOne\n', 'Two', 'start')).toBe('---\na: 1\n---\n\nTwo\n\nOne\n')
    expect(addText('', 'Two', 'start')).toBe('Two\n')
    expect(addText('---\na: 1\n---\n', 'Two', 'end')).toBe('---\na: 1\n---\n\nTwo\n')
    expect(addText('One', '  \n', 'end')).toBe('One')
  })

  it('keeps the indentation of the first line, as of code', () => {
    expect(addText('One', '\n    code\n', 'end')).toBe('One\n\n    code\n')
  })

  it('never makes properties of a text that begins with a line', () => {
    for (const into of ['', 'One\n']) {
      const text = addText(into, '---\nb: 2\n---\nTwo', 'start')
      expect(bodyStart(text)).toBe(0)
      expect(text).toContain('b: 2')
    }
  })
})

it('joinNotes joins the properties and the text', () => {
  expect(joinNotes('---\na: 1\n---\nOne\n', '---\nb: 2\n---\nTwo\n', 'end')).toBe('---\na: 1\nb: 2\n---\nOne\n\nTwo\n')
})

describe('cutOut', () => {
  const cut = (content: string, leave: string): string => {
    const start = content.indexOf('<')
    const end = content.indexOf('>') - 1
    return cutOut(content.replace(/[<>]/g, ''), start, end, leave)
  }

  it('leaves a link where the text was, and the blank ends of it as they are', () => {
    expect(cut('One\n<Two\n>Three', '[[B]]')).toBe('One\n[[B]]\nThree')
    expect(cut('One < two >three', '[[B]]')).toBe('One  [[B]] three')
  })

  it('leaves one empty line when nothing stays', () => {
    expect(cut('One\n\n<Two>\n\nThree', '')).toBe('One\n\nThree')
    expect(cut('<Two>\n\nThree', '')).toBe('Three')
    expect(cut('One <two> three', '')).toBe('One  three')
  })

  it('never makes properties of what is left', () => {
    expect(bodyStart(cut('<Two\n>---\na: 1\n---\n', ''))).toBe(0)
  })
})

it('findAgain finds a text that moved, and none that is there twice', () => {
  expect(findAgain('ab ab', 3, 'ab')).toBe(3)
  expect(findAgain('x ab', 0, 'ab')).toBe(2)
  expect(findAgain('ab ab', 1, 'ab')).toBeNull()
  expect(findAgain('x', 0, 'ab')).toBeNull()
})
