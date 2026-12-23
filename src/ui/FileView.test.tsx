import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { createMemoryVault } from '../core/vault/memoryVault'
import { useAppStore } from '../state/store'
import type { VaultAdapter } from '../types'
import { FileView, sizeText } from './FileView'

const PRISTINE = useAppStore.getState()
let vault: VaultAdapter

beforeEach(async () => {
  useAppStore.setState(PRISTINE, true)
  vault = createMemoryVault({ 'Home.md': '# Home', 'files/page.html': '<b>hello</b>' })
  await useAppStore.getState().openVault(vault)
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('sizeText', () => {
  it.each([
    [0, '0 bytes'],
    [1, '1 byte'],
    [1023, '1,023 bytes'],
    [1234, '1.2 KB'],
    [1_048_575, '1 MB'],
    [5 * 1024 ** 3, '5 GB'],
  ])('%i is %s', (bytes, expected) => {
    expect(sizeText(bytes)).toBe(expected)
  })
})

describe('FileView', () => {
  const download = async (): Promise<void> => {
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Download' }))
    })
  }

  it('says what the file is, and gives it without its own type', async () => {
    const given: Blob[] = []
    vi.spyOn(URL, 'createObjectURL').mockImplementation((blob) => {
      given.push(blob as Blob)
      return 'blob:x'
    })
    const names: string[] = []
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      names.push(this.download)
    })
    render(<FileView path="files/page.html" />)
    expect(screen.getByRole('heading').textContent).toBe('page.html')
    expect(screen.getByText('12 bytes')).toBeTruthy()

    await download()
    expect(names).toEqual(['page.html'])
    // An HTML file opened from here would run at the address of the app.
    expect(given.map((blob) => blob.type)).toEqual(['application/octet-stream'])
    expect(await given[0]!.text()).toBe('<b>hello</b>')
  })

  it('says why a download did not work', async () => {
    vi.spyOn(vault, 'readBinary').mockRejectedValue(new Error('The disk is asleep'))
    render(<FileView path="files/page.html" />)
    await download()
    expect(useAppStore.getState().toasts.at(-1)).toMatchObject({ kind: 'error' })
    expect(useAppStore.getState().toasts.at(-1)?.message).toContain('The disk is asleep')
  })

  it('says that a file is gone', () => {
    render(<FileView path="files/gone.zip" />)
    expect(screen.getByText('“gone.zip” is not in this vault any more')).toBeTruthy()
    expect(screen.queryByRole('button')).toBeNull()
  })
})
