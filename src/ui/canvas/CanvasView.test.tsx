import { act, cleanup, createEvent, fireEvent, render, screen } from '@testing-library/react'
import type { JSX } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { modelOf } from '../../core/canvas/testing'
import type { CanvasModel, CanvasNode } from '../../core/canvas/types'
import { createMemoryVault } from '../../core/vault/memoryVault'
import { documentAt, documentRenamed, documentRightsChanged, saveDocument, setDocumentText } from '../../state/documents'
import { useAppStore } from '../../state/store'
import type { VaultAdapter } from '../../types'
import { CanvasTab, CanvasView } from './CanvasView'
import { drawCanvas, THEMED } from './picture'

const PRISTINE = useAppStore.getState()
const PATH = 'Plan.canvas'
const BASE_FILE = { path: 'Tasks.base', name: 'Tasks', extension: 'base', size: 1, mtime: 1, isMarkdown: false }
let vault: VaultAdapter

const text = (id: string, x: number, y: number, words = `Card ${id}`): CanvasNode => ({ id, type: 'text', x, y, width: 200, height: 100, text: words })
const file = (nodes: readonly CanvasNode[], edges: readonly object[] = []): string => JSON.stringify({ nodes, edges })

const settle = (ms = 30): Promise<void> => act(async () => void (await new Promise((done) => setTimeout(done, ms))))
const store = () => useAppStore.getState()
const now = (): CanvasModel => modelOf(documentAt(PATH)!.text)
const sheet = (): HTMLElement => screen.getByRole('application')
const said = (): string => document.querySelector('.canvas-spoken')!.textContent!
const cardAt = (id: string): HTMLElement => document.querySelector<HTMLElement>(`[data-node="${id}"]`)!

async function open(content: string, more: Record<string, string> = {}, change?: (vault: VaultAdapter) => VaultAdapter) {
  const made = createMemoryVault({ [PATH]: content, 'Home.md': '# Home\n\nThe text of the note.', ...more })
  vault = change ? change(made) : made
  await store().openVault(vault)
  const view = render(<CanvasView path={PATH} paneId="pane-1" />)
  await vi.waitFor(() => expect(screen.getByRole('application')).toBeTruthy())
  await settle()
  return view
}
/** A key on the sheet, or on what has the focus. */
const press = (key: string, more: object = {}, on: Element = document.activeElement ?? sheet()): boolean => fireEvent.keyDown(on, { key, ...more })
const type = (value: string): void => void fireEvent.change(document.querySelector('.canvas-text-input, .canvas-line-input')!, { target: { value } })

beforeEach(() => {
  localStorage.clear()
  useAppStore.setState(PRISTINE, true)
  URL.createObjectURL = vi.fn(() => 'blob:test/1')
  URL.revokeObjectURL = vi.fn()
})
afterEach(async () => {
  cleanup()
  vi.unstubAllGlobals()
  await settle(0)
  vi.restoreAllMocks()
})

describe('a canvas with the keys alone', () => {
  it('gets two cards and an arrow', async () => {
    await open('')
    act(() => sheet().focus())
    press('n')
    type('First')
    press('Escape')
    expect(document.activeElement).toBe(sheet())
    press('n')
    type('Second')
    press('Escape')
    press('c')
    expect(said()).toMatch(/^An arrow from this card/)
    press('Tab')
    expect(said()).toBe('To Text card, "First"')
    expect(sheet().getAttribute('aria-activedescendant')).toBe(cardAt(now().nodes[0]!.id).id)
    press('Enter')

    const { nodes, edges } = now()
    expect(nodes.map((node) => node.text)).toEqual(['First', 'Second'])
    expect(edges).toMatchObject([{ fromNode: nodes[1]!.id, toNode: nodes[0]!.id }])
    expect(said()).toBe('Drew an arrow from "Second" to "First".')
    // Beside the other, not over it.
    expect(nodes[1]!.x).toBeGreaterThanOrEqual(nodes[0]!.x + nodes[0]!.width)
  })

  it('goes through the cards by their place, and out at the end', async () => {
    await open(file([text('c', 0, 300), text('b', 300, 0), text('a', 0, 0)], [{ id: 'e', fromNode: 'a', toNode: 'b' }]))
    act(() => sheet().focus())
    const order: string[] = []
    for (let turn = 0; turn < 3; turn += 1) {
      expect(press('Tab')).toBe(false)
      order.push(document.getElementById(sheet().getAttribute('aria-activedescendant')!)!.getAttribute('aria-label')!)
    }
    expect(order).toEqual(['Text card, "Card a", 1 arrow out', 'Text card, "Card b", 1 arrow in', 'Text card, "Card c"'])
    press('Tab')
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Card' }))

    act(() => sheet().focus())
    press('Tab')
    press('Escape')
    press('Tab')
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Card' }))
  })

  it('moves, deletes and takes back', async () => {
    await open(file([text('a', 0, 0), text('b', 300, 0)]))
    act(() => sheet().focus())
    press('Tab')
    press('ArrowRight')
    press('ArrowRight')
    press('ArrowDown', { shiftKey: true })
    expect(now().nodes[0]).toMatchObject({ x: 40, y: 1 })
    press('Delete')
    expect(now().nodes.map(({ id }) => id)).toEqual(['b'])
    press('z', { ctrlKey: true })
    expect(now().nodes).toHaveLength(2)
    // Steps of one kind are one step.
    press('z', { ctrlKey: true })
    expect(now().nodes[0]).toMatchObject({ x: 0, y: 0 })
    press('Z', { ctrlKey: true, shiftKey: true })
    expect(now().nodes[0]).toMatchObject({ x: 40, y: 1 })
  })

  it('has its keys only while the sheet has the focus', async () => {
    await open(file([text('a', 0, 0)]))
    act(() => sheet().focus())
    press('Tab')
    press('Enter')
    const field = document.querySelector('.canvas-text-input')!
    expect(document.activeElement).toBe(field)
    press('Delete')
    press('n')
    press('a', { ctrlKey: true })
    expect(now().nodes).toHaveLength(1)
  })

  it('shows the list of them for a question mark', async () => {
    await open(file([]))
    act(() => sheet().focus())
    press('?', { shiftKey: true })
    expect(screen.getByRole('dialog', { name: 'Keys on a canvas' }).textContent).toContain('Draw an arrow')
  })

  it('opens the menu of a card, which has what the mouse can do', async () => {
    await open(file([text('a', 0, 0), text('b', 300, 0)]))
    act(() => sheet().focus())
    press('Tab')
    press('F10', { shiftKey: true })
    await settle()
    const names = screen.getAllByRole('menuitem').map((item) => item.textContent)
    expect(names).toEqual(expect.arrayContaining(['Edit', 'Color…', 'Connect to', 'Move…', 'Size…', 'Delete']))
  })
})

it('opens the menu of the very card that a finger is held on', async () => {
  await open(file([text('a', 0, 0)]))
  // A browser may run this before React draws, and then the menu was the one of the sheet.
  const later = setTimeout
  vi.stubGlobal('setTimeout', (run: () => void, ms?: number) => (ms === 0 ? queueMicrotask(run) : later(run, ms)))
  const down = createEvent.pointerDown(cardAt('a'), { pointerId: 1, clientX: 5, clientY: 5 })
  Object.defineProperty(down, 'pointerType', { value: 'touch' })
  fireEvent(cardAt('a'), down)
  await vi.waitFor(() => expect(screen.getAllByRole('menuitem').length).toBeGreaterThan(0), 2000)
  expect(screen.getByRole('menuitem', { name: 'Delete' })).toBeTruthy()
})

it('leads the keys into a card, and back', async () => {
  await open(file([text('a', 0, 0, 'See [[Home]]')]))
  act(() => sheet().focus())
  press('Tab')
  press('F10', { shiftKey: true })
  await settle()
  fireEvent.click(screen.getByRole('menuitem', { name: 'Go into the card' }))
  await settle()
  expect(document.activeElement).toBe(cardAt('a').querySelector('a'))
  press('Delete')
  expect(now().nodes).toHaveLength(1)
  press('Escape')
  expect(document.activeElement).toBe(sheet())
})

describe('the text of a card', () => {
  it('is in the document at every key, so that nothing is left to lose', async () => {
    const view = await open(file([text('a', 0, 0)]))
    act(() => sheet().focus())
    press('Tab')
    press('Enter')
    type('half a sen')
    expect(now().nodes[0]!.text).toBe('half a sen')
    view.unmount()
    await settle(1500)
    expect(modelOf(await vault.read(PATH)).nodes[0]!.text).toBe('half a sen')
  })

  it('stays when somebody takes the card away while it is typed', async () => {
    await open(file([text('a', 0, 0), text('b', 300, 0)]))
    act(() => sheet().focus())
    press('Tab')
    press('Enter')
    type('mine')
    const field = document.querySelector('.canvas-text-input')!
    // It is gone in the document, and the field is not drawn again yet.
    setDocumentText(PATH, file([text('b', 300, 0)]))
    fireEvent.change(field, { target: { value: 'mine and more' } })
    expect(now().nodes.map((node) => node.text)).toEqual(['Card b', 'mine and more'])
  })

  it('is marked when somebody else changed it, and only that one', async () => {
    await open(file([text('a', 0, 0), text('b', 300, 0)]))
    act(() => setDocumentText(PATH, file([text('a', 0, 0), text('b', 300, 0, 'theirs')])))
    expect(cardAt('b').classList.contains('is-elsewhere')).toBe(true)
    expect(cardAt('a').classList.contains('is-elsewhere')).toBe(false)
    await settle(2100)
    expect(cardAt('b').classList.contains('is-elsewhere')).toBe(false)
  })
})

describe('what cannot be changed', () => {
  const none = (): void => {
    expect(document.querySelector('.canvas-dot, .canvas-handle')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Card' })).toBeNull()
  }
  it('is not offered in a vault for reading only', async () => {
    await open(file([text('a', 0, 0)]), {}, (made) => ({ ...made, writable: false }))
    expect(screen.getByText('This vault is read-only.')).toBeTruthy()
    act(() => sheet().focus())
    press('Tab')
    none()
    press('Delete')
    press('n')
    press('ArrowRight')
    expect(now().nodes).toEqual([text('a', 0, 0)])
    press('F10', { shiftKey: true })
    await settle()
    expect(screen.getAllByRole('menuitem').map((item) => item.textContent)).not.toContain('Delete')
  })

  it('is not offered for a file that may only be read', async () => {
    await open(file([text('a', 0, 0)]), {}, (made) => ({ ...made, accessOf: (path: string) => (path === PATH ? 'read' : 'write') }) as VaultAdapter)
    expect(screen.getByText('You can read this file but not change it.')).toBeTruthy()
    none()
  })

  it('keeps what was typed a moment before the right went, also in a very large one', async () => {
    let access: 'read' | 'write' = 'write'
    const cards = Array.from({ length: 1000 }, (_, n) => text(`c${n}`, (n % 40) * 300, Math.floor(n / 40) * 200))
    await open(file(cards), {}, (made) => ({ ...made, accessOf: () => access }) as VaultAdapter)
    fireEvent.doubleClick(cardAt('c0'))
    type('Typed')
    act(() => {
      access = 'read'
      useAppStore.setState((state) => ({ accessEpoch: state.accessEpoch + 1 }))
      documentRightsChanged()
    })
    expect(document.querySelector('.canvas-text-input')).toBeNull()
    expect(now().nodes[0]!.text).toBe('Typed')
    expect(documentAt(PATH)!.dirty).toBe(true)
    // It goes to the vault once the right is there again.
    access = 'write'
    await saveDocument(PATH)
    expect(modelOf(await vault.read(PATH)).nodes[0]!.text).toBe('Typed')
  })

  it('is not there for the keys, the menus, a paste or a tick either', async () => {
    const content = file([text('a', 0, 0, '- [ ] to do'), { id: 'g', type: 'group', label: 'G', x: 0, y: 300, width: 200, height: 100 }], [{ id: 'e', fromNode: 'a', toNode: 'g', label: 'why' }])
    await open(content, {}, (made) => ({ ...made, accessOf: (path: string) => (path === PATH ? 'read' : 'write') }) as VaultAdapter)
    const items = async (): Promise<string[]> => {
      press('F10', { shiftKey: true }, sheet())
      await settle()
      const all = screen.queryAllByRole('menuitem').map((item) => item.textContent!)
      press('Escape')
      await settle()
      return all
    }
    act(() => sheet().focus())
    const seen = await items()
    press('Tab')
    seen.push(...(await items()))
    fireEvent.click(document.querySelector('[data-edge]')!)
    seen.push(...(await items()))
    expect([...new Set(seen)]).toEqual([
      'Choose all cards', 'Choose several by tapping', 'Show all', 'Full size', 'Save as a picture', 'Keys',
      'Go into the card', 'Go to connected card', 'Copy', 'The canvas…',
    ])
    const box = cardAt('a').querySelector<HTMLInputElement>('input[type="checkbox"]')!
    expect(box.disabled).toBe(true)
    fireEvent.click(box)
    fireEvent.doubleClick(cardAt('a'))
    fireEvent.doubleClick(sheet())
    fireEvent.paste(sheet(), { clipboardData: { files: [], getData: () => 'pasted' } })
    for (const key of ['c', 'Enter', 'd', 'z']) press(key, { ctrlKey: key === 'd' || key === 'z' }, sheet())
    expect(document.querySelector('.canvas-text-input, .canvas-line-input')).toBeNull()
    await settle(1200)
    expect(await vault.read(PATH)).toBe(content)
    expect(screen.getAllByRole('button').map((button) => button.getAttribute('aria-label') ?? button.textContent)).toEqual(['100%, show at full size', 'Zoom in', 'Zoom out', 'Fit', 'More'])
  })

  it('is remembered by this browser when it is locked', async () => {
    const view = await open(file([text('a', 0, 0)]))
    fireEvent.click(screen.getByRole('button', { name: 'Lock' }))
    act(() => sheet().focus())
    press('Tab')
    press('Delete')
    expect(said()).toMatch(/locked/)
    expect(now().nodes).toHaveLength(1)
    expect(documentAt(PATH)!.text).toBe(file([text('a', 0, 0)]))
    view.unmount()
    render(<CanvasView path={PATH} paneId="pane-1" />)
    await settle()
    expect(screen.getByRole('button', { name: 'Lock' }).getAttribute('aria-pressed')).toBe('true')
    none()
  })
})

describe('what a canvas may not do', () => {
  it('asks no website for anything', async () => {
    const web = 'https://spy.test'
    await open(
      file([
        text('md', 0, 0, `![x](${web}/1.png)`),
        text('html', 0, 200, `<img src="${web}/2.png"><video src="${web}/3" poster="${web}/4"></video><p style="background:url(${web}/5)">x</p><iframe src="${web}/6"></iframe>`),
        { id: 'l', type: 'link', url: `${web}/7`, x: 0, y: 400, width: 200, height: 100 },
        { id: 'g', type: 'group', label: 'G', background: `${web}/8.png`, x: 0, y: 600, width: 200, height: 100 },
        { id: 'f', type: 'file', file: `${web}/9.png`, x: 0, y: 800, width: 200, height: 100 },
      ]),
    )
    for (const element of document.querySelectorAll('img, video, audio, iframe, source, image, object, embed, link')) {
      expect(`${element.getAttribute('src')} ${element.getAttribute('poster')} ${element.getAttribute('href')}`).not.toContain(web)
    }
    for (const element of document.querySelectorAll('[style]')) expect(element.getAttribute('style')).not.toContain('url(')
    // It is asked for by a click.
    fireEvent.click(cardAt('md').querySelector('button')!)
    expect(cardAt('md').querySelector('img')!.getAttribute('src')).toBe(`${web}/1.png`)
  })

  it('opens no address that is not one of the web', async () => {
    await open(file([{ id: 'l', type: 'link', url: 'javascript:alert(1)', x: 0, y: 0, width: 200, height: 100 }]))
    expect(cardAt('l').querySelector('a[href]')).toBeNull()
  })
})

it('is not changed by being looked at, and keeps what it does not know', async () => {
  const content = `{"nodes": [{"id":"a","type":"clock","zone":"UTC","x":0.5,"y":0,"width":10,"height":10}],\n "extra": 1.0}`
  await open(content)
  expect(cardAt('a').textContent).toContain('clock')
  await settle(1200)
  expect(documentAt(PATH)).toMatchObject({ text: content, dirty: false })
  act(() => sheet().focus())
  press('Tab')
  press('ArrowRight', { shiftKey: true })
  expect(JSON.parse(documentAt(PATH)!.text)).toEqual({ nodes: [{ id: 'a', type: 'clock', zone: 'UTC', x: 2, y: 0, width: 10, height: 10 }], extra: 1 })
})

it('says that a file is not in the vault, and shows a note that is', async () => {
  await open(file([
    { id: 'n', type: 'file', file: 'Home.md', x: 0, y: 0, width: 400, height: 400 },
    { id: 'm', type: 'file', file: 'Plans/Launch.md', x: 500, y: 0, width: 400, height: 400 },
  ]))
  expect(cardAt('n').textContent).toContain('The text of the note.')
  expect(cardAt('m').textContent).toContain('Plans/Launch.md is not in this vault.')
})

it('shows the text, and where it is broken, when it is no canvas', async () => {
  const made = createMemoryVault({ [PATH]: '{\n"nodes": [}' })
  await store().openVault(made)
  render(<CanvasView path={PATH} paneId="pane-1" />)
  await settle(200)
  expect(screen.queryByRole('application')).toBeNull()
  expect(document.body.textContent).toMatch(/line 2/i)
})

it('takes copied cards, addresses and text from the clipboard', async () => {
  await open(file([text('a', 0, 0), text('b', 300, 0)], [{ id: 'e', fromNode: 'a', toNode: 'b' }]))
  act(() => sheet().focus())
  press('a', { ctrlKey: true })
  const data = new Map<string, string>()
  const clipboard = (kind: 'copy' | 'paste') => {
    const event = createEvent[kind](sheet())
    Object.defineProperty(event, 'clipboardData', { value: { files: [], setData: (name: string, value: string) => data.set(name, value), getData: (name: string) => data.get(name) ?? '' } })
    fireEvent(sheet(), event)
  }
  clipboard('copy')
  clipboard('paste')
  expect(now().nodes).toHaveLength(4)
  expect(now().edges[1]).toMatchObject({ fromNode: now().nodes[2]!.id, toNode: now().nodes[3]!.id })
  data.set('text/plain', 'https://example.test/x')
  clipboard('paste')
  expect(now().nodes[4]).toMatchObject({ type: 'link', url: 'https://example.test/x' })
  data.set('text/plain', '{"nodes": what')
  clipboard('paste')
  expect(now().nodes[5]).toMatchObject({ type: 'text', text: '{"nodes": what' })
  await saveDocument(PATH)
})

describe('a canvas from anybody', () => {
  it('is shown with a card whose kind is no word, or a very long one', async () => {
    const at = { y: 0, width: 200, height: 100 }
    const long = 'k'.repeat(5000)
    await open(JSON.stringify({ nodes: [
      { id: 'a', type: { toString: 1, valueOf: 2 }, x: 0, ...at },
      { id: 'b', x: 300, ...at },
      { id: 'c', type: long, x: 600, ...at },
      text('d', 900, 0),
    ] }))
    expect(cardAt('d').textContent).toContain('Card d')
    expect(cardAt('a').textContent).toBe('Unknown kind')
    expect(cardAt('b').textContent).toBe('Unknown kind')
    expect(cardAt('c').textContent!.length).toBeLessThan(100)
    expect(JSON.stringify(drawCanvas(now(), THEMED))).toContain('Unknown kind')
  })

  it('names the card the keys are at also when its id has a space', async () => {
    await open(file([text('my card', 0, 0), text('my%20;card', 300, 0)]))
    act(() => sheet().focus())
    press('Tab')
    const name = sheet().getAttribute('aria-activedescendant')!
    expect(name).not.toMatch(/\s/)
    expect(document.getElementById(name)).toBe(cardAt('my card'))
    press('Tab')
    expect(document.getElementById(sheet().getAttribute('aria-activedescendant')!)).toBe(cardAt('my%20;card'))
  })
})

describe('while a card is typed in', () => {
  it('and somebody takes it away, the keys stay on the canvas', async () => {
    await open(file([text('a', 0, 0), text('b', 300, 0)]))
    act(() => sheet().focus())
    press('Tab')
    press('Enter')
    act(() => setDocumentText(PATH, file([text('b', 300, 0)])))
    expect(document.activeElement).toBe(sheet())
    expect(said()).toMatch(/taken away/)
    // It does not take the keys again when it comes back.
    act(() => setDocumentText(PATH, file([text('a', 0, 0), text('b', 300, 0)])))
    expect(document.querySelector('.canvas-text-input')).toBeNull()
  })

  it.each([['few', 2], ['very many', 1200]])('and the canvas gets another name, the typing goes on: %s cards', async (_, count) => {
    const cards = Array.from({ length: count }, (_, index) => text(`n${index}`, 0, index * 200))
    await store().openVault((vault = createMemoryVault({ [PATH]: file(cards) })))
    const view = render(<CanvasView key={PATH} path={PATH} paneId="pane-1" />)
    await vi.waitFor(() => expect(screen.getByRole('application')).toBeTruthy())
    await settle()
    act(() => sheet().focus())
    press('Tab')
    press('Enter')
    type('half a sen')
    ;(document.activeElement as HTMLTextAreaElement).setSelectionRange(4, 4)
    // As it is heard from another device.
    const to = 'Other.canvas'
    await vault.rename(PATH, to)
    act(() => {
      documentRenamed(PATH, to)
      view.rerender(<CanvasView key={to} path={to} paneId="pane-1" />)
    })
    const field = document.querySelector<HTMLTextAreaElement>('.canvas-text-input')
    expect(field?.value).toBe('half a sen')
    expect(document.activeElement).toBe(field)
    expect(field!.selectionStart).toBe(4)
    type('half a sentence')
    press('Escape')
    await settle(1500)
    expect(modelOf(await vault.read(to)).nodes[0]!.text).toBe('half a sentence')
    press('z', { ctrlKey: true })
    expect(modelOf(documentAt(to)!.text).nodes[0]!.text).toBe('Card n0')
  })

  it('and a base in a card gets another name, the typing in its cell goes on', async () => {
    await open(file([{ id: 'b', type: 'file', file: 'Tasks.base', x: 0, y: 0, width: 400, height: 300 }]), {
      'Tasks.base': 'views:\n  - type: table\n    order: [file.name, status]\n',
      'Home.md': '---\nstatus: open\n---\n',
    })
    act(() => useAppStore.setState({ attachments: [BASE_FILE] }))
    fireEvent.doubleClick(await screen.findByText('open', {}, { timeout: 5000 }))
    const field = document.querySelector<HTMLInputElement>('.base-field')!
    act(() => field.focus())
    // As another device does it: the file first, the canvas that shows it a moment later.
    await vault.rename('Tasks.base', 'Work.base')
    await act(() => store().applyVaultChange({ type: 'rename', from: 'Tasks.base', to: 'Work.base' }))
    await settle()
    expect(document.activeElement).toBe(field)
    act(() => setDocumentText(PATH, documentAt(PATH)!.text.replace('Tasks.base', 'Work.base')))
    await settle()
    expect(document.activeElement).toBe(field)
    fireEvent.change(field, { target: { value: 'done' } })
    fireEvent.keyDown(field, { key: 'Enter' })
    await vi.waitFor(async () => expect(await vault.read('Home.md')).toContain('status: done'))
  })
})

describe('the pointer', () => {
  const at = (kind: 'pointerDown' | 'pointerMove' | 'pointerUp', on: Element, pointerId: number, x: number, more: { type?: string; buttons?: number; primary?: boolean } = {}): void => {
    const event = createEvent[kind](on, { pointerId, clientX: x, clientY: 5, buttons: more.buttons ?? 1 })
    Object.defineProperty(event, 'pointerType', { value: more.type ?? 'mouse' })
    Object.defineProperty(event, 'isPrimary', { value: more.primary ?? true })
    fireEvent(on, event)
  }

  it('hears nothing of a press in a menu of a base in a card, which is drawn beside the canvas', async () => {
    await open(file([{ id: 'b', type: 'file', file: 'Tasks.base', x: 0, y: 0, width: 400, height: 300 }]), {
      'Tasks.base': 'views:\n  - type: table\n    order: [file.name, status]\n',
    })
    act(() => useAppStore.setState({ attachments: [BASE_FILE] }))
    fireEvent.click(await screen.findByRole('button', { name: /^(Filter|Display)/ }, { timeout: 5000 }))
    const head = document.querySelector('.base-panel h3')!
    fireEvent.doubleClick(head)
    fireEvent.contextMenu(head)
    expect(now().nodes).toHaveLength(1)
    expect(document.querySelector('.context-menu')).toBeNull()
    expect(document.querySelector('.base-panel')).not.toBeNull()
  })

  it('drags nothing once its button was let go outside', async () => {
    await open(file([text('a', 0, 0)]))
    at('pointerDown', cardAt('a'), 1, 5)
    at('pointerMove', sheet(), 1, 60, { buttons: 0 })
    await settle()
    at('pointerUp', sheet(), 1, 60)
    expect(now().nodes[0]!.x).toBe(0)
    expect(cardAt('a').classList.contains('is-chosen')).toBe(false)
  })

  it('is one finger again after a card went away under another', async () => {
    await open(file([text('a', 0, 0), text('b', 300, 0)]))
    at('pointerDown', cardAt('a'), 1, 5, { type: 'touch' })
    act(() => setDocumentText(PATH, file([text('b', 300, 0)])))
    const layer = document.querySelector<HTMLElement>('.canvas-layer')!
    const scale = (): string => /scale\([^)]*\)/.exec(layer.style.transform)![0]
    const [before, place] = [scale(), layer.style.transform]
    at('pointerDown', sheet(), 2, 200, { type: 'touch' })
    at('pointerMove', sheet(), 2, 260, { type: 'touch' })
    await settle(50)
    expect(scale()).toBe(before)
    expect(layer.style.transform).not.toBe(place)
    // Longer than a finger has to be held for the menu: the one of the card that went is not opened.
    await settle(700)
    expect(document.querySelector('.context-menu')).toBeNull()
  })
})

describe('a card that a list of links leads to', () => {
  /** The tab as the store has it, like in the workspace. */
  function Shown(): JSX.Element | null {
    const pane = useAppStore((state) => state.panes[0]!)
    const tab = pane.tabs.find(({ id }) => id === pane.activeTabId)
    return tab?.kind === 'canvas' ? <CanvasTab tab={tab} paneId={pane.id} /> : null
  }
  const goTo = async (id: string): Promise<void> => {
    act(() => store().openFile(PATH, { subpath: id }))
    await vi.waitFor(() => expect(screen.getByRole('application')).toBeTruthy())
    await settle()
  }
  const chosen = (): (string | null)[] => [...document.querySelectorAll('[data-node].is-chosen')].map((one) => one.getAttribute('data-node'))

  it('is chosen and brought near, as often as it is asked for', async () => {
    vault = createMemoryVault({ [PATH]: file([text('a', 0, 0), text('far', 90_000, 0)]) })
    await store().openVault(vault)
    render(<Shown />)
    await goTo('far')
    expect(chosen()).toEqual(['far'])
    expect(document.activeElement).toBe(sheet())
    expect(cardAt('a')).toBeNull()
    // A reload stays where the reader is by then.
    expect(store().activeTab()!.subpath).toBe('')
    await goTo('a')
    expect(chosen()).toEqual(['a'])
    press('Escape')
    await goTo('a')
    expect(chosen()).toEqual(['a'])
  })

  it('may be gone by then, and that is said', async () => {
    vault = createMemoryVault({ [PATH]: file([text('a', 0, 0)]) })
    await store().openVault(vault)
    render(<Shown />)
    await goTo('b')
    expect(chosen()).toEqual([])
    expect(store().toasts.map(({ message }) => message)).toEqual(['That card is not on this canvas any more.'])
  })
})
