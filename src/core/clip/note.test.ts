import { sanitizeFileName } from '../../state/store'
import { parseNote } from '../markdown/parse'
import { bookmarkletFor } from './bookmarklet'
import { clipAddition, clipName, clipNote, sourceOf } from './note'

const DAY = '2026-12-24'

describe('the note of a page', () => {
  it('shows only an address of the web, without a password', () => {
    expect(sourceOf(' https://example.org/a-page?x=1#y ')).toBe('https://example.org/a-page?x=1#y')
    expect(sourceOf('https://me:secret@example.org/')).toBe('https://example.org/')
    for (const url of ['', 'javascript:alert(1)', 'mailto:a@b.org', 'file:///x', '/x', `https://a.org/${'x'.repeat(3000)}`]) {
      expect(sourceOf(url)).toBe('')
    }
  })

  it('is called like the page', () => {
    expect(clipName('Raised beds: a [short] guide', DAY, sanitizeFileName)).toBe('Raised beds a short guide')
    expect(clipName('../../.env', DAY, sanitizeFileName)).toBe('env')
    expect(clipName(' \n?! ', DAY, sanitizeFileName)).toBe('Clip 2026-12-24')
    expect(clipName(`${'x'.repeat(119)}😀`, DAY, sanitizeFileName)).toBe('x'.repeat(119))
  })

  it('says where it is from', () => {
    const text = clipNote({ markdown: '\\--- text' }, 'https://example.org/a-page', DAY)
    expect(text).toBe('---\nsource: https://example.org/a-page\nclipped: 2026-12-24\n---\n\n\\--- text\n')
    expect(parseNote(text, 'Clip.md').frontmatter).toMatchObject({ source: 'https://example.org/a-page' })
    expect(clipNote({ markdown: 'text' }, '', DAY)).toBe('---\nclipped: 2026-12-24\n---\n\ntext\n')
  })

  it('names the page at the end of what is added to a note', () => {
    const source = 'https://example.org/a-page'
    expect(clipAddition({ title: 'Beds [[Private]]', markdown: 'text' }, source)).toBe(
      'text\n\nSource: [Beds \\[\\[Private\\]\\]](https://example.org/a-page)',
    )
    expect(clipAddition({ title: '', markdown: 'text' }, '')).toBe('text')
  })
})

describe('the bookmark', () => {
  const run = (title: string, html: string): URL => {
    const code = decodeURIComponent(bookmarkletFor("https://home.example/it's/").replace('javascript:', ''))
    document.title = title
    document.body.innerHTML = html
    const open = vi.spyOn(window, 'open').mockReturnValue(null)
    window.eval(code)
    const [address, target, features] = open.mock.calls[0]!
    open.mockRestore()
    expect([target, features]).toEqual(['_blank', 'noopener'])
    return new URL(address as string)
  }
  const query = (address: URL): URLSearchParams => new URLSearchParams(address.hash.slice('#/clip?'.length))

  it('is one address without a sign that a page of settings could trip over', () => {
    expect(bookmarkletFor('https://home.example/')).toMatch(/^javascript:[\w%.!~*'()-]+$/)
  })

  it('hands the article over behind the #, and only the selection when there is one', () => {
    const address = run('Beds & more', '<nav>menu</nav><main><p>50% of it</p></main>')
    expect(address.origin + address.pathname + address.search).toBe("https://home.example/it's/")
    expect(address.hash).toMatch(/^#\/clip\?/)
    expect(Object.fromEntries(query(address))).toEqual({
      title: 'Beds & more',
      url: location.href,
      html: '<p>50% of it</p>',
    })
    document.body.innerHTML = ''
  })

  it('sends no weight that the clipper would leave out, and asks for no picture again', () => {
    const line = '<p class="a b" data-x="1" style="color:red" onclick="x()"><img src="data:image/png;base64,AAAA" data-src="/a.png" alt="a">y</p>'
    const html = `<script>1</script><svg><path d="M0 0"/></svg><nav>z</nav><pre class="language-js">c</pre><i style="display:none">n</i>${line}`
    expect(query(run('', `<main>${html}</main>`)).get('html')).toBe(
      '<pre class="language-js">c</pre><i style="display:none">n</i><p><img data-src="/a.png" alt="a">y</p>',
    )
    expect(document.querySelector('main')!.innerHTML).toContain('<p class="a b" data-x="1"')
    expect(query(run('', `<main>${line.repeat(3000)}</main>`)).get('cut')).toBeNull()
    document.body.innerHTML = ''
  })

  it('says where the short addresses of a page count from, when that is not the page', () => {
    document.head.innerHTML = '<base href="https://cdn.example.org/a&quot;b/">'
    expect(query(run('', '<main><a href="y">z</a></main>')).get('html')).toBe(
      '<base href="https://cdn.example.org/a%22b/"><a href="y">z</a>',
    )
    document.head.innerHTML = document.body.innerHTML = ''
  })

  it('cuts a page that is too long, and ends whatever the title', () => {
    const address = run('é'.repeat(2_000_000), `<main>${'é'.repeat(300_000)}</main>`)
    expect(address.href.length).toBeLessThan(901_000)
    expect(query(address).get('cut')).toBe('1')
    document.body.innerHTML = ''
  })
})
