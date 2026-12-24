import { decodeHTMLStrict as byTable } from 'entities/decode'
// By its path: `entities` itself is what this takes the place of.
import { encodeHTML } from '../../../node_modules/entities/dist/encode.js'

import { decodeHTMLStrict } from './entities'
import { renderMarkdown } from './render'

describe('what a name like &copy; stands for', () => {
  it('is what the package says that the browser takes the place of', () => {
    // For each character that has a name, one of them.
    const names = Array.from({ length: 0x1_e000 }, (_, code) => (code >= 0xd800 && code < 0xe000 ? '' : encodeHTML(String.fromCodePoint(code))))
      .filter((text) => /^&[a-z]\w*;$/i.test(text))
    expect(names.length).toBeGreaterThan(1_400)
    expect(names.filter((text) => decodeHTMLStrict(text) !== byTable(text))).toEqual([])
  })

  it.each([
    'notit', 'ampx', 'copyright', 'nothing', 'Amp', 'AMPERSAND', 'x', 'ltx9', 'semi', 'NewLine', 'Tab', 'nbsp', 'zwnj', 'fjlig',
    '#12abc', '#x1234567890', '#99999999999', '#xyz',
  ])('is the same for &%s;', (name) => {
    expect(decodeHTMLStrict(`&${name};`)).toBe(byTable(`&${name};`))
  })

  it('reaches the page, and makes no HTML', () => {
    const html = renderMarkdown('&copy; &hellip; &notit; &lt;img src=x onerror=alert(1)&gt; [a](/x&auml; "&quot;t&quot;")', {
      currentPath: 'A.md', resolveLink: () => null,
    })
    const page = document.createElement('div')
    page.innerHTML = html
    expect(page.textContent).toContain('© … &notit; <img src=x onerror=alert(1)> a')
    expect(page.querySelector('img')).toBeNull()
    expect(page.querySelector('a')?.getAttribute('title')).toBe('"t"')
  })
})
