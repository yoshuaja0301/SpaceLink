import { describe, expect, it } from 'vitest'

import { slideAt, slidesOf, splitSlides } from './slides'

describe('splitSlides', () => {
  it('begins a slide at a line of only three dashes between empty lines', () => {
    expect(splitSlides('# One\n\n---\n\n# Two\n\ntext\n\n---\n\nThree\n')).toEqual(['# One', '# Two\n\ntext', 'Three'])
  })

  it('leaves the properties out', () => {
    expect(splitSlides('---\ntitle: A\n---\n\n# One\n\n---\n\nTwo')).toEqual(['# One', 'Two'])
    expect(splitSlides('---\ntitle: A\n---\n')).toEqual([])
  })

  it.each([
    ['a heading underlined with dashes', 'Title\n---\n\ntext'],
    ['a line with text right below it', 'a\n\n---\nb'],
    ['stars, and more than three dashes', 'a\n\n***\n\nb\n\n-----\n\nc'],
    ['code', 'a\n\n```\n\n---\n\n```\n\nb'],
    ['code that is indented', 'a\n\n    x\n\n    ---\n\nb'],
    ['a formula', 'a\n\n$$\nx\n\n---\n\ny\n$$\n\nb'],
    ['a comment', 'a\n\n%%\n\n---\n\n%%\n\nb'],
    ['a quote', 'a\n\n> b\n>\n> ---\n>\n> c'],
  ])('does not divide at %s', (_what, note) => {
    expect(splitSlides(note)).toEqual([note])
  })

  it('takes any kind of line end, and dashes with spaces after them', () => {
    expect(splitSlides('a\r\n\r\n---  \r\n\r\nb\r\n')).toEqual(['a', 'b'])
  })

  it('makes no slide of nothing', () => {
    expect(splitSlides('')).toEqual([])
    expect(splitSlides(' \n\n')).toEqual([])
    expect(splitSlides('%% only a remark %%')).toEqual([])
    expect(splitSlides('a\n\n---\n\n---\n\nb\n\n---\n')).toEqual(['a', 'b'])
  })
})

describe('slideAt', () => {
  const note = '---\nx: 1\n---\nfirst\n\n---\n\nsecond\n\n---\n\nthird'
  const at = (text: string): number => slideAt(slidesOf(note), note.indexOf(text))

  it('is the slide the cursor is in', () => {
    expect([at('x: 1'), at('first'), at('second'), at('third'), slideAt(slidesOf(note), note.length)]).toEqual([0, 0, 1, 2, 2])
    expect(slideAt([], 5)).toBe(0)
  })
})
