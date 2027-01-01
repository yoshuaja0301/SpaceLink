import { act, cleanup, fireEvent, render } from '@testing-library/react'
import { afterEach, beforeEach, vi } from 'vitest'

import type { JSX } from 'react'

import { buildIndex, emptyIndex } from '../core/graph/index'
import { DEFAULT_SETTINGS, makeNote, useAppStore } from '../state/store'
import type { NotePath, VaultAdapter } from '../types'
import { askForPreview } from './ask'
import { HoverLinks } from './HoverLinks'
import { placeCard } from './HoverPreview'
import { Preview } from './Preview'

const PRISTINE = useAppStore.getState()

function seed(files: Record<NotePath, string>, hoverPreview: 'always' | 'ctrl' | 'never' = 'always'): void {
  const notes = new Map(Object.entries(files).map(([path, content]) => [path, makeNote(path, content, 1)]))
  useAppStore.setState({ notes, index: buildIndex(notes), settings: { ...DEFAULT_SETTINGS, hoverPreview } })
}

const card = (): HTMLElement | null => document.querySelector('.hover-card')

const over = (target: Element, { pointerType = 'mouse', ...init }: MouseEventInit & { pointerType?: string } = {}): void =>
  void fireEvent(target, Object.assign(new MouseEvent('pointerover', { bubbles: true, ...init }), { pointerType }))
const wait = (ms: number): Promise<void> => act(async () => void (await vi.advanceTimersByTimeAsync(ms)))

/** The mouse rests on `target` for as long as it takes. */
async function rest(target: Element, init: Parameters<typeof over>[1] = {}): Promise<void> {
  over(target, init)
  await wait(400)
}

function App({ path = 'A.md' }: { path?: string }): JSX.Element {
  return (
    <>
      <Preview path={path} paneId="pane" />
      <p className="elsewhere">Elsewhere</p>
      <HoverLinks />
    </>
  )
}

const linkIn = (container: HTMLElement, name = 'a.internal-link'): HTMLElement => container.querySelector<HTMLElement>(name)!

beforeEach(async () => {
  useAppStore.setState({ ...PRISTINE, notes: new Map(), index: emptyIndex(), adapter: null, toasts: [] }, true)
  // Fetched once here, so that the times below are those of the card.
  await import('./HoverPreview')
  vi.useFakeTimers()
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

const TARGET = '---\nstatus: open\n---\n# Target Note\n\nAll of it.\n\n## Risks\n\nThe *risks*. See [[Third]].\n\nA block. ^one\n\n## Rest\n\nMore.\n'

describe('the card of a link', () => {
  it('comes after 400 ms, with the note as it is read, and goes on Escape', async () => {
    seed({ 'A.md': 'See [[Target]].', 'Target.md': TARGET })
    const { container } = render(<App />)

    over(linkIn(container))
    await wait(399)
    expect(card()).toBeNull()
    await wait(1)
    expect(card()?.getAttribute('aria-label')).toBe('Preview of Target Note')
    expect(card()?.querySelector('h1')?.textContent).toContain('Target Note')
    expect(card()?.querySelector('em')?.textContent).toBe('risks')
    expect(card()?.textContent).not.toContain('status')

    // What is under it keeps its Escape.
    const heard = vi.fn()
    document.addEventListener('keydown', heard)
    fireEvent.keyDown(document.body, { key: 'Escape' })
    document.removeEventListener('keydown', heard)
    expect(card()).toBeNull()
    expect(heard).not.toHaveBeenCalled()
  })

  it('shows the part the link names', async () => {
    seed({ 'A.md': '[[Target#Risks]] [[Target#^one]]', 'Target.md': TARGET })
    const { container } = render(<App />)
    const [heading, block] = container.querySelectorAll('a.internal-link')

    await rest(heading!)
    expect(card()?.textContent).toContain('The risks.')
    expect(card()?.textContent).not.toContain('All of it.')

    await rest(block!)
    expect(card()?.querySelector('.markdown-preview')?.textContent?.trim()).toBe('A block.')
  })

  it('can be entered, and goes a moment after the mouse left', async () => {
    seed({ 'A.md': 'See [[Target]].', 'Target.md': TARGET })
    const { container } = render(<App />)
    await rest(linkIn(container))

    over(container.querySelector('.elsewhere')!)
    await wait(200)
    over(card()!)
    await wait(2000)
    expect(card()).not.toBeNull()

    over(container.querySelector('.elsewhere')!)
    await wait(200)
    // Moving on over other things does not make it stay.
    over(container)
    await wait(100)
    expect(card()).toBeNull()
  })

  describe('with a base in it', () => {
    const BASE = '```base\nviews:\n  - type: table\n    order: [file.name, status]\n```\n'
    async function openCell(): Promise<{ container: HTMLElement; field: HTMLInputElement }> {
      await Promise.all([import('./LiveEmbeds'), import('./bases/BaseView')])
      seed({ 'A.md': 'See [[Target]].', 'Target.md': BASE, 'B.md': '---\nstatus: open\n---\n' })
      useAppStore.setState({ adapter: { writable: true } as VaultAdapter })
      const { container } = render(<App />)
      await rest(linkIn(container))
      over(card()!)
      await wait(100)
      fireEvent.doubleClick([...card()!.querySelectorAll('[role="gridcell"]')].find((cell) => cell.textContent === 'open')!)
      return { container, field: card()!.querySelector<HTMLInputElement>('.base-field')! }
    }

    it('stays while somebody types in it, wherever the mouse goes', async () => {
      const { container, field } = await openCell()
      expect(document.activeElement).toBe(field)
      over(container.querySelector('.elsewhere')!)
      await wait(1000)
      over(linkIn(container))
      await wait(1000)
      expect(document.activeElement).toBe(field)

      fireEvent.keyDown(field, { key: 'Enter' })
      over(container.querySelector('.elsewhere')!)
      await wait(300)
      expect(card()).toBeNull()
    })

    it('leaves Escape to the field, and then goes on it', async () => {
      const { field } = await openCell()
      const save = vi.fn()
      useAppStore.setState({ changeNote: save })
      fireEvent.change(field, { target: { value: 'not this' } })
      fireEvent.keyDown(field, { key: 'Escape' })
      await wait(0)
      expect(card()?.querySelector('.base-field')).toBeNull()
      expect(save).not.toHaveBeenCalled()
      fireEvent.keyDown(document.activeElement!, { key: 'Escape' })
      expect(card()).toBeNull()
    })

    it('stays while a menu of the base is used beside it', async () => {
      const { container } = await openCell()
      fireEvent.click([...card()!.querySelectorAll('.base-tool')].find((button) => button.textContent!.includes('Filter'))!)
      await wait(0)
      const panel = document.querySelector<HTMLElement>('.base-panel')!
      over(container.querySelector('.elsewhere')!)
      await wait(1000)
      over(panel)
      fireEvent.pointerDown(panel)
      fireEvent.keyDown(panel, { key: 'a' })
      expect(card()).not.toBeNull()
      fireEvent.keyDown(panel, { key: 'Escape' })
      expect(document.querySelector('.base-panel')).toBeNull()
      expect(card()).not.toBeNull()
    })
  })

  it('does not come when the mouse only passes', async () => {
    seed({ 'A.md': 'See [[Target]].', 'Target.md': TARGET })
    const { container } = render(<App />)
    over(linkIn(container))
    await wait(200)
    over(container.querySelector('.elsewhere')!)
    await wait(1000)
    expect(card()).toBeNull()
  })

  it('has links that work, and no card of their own', async () => {
    const openLink = vi.fn(async () => {})
    seed({ 'A.md': 'See [[Target]].', 'Target.md': TARGET, 'Third.md': 'Third.' })
    useAppStore.setState({ openLink })
    const { container } = render(<App />)
    await rest(linkIn(container))

    const inner = card()!.querySelector('a.internal-link')!
    await rest(inner)
    expect(card()?.getAttribute('aria-label')).toBe('Preview of Target Note')

    fireEvent.click(inner)
    expect(openLink).toHaveBeenCalledWith('Third', 'Target.md', { newTab: false })
    expect(card()).toBeNull()
  })

  it('has nothing for a link that leads nowhere, for a finger, or with a button down', async () => {
    seed({ 'A.md': '[[Nowhere]] [[Target]] [web](https://example.org)', 'Target.md': TARGET })
    const { container } = render(<App />)
    const [nowhere, target] = container.querySelectorAll('a.internal-link')
    await rest(nowhere!)
    await rest(container.querySelector('a.external-link')!)
    await rest(target!, { pointerType: 'touch' })
    await rest(target!, { buttons: 1 })
    expect(card()).toBeNull()
  })

  it('is about the note an embedded link was written in', async () => {
    seed({
      'a/Host.md': '[[Note]]\n\n![[b/Embedded]]',
      'a/Note.md': '# A note',
      'b/Embedded.md': '[[Note]]',
      'b/Note.md': '# B note',
    })
    const { container } = render(<App path="a/Host.md" />)
    await rest(linkIn(container, '.embed a.internal-link'))
    expect(card()?.getAttribute('aria-label')).toBe('Preview of B note')
  })

  it('shows a footnote at its number', async () => {
    seed({ 'A.md': 'A claim.[^why]\n\n[^why]: Because of [[Target]].\n', 'Target.md': TARGET })
    const { container } = render(<App />)
    await rest(linkIn(container, '.footnote-ref a'))
    expect(card()?.getAttribute('aria-label')).toBe('Footnote')
    expect(card()?.textContent?.trim()).toBe('Because of Target.')
  })

  it('asks no website for a picture, and no website is asked in it later', async () => {
    seed({ 'A.md': 'See [[Target]].', 'Target.md': '![A cat](https://example.org/cat.png)' })
    const { container } = render(<App />)
    await rest(linkIn(container))
    const picture = card()!.querySelector('img')!
    expect([picture.getAttribute('src'), picture.alt]).toEqual([null, 'A cat'])
  })

  it('follows the setting: with Ctrl, or not at all', async () => {
    seed({ 'A.md': 'See [[Target]].', 'Target.md': TARGET }, 'ctrl')
    const { container } = render(<App />)
    await rest(linkIn(container))
    expect(card()).toBeNull()
    fireEvent.keyDown(document.body, { key: 'Control', ctrlKey: true })
    await wait(400)
    expect(card()).not.toBeNull()

    fireEvent.keyDown(document.body, { key: 'Escape' })
    seed({ 'A.md': 'See [[Target]].', 'Target.md': TARGET }, 'never')
    over(container.querySelector('.elsewhere')!)
    await rest(linkIn(container), { ctrlKey: true })
    expect(card()).toBeNull()
  })

  it('says what it leads to when the note is changed or gone', async () => {
    seed({ 'A.md': 'See [[Target]].', 'Target.md': TARGET })
    const { container } = render(<App />)
    await rest(linkIn(container))
    act(() => seed({ 'A.md': 'See [[Target]].', 'Target.md': '# Target Note\n\nNew words.' }))
    expect(card()?.textContent).toContain('New words.')
    act(() => seed({ 'A.md': 'See [[Target]].' }))
    expect(card()).toBeNull()
  })
})

describe('the card by key', () => {
  it('is there at once, has the focus, and gives it back', async () => {
    seed({ 'A.md': 'x', 'Target.md': TARGET }, 'never')
    const { container } = render(
      <>
        <button type="button" data-preview="Target.md">
          Target
        </button>
        <HoverLinks />
      </>,
    )
    const row = container.querySelector('button')!
    row.focus()
    // As in a browser: what is not seen cannot have the focus.
    const focus = HTMLElement.prototype.focus
    vi.spyOn(HTMLElement.prototype, 'focus').mockImplementation(function (this: HTMLElement) {
      if (!this.closest('[style*="hidden"]')) focus.call(this)
    })
    act(() => askForPreview(row))
    await wait(0)
    expect(card()?.contains(document.activeElement)).toBe(true)
    // The mouse lies somewhere, and says nothing about it.
    over(container)
    await wait(1000)
    expect(card()).not.toBeNull()
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' })
    expect(card()).toBeNull()
    expect(document.activeElement).toBe(row)
  })

  it('does not come for a name that glides under a mouse that lies still, until that moves', async () => {
    seed({ 'A.md': 'x', 'Target.md': TARGET })
    const { container } = render(
      <>
        <div className="brain-stage">
          <button data-preview="Target.md">Target</button>
        </div>
        <HoverLinks />
      </>,
    )
    const [stage, name] = [container.querySelector('.brain-stage')!, container.querySelector('button')!]
    const move = (target: Element, clientX: number, buttons = 0) =>
      void fireEvent(target, Object.assign(new MouseEvent('pointermove', { bubbles: true, clientX, clientY: 9, buttons }), { pointerType: 'mouse' }))
    over(stage, { clientX: 50, clientY: 9 })
    move(stage, 60)
    over(name, { clientX: 60, clientY: 9 })
    await wait(1000)
    expect(card()).toBeNull()
    // Some browsers say once more where it is when the page has changed.
    move(name, 60)
    // And the picture may be turned meanwhile.
    move(name, 62, 1)
    await wait(1000)
    expect(card()).toBeNull()
    move(name, 63)
    await wait(400)
    expect(card()?.getAttribute('aria-label')).toBe('Preview of Target Note')
    // Another one that comes there in its place takes the card away, as if the mouse had left.
    over(stage, { clientX: 63, clientY: 9 })
    await wait(300)
    expect(card()).toBeNull()
    // Where the mouse goes to it, it comes as always.
    over(name, { clientX: 70, clientY: 9 })
    await wait(400)
    expect(card()).not.toBeNull()
  })

  it('comes with the space bar on a link that is read', async () => {
    seed({ 'A.md': 'See [[Target]].', 'Target.md': TARGET })
    const { container } = render(<App />)
    const link = linkIn(container)
    link.focus()
    expect(fireEvent.keyDown(link, { key: ' ' })).toBe(false)
    await wait(0)
    expect(card()?.contains(document.activeElement)).toBe(true)
  })

  it('says so when the link leads to no note', async () => {
    seed({ 'A.md': 'x' })
    const { container } = render(
      <>
        <a data-preview="Gone#Part">Gone</a>
        <HoverLinks />
      </>,
    )
    act(() => askForPreview(container.querySelector('a')))
    expect(useAppStore.getState().toasts[0]?.message).toBe('"Gone" is not a note in this vault.')
    expect(card()).toBeNull()
  })
})

describe('placeCard', () => {
  const size = { width: 420, height: 320 }
  const view = { width: 1200, height: 800 }
  const box = (left: number, top: number, width = 80, height = 20) => ({ left, top, right: left + width, bottom: top + height })

  it('is below the link, above it where there is no room, and never outside', () => {
    expect(placeCard(box(100, 100), size, view, false)).toEqual({ left: 100, top: 126 })
    expect(placeCard(box(1100, 700), size, view, false)).toEqual({ left: 772, top: 374 })
    expect(placeCard(box(0, 100), { width: 374, height: 320 }, { width: 390, height: 300 }, false).left).toBe(8)
  })

  it('is beside a row of a sidebar', () => {
    expect(placeCard(box(40, 300, 200), size, view, true)).toEqual({ left: 246, top: 300 })
    expect(placeCard(box(950, 700, 200), size, view, true)).toEqual({ left: 524, top: 472 })
  })
})
