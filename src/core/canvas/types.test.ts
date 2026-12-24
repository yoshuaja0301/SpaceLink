import { describe, expect, it } from 'vitest'

import { arrow, card } from './testing'
import { addressOf, colorOf, hasArrow, kindOf, newCanvasId, sideOf, textIn } from './types'

describe('what a file may hold', () => {
  it('lets only colours of the format through', () => {
    for (const color of ['1', '6', '#FF0000', '#abc']) expect(colorOf(card('a', 0, 0, { color }))).toBe(color)
    for (const color of [
      '0',
      '7',
      'red',
      'url(https://a.example/x)',
      '#ff0000;background:url(x)',
      '#12345',
      '1\n',
      '',
      3,
      null,
      ['1'],
      {},
    ])
      expect(colorOf(card('a', 0, 0, { color }))).toBeNull()
    expect(colorOf(card('a'))).toBeNull()
  })

  it('lets only web addresses through', () => {
    const address = (url: unknown): string | null => addressOf(card('a', 0, 0, { url }))
    expect(address('https://example.com/a?b#c')).toBe('https://example.com/a?b#c')
    expect(address('http://example.com')).toBe('http://example.com/')
    for (const url of [
      'javascript:alert(1)',
      ' java\nscript:alert(1)',
      'data:text/html,x',
      'file:///etc/passwd',
      '//a.example',
      'a',
      '',
      7,
      null,
      undefined,
    ])
      expect(address(url)).toBeNull()
  })

  it('takes what is no text for no text', () => {
    expect(textIn(card('a', 0, 0, { text: 7 }), 'text')).toBe('')
    expect(textIn(card('a'), 'constructor')).toBe('')
    expect(textIn(card('a'), 'text')).toBe('card a')
  })

  it('knows the kinds, the sides and the heads', () => {
    expect(kindOf(card('a'))).toBe('text')
    for (const type of ['sticker', 'toString', undefined, 4]) expect(kindOf(card('a', 0, 0, { type }))).toBe('unknown')
    const edge = arrow('e', 'a', 'b', { fromSide: 'left', toSide: 'inside' })
    expect([sideOf(edge, 'from'), sideOf(edge, 'to')]).toEqual(['left', null])
    expect([hasArrow(edge, 'from'), hasArrow(edge, 'to')]).toEqual([false, true])
    const turned = arrow('e', 'a', 'b', { fromEnd: 'arrow', toEnd: 'none' })
    expect([hasArrow(turned, 'from'), hasArrow(turned, 'to')]).toEqual([true, false])
  })

  it('makes ids of 16 characters', () => {
    const ids = Array.from({ length: 500 }, newCanvasId)
    expect(new Set(ids).size).toBe(500)
    for (const id of ids) expect(id).toMatch(/^[0-9a-f]{16}$/)
  })
})
