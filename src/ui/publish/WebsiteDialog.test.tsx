/** The dialog that makes a website: what it shows before it writes, and that it can be stopped at any time. */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { downloadBlob } from '../../core/download'
import { createMemoryVault } from '../../core/vault/memoryVault'
import { DEFAULT_SETTINGS, useAppStore } from '../../state/store'
import type { VaultAdapter } from '../../types'
import { WebsiteDialog } from './WebsiteDialog'

vi.mock('../../core/download', () => ({ downloadBlob: vi.fn(() => true), downloadFile: vi.fn(() => true) }))
const saved = vi.mocked(downloadBlob)

const PRISTINE = useAppStore.getState()
const store = () => useAppStore.getState()

const GARDEN = {
  'Garden/Start.md': '# Welcome\n\n[[Beds]] [[Work/Salaries|what we pay]] [[Nobody knows]]',
  'Garden/Beds.md': '[[Salaries]] [[Start]]',
  'Garden/Draft.md': '---\npublish: false\n---\nnot yet',
  'Work/Salaries.md': 'secret sums',
}

async function open(files: Record<string, string>, binary: Record<string, string> = {}): Promise<VaultAdapter> {
  const vault = createMemoryVault(files)
  for (const [path, data] of Object.entries(binary)) await vault.writeBinary(path, new Blob([data]))
  await store().openVault(vault)
  return vault
}

const onClose = vi.fn()
const show = (folder = 'Garden') => render(<WebsiteDialog detail={{ folder }} onClose={onClose} />)
const button = (name: string | RegExp) => screen.getByRole('button', { name })
const isOff = (name: string) => button(name).getAttribute('aria-disabled') === 'true'
/** Ready, and the short time over in which nobody can have read the list. */
const ready = (name: string) => waitFor(() => expect(isOff(name)).toBe(false), { timeout: 5000 })
const status = () => document.querySelector('.website-spoken[role="status"]')!.textContent
/** Pages are not packed, so what is in the zip can be read in it. */
const zipText = () => saved.mock.lastCall![1].text()

beforeEach(() => {
  localStorage.clear()
  saved.mockClear().mockReturnValue(true)
  onClose.mockClear()
  Element.prototype.scrollIntoView = vi.fn()
  useAppStore.setState({ ...PRISTINE, settings: DEFAULT_SETTINGS }, true)
})
afterEach(cleanup)

describe('before anything is written', () => {
  it('shows what is linked and not published, open, and those that lead nowhere apart', async () => {
    await open(GARDEN)
    show()
    expect(screen.getByRole('dialog', { name: 'Make a website of "Garden"' })).toBeTruthy()
    await ready('Make the zip anyway')
    const list = screen.getByText('2 notes are linked but not published', { selector: 'strong' }).closest('details')!
    expect(list.open).toBe(true)
    const inVault = within(list).getByRole('list', { name: 'In your vault, but not on this website' })
    expect(inVault.textContent).toContain('SalariesWork/Salaries')
    expect(inVault.textContent).toContain('linked from "Beds" and 1 more')
    const nowhere = within(list).getByRole('list', { name: 'Not in your vault, or not yours to see' })
    expect(nowhere.textContent).toBe('Nobody knowslinked from "Start"')
    expect(screen.getByText('1 note left out, because it says publish: false')).toBeTruthy()
    expect(status()).toBe('2 pages, less than 0.1 MB. 2 notes are linked but not published.')
    // The same at the foot leads there.
    list.open = false
    fireEvent.click(button('2 notes are linked but not published'))
    expect(list.open).toBe(true)
    expect(document.activeElement).toBe(list.querySelector('summary'))
    expect(saved).not.toHaveBeenCalled()
  })

  it('shows an address that stays as it was typed', async () => {
    await open({ 'Garden/Start.md': '`cat ../Work/Salaries.md`', 'Work/Salaries.md': '' })
    show()
    await ready('Make the zip anyway')
    const list = screen.getByRole('list', { name: 'In your vault, but not on this website' })
    expect(list.textContent).toBe('SalariesWork/Salariesstays as typed: ../Work/Salaries.mdlinked from "Start"')
  })

  it('does not call a picture that is not there a note', async () => {
    await open({ 'Garden/Start.md': '<img src="gone.png"> ![[plan.pdf]] [[Nobody knows]]' })
    show()
    await ready('Make the zip anyway')
    expect(status()).toContain('1 note and 2 files are linked but not published.')
    const listed = (name: string) => screen.getByRole('list', { name }).textContent
    expect(listed('Not in your vault, or not yours to see')).toBe('Nobody knowslinked from "Start"')
    expect(listed('Files that are not in your vault, or not yours to see')).toMatch(/gone\.png.*plan\.pdf/)
  })

  it('is off for a moment after the list came, so that no press goes past it', async () => {
    await open(GARDEN)
    show()
    await screen.findByText('2 notes are linked but not published', { selector: 'strong' })
    const go = button('Make the zip anyway')
    expect(go.getAttribute('aria-disabled')).toBe('true')
    fireEvent.click(go)
    await act(() => new Promise((done) => setTimeout(done, 100)))
    expect(status()).toContain('2 pages')
    expect(saved).not.toHaveBeenCalled()
  })

  it('says so when every link leads to a page', async () => {
    await open({ 'Garden/A.md': '[[B]]', 'Garden/B.md': '' })
    show()
    await ready('Make the zip')
    expect(screen.getByText('Every note that these pages link to is published too.')).toBeTruthy()
    expect(screen.queryByText(/linked but not published/)).toBeNull()
  })

  it('shows hundreds of them a part at a time, says how many more there are, and finds one', async () => {
    const files: Record<string, string> = { 'Garden/Start.md': '' }
    for (let at = 0; at < 300; at += 1) {
      const name = `Person ${String(at).padStart(3, '0')}`
      files[`People/${name}.md`] = ''
      files['Garden/Start.md'] += `[[${name}]] `
    }
    await open(files)
    show()
    await screen.findByText('300 notes are linked but not published', { selector: 'strong' })
    const list = () => screen.getByRole('list', { name: 'In your vault, but not on this website' })
    expect(list().children).toHaveLength(20)
    fireEvent.change(screen.getByRole('searchbox', { name: 'Find a name in this list' }), { target: { value: 'person 27' } })
    expect(list().children).toHaveLength(10)
    expect(screen.getByText('10 of 300')).toBeTruthy()
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'zebra' } })
    expect(screen.getByText('No name in this list has that in it.')).toBeTruthy()
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: '' } })
    fireEvent.click(button('Show the other 280'))
    expect(list().children).toHaveLength(300)
    await waitFor(() => expect(document.activeElement).toBe(list().children[20]))
  })

  it('names the files outside, the photos, what runs, what is not saved, and what is left aside', async () => {
    await open(
      { 'Start.md': '![[pics/a.png]] ![[run.html]] ![[t.base]] ![[c.canvas]]', 'Templates/Day.md': '', 'Memory/Topics.md': '' },
      { 'pics/a.png': 'GPSLatitude', 'run.html': '<p>', 't.base': '', 'c.canvas': '{}' },
    )
    useAppStore.setState({ dirty: new Set(['Start.md']) })
    show('')
    expect(screen.getByRole('dialog', { name: 'Make a website of the whole vault' })).toBeTruthy()
    await ready('Make the zip')
    for (const line of [
      '1 photo may tell where it was taken',
      '2 notes left out: templates, the memory of the AIs or your bookmarks',
      '1 note holds text that is not saved yet. It goes along.',
      '1 file left out, because a browser would run it',
      '1 page shows a table that is not part of this website',
      '1 page shows a canvas that is not part of this website',
    ]) {
      expect(screen.getByText(line), line).toBeTruthy()
    }
    expect(screen.getByText(/in a table, a formula or\s+in code is not a link/)).toBeTruthy()
  })

  it('offers files from outside only when there are some, and says what becomes of them', async () => {
    await open({ 'Garden/A.md': '![[Pics/x.png]]' }, { 'Pics/x.png': 'PNG' })
    show()
    const tick = await screen.findByRole('checkbox', { name: 'Take along files from outside this folder (1)' })
    expect(screen.getByText('1 file from outside this folder stays out')).toBeTruthy()
    fireEvent.click(tick)
    expect(await screen.findByText('1 file from outside this folder goes along')).toBeTruthy()
    await ready('Make the zip')
    fireEvent.click(button('Make the zip'))
    await screen.findByText('Made "Garden.zip" with 1 page.', { selector: 'strong' })
    expect(await zipText()).toContain('files/x.png')
  })

  it('warns that the list of all pages weighs the most when there are many', async () => {
    await open(Object.fromEntries(Array.from({ length: 301 }, (_, at) => [`Garden/${at}.md`, ''])))
    show()
    expect(screen.getByText(/With 301 pages this list is most of what the website weighs/)).toBeTruthy()
    fireEvent.click(screen.getByRole('checkbox', { name: 'A list of all pages on every page' }))
    expect(screen.queryByText(/this list is most of what/)).toBeNull()
  })

  it('counts too many notes before it draws any', async () => {
    await open(Object.fromEntries(Array.from({ length: 5001 }, (_, at) => [`Garden/${at}.md`, ''])))
    show()
    expect((await screen.findByRole('alert')).textContent).toBe(
      'This is too large for one website: 5001 of 5000 pages. Choose a smaller folder.',
    )
    expect(isOff('Make the zip')).toBe(true)
  }, 30_000)

  it('has nothing to make of a folder without notes', async () => {
    await open({ 'Garden/A.md': '---\npublish: no\n---\n' })
    show()
    expect(await screen.findByText('There is no note in this folder that can be published.')).toBeTruthy()
    expect(isOff('Make the zip')).toBe(true)
  })
})

describe('the choices', () => {
  it('are kept for the folder, and the list of links is worked out anew', async () => {
    await open(GARDEN)
    const first = show()
    fireEvent.change(screen.getByLabelText('Name of the website'), { target: { value: 'My garden' } })
    fireEvent.change(screen.getByLabelText('First page'), { target: { value: 'Garden/Beds.md' } })
    fireEvent.change(screen.getByLabelText('Language of the text'), { target: { value: 'id' } })
    fireEvent.click(await screen.findByRole('radio', { name: 'Write "not published" instead' }))
    first.unmount()
    await act(async () => void (await store().changeNote('Garden/Beds.md', () => 'nothing')))
    show()
    expect((screen.getByLabelText('Name of the website') as HTMLInputElement).value).toBe('My garden')
    expect((screen.getByLabelText('First page') as HTMLSelectElement).value).toBe('Garden/Beds.md')
    await ready('Make the zip anyway')
    expect((screen.getByRole('radio', { name: 'Write "not published" instead' }) as HTMLInputElement).checked).toBe(true)
    expect(screen.getAllByText('linked from "Start"')).toHaveLength(2)
    fireEvent.click(button('Make the zip anyway'))
    await screen.findByText('Made "My garden.zip" with 2 pages.', { selector: 'strong' })
    const zip = await zipText()
    expect(zip).toContain('<html lang="id">')
    expect(zip).not.toMatch(/Salaries|what we pay|Nobody knows|secret sums|not yet/)
  })

  it('may be another folder, with its own name, and never the lists of the one before', async () => {
    await open({ ...GARDEN, 'Work/Plan.md': '' })
    show()
    await screen.findByText('2 notes are linked but not published', { selector: 'strong' })
    fireEvent.change(screen.getByLabelText('Folder'), { target: { value: 'Work' } })
    expect(screen.queryByText('2 notes are linked but not published')).toBeNull()
    expect((screen.getByLabelText('Name of the website') as HTMLInputElement).value).toBe('Work')
    await ready('Make the zip')
  })

  it('do without a first page that is gone', async () => {
    await open(GARDEN)
    show()
    fireEvent.change(screen.getByLabelText('First page'), { target: { value: 'Garden/Start.md' } })
    await act(() => store().deleteNote('Garden/Start.md'))
    expect((screen.getByLabelText('First page') as HTMLSelectElement).value).toBe('')
  })
})

describe('making the zip', () => {
  it('writes it once, with what was seen, and says how to use it', async () => {
    await open(GARDEN)
    show()
    await ready('Make the zip anyway')
    const go = button('Make the zip anyway')
    fireEvent.click(go)
    fireEvent.click(go)
    await screen.findByText('Made "Garden.zip" with 2 pages.', { selector: 'strong' })
    expect(status()).toBe('Made "Garden.zip" with 2 pages.')
    expect(saved).toHaveBeenCalledOnce()
    expect(screen.getByText(/Replace the whole folder on your website each time/)).toBeTruthy()
    const zip = await zipText()
    expect(zip).toContain('what we pay')
    expect(zip).not.toMatch(/secret sums|not yet|Work\//)
    fireEvent.click(button('Back to the choices'))
    expect(button('Make the zip anyway')).toBeTruthy()
  })

  /** A picture that comes when it is told to. */
  async function slow() {
    const vault = await open({ 'Garden/A.md': '![[x.mp3]]' }, { 'Garden/x.mp3': 'SOUND' })
    let give = (): void => {}
    const read = vi.spyOn(vault, 'readBinary').mockImplementation(
      () => new Promise((done) => (give = () => done(new Blob(['SOUND'])))),
    )
    show()
    await ready('Make the zip')
    fireEvent.click(button('Make the zip'))
    await waitFor(() => expect(read).toHaveBeenCalled())
    return { give: () => act(async () => (give(), await new Promise((done) => setTimeout(done, 30)))) }
  }

  it('can be stopped, also by Esc, and nothing comes of it later', async () => {
    const { give } = await slow()
    expect(isOff('Making the zip…')).toBe(true)
    expect((screen.getByLabelText('Name of the website') as HTMLInputElement).closest('fieldset')!.disabled).toBe(true)
    fireEvent.keyDown(document.body, { key: 'Escape' })
    expect(onClose).not.toHaveBeenCalled()
    expect(status()).toBe('Stopped. No zip was made.')
    await give()
    expect(saved).not.toHaveBeenCalled()
    expect(screen.queryByText(/^Made/)).toBeNull()
    // Everything is still there, and the next Esc closes it.
    await ready('Make the zip')
    fireEvent.keyDown(document.body, { key: 'Escape' })
    expect(onClose).toHaveBeenCalledOnce()
  })

  it('makes none when a page is withdrawn meanwhile', async () => {
    const { give } = await slow()
    await act(async () => void (await store().changeNote('Garden/A.md', () => '---\npublish: false\n---\n')))
    await give()
    expect(saved).not.toHaveBeenCalled()
    expect(screen.getByRole('alert').textContent).toContain('The notes have changed. Look through them once more.')
    fireEvent.click(button('Try again'))
    expect(await screen.findByText('There is no note in this folder that can be published.')).toBeTruthy()
  })

  it('makes none, and closes, when another vault is opened meanwhile', async () => {
    const { give } = await slow()
    await act(async () => void (await store().openVault(createMemoryVault({ 'Other.md': '' }))))
    expect(onClose).toHaveBeenCalled()
    await give()
    expect(saved).not.toHaveBeenCalled()
    expect(store().toasts.some(({ message }) => message === 'Another vault was opened, so no website was made.')).toBe(true)
  })

  it('makes none when a file cannot be read, and tries again', async () => {
    const vault = await open({ 'Garden/A.md': '![[x.jpg]] ![[y.mp3]]' }, { 'Garden/x.jpg': 'JPG', 'Garden/y.mp3': 'SOUND' })
    const read = vi.spyOn(vault, 'readBinary').mockRejectedValue(new Error('offline'))
    show()
    expect((await screen.findByRole('alert')).textContent).toBe('Could not read 1 file. Check the connection and try again.')
    expect(screen.getByText('1 file could not be read')).toBeTruthy()
    read.mockResolvedValue(new Blob(['JPG']))
    fireEvent.click(button('Try again'))
    await ready('Make the zip')
    // The sound was not looked into before, and the connection goes once more.
    read.mockRejectedValue(new Error('offline'))
    fireEvent.click(button('Make the zip'))
    expect((await screen.findByRole('alert')).textContent).toBe('Could not read 1 file. Check the connection and try again.')
    expect(saved).not.toHaveBeenCalled()
  })

  it('asks for another look when the notes changed since, and says when the browser refuses the file', async () => {
    await open({ 'Garden/A.md': 'one' })
    show()
    await ready('Make the zip')
    await act(async () => void (await store().changeNote('Garden/A.md', () => '[[Secret]]')))
    expect((await screen.findByRole('alert')).textContent).toBe(
      'The notes have changed since they were looked through. Look through them once more.',
    )
    fireEvent.click(button('Look again'))
    await ready('Make the zip anyway')
    saved.mockReturnValue(false)
    fireEvent.click(button('Make the zip anyway'))
    expect((await screen.findByRole('alert')).textContent).toContain('This browser does not let a file be saved here.')
  })
})
