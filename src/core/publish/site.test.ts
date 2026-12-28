import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Note, NotePath, VaultFile } from '../../types'
import { makeNote, resolveFileTarget } from '../../state/store'
import { buildIndex } from '../graph'
import { toVaultFile } from '../vault/paths'
import { leakFinder, lookedAt } from './leaks'
import { loadMathDrawer } from './math'
import type { MathDrawer } from './math'
import type { SiteDiagram } from '../diagram'
import { MAX_PAGES, planSite, tooLarge } from './plan'
import type { PlanOptions, SiteChoices, SitePlan, SiteSource } from './plan'
import { siteFiles } from './site'
import type { MakeOptions } from './site'
import { SITE_CSS } from './siteCss'
import { zipOf } from './zip'

type Vault = Record<string, string | Uint8Array<ArrayBuffer>>

function sourceOf(vault: Vault): SiteSource {
  const notes = new Map<NotePath, Note>()
  const files: VaultFile[] = []
  for (const [path, content] of Object.entries(vault)) {
    if (path.endsWith('.md')) notes.set(path, makeNote(path, content as string, 0))
    else files.push(toVaultFile(path, content.length, 0))
  }
  return {
    notes,
    files,
    index: buildIndex(notes),
    resolveFile: (target, from) => resolveFileTarget(target, from, files),
    read: async (path) => {
      if (vault[path] === undefined) throw new Error('404')
      return new Blob([vault[path]])
    },
  }
}

const choices = (more: Partial<SiteChoices> = {}): SiteChoices => ({
  folder: 'Garden',
  name: 'Garden',
  first: null,
  list: true,
  outside: false,
  words: 'keep',
  lang: 'en',
  ...more,
})

interface Made {
  plan: SitePlan
  /** The text of every file by its name. */
  files: Record<string, string>
  zip: Uint8Array
}

async function make(
  vault: Vault,
  more: Partial<SiteChoices> = {},
  options: PlanOptions & MakeOptions = {},
): Promise<Made> {
  const [source, chosen] = [sourceOf(vault), choices(more)]
  const plan = await planSite(source, chosen, options)
  const files: Record<string, string> = {}
  const all = []
  for await (const file of siteFiles(source, chosen, plan, options)) {
    files[file.name] = await file.data.text()
    all.push(file)
  }
  return { plan, files, zip: new Uint8Array(await (await zipOf(all)).arrayBuffer()) }
}

/** What stands on a page, without what is on all of them. */
function mainOf(html: string | undefined): string {
  return /<main id="text">([^]*)<\/main>/.exec(html ?? '')?.[1] ?? ''
}
const bodyOf = async (text: string, vault: Vault = {}, more: Partial<SiteChoices> = {}, options?: PlanOptions) =>
  mainOf((await make({ ...vault, 'Garden/Note.md': text }, { list: false, ...more }, options)).files['note.html']).replace(
    '<h1>Note</h1>\n',
    '',
  )

describe('a website of a folder', () => {
  const GARDEN: Vault = {
    'Garden/Start.md': '# Welcome\n\nSee [[Beds]], [[Vegetables/Tomatoes#In the soil|tomatoes]] and ![[plan.png|300]].',
    'Garden/Beds.md': '---\ntitle: Raised beds\ntags: [a]\n---\nBack to [the start](Start.md).',
    'Garden/Vegetables/Tomatoes.md': '## In the soil\n\n[[Start]] [[#In the soil]] ![[Beds]]',
    'Garden/plan.png': 'PNG',
    'Garden/unused.png': 'PNG',
    'Work/Plan.md': 'other',
  }

  it('makes a page of each note, a list of them and one sheet', async () => {
    const { plan, files } = await make(GARDEN)
    expect(plan.pages).toEqual([
      { from: 'Garden/Beds.md', to: 'beds.html', title: 'Raised beds' },
      { from: 'Garden/Start.md', to: 'start.html', title: 'Welcome' },
      { from: 'Garden/Vegetables/Tomatoes.md', to: 'vegetables/tomatoes.html', title: 'Tomatoes' },
    ])
    expect(plan.files).toEqual([{ from: 'Garden/plan.png', to: 'files/plan.png', size: 3 }])
    expect(Object.keys(files)).toEqual([
      'site.css',
      'index.html',
      'beds.html',
      'start.html',
      'vegetables/tomatoes.html',
      'files/plan.png',
    ])
    expect(mainOf(files['start.html'])).toBe(
      '<h1 id="h-welcome">Welcome</h1>\n<p>See <a href="beds.html">Beds</a>, ' +
        '<a href="vegetables/tomatoes.html#h-in-the-soil">tomatoes</a> and ' +
        '<img src="files/plan.png" alt="plan.png" width="300">.</p>',
    )
    expect(mainOf(files['vegetables/tomatoes.html'])).toBe(
      '<h1>Tomatoes</h1>\n<h2 id="h-in-the-soil">In the soil</h2>\n<p><a href="../start.html">Start</a> ' +
        '<a href="tomatoes.html#h-in-the-soil">In the soil</a> </p><div class="embed">' +
        '<div class="embed-title">Raised beds</div><div class="embed-body">' +
        '<p>Back to <a href="../start.html">the start</a>.</p>\n</div></div><p></p>',
    )
    expect(mainOf(files['index.html'])).toBe(
      '<h1>Garden</h1>\n<ul><li><a href="beds.html">Raised beds</a></li><li><a href="start.html">Welcome</a></li>' +
        '<li><details open><summary>Vegetables</summary><ul><li><a href="vegetables/tomatoes.html">Tomatoes</a></li>' +
        '</ul></details></li></ul>',
    )
  })

  it('has the page around it that the policy needs', async () => {
    const { files } = await make({ 'Garden/A/B & C.md': 'x' }, { first: 'Garden/A/B & C.md', name: 'My "garden" <b>', lang: 'de-AT' })
    expect(files['index.html']).toBe(
      '<!doctype html><html lang="de-AT"><head><meta charset="utf-8">\n' +
        '<meta name="viewport" content="width=device-width, initial-scale=1">\n' +
        `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src 'self' data:; media-src 'self'; ` +
        `style-src 'self'; base-uri 'none'; form-action 'none'">\n` +
        '<title>B &#38; C — My &#34;garden&#34; &#60;b&#62;</title><link rel="icon" href="data:,"><link rel="stylesheet" href="site.css"></head>\n' +
        '<body><a class="skip" href="#text">To the text</a><nav aria-label="Pages">' +
        '<a class="site" href="index.html">My &#34;garden&#34; &#60;b&#62;</a><ul><li><details open><summary>A</summary>' +
        '<ul><li><a href="index.html" aria-current="page">B &#38; C</a></li></ul></details></li></ul></nav>\n' +
        '<main id="text"><h1>B &#38; C</h1>\n<p>x</p></main></body></html>\n',
    )
    expect((await make({ 'Garden/A.md': '' }, { lang: '"><script>' })).files['a.html']).toMatch(/^<!doctype html><html lang="en">/)
  })

  it('gives the same bytes for the same notes, in whatever order they come', async () => {
    const [one, two] = [await make(GARDEN), await make(Object.fromEntries(Object.entries(GARDEN).reverse()))]
    expect(Buffer.from(one.zip).equals(Buffer.from(two.zip))).toBe(true)
  })

  it('follows no link into nothing', async () => {
    const { files } = await make(GARDEN, { first: 'Garden/Start.md' })
    for (const [name, html] of Object.entries(files)) {
      if (!name.endsWith('.html')) continue
      const page = new DOMParser().parseFromString(html, 'text/html')
      for (const link of page.querySelectorAll('[href], [src]')) {
        const url = new URL(link.getAttribute('href') ?? link.getAttribute('src')!, `https://x.org/${name}`)
        // The empty icon is in the page itself.
        if (url.href === 'data:,') continue
        const to = decodeURIComponent(url.pathname.slice(1))
        expect(Object.keys(files)).toContain(to)
        if (url.hash) {
          const there = new DOMParser().parseFromString(files[to]!, 'text/html')
          expect(there.getElementById(decodeURIComponent(url.hash.slice(1)))).not.toBeNull()
        }
      }
    }
  })

  it('can be opened by another program', async () => {
    const folder = mkdtempSync(join(tmpdir(), 'site-'))
    try {
      const { zip } = await make({ ...GARDEN, 'Garden/Über 日本.md': 'x' })
      writeFileSync(join(folder, 'site.zip'), zip)
      let said: string
      try {
        said = execFileSync('unzip', ['-t', join(folder, 'site.zip')], { encoding: 'utf8' })
      } catch (error) {
        // Not every machine has it.
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return
        throw error
      }
      expect(said).toContain('No errors detected')
    } finally {
      rmSync(folder, { recursive: true })
    }
  })
})

describe('what is nobody else’s business', () => {
  /** No word that begins with `zq` may be in any byte of the website. */
  const SECRETS: Vault = {
    'Zqwork/Salaries.md': 'zqbody\n\n# zqhead\n\nzqblock ^zqid',
    'Zqwork/Plan.md': 'zqplan',
    'Garden/Private.md': '---\npublish: No\ntitle: zqtitle\n---\nzqprivate',
    'Garden/Old.md': '---\nPublish: false\n---\nzqold',
    'Garden/Sub/Plan.md': 'the published plan',
    'Garden/zqunused.png': 'zqpicture',
    'Zqwork/photo.png': 'zqphoto',
    'Garden/table.base': 'zqtable',
    'Garden/board.canvas': '{"zqcanvas":1}',
    'Garden/run.html': '<script>zqrun</script>',
    'Garden/run.svg': '<svg xmlns="http://www.w3.org/2000/svg"><script>zqsvg</script></svg>',
    'Garden/Start.md': [
      '---',
      'title: A [[Zqwork/Salaries]] page',
      'author: zqauthor',
      'tags: [zqtag]',
      'aliases: [zqalias]',
      '---',
      '# About [[Zqwork/Salaries]] %%zqa%% <!-- zqb -->',
      '',
      '## [[Zqwork/Salaries|Words]] ^zqid1',
      '',
      '[[Zqwork/Salaries]] [[Zqwork/Salaries#zqpart]] [[Zqwork/Salaries#^zqid]] [[Zqwork/Salaries|the words]]',
      '[m](Zqwork/Salaries.md) [Zqwork/Salaries](Zqwork/Salaries.md#zqhead) [r][zqref] <span title="zqtip">s</span>',
      '',
      '[zqref]: Zqwork/Salaries.md "zqreftitle"',
      '',
      '![[Zqwork/Salaries]] ![[Zqwork/Salaries#zqhead]] ![[Zqwork/Salaries#^zqid|zqwords]] ![[Zqnowhere/Name]]',
      '![[Private]] ![[Old]] [[Zqwork/Unwritten]] ![[Zqwork/nothing.png]] [[Plan]] ![[Plan]] ![[Zqwork/photo.png]]',
      '![](../Zqwork/photo.png) ![[table.base]] ![[board.canvas]] ![[table.base#zqview]] ![[run.html]] ![[run.svg]] [[run.html|run]]',
      '',
      '> [!comment] zqname, 18:05',
      '> zqcomment [[Zqwork/Salaries]]',
      '',
      '> [!COMMENT|zqmeta]- zqname',
      '> zqcomment',
      '',
      '> [!note] Title [[Zqwork/Salaries]]',
      '> > [!Comment]- zqdeep',
      '> > zqdeep',
      '> words %%zqc%%',
      '',
      '| a | b |',
      '| --- | --- |',
      '| [[Zqwork/Salaries\\|cell]] | %%zqd%% ![[Zqwork/Salaries]] |',
      '',
      'a[^zqlabel] and ^[inline [[Zqwork/Salaries]] %%zqe%%]',
      '',
      '[^zqlabel]: a footnote <!-- zqf -->',
      '',
      '%%',
      'zqg',
      '',
      '# zqh',
      '%%',
      '',
      '- [x] done %%zqi%% ^zqid2',
      '',
      '```base',
      'zqfilter',
      '```',
      '',
      '<p id="zqj" class="zqk" style="color:red" data-x="zql" onclick="zqm()">html</p>',
      '<div hidden>zqn</div><p style="x:y; display : NONE">zqo</p><template>zqp</template><script>zqq()</script>',
      '<a href="spacelink://open?file=zqr">app</a> <a href="https://app.example/#/n/zqs">here</a>',
      '<a href="https://me:zqt@example.org/">web</a> <img src="data:image/png;base64,zqu" alt="data">',
      '<svg><title>zqv</title><desc>zqw</desc></svg> <input type="hidden" value="zqx"> <!-- zqy',
      '-->',
      '',
      '$x %zqz',
      '$ $\\phantom{zqaa}y$ [[#zqnothing here|jump]] [mail](mailto:a@b.org)',
      '',
      '![[Sub/Inner]]',
    ].join('\n'),
    'Garden/Sub/Inner.md': 'in [[Zqwork/Salaries]] %%zqbb%% ![[Private]] [[Salaries]]\n\n> [!comment] zqcc\n> zqdd',
  }

  let math: MathDrawer
  beforeAll(async () => {
    math = await loadMathDrawer()
  })

  it.each<[string, Partial<SiteChoices>, boolean]>([
    ['with its words', { words: 'keep' }, true],
    ['without them', { words: 'hide' }, true],
    ['when formulas cannot be drawn', { words: 'keep' }, false],
    ['with the page itself first', { first: 'Garden/Start.md' }, true],
  ])('is in no byte of the website, %s', async (_, more, draws) => {
    const { plan, files, zip } = await make(
      // A formula that is not drawn shows its source, and there everybody sees what is in a `\phantom`.
      draws ? SECRETS : { ...SECRETS, 'Garden/Start.md': (SECRETS['Garden/Start.md'] as string).replace('zqaa', '') },
      { app: 'https://app.example/', ...more },
      { math: draws ? math : null },
    )
    const bytes = Buffer.from(zip).toString('latin1')
    const found = [...bytes.matchAll(/.{0,60}zq.{0,20}/gis)].map(([words]) => words)
    expect(found).toEqual([])
    expect(Object.keys(files).filter((name) => !name.endsWith('.html'))).toEqual(['site.css'])
    expect(plan.optedOut).toEqual(['Garden/Old.md', 'Garden/Private.md'])
    expect(plan.outside).toEqual(['Zqwork/photo.png'])
    expect(plan.unsafe).toEqual(['Garden/run.html', 'Garden/run.svg'])
    expect([plan.tables, plan.canvases]).toEqual([['Garden/Start.md'], ['Garden/Start.md']])
    expect(plan.private.map(({ target, label }) => [target, label])).toEqual([
      [null, 'Name'],
      [null, 'nothing.png'],
      ['Garden/Old.md', 'Old'],
      // Not `Garden/Sub/Plan.md`: the app takes the shorter path, and so does the website.
      ['Zqwork/Plan.md', 'Plan'],
      ['Garden/Private.md', 'Private'],
      ['Zqwork/Salaries.md', 'Salaries'],
      [null, 'Unwritten'],
    ])
    expect(plan.private.find(({ label }) => label === 'Salaries')!.from).toEqual(['Garden/Start.md', 'Garden/Sub/Inner.md'])
  })

  it('leaves the words that a person wrote for all', async () => {
    const { files } = await make(SECRETS, { app: 'https://app.example/' }, { math })
    const page = new DOMParser().parseFromString(files['start.html']!, 'text/html')
    const text = page.querySelector('main')!.textContent!.replace(/\s+/g, ' ')
    expect(page.title).toBe('A Salaries page — Garden')
    for (const words of [
      'About Salaries',
      'Salaries Salaries Salaries the words',
      'm Salaries r s',
      '(This note is not part of this website)',
      '(This file is not part of this website)',
      '(This picture is not part of this website)',
      '(A table that is not part of this website)',
      '(A canvas that is not part of this website)',
      'Title Salaries',
      'cell',
      'a footnote',
      'inline Salaries',
      'done',
      'html',
      'app here web data',
      'jump mail',
    ]) {
      expect(text).toContain(words)
    }
    expect(page.querySelector('main a[rel]')?.getAttribute('href')).toBe('https://example.org/')
  })

  it('leaves no words of a link when that is wanted', async () => {
    const { files } = await make(SECRETS, { words: 'hide' })
    const inner = mainOf(files['sub/inner.html'])
    expect(inner).toContain('in <span class="left-out">not published</span>')
    expect(inner).not.toContain('Salaries')
    expect(Object.values(files).join('')).not.toContain('Salaries')
  })

  it('never takes a published note for a private one of the same name', async () => {
    const vault = { 'Work/Plan.md': 'zq', 'Garden/Sub/Plan.md': 'mine', 'Garden/A.md': '[[Work/Plan]] ![[Work/Plan]]' }
    const { plan, files } = await make(vault)
    expect(mainOf(files['a.html'])).toBe(
      '<h1>A</h1>\n<p>Plan <span class="left-out">(This note is not part of this website)</span></p>',
    )
    expect(plan.private).toEqual([{ target: 'Work/Plan.md', from: ['Garden/A.md'], label: 'Plan', isFile: false }])
  })

  it.each(['false', 'False', '"no"', 'NO', 'off', '[false]', "'false' # until June"])('understands publish: %s', async (value) => {
    const { plan } = await make({ 'Garden/A.md': `---\npublish: ${value}\n---\n`, 'Garden/B.md': '---\npublish: true\n---\n' })
    expect([plan.pages.length, plan.optedOut]).toEqual([1, ['Garden/A.md']])
  })

  it('says neither where the app is nor what an address in it names', async () => {
    const text = 'https://app.example/#/open?file=Zq/A <https://app.example/#/n/zq> <spacelink://open?file=zq> <spacelink:folder?path=zq> [w](https://app.example/#/n/zq) https://app.example.org/'
    const body = await bodyOf(text, {}, { app: 'https://app.example/' })
    const gone = '<span class="left-out">(This link is not part of this website)</span>'
    expect(body).toBe(`<p>${gone} ${gone} ${gone} ${gone} w <a rel="noreferrer" href="https://app.example.org/">https://app.example.org/</a></p>`)
  })

  it('takes nothing from a hidden folder, should the vault know one', async () => {
    const vault = { 'Garden/A.md': '[[.trash/B]] ![[.trash/c.png]] ![](.trash/c.png)', 'Garden/.trash/B.md': 'zq', 'Garden/.trash/c.png': 'zq' }
    const { plan, files } = await make(vault, { outside: true })
    expect(Object.keys(files)).toEqual(['site.css', 'index.html', 'a.html'])
    expect(plan.private.map(({ label }) => label)).toEqual(['B', 'c.png'])
  })

  it('leaves templates and the memory of the AIs out, unless they were chosen', async () => {
    const vault = { 'A.md': '[[Memory/B]]', 'Memory/B.md': '', 'Memory/Tasks/C.md': '', 'Templates/D.md': '', 'Templates2/E.md': '' }
    const aside = ['Memory', 'Templates']
    const pagesOf = async (folder: string): Promise<string[]> =>
      (await planSite(sourceOf(vault), choices({ folder, aside }))).pages.map(({ from }) => from)
    expect(await pagesOf('')).toEqual(['A.md', 'Templates2/E.md'])
    expect(await pagesOf('Memory')).toEqual(['Memory/B.md', 'Memory/Tasks/C.md'])
    expect(await pagesOf('Memory/Tasks')).toEqual(['Memory/Tasks/C.md'])
  })
})

describe('what a page may hold', () => {
  it.each<[what: string, text: string, expected: string]>([
    ['marks', '**a** *b* ~~c~~ ==d== `e`', '<p><strong>a</strong> <em>b</em> <del>c</del> <mark>d</mark> <code>e</code></p>'],
    ['HTML', '<b>a</b> <i>b</i> <u>c</u> <kbd>d</kbd>', '<p><strong>a</strong> <em>b</em> c d</p>'],
    ['a tag', '#garden', '<p><span class="tag">#garden</span></p>'],
    ['a checkbox', '- [x] a', '<ul class="task-list">\n<li class="task-item"><input class="task-checkbox" type="checkbox" disabled="" checked="" aria-label="Done">a</li>\n</ul>'],
    ['the sides of a table', '| a | b |\n| :-- | --: |', '<table>\n<thead>\n<tr>\n<th align="left">a</th>\n<th align="right">b</th>\n</tr>\n</thead>\n</table>'],
    ['code', '```js\na < b\n```', '<pre class="code-block"><code>a &lt; b\n</code></pre>'],
    ['a list with a start', '3. a', '<ol start="3">\n<li>a</li>\n</ol>'],
    ['another website', '[a](https://example.org/x?a=1&b=2)', '<p><a rel="noreferrer" href="https://example.org/x?a=1&amp;b=2">a</a></p>'],
    ['a picture of another website', '![a cat](https://example.org/cat.png)', '<p><a rel="noreferrer" href="https://example.org/cat.png">a cat</a></p>'],
    ['a picture of another website in a link', '[![a cat](//example.org/cat.png)](https://example.org)', '<p><a rel="noreferrer" href="https://example.org/">a cat</a></p>'],
    ['a sound of another website', '<audio src="https://example.org/a.mp3" autoplay></audio>', '<p><a rel="noreferrer" href="https://example.org/a.mp3">Sound</a></p>'],
    ['a link that runs', '<a href="javascript:alert(1)">a</a> <a href="tel:1">b</a>', '<p>a b</p>'],
    ['a sound', '![[a.mp3]]', '<audio controls="" src="files/a.mp3"></audio>'],
    ['a film', '![[b.mp4]]', '<video controls="" src="files/b.mp4"></video>'],
    ['a document', '![[Files/c d.pdf]] [[c d.pdf|read]]', '<p></p><a href="files/c-d.pdf">c d.pdf</a> <a href="files/c-d.pdf">read</a><p></p>'],
    ['a picture with its folder', '![[Files/e.png]] ![f](Files/e.png)', '<p><img src="files/e.png" alt="e.png"> <img src="files/e.png" alt="f"></p>'],
    ['the note in itself', '![[Note]]', '<a href="note.html">Note</a>'],
  ])('%s', async (_, text, expected) => {
    const vault = { 'Garden/a.mp3': '1', 'Garden/b.mp4': '2', 'Garden/Files/c d.pdf': '3', 'Garden/Files/e.png': '4' }
    expect(await bodyOf(text, vault)).toBe(expected)
  })

  it('draws a formula without a script, a font or its source', async () => {
    const math = await loadMathDrawer()
    const body = await bodyOf('a $x^2 %hidden\n$ b\n\n$$\n\\color{red}\\frac{1}{2}\n$$', {}, {}, { math })
    const page = new DOMParser().parseFromString(body, 'text/html')
    expect(page.querySelectorAll('math')).toHaveLength(2)
    expect(page.querySelector('math[display=block] mfrac')).not.toBeNull()
    expect(page.querySelector('annotation, span.math, .katex, [style]')).toBeNull()
    expect(body).not.toContain('hidden')
    expect(page.body.textContent?.replace(/\s+/g, ' ').trim()).toBe('a x2 b 12')
    // What cannot be drawn stays as it was typed.
    expect(await bodyOf('$\\nonsense{$', {}, {}, { math })).toBe('<p><code>\\nonsense{</code></p>')
    expect(await bodyOf('$x$')).toBe('<p><code>x</code></p>')
  })

  it('leads footnotes and headings of the same name to the right place', async () => {
    const body = await bodyOf('a[^x]\n\n## Soil\n\n## Soil\n\n[[#Soil]]\n\n[^x]: note')
    const page = new DOMParser().parseFromString(body, 'text/html')
    const ids = [...page.querySelectorAll('[id]')].map(({ id }) => id)
    expect(new Set(ids).size).toBe(ids.length)
    expect(ids).toEqual(expect.arrayContaining(['h-soil', 'h-soil-2']))
    for (const link of page.querySelectorAll('a[href^="#"]')) {
      expect(ids).toContain(decodeURIComponent(link.getAttribute('href')!.slice(1)))
    }
  })

  it('has nothing on it but what is on the list', async () => {
    const { files } = await make({
      'Garden/A.md':
        '<section class="x callout" id="i"><font color=red>a</font><marquee>b</marquee><center>c</center></section>\n\n' +
        '<table><tr><td style="background:url(https://x.org)" background="https://x.org" width=3 colspan=2>d</td></tr></table>\n\n' +
        '<math href="https://x.org"><mi>e</mi></math> <picture><source srcset="https://x.org/a"><img src="https://x.org/b"></picture>' +
        '<video poster="https://x.org/c"><source src="https://x.org/d"></video><svg><a xlink:href="https://x.org">f</a><image href="https://x.org/e"/></svg>',
    })
    const main = mainOf(files['a.html'])
    expect(main).not.toMatch(/style=|\sdata-|\son\w+=|<script|src=["']?\s*(?:http|\/\/)|background|poster|srcset|<svg|<math/i)
    expect(main.replace(/<[^>]*>/g, '').replace(/\s+/g, ' ')).toBe(
      // Text in a drawing may be under another part of it, or out of the frame, so none of it is taken over.
      'A abc d e PictureFilm(This drawing is not part of this website)',
    )
    expect(main).toContain('<div class="callout" id="p-1">')
    expect(main).toContain('<td colspan="2">d</td>')
  })
})

describe('what a note says only to its owner', () => {
  const PRIVATE: Vault = { 'Zq/Mia gets fired.md': 'zqtext', 'Zq/Report.pdf.md': 'zqtext' }
  const APP = 'https://notes.example/'

  it.each([
    'https://notes.example/#/open?path=Zq%2FMia%20gets%20fired.md',
    'https://me@notes.example/#/open?path=Zq%2FMia%20gets%20fired.md',
    'http://notes.example/#/open?path=Zq%2FMia%20gets%20fired.md',
    'https://notes.example./#/open?path=Zq%2FMia%20gets%20fired.md',
    'https://notes.example:443/#/open?path=Zq%2FMia%20gets%20fired.md',
    'http://192.168.1.7:8080/#/open?path=Zq%2FMia%20gets%20fired.md',
    'spacelink:open?path=Zq%2FMia%20gets%20fired.md',
  ])('an address of the app says where a private note lies, and stays out: %s', async (address) => {
    const { files } = await make(
      {
        ...PRIVATE,
        'Garden/A.md': `# See ${address}\n\n${address} <${address}> [${address}](${address}) [x](${address}) ![${address}](x.png)\n\n<a href="${address}">${address}</a>`,
        'Garden/B.md': `---\ntitle: "${address}"\n---\nx`,
      },
      { app: APP },
    )
    for (const file of Object.values(files)) expect(file).not.toMatch(/Zq|Mia|fired/i)
    expect(files['a.html']).toContain('(This link is not part of this website)')
  })

  it('keeps the links to other websites, and those about the app', async () => {
    const body = await bodyOf('https://x.org/#/a?b=c [y](https://notes.example.org/a) spacelink: a word', {}, { app: APP })
    expect(body.replace(/ rel="noreferrer"/g, '')).toBe(
      '<p><a href="https://x.org/#/a?b=c">https://x.org/#/a?b=c</a> <a href="https://notes.example.org/a">y</a> spacelink: a word</p>',
    )
  })

  it.each([
    '<canvas>zq</canvas>',
    '<dialog>zq</dialog>',
    '<div popover>zq</div>',
    '<meter value="1">zq</meter>',
    '<progress>zq</progress>',
    '<ruby>a<rp>zq</rp></ruby>',
    '<svg><text display="none">zq</text></svg>',
    '<math><mphantom><mi>zq</mi></mphantom></math>',
    '<p style="display:none">zq</p>',
    '<p style="visibility:hidden">zq</p>',
    '<p style="opacity:0">zq</p>',
    '<p style="font-size:0">zq</p>',
    '<p style="color:transparent">zq</p>',
    '<p style="position:absolute;left:-9999px">zq</p>',
    '<p style="height:0px;overflow:hidden">zq</p>',
  ])('leaves out what HTML hides from the reader: %s', async (html) => {
    expect(await bodyOf(`word\n\n${html}`)).not.toContain('zq')
  })

  it.each(['color:red', 'color:rgb(255, 0, 0)', 'text-align:left', 'width:100%', 'height:0.5em', 'opacity:0.5', 'font-size:0.8em', 'transform:none'])(
    'keeps text with a harmless look: %s',
    async (style) => {
      expect(await bodyOf(`<p style="${style}">word</p>`)).toContain('word')
    },
  )

  it.each([
    '> A quote.\n> [!comment] zqname, 2026-01-02 10:00\n> zqtext',
    '> [!note] Title\n> Text.\n> [!comment] zqname\n> zqtext',
    '<div>\n> [!comment] zqname\n> zqtext\n</div>',
    'Text.\n\n> [!comment] zqname ^[zqtext]',
    'Text.\n\n> [!comment] zqname\n> See [^1].\n\n[^1]: zqtext',
    // One `%%` in the comment finds its other half behind it.
    'Text.\n\n> [!comment] me\n> 5 %% of it\n\nzqtext %%',
  ])('leaves out a comment that is drawn as no box: %s', async (text) => {
    const { files } = await make({ 'Garden/A.md': text, 'Garden/B.md': '![[A]]' })
    for (const file of Object.values(files)) expect(file).not.toMatch(/zq/)
  })

  it('leaves out a comment that another note embeds by its block', async () => {
    const { files } = await make({ 'Garden/A.md': 'Text.\n\n> [!comment] me\n> zqtext ^c1', 'Garden/B.md': 'x ![[A#^c1]]' })
    expect(files['b.html']).not.toContain('zqtext')
  })

  it('takes a canvas and a base for private, also when a link leads to one', async () => {
    const { plan, files } = await make({
      'Garden/A.md': '[[B.canvas]] [x](B.canvas) ![](B.canvas) [[T.base]] [y](T.base)',
      'Garden/B.canvas': '{"nodes":[{"type":"file","file":"Zq/Plan.md"}]}',
      'Garden/T.base': 'filters: file.inFolder("Zq")',
    })
    expect(Object.keys(files)).toEqual(['site.css', 'index.html', 'a.html'])
    expect([plan.files, plan.canvases, plan.tables]).toEqual([[], ['Garden/A.md'], ['Garden/A.md']])
  })

  it('does not put a file in the place of a private note of its name', async () => {
    const { plan, files } = await make({ ...PRIVATE, 'Garden/A.md': '[[Report.pdf]] ![[Report.pdf]]', 'Garden/Report.pdf': '%PDF' })
    expect(plan.files).toEqual([])
    expect(plan.private.map(({ target }) => target)).toEqual(['Zq/Report.pdf.md'])
    expect(mainOf(files['a.html'])).not.toContain('<a')
  })

  it('does not say where a private note lies when the link is written as Windows writes a path', async () => {
    const text = '[[Zq\\Mia gets fired]] [[Zq\\Nobody]] [[\\Zq\\Mia gets fired|her]]\n\n<b>[[Zq\\Mia gets fired]]</b>\n\n<table><tr><td>[[Zq/Mia gets fired\\|she]]</td></tr></table>'
    const { plan, files } = await make({ ...PRIVATE, 'Garden/A.md': text })
    for (const file of Object.values(files)) expect(file).not.toMatch(/Zq/)
    expect(plan.private.map(({ target, label }) => [target, label])).toEqual([
      ['Zq/Mia gets fired.md', 'Mia gets fired'],
      [null, 'Nobody'],
    ])
  })

  it('does not say it in a link to a heading that names a private note', async () => {
    const vault = {
      ...PRIVATE,
      'Garden/A.md': '## About [[Zq/Mia gets fired]]\n\n## The soil\n\n[[#About Zq/Mia gets fired]] [[#the soil]]',
      'Garden/B.md': '[[A#About Zq/Mia gets fired]] ![[A#About Zq/Mia gets fired]] [[A#About Zq/Mia gets fired|x]]',
    }
    const kept = (await make(vault)).files
    expect(kept['b.html']).toContain('A &gt; About Mia gets fired</a>')
    expect(kept['b.html']).toContain('<div class="embed-title">A &gt; About Mia gets fired</div>')
    expect(kept['a.html']).toContain('#h-the-soil">the soil</a>')
    for (const file of Object.values(kept)) expect(file).not.toMatch(/Zq/)
    for (const file of Object.values((await make(vault, { words: 'hide' })).files)) expect(file).not.toMatch(/Zq|Mia/)
  })

  it('leads, or says that it leads nowhere, also where a link was typed as HTML', async () => {
    const { plan, files } = await make({ ...PRIVATE, 'Garden/B.md': 'x', 'Garden/A.md': '<a href="B.md">b</a> <a href="../Zq/Mia%20gets%20fired.md">her</a> <a href="?x">c</a>' })
    expect(mainOf(files['a.html'])).toContain('<a href="b.html">b</a> her c')
    expect(plan.private.map(({ target }) => target)).toEqual(['Zq/Mia gets fired.md'])
  })

  it('tells a file that is not there from a note', async () => {
    const text = '<img src="x"> ![](Zq/none.png) ![[gone.canvas]] [[Lost.pdf]] [[Lost]] [[Node.js]] ![](<../Zq/Mia gets fired.md>)'
    const { plan } = await make({ ...PRIVATE, 'Garden/A.md': text })
    expect(plan.private.map(({ target, label, isFile }) => [target, label, isFile])).toEqual([
      [null, 'gone.canvas', true],
      [null, 'Lost', false],
      [null, 'Lost.pdf', true],
      ['Zq/Mia gets fired.md', 'Mia gets fired', false],
      [null, 'Node.js', false],
      [null, 'none.png', true],
      [null, 'x', true],
    ])
  })

  it('does not say where a private note lies when a link to it stands inside HTML', async () => {
    const text = '<div>\n[[Zq/Mia gets fired]] [[Zq/Mia gets fired|her]] [[Example]]\n</div>'
    expect(await bodyOf(text, PRIVATE)).toBe('<div>\nMia gets fired her [[Example]]\n</div>')
    expect(await bodyOf(text, PRIVATE, { words: 'hide' })).not.toMatch(/Zq|Mia|her/)
  })

  it.each([
    '{publish: false}',
    '{a: 1, "publish": false}',
    'publish: !!bool false',
    'publish: \u201cfalse\u201d',
  ])('takes a note for private that says it in another way: %s', async (yaml) => {
    const { plan } = await make({ 'Garden/A.md': `---\n${yaml}\n---\nzq`, 'Garden/B.md': 'x' })
    expect(plan.optedOut).toEqual(['Garden/A.md'])
  })

  it.each(['---\npublish: false\n\nzq', '\n---\npublish: false\n---\nzq'])(
    'also when its properties are not closed, or not on the first line: %j',
    async (text) => {
      expect((await make({ 'Garden/A.md': text, 'Garden/B.md': 'x' })).plan.optedOut).toEqual(['Garden/A.md'])
    },
  )

  it('publishes a note that only talks about it', async () => {
    const vault = { 'Garden/A.md': 'Write `publish: false` to keep a note back.\n\npublish: false', 'Garden/B.md': '---\n# publish: false\npublish: true\n---\nx' }
    expect((await make(vault)).plan.optedOut).toEqual([])
  })

  it('leaves a single note aside, and a folder typed in small letters', async () => {
    const vault = { 'A.md': 'x', 'Bookmarks.md': 'x', 'Bookmarks.md.md': 'x', 'Templates/T.md': 'x', 'Templates 2/T.md': 'x' }
    const { plan } = await make(vault, { folder: '', aside: ['Bookmarks.md', 'templates'] })
    expect(plan.pages.map(({ from }) => from)).toEqual(['A.md', 'Bookmarks.md.md', 'Templates 2/T.md'])
  })

  it('leaves out a file that a browser may open as a page, whatever its name', async () => {
    const page = '\n<script>alert(1)</script>'
    const { plan } = await make({
      'Garden/A.md': '[a](a.rdf) [b](b.xyz) [c](c.php5) [d](d.txt) [e](e.xyz) [f](f)',
      'Garden/a.rdf': page,
      'Garden/b.xyz': page,
      'Garden/c.php5': 'x',
      'Garden/d.txt': page,
      'Garden/e.xyz': 'x < y',
    })
    expect(plan.unsafe).toEqual(['Garden/a.rdf', 'Garden/b.xyz', 'Garden/c.php5'])
    expect(plan.files.map(({ from }) => from)).toEqual(['Garden/d.txt', 'Garden/e.xyz'])
  })

  it('finds the place of a WebP, which stands behind the picture', async () => {
    const place = [0x4d, 0x4d, 0, 42, 0, 0, 0, 8, 0, 1, 0x88, 0x25, 0, 4, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0]
    const photo = new Uint8Array(200_000)
    photo.set(place, 199_000)
    const { plan } = await make({ 'Garden/A.md': '![[a.webp]]', 'Garden/a.webp': photo })
    expect(plan.photos).toEqual(['Garden/a.webp'])
  })
})

describe('making it', () => {
  const FILES: Vault = { 'Garden/A.md': '![[a.png]] ![[b.png]] ![[Other/c.png]]', 'Garden/a.png': 'a', 'Garden/b.png': 'b', 'Other/c.png': 'c' }

  it('takes files from outside along only when asked to', async () => {
    const without = await make(FILES)
    expect(without.plan.files.map(({ to }) => to)).toEqual(['files/a.png', 'files/b.png'])
    expect(mainOf(without.files['a.html'])).toContain('(This picture is not part of this website)')
    const along = await make(FILES, { outside: true })
    expect(along.plan.outside).toEqual(['Other/c.png'])
    expect(along.files['files/c.png']).toBe('c')
    expect(along.files['a.html']).toContain('src="files/c.png"')
  })

  it('makes nothing when files cannot be read', async () => {
    const source = sourceOf(FILES)
    const plan = await planSite(source, choices())
    const broken = { ...source, read: () => Promise.reject(new Error('offline')) }
    const all = async (): Promise<Blob> => zipOf(siteFiles(broken, choices(), plan))
    await expect(all()).rejects.toThrow('Could not read 2 files. Check the connection and try again.')
    expect((await planSite(broken, choices())).unread).toEqual(['Garden/a.png', 'Garden/b.png'])
  })

  it('looks at a drawing once more, and at whether a note still wants to go', async () => {
    const vault: Vault = {
      'Garden/A.md': '![[a.svg]]',
      'Garden/a.svg': '<svg xmlns="http://www.w3.org/2000/svg"><path d="M0 0"/></svg>',
    }
    const source = sourceOf(vault)
    const plan = await planSite(source, choices())
    expect(plan.files).toHaveLength(1)
    vault['Garden/a.svg'] = '<svg xmlns="http://www.w3.org/2000/svg" onload="x()"/>'
    await expect(zipOf(siteFiles(source, choices(), plan))).rejects.toThrow('Could not read 1 file. Check')
    const changed = { ...source, notes: new Map([['Garden/A.md', makeNote('Garden/A.md', '---\npublish: no\n---\n', 1)]]) }
    await expect(zipOf(siteFiles(changed, choices(), plan))).rejects.toThrow('The notes have changed')
  })

  it('says how far it is, and stops when told to', async () => {
    const vault = Object.fromEntries(Array.from({ length: 5 }, (_, i) => [`Garden/${i}.md`, 'x']))
    const [notes, pages]: [string[], string[]] = [[], []]
    await make(vault, {}, {
      onNote: (done, all) => notes.push(`${done} of ${all}`),
      onPage: (page, all) => pages.push(`${page} of ${all}`),
    })
    expect([notes.at(-1), pages[0], pages.at(-1)]).toEqual(['5 of 5', '1 of 5', '5 of 5'])
    const stop = new AbortController()
    const planned = planSite(sourceOf(vault), choices(), { signal: stop.signal, onNote: () => stop.abort() })
    await expect(planned).rejects.toThrow(/abort/i)
  })

  it('says which photos may tell where they were taken, and which notes are not saved', async () => {
    const photo = new Uint8Array([0xff, 0xd8, 0x4d, 0x4d, 0, 42, 0, 0, 0, 8, 0, 1, 0x88, 0x25, 0, 4, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0])
    const { plan } = await make(
      { 'Garden/A.md': '![[a.jpg]] ![[b.jpg]]', 'Garden/a.jpg': photo, 'Garden/b.jpg': 'none' },
      { unsaved: new Set(['Garden/A.md', 'Other/B.md']) },
    )
    expect([plan.photos, plan.unsaved]).toEqual([['Garden/a.jpg'], ['Garden/A.md']])
  })

  it('refuses what is too large, in words', async () => {
    const plan = await planSite(sourceOf(FILES), choices())
    expect(tooLarge(plan)).toBeNull()
    expect(tooLarge({ ...plan, size: 612 * 1024 * 1024 })).toBe('This is too large for one website: 612 MB of 500 MB.')
    expect(tooLarge({ ...plan, pages: Array(MAX_PAGES + 1).fill(plan.pages[0]) })).toMatch('5001 of 5000 pages')
    expect(tooLarge({ ...plan, files: [{ ...plan.files[0]!, size: 201 * 1024 * 1024 }] })).toMatch('"a.png" has 201 MB of 200 MB')
    const all = zipOf(siteFiles(sourceOf(FILES), choices(), { ...plan, size: Infinity }))
    await expect(all).rejects.toThrow('too large')
  })

  it('ends in time with notes that mean harm', async () => {
    // Not deeper: the DOM of the tests calls itself for each. A browser ends at 512, whatever is written.
    const deep = `${'<div>'.repeat(200)}x\n\n${'> '.repeat(200)}y\n\n${'[[Garden/A|'.repeat(3000)}\n\n${'<b>z'.repeat(200)}`
    const before = performance.now()
    const { files } = await make({ 'Garden/A.md': deep, 'Garden/B.md': '![[A]] '.repeat(5) })
    expect(performance.now() - before).toBeLessThan(20_000)
    expect(files['a.html']).toContain('x')
  }, 30_000)
})

describe('a link that is no link in the reading view', () => {
  const vault = { 'Work/Zebra.md': 's', 'Work/Zebra.png': 'p', 'Garden/Beds.md': 'b' }
  it.each<[string, string, string]>([
    ['in the head of a table', '| # [[Work/Zebra|the plan]] |\n| --- | --- |\n| x | y |', '# Zebra'],
    ['in a cell', '| a | b |\n| --- | --- |\n| ![[Work/Zebra|the plan]] |', '>Zebra<'],
    ['before a tag', '<div>\n[[Work/Zebra<b>x</b>]]</div>', 'Zebra<strong>x'],
    ['with an address', '<div>\n[y](<../Work/Zebra.md>) and [z](../Work/Zebra.md "t")</div>', 'y and z'],
    ['a picture', '<div>\n![pic](../Work/Zebra.png)</div>', 'pic'],
    ['an address behind a cell', '| [a|b](../Work/Zebra.md) |\n| --- | --- |', '[a'],
  ])('%s, it does not say where a private note lies', async (where, text, kept) => {
    const shown = await make({ ...vault, 'Garden/A.md': text })
    expect(mainOf(shown.files['a.html'])).toContain(kept)
    expect(JSON.stringify(shown.files)).not.toMatch(/Work/)
    // A picture outside of the folder is counted among those that can be taken along.
    if (where === 'a picture') return
    expect(shown.plan.private.map(({ target }) => target)).toEqual(['Work/Zebra.md'])
    const hidden = await make({ ...vault, 'Garden/A.md': text }, { words: 'hide' })
    expect(JSON.stringify(hidden.files)).not.toMatch(/Work|Zebra/)
    expect(mainOf(hidden.files['a.html'])).toContain('not published')
  })

  it.each([
    ['brackets in its address', '[y](../Work/Takeover%20(draft).md)'],
    ['brackets in brackets', '[y](../Work/Takeover%20\\(draft\\).md#a(b(c)))'],
    ['a title in brackets', '[y](../Work/Takeover%20%28draft%29.md (the plan))'],
    ['a title with a quote in it', '[y](../Work/Takeover%20%28draft%29.md "a \\" b")'],
    ['blanks around it', '[y]( ../Work/Takeover%20%28draft%29.md )'],
    ['a line of its own', '[y](\n../Work/Takeover%20%28draft%29.md\n"the\nplan")'],
  ])('does not say where a private note lies with %s', async (_what, typed) => {
    const vault = { 'Work/Takeover (draft).md': 's', 'Garden/A.md': `<div>\n${typed} end</div>` }
    const shown = await make(vault)
    expect(mainOf(shown.files['a.html'])).toContain('y end')
    expect(JSON.stringify(shown.files)).not.toMatch(/Work|Takeover/)
    expect(shown.plan.private.map(({ target }) => target)).toEqual(['Work/Takeover (draft).md'])
    const hidden = await make(vault, { words: 'hide' })
    expect(mainOf(hidden.files['a.html'])).toContain('not published end')
  })

  it('is soon done with a hostile note', async () => {
    const start = performance.now()
    for (const piece of ['](a', '](a(b)', '](((a)', '](a (', '](a "', '](a ', '](a\\', '[](a\n']) await make({ 'Garden/A.md': `<div>\n${piece.repeat(30_000)}</div>` })
    expect(performance.now() - start).toBeLessThan(15_000)
  }, 120_000)

  it('leaves what only looks like one as it is', async () => {
    const text = '<div>\nf[0](x) [a](https://example.com/b) [c](#d) [[Name]] [[Name</div>'
    expect(await bodyOf(text)).toContain('f[0](x) [a](https://example.com/b) [c](#d) [[Name]] [[Name')
  })
})

describe('diagrams, code and tasks on a website', () => {
  const svg = (words: string): string => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 9 9"><text>${words}</text></svg>`
  const pictureOf = (words: string, links: string[] = []): SiteDiagram => {
    const one = (which: string) => ({ svg: svg(`${which} ${words}`), width: 700, height: 90, alt: `Flowchart: ${words}`, links })
    return { light: one('light'), dark: one('dark') }
  }
  const asked: string[] = []
  const drawDiagram = async (text: string): Promise<SiteDiagram | null> => {
    asked.push(text)
    if (text.includes('oops')) return null
    return pictureOf(text.trim(), text.includes(':::') ? ['Secret'] : [])
  }
  const fence = (text: string): string => `\`\`\`mermaid\n${text}\n\`\`\`\n`
  beforeEach(() => void (asked.length = 0))

  it('a diagram is two files, one for a dark screen, drawn once however often it is shown', async () => {
    const vault = { 'Garden/A.md': `# A\n\n${fence('one')}\n^flow\n\n[[#^flow]]`, 'Garden/Deep/B.md': `${fence('one')}\n${fence('two')}` }
    const { files, plan } = await make(vault, {}, { drawDiagram })
    expect(asked).toEqual(['one\n', 'two\n'])
    expect(Object.keys(files).filter((name) => name.endsWith('.svg'))).toEqual(['diagrams/1.svg', 'diagrams/1-dark.svg', 'diagrams/2.svg', 'diagrams/2-dark.svg'])
    expect(files['diagrams/2-dark.svg']).toBe(svg('dark two'))
    expect(mainOf(files['a.html'])).toContain(
      '<figure class="diagram is-wide" id="p-1"><picture><source srcset="diagrams/1-dark.svg" media="(prefers-color-scheme: dark)">' +
        '<img src="diagrams/1.svg" alt="Flowchart: one" width="700" height="90"></picture></figure>',
    )
    expect(mainOf(files['a.html'])).toContain('href="a.html#p-1"')
    expect(files['deep/b.html']).toContain('src="../diagrams/2.svg"')
    expect(plan.size).toBeGreaterThan(4 * svg('').length)
  })

  it('links the notes a diagram names, and says less about a private one', async () => {
    const vault = {
      'Garden/A.md': `${fence('A["[[B|the b]]"] --> C["[[Work/Secret|our secret]]"]')}\n${fence('S:::internal-link')}`,
      'Garden/B.md': 'b',
      'Work/Secret.md': 's',
    }
    const kept = await make(vault, {}, { drawDiagram })
    expect(asked[0]).toBe('A["the b"] --> C["our secret"]\n')
    expect(mainOf(kept.files['a.html'])).toContain('<ul class="diagram-links"><li><a href="b.html">the b</a></li></ul>')
    expect(kept.plan.private.map(({ target }) => target)).toEqual(['Work/Secret.md'])
    const hidden = await make(vault, { words: 'hide' }, { drawDiagram })
    expect(JSON.stringify(hidden.files)).not.toContain('our secret')
    expect(asked).toContain('A["the b"] --> C["not published"]\n')
    expect(mainOf(hidden.files['a.html'])).toContain('(This diagram is not part of this website)')
    expect(JSON.stringify(hidden.files)).not.toMatch(/Work\/|\[\[/)
  })

  it.each<['keep' | 'hide', string, string]>([
    ['keep', 'the plan', 'Takeover of Acme'],
    ['hide', 'not published', 'not published'],
  ])('one that cannot be drawn says no more of a private note than its picture would, %s', async (words, quoted, boxed) => {
    const text = 'oops\n  A["[[Work/Takeover of Acme|the plan]]"] --> B{{{\n  [[Work/Takeover of Acme]]\n  C[[Two edges]]'
    const vault = { 'Garden/A.md': fence(text), 'Work/Takeover of Acme.md': 's' }
    for (const draw of [{ drawDiagram }, {}]) {
      const { files, plan } = await make(vault, { words }, draw)
      expect(mainOf(files['a.html'])).toContain(`oops\n  A["${quoted}"] --&gt; B{{{\n  [[${boxed}]]\n  C[[Two edges]]\n</code>`)
      expect(JSON.stringify(files)).not.toMatch(words === 'hide' ? /Acme/ : /Work\//)
      expect(plan.private.map(({ target }) => target)).toEqual(['Work/Takeover of Acme.md'])
    }
  })

  it('one that cannot be drawn is its text, without the remarks in it', async () => {
    const text = '%%{init: {}}%%\noops\n  %% nobody saw this\nA-->B'
    const { files, plan } = await make({ 'Garden/A.md': fence(text) }, {}, { drawDiagram })
    expect(mainOf(files['a.html'])).toContain('<pre class="code-block"><code>%%{init: {}}%%\noops\nA--&gt;B\n</code></pre>')
    expect(Object.keys(files)).not.toContain('diagrams/1.svg')
    expect([...plan.diagrams.values()]).toEqual([null])
  })

  it('writes no file with more than a drawing in it', async () => {
    const bad = async (): Promise<SiteDiagram> => ({ light: { ...pictureOf('x').light, svg: svg('</text><script/><text>') }, dark: pictureOf('x').dark })
    await expect(make({ 'Garden/A.md': fence('x') }, {}, { drawDiagram: bad })).rejects.toThrow('A diagram holds more than a drawing')
  })

  it('code has classes and no style, and only those of code', async () => {
    const colour = (_: string, code: string): string => `<span class="tok-keyword">${code.trim()}</span>`
    expect(await bodyOf('```js\nif\n```\n\n<span class="tok-keyword tok-secret">x</span>', {}, {}, { colour })).toBe(
      '<pre class="code-block"><code><span class="tok-keyword">if</span></code></pre>\n<p><span class="tok-keyword">x</span></p>',
    )
  })

  it('every state of a task has its name', async () => {
    const body = await bodyOf('- [ ] a\n- [x] b\n- [/] c\n- [<] d')
    expect([...body.matchAll(/aria-label="([^"]+)"/g)].map(([, name]) => name)).toEqual(['To do', 'Done', 'Half done', 'Planned'])
    expect(body).toContain('<span class="task-sign" role="img" aria-label="Half done">/</span>c')
    expect(body).toContain('aria-label="Planned">&lt;</span>d')
  })

  it('keeps line breaks and directions as they are read in the app', async () => {
    expect(await bodyOf('a\nb', {}, { breaks: true })).toBe('<p>a<br>\nb</p>')
    expect(await bodyOf('a\nb')).toBe('<p>a\nb</p>')
    expect(await bodyOf('مرحبا')).toBe('<p dir="auto">مرحبا</p>')
  })

  it('has the colours of the app for code', () => {
    const theme = readFileSync('src/styles/theme.css', 'utf8')
    const [light, dark] = [/:root \{([^}]*)\}/, /:root\[data-theme='dark'\] \{([^}]*)\}/].map((block) => block.exec(theme)![1]!)
    const [day, night] = SITE_CSS.split('@media (prefers-color-scheme: dark)')
    for (const [, kind] of SITE_CSS.matchAll(/\.tok-(\w+)/g)) {
      const name = kind === 'inserted' ? 'text-success' : kind === 'deleted' ? 'text-error' : `code-${kind}`
      for (const [sheet, site] of [[light, day], [dark, night]]) {
        const value = new RegExp(`--${name}: (#[0-9a-f]{6})`).exec(sheet!)![1]
        expect(site).toContain(`--${kind}: ${value};`)
      }
    }
  })
})

/** All that the pages say, read in every way: for their text also without the elements in it. */
function readOut(files: Record<string, string>): string {
  const signs: Record<string, string> = { amp: '&', sol: '/', period: '.', lt: '<', gt: '>', quot: '"', nbsp: ' ' }
  const read: string[] = []
  for (const [name, file] of Object.entries(files)) {
    if (name === 'site.css') continue
    for (let text of [`${name}\n${file}`, file.replace(/<[^>]*>/g, '')]) {
      for (let times = 0; times < 4; times += 1) {
        read.push(text)
        text = text
          .replace(/%[\da-f]{2}/gi, (sign) => String.fromCharCode(parseInt(sign.slice(1), 16)))
          .replace(/&#(x?)([\da-f]+);/gi, (_, hex: string, code: string) => String.fromCodePoint(parseInt(code, hex ? 16 : 10)))
          .replace(/&(\w+);/g, (sign, word: string) => signs[word] ?? sign)
      }
    }
  }
  return read.join('\n').replace(/[\u00ad\u200b]/g, '')
}

describe('the last look at what is finished', () => {
  const NOTES: Vault = { 'Work/Zebra.md': 's', 'Work/Mia Gets/Über (alt).md': 's', 'Home.md': 's', 'Garden/Beds.md': 'b', 'Garden/x.png': 'PNG' }
  /** An address, however it is written, and the note it leads to. */
  const ADDRESSES: [address: string, note: string][] = [
    ['../Work/Zebra.md', 'Work/Zebra.md'],
    ['Work/Zebra.md', 'Work/Zebra.md'],
    ['/Work/Zebra.md', 'Work/Zebra.md'],
    ['./../Work/./Zebra.md', 'Work/Zebra.md'],
    ['../Work//Zebra.md', 'Work/Zebra.md'],
    ['../Garden/../Work/Zebra.md', 'Work/Zebra.md'],
    ['Work/Zebra', 'Work/Zebra.md'],
    ['../Work/Zebra', 'Work/Zebra.md'],
    ['..\\Work\\Zebra.md', 'Work/Zebra.md'],
    ['C:\\Notes\\Work\\Zebra.md', 'Work/Zebra.md'],
    ['Work\\Zebra', 'Work/Zebra.md'],
    ['wORK/zEBRA.MD', 'Work/Zebra.md'],
    ['Work%2FZebra.md', 'Work/Zebra.md'],
    ['Work%2fZebra', 'Work/Zebra.md'],
    ['%57ork/%5Aebra%2Emd', 'Work/Zebra.md'],
    ['Work%252FZebra.md', 'Work/Zebra.md'],
    ['Work%5CZebra.md', 'Work/Zebra.md'],
    ['Work&#47;Zebra.md', 'Work/Zebra.md'],
    ['Work&#x2F;Zebra&period;md', 'Work/Zebra.md'],
    ['Work&sol;Zebra', 'Work/Zebra.md'],
    ['Work/Zebra.md#the-plan', 'Work/Zebra.md'],
    ['Work/Zeb\u00adra.md', 'Work/Zebra.md'],
    ['Work/\u200bZebra.md', 'Work/Zebra.md'],
    ['Work/Mia%20Gets/%C3%9Cber%20(alt).md', 'Work/Mia Gets/Über (alt).md'],
    ['Work/Mia Gets/U\u0308ber (alt).md', 'Work/Mia Gets/Über (alt).md'],
    ['Work/Mia+Gets/%C3%BCber+%28alt%29.md', 'Work/Mia Gets/Über (alt).md'],
    ['Zebra.md', 'Work/Zebra.md'],
    ['https://example.org/raw/Work/Zebra.md?x=1', 'Work/Zebra.md'],
    ['https://example.org/?file=Work%2FZebra.md', 'Work/Zebra.md'],
    ['Home.md', 'Home.md'],
  ]
  /** Where it may stand. Each is a whole note. */
  const PLACES: [where: string, note: (address: string) => string][] = [
    ['in a sentence', (address) => `See ${address} for more.`],
    ['in the middle of a word', (address) => `See Wor**ds** and ${address.slice(0, 3)}<b>${address.slice(3)}</b>.`],
    ['in a heading', (address) => `# About ${address}\n\n[[#About ${address}]]`],
    ['in code', (address) => `Type \`cat ${address}\`.`],
    ['in a block of code', (address) => `\`\`\`\ncat ${address}\n\`\`\``],
    ['in HTML', (address) => `<div>\n${address}\n</div>`],
    ['in a definition', (address) => `<div>\n[y][z]\n[z]: ${address}\n</div>`],
    ['in a definition with angles', (address) => `<div>\n[y][z]\n[z]: <${address}> 'title'\n</div>`],
    ['in a link typed in HTML', (address) => `<div>\n[y](<${address}>)\n</div>`],
    ['in a link of HTML', (address) => `<a href="${address}">y</a>`],
    ['in HTML that is shown', (address) => `\`<a href="${address}">\``],
    ['in the words of a link', (address) => `[[Beds|${address}]]`],
    ['in the words for a picture', (address) => `<img src="x.png" alt="${address}">`],
    ['in the title', (address) => `---\ntitle: '${address}'\n---\nx`],
    ['in a link in the title', (address) => `---\ntitle: '[y](<${address}>)'\n---\nx`],
    ['in HTML in the title', (address) => `---\ntitle: '<a href="${address}">y</a>'\n---\nx`],
    ['in a cell', (address) => `| a |\n| --- |\n| ${address} |`],
    ['in a footnote', (address) => `a[^1]\n\n[^1]: ${address}`],
    ['in the head of a callout', (address) => `> [!note] ${address}\n> x`],
    ['in a formula', (address) => `a $${address}$ b`],
    ['in a diagram', (address) => `\`\`\`mermaid\nA["${address}"]\n\`\`\``],
  ]

  it.each(PLACES)('finds the address of a private note, however it is written, %s', async (_where, noteOf) => {
    // A note for each, and a private one for that, so that one website shows them all.
    const own = (text: string, one: number): string => text.replace(/ork|eb\u00ad?ra|ets|ome(?=\.)/gi, (part) => `${part}${10 + one}`)
    const vault: Vault = { ...NOTES }
    ADDRESSES.forEach(([address, target], one) => {
      vault[own(target, one)] = 's'
      vault[`Garden/A${10 + one}.md`] = noteOf(own(address, one))
    })
    for (const words of ['keep', 'hide'] as const) {
      const { plan, files } = await make(vault, { words, list: false })
      ADDRESSES.forEach(([, target], one) => {
        const from = `Garden/A${10 + one}.md`
        const [folder, name] = [own(target, one).split('/')[0]!, own(target, one).split('/').at(-1)!.slice(0, -3)]
        const page = `a${10 + one}.html`
        const said = readOut({ page: files[page]!, menu: files['index.html']!.split('<li>').find((line) => line.includes(page))! }).toLowerCase()
        const text = `${words}: ${vault[from]}`
        const link = plan.private.find((other) => other.target === own(target, one))
        const [saysFolder, saysName] = [target.includes('/') && said.includes(`${folder}/`.toLowerCase()), said.includes(name.toLowerCase())]
        // `<Work/Zebra.md>` in HTML is an element that no browser knows, and `%` a remark in a formula: nothing of it is there.
        if (link === undefined) expect([saysFolder && !text.includes('$'), saysName], text).toEqual([false, false])
        else expect(link.from, text).toEqual([from])
        // Nothing of it is left, or the person was shown what is.
        if (link && (saysFolder || (words === 'hide' && saysName))) expect(link.stays ?? [], text).not.toEqual([])
      })
    }
  }, 60_000)

  const pageOf = async (text: string, more: Partial<SiteChoices> = {}, vault: Vault = {}) => {
    const { plan, files } = await make({ ...NOTES, ...vault, 'Garden/A.md': text }, { list: false, ...more })
    return { html: files['a.html']!, main: mainOf(files['a.html']).replace('<h1>A</h1>\n', ''), files, linked: plan.private }
  }

  it.each<[what: string, text: string, kept: string, hidden: string]>([
    ['a definition in HTML', '<div>\n[y][z]\n[z]: ../Work/Zebra.md\n</div>', '<div>\ny\n\n</div>', '<div>\nnot published\n\n</div>'],
    ['a path in a sentence', 'See ../Work/Zebra.md.', '<p>See Zebra.</p>', '<p>See not published.</p>'],
    ['a path of a part', 'See Work/Zebra.md#Pay, ok', '<p>See Zebra, ok</p>', '<p>See not published, ok</p>'],
    ['a name with its ending', 'See Zebra.md, ok', '<p>See Zebra.md, ok</p>', '<p>See not published, ok</p>'],
    ['code', '`cat Work/Zebra.md`', '<p><code>cat Work/Zebra.md</code></p>', '<p><code>cat not published</code></p>'],
    ['a link in code', '`[[Home]]`', '<p><code>[[Home]]</code></p>', '<p><code>[[not published]]</code></p>'],
  ])('puts as much as was agreed to in the place of %s', async (_what, text, kept, hidden) => {
    expect((await pageOf(text)).main).toBe(kept)
    expect((await pageOf(text, { words: 'hide' })).main).toBe(hidden)
  })

  it.each<[what: string, text: string, target: NotePath | null, kept: string, hidden: string]>([
    // Beside `Work/Plan.md`, which is not the one that is meant.
    ['a blank typed for a shell', '`cat ~/Notes/Work/My\\ Plan.md`', 'Work/My Plan.md', '<code>cat ~/Notes/Work/My\\ Plan.md</code>', '<code>cat not published</code>'],
    ['a blank typed for a shell, without .md', '`cd Work/My\\ Plan`', 'Work/My Plan.md', '<code>cd Work/My\\ Plan</code>', '<code>cd not published</code>'],
    ['the apostrophe that a Mac makes', 'See Mia\u2019s Work/It\u2019s on.md, ok', "Mia's Work/It's on.md", "See It's on, ok", 'See not published, ok'],
    ['a \\ that Markdown takes for its own', 'See Work\\_Drafts.md, ok', 'Work/_Drafts.md', 'See _Drafts, ok', 'See not published, ok'],
    ['such a \\ in the middle of a path', 'See Work\\_Old\\Pay, ok', 'Work/_Old/Pay.md', 'See Pay, ok', 'See not published, ok'],
    ['a sign without the ; after it', '`Work&#47Plan.md`', 'Work/Plan.md', '<code>Work&amp;#47Plan.md</code>', '<code>not published</code>'],
    ['a + in a name, sent with a form', '`?f=Work%2FC%2B%2B+tips.md`', 'Work/C++ tips.md', '<code>?f=Work%2FC%2B%2B+tips.md</code>', '<code>?f=not published</code>'],
    ['a note that is not here, called like a published one', 'See ../Closed/Beds.md, ok', null, 'See ../Closed/Beds.md, ok', 'See ../Closed/Beds.md, ok'],
  ])('knows the address behind %s', async (_what, text, target, kept, hidden) => {
    const vault = Object.fromEntries(
      ['Work/My Plan', 'Work/Plan', "Mia's Work/It's on", 'Work/_Drafts', 'Work/_Old/Pay', 'Work/C++ tips'].map((path) => [`${path}.md`, 's']),
    )
    for (const [words, says] of [['keep', kept], ['hide', hidden]] as const) {
      const { main, linked } = await pageOf(text, { words }, vault)
      expect(main).toBe(`<p>${says}</p>`)
      expect(linked.map((link) => link.target)).toEqual([target])
      const stays = /Closed/.test(text) ? '../Closed/Beds.md' : words === 'keep' && text.startsWith('`') ? /[^` ]*Work.*(?=`)/.exec(text)![0].replace('?f=', '') : null
      expect(linked[0]!.stays).toEqual(stays === null ? undefined : [stays])
    }
  })

  it.each<[what: string, text: string, kept: string, hidden: string | null, linked: (NotePath | null)[]]>([
    // A link, and the number of a footnote, stand for themselves: an address ends there.
    ['two links', '[[Beds|docs]]/[[Veg/Tomato|README.md]]', '<a href="beds.html">docs</a>/<a href="veg/tomato.html">README.md</a>', '<a href="beds.html">docs</a>/<a href="veg/tomato.html">not published</a>', ['README.md']],
    ['a link before a name', '[Beds](Beds.md)/README.md', '<a href="beds.html">Beds</a>/README.md', '<a href="beds.html">Beds</a>/not published', ['README.md']],
    ['two links to published notes', '[[Beds|the beds]]/[Tomato.md](Veg/Tomato.md) [[Beds]]/Beds.md', '<a href="beds.html">the beds</a>/<a href="veg/tomato.html">Tomato.md</a> <a href="beds.html">Beds</a>/Beds.md', null, []],
    ['what a person wrote as a small number', 'Zebra.md<sup>2</sup>', 'Zebra.md<sup>2</sup>', 'not published<sup>2</sup>', ['Work/Zebra.md']],
    // Of other websites, typed without `https://`.
    ['a host', 'See github.com/acme/blob/main/README.md for it.', 'See github.com/acme/blob/main/README.md for it.', null, ['README.md']],
    ['a host with a port', '`curl localhost:3000/docs/README.md`', '<code>curl localhost:3000/docs/README.md</code>', null, ['README.md']],
    ['a host with a user', '`git clone git@example.org:acme/README.md`', '<code>git clone git@example.org:acme/README.md</code>', null, ['README.md']],
    ['a host and no note', '`example.org/acme/CHANGES.md https://example.org/acme/CHANGES.md`', '<code>example.org/acme/CHANGES.md https://example.org/acme/CHANGES.md</code>', null, []],
    ['a path of this computer', 'file:///home/mia/Closed/Pay.md', 'file:///home/mia/Closed/Pay.md', null, [null]],
    ['a folder with a dot that is none', '../my.notes/Work/Zebra.md v1.2/Work/Zebra.md', 'Zebra Zebra', 'not published not published', ['Work/Zebra.md']],
    ['a published note before it', '`Beds.md:Work/Zebra.md`', '<code>Beds.md:Work/Zebra.md</code>', '<code>Beds.md:not published</code>', ['Work/Zebra.md']],
    // What stands behind a part.
    ['a part and a comma', 'Work/Zebra.md#one,Garden/Beds.md and Work/Zebra.md#Pay; then README.md#install.', 'Zebra,Garden/Beds.md and Zebra; then README.', 'not published,Garden/Beds.md and not published; then not published.', ['README.md', 'Work/Zebra.md']],
    ['a published note at the top', '(/Beds.md) and `cp x=/Beds.md`', '(/Beds.md) and <code>cp x=/Beds.md</code>', null, []],
    // Lines that only look like the address of a link.
    ['a line for each person', 'Who reads what:\n[Ben]: Beds.md\n[Cy]: ./Veg/Tomato.md\n[Ada]: notes.md', 'Who reads what:\n[Ben]: Beds.md\n[Cy]: ./Veg/Tomato.md\n[Ada]: notes.md', null, []],
    ['a list of sources', 'Both are good [1].\n[1]: Beds.md\n[2]: ../Work/Zebra.md', 'Both are good [1].\n[1]: Beds.md\n[2]: Zebra', 'Both are good [1].\n[1]: Beds.md\n[2]: not published', ['Work/Zebra.md']],
  ])('keeps what stands beside an address, or only looks like one: %s', async (_what, text, kept, hidden, linked) => {
    const vault: Vault = { 'README.md': 's', 'Garden/Veg/Tomato.md': 't' }
    for (const [words, says] of [['keep', kept], ['hide', hidden ?? kept]] as const) {
      const made = await pageOf(text, { words }, vault)
      expect(made.main).toBe(`<p>${says}</p>`)
      expect(made.linked.map(({ target }) => target)).toEqual(linked)
    }
  })

  it('finds an address with the number of a footnote behind it', async () => {
    for (const address of ['Zebra.md', 'Work/Zebra.md', 'Work/Zebra.md#pay', '`Work/Zebra.md`']) {
      const { main, linked } = await pageOf(`Set in ${address}[^1].\n\n[^1]: x`, { words: 'hide' })
      expect(main).toMatch(/^<p>Set in (?:<code>)?not published(?:<\/code>)?<sup class="footnote-ref"><a [^>]*>1<\/a><\/sup>\./)
      expect(linked.map(({ target, stays }) => [target, stays])).toEqual([['Work/Zebra.md', undefined]])
    }
  })

  it('finds a path that Markdown made half a link of by itself', async () => {
    const vault: Vault = { 'People/ada@acme.org/Pay.md': 's', 'Work Folder/My Pay.md': 's' }
    for (const [address, target] of [
      ['People/ada@acme.org/Pay', 'People/ada@acme.org/Pay.md'],
      ['https://example.org/Work Folder/My Pay', 'Work Folder/My Pay.md'],
      ['https://example.org/Work Folder/My Pay.md', 'Work Folder/My Pay.md'],
    ] as const) {
      const { linked } = await pageOf(`See ${address} for it`, { words: 'hide' }, vault)
      expect(linked.map((link) => [link.target, link.stays])).toEqual([[target, [address]]])
    }
    for (const [words, says] of [['keep', 'Pay'], ['hide', 'not published']] as const) {
      const { main, linked } = await pageOf('See People/ada@acme.org/Pay.md for it', { words }, vault)
      expect(main).toBe(`<p>See <a>${says}</a> for it</p>`)
      expect(linked.map((link) => [link.target, link.stays])).toEqual([['People/ada@acme.org/Pay.md', undefined]])
    }
    // One whose words a person wrote stays.
    const { main } = await pageOf('[ask for Pay.md](mailto:ada@acme.org) ada@acme.org', { words: 'hide' }, vault)
    expect(main).toMatch(/^<p><a [^>]*href="mailto:ada@acme\.org">ask for not published<\/a> <a [^>]*href="mailto:ada@acme\.org">ada@acme\.org<\/a><\/p>$/)
  })

  it('takes no folder of the vault for another website', async () => {
    const { linked } = await pageOf('Acme.org/Closed.md, `acme.org/a/Pay.md`, Work/ada@acme.org/Tax.md and example.org/Closed.md', {}, { 'acme.org/Plan.md': 's' })
    expect(linked.map((link) => [link.target, link.label, link.stays])).toEqual([
      [null, 'Closed', ['Acme.org/Closed.md']],
      [null, 'Pay', ['acme.org/a/Pay.md']],
      [null, 'Tax', ['Work/ada@acme.org/Tax.md']],
    ])
  })

  it('a link in the property title goes into no title, heading or menu', async () => {
    for (const title of ['[y](../Work/Zebra.md)', '[y](<../Work/Zebra.md> "t")', 'y ../Work/Zebra.md', '[y](Zebra)']) {
      const kept = await make({ ...NOTES, 'Garden/A.md': `---\ntitle: '${title}'\n---\nx` })
      expect(kept.files['a.html']).toMatch(/<title>y/)
      expect(JSON.stringify(kept.files)).not.toMatch(/Work/)
      expect(kept.plan.private.map(({ target }) => target)).toEqual(['Work/Zebra.md'])
      const hidden = await make({ ...NOTES, 'Garden/A.md': `---\ntitle: '${title}'\n---\nx` }, { words: 'hide' })
      expect(JSON.stringify(hidden.files)).not.toMatch(/Work|Zebra/)
      expect(hidden.files['index.html']).toContain('not published')
    }
  })

  it('says what stays as it was typed, where nothing can be put in its place for certain', async () => {
    const text = 'On Work/Zebra we agree. `cat ../Work/Zebra.md` [w](https://example.org/Work/Zebra.md) ../Closed/Pay.md'
    for (const words of ['keep', 'hide'] as const) {
      const { main, linked } = await pageOf(text, { words })
      expect(main).toContain('On Work/Zebra we agree.')
      expect(main).toContain('href="https://example.org/Work/Zebra.md"')
      expect(linked).toEqual([
        { target: null, from: ['Garden/A.md'], label: 'Pay', isFile: false, stays: ['../Closed/Pay.md'] },
        {
          target: 'Work/Zebra.md',
          from: ['Garden/A.md'],
          label: 'Zebra',
          isFile: false,
          stays: expect.arrayContaining(['Work/Zebra', 'https://example.org/Work/Zebra.md']) as string[],
        },
      ])
    }
  })

  it('looks at the names of files and folders, into drawings, and at what a picture says', async () => {
    const svg = '<svg xmlns="http://www.w3.org/2000/svg"><text><tspan>Work/</tspan><tspan>Zebra.md</tspan></text></svg>'
    const vault: Vault = {
      'Garden/A.md': '![[Work%2FZebra.md.png|100]] ![[plan.svg]]',
      'Garden/Zebra.md/B.md': 'x',
      'Garden/Work%2FZebra.md.png': 'PNG',
      'Garden/plan.svg': svg,
      'Work/Zebra.md': 's',
    }
    const kept = await make(vault)
    expect(kept.plan.private).toMatchObject([{ target: 'Work/Zebra.md', from: ['Garden/A.md', 'Garden/Zebra.md/B.md'] }])
    expect(kept.plan.private[0]!.stays).toContain('Work/Zebra.md')
    expect(Object.keys(kept.files)).toContain('files/zebra.png')
    const hidden = await make(vault, { words: 'hide' })
    expect(Object.keys(hidden.files)).toContain('files/not-published.png')
    const drawDiagram = async (): Promise<SiteDiagram> => {
      const one = { svg, width: 9, height: 9, alt: 'Flowchart', links: [] }
      return { light: one, dark: one }
    }
    // `#47;` is how Mermaid writes a `/`.
    const drawn: Vault = { 'Garden/A.md': '```mermaid\nA["Work#47;Zebra.md"]\n```', 'Work/Zebra.md': 's' }
    expect((await make(drawn, {}, { drawDiagram })).plan.private).toMatchObject([{ target: 'Work/Zebra.md', stays: ['Work/Zebra.md'] }])
    const without = await make(drawn, { words: 'hide' }, { drawDiagram })
    expect(mainOf(without.files['a.html'])).toContain('(This diagram is not part of this website)')
  })

  it('leaves honest pages as they are, and gives no false alarm', async () => {
    const vault: Vault = {
      'Home.md': '', 'Ada.md': '', '2024.md': '', '2024/05.md': '', 'The.md': '', 'a.md': '', 'Work/Plan.md': '', 'Node.js.md': '', 'C.md': '', 'x.md': '',
      'Garden/Plan.md': 'p', 'Garden/Deep/Home page.md': 'h', '计划.md': '',
    }
    for (const text of [
      'Home is where Ada was in 2024. The Plan, a plan (Home), "Ada" and [Ada] or [1]. He/she and 24/7, on 2024/05/17.',
      '<div>\n[Ada]: Home\nThe [Home](https://example.org/) of Ada, f[0](1), a = b, C: x &amp; Home; 100% Ada\n</div>',
      '`const Home = "Ada"; import C from "./C"; x[a] = a/x`',
      '```js\nconst path = x + "/" + a\nif (a / x > 2024) Home(Ada)\n```',
      '```js\nconst c = types["byte"](x) + list[0](Home) + (get)[1](a)\n```',
      '[[Plan]] [p](Plan.md) and Plan.md, Garden/Plan.md, ../Garden/Plan.md and [[Home page]] at Deep/Home page.md',
      '$\\frac{a}{x} + a/x$ and https://example.org/home/2024/index.html?a=Home&x=Ada',
      '我的计划 home.html a.mdx x.m Homes.md.txt node.js',
      '#Work/Plan and #2024/05 are tags, also in `#Work/Plan`',
      '# Home\n\n## 2024\n\n[[#2024]] [Home](#Home)',
      '`~/Notes/Garden/Plan.md`, C:\\Notes\\Garden\\Plan.md, ./Plan.md, ~/Plan.md; it\u2019s Ada\u2019s, `cd My\\ Home`, AT&#38T, 1+1',
    ]) {
      const kept = await make({ ...vault, 'Garden/A.md': text })
      expect(kept.plan.private, text).toEqual([])
      const hidden = await make({ ...vault, 'Garden/A.md': text }, { words: 'hide' })
      expect(hidden.files, text).toEqual(kept.files)
      // The same without any private note at all.
      const alone = await make({ 'Garden/Plan.md': 'p', 'Garden/Deep/Home page.md': 'h', 'Garden/A.md': text })
      expect(kept.files, text).toEqual(alone.files)
    }
    // Thirty-three websites.
  }, 30_000)

  it('looks at what a note embeds, for each page that shows it', async () => {
    const vault = { ...NOTES, 'Garden/A.md': '`Work/Zebra.md`', 'Garden/B.md': '![[A]]' }
    const { plan } = await make(vault)
    expect(plan.private).toMatchObject([{ target: 'Work/Zebra.md', from: ['Garden/A.md', 'Garden/B.md'], stays: ['Work/Zebra.md'] }])
  })

  it('knows a path in a script that puts no blank between words', async () => {
    const { linked } = await pageOf('请看工作/计划.md。', {}, { '工作/计划.md': '' })
    expect(linked.map(({ target }) => target)).toEqual(['工作/计划.md'])
  })

  it('is soon done with many notes, and with a hostile one', async () => {
    const vault: Vault = {}
    for (let one = 0; one < 1000; one += 1) {
      vault[`Garden/${one % 20}/Note ${one}.md`] = `# Note ${one}\n\n${'Some words and/or a [link](https://example.org/a/b) here. '.repeat(20)}[[Note ${one + 1}]]`
      vault[`Work/${one % 30}/Secret ${one}.md`] = 's'
    }
    let start = performance.now()
    const source = sourceOf(vault)
    await planSite(source, choices())
    // Nearly all of that is the document of the tests, which is slow. What the look itself takes is measured by itself.
    expect(performance.now() - start).toBeLessThan(90_000)
    start = performance.now()
    const find = leakFinder(source.notes, (path) => path.startsWith('Garden/'))
    for (const { content } of source.notes.values()) lookedAt(content, { find, instead: null, found: () => {} })
    expect(performance.now() - start).toBeLessThan(3_000)
    for (const piece of ['Work/1/Secret 1.md', '/Secret 1', '.md', '/a.md', '../', '\\', '%2F', '%', '&sol;', '&a1;', '](', ']:', '[[Secret 1', 'href=', '[a]: b "', '[a]: b    ', '\u00ad/', 'é/']) {
      start = performance.now()
      const hostile = sourceOf({ ...Object.fromEntries(Object.entries(vault).slice(0, 100)), 'Garden/A.md': `<div>\n${piece.repeat(Math.ceil(1_000_000 / piece.length))}</div>` })
      await planSite(hostile, choices())
      expect(performance.now() - start, piece).toBeLessThan(15_000)
    }
  }, 240_000)
})
