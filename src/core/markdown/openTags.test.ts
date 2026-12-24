import { describe, expect, it } from 'vitest'
import { withoutPiles } from './openTags'
import { renderMarkdown } from './render'
import type { RenderContext } from './render'

const many = (count: number, one: (at: number) => string): string => Array.from({ length: count }, (_, at) => one(at)).join('')
const CTX: RenderContext = { currentPath: 'A.md', resolveLink: () => null }
const textOf = (html: string): string => new DOMParser().parseFromString(html, 'text/html').body.textContent!

describe('HTML that leaves too much open', () => {
  it.each<[string, string]>([
    ['a page', '<p>a <b>b</b></p>\n<img src="x"><br/>'],
    ['tags without an end', many(90, (at) => `<font class="c${at}">a\n`)],
    ['formatting that is always the same', many(5000, () => '<p><font>a</p>\n')],
    ['ends that may be left out', `<ul>${many(3000, () => '<li>a')}</ul><table>${many(3000, () => '<tr><td>a<td>b')}</table>`],
    ['much that stands side by side', many(3000, (at) => `<div><b title="${at}">a</b><span>b</span></div>`)],
    ['cells with formatting of their own', `<table>${many(500, (at) => `<tr><td><font class="c${at}">a</td></tr>`)}</table>`],
    ['a drawing', `<svg>${many(3000, () => '<path d="M0 0"/>')}</svg>`],
    ['tags in a comment and in a style', `<!--${'<div>'.repeat(3000)}--><style>${'<div>'.repeat(3000)}</style>`],
    ['500 in each other', '<div>'.repeat(500) + 'a' + '</div>'.repeat(500)],
  ])('is given back as it is: %s', (_, html) => expect(withoutPiles(html)).toBe(html))

  it('loses tags and their ends, and no text', () => {
    const html = withoutPiles(`${'<div>'.repeat(1000)}x${'</div>'.repeat(1000)}<p>y</p>`)
    expect(html.match(/<div>/g)).toHaveLength(600)
    expect(html.match(/<\/div>/g)).toHaveLength(600)
    expect(textOf(html)).toBe('xy')
    const fonts = withoutPiles(many(300, (at) => `<font class="c${at}">${at},`) + '</font>'.repeat(300))
    expect(fonts.match(/<font/g)).toHaveLength(100)
    expect(fonts.match(/<\/font/g)).toHaveLength(100)
    expect(textOf(fonts)).toBe(many(300, (at) => `${at},`))
  })

  it('makes no tag of what stood around one', () => {
    expect(withoutPiles(`${'<div>'.repeat(600)}<<div>script>alert(1)`)).not.toContain('<script')
    const note = `${'<div>'.repeat(600)}<<div>script>alert(1)<<div>/script><<div>img src=x onerror=alert(1)>`
    expect(renderMarkdown(note, CTX)).not.toMatch(/<script|<img|onerror=[^&]*>/)
  })

  it('is read in time, and cut in time', () => {
    const timed = (work: () => unknown): number => {
      const from = performance.now()
      work()
      return performance.now() - from
    }
    // 20 seconds in Chromium before, and far longer here.
    const least = Math.min(...[1, 2].map(() => timed(() => renderMarkdown(many(3000, (at) => `<font class="c${at}">a `), CTX))))
    expect(least).toBeLessThan(3000)
    const deep = { ...CTX, resolveLink: () => 'D.md', getEmbedContent: () => '<div>'.repeat(1000) }
    expect(Math.min(...[1, 2].map(() => timed(() => renderMarkdown('![[D]]\n\n'.repeat(100), deep))))).toBeLessThan(5000)
    for (const odd of ['<a ="', '<a "', "<a x='", '<', '<div', '<b x="1">', '</b>', '<!--', '<table><td><div></b>', '<style>', '<svg>', '<td>', '<b><div></b>']) {
      expect(timed(() => withoutPiles(odd.repeat(Math.ceil(300_000 / odd.length)))), odd).toBeLessThan(3000)
    }
  }, 60_000)
})
