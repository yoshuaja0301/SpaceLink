/** The note of the week: made once, whoever is first, and never over what is there. */
import { cleanup, renderHook } from '@testing-library/react'
import { act } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { weekAt } from '../core/guardian/week'
import { createMemoryVault } from '../core/vault/memoryVault'
import { loadVaultList } from '../core/vaultLists'
import { useAppStore } from '../state/store'
import type { VaultAdapter } from '../types'
import { useReview } from './reviewState'
import { startTestServer } from './testing/syncServer'
import { useGuardian } from './useGuardian'
import { useWeeklyReview, writeLastWeek, writeThisWeek } from './useWeeklyReview'

const PRISTINE = useAppStore.getState()
const store = () => useAppStore.getState()
const toasts = (): string[] => store().toasts.map(({ message }) => message)
const LAST = `Memory/Review/${weekAt(Date.now(), -1).name}.md`
const THIS = `Memory/Review/${weekAt(Date.now()).name}.md`
const FILES = { 'Memory/About.md': '# About\nSee [[Home#Nowhere]].\n', 'Home.md': '# Home\n' }

/** A vault of its own each time: what is dealt with is remembered by its name. */
let nth = 0
const vault = (files: Record<string, string> = FILES, writable = true): VaultAdapter =>
  createMemoryVault(files, { name: `Vault ${(nth += 1)}`, writable })
/** What the app does behind the screen. */
function start(): () => void {
  return renderHook(() => {
    useGuardian()
    useWeeklyReview()
  }).unmount
}
const looked = (): Promise<void> => vi.waitFor(() => expect(useReview.getState().report).not.toBeNull())
const settle = (): Promise<void> => act(async () => void (await new Promise((done) => setTimeout(done, 60))))

beforeEach(() => {
  localStorage.clear()
  useAppStore.setState(PRISTINE, true)
  store().updateSettings({ weeklyReview: true })
})
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

describe('the note of the week that ended', () => {
  it('is written once, by itself, and not again after it was deleted', async () => {
    const adapter = vault()
    await store().openVault(adapter)
    start()
    await vi.waitFor(() => expect(store().notes.has(LAST)).toBe(true))
    const text = await adapter.read(LAST)
    expect(text).toContain('type: review-week')
    expect(text).toContain('## Worth a look\n- [[Memory/About]]: ')
    expect(loadVaultList('weekWritten', store().listsOf)).toEqual([weekAt(Date.now(), -1).name])
    expect(toasts()).toEqual([])

    await store().deleteNote(LAST)
    await writeLastWeek()
    expect(await adapter.exists(LAST)).toBe(false)
  })

  it('is not written unless it is asked for', async () => {
    store().updateSettings({ weeklyReview: false })
    await store().openVault(vault())
    start()
    await looked()
    await settle()
    expect(store().notes.has(LAST)).toBe(false)
    // Turned on now, it need not wait for the next look.
    act(() => store().updateSettings({ weeklyReview: true }))
    await vi.waitFor(() => expect(store().notes.has(LAST)).toBe(true))
  })

  it('leaves the text of a person alone', async () => {
    const adapter = vault({ ...FILES, [LAST]: 'My own words.' })
    await store().openVault(adapter)
    start()
    await looked()
    await settle()
    expect(await adapter.read(LAST)).toBe('My own words.')
    expect(loadVaultList('weekWritten', store().listsOf)).toHaveLength(1)
  })

  it('is not written when there is nothing to say, where nothing may be written, or over again after a failure', async () => {
    const empty = vault({ 'Home.md': '# Home\n' })
    await store().openVault(empty)
    const stop = start()
    await looked()
    await settle()
    expect([...store().notes.keys()]).toEqual(['Home.md'])
    expect(loadVaultList('weekWritten', store().listsOf)).toHaveLength(1)
    stop()

    await store().openVault(vault(FILES, false))
    const stopAgain = start()
    await looked()
    await settle()
    expect(store().notes.has(LAST)).toBe(false)
    expect(toasts()).toEqual([])
    stopAgain()

    const away = vault()
    const write = vi.spyOn(away, 'write').mockRejectedValue(new Error('The server is away.'))
    await store().openVault(away)
    start()
    await looked()
    await settle()
    expect(write).toHaveBeenCalled()
    expect(loadVaultList('weekWritten', store().listsOf)).toEqual([])
    expect(toasts()).toEqual([])
    write.mockRestore()
    await writeLastWeek()
    expect(await away.exists(LAST)).toBe(true)
  })

  it('is made by one of several devices, and the others stop without a word', async () => {
    const server = await startTestServer(FILES)
    try {
      await server.open()
      const adapter = store().adapter!
      const stop = start()
      // The other device was faster, after this one had looked whether the note is there.
      const exists = vi.spyOn(adapter, 'exists').mockImplementation(async (path) => {
        if (path === LAST) await server.ai.write(LAST, 'Of the other device.')
        return false
      })
      await vi.waitFor(() => expect(exists).toHaveBeenCalledWith(LAST))
      await vi.waitFor(() => expect(store().notes.get(LAST)?.content).toBe('Of the other device.'))
      await settle()
      expect(Object.keys(await server.disk()).sort()).toEqual(['Home.md', 'Memory/About.md', LAST])
      expect((await server.disk())[LAST]).toBe('Of the other device.')
      expect(loadVaultList('weekWritten', store().listsOf)).toHaveLength(1)
      expect(toasts()).toEqual([])
      stop()
    } finally {
      await server.close()
    }
  })
})

describe("the command for this week's note", () => {
  it('writes it, opens it, and opens what is there the next time', async () => {
    store().updateSettings({ weeklyReview: false })
    const adapter = vault()
    await store().openVault(adapter)
    await writeThisWeek()
    expect(store().activeTab()).toMatchObject({ kind: 'note', path: THIS })
    await store().changeNote(THIS, (text) => `${text}Mine.\n`)
    store().openPath('Home.md')
    await writeThisWeek()
    expect(store().activeTab()?.path).toBe(THIS)
    expect(await adapter.read(THIS)).toMatch(/Mine\.\n$/)
  })

  it('says why there is none', async () => {
    await store().openVault(vault({ 'Home.md': '# Home\n' }))
    await writeThisWeek()
    expect(toasts()).toEqual(['There is nothing to write about this week yet.'])
    const denied = vault()
    await store().openVault(Object.assign(denied, { accessOf: () => 'read' as const }))
    await writeThisWeek()
    expect(toasts().at(-1)).toBe('You are not allowed to make notes in "Memory/Review".')
  })
})
