/**
 * The preview's attachment cache, against changes from other devices.
 *
 * Images are fetched once and kept by path. That is right until the file
 * behind the path changes — another device edits a screenshot, or a deleted
 * attachment's name is taken by a new file — or a read fails once on a flaky
 * link; then the cache has to let go, or the preview shows the old picture, or
 * a broken one, until the page is reloaded.
 */
import { act, cleanup, renderHook } from '@testing-library/react'
import { createRoot } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { toVaultFile } from '../core/vault/paths'
import { useAppStore } from '../state/store'
import type { NotePath, VaultAdapter } from '../types'
import { useRenderContext } from './useRenderContext'

afterEach(() => cleanup())

/** A vault holding one note that embeds `a.png` and `b.png`, whose bytes the test controls. */
function sharedVault(bytes: Map<NotePath, string>, failing: Set<NotePath>): { adapter: VaultAdapter; reads: NotePath[] } {
  const reads: NotePath[] = []
  const adapter: VaultAdapter = {
    kind: 'remote',
    name: 'Shared',
    writable: true,
    list: async () => [toVaultFile('Note.md', 1, 1), toVaultFile('a.png', 3, 1), toVaultFile('b.png', 3, 1)],
    read: async () => '![[a.png]] ![[b.png]]\n',
    readBinary: async (path) => {
      reads.push(path)
      if (failing.delete(path)) throw new Error('Could not reach the server.')
      return new Blob([bytes.get(path) ?? ''], { type: 'image/png' })
    },
    write: async () => {},
    writeBinary: async () => {},
    remove: async () => {},
    rename: async () => {},
    exists: async () => false,
  }
  return { adapter, reads }
}

/** Ask for both images, let their reads land, and say what each resolves to now. */
async function resolveBoth(hook: { result: { current: ReturnType<typeof useRenderContext> }; rerender: () => void }) {
  hook.result.current.resolveAsset!('a.png', 'Note.md')
  hook.result.current.resolveAsset!('b.png', 'Note.md')
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 50))
  })
  hook.rerender()
  return { a: hook.result.current.resolveAsset!('a.png', 'Note.md'), b: hook.result.current.resolveAsset!('b.png', 'Note.md') }
}

describe('useRenderContext, when an attachment changes on another device', () => {
  it('fetches the attachment again once the change is announced', async () => {
    const bytes = new Map([
      ['a.png', 'OLD'],
      ['b.png', 'B'],
    ])
    const { adapter, reads } = sharedVault(bytes, new Set())
    await act(async () => {
      await useAppStore.getState().openVault(adapter)
    })
    const hook = renderHook(() => useRenderContext('Note.md'))
    const first = await resolveBoth(hook)
    expect(first.a).not.toBeNull()

    bytes.set('a.png', 'NEW BYTES FROM ANOTHER PC')
    await act(async () => {
      await useAppStore.getState().applyVaultChange({ type: 'upsert', path: 'a.png' })
    })
    hook.rerender()
    const second = await resolveBoth(hook)
    expect(reads.filter((path) => path === 'a.png')).toHaveLength(2)
    expect(second.a).not.toBe(first.a)
    expect(second.a).not.toBeNull()
  })

  it('tries an image whose read failed once again after the vault is reloaded', async () => {
    const bytes = new Map([
      ['a.png', 'A'],
      ['b.png', 'B'],
    ])
    const { adapter, reads } = sharedVault(bytes, new Set(['b.png']))
    await act(async () => {
      await useAppStore.getState().openVault(adapter)
    })
    const hook = renderHook(() => useRenderContext('Note.md'))
    expect((await resolveBoth(hook)).b).toBeNull()

    await act(async () => {
      await useAppStore.getState().reloadVault()
    })
    hook.rerender()
    expect((await resolveBoth(hook)).b).not.toBeNull()
    expect(reads.filter((path) => path === 'b.png')).toHaveLength(2)
  })
})

describe('useRenderContext, drawn a moment before its effects run', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('shows a picture that came before it could hear of it', async () => {
    const { adapter } = sharedVault(new Map([['a.png', 'A']]), new Set())
    await act(async () => {
      await useAppStore.getState().openVault(adapter)
    })
    // As in the browser: the effects of a page run after it is drawn, and a quick read is done by then.
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', false)
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: () => 'blob:a', revokeObjectURL: () => {} }))
    const Picture = () => <p>{useRenderContext('Note.md').resolveAsset!('a.png', 'Note.md') ?? 'nothing'}</p>
    const box = document.createElement('div')
    const root = createRoot(box)
    root.render(<Picture />)
    await vi.waitFor(() => expect(box.textContent).toBe('blob:a'))
    root.unmount()
  })
})
