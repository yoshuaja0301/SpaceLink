import { beforeEach, describe, expect, it, vi } from 'vitest'

import { createMemoryVault } from '../../core/vault/memoryVault'
import { openDocument, saveDocument, setDocumentText } from '../../state/documents'
import { useAppStore } from '../../state/store'
import type { VaultAdapter } from '../../types'
import { copyFile, copyName, withoutClaim } from './copyFile'

const PRISTINE = useAppStore.getState()
const store = () => useAppStore.getState()
const said = (): string[] => store().toasts.map((toast) => toast.message)

async function vaultOf(files: Record<string, string>, more: Partial<VaultAdapter> = {}): Promise<VaultAdapter> {
  const vault = Object.assign(createMemoryVault(files), more)
  await store().openVault(vault)
  return vault
}

beforeEach(() => {
  localStorage.clear()
  useAppStore.setState(PRISTINE, true)
})

describe('the name of a copy', () => {
  it.each([
    ['Plan.md', ['Plan.md'], 'Plan 2.md'],
    ['In/Plan.md', ['In/Plan.md', 'In/Plan 2.md'], 'In/Plan 3.md'],
    // A copy of a copy is the next one, and no "Plan 2 2".
    ['Plan 2.md', ['Plan.md', 'Plan 2.md'], 'Plan 3.md'],
    // After its own number: a shorter name would take the links to its aliases.
    ['Plan 12.md', ['Plan.md', 'Plan 12.md'], 'Plan 13.md'],
    // A number that is part of the name.
    ['December 2026.md', ['December 2026.md'], 'December 2026 2.md'],
    ['Chapter 1.md', ['Chapter 1.md', 'Chapter.md'], 'Chapter 2.md'],
    // Taken anywhere in the vault: `[[Plan 2]]` must not come to mean two notes.
    ['Plan.md', ['Plan.md', 'Else/plan 2.MD'], 'Plan 3.md'],
    ['a/photo.v1.png', ['a/photo.v1.png'], 'a/photo.v1 2.png'],
    ['LICENSE', ['LICENSE'], 'LICENSE 2'],
  ])('%s', (path, taken, copy) => expect(copyName(path, taken)).toBe(copy))
})

describe('the copy of a task', () => {
  const claimed = '---\ntype: task\nstatus: doing\nclaimed_by: Robot\nclaimed_until: 2026-12-23T18:05:00Z\nclaim: c0123abcd\nmine: 1\n---\n# T ^one\n'
  it('is free: two notes would answer to one claim', () =>
    expect(withoutClaim(claimed)).toBe('---\ntype: task\nstatus: todo\nmine: 1\n---\n# T ^one\n'))
  it.each(['# Plan\n', '---\ntype: task\nstatus: doing\nclaimed_by: Me\n---\n# T\n', '---\nclaim: c0123abcd\nstatus: doing\n---\nno task\n'])(
    'leaves what holds no claim: %j',
    (text) => expect(withoutClaim(text)).toBe(text),
  )
  it('is null when the claim cannot be taken out', () =>
    expect(withoutClaim('---\ntype: task\nstatus: doing\nclaim: &one c0123abcd\nmine: *one\n---\n# T\n')).toBeNull())
})

describe('copying', () => {
  it('writes the text as it is on the screen, with its line ends, and opens the copy', async () => {
    const vault = await vaultOf({ 'In/Plan.md': 'one ^a\r\ntwo\r\n' })
    store().editNotes(new Map([['In/Plan.md', 'one ^a\ntyped\n']]))
    expect(await copyFile('In/Plan.md')).toBe('In/Plan 2.md')
    expect(await vault.read('In/Plan 2.md')).toBe('one ^a\r\ntyped\r\n')
    expect(store().activeTab()?.path).toBe('In/Plan 2.md')
  })

  it('copies a base with what is not saved in it, and other files to the byte', async () => {
    const vault = await vaultOf({ 'A.base': 'views: []\n' })
    const bytes = new Uint8Array([0, 255, 13, 10, 128])
    await vault.writeBinary('p.png', new Blob([bytes], { type: 'image/png' }))
    await store().applyVaultChange({ type: 'upsert', path: 'p.png' })
    const release = openDocument('A.base')
    await saveDocument('A.base')
    setDocumentText('A.base', 'views: [] # typed\n')
    expect(await copyFile('A.base')).toBe('A 2.base')
    release()
    expect(await vault.read('A 2.base')).toBe('views: [] # typed\n')
    expect(await copyFile('p.png')).toBe('p 2.png')
    expect(new Uint8Array(await (await vault.readBinary('p 2.png')).arrayBuffer())).toEqual(bytes)
    expect(store().attachments.map((file) => file.path)).toContain('p 2.png')
  })

  it('never writes over a file this window has not heard of', async () => {
    const vault = await vaultOf({ 'n.txt': 'mine' })
    await vault.write('n 2.txt', 'of somebody else')
    expect(await copyFile('n.txt')).toBe('n 3.txt')
    expect(await vault.read('n 2.txt')).toBe('of somebody else')
  })

  it('says why when nothing may be made there, and when it cannot be read', async () => {
    const vault = await vaultOf({ 'Shut/a.md': 'x', 'b.png': 'x' }, { accessOf: (path) => (path.startsWith('Shut/') ? 'read' : 'write') })
    expect(await copyFile('Shut/a.md')).toBeNull()
    expect(said()).toEqual(['You are not allowed to make notes in "Shut".'])
    vi.spyOn(vault, 'readBinary').mockRejectedValue(new Error('gone'))
    expect(await copyFile('b.png')).toBeNull()
    expect(said()[1]).toBe('Could not copy "b.png". gone')
  })
})
