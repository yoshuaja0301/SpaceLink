/** Comments while the server is away, and what becomes of them when it is back and others wrote in the note. */
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { createMemoryVault } from '../core/vault/memoryVault'
import { RemoteConflict } from '../core/vault/remoteVault'
import { useAppStore } from '../state/store'
import type { VaultAdapter } from '../types'
import { draftOf, draftsOf } from './CommentsPanelDrafts'
import { answer, commentOnNote, commentsOfNote, remove } from './CommentsPanelWork'

const PRISTINE = useAppStore.getState()
const store = () => useAppStore.getState()
const text = (): string => store().notes.get('Plan.md')!.content
const toasts = (): string[] => store().toasts.map(({ message }) => message)

const ASKED = '> [!comment] Budi, 2026-12-24 09:00\n> Which baker?\n'
const NOTE = `The bank pays.\n\nCall the baker.\n\n${ASKED}\nThe end.\n`
const LATE = '>\n> **Claude Code, 2026-12-24 09:05:** They are closed on Mondays.\n'

let away = false
let vault: VaultAdapter

/** A vault behind a server that can go away, and that keeps a text made on an old one as a copy. */
async function open(): Promise<void> {
  vault = createMemoryVault({ 'Plan.md': NOTE })
  const { read, write } = vault
  const reach = (): void => {
    if (away) throw new Error('Could not reach http://127.0.0.1:6100. Your notes are safe.')
  }
  vault.read = async (path) => (reach(), read(path))
  vault.write = async (path, next, base) => {
    reach()
    if (base !== undefined && base !== null && (await read(path)) !== base) {
      await write('Plan (conflict).md', next)
      throw new RemoteConflict(path, 'Plan (conflict).md', next)
    }
    return write(path, next)
  }
  await store().openVault(vault)
}
/** What somebody else does to the file, which this device does not hear of. */
const elsewhere = async (change: (now: string) => string): Promise<void> => {
  const was = away
  away = false
  await vault.write('Plan.md', change(await vault.read('Plan.md')))
  away = was
}
const back = async (): Promise<void> => {
  away = false
  await store().applyVaultChange({ type: 'reachable' })
  await vi.waitFor(() => expect(store().dirty.size).toBe(0))
  await new Promise((done) => setTimeout(done, 20))
}
const files = async (): Promise<string[]> => (await vault.list()).map(({ path }) => path)

beforeEach(() => {
  sessionStorage.clear()
  localStorage.clear()
  away = false
  useAppStore.setState(PRISTINE, true)
})

describe('while the server is away', () => {
  it('a comment, an answer and "Done" are there at once, and sent later', async () => {
    await open()
    away = true
    expect(await commentOnNote('Plan.md', 1, 'The bank pays.', 'User', 'Agreed?')).toBe(true)
    expect(await answer('Plan.md', commentsOfNote(text())[1]!, 'User', 'The one in the market.')).toBe(true)
    expect(await answer('Plan.md', commentsOfNote(text())[1]!, 'User', 'Or the other.')).toBe(true)
    expect(await remove('Plan.md', commentsOfNote(text())[0]!)).not.toBeNull()
    expect(toasts()).toEqual([])
    const shown = text()
    expect(shown).toContain('in the market.')
    await back()
    expect(await vault.read('Plan.md')).toBe(shown)
    expect(text()).toBe(shown)
    expect(await files()).toEqual(['Plan.md'])
  })

  it('others wrote in the note: all is made in theirs, and there is no copy', async () => {
    await open()
    away = true
    await commentOnNote('Plan.md', 1, 'The bank pays.', 'User', 'Agreed?')
    await answer('Plan.md', commentsOfNote(text())[1]!, 'User', 'The one in the market.')
    await elsewhere((now) => now.replace('Which baker?\n', `Which baker?\n${LATE}`).replace('The end.', 'The very end.'))
    await back()
    const now = await vault.read('Plan.md')
    expect(now).toContain('The very end.')
    expect(commentsOfNote(now).map(({ comment }) => comment.entries.map((entry) => entry.text))).toEqual([['Agreed?'], ['Which baker?', 'They are closed on Mondays.', 'The one in the market.']])
    expect(text()).toBe(now)
    expect(await files()).toEqual(['Plan.md'])
    expect(toasts()).toEqual([])
  })

  it('a comment that was answered meanwhile is not taken away unread', async () => {
    await open()
    away = true
    expect(await remove('Plan.md', commentsOfNote(text())[0]!)).not.toBeNull()
    expect(text()).not.toContain('Which baker?')
    await elsewhere((now) => now.replace('Which baker?\n', `Which baker?\n${LATE}`))
    await back()
    expect(await vault.read('Plan.md')).toContain('They are closed on Mondays.')
    expect(text()).toContain('They are closed on Mondays.')
    expect(toasts()).toEqual(['A comment in "Plan" was answered before you deleted it. It is still there.'])
  })

  it('"Undo" before it is back leaves nothing to do', async () => {
    await open()
    away = true
    const undo = await remove('Plan.md', commentsOfNote(text())[0]!)
    expect(await undo!()).toBe(true)
    expect(text()).toBe(NOTE)
    await elsewhere((now) => now.replace('The end.', 'The very end.'))
    await back()
    await vi.waitFor(async () => expect(await vault.read('Plan.md')).toBe(NOTE.replace('The end.', 'The very end.')))
  })

  it('words that have no place any more are kept, and that is said', async () => {
    await open()
    away = true
    const [asked] = commentsOfNote(text())
    await answer('Plan.md', asked!, 'User', 'The one in the market.')
    await commentOnNote('Plan.md', 1, 'The bank pays.', 'User', 'Agreed?')
    await elsewhere(() => 'All of it was written anew.\n\nTwice.\n')
    await back()
    expect(await vault.read('Plan.md')).toBe('All of it was written anew.\n\nTwice.\n')
    expect(draftOf('Plan.md', asked!.key)).toBe('The one in the market.')
    expect(Object.values(draftsOf('Plan.md')).toSorted()).toEqual(['Agreed?', 'The one in the market.'])
    expect(toasts()).toEqual([
      'Your answer could not be added: the comment is not there any more. What you wrote is kept in the comments of "Plan".',
      'Your comment could not be added: the paragraph was changed meanwhile. What you wrote is kept in the comments of "Plan".',
    ])
  })

  it('words are kept when the note cannot be saved after all, and nothing else is given as the reason', async () => {
    await open()
    away = true
    const [asked] = commentsOfNote(text())
    await answer('Plan.md', asked!, 'User', 'The one in the market.')
    await elsewhere((now) => now.replace('The end.', 'The very end.'))
    const { write } = vault
    let times = 0
    vault.write = async (path, next, base) => {
      times += 1
      if (times > 1) throw new Error('The disk is full.')
      return write(path, next, base)
    }
    await back()
    await vi.waitFor(() => expect(draftOf('Plan.md', asked!.key)).toBe('The one in the market.'))
    expect(toasts().at(-1)).toBe('Your answer could not be saved. What you wrote is kept in the comments of "Plan".')
  })

  it('what is typed in the note itself goes along', async () => {
    await open()
    away = true
    store().setNoteContent('Plan.md', NOTE.replace('The end.', 'The end is near.'))
    expect(await answer('Plan.md', commentsOfNote(text())[0]!, 'User', 'The one in the market.')).toBe(true)
    expect(await remove('Plan.md', commentsOfNote(text())[0]!)).not.toBeNull()
    await back()
    expect(await vault.read('Plan.md')).toBe('The bank pays.\n\nCall the baker.\n\nThe end is near.\n')
  })
})
