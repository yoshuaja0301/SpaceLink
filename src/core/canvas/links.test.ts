import { describe, expect, it } from 'vitest'

import { linksInText, linksOfCanvas, MOST_LINKS } from './links'
import { arrow, card, group, usualTime } from './testing'

const links = (text: string): string[] =>
  linksOfCanvas('Plan.canvas', { nodes: [card('a', 0, 0, { text })], edges: [] }).map(({ target }) => target)

describe('the links of a canvas', () => {
  it('are the files on its cards, and the links in their texts', () => {
    const model = {
      nodes: [
        group('g', 0, 0, 900, 900),
        card('b', 0, 0, { type: 'file', file: 'Work/Budget.md', subpath: '#Risks' }),
        card('a', 0, 0, { text: 'First\n  See [[Offer|the offer]] and ![[Hall.png]].  \n[[Work/Budget#Risks]]' }),
        card('u', 0, 0, { type: 'link', url: 'https://example.com/[[x]]', text: '[[x]]' }),
        card('f', 0, 0, { type: 'file', text: '[[x]]' }),
        card('s', 0, 0, { type: 'sticker', text: '[[x]]' }),
      ],
      edges: [arrow('e', 'a', 'b', { label: '[[x]]' })],
    }
    const of = { canvas: 'Plan.canvas' }
    const line = 'See [[Offer|the offer]] and ![[Hall.png]].'
    expect(linksOfCanvas('Plan.canvas', model)).toEqual([
      { ...of, node: 'b', kind: 'file', target: 'Work/Budget.md', embed: true, context: 'Work/Budget.md#Risks' },
      { ...of, node: 'a', kind: 'link', target: 'Offer', embed: false, context: line },
      { ...of, node: 'a', kind: 'link', target: 'Hall.png', embed: true, context: line },
      { ...of, node: 'a', kind: 'link', target: 'Work/Budget', embed: false, context: '[[Work/Budget#Risks]]' },
    ])
  })

  it('are none in code, in properties, and to a place in the same text', () => {
    expect(links('`[[a]]`\n\n```\n[[b]]\n```\n\n\\[[c]] [[#Here]] [[]] [[d]]')).toEqual(['d'])
    expect(links('---\nup: "[[a]]"\n---\n[[b]]')).toEqual(['b'])
    expect(links('---\r\nup: "[[a]]"\r\n---\r\n[[b]]')).toEqual(['b'])
  })

  it.each(['\n', '\r\n', '\r'])('keep their places with the line end %j', (end) => {
    const text = ['# A', 'b [[one]] c', '', '- [[two|x]]'].join(end)
    expect(linksInText(text).map(({ start, end }) => text.slice(start, end))).toEqual(['[[one]]', '[[two|x]]'])
    const model = { nodes: [card('a', 0, 0, { text })], edges: [] }
    expect(linksOfCanvas('c', model).map(({ context }) => context)).toEqual(['b [[one]] c', '- [[two|x]]'])
  })

  it('cost little in a file made to be slow', () => {
    const long = `[[${'a'.repeat(4_800_000)}]]`
    for (const text of ['[[a]] '.repeat(800_000), '[[a]]\n'.repeat(800_000), '[['.repeat(2_400_000), long]) {
      const model = { nodes: [card('a', 0, 0, { text })], edges: [] }
      const start = performance.now()
      expect(linksOfCanvas('c', model).length).toBeLessThanOrEqual(MOST_LINKS)
      expect(performance.now() - start).toBeLessThan(6_000)
    }
    // Cards without a link are not read at all.
    const plain = Array.from({ length: 5000 }, (_, at) => card(`c${at}`, 0, 0, { text: 'word '.repeat(200) }))
    expect(usualTime(() => linksOfCanvas('c', { nodes: plain, edges: [] }))).toBeLessThan(50)
  })
})
