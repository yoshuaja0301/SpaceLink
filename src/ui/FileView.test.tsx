import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { createMemoryVault } from '../core/vault/memoryVault'
import { toVaultFile } from '../core/vault/paths'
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

describe('what is in the file', () => {
  let blobs: Map<string, Blob>
  const PDF = '%PDF-1.7\n...'

  beforeEach(() => {
    blobs = new Map()
    URL.createObjectURL = vi.fn((blob: Blob) => {
      const url = `blob:test/${blobs.size + 1}`
      blobs.set(url, blob)
      return url
    })
    URL.revokeObjectURL = vi.fn()
  })

  /** Open a tab of a file with this in it. The type is what a server might say. */
  async function open(path: string, content: string | Uint8Array<ArrayBuffer>, options: { subpath?: string; type?: string; size?: number } = {}) {
    const blob = new Blob([content], { type: options.type ?? 'text/html' })
    const readBinary = vi.spyOn(vault, 'readBinary').mockResolvedValue(blob)
    useAppStore.setState({ attachments: [{ ...toVaultFile(path, options.size ?? blob.size, 1) }] })
    const view = render(<FileView path={path} {...(options.subpath ? { subpath: options.subpath } : {})} />)
    await act(async () => void (await new Promise((done) => setTimeout(done, 30))))
    return { ...view, readBinary }
  }

  it('a PDF goes in a frame, as a PDF whatever the server said, at its page', async () => {
    const { container } = await open('Report.pdf', PDF, { subpath: 'page=3' })
    const [src, page] = container.querySelector('iframe')!.getAttribute('src')!.split('#')
    expect(page).toBe('page=3')
    expect(blobs.get(src!)!.type).toBe('application/pdf')
  })

  it.each([
    ['is really HTML', '<script>steal()</script>'],
    ['says so too late', `<script>steal()</script>${' '.repeat(1024)}%PDF-1.7`],
  ])('a PDF that %s is not put in a frame', async (_what, content) => {
    const { container } = await open('Report.pdf', content)
    expect(container.querySelector('iframe')).toBeNull()
    expect(blobs.size).toBe(0)
    expect(screen.getByRole('status').textContent).toBe('This file says it is a PDF, but it is not one.')
  })

  it('a browser without a viewer for PDFs says so, and does not fetch it', async () => {
    vi.stubGlobal('navigator', Object.create(navigator, { pdfViewerEnabled: { value: false } }))
    const { readBinary } = await open('Report.pdf', PDF)
    expect(screen.getByRole('status').textContent).toBe('This browser cannot show PDFs here.')
    expect(readBinary).not.toHaveBeenCalled()
  })

  it('an SVG is only a picture, with an address that has no part in the app', async () => {
    const { container } = await open('logo.svg', '<svg xmlns="http://www.w3.org/2000/svg"><script>steal()</script></svg>')
    expect(container.querySelector('img')!.getAttribute('src')).toMatch(/^data:image\/svg\+xml/)
    expect(container.querySelector('iframe, object, embed, svg script')).toBeNull()
    expect(blobs.size).toBe(0)
  })

  it('HTML is not shown, not read and has no address, whatever its name says', async () => {
    const { container, readBinary } = await open('page.html', '<script>steal()</script>')
    expect(container.textContent).toContain('SpaceLink cannot show this kind of file.')
    expect(readBinary).not.toHaveBeenCalled()
    cleanup()
    const disguised = await open('cat.png', '<script>steal()</script>')
    const src = disguised.container.querySelector('img')!.getAttribute('src')!
    expect(blobs.get(src)!.type).toBe('image/png')
  })

  it('a sound and a film are played, a film from its time', async () => {
    const sound = await open('talk.mp3', 'x')
    expect(sound.container.querySelector('audio')!.controls).toBe(true)
    cleanup()
    const film = await open('film.mp4', 'x', { subpath: 't=90' })
    const video = film.container.querySelector('video')!
    expect(video.getAttribute('src')).toMatch(/#t=90$/)
    fireEvent.error(video)
    expect(screen.getByRole('status').textContent).toBe('This browser cannot play this file.')
    // The one in the header, and no second.
    expect(screen.getAllByRole('button', { name: 'Download' })).toHaveLength(1)
  })

  it('a recorded sound is drawn as a sound, whatever its name says, and its length is found out', async () => {
    const { container } = await open('Recording.webm', 'x', { subpath: 't=2' })
    const film = container.querySelector('video')!
    Object.defineProperty(film, 'videoWidth', { value: 640, configurable: true })
    fireEvent.loadedMetadata(film)
    expect(container.querySelector('video')).toBe(film)
    Object.defineProperty(film, 'videoWidth', { value: 0 })
    fireEvent.loadedMetadata(film)
    expect(container.querySelector('video')).toBeNull()

    const sound = container.querySelector('audio')!
    expect(sound.getAttribute('src')).toMatch(/#t=2$/)
    let length = Infinity
    Object.defineProperty(sound, 'duration', { get: () => length })
    sound.currentTime = 2
    fireEvent.loadedMetadata(sound)
    expect(sound.currentTime).toBeGreaterThan(1e6)
    length = 12
    fireEvent.durationChange(sound)
    expect(sound.currentTime).toBe(2)
    // Once: from now on the time is the reader's.
    sound.currentTime = 5
    fireEvent.durationChange(sound)
    expect(sound.currentTime).toBe(5)
  })

  it('a text is shown as it is, in the letters it was written in', async () => {
    const { container } = await open('data.json', '{"a": "<b>é</b>"}')
    expect(container.querySelector('pre')!.textContent).toBe('{"a": "<b>é</b>"}')
    cleanup()
    const excel = await open('list.csv', new Uint8Array([0xff, 0xfe, 0x61, 0, 0xe9, 0]))
    expect(excel.container.querySelector('pre')!.textContent).toBe('aé')
  })

  it('a text of more than 5 MB is not read', async () => {
    const { container, readBinary } = await open('big.log', 'x', { size: 5 * 1024 ** 2 + 1 })
    expect(container.textContent).toContain('too large to show here')
    expect(readBinary).not.toHaveBeenCalled()
  })

  it('a picture gets larger, smaller, its real size and fits again', async () => {
    const { container } = await open('cat.png', 'x')
    const image = container.querySelector('img')!
    Object.defineProperties(image, { naturalWidth: { value: 1000 }, clientWidth: { value: 500 } })
    fireEvent.load(image)
    const size = (): string => screen.getByLabelText('Size').textContent!
    const press = (name: string): void => void fireEvent.click(screen.getByRole('button', { name }))
    expect(size()).toBe('50%')
    press('Real size')
    expect([size(), image.style.width]).toEqual(['100%', '1000px'])
    press('Larger')
    expect([size(), image.style.width]).toEqual(['125%', '1250px'])
    press('Fit')
    expect(image.style.width).toBe('')
    expect(screen.getByRole('button', { name: 'Fit' }).getAttribute('aria-pressed')).toBe('true')
    press('Smaller')
    expect(size()).toBe('40%')
    fireEvent.keyDown(screen.getByRole('group', { name: 'Picture' }), { key: '1' })
    expect(size()).toBe('100%')
  })

  it('says why it could not be read, and tries again', async () => {
    vi.spyOn(vault, 'readBinary').mockRejectedValueOnce(new Error('No connection.')).mockResolvedValue(new Blob([PDF]))
    useAppStore.setState({ attachments: [toVaultFile('Report.pdf', 9, 1)] })
    const { container } = render(<FileView path="Report.pdf" />)
    expect((await screen.findByText(/could not be loaded/)).textContent).toMatch(/^"Report.pdf" could not be loaded: /)
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    await vi.waitFor(() => expect(container.querySelector('iframe')).not.toBeNull())
  })

  it('is read again when the file changes, and what was there is freed', async () => {
    const { container } = await open('talk.mp3', 'x')
    const first = container.querySelector('audio')!.getAttribute('src')!
    act(() => useAppStore.setState({ attachments: [toVaultFile('talk.mp3', 2, 2)] }))
    await vi.waitFor(() => expect(container.querySelector('audio')!.getAttribute('src')).not.toBe(first))
    expect(URL.revokeObjectURL).toHaveBeenCalledExactlyOnceWith(first)
    cleanup()
    expect(URL.revokeObjectURL).toHaveBeenCalledTimes(2)
  })

  it('"Copy link" gives the link with the extension', async () => {
    const writeText = vi.fn(async () => {})
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })
    await open('files/Report.pdf', PDF)
    await act(async () => void fireEvent.click(screen.getByRole('button', { name: 'Copy link' })))
    expect(writeText).toHaveBeenCalledWith('[[Report.pdf]]')
    Reflect.deleteProperty(navigator, 'clipboard')
  })
})
