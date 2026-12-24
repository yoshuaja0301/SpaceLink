import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { createMemoryVault } from '../core/vault/memoryVault'
import type { VaultAdapter } from '../types'
import { anyCanvas, leadTo, useCanvasLinks } from './canvasLinks'
import { openDocument, saveDocument, setDocumentText } from './documents'
import { useAppStore } from './store'

const PRISTINE = useAppStore.getState()
const store = () => useAppStore.getState()
let vault: VaultAdapter

/** A canvas with a card for each: a text, or `file:` and a path. */
const of = (...cards: string[]): string =>
  JSON.stringify({
    nodes: cards.map((card, at) => ({
      ...{ id: `n${at}`, x: at * 300, y: 0, width: 200, height: 100 },
      ...(card.startsWith('file:') ? { type: 'file', file: card.slice(5) } : { type: 'text', text: card }),
    })),
    edges: [],
  })

async function open(files: Record<string, string>, more: Partial<VaultAdapter> = {}): Promise<void> {
  vault = Object.assign(createMemoryVault(files), more)
  await store().openVault(vault)
}

/** Every card that leads to `path`, as `canvas#card`. */
const to = (path: string, links = shown.result.current.links): string[] =>
  leadTo(links, path, store().index, store().attachments).map(({ canvas, node }) => `${canvas}#${node}`)

let shown: { result: { current: ReturnType<typeof useCanvasLinks> }; unmount: () => void }
async function show(): Promise<void> {
  shown = renderHook(() => useCanvasLinks())
  await vi.waitFor(() => expect(shown.result.current.state).toBe('ready'))
}
const wait = (ms = 350): Promise<void> => act(async () => void (await new Promise((done) => setTimeout(done, ms))))

let epoch = 0
beforeEach(() => {
  localStorage.clear()
  // No two tests are in the same vault, for what is kept is known by this.
  useAppStore.setState({ ...PRISTINE, vaultEpoch: (epoch += 100) }, true)
})
afterEach(cleanup)

describe('the links of all canvases', () => {
  it('are found where a card shows the file, or has a link to it in its text', async () => {
    await open({
      'Plan.md': 'x', 'In/Plan.md': 'x', 'pic.png': 'x', 'In/pic.png': 'x',
      'One.canvas': of('file:Plan.md', 'see [[Plan#Goals]] and [[plan]]', '`[[Plan]]`', '![[pic.png]]'),
      'In/Two.canvas': of('[[Plan]]', '[[Missing]]', '![[pic.png]]', '[[One.canvas]]'),
      'Bad.canvas': '{"nodes": [',
    })
    await show()
    expect(to('Plan.md')).toEqual(['One.canvas#n0', 'One.canvas#n1', 'One.canvas#n1'])
    expect(to('In/Plan.md')).toEqual(['In/Two.canvas#n0'])
    // As in a note: the file at the very path, before the one next door.
    expect(to('pic.png')).toEqual(['In/Two.canvas#n2', 'One.canvas#n3'])
    expect(to('In/pic.png')).toEqual([])
    expect(to('One.canvas')).toEqual(['In/Two.canvas#n3'])
    // A note that comes later takes the links that were for it, without a canvas being read.
    const read = vi.spyOn(vault, 'read')
    await act(async () => void (await store().createNote('In/Missing.md', 'x')))
    expect(to('In/Missing.md')).toEqual(['In/Two.canvas#n1'])
    expect(read.mock.calls.filter(([path]) => path.endsWith('.canvas'))).toEqual([])
  })

  it('are read four at a time, and again only when the file is another one', async () => {
    await open(Object.fromEntries(Array.from({ length: 20 }, (_, at) => [`${at}.canvas`, of('[[Plan]]')])))
    const read = vault.read.bind(vault)
    let [now, most, reads] = [0, 0, 0]
    vault.read = async (path) => {
      reads += 1
      most = Math.max(most, (now += 1))
      await new Promise((done) => setTimeout(done, 1))
      now -= 1
      return read(path)
    }
    await show()
    expect([most, reads]).toEqual([4, 20])
    shown.unmount()
    await show()
    expect(reads).toBe(20)
    await vault.write('3.canvas', of('[[Plan]]', '[[Plan]]'))
    await act(async () => void (await store().applyVaultChange({ type: 'upsert', path: '3.canvas' })))
    await wait()
    expect([reads, shown.result.current.links.length]).toEqual([21, 21])
  })

  it('are those on the screen while a canvas is open, and of the file again after that', async () => {
    await open({ 'Plan.md': 'x', 'One.canvas': of('nothing') })
    await show()
    const release = openDocument('One.canvas')
    await saveDocument('One.canvas')
    act(() => setDocumentText('One.canvas', of('[[Plan]]')))
    await wait()
    expect(to('Plan.md')).toEqual(['One.canvas#n0'])
    act(() => release())
    await wait()
    expect(to('Plan.md')).toEqual(['One.canvas#n0'])
    expect(await vault.read('One.canvas')).toContain('[[Plan]]')
  })

  it('of a canvas that is hidden or gone are gone at once', async () => {
    await open({ 'Plan.md': 'x', 'One.canvas': of('[[Plan]]'), 'Two.canvas': of('[[Plan]]') })
    await show()
    act(() => useAppStore.setState({ attachments: store().attachments.filter(({ path }) => path !== 'One.canvas') }))
    expect(to('Plan.md')).toEqual(['Two.canvas#n0'])
  })

  it('are none of the vault before', async () => {
    await open({ 'One.canvas': of('[[Plan]]') })
    await show()
    expect(shown.result.current.links).toHaveLength(1)
    await act(() => open({ 'Other.canvas': of('[[Plan]]') }))
    await vi.waitFor(() => expect(shown.result.current.links.map(({ canvas }) => canvas)).toEqual(['Other.canvas']))
  })

  it('say what is too large, and what could not be read', async () => {
    await open({ 'Big.canvas': of('[[Plan]]') + ' '.repeat(5 * 1024 * 1024), 'Gone.canvas': of('[[Plan]]'), 'One.canvas': of('[[Plan]]') })
    const read = vault.read.bind(vault)
    vault.read = async (path) => (path === 'Gone.canvas' ? Promise.reject(new Error('offline')) : read(path))
    await show()
    expect(shown.result.current).toMatchObject({ left: 1, failed: 1 })
    expect(shown.result.current.links.map(({ canvas }) => canvas)).toEqual(['One.canvas'])
    shown.unmount()
    vault.read = read
    await show()
    await vi.waitFor(() => expect(shown.result.current).toMatchObject({ left: 1, failed: 0 }))
    expect(shown.result.current.links).toHaveLength(2)
  })

  it('stop at 500 canvases', async () => {
    await open(Object.fromEntries(Array.from({ length: 503 }, (_, at) => [`${at}.canvas`, '{}'])))
    await show()
    expect(shown.result.current.left).toBe(3)
  })

  it('are not read while nobody looks, nor when a note is typed in', async () => {
    await open({ 'Plan.md': 'x', 'One.canvas': of('[[Plan]]') })
    const read = vi.spyOn(vault, 'read')
    const off = renderHook(() => useCanvasLinks(false))
    await wait(50)
    expect([read.mock.calls.length, off.result.current.state]).toEqual([0, 'reading'])
    await show()
    let drawn = 0
    renderHook(() => {
      drawn += 1
      return useCanvasLinks()
    })
    await wait(50)
    const [before, reads] = [drawn, read.mock.calls.length]
    for (let at = 0; at < 20; at += 1) act(() => store().setNoteContent('Plan.md', `x${at}`))
    await wait()
    expect([drawn, read.mock.calls.filter(([path]) => path.endsWith('.canvas')).length]).toEqual([before, reads])
  })
})

it('one question is asked of all canvases, with the words on the screen', async () => {
  await open({ 'One.canvas': of('old'), 'Two.canvas': of('two') })
  const release = openDocument('One.canvas')
  await saveDocument('One.canvas')
  setDocumentText('One.canvas', of('new'))
  const has = (word: string) => anyCanvas(({ nodes }) => nodes.some((node) => node.text === word))
  expect([await has('new'), await has('two'), await has('old')]).toEqual([true, true, false])
  release()
})
