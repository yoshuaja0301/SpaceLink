import katex from 'katex'

import { parseNote } from '../markdown/parse'
import { loadMath, renderMarkdown } from '../markdown/render'
import { clipOf, MAX_DEPTH, MAX_MARKDOWN, MAX_TITLE } from './htmlToMarkdown'
import type { ClipOptions } from './htmlToMarkdown'

const PAGE = 'https://example.org/garden/beds?day=1'

const clip = (html: string, options: Partial<ClipOptions> = {}) =>
  clipOf(html, { title: 'Page', url: PAGE, pictures: 'links', ...options })
const markdown = (html: string, options?: Partial<ClipOptions>): string => clip(html, options).markdown
const shown = (text: string): Document =>
  new DOMParser().parseFromString(
    renderMarkdown(text, { currentPath: 'Clip.md', resolveLink: () => 'Private.md', resolveFile: () => null }),
    'text/html',
  )

describe('what a page looks like as a note', () => {
  it.each<[what: string, html: string, expected: string]>([
    ['paragraphs', '<p>One\n  two</p><p>Three</p>', 'One two\n\nThree'],
    ['text and blocks side by side', 'One<div>Two<section>Three</section>Four</div>', 'One\n\nTwo\n\nThree\n\nFour'],
    ['headings', '<h1>A</h1><h3>B <em>c</em></h3><h6>D</h6>', '# A\n\n### B *c*\n\n###### D'],
    ['a line break', '<p>a<br>b</p>', 'a\\\nb'],
    ['two line breaks', 'a<br> <br/>b', 'a\n\nb'],
    ['a line break at the end', '<p>a<br></p><p>b</p>', 'a\n\nb'],
    ['a rule, never as ---', '<p>a</p><hr><p>b</p>', 'a\n\n***\n\nb'],
    ['a list', '<ul><li>a</li><li><p>b</p></li><li></li></ul>', '- a\n- b'],
    ['a list with a start', '<ol start="9"><li>a</li><li>b</li></ol>', '9. a\n10. b'],
    ['a list in a list', '<ul><li>a<ol><li>b<ul><li>c</li></ul></li></ol></li><li>d</li></ul>', '- a\n  1. b\n     - c\n- d'],
    ['a list right in a list', '<ul><li>a</li><ul><li>b</li></ul></ul>', '- a\n\n  - b'],
    ['two lists one after the other', '<ul><li>a</li></ul><ul><li>b</li></ul>', '- a\n\n+ b'],
    ['paragraphs in an item', '<ul><li><p>a</p><p>b</p></li></ul>', '- a\n\n  b'],
    ['a quote with a list', '<blockquote><p>a</p><ul><li>b</li></ul></blockquote>', '> a\n>\n> - b'],
    ['a quote in a quote', '<blockquote>a<blockquote>b</blockquote></blockquote>', '> a\n>\n> > b'],
    ['bold, italic, strike, marked', '<b>a</b> <em>b</em> <del>c</del> <mark>d</mark>', '**a** *b* ~~c~~ ==d=='],
    ['code side by side', '<code>a</code><i></i><code>`</code> <code>b</code>', '`` a` `` `b`'],
    ['spaces at the ends of bold', 'a<b> b </b>c', 'a **b** c'],
    ['bold in bold', '<b>a <strong>b</strong></b>', '**a b**'],
    ['bold over two paragraphs', '<b><p>a</p><p>b</p></b>', '**a**\n\n**b**'],
    ['bold words side by side', '<b>a</b><b>b</b>', '**ab**'],
    ['bold that Markdown cannot say here', 'a<b>"b"</b>c', 'a"b"c'],
    ['empty marks', 'a<b></b><i> </i>b', 'a b'],
    ['sup and sub', 'E = mc<sup>2</sup>', 'E \\= mc2'],
    ['code', 'a <code>b  *c*</code>', 'a `b *c*`'],
    ['code with backticks', '<code>`a` ``b</code>', '``` `a` ``b ```'],
    ['a block of code', '<pre><code class="hljs language-ts">let a = 1\n\n  b()\n</code></pre>', '```ts\nlet a = 1\n\n  b()\n```'],
    ['a block of code with a fence in it', '<pre>````\nx</pre>', '`````\n````\nx\n`````'],
    ['a block of code made of lines', '<pre><div>a</div><div>b</div>c<br>d</pre>', '```\na\nb\nc\nd\n```'],
    ['code that the app would draw as a table of the vault', '<pre><code class="language-base">x</code></pre>', '```\nx\n```'],
    ['a table', '<table><tr><th>a<th>b<tr><td>1|2<td><code>c|d</code></table>', '| a | b |\n| --- | --- |\n| 1\\|2 | `c\\|d` |'],
    ['a table without a head', '<table><tr><td>a<td>b<tr><td>c</table>', '|  |  |\n| --- | --- |\n| a | b |\n| c |  |'],
    ['a table with wide cells', '<table><tr><td colspan=2>a<tr><td>b<td>c</table>', 'a\n\nb \\| c'],
    ['a table that only places things', '<table><tr><td><p>a</p><ul><li>b</ul><td>c</table>', 'a\n\n- b\n\nc'],
    ['a table in an item', '<ul><li><table><tr><th>a<th>b<tr><td>c<td>d</table></ul>', '- | a | b |\n  | --- | --- |\n  | c | d |'],
    ['a link', '<a href="https://a.org/x_y">a <b>b</b></a>', '[a **b**](https://a.org/x_y)'],
    ['a short link', '<a href="../soil#deep">soil</a>', '[soil](https://example.org/soil#deep)'],
    ['a link around blocks', '<a href="/x"><h2>a</h2><p>b</p></a>', '## [a](https://example.org/x)\n\n[b](https://example.org/x)'],
    ['a link of nothing', 'a<a href="/x"></a>b', 'ab'],
    ['an address in the text', 'See https://a.org/x_y. Or (https://a.org/b_(c))!', 'See <https://a.org/x_y>. Or ([https\\://a.org/b\\_(c)](https://a.org/b_%28c%29))!'],
    ['a mail address in the text', 'Ask a_b@c.org.', 'Ask <a_b@c.org>.'],
    ['a picture', '<p><img src="cat.png" alt="a cat"></p>', '[a cat](https://example.org/garden/cat.png)'],
    ['a picture without words', '<img src="cat.png">', '[Picture](https://example.org/garden/cat.png)'],
    ['a picture that is loaded later', '<img src="data:image/gif;base64,R0" data-src="/cat.png">', '[Picture](https://example.org/cat.png)'],
    ['a picture in several sizes', '<img srcset="/a.png 1x, /b.png 2x" alt="a">', '[a](https://example.org/a.png)'],
    ['a picture in a link', '<a href="/x"><img src="cat.png" alt="a cat"></a>', '[a cat](https://example.org/x)'],
    ['a picture with a grey one in its place', '<img src="/grey.gif" data-src="/cat.jpg?w=700">', '[Picture](https://example.org/cat.jpg?w=700)'],
    ['a picture whose script keeps a number', '<img src="/cat.png" data-src="4711">', '[Picture](https://example.org/cat.png)'],
    ['a picture put aside in several sizes', '<img src="data:image/gif;base64,R0" data-srcset="/a,1.jpg 1x, /b.jpg 2x">', '[Picture](https://example.org/a,1.jpg)'],
    ['a picture whose sizes stand beside it', '<picture><source srcset="/a.webp 1x"><img alt="a"></picture>', '[a](https://example.org/a.webp)'],
    ['the address that the page counts from', '<base href="https://cdn.example.org/x/"><a href="y">z</a>', '[z](https://cdn.example.org/x/y)'],
    ['an address to count from that runs something', '<base href="javascript:1"><a href="y">z</a>', '[z](https://example.org/garden/y)'],
    ['a link in a quote that looks like the head of a box', '<blockquote><a href="/y">!note</a> x</blockquote>', '> [\\!note](https://example.org/y) x'],
    ['what nobody would see', `a${String.fromCodePoint(0xe0069, 0xe0067, 0xe006e)}\u202eb<code>c${String.fromCodePoint(0xe0020)}</code>`, 'ab`c`'],
    ['what is not read', 'a<script>b</script><style>c</style><nav>d</nav><svg><title>e</title><path/></svg><p hidden>f</p><i aria-hidden="true">g</i><!-- h -->i', 'ai'],
    ['what a mail or a page keeps from its reader', 'a<div style="color:red; DISPLAY : none !important">b</div><p style="display:block">c</p><div role="navigation">d</div>', 'a\n\nc'],
    ['code with a button to copy it', '<pre><code class="language-js">a</code><div><span>js</span><button>copy</button></div></pre>', '```js\na\n```'],
    ['code that is only a part of a block', '<pre>a <code>b</code><b> c</b></pre>', '```\na b c\n```'],
    ['a heading that links to itself', '<h2><a href="#soil">Soil</a> <a href="/garden/beds?day=1#soil">¶</a></h2><p><a href="#a">up</a> <a href="#b">#</a></p>', '## Soil\n\n[up](https://example.org/garden/beds?day=1#a)'],
    ['signs with names', '<p>&eacute;&amp;&nbsp;&#8211; &lt;b&gt; &nosuch; &#146;</p>', 'é\\& – \\<b\\> \\&nosuch; ’'],
    ['forgotten end tags', '<ul><li>a<li>b</ul><p>c<p>d<dl><dt>e<dd>f</dl>', '- a\n- b\n\nc\n\nd\n\ne\n\nf'],
  ])('%s', (_, html, expected) => {
    expect(markdown(html)).toBe(expected)
  })

  it('shows the pictures only when asked to, and counts them either way', () => {
    const html = '<a href="/x"><img src="a.png" alt="a]"></a> <img src="b.png"> <img src="dot.gif" width="1" height="1">'
    expect(clip(html)).toMatchObject({
      pictures: 2,
      markdown: '[a\\]](https://example.org/x) [Picture](https://example.org/garden/b.png)',
    })
    expect(clip(html, { pictures: 'shown' })).toMatchObject({
      pictures: 2,
      markdown:
        '[![a\\]](https://example.org/garden/a.png)](https://example.org/x) ![Picture](https://example.org/garden/b.png)',
    })
  })

  it('puts headings one lower when the note is called like the first of them', () => {
    const html = '<h1>Raised  beds</h1><h2>Soil</h2><h6>Notes</h6>'
    expect(markdown(html, { title: 'Raised beds – My garden' })).toBe('## Raised beds\n\n### Soil\n\n###### Notes')
    expect(markdown(html, { title: 'My garden' })).toBe('# Raised beds\n\n## Soil\n\n###### Notes')
    expect(clip(html, { title: '' })).toMatchObject({ title: 'Raised beds', markdown: '## Raised beds\n\n### Soil\n\n###### Notes' })
  })

  it('has a title on one line, no longer than anybody reads', () => {
    expect(clip('', { title: ' A\n\u0000 title ' }).title).toBe('A title')
    expect(clip('', { title: `${'x'.repeat(MAX_TITLE - 1)}😀` }).title).toBe('x'.repeat(MAX_TITLE - 1))
  })
})

describe('a page that means harm', () => {
  it.each<[what: string, html: string]>([
    ['a picture with a script', '<img src=x onerror="fetch(1)">'],
    ['a link that runs', '<a href="javascript:alert(1)">a</a><a href="data:text/html,x">b</a><a href=" java\nscript:x">c</a>'],
    ['a link into the app', '<a href="spacelink://open?file=Private">a</a><a href="file:///etc/passwd">b</a>'],
    ['a tag as text', '&lt;img src=x onerror=alert(1)&gt; &lt;script&gt;alert(1)&lt;/script&gt;'],
    ['a tag in code', '<pre>```\n&lt;script&gt;</pre><code>`&lt;img src=x&gt;`</code>'],
    ['a frame', '<iframe srcdoc="<script>1</script>">a</iframe><object data=x>b</object><embed src=x>'],
    ['a formula', '<math><annotation encoding="text/html"><script>1</script></annotation><mi>x</mi></math>'],
  ])('%s brings nothing along that runs', (_, html) => {
    const page = shown(markdown(html))
    expect(page.querySelector('script, img, iframe, object, embed, svg, [onerror], [style]')).toBeNull()
    for (const link of page.querySelectorAll('a')) expect(link.getAttribute('href')).toMatch(/^https?:|^#/)
  })

  it.each([
    '---\nsource: x\n---',
    '%%hidden%% and %% more',
    '[[Private]] ![[Private]] [[Private|x]]',
    '<!-- hidden',
    '#tag and #a/b',
    'word ^block-id',
    '- [ ] task',
    '- [x] task [due:: 2026-01-01]',
    '# Heading',
    '> quote',
    '> [!comment] me',
    '1. one',
    '1) one',
    '+ one',
    '[^1] and ^[inline] and [^1]: words',
    '$x$ and $$y$$',
    '==marked== ~~gone~~ **bold** _it_',
    '```js',
    '~~~',
    '`code`',
    '| a | b |',
    ':-- | --:',
    '[a]: https://example.org',
    '[words](https://example.org)',
    '&lt;b&gt; &#35;tag',
    '\\[[Private]]',
    '{{date}} a::b',
    'Title\n===',
    '\uFDD0hidden\uFDD0',
  ])('leaves %j the words they are', (words) => {
    for (const tag of ['p', 'h2', 'li', 'td', 'b', 'a href="/x"']) {
      const name = tag.split(' ')[0]!
      const escaped = words.replace(/&/g, '&amp;').replace(/</g, '&lt;')
      const text = markdown(`<${tag}>${escaped}</${name}>`)
      const note = parseNote(text, 'Clip.md')
      expect([note.links, note.tags, note.tasks, note.frontmatterRaw]).toEqual([[], [], [], ''])
      const page = shown(text)
      page.querySelectorAll('.heading-anchor').forEach((anchor) => anchor.remove())
      expect(page.body.textContent?.replace(/\s+/g, ' ').trim()).toBe(words.replace(/\uFDD0/g, '').replace(/\s+/g, ' '))
      expect(page.querySelector('input, blockquote, code, mark, s, em, .tag, .math, .internal-link, .footnotes')).toBeNull()
    }
  })

  it('keeps no sign in an address that could end the link or begin something', () => {
    const text = markdown('<a href="/a)b(c d%%e<f>`[[Private]]\\|$x$&amp;lt;#tag #tag">x</a>')
    expect(text).toBe('[x](https://example.org/a%29b%28c%20d%25%25e%3Cf%3E%60%5B%5BPrivate%5D%5D/%7C%24x%24&lt%3B#tag%20#tag)')
    const note = parseNote(text, 'Clip.md')
    expect([note.links, note.tags]).toEqual([[], []])
    expect(shown(text).querySelectorAll('a')).toHaveLength(1)
  })

  it('takes a name and a password out of an address', () => {
    expect(markdown('<a href="https://me:secret@a.org/x">a</a>')).toBe('[a](https://a.org/x)')
  })

  it('asks no website for anything', () => {
    const asked = vi.fn()
    vi.stubGlobal('fetch', asked)
    vi.stubGlobal('Image', asked)
    vi.stubGlobal('XMLHttpRequest', asked)
    clip('<img src="https://a.org/x.png"><link rel=stylesheet href=https://a.org/x.css><video src=x autoplay></video>&eacute;')
    expect(asked).not.toHaveBeenCalled()
    vi.unstubAllGlobals()
  })
})

describe('a page that is too much', () => {
  const N = 100_000
  const many = (text: string): string => text.repeat(N)

  it.each<[what: string, html: () => string]>([
    ['elements in each other', () => many('<div>') + 'deep'],
    ['elements in each other, closed', () => `${many('<div>')}deep${many('</div>')}`],
    // 14 kB of this keep a browser that repairs it busy for longer than anybody waits.
    ['marks that are never closed', () => `<p>${Array.from({ length: N }, (_, i) => `<font a${i}>`).join('')}</p>${many('<p>x')}`],
    ['links that are never closed', () => many('<a href=x><div>')],
    ['end tags of nothing', () => many('<div>').slice(0, 5000) + many('</p></li></td></x>')],
    ['lists in lists', () => many('<ul><li>x')],
    ['quotes in quotes', () => many('<blockquote>x\n')],
    ['tables in tables', () => many('<table><tr><td>x')],
    ['a wide table', () => `<table><tr>${many('<td>x')}</table>`],
    ['a long table', () => `<table>${many('<tr><td>x<td>y')}</table>`],
    ['line breaks', () => many('x<br>')],
    ['small bold words', () => many('<b>x</b>"')],
    ['bold in italic', () => many('<b>x<i>y</i></b>')],
    ['code side by side', () => many('<code>`x</code>')],
    ['code of many elements', () => `<pre>${many('<b>x</b>\n')}</pre>`],
    ['backticks', () => `<pre>${many('`')}</pre><code>${many('`')}</code>`],
    ['escaped signs', () => many('*_[#')],
    ['tags without an end', () => many('<')  + many('<a ')],
    ['one tag with many attributes', () => `<a ${many('a=b ')}${many('href="x" ')}>x</a>`],
    ['quotes that never end', () => many('<a b="')],
    ['comments that never end', () => many('<!-')  + many('<!--')],
    ['scripts that never end', () => many('<script>')],
    ['letters like an address', () => many('a.') + many('a@') + many('https://') + 'x'.repeat(N)],
    ['one address', () => `https://a.org/${many('(')}`],
    ['signs with names', () => Array.from({ length: N }, (_, i) => `&x${i.toString(36)};`).join('')],
    ['spaces', () => many('  ') + many('\n<b> </b>')],
    ['empty items', () => `<ul>${many('<li></li>')}</ul>`],
  ])('%s', (_, html) => {
    const page = html()
    const before = performance.now()
    const { markdown: text } = clip(page)
    expect(performance.now() - before).toBeLessThan(3000)
    expect(text.length).toBeLessThanOrEqual(MAX_MARKDOWN)
  })

  it('says that it has cut, and keeps the start', () => {
    expect(clip('<p>a</p>').cut).toBe(false)
    const long = clip(`<p>start</p>${'<p>words of a page</p>'.repeat(9000)}`)
    expect(long.cut).toBe(true)
    expect(long.markdown).toMatch(/^start\n\nwords of a page\n/)
    expect(long.markdown.length).toBeGreaterThan(MAX_MARKDOWN / 2)
    expect(clip('<b>x</b> '.repeat(20_001)).cut).toBe(true)
  })

  it('takes the words of what lies too deep, and says so', () => {
    const deep = clip(`${'<div>'.repeat(MAX_DEPTH + 9)}a<p>b</p><p>c</p>`)
    expect(deep).toMatchObject({ cut: true, markdown: 'a b c' })
  })

  it('never leaves half a table or a fence open', () => {
    const page = `<pre>${'a line of code\n'.repeat(20_000)}</pre><p>after</p>`
    expect(markdown(page)).toMatch(/^```\na line[^]*code\n```$/)
    const rows = markdown(`<table>${'<tr><td>one<td>two'.repeat(9_000)}</table>`).split('\n')
    expect(new Set(rows.slice(2))).toEqual(new Set(['| one | two |']))
  })
})

/** Pages put together at random: the text a reader sees must be that of the page, whatever is in it. */
describe('any page', () => {
  const WORDS = (
    'word a x_y * ** "q" ( ) . : ! ^ ^id [[Private]] ![[Private]] %% #tag --- 1. 1) [^1] [^1]: ^[in] $x$ $$ == ~~ ` ``` | \\ ' +
    '&lt;b> &amp;amp; é 😀 https://e.org/a_b me@e.org [x]: > # www.e.org/a_b 日本 {{date}} = - + :-- http://e.org/%%x @'
  ).split(' ')
  const INLINE = ['b', 'i', 'em', 'strong', 's', 'mark', 'code', 'span', 'a href="https://e.org/?a=1&amp;b=(2)"', 'sup']
  const BLOCK = ['p', 'div', 'h1', 'h3', 'blockquote', 'ul><li', 'ol start=4><li', 'pre', 'table><tr><td>a</td><th', 'dl><dt']

  function pageFrom(seed: number): string {
    let state = seed
    const pick = (count: number): number => {
      state = (Math.imul(state, 1103515245) + 12345) & 0x7fffffff
      return (state >> 8) % count
    }
    const close = (tag: string): string =>
      tag.split('>').reverse().map((part) => `</${part.replace('<', '').split(' ')[0]}>`).join('')
    const make = (depth: number): string =>
      Array.from({ length: 1 + pick(4) }, () => {
        const kind = depth === 0 ? 0 : pick(10)
        if (kind < 5) return (pick(3) === 0 ? ' ' : '') + WORDS[pick(WORDS.length)]!
        if (kind === 9) return ['<br>', '<hr>', '<br><br>'][pick(3)]!
        const tag = kind < 8 ? INLINE[pick(INLINE.length)]! : BLOCK[pick(BLOCK.length)]!
        return `<${tag}>${make(depth - 1)}${close(tag)}`
      }).join('')
    return make(4)
  }

  it('says the same as a note', () => {
    for (let seed = 1; seed <= 400; seed += 1) {
      // As a browser hands it over: with every end tag in its place.
      const page = new DOMParser().parseFromString(pageFrom(seed * 7919), 'text/html')
      const text = markdown(page.body.innerHTML)
      const seen = shown(text)
      seen.querySelectorAll('.heading-anchor').forEach((anchor) => anchor.remove())
      const words = (one: Document): string => (one.body.textContent ?? '').replace(/\s+/g, '')
      expect(words(seen), [`seed ${seed}`, page.body.innerHTML, text].join('\n')).toBe(words(page))
      expect(seen.querySelector('img, input, .internal-link, .tag, .embed, .math, .footnotes, [id^=block]'), text).toBeNull()
      // The index reads code in a quote as text. That was so before, and only puts a line into the graph.
      if (page.querySelector('blockquote pre')) continue
      const note = parseNote(text, 'Clip.md')
      expect([note.links, note.tags, note.tasks, note.frontmatterRaw], text).toEqual([[], [], [], ''])
    }
  }, 60_000)
})

describe('what is pasted', () => {
  const pasted = (html: string): string => markdown(html, { title: 'Pasted', url: '', isPasted: true, app: 'http://127.0.0.1:4173/' })
  /** As browsers copy a formula: the TeX in it is not shown, so it is left out. */
  const copied = (tex: string, displayMode = false): string => katex.renderToString(tex, { displayMode }).replace(/<annotation.*?<\/annotation>/s, '')

  it.each([
    ['E = mc^2', 'E=mc^2'],
    ['\\alpha_i + \\frac{a}{2b} \\le \\sqrt[3]{x}', 'α_i+\\frac{a}{2b}≤\\sqrt[3]{x}'],
    ['\\sin x', '\\sin x'],
    ['x_i^2', 'x_i^2'],
    ['\\text{if } n', '\\text{if }n'],
    ['{\\log}_2 n', '{\\log }_2n'],
    ['{\\sin}^2 x', '{\\sin }^2x'],
    ['{\\sin}_a^b', '{\\sin }_a^b'],
    ['\\frac{\\log}{2}', '\\frac{\\log }{2}'],
    ['a \\not= b', 'a\\not =b'],
    ['a \\not\\in b', 'a\\not ∈b'],
    ['a \\not\\equiv b', 'a\\not ≡b'],
    ['a \\not< b', 'a\\not <b'],
    ['\\not\\exists x', '\\not ∃x'],
  ])('a formula of a website, %s', (tex, written) => {
    expect(pasted(`<p>so ${copied(tex)} is</p>`)).toBe(`so $${written}$ is`)
    // It is drawn as the same again.
    const drawn = (one: string): string => new DOMParser().parseFromString(katex.renderToString(one, { output: 'html', throwOnError: true }), 'text/html').body.textContent!
    expect(drawn(written).replace(/\s/g, '')).toBe(drawn(tex).replace(/\s/g, ''))
  })

  it.each([
    ['x \\in \\mathbb{R}^n', 'x∈{\\mathbb{R}}^n'],
    ['\\mathbf{v} = \\mathcal{L}', '\\mathbf{v}=\\mathcal{L}'],
    ['\\mathfrak{g} \\mathsf{a} \\mathtt{b}', '\\mathfrak{g}\\mathsf{a}\\mathtt{b}'],
    ['\\mathrm{d}x', '\\mathrm{d}x'],
    ['\\boldsymbol{\\alpha} \\mathbf{12}', '\\boldsymbol{α}\\mathbf{12}'],
    ['\\Gamma \\ell', 'Γℓ'],
    ['\\text{a \\textbf{b}}', '\\text{a }\\textbf{b}'],
  ])('keeps letters that mean something by how they look, %s', (tex, written) => {
    expect(pasted(`<p>so ${copied(tex)} is</p>`)).toBe(`so $${written}$ is`)
    const looks = (one: string): string[] => {
      const math = new DOMParser().parseFromString(katex.renderToString(one, { output: 'mathml', throwOnError: true, strict: false }), 'text/html')
      return [...math.querySelectorAll('mi, mn, mo, mtext')].map((each) => `${each.getAttribute('mathvariant') ?? ''} ${each.textContent}`)
    }
    expect(looks(written)).toEqual(looks(tex))
  })

  it.each([
    ['\\boldsymbol{x^2+y}', '{\\boldsymbol{x}}^{\\mathbf{2}}\\boldsymbol{+}\\boldsymbol{y}'],
    ['\\boldsymbol{\\theta_{t+1}}', '{\\boldsymbol{θ}}_{\\boldsymbol{t}\\boldsymbol{+}\\mathbf{1}}'],
    ['\\boldsymbol{\\frac{a}{b}}', '\\frac{\\boldsymbol{a}}{\\boldsymbol{b}}'],
    ["\\boldsymbol{\\sin x'}", '\\sin {\\boldsymbol{x}}^{\\boldsymbol{′}}'],
    ['a \\overset{def}{=} b', 'a\\overset{def}{=}b'],
    ['a \\stackrel{\\text{def}}{\\le} b', 'a\\overset{\\text{def}}{≤}b'],
    ['\\underset{x}{\\arg\\min} f', '\\underset{x}{\\arg \\min }f'],
    ['\\overset{a}{\\underset{b}{X}}', '\\overset{a}{\\underset{b}{X}}'],
    ['a \\mathbin{x^2} b', 'ax^2b'],
  ])('a formula in which one letter is around others, %s', (tex, written) => {
    expect(pasted(`<p>so ${copied(tex)} is</p>`)).toBe(`so $${written}$ is`)
    /** Its letters, and what stands over, under or behind what, without what only holds others together. */
    const shape = (one: string): string => {
      const math = new DOMParser().parseFromString(katex.renderToString(one, { output: 'mathml', throwOnError: true, strict: false }), 'text/html')
      const read = (node: Element): string => {
        if (node.localName === 'annotation' || node.textContent === '\u2061') return ''
        if (node.childElementCount === 0) return `${node.textContent};`
        const inside = [...node.children].map(read).join('')
        return /^(?:msu|mund|mov|mfr)/.test(node.localName) ? `${node.localName}(${inside})` : inside
      }
      return read(math.querySelector('math')!)
    }
    expect(shape(written)).toBe(shape(tex))
  })

  it('a line over a sign that holds others is not known', () => {
    expect(pasted(`<p>so ${copied('\\overline{\\mathop{xy}}')} is</p>`)).not.toContain('$')
  })

  it('a formula with a look that TeX has no name for gives its words', () => {
    expect(pasted('<p>so <math><mi mathvariant="bold-fraktur">g</mi></math> is</p>')).toBe('so g is')
    expect(pasted('<p>so <math><mstyle mathvariant="bold"><mi>g</mi></mstyle></math> is</p>')).toBe('so g is')
  })

  it.each([
    ['an article about mathematics', '<div class="post math"><h2>Proof</h2><p>First many words.</p><p>So <math><mi>x</mi></math> is <math><mi>y</mi></math>.</p></div>', '## Proof\n\nFirst many words.\n\nSo $x$ is $y$.'],
    ['words with a TeX beside them', '<p><span class="math" data-tex="x">many words</span></p>', 'many words'],
    ['two formulas', `<p class="math">${copied('x')} ${copied('y')}</p>`, '$x$ $y$'],
    ['a figure with its source', '<figure data-source="Reuters"><img src="https://e.org/a.png" alt="Pic"><figcaption>The caption</figcaption></figure>', '[Pic](https://e.org/a.png)\n\nThe caption'],
    ['a diagram with its source', '<figure class="diagram" data-source="Reuters"><img src="https://e.org/a.png" alt="Pic"></figure>', '[Pic](https://e.org/a.png)'],
    ['a link with its address said twice', '<p>See <a href="https://e.org/a" data-href="https://e.org/a">this</a></p>', 'See [this](https://e.org/a)'],
    ['a link inside of a website', '<p>See <a class="internal-link" href="https://e.org/a" data-href="a">this</a></p>', 'See [this](https://e.org/a)'],
  ])('is not taken for what the app draws: %s', (_what, html, expected) => {
    expect(pasted(html)).toBe(expected)
  })

  it('a formula that the app could not draw is still how it was typed', () => {
    for (const name of ['katex-error', 'math-pending', 'math-error']) {
      expect(pasted(`<p>so <span class="math math-inline" data-tex="\\foo"><span class="${name}">\\foo</span></span></p>`)).toBe('so $\\foo$')
    }
  })

  it('keeps no pile of words for formulas inside each other', () => {
    const nested = '<math><span class="math" data-tex="$"><span class="katex">'.repeat(30) + '<math><mtext>' + 'word '.repeat(200_000)
    expect(clipOf(nested, { title: 'Pasted', url: '', pictures: 'links', isPasted: true }).shown.length).toBeLessThan(5_000_000)
  })

  it('a formula with its TeX, and one on a line of its own', () => {
    expect(pasted(`<p>so ${katex.renderToString('\\hat x')} is</p>`)).toBe('so $\\hat x$ is')
    expect(pasted(`<p>so</p>${copied('\\sum_{i=1}^n i', true)}<p>is</p>`)).toBe('so\n\n$$\n∑_{i=1}^ni\n$$\n\nis')
  })

  it('a formula that is not known here gives its words, once', () => {
    expect(pasted(`<p>so ${copied('\\begin{matrix}a&b\\end{matrix}')} is</p>`).replace(/\s+/g, '')).toBe('soabis')
  })

  it('a formula that would hide or name something in the vault stays words', () => {
    for (const tex of ['a %% b', 'a $ b', 'a ` b', 'a \\', '[[Private]]']) {
      const text = pasted(`<p>x <span class="math math-inline" data-tex="${tex}">seen</span> y %% z</p>`)
      const note = parseNote('Note.md', text)
      expect(note.links).toEqual([])
      expect(shown(text).body.textContent).toContain('z')
    }
  })

  it.each([
    ['tasks', '<ul><li><input type="checkbox" checked disabled> a</li><li><p><input type=checkbox>b</p><ul><li>c</ul></li><li><input type="checkbox" data-task="/">d</li></ul>', '- [x] a\n- [ ] b\n  - c\n- [/] d'],
    ['a box in an item below is not that of the one above', '<ul><li>a<ul><li><input type=checkbox>b</ul></ul>', '- a\n  - [ ] b'],
    ['tasks of Google Docs', '<ul><li role="checkbox" aria-checked="true"><img src="data:image/png;base64,AA" alt="checked"><p>a</p></li><li role="checkbox" aria-checked="false"><p>b</p></li></ul>', '- [x] a\n- [ ] b'],
    ['a callout', '<div class="callout" data-callout="note"><div class="callout-title">Note</div><div class="callout-body"><p>a</p><p>b</p></div></div>', '> [!note]\n> a\n>\n> b'],
    ['a callout that folds', '<details class="callout" data-callout="tip" data-callout-fold="-"><summary class="callout-title">My <b>own</b></summary></details>', '> [!tip]- My **own**'],
    ['a diagram of the app', `<figure class="diagram" data-source="${encodeURIComponent('flowchart LR\n A-->B')}"><img src="data:image/svg+xml;base64,AA"><ul><li>B</ul></figure>`, '```mermaid\nflowchart LR\n A-->B\n```'],
    ['a comment is only words', '<div class="callout" data-callout="comment"><div class="callout-title">Rina</div><div class="callout-body"><p>a</p></div></div>', 'Rina\n\na'],
    ['what is said to who sees and not to who listens', '<p>a <span aria-hidden="true">b</span></p><nav>c</nav><aside>d</aside><form>e <button>f</button></form>', 'a b\n\nc\n\nd\n\ne f'],
    ['a link of the app', '<a class="internal-link" data-href="Note" href="http://127.0.0.1:4173/#">Note</a> <h2>A<a class="heading-anchor" href="http://127.0.0.1:4173/#a" aria-hidden="true">#</a></h2>', 'Note\n\n## A'],
    ['a tag of the app', '<p>Words <a class="tag" data-tag="garden/beds" href="http://127.0.0.1:4173/#">#garden/beds</a> here, <a class="tag" data-tag="garden" href="#">#garden</a>.</p>', 'Words #garden/beds here, #garden.'],
    ['a property of the app that is no tag in a text', '<p>Words <a class="tag" data-tag="two words" href="http://127.0.0.1:4173/#">#two words</a> <a class="tag" data-tag="12" href="http://127.0.0.1:4173/#">#12</a></p>', 'Words \\#two words \\#12'],
    ['a filter of a website', '<p>Topics: <a class="tag" data-tag="politics" href="https://news.example/#">#politics</a> x</p>', 'Topics: [\\#politics](https://news.example/) x'],
    ['a footnote of a website', '<p>So<sup class="footnote-ref"><a href="https://b.example/post#fn-1" id="fnref-1">1</a></sup> x</p>', 'So[1](https://b.example/post#fn-1) x'],
    ['a tag of a website', '<p><a class="tag" href="https://e.org/tags/a">#a</a></p>', '[\\#a](https://e.org/tags/a)'],
    ['Google Docs', '<b style="font-weight:normal" id="docs-internal-guid-1"><p><span style="font-weight:400">Plain words of a document.</span></p><p><span style="font-weight:700;font-style:normal">Bold</span><span style="font-weight:400;font-style:italic"> slanted</span> <span style="font-weight:700;font-style:italic">both</span></p></b>', 'Plain words of a document.\n\n**Bold** *slanted* ***both***'],
    ['Word', "<p class=MsoNormal><b style='mso-bidi-font-weight:normal'>Bold</b> <span style='mso-bidi-font-weight:bold'>plain</span> <i style='mso-bidi-font-style:normal'>slanted</i></p>", '**Bold** plain *slanted*'],
    ['Chrome says the looks of all it copies', '<p style="font-weight:400"><strong style="font-weight:700">a</strong><span style="font-weight: 400; font-style: normal; float: none;"> b</span></p>', '**a** b'],
  ])('%s', (_what, html, expected) => {
    expect(pasted(html)).toBe(expected)
  })

  it('a footnote of the app is words, without a link to where the app is', () => {
    const drawn = renderMarkdown('Words[^a] and^[more *so*] again[^a].\n\n[^a]: The first.', { currentPath: 'A.md', resolveLink: () => null })
    // As a browser copies it.
    const text = pasted(drawn.replaceAll('href="#', 'href="http://127.0.0.1:4173/#'))
    expect(text).toBe('Words\\[1\\] and\\[2\\] again\\[1\\].\n\n***\n\n1. The first.\n2. more *so*')
    expect(pasted(drawn)).toBe(text)
    expect(pasted('<p>Words<sup><a href="https://e.org/a#fn-1" id="ref-1">1</a></sup></p>')).toBe('Words[1](https://e.org/a#fn-1)')
  })

  it('what stands right behind a tag, a number or a formula of the app changes none of them', async () => {
    await loadMath()
    const copy = (note: string): string =>
      pasted(
        renderMarkdown(`${note}\n\n[^1]: A.\n[^2]: B.`, { currentPath: 'A.md', resolveLink: () => null }).replaceAll('href="#', 'href="http://127.0.0.1:4173/#'),
      ).split('\n')[0]!
    expect(copy('Grow #garden[^1] now')).toBe('Grow #garden\\[1\\] now')
    expect(copy('In 2020[^1][^2] it')).toBe('In 2020\\[1\\]\\[2\\] it')
    expect(copy('So $E=mc^2$[^1] is')).toBe('So $E=mc^2$\\[1\\] is')
    expect(copy('#garden[[Note]] #a/b-[[2]] #c-[^1] #d. **#e**[[Note]] $x$[[2020]] $y$[[Note]]')).toBe(
      '#garden Note #a/b- 2 #c-\\[1\\] #d. **#e**Note $x$ 2020 $y$Note',
    )
    expect(parseNote(copy('#garden[[Note]] #a/b-[[2]] #c[^1] **#e**[[Note]]'), 'A.md').tags.map(({ tag }) => tag)).toEqual(['garden', 'a/b', 'c', 'e'])
  })

  it('is the note again when it was copied from the reading view', async () => {
    await loadMath()
    const note = 'So $E = \\alpha c^2$ is #physics/light, **#bold** too.\n\n$$\n\\frac{a}{b}\n$$\n\n> [!warning]- My **title**\n> body\n\n- [x] done\n- [/] half\n- [ ] open\n\n```js\nx\n```'
    expect(pasted(renderMarkdown(note, { currentPath: 'A.md', resolveLink: () => null }))).toBe(note)
  })
})
