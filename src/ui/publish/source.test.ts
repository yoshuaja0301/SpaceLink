/** The vault as it is read for a website, and when what was seen of it no longer holds. */
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { planSite } from '../../core/publish/plan'
import type { SiteChoices } from '../../core/publish/plan'
import { createMemoryVault } from '../../core/vault/memoryVault'
import { DEFAULT_SETTINGS, resolveFileTarget, useAppStore } from '../../state/store'
import { appAddress, asideNow, isOutdated, isWithdrawn, makeReader, sourceNow } from './source'
import type { Seen } from './source'

const PRISTINE = useAppStore.getState()
const store = () => useAppStore.getState()

const CHOICES: SiteChoices = { folder: 'Garden', name: 'Garden', first: null, list: true, outside: false, words: 'keep', lang: 'en' }

const VAULT = {
  'Garden/Start.md': '![[plan.png]] [[Work/Salaries]]',
  'Garden/No.md': '---\npublish: false\n---\n',
  'Work/Salaries.md': 'x',
}

async function look(): Promise<Seen> {
  const source = sourceNow(makeReader())
  return { source, choices: CHOICES, plan: await planSite(source, CHOICES) }
}

beforeEach(async () => {
  localStorage.clear()
  useAppStore.setState({ ...PRISTINE, settings: DEFAULT_SETTINGS }, true)
  const vault = createMemoryVault(VAULT)
  await vault.writeBinary('Garden/plan.png', new Blob(['PNG']))
  await vault.writeBinary('Garden/other.pdf', new Blob(['PDF']))
  await store().openVault(vault)
})

describe('the vault as a website sees it', () => {
  it('finds a file as the store does, whatever way it is written', () => {
    const { resolveFile, files } = sourceNow(makeReader())
    for (const target of ['plan.png', 'PLAN.PNG', './plan.png', '../Garden/plan.png', 'Garden\\plan.png', '/Garden/plan.png', 'x/plan.png', 'plan', '', '..', 'none.png']) {
      expect(resolveFile(target, 'Garden/Start.md'), target).toBe(resolveFileTarget(target, 'Garden/Start.md', files))
    }
    expect(resolveFile('PLAN.PNG', 'Garden/Start.md')).toBe('Garden/plan.png')
  })

  it('reads each version of a file once, and one that failed again', async () => {
    const read = vi.spyOn(store().adapter!, 'readBinary')
    const reader = makeReader()
    read.mockRejectedValueOnce(new Error('away'))
    await expect(sourceNow(reader).read('Garden/plan.png')).rejects.toThrow('away')
    expect(await (await sourceNow(reader).read('Garden/plan.png')).text()).toBe('PNG')
    expect(await (await sourceNow(reader).read('Garden/plan.png', 2)).text()).toBe('PN')
    expect(read).toHaveBeenCalledTimes(2)
    useAppStore.setState({ attachments: store().attachments.map((file) => ({ ...file, mtime: file.mtime + 1 })) })
    await sourceNow(reader).read('Garden/plan.png')
    expect(read).toHaveBeenCalledTimes(3)
    await expect(sourceNow(reader).read('Garden/none.png')).rejects.toThrow('not there')
  })

  it('leaves the templates, the memory of the AIs and the bookmarks aside', () => {
    expect(asideNow()).toEqual(['Templates', 'Memory', 'Bookmarks.md'])
  })

  it('knows the address of the app as far as its last /', () => {
    expect(appAddress({ origin: 'https://notes.example', pathname: '/app/index.html' })).toBe('https://notes.example/app/')
    expect(appAddress({ origin: 'http://localhost:4173', pathname: '/' })).toBe('http://localhost:4173/')
    expect(appAddress({ origin: 'null', pathname: '/C:/app/index.html' })).toBe('')
  })
})

describe('what was looked at', () => {
  const change = async (path: string, text: string) => void (await store().changeNote(path, () => text))

  it('still holds while nothing that matters changes', async () => {
    const seen = await look()
    expect(isOutdated(seen, store())).toBe(false)
    await change('Work/Salaries.md', 'other')
    expect(isOutdated(seen, store())).toBe(false)
    expect(isWithdrawn(seen, store())).toBe(false)
  })

  it('is outdated when a page, a note that said no, a file or a name is another', async () => {
    const seen = await look()
    const { notes, attachments } = store()
    await change('Garden/Start.md', 'other')
    expect(isOutdated(seen, store())).toBe(true)
    expect(isWithdrawn(seen, store())).toBe(false)
    useAppStore.setState({ notes })
    await change('Garden/No.md', 'yes')
    expect(isOutdated(seen, store())).toBe(true)
    useAppStore.setState({ notes })
    // Only what the pages show counts.
    const touched = (path: string) => attachments.map((file) => (file.path === path ? { ...file, mtime: file.mtime + 1 } : file))
    expect(isOutdated(seen, { notes, attachments: touched('Garden/other.pdf') })).toBe(false)
    expect(isOutdated(seen, { notes, attachments: touched('Garden/plan.png') })).toBe(true)
    expect(isOutdated(seen, { notes, attachments: attachments.slice(1) })).toBe(true)
    await store().createNote('Plan.md')
    expect(isOutdated(seen, store())).toBe(true)
  })

  it('is withdrawn when a page says no by now, or something is gone', async () => {
    const seen = await look()
    const { notes, attachments } = store()
    expect(isWithdrawn(seen, { notes, attachments: attachments.filter(({ path }) => path !== 'Garden/plan.png') })).toBe(true)
    const fewer = new Map(notes)
    fewer.delete('Garden/Start.md')
    expect(isWithdrawn(seen, { notes: fewer, attachments })).toBe(true)
    await change('Garden/Start.md', '---\npublish: false\n---\n')
    expect(isWithdrawn(seen, store())).toBe(true)
  })
})
