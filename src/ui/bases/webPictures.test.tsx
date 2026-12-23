/** Nothing that a formula makes asks a website by itself: every way there is, in every place a value is shown. */
import { readFileSync, readdirSync } from 'node:fs'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { renderInline, renderMarkdown } from '../../core/markdown/render'
import { createMemoryVault } from '../../core/vault/memoryVault'
import { setDocumentText } from '../../state/documents'
import { useAppStore } from '../../state/store'
import { BaseEmbed, BaseView } from './BaseView'
import { quiet, webHost } from './webPictures'

const PRISTINE = useAppStore.getState()
beforeEach(() => {
  localStorage.clear()
  useAppStore.setState(PRISTINE, true)
})
afterEach(cleanup)

const DOT = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='

describe('an address', () => {
  it('is of the web however it is written', () => {
    for (const address of ['http://h.test/?12', 'https://h.test/', '//h.test/x', '\\\\h.test\\x', '/\\h.test/x', ' h\nttps://h.test/x', '/\t/h.test/x', 'https:h.test', 'HTTP://u:p@H.test/', 'ftp://h.test/x']) {
      expect(webHost(address), JSON.stringify(address)).toBe('h.test')
    }
  })
  it('is not when nothing leaves the app for it', () => {
    for (const address of [DOT, 'blob:http://localhost:3000/1-2', 'covers/dune.png', '#part', '', `${location.origin}/x.png`]) expect(webHost(address), address).toBeNull()
  })
})

describe('the HTML of a formula', () => {
  /** All that is left of it, as text, but for what a link leads to. */
  const left = (html: string): string => {
    const box = document.createElement('div')
    box.append(quiet(renderInline(html)))
    for (const link of box.querySelectorAll('a')) link.removeAttribute('href')
    for (const button of box.querySelectorAll('button')) button.textContent = '[box]'
    return box.innerHTML
  }

  it.each([
    ['a picture', '<img src="http://h.test/?12">'],
    ['a picture in Markdown', '![x](http://h.test/?12)'],
    ['without a scheme', '<img src="//h.test/?12">'],
    ['with a break in it', '<img src="ht\ntp://h.test/?12">'],
    ['srcset', '<img srcset="x.png 1x, http://h.test/?12 2x">'],
    ['srcset without a space', '<img srcset="x.png 1x,http://h.test/?12 2x">'],
    ['a source', '<picture><source srcset="http://h.test/?12"><img src="x.png"></picture>'],
    ['a film', '<video src="http://h.test/?12"></video>'],
    ['the source of a film', '<video><source src="http://h.test/?12"></video>'],
    ['the picture before a film', '<video poster="http://h.test/?12"></video>'],
    ['the words under a film', '<video><track src="http://h.test/?12"></video>'],
    ['a sound', '<audio src="http://h.test/?12" preload="auto"></audio>'],
    ['a button that is a picture', '<input type="image" src="http://h.test/?12">'],
    ['a style', '<b style="background: url(http://h.test/?12)">b</b>'],
    ['a style in capitals', '<b style="background: URL( \'http://h.test/?12\' )">b</b>'],
    ['a style with an escape', '<b style="background: u\\72l(http://h.test/?12)">b</b>'],
    ['image-set', '<b style="background: image-set(\'http://h.test/?12\' 1x)">b</b>'],
    ['a variable', '<b style="--a: url(http://h.test/?12); background: var(--a)">b</b>'],
    ['a list marker', '<li style="list-style-image: url(//h.test/?12)">b</li>'],
    ['the background of a table', '<table background="http://h.test/?12"><tbody><tr><td>b</td></tr></tbody></table>'],
    ['an SVG image', '<svg><image href="http://h.test/?12"></image></svg>'],
    ['an SVG image, the old way', '<svg><image xlink:href="http://h.test/?12"></image></svg>'],
    ['an SVG filter', '<svg><filter id="f"><feImage href="http://h.test/?12"></feImage></filter></svg>'],
    ['an SVG fill', '<svg><rect fill="url(http://h.test/?12#a)"></rect></svg>'],
    ['a picture in a link', '<a href="http://h.test/?12"><img src="http://h.test/?12"></a>'],
  ])('asks nobody: %s', (_, html) => {
    const now = left(html)
    expect(now).not.toMatch(/h\.test|\?12|72l/)
    expect(now).toContain('[box]')
  })

  it.each([
    ['a frame', '<iframe src="http://h.test/?12"></iframe>'],
    ['a preload', '<link rel="preload" as="image" href="http://h.test/?12">'],
    ['a name looked up early', '<link rel="dns-prefetch" href="//h.test">'],
    ['a style sheet', '<style>@import "http://h.test/?12"</style>'],
    ['a form', '<form action="http://h.test/?12"><button formaction="http://h.test/?12">b</button></form>'],
    ['a report of a click', '<a href="x" ping="http://h.test/?12">b</a>'],
    ['an object', '<object data="http://h.test/?12"></object>'],
    ['a new address of the page', '<meta http-equiv="refresh" content="0;url=http://h.test/?12">'],
  ])('has never had: %s', (_, html) => expect(left(html)).not.toMatch(/h\.test/))

  it('names the website, and keeps the rest', () => {
    const box = document.createElement('div')
    box.append(quiet(renderInline('<b style="color: rgb(1, 2, 3)">bold</b> <img src="http://h.test:81/?12"><video src="https://film.test/x"></video>')))
    expect([...box.querySelectorAll('button')].map((one) => one.textContent)).toEqual(['Picture from h.test:81. Show', 'Video from film.test. Show'])
    expect(box.querySelector('b')!.style.color).toBe('rgb(1, 2, 3)')
  })

  it('leaves alone what stays in the app', () => {
    for (const html of [
      `<img src="${DOT}">`,
      `<b style="background: url('${DOT}')">b</b>`,
      '<b style="width: calc(1px + 2px); color: var(--accent)">b</b>',
      '<svg viewBox="0 0 2 2"><rect fill="url(#a)" transform="rotate(3)"></rect></svg>',
      '<a href="http://h.test/">b</a>',
      '<b title="see: http://h.test/">b</b>',
      '$x^2$',
    ]) {
      const box = document.createElement('div')
      box.append(quiet(renderInline(html)))
      expect(box.innerHTML).toBe(Object.assign(document.createElement('div'), { innerHTML: renderInline(html) }).innerHTML)
    }
  })
})

/* ------------------------------------------------------------------ */

const BASE = `filters: file.hasProperty("price")
formulas:
  spy: image("http://spy.test/?" + file.name + price)
  plain: '"http://spy.test/?" + price'
  html: html("<img src='http://html.test/?" + price + "'>")
  many: '[image("//spy.test/" + price), "x"]'
  own: image("[[dot.png]]")
  data: image("${DOT}")
views:
  - { type: table, name: Table, order: [file.name, formula.spy, formula.html, formula.many, formula.data] }
  - { type: list, name: List, order: [file.name, formula.spy, formula.html] }
  - { type: cards, name: Cards, image: formula.spy, order: [file.name] }
  - { type: cards, name: Text, image: formula.plain, order: [file.name] }
  - { type: cards, name: Many, image: formula.many, order: [file.name] }
  - { type: cards, name: Files, image: file.links, order: [file.name] }
  - { type: cards, name: Covers, image: cover, order: [file.name] }
  - { type: kanban, name: Board, image: formula.spy, groupBy: { property: note.price, direction: ASC }, order: [file.name] }
`
const NOTES = {
  'Dune.md': '---\nprice: 12\ncover: https://covers.test/dune.png\n---\n[a](http://spy.test/link)\n',
  'Emma.md': '---\nprice: 8\n---\n',
}

let nth = 0
/** A vault of another name each time: a yes counts until the app is closed. */
const openVault = (): Promise<unknown> => useAppStore.getState().openVault(createMemoryVault({ ...NOTES, 'Books.base': BASE }, { name: `Vault ${(nth += 1)}` }))

async function open(view: string): Promise<void> {
  await openVault()
  render(<BaseView path="Books.base" paneId={useAppStore.getState().activePaneId} subpath={view} />)
  await screen.findByRole('toolbar', { name: 'Base' })
  await waitFor(() => expect(screen.queryByText('Loading…')).toBeNull())
}
/** The hosts that a picture on the page is asked from. */
const asked = (): string[] => [...document.querySelectorAll('img')].map((one) => webHost(one.src)).filter((host) => host !== null)
const boxes = (): HTMLElement[] => screen.queryAllByRole('button', { name: /Show$/ })

describe('a base', () => {
  it.each(['Table', 'List', 'Cards', 'Text', 'Many', 'Board'])('asks nobody before the click, and does after it: %s', async (view) => {
    await open(view)
    await waitFor(() => expect(boxes().length).toBeGreaterThan(1))
    expect(asked()).toEqual([])
    expect(boxes()[0]!.textContent).toBe('Picture from spy.test. Show')
    const [box] = boxes()
    fireEvent.click(box!)
    await waitFor(() => expect(asked().length).toBeGreaterThan(1))
    expect(boxes()).toEqual([])
  })

  it('is copied as text, that makes no picture in a note it is pasted in', async () => {
    const writeText = vi.fn(async (_text: string) => {})
    vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } })
    await open('Table')
    const grid = screen.getByRole('grid')
    grid.focus()
    for (const key of ['ArrowRight', 'ArrowRight']) fireEvent.keyDown(grid, { key })
    fireEvent.keyDown(grid, { key: 'c', ctrlKey: true })
    fireEvent.click(screen.getByRole('button', { name: /files/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Copy as a table' }))
    await waitFor(() => expect(writeText).toHaveBeenCalledTimes(2))
    vi.unstubAllGlobals()
    for (const [text] of writeText.mock.calls) {
      expect(text).toContain('html.test')
      expect(renderMarkdown(text, { currentPath: 'A.md', resolveLink: () => null })).not.toContain('<img')
    }
  })

  it('shows the address a note itself has for its cover, as in a note, but not where a link in it leads', async () => {
    await open('Covers')
    await waitFor(() => expect(asked()).toEqual(['covers.test']))
    expect(boxes()).toEqual([])
    cleanup()
    await open('Files')
    await waitFor(() => expect(screen.getByRole('button', { name: 'Dune' })).toBeTruthy())
    expect(asked()).toEqual([])
  })

  it('shows a picture that is in the formula itself', async () => {
    await open('Table')
    expect(document.querySelectorAll(`img[src="${DOT}"]`)).toHaveLength(2)
  })

  it('is asked by Enter on the cell too', async () => {
    await open('Table')
    const grid = screen.getByRole('grid')
    grid.focus()
    fireEvent.keyDown(grid, { key: 'ArrowRight' })
    fireEvent.keyDown(grid, { key: 'Enter' })
    await waitFor(() => expect(asked()).toContain('spy.test'))
    expect(document.activeElement).toBe(grid)
  })

  it('remembers the yes in a note as well, and forgets it with another formula', async () => {
    await open('Table')
    fireEvent.click(boxes()[0]!)
    await waitFor(() => expect(boxes()).toEqual([]))
    cleanup()
    render(<BaseEmbed path="Books.base" viewName="List" self="Dune.md" />)
    await waitFor(() => expect(asked().length).toBeGreaterThan(1))
    // Another view and another order ask nobody else; another formula may.
    setDocumentText('Books.base', BASE.replace('file.name + price', 'cover + price'))
    await waitFor(() => expect(boxes().length).toBeGreaterThan(1))
    expect(asked()).toEqual([])
    expect(Object.keys({ ...localStorage }).filter((name) => /pictures|web/i.test(name))).toEqual([])
  })

  it('says yes for one base only', async () => {
    const block = (): HTMLElement => screen.getByRole('region', { name: 'Base' })
    await openVault()
    render(
      <>
        <BaseEmbed path="Books.base" viewName="List" self="Dune.md" />
        <BaseEmbed text={BASE} viewName="List" self="Dune.md" />
      </>,
    )
    await waitFor(() => expect(boxes()).toHaveLength(8))
    fireEvent.click(within(block()).getAllByRole('button', { name: /Show$/ })[0]!)
    await waitFor(() => expect(boxes()).toHaveLength(4))
    expect(within(block()).queryAllByRole('button', { name: /Show$/ })).toEqual([])
  })
})

it('has one door: nothing else in a base puts a picture or HTML on the page', () => {
  const folder = `${process.cwd()}/src/ui/bases`
  const others = readdirSync(folder, { recursive: true, encoding: 'utf8' }).filter((file) => /\.tsx?$/.test(file) && !/\.test\.|webPictures/.test(file))
  expect(others.length).toBeGreaterThan(15)
  for (const file of others) {
    expect(readFileSync(`${folder}/${file}`, 'utf8'), file).not.toMatch(/<(?:img|picture|video|audio|source|iframe|object|embed|image|link)\b|dangerouslySetInnerHTML|innerHTML|insertAdjacent|new Image\b|backgroundImage|url\(|fetch\(/)
  }
})
