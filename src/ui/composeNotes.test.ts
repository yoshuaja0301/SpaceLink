/** Joining and splitting notes, when all goes well and when it stops at any of its steps. */
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { createMemoryVault } from '../core/vault/memoryVault'
import { DEFAULT_SETTINGS, useAppStore, whenMoved } from '../state/store'
import type { VaultAdapter } from '../types'
import { extractText, mergeNotes, planMerge } from './composeNotes'
import type { Extract, Merge, Outcome, Progress } from './composeNotes'

const PRISTINE = useAppStore.getState()
const store = () => useAppStore.getState()

async function open(files: Record<string, string>, patch: Partial<VaultAdapter> = {}): Promise<VaultAdapter> {
  const vault = Object.assign(createMemoryVault(files), patch)
  await store().openVault(vault)
  return vault
}

/** Writing to these paths fails for as long as they are in the set. */
function failing(vault: VaultAdapter): Set<string> {
  const paths = new Set<string>()
  const write = vault.write.bind(vault)
  vault.write = async (path, text) => {
    if (paths.has(path)) throw new Error('The server is away.')
    return write(path, text)
  }
  return paths
}

const merge = (patch: Partial<Merge> = {}, progress: Progress = {}): Promise<Outcome> => {
  const wanted: Merge = { from: 'Ideas.md', target: { path: 'Plan.md' }, where: 'end', ...patch }
  return mergeNotes(wanted, planMerge(wanted)!, progress)
}

beforeEach(() => {
  localStorage.clear()
  useAppStore.setState({ ...PRISTINE, settings: DEFAULT_SETTINGS }, true)
})

const FILES = {
  'Ideas.md': '---\nstatus: todo\naliases: [Thoughts]\n---\n# Ideas\n\nSee [[#Later]], [[Plan]] and [[Home]].\n\n## Later\n',
  'Plan.md': '---\nstatus: done\n---\n# Plan\n\nFrom [[Ideas]] and ![[Ideas]].\n',
  'Home.md': '[[Ideas]] [[Ideas|mine]] [[Ideas#Later]] [[Thoughts]] ![[Ideas]] [[Plan]]\n',
}

describe('merging', () => {
  it('joins the text, lets every link follow, and deletes the note', async () => {
    const vault = await open(FILES)
    const heard = vi.fn()
    const stop = whenMoved(heard)
    const plan = planMerge({ from: 'Ideas.md', target: { path: 'Plan.md' } })!
    // Five in "Home", of which the alias still works; two in "Plan" itself.
    expect(plan).toMatchObject({ links: 6, closed: 0, lost: [], differences: [{ key: 'status', from: 'todo', into: 'done' }] })
    expect(await merge()).toEqual({ done: true })
    stop()
    expect(await vault.exists('Ideas.md')).toBe(false)
    expect(await vault.read('Plan.md')).toBe(
      '---\nstatus: done\naliases: [Thoughts]\n---\n# Plan\n\nFrom [[Plan]] and [[Plan]].\n\n# Ideas\n\nSee [[#Later]], [[Plan]] and [[Home]].\n\n## Later\n',
    )
    expect(await vault.read('Home.md')).toBe('[[Plan]] [[Plan|mine]] [[Plan#Later]] [[Thoughts]] ![[Plan]] [[Plan]]\n')
    expect(heard).toHaveBeenCalledExactlyOnceWith('Ideas.md', 'Plan.md', true)
    expect(store().activeTab()?.path).toBe('Plan.md')
    expect(store().dirty.size).toBe(0)
  })

  it('puts it at the start, after the properties', async () => {
    const vault = await open({ 'Ideas.md': 'Idea', 'Plan.md': '---\na: 1\n---\nText\n' })
    expect(await merge({ where: 'start' })).toEqual({ done: true })
    expect(await vault.read('Plan.md')).toBe('---\na: 1\n---\n\nIdea\n\nText\n')
  })

  it('writes an alias link anew when the alias leads elsewhere afterwards', async () => {
    const shared = '---\naliases: Shared\n---\n'
    const vault = await open({ 'Ideas.md': shared, 'Other.md': shared, 'Far/Away/Plan.md': 'x', 'Home.md': '[[Shared]]\n[[Shared|s]]\n| [[Shared]] |' })
    expect(await merge({ target: { path: 'Far/Away/Plan.md' } })).toEqual({ done: true })
    expect(await vault.read('Home.md')).toBe('[[Plan|Shared]]\n[[Plan|s]]\n| [[Plan]] |')
  })

  it('makes a new note, with its own properties and those of the template', async () => {
    const vault = await open({ ...FILES, 'T.md': '---\nstatus: new\nkind: x\n---\n{{newTitle}} from {{fromTitle}}\n{{content}}\n' })
    store().updateSettings({ composerTemplate: 'T.md' })
    expect(await merge({ target: { title: 'Both' } })).toEqual({ done: true })
    const text = await vault.read('Both.md')
    expect(text).toMatch(/^---\nstatus: todo\naliases: \[Thoughts\]\nkind: x\n---\nBoth from Ideas\n# Ideas\n/)
    expect(await vault.read('Home.md')).toContain('[[Both#Later]]')
    expect(await vault.exists('Ideas.md')).toBe(false)
  })

  it('keeps the footnotes of both apart', async () => {
    const vault = await open({
      'Ideas.md': 'B[^1] and [^why], `[^1]`.\n\n[^1]: two\n[^why]: b\n',
      'Plan.md': 'A[^1] and [^why].\n\n[^1]: one\n[^2]: a\n[^why]: c\n',
    })
    expect(await merge()).toEqual({ done: true })
    expect(await vault.read('Plan.md')).toBe(
      'A[^1] and [^why].\n\n[^1]: one\n[^2]: a\n[^why]: c\n\nB[^3] and [^why-2], `[^1]`.\n\n[^3]: two\n[^why-2]: b\n',
    )
  })

  it('changes the link also in what another device wrote at that moment', async () => {
    const vault = await open({ 'Ideas.md': 'i', 'Plan.md': 'p', 'Home.md': '[[Ideas]]' })
    const write = vault.write.bind(vault)
    vault.write = async (path, text, base) => {
      if (path !== 'Home.md') return write(path, text, base)
      vault.write = write
      await write(path, '[[Ideas]] and theirs')
      await write('Home (conflict).md', text)
      throw Object.assign(new Error('Edited elsewhere.'), { name: 'RemoteConflict', conflictPath: 'Home (conflict).md', kept: text })
    }
    expect(await merge()).toEqual({ done: true })
    expect(await vault.read('Home.md')).toBe('[[Plan]] and theirs')
    expect((await vault.list()).map((file) => file.path).sort()).toEqual(['Home.md', 'Plan.md'])
  })

  it('lets the links of a task follow', async () => {
    const task = '---\ntype: task\nstatus: todo\nneeds:\n  - "[[Ideas]]"\n---\n'
    const vault = await open({ ...FILES, 'Task.md': task })
    expect(await merge()).toEqual({ done: true })
    expect(await vault.read('Task.md')).not.toContain('Ideas')
  })

  it.each([
    ['the one that goes', '- "[[Other]]"', '- "[[Plan]]"\n  - "[[Other]]"'],
    ['the one that stays', '- "[[Ideas]]"\n  - "[[Other]]"', '- "[[Other]]"'],
  ])('leaves no task that waits for itself, when it was %s that waited', async (_, plan, ideas) => {
    const task = (needs: string): string => `---\ntype: task\nstatus: todo\nneeds:\n  ${needs}\n---\n`
    const vault = await open({ 'Plan.md': task(plan), 'Ideas.md': task(ideas), 'Other.md': task('- "[[Nowhere]]"') })
    expect(await merge()).toEqual({ done: true })
    expect(await vault.read('Plan.md')).toBe(task('- "[[Other]]"'))
  })

  it('leaves nothing where the only task it waited for is the one it is in now', async () => {
    const vault = await open({ 'Plan.md': '---\ntype: task\n---\np\n', 'Ideas.md': '---\ntype: task\nneeds: "[[Plan]]"\npart_of: "[[Plan]]"\n---\ni\n' })
    expect(await merge()).toEqual({ done: true })
    expect(await vault.read('Plan.md')).toBe('---\ntype: task\n---\np\n\ni\n')
  })

  it('does nothing when a note cannot be saved', async () => {
    const vault = await open(FILES)
    failing(vault).add('Ideas.md')
    store().setNoteContent('Ideas.md', 'typed')
    const outcome = await merge()
    expect(outcome).toEqual({ done: false, message: 'Nothing was merged. "Ideas" could not be saved.', again: true })
    expect(await vault.read('Plan.md')).toBe(FILES['Plan.md'])
    expect(store().notes.get('Ideas.md')?.content).toBe('typed')
  })

  it('deletes nothing when the other note cannot be written, and does it on a second try', async () => {
    const vault = await open(FILES)
    const paths = failing(vault).add('Plan.md')
    const progress: Progress = {}
    expect(await merge({}, progress)).toMatchObject({ done: false, again: true, message: expect.stringContaining('"Ideas" is still there') })
    expect(await vault.read('Ideas.md')).toBe(FILES['Ideas.md'])
    expect(await vault.read('Home.md')).toBe(FILES['Home.md'])
    paths.clear()
    expect(await merge({}, progress)).toEqual({ done: true })
    expect((await vault.read('Plan.md')).match(/# Ideas/g)).toHaveLength(1)
  })

  it('does not add the text twice when it was written and the answer was lost', async () => {
    const vault = await open(FILES)
    const write = vault.write.bind(vault)
    let lose = true
    vault.write = async (path, text) => {
      const done = await write(path, text)
      if (lose && path === 'Plan.md') throw new Error('The connection was lost.')
      return done
    }
    const progress: Progress = {}
    expect((await merge({}, progress)).done).toBe(false)
    lose = false
    expect(await merge({}, progress)).toEqual({ done: true })
    expect((await vault.read('Plan.md')).match(/# Ideas/g)).toHaveLength(1)
  })

  it('keeps the note while a note that links to it cannot be saved', async () => {
    const vault = await open(FILES)
    const paths = failing(vault).add('Home.md')
    const progress: Progress = {}
    const outcome = await merge({}, progress)
    expect(outcome).toMatchObject({ done: false, again: true, message: expect.stringContaining('"Home", which links to it, could not be saved.') })
    expect(await vault.exists('Ideas.md')).toBe(true)
    paths.clear()
    expect(await merge({}, progress)).toEqual({ done: true })
    expect(await vault.read('Home.md')).toContain('[[Plan|mine]]')
    expect(await vault.exists('Ideas.md')).toBe(false)
  })

  it('keeps a note that another device changed meanwhile', async () => {
    const vault = await open(FILES)
    const write = vault.write.bind(vault)
    vault.write = async (path, text) => {
      const done = await write(path, text)
      if (path === 'Plan.md') await write('Ideas.md', 'theirs')
      return done
    }
    expect(await merge()).toEqual({
      done: false,
      message: '"Ideas" was changed meanwhile and was kept. Its earlier text is in "Plan".',
      again: false,
    })
    expect(await vault.read('Ideas.md')).toBe('theirs')
    expect(await vault.read('Plan.md')).toContain('# Ideas')
  })

  it('joins to what another device wrote in the other note meanwhile', async () => {
    const vault = await open(FILES)
    await vault.write('Plan.md', '---\nstatus: done\n---\nTheirs\n')
    expect(await merge()).toEqual({ done: true })
    const text = await vault.read('Plan.md')
    expect(text).toContain('Theirs')
    expect(text).toContain('# Ideas')
  })

  it('asks again when the properties are other ones than were agreed to', async () => {
    const vault = await open(FILES)
    await vault.write('Plan.md', '---\nstatus: started\n---\n')
    expect(await merge()).toMatchObject({ done: false, message: 'Nothing was merged. "Plan" was changed meanwhile. Look at the properties again.' })
    expect(await vault.read('Plan.md')).toBe('---\nstatus: started\n---\n')
  })

  it('leaves alone a note that may not be changed, and says how many there are', async () => {
    const vault = await open(FILES, { accessOf: (path: string) => (path === 'Home.md' ? 'read' : 'write') })
    expect(planMerge({ from: 'Ideas.md', target: { path: 'Plan.md' } })).toMatchObject({ links: 2, closed: 1 })
    expect(await merge()).toEqual({ done: true })
    expect(await vault.read('Home.md')).toBe(FILES['Home.md'])
  })

  it('writes nothing when the note may not be changed any more', async () => {
    const vault = await open(FILES)
    const wanted: Merge = { from: 'Ideas.md', target: { path: 'Plan.md' }, where: 'end' }
    const plan = planMerge(wanted)!
    // The rules changed while the question was open.
    vault.accessOf = (path) => (path === 'Ideas.md' ? 'read' : 'write')
    expect(await mergeNotes(wanted, plan, {})).toEqual({
      done: false,
      message: 'Nothing was merged. You can read "Ideas" but not change it.',
      again: true,
    })
    for (const [path, text] of Object.entries(FILES)) expect(await vault.read(path)).toBe(text)
  })
})

describe('taking a part out', () => {
  it('takes the text of its footnotes along, under a name that is free', async () => {
    const vault = await open({
      'Day.md': 'First[^1].\n\nSecond[^2].\n\n[^1]: one\n[^2]: two\n  more\n',
      'Plan.md': 'A[^2]\n\n[^2]: a\n',
    })
    const text = 'Second[^2].'
    expect(await extractText({ path: 'Day.md', start: 12, text, target: { path: 'Plan.md' }, where: 'end' }, {})).toEqual({ done: true })
    expect(await vault.read('Plan.md')).toBe('A[^2]\n\n[^2]: a\n\nSecond[^1].\n\n[^1]: two\n  more\n')
    // The text stays where it was too: another mark may lead to it.
    expect(await vault.read('Day.md')).toBe('First[^1].\n\n[[Plan]]\n\n[^1]: one\n[^2]: two\n  more\n')
    expect(await extractText({ path: 'Day.md', start: 0, text: 'First[^1].', target: { title: 'New' }, where: 'end' }, {})).toEqual({ done: true })
    expect(await vault.read('New.md')).toContain('First[^1].\n\n[^1]: one')
  })

  const SOURCE = '---\na: 1\n---\n# Day\n\nOne [[#Day]] [[#Part]].\n\n## Part\n\nText.\n\nEnd\n'
  const PART = 'One [[#Day]] [[#Part]].\n\n## Part\n\nText.'
  const extract = (patch: Partial<Extract> = {}, progress: Progress = {}): Promise<Outcome> =>
    extractText({ path: 'Day.md', start: SOURCE.indexOf(PART), text: PART, target: { path: 'Plan.md' }, where: 'end', ...patch }, progress)
  const REST = SOURCE.replace(PART, '[[Plan]]')

  it('leaves a link, and a link to a heading that stays leads back', async () => {
    const vault = await open({ 'Day.md': SOURCE, 'Plan.md': '# Plan\n' })
    expect(await extract()).toEqual({ done: true })
    expect(await vault.read('Day.md')).toBe(REST)
    expect(await vault.read('Plan.md')).toBe('# Plan\n\nOne [[Day#Day]] [[#Part]].\n\n## Part\n\nText.\n')
  })

  it('leaves the text shown, or nothing, as it is set', async () => {
    const files = { 'Day.md': SOURCE, 'Plan.md': '# Plan\n' }
    let vault = await open(files)
    store().updateSettings({ composerLeaves: 'embed' })
    await extract()
    expect(await vault.read('Day.md')).toContain('\n![[Plan]]\n')
    vault = await open(files)
    store().updateSettings({ composerLeaves: 'nothing' })
    await extract()
    expect(await vault.read('Day.md')).toBe('---\na: 1\n---\n# Day\n\nEnd\n')
  })

  it('makes a new note, from the template or with its name on top', async () => {
    const vault = await open({ 'Day.md': SOURCE, 'T.md': 'Of {{fromTitle}} on {{date:YYYY}}\n' })
    expect(await extract({ target: { title: 'New: part' }, text: 'Text.', start: SOURCE.indexOf('Text.') })).toEqual({ done: true })
    expect(await vault.read('New part.md')).toBe('# New part\n\nText.\n')
    expect(await vault.read('Day.md')).toContain('[[New part]]')
    // A template that does not say where the text goes still gets it.
    store().updateSettings({ composerTemplate: 'T.md' })
    expect(await extract({ target: { title: 'Two' }, text: 'End', start: SOURCE.indexOf('End') })).toEqual({ done: true })
    expect(await vault.read('Two.md')).toBe(`Of Day on ${new Date().getFullYear()}\n\nEnd\n`)
  })

  it('finds the text again where it is by now', async () => {
    const vault = await open({ 'Day.md': SOURCE, 'Plan.md': '# Plan\n' })
    await vault.write('Day.md', SOURCE.replace('# Day', '# Day\n\nTheirs'))
    expect(await extract()).toEqual({ done: true })
    expect(await vault.read('Day.md')).toBe(REST.replace('# Day', '# Day\n\nTheirs'))
  })

  it('writes nothing when the text may not be taken out any more', async () => {
    const vault = await open({ 'Day.md': SOURCE, 'Plan.md': '# Plan\n' })
    vault.accessOf = (path) => (path === 'Day.md' ? 'read' : 'write')
    expect(await extract()).toEqual({ done: false, message: 'Nothing was moved. You can read "Day" but not change it.', again: true })
    expect(await vault.read('Plan.md')).toBe('# Plan\n')
  })

  it('leaves both notes as they are when the text is not to be found', async () => {
    const vault = await open({ 'Day.md': SOURCE, 'Plan.md': '# Plan\n' })
    const moved = { done: false, message: 'The note changed meanwhile. Select the text again.', again: false }
    expect(await extract({ text: 'Gone' })).toEqual(moved)
    // Changed elsewhere, and this window has not heard of it: seen only once the other note is written.
    await vault.write('Day.md', 'Theirs')
    expect(await extract()).toEqual(moved)
    expect(await vault.read('Plan.md')).toBe('# Plan\n')
    expect(await vault.read('Day.md')).toBe('Theirs')
    expect(await extract({ target: { title: 'New' } })).toEqual(moved)
    expect(await vault.exists('New.md')).toBe(false)
  })

  it('takes nothing out while the other note cannot be written', async () => {
    const vault = await open({ 'Day.md': SOURCE, 'Plan.md': '# Plan\n' })
    const paths = failing(vault).add('Plan.md').add('New.md')
    for (const target of [{ path: 'Plan.md' }, { title: 'New' }]) {
      const progress: Progress = {}
      paths.add('Plan.md').add('New.md')
      expect(await extract({ target }, progress)).toMatchObject({ done: false, again: true, message: expect.stringContaining('The text is still in "Day".') })
      expect(await vault.read('Day.md')).toContain(PART)
      paths.clear()
      expect(await extract({ target }, progress)).toEqual({ done: true })
      await vault.write('Day.md', SOURCE)
      await store().reloadVault?.()
      store().setNoteContent('Day.md', SOURCE)
      await store().saveNote('Day.md')
    }
    expect((await vault.read('Plan.md')).match(/## Part/g)).toHaveLength(1)
    expect((await vault.read('New.md')).match(/## Part/g)).toHaveLength(1)
  })

  it('says that the text is in both when it could not be taken out, and does that later', async () => {
    const vault = await open({ 'Day.md': SOURCE, 'Plan.md': '# Plan\n' })
    const paths = failing(vault).add('Day.md')
    const progress: Progress = {}
    expect(await extract({}, progress)).toMatchObject({ message: 'The text is in "Plan" now, and still in "Day", which could not be changed.', again: true })
    paths.clear()
    expect(await extract({}, progress)).toEqual({ done: true })
    expect((await vault.read('Plan.md')).match(/## Part/g)).toHaveLength(1)
    expect(await vault.read('Day.md')).toBe(REST)
  })
})
