/** What the brain is told: from the store, the history and the suggestions, and nothing else. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { groupsOf, said, saidOfMany } from '../../core/brain/words'
import { loadVaultList, saveVaultList } from '../../core/vaultLists'
import { useAppStore } from '../../state/store'
import type { NotePath } from '../../types'
import { putFolder } from './folders'
import { choicesOf, helpIsNew, helpWasSeen, inputOf, linesOf, startFeed } from './useBrain'
import type { Feed } from './useBrain'
import { ANNA, CLAUDE, CODEX, ME, TestVault, testScene } from './testVault'

const reach = vi.hoisted(() => ({ since: null as number | null, tell: () => {} }))
vi.mock('../../core/vault/remoteVault', async (real) => ({
  ...(await real<object>()),
  serverSays: () => ({ features: [], you: { kind: 'person', id: 'person:owner', name: 'User' } }),
  awaySince: () => reach.since,
  watchReach: (_: unknown, tell: () => void) => ((reach.tell = tell), () => {}),
}))
/** The places are somebody else's: here only which notes are asked for. */
const asked = vi.hoisted(() => ({ paths: [] as string[][], moved: [] as string[], fails: false, stopped: 0, index: 0 }))
vi.mock('./maker', () => ({
  startMaker: () => ({
    brain: async ({ paths, moved }: { paths: string[]; moved: { key: string; at: number[] }[] }) => {
      if (asked.fails) throw new Error('no room')
      asked.paths.push(paths)
      asked.moved.push(moved.map(({ key, at }) => `${key} at ${at.join()}`).join('; '))
      return { paths, regions: [{ key: '/memory' }] }
    },
    stop: () => void (asked.stopped += 1),
  }),
}))
/** How often an index is asked for that the store has not made by itself. */
vi.mock('../../state/store', async (real) => {
  const all = await real<{ indexNow(): unknown }>()
  return { ...all, indexNow: () => ((asked.index += 1), all.indexNow()) }
})

const PRISTINE = useAppStore.getState()
const store = () => useAppStore.getState()
const NOON = new Date(2026, 4, 12, 12).getTime()
const SEED = {
  'Home.md': '# Home\n\n[[Plan]]\n',
  'Work/Plan.md': '# Plan\n',
  'Work/Budget.md': '# Budget\n',
  'Memory/Tasks/Sort.md': '---\ntype: task\nstatus: todo\n---\n# Sort\n',
}

let vault: TestVault
let feed: Feed
let scene: ReturnType<typeof testScene>

async function open(options?: { hasHistory?: boolean }, seed: Record<NotePath, string> = SEED): Promise<void> {
  vault = new TestVault(seed, options)
  await store().openVault(vault.adapter)
}
async function start(): Promise<void> {
  feed = startFeed(store().adapter!)
  scene = testScene()
  feed.attach(scene)
  await vi.advanceTimersByTimeAsync(0)
}
const lit = (): string[] => scene.lit.map(said)
const listed = (): string[] => feed.facts().lately.map(said)
const hide = (hidden: boolean): void => {
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue(hidden ? 'hidden' : 'visible')
  document.dispatchEvent(new Event('visibilitychange'))
}

beforeEach(() => {
  localStorage.clear()
  vi.useFakeTimers({ now: NOON })
  useAppStore.setState(PRISTINE, true)
  Object.assign(reach, { since: null })
  Object.assign(asked, { paths: [], moved: [], fails: false, stopped: 0, index: 0 })
})
afterEach(() => {
  feed?.stop()
  vi.restoreAllMocks()
  vi.useRealTimers()
})

describe('what somebody else does', () => {
  it('is lit once for each entry of the history, with who it was, and listed in the same words', async () => {
    await open()
    await start()
    await vault.write(CLAUDE, 'Work/Plan.md', '# Plan\n\nMore.\n')
    await vault.write(ANNA, 'Work/Budget.md', '# Budget\n\n900\n')
    await vi.advanceTimersByTimeAsync(5_000)
    expect(lit()).toEqual(['Claude Code changed "Plan".', 'Anna changed "Budget".'])
    expect(listed()).toEqual([...lit()].reverse())
  })

  it('waits for a note that is not here yet, and says nothing of one that never comes', async () => {
    await open()
    await start()
    vault.entry(CLAUDE, 'create', 'Work/New.md')
    vault.entry(CLAUDE, 'edit', 'Hidden/Wages.md')
    await vi.advanceTimersByTimeAsync(2_000)
    expect(lit()).toEqual([])
    await vault.adapter.write('Work/New.md', '# New\n')
    await store().applyVaultChange({ type: 'upsert', path: 'Work/New.md' })
    await vi.advanceTimersByTimeAsync(20_000)
    expect(lit()).toEqual(['Claude Code created "New".'])
    expect(JSON.stringify(feed.facts())).not.toContain('Hidden')
  })

  it('has the links it made said with its name, also for a new note', async () => {
    await open()
    await start()
    await vault.write(CLAUDE, 'Work/New.md', '# New\n\n[[Budget]] and [[Budget]]\n')
    await vi.advanceTimersByTimeAsync(5_000)
    expect(lit()).toEqual(['Claude Code created "New".', 'Claude Code linked "New" to "Budget".'])
  })

  it('says what became of a task, with whoever has it', async () => {
    await open()
    await start()
    const task = (more: string): string => `---\ntype: task\nstatus: ${more}\n---\n# Sort\n`
    await vault.write(CLAUDE, 'Memory/Tasks/Sort.md', task('doing\nclaimed_by: Claude Code\nclaimed_until: 2026-05-12T20:00:00Z'))
    await vi.advanceTimersByTimeAsync(5_000)
    expect(lit()).toContain('Claude Code took the task "Sort".')
    await vault.write(CLAUDE, 'Memory/Tasks/Sort.md', task('done'))
    await vi.advanceTimersByTimeAsync(5_000)
    expect(lit().filter((one) => /finished/.test(one))).toHaveLength(1)
  })

  it('takes a task with the name of whoever did it, whatever name is written into it', async () => {
    await open()
    await start()
    const tasks = (): string[] => lit().filter((one) => /took|finished/.test(one))
    const task = (more: string): string => `---\ntype: task\nstatus: ${more}\n---\n# Sort\n`
    // An AI writes the name of the reader.
    await vault.write(CLAUDE, 'Memory/Tasks/Sort.md', task('doing\nclaimed_by: User'))
    await vi.advanceTimersByTimeAsync(5_000)
    expect(tasks()).toEqual(['Claude Code took the task "Sort".'])
    // Somebody else ticks off what an app had.
    await vault.write(ANNA, 'Memory/Tasks/Sort.md', task('done\nclaimed_by: User'))
    await vi.advanceTimersByTimeAsync(5_000)
    expect(tasks()).toEqual(['Claude Code took the task "Sort".', 'Anna finished the task "Sort".'])
    // Somebody gives it to the reader, who has not taken it.
    await vault.write(ANNA, 'Memory/Tasks/Sort.md', task('todo'))
    await vault.write(ANNA, 'Memory/Tasks/Sort.md', task('doing\nclaimed_by: User'))
    await vi.advanceTimersByTimeAsync(5_000)
    expect(tasks()).toHaveLength(2)
    expect(lit().filter((one) => /You/.test(one))).toEqual([])
    // And to an app, which has it then.
    await vault.write(ANNA, 'Memory/Tasks/Sort.md', task('doing\nclaimed_by: Codex'))
    await vi.advanceTimersByTimeAsync(5_000)
    expect(tasks().at(-1)).toBe('Codex took the task "Sort".')
  })

  it('takes a task for the reader only when the reader did it here', async () => {
    await open({ hasHistory: false })
    await start()
    const task = (more: string): string => `---\ntype: task\nstatus: ${more}\n---\n# Sort\n`
    store().setNoteContent('Memory/Tasks/Sort.md', task('doing\nclaimed_by: User'))
    await vi.advanceTimersByTimeAsync(5_000)
    expect(lit()).toContain('You took the task "Sort".')
    store().setNoteContent('Memory/Tasks/Sort.md', task('doing\nclaimed_by: Codex'))
    await vi.advanceTimersByTimeAsync(5_000)
    expect(lit()).toContain('Codex took the task "Sort".')
    store().setNoteContent('Memory/Tasks/Sort.md', task('done\nclaimed_by: Codex'))
    await vi.advanceTimersByTimeAsync(5_000)
    expect(lit()).toContain('You finished the task "Sort".')
  })

  it('is said of a note that was deleted, though it is gone', async () => {
    await open()
    await start()
    await vault.remove(CLAUDE, 'Work/Budget.md')
    await vi.advanceTimersByTimeAsync(5_000)
    expect(lit()).toEqual(['Claude Code deleted "Budget".'])
    expect(asked.paths.at(-1)).not.toContain('Work/Budget.md')
  })

  it('is theirs however long the note is on its way', async () => {
    await open()
    await start()
    const { read } = vault.adapter
    vi.spyOn(store().adapter!, 'read').mockImplementation(async (path) => {
      await new Promise((done) => setTimeout(done, 40_000))
      return read(path)
    })
    await vault.write(CLAUDE, 'Work/New.md', '# New\n\n[[Budget]]\n')
    await vi.advanceTimersByTimeAsync(39_000)
    expect(lit()).toEqual([])
    await vi.advanceTimersByTimeAsync(10_000)
    expect(lit()).toEqual(['Claude Code created "New".', 'Claude Code linked "New" to "Budget".'])
  })

  it('takes a task for the reader also when only the history says that it was them', async () => {
    await open()
    await start()
    const task = (more: string): string => `---\ntype: task\nstatus: ${more}\n---\n# Sort\n`
    // As from the board of tasks, or from another of their windows.
    await vault.write(ME, 'Memory/Tasks/Sort.md', task('doing\nclaimed_by: User'))
    await vi.advanceTimersByTimeAsync(5_000)
    expect(lit()).toContain('You took the task "Sort".')
    // One that they give to somebody else is not theirs.
    await vault.write(ME, 'Memory/Tasks/Sort.md', task('doing\nclaimed_by: Codex'))
    await vi.advanceTimersByTimeAsync(5_000)
    expect(lit()).toContain('Codex took the task "Sort".')
  })

  /** The first note that is read takes so long to come, the second so long, and the others no time. */
  const slow = (...takes: number[]): void => {
    const { read } = vault.adapter
    vi.spyOn(store().adapter!, 'read').mockImplementation(async (path) => {
      const text = await read(path)
      const long = takes.shift()
      if (long !== undefined) await new Promise((done) => setTimeout(done, long))
      return text
    })
  }

  for (const [first, second] of [[100, 100], [100, 600], [300, 900], [600, 600], [50, 1_500]] as const) {
    it(`is theirs when it is one change right after the other, and the notes take ${first} and ${second} ms to come`, async () => {
      await open()
      await start()
      slow(first, second)
      await vault.write(CLAUDE, 'Work/Plan.md', '# Plan\n\n[[Home]]\n')
      await vi.advanceTimersByTimeAsync(30)
      await vault.write(CLAUDE, 'Work/Plan.md', '# Plan\n\n[[Budget]]\n')
      await vi.advanceTimersByTimeAsync(20_000)
      expect(feed.facts().lately.map(({ who }) => who?.name)).toEqual(feed.facts().lately.map(() => 'Claude Code'))
      expect(listed()).toContain('Claude Code linked "Plan" to "Budget".')
    })
  }

  it('without a history is nobody’s however often, and what the reader does to the same note next is theirs', async () => {
    await open({ hasHistory: false })
    await start()
    slow(300, 900)
    await vault.write(CLAUDE, 'Work/Plan.md', '# Plan\n\n[[Home]]\n')
    await vi.advanceTimersByTimeAsync(30)
    await vault.write(CLAUDE, 'Work/Plan.md', '# Plan\n\n[[Budget]]\n')
    await vi.advanceTimersByTimeAsync(2_000)
    expect(scene.lit.map(({ who }) => who?.name ?? null)).toEqual([null, null, null])
    await vi.advanceTimersByTimeAsync(61_000)
    await store().changeNote('Work/Plan.md', (text) => `${text}Mine.\n`)
    await vi.advanceTimersByTimeAsync(1_000)
    expect(scene.lit.map(({ who }) => who?.name ?? null)).toEqual([null, null, null, 'You'])
  })

  it('and how many of them at once is said as it is, however many', async () => {
    const paths = Array.from({ length: 300 }, (_, place) => `Many/${place}.md`)
    const opening = open({}, { ...SEED, ...Object.fromEntries(paths.map((path) => [path, '# Many\n'])) })
    await vi.advanceTimersByTimeAsync(1_000)
    await opening
    await start()
    await vault.write(ANNA, 'Work/Budget.md', '# Budget\n\n900\n')
    await vi.advanceTimersByTimeAsync(5_000)
    for (const path of paths) vault.entry(CLAUDE, 'edit', path)
    await vi.advanceTimersByTimeAsync(1_000)
    const lines = groupsOf(feed.facts().lately).map((group) => saidOfMany([...group].reverse()))
    // The first forty have a line each, and the oldest line is still there.
    expect(lines[0]).toBe('Claude Code changed 260 notes.')
    expect(lines.at(-1)).toBe('Anna changed "Budget".')
    expect(lines).toHaveLength(42)
  })

  it('and no more than a hundred lines are kept, and it is known how many are left out', async () => {
    await open()
    await start()
    for (let time = 0; time < 130; time += 1) {
      vault.entry(CLAUDE, 'edit', 'Work/Plan.md')
      await vi.advanceTimersByTimeAsync(5_000)
    }
    expect(feed.facts().lately).toHaveLength(100)
    expect(feed.facts().left).toBe(30)
  })

  it('and many one after the other are one line as well, however slowly they come', async () => {
    const paths = Array.from({ length: 214 }, (_, place) => `Many/${place}.md`)
    const opening = open({}, { ...SEED, ...Object.fromEntries(paths.map((path) => [path, '# Many\n'])) })
    await vi.advanceTimersByTimeAsync(1_000)
    await opening
    await start()
    vault.entry(ANNA, 'edit', 'Home.md')
    for (const path of paths) {
      vault.entry(CLAUDE, 'edit', path)
      await vi.advanceTimersByTimeAsync(8_000)
    }
    vault.entry(CODEX, 'edit', 'Home.md')
    await vi.advanceTimersByTimeAsync(1_000)
    const { lately, left } = feed.facts()
    expect(linesOf(lately).map((line) => saidOfMany([...line].reverse()))).toEqual(['Codex CLI changed "Home".', 'Claude Code changed 214 notes.', 'Anna changed "Home".'])
    expect(left).toBe(0)
  })

  it('and only a few have a line each, and so have those with a pause between them', () => {
    const who = { key: 'ai:claude-code', kind: 'ai', name: 'Claude Code' } as const
    const run = (many: number, gap: number, from = 0) => Array.from({ length: many }, (_, place) => ({ word: 'changed' as const, who, note: `${from + place}.md`, at: NOON - (from + place) * gap }))
    expect(linesOf(run(10, 1_000))).toHaveLength(10)
    expect(linesOf(run(11, 1_000))).toHaveLength(1)
    expect(linesOf(run(11, 60_000))).toHaveLength(11)
    // The links that came with them are the same change.
    expect(linesOf(run(11, 1_000).flatMap((one) => [{ ...one, word: 'link' as const, to: 'Home.md' }, one]))).toHaveLength(1)
    // Another app in between, or another kind of thing.
    expect(linesOf([...run(6, 1_000), { ...run(1, 1_000)[0]!, who: null }, ...run(6, 1_000, 6)])).toHaveLength(13)
    expect(linesOf([...run(6, 1_000), { ...run(1, 1_000)[0]!, word: 'took' }, ...run(6, 1_000, 6)])).toHaveLength(13)
  })
})

describe('a suggestion', () => {
  it('is lit when it is known who made it, and has a ring for as long as it waits', async () => {
    await open()
    await start()
    const proposal = vault.suggest(CLAUDE, 'Work/Plan.md')
    await vi.advanceTimersByTimeAsync(400)
    expect(lit()).toEqual([])
    feed.setWaiting([proposal])
    expect(lit()).toEqual(['Claude Code suggested a change to "Plan".'])
    expect(scene.rings).toEqual(['Work/Plan.md suggested Claude Code'])
    // A new picture has them from the start.
    scene = testScene()
    feed.attach(scene)
    expect(scene.rings).toEqual(['Work/Plan.md suggested Claude Code'])
    expect(scene.lit).toEqual([])
    feed.setWaiting([])
    expect(scene.rings).toEqual([])
  })

  it('is told without a name when nobody says who it was', async () => {
    await open()
    await start()
    vault.suggest(CLAUDE, 'Work/Plan.md')
    await vi.advanceTimersByTimeAsync(3_100)
    expect(lit()).toHaveLength(1)
    expect(lit()[0]).not.toMatch(/Claude/)
  })

  it('has its name in the list as soon as that is known, and is not lit again', async () => {
    await open()
    await start()
    const proposal = vault.suggest(CLAUDE, 'Work/Plan.md')
    await vi.advanceTimersByTimeAsync(10_000)
    feed.setWaiting([proposal])
    await vi.advanceTimersByTimeAsync(1_000)
    expect(listed()).toEqual(['Claude Code suggested a change to "Plan".'])
    expect(lit()).toHaveLength(1)
    // The light that burns already is told as well.
    expect(scene.asked).toContain('Work/Plan.md was Claude Code')
  })

  it('has it in what was missed as well', async () => {
    await open()
    await start()
    hide(true)
    const proposal = vault.suggest(CLAUDE, 'Work/Plan.md')
    await vi.advanceTimersByTimeAsync(10_000)
    feed.setWaiting([proposal])
    hide(false)
    feed.playMissed()
    await vi.advanceTimersByTimeAsync(1_000)
    expect(lit()).toEqual(['Claude Code suggested a change to "Plan".'])
  })

  it('that a message at the edge of the page has just said is not read out a second time', async () => {
    await open()
    await start()
    const told = async (path: NotePath, message: string | null): Promise<string> => {
      const proposal = vault.suggest(CLAUDE, path)
      if (message !== null) store().pushToast(message, 'info')
      feed.setWaiting([proposal])
      await vi.advanceTimersByTimeAsync(20_000)
      return feed.facts().spoken
    }
    expect(await told('Work/Plan.md', 'Claude Code suggested a change to "Plan".')).toBe('')
    expect(await told('Work/Budget.md', 'Claude Code suggested 3 changes.')).toBe('')
    expect(await told('Home.md', null)).toBe('Claude Code suggested a change to "Home".')
  })
})

describe('what is hidden from the reader while the tab is open', () => {
  const secret = ['Work/Plan.md', 'Work/Budget.md']
  const named = (): string[] => JSON.stringify([feed.facts(), scene.rings]).match(/Plan|Budget/g) ?? []
  /** All that a screen reader was told since. */
  const spoken = (): string[] => {
    const all: string[] = []
    let last = feed.facts().spoken
    feed.subscribe(() => {
      if (feed.facts().spoken !== last && (last = feed.facts().spoken) !== '') all.push(last)
    })
    return all
  }

  it('is named nowhere any more: not in what happened, not in today, and not in what was said', async () => {
    await open()
    vault.entry(ANNA, 'edit', 'Work/Budget.md', { time: NOON - 3_600_000, quiet: true })
    vault.entry(ANNA, 'edit', 'Home.md', { time: NOON - 1_800_000, quiet: true })
    await start()
    await vault.write(CLAUDE, 'Work/Plan.md', '# Plan\n\nMore.\n')
    await vi.advanceTimersByTimeAsync(5_000)
    expect(feed.facts().spoken).toBe('Claude Code changed "Plan".')
    await vault.hide(secret)
    await vi.advanceTimersByTimeAsync(5_000)
    expect(named()).toEqual([])
    expect(feed.facts().earlier.map(said)).toEqual(['Anna changed "Home".'])
  })

  it('is not said afterwards, though it had happened just before', async () => {
    await open()
    await start()
    await vault.write(ANNA, 'Home.md', '# Home\n')
    await vi.advanceTimersByTimeAsync(1_000)
    await vault.write(CLAUDE, 'Work/Plan.md', '# Plan\n\nMore.\n')
    const proposal = vault.suggest(CODEX, 'Work/Budget.md')
    await vi.advanceTimersByTimeAsync(500)
    feed.setWaiting([proposal])
    await vi.advanceTimersByTimeAsync(500)
    const heard = spoken()
    await vault.hide(secret)
    feed.setWaiting([])
    await vi.advanceTimersByTimeAsync(30_000)
    expect(heard).toEqual([])
    expect(named()).toEqual([])
    expect(listed()).toEqual(['Anna changed "Home".'])
  })

  it('is named nowhere either when it is one note that was moved out of sight, without new rules', async () => {
    await open()
    await start()
    await vault.write(CLAUDE, 'Work/Plan.md', '# Plan\n\n[[Budget]]\n')
    await vi.advanceTimersByTimeAsync(5_000)
    expect(listed()).toEqual(['Claude Code linked "Plan" to "Budget".', 'Claude Code changed "Plan".'])
    await vault.hide(['Work/Budget.md'], { rules: false })
    await vi.advanceTimersByTimeAsync(5_000)
    expect(listed()).toEqual(['Claude Code changed "Plan".'])
  })

  it('without a history is not taken for deleted when the rules are others now', async () => {
    await open({ hasHistory: false })
    await start()
    await vault.write(CLAUDE, 'Work/Plan.md', '# Plan\n\nMore.\n')
    await vi.advanceTimersByTimeAsync(5_000)
    useAppStore.setState({ accessEpoch: store().accessEpoch + 1 })
    await vault.hide(secret)
    await vi.advanceTimersByTimeAsync(10_000)
    expect(named()).toEqual([])
    expect(lit()).toEqual(['"Plan" was changed.'])
    await vault.remove(null, 'Home.md')
    await vi.advanceTimersByTimeAsync(1_000)
    expect(listed()).toEqual(['"Home" was deleted.'])
  })

  it('is not offered as missed, and what is played of it ends', async () => {
    await open()
    await start()
    hide(true)
    await vault.write(CLAUDE, 'Work/Plan.md', '# Plan\n\nMore.\n')
    await vault.write(CLAUDE, 'Home.md', '# Home\n')
    await vi.advanceTimersByTimeAsync(1_000)
    expect(feed.facts().missed).toBe(2)
    await vault.hide(secret)
    await vi.advanceTimersByTimeAsync(5_000)
    hide(false)
    expect(feed.facts().missed).toBe(1)
    feed.playMissed()
    expect(feed.facts().line).toMatch(/changed "Home"/)
    await vault.hide(['Home.md'])
    await vi.advanceTimersByTimeAsync(400)
    expect(feed.facts().line).toBeNull()
  })

  it('a note that was deleted is still told of, also when the connection was away since', async () => {
    await open()
    await start()
    await vault.write(CLAUDE, 'Work/Plan.md', '# Plan\n\nMore.\n')
    await vi.advanceTimersByTimeAsync(5_000)
    await vault.remove(CLAUDE, 'Work/Plan.md')
    await vi.advanceTimersByTimeAsync(5_000)
    const lines = ['Claude Code deleted "Plan".', 'Claude Code changed "Plan".']
    expect(listed()).toEqual(lines)
    vault.back()
    await vi.advanceTimersByTimeAsync(5_000)
    expect(listed()).toEqual(lines)
    // And one whose end the history hears of later, as when it was done outside SpaceLink.
    await vault.write(CLAUDE, 'Work/Budget.md', '# Budget\n\n900\n')
    await vi.advanceTimersByTimeAsync(5_000)
    await vault.remove(null, 'Work/Budget.md')
    await vi.advanceTimersByTimeAsync(5_000)
    vault.entry(ANNA, 'remove', 'Work/Budget.md')
    await vi.advanceTimersByTimeAsync(5_000)
    expect(listed()).toEqual(['Anna deleted "Budget".', 'Claude Code changed "Budget".', ...lines])
  })
})

describe('what the reader does', () => {
  it('without a history is lit at once as theirs, and once while they go on writing', async () => {
    await open({ hasHistory: false })
    await start()
    expect(feed.facts().past).toBe('none')
    for (const text of ['a', 'ab', 'abc']) {
      store().setNoteContent('Work/Plan.md', `# Plan\n\n${text}\n`)
      await vi.advanceTimersByTimeAsync(1_000)
    }
    expect(lit()).toEqual(['You changed "Plan".'])
    await vi.advanceTimersByTimeAsync(61_000)
    store().setNoteContent('Work/Plan.md', '# Plan\n\nlater\n')
    await vi.advanceTimersByTimeAsync(1_000)
    expect(lit()).toEqual(['You changed "Plan".', 'You changed "Plan".'])
  })

  it('without a history a new name is one happening, and not one note gone and another come', async () => {
    await open({ hasHistory: false })
    await start()
    await store().renameNote('Work/Plan.md', 'Work/Idea.md')
    await vi.advanceTimersByTimeAsync(1_000)
    expect(lit().filter((one) => /renamed/.test(one))).toEqual(['You renamed "Plan" to "Idea".'])
    expect(lit().filter((one) => /created|deleted/.test(one))).toEqual([])
  })

  it('with the server away is lit at once, and not again when the server has it', async () => {
    await open()
    await start()
    reach.since = NOON
    reach.tell()
    // Not said yet: most of them are over in a moment.
    await vi.advanceTimersByTimeAsync(2_900)
    expect(feed.facts().away).toBeNull()
    await vi.advanceTimersByTimeAsync(200)
    expect(feed.facts().away).toBe(NOON)
    store().setNoteContent('Work/Plan.md', '# Plan\n\non the train\n')
    await vi.advanceTimersByTimeAsync(1_000)
    expect(lit()).toEqual(['You changed "Plan".'])
    reach.since = null
    reach.tell()
    expect(feed.facts().away).toBeNull()
    vault.entry(ME, 'edit', 'Work/Plan.md')
    await vi.advanceTimersByTimeAsync(1_000)
    expect(lit()).toHaveLength(1)
  })
})

describe('what is typed', () => {
  for (const pause of [80, 200]) {
    it(`gets its links in the first pause, and no index of its own before that, with ${pause} ms from key to key`, async () => {
      await open({ hasHistory: false })
      await start()
      const before = asked.index
      const typed = ' and see [[Budget]]'
      for (let end = 1; end <= typed.length; end += 1) {
        store().setNoteContent('Work/Plan.md', `# Plan${typed.slice(0, end)}`)
        await vi.advanceTimersByTimeAsync(pause)
      }
      await vi.advanceTimersByTimeAsync(1_000)
      expect(asked.index).toBe(before)
      expect(lit()).toEqual(['You changed "Plan".', 'You linked "Plan" to "Budget".'])
    })
  }

  it('while many notes arrive from elsewhere is still told of, and so are their links', async () => {
    await open({ hasHistory: false })
    await start()
    // The first has its index at once. That of the others is made for all that have come.
    for (let place = 0; place < 4; place += 1) {
      await vault.write(CLAUDE, `Work/Note ${place}.md`, '# Note\n\n[[Home]]\n')
      await vi.advanceTimersByTimeAsync(60)
    }
    store().setNoteContent('Work/Plan.md', '# Plan\n\n[[Budget]]\n')
    await vi.advanceTimersByTimeAsync(5_000)
    expect(lit().filter((one) => /linked/.test(one)).sort()).toEqual([
      '"Note 0" was linked to "Home".',
      '"Note 1" was linked to "Home".',
      '"Note 2" was linked to "Home".',
      '"Note 3" was linked to "Home".',
      'You linked "Plan" to "Budget".',
    ])
  })
})

describe('the clock that is put back', () => {
  const back = (): unknown => vi.setSystemTime(Date.now() - 3_600_000)

  it('right after the connection came back leaves out no light', async () => {
    await open()
    await start()
    vault.back()
    await vi.advanceTimersByTimeAsync(1_000)
    back()
    await vi.advanceTimersByTimeAsync(20_000)
    await vault.write(CLAUDE, 'Work/Plan.md', '# Plan\n\n[[Budget]]\n')
    await vi.advanceTimersByTimeAsync(5_000)
    expect(lit()).toEqual(['Claude Code changed "Plan".', 'Claude Code linked "Plan" to "Budget".'])
  })

  it('keeps nobody waiting: not for a sentence, not for whoever made a suggestion, and not for the word that the server is away', async () => {
    await open()
    await start()
    await vault.write(CLAUDE, 'Work/Plan.md', '# Plan\n\nMore.\n')
    vault.suggest(CLAUDE, 'Home.md')
    await vi.advanceTimersByTimeAsync(1_000)
    expect(feed.facts().spoken).toBe('Claude Code changed "Plan".')
    reach.since = Date.now()
    back()
    reach.tell()
    await vault.write(ANNA, 'Work/Budget.md', '# Budget\n\n900\n')
    await vi.advanceTimersByTimeAsync(3_100)
    expect(lit()).toContain('A change to "Home" was suggested.')
    expect(feed.facts().away).toBe(NOON + 1_000)
    await vi.advanceTimersByTimeAsync(10_000)
    expect(feed.facts().spoken).toMatch(/Anna/)
  })
})

describe('when it is over', () => {
  it('nothing goes on: no timer, no listener and no worker', async () => {
    await open()
    await start()
    const before = vault.listeners
    // As much as can be waiting: a sentence, a name, a look, new places, and what is played.
    vault.suggest(CLAUDE, 'Home.md')
    vault.entry(CLAUDE, 'edit', 'Work/None.md')
    await vault.write(CLAUDE, 'Work/New.md', '# New\n')
    reach.since = NOON
    reach.tell()
    await vi.advanceTimersByTimeAsync(300)
    await vault.remove(null, 'Work/Budget.md')
    vault.entry(CLAUDE, 'edit', 'Home.md')
    await vi.advanceTimersByTimeAsync(300)
    await vault.write(CLAUDE, 'Work/New.md', '# Newer\n')
    feed.play()
    feed.stop()
    expect(before).toBeGreaterThan(0)
    expect(vault.listeners).toBe(0)
    expect(asked.stopped).toBe(1)
    const facts = feed.facts()
    const asks = asked.paths.length
    await vi.advanceTimersByTimeAsync(60_000)
    expect(vi.getTimerCount()).toBe(0)
    expect(feed.facts()).toBe(facts)
    expect(asked.paths).toHaveLength(asks)
  })
})

describe('nothing is made up', () => {
  it('no light, no word and no new places while nothing happens', async () => {
    await open()
    await start()
    const before = feed.facts()
    await vi.advanceTimersByTimeAsync(10 * 60_000)
    expect(scene.lit).toEqual([])
    expect(feed.facts()).toEqual(before)
    expect(asked.paths).toHaveLength(1)
  })

  it('what was missed while the connection was away goes into the list, and lights nothing', async () => {
    await open()
    await start()
    await vault.adapter.write('Work/Budget.md', '# Budget\n\n[[Plan]]\n')
    vault.entry(CLAUDE, 'edit', 'Work/Budget.md', { quiet: true })
    vault.back()
    await store().applyVaultChange({ type: 'upsert', path: 'Work/Budget.md' })
    await vi.advanceTimersByTimeAsync(4_000)
    expect(lit()).toEqual([])
    expect(feed.facts().earlier.map(said)).toEqual(['Claude Code changed "Budget".'])
    // And what comes after that is lit again.
    await vi.advanceTimersByTimeAsync(4_000)
    await vault.write(CODEX, 'Work/Plan.md', '# Plan\n\nAgain.\n')
    await vi.advanceTimersByTimeAsync(1_000)
    expect(lit()).toEqual(['Codex CLI changed "Plan".'])
  })
})

describe('a vault that is read anew', () => {
  it('lights nothing of what is different in it', async () => {
    await open({ hasHistory: false })
    await start()
    await vault.adapter.write('Work/Plan.md', '# Plan\n\n[[Home]]\n')
    await vault.adapter.write('Work/New.md', '# New\n')
    await store().reloadVault()
    await vi.advanceTimersByTimeAsync(5_000)
    expect(store().notes.has('Work/New.md')).toBe(true)
    expect(feed.facts().lately).toEqual([])
    // And what comes after that is lit again.
    await vault.write(CODEX, 'Work/New.md', '# New\n\nAgain.\n')
    await vi.advanceTimersByTimeAsync(1_000)
    expect(lit()).toEqual(['"New" was changed.'])
  })
})

describe('the places', () => {
  it('are made anew for a note or a link that came, not for words, and not for each of many', async () => {
    await open()
    await start()
    await vault.write(CLAUDE, 'Work/Plan.md', '# Plan\n\nWords.\n')
    await vi.advanceTimersByTimeAsync(10_000)
    expect(asked.paths).toHaveLength(1)
    for (let i = 0; i < 5; i += 1) {
      await vault.write(CLAUDE, `Work/Note ${i}.md`, '# Note\n')
      await vi.advanceTimersByTimeAsync(300)
    }
    await vi.advanceTimersByTimeAsync(10_000)
    expect(asked.paths).toHaveLength(2)
    expect(scene.asked).toEqual(['brain of 4', 'brain of 9'])
  })

  it('are made anew every ten seconds at least while there is no end of notes', async () => {
    await open()
    await start()
    for (let i = 0; i < 14; i += 1) {
      await vault.write(CLAUDE, `Work/Note ${i}.md`, '# Note\n')
      await vi.advanceTimersByTimeAsync(1_000)
    }
    expect(asked.paths).toHaveLength(2)
  })

  it('that cannot be made are said to be so, and what happens is still listed', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    asked.fails = true
    await open()
    await start()
    expect(feed.facts().broken).toBe(true)
    await vault.write(CLAUDE, 'Work/Plan.md', '# Plan\n\nMore.\n')
    await vi.advanceTimersByTimeAsync(1_000)
    expect(listed()).toEqual(['Claude Code changed "Plan".'])
    // Once they can be made they are shown, and nothing says any more that they cannot.
    asked.fails = false
    await vault.write(CLAUDE, 'Work/New.md', '# New\n')
    await vi.advanceTimersByTimeAsync(15_000)
    expect(feed.facts()).toMatchObject({ broken: false, brain: { paths: expect.arrayContaining(['Work/New.md']) } })
  })

  it('have each link as two places, without those to nowhere and to themselves', async () => {
    await open({}, { 'A.md': '[[B]] [[Nowhere]] [[A]]', 'B.md': '[[A]]' })
    const { paths, links } = inputOf(store().notes, store().index)
    expect(paths).toEqual(['A.md', 'B.md'])
    expect([...links]).toEqual([0, 1, 1, 0])
  })
})

describe('a folder that somebody moved', () => {
  it('has the next network at once, is there again the next time, and nothing is written into the vault', async () => {
    await open()
    await start()
    const write = vi.spyOn(store().adapter!, 'write')
    expect(feed.facts().moved).toBe(false)
    scene.onMoved('Work', [1, 2, 0])
    scene.onMoved('/memory', [0, 0.5, 0])
    await vi.advanceTimersByTimeAsync(0)
    expect(asked.moved).toEqual(['', 'Work at 1,2,0', 'Work at 1,2,0; /memory at 0,0.5,0'])
    expect(feed.facts().moved).toBe(true)
    await vi.advanceTimersByTimeAsync(20_000)
    expect(asked.moved).toHaveLength(3)
    expect(write).not.toHaveBeenCalled()
    feed.stop()
    await start()
    expect(asked.moved.at(-1)).toBe('Work at 1,2,0; /memory at 0,0.5,0')
    expect(feed.facts().moved).toBe(true)
  })

  it('goes back by itself, or with all others, also when it had been moved only a moment before', async () => {
    await open()
    await start()
    scene.onMoved('Work', [1, 2, 0])
    scene.onMoved('/memory', [0, 0.5, 0])
    scene.onMoved('Work', null)
    await vi.advanceTimersByTimeAsync(0)
    expect(asked.moved.at(-1)).toBe('/memory at 0,0.5,0')
    const before = scene.asked.length
    feed.freeFolders()
    await vi.advanceTimersByTimeAsync(0)
    expect(asked.moved.at(-1)).toBe('')
    // The picture hears first that it is to wait for nothing.
    expect(scene.asked.slice(before)).toEqual(['free', 'brain of 4'])
    expect(feed.facts().moved).toBe(false)
    // One that is asked back though it never went is put at its place all the same.
    scene.onMoved('Work', null)
    await vi.advanceTimersByTimeAsync(0)
    expect(scene.asked.slice(before)).toEqual(['free', 'brain of 4', 'brain of 4'])
  })

  it('in another window, or in another picture in this one, stands there as well', async () => {
    await open()
    await start()
    const names = store().listsOf
    putFolder(names, 'Work', [1, 2, 0], () => true)
    await vi.advanceTimersByTimeAsync(0)
    expect(asked.moved.at(-1)).toBe('Work at 1,2,0')
    expect(feed.facts().moved).toBe(true)
    saveVaultList('brainFolders', names, [])
    window.dispatchEvent(new StorageEvent('storage', { key: 'spacelink.brainFolders@vault' }))
    await vi.advanceTimersByTimeAsync(0)
    expect(asked.moved.at(-1)).toBe('')
    expect(feed.facts().moved).toBe(false)
    const before = asked.moved.length
    feed.stop()
    putFolder(names, 'Work', [1, 2, 0], () => true)
    await vi.advanceTimersByTimeAsync(0)
    expect(asked.moved).toHaveLength(before)
  })

  it('and is gone since then is forgotten, and does not count as moved', async () => {
    await open()
    await start()
    scene.onMoved('Work', [1, 2, 0])
    for (const path of ['Work/Plan.md', 'Work/Budget.md']) await vault.remove(CLAUDE, path)
    await vi.advanceTimersByTimeAsync(10_000)
    expect(feed.facts().moved).toBe(false)
    scene.onMoved('/memory', [0, 0.5, 0])
    expect(loadVaultList('brainFolders', store().listsOf)).toEqual(['["/memory",0,0.5,0]'])
  })
})

describe('what happened before', () => {
  const day = async (): Promise<void> => {
    await open()
    vault.entry(ANNA, 'edit', 'Work/Budget.md', { time: NOON - 26 * 3_600_000, quiet: true })
    vault.entry(CLAUDE, 'edit', 'Work/Plan.md', { time: NOON - 3 * 3_600_000, quiet: true })
    vault.entry(CODEX, 'create', 'Work/Budget.md', { time: NOON - 3_600_000, quiet: true })
    await start()
  }

  it('is listed newest first and played in its order, each with its time, and `Now.` at the end', async () => {
    await day()
    expect(feed.facts().past).toBe('here')
    expect(feed.facts().earlier.map(said)).toEqual(['Codex CLI created "Budget".', 'Claude Code changed "Plan".'])
    const lines: (string | null)[] = []
    feed.subscribe(() => feed.facts().line !== lines.at(-1) && lines.push(feed.facts().line))
    expect(feed.play()).toBe(true)
    await vi.advanceTimersByTimeAsync(10_000)
    expect(lines).toEqual(['Earlier today, 09:00. Claude Code changed "Plan".', 'Earlier today, 11:00. Codex CLI created "Budget".', 'Now.', null])
    expect(scene.lit.every(({ earlier }) => earlier)).toBe(true)
    expect(feed.facts().lately).toEqual([])
  })

  it('is cut short by what happens now, and by the tab going to the background', async () => {
    await day()
    feed.play()
    await vault.write(CLAUDE, 'Work/Plan.md', '# Plan\n\nNow.\n')
    expect(feed.facts().line).toBeNull()
    await vi.advanceTimersByTimeAsync(5_000)
    expect(scene.lit).toHaveLength(2)
    expect(scene.lit[1]!.earlier).toBeUndefined()
    feed.play()
    hide(true)
    expect(feed.facts().playing).toBe(false)
  })

  it('goes on to what has happened since, each once, also when the history is asked again', async () => {
    await day()
    const all = async () => {
      scene.lit.length = 0
      feed.play()
      await vi.advanceTimersByTimeAsync(10_000)
      return scene.lit.map(said)
    }
    const morning = ['Claude Code changed "Plan".', 'Codex CLI created "Budget".']
    expect(await all()).toEqual(morning)
    await vault.write(ANNA, 'Home.md', '# Home\n\nNew.\n')
    expect(feed.facts().last).toBe(feed.facts().lately[0]!.at)
    expect(await all()).toEqual([...morning, 'Anna changed "Home".'])
    expect(scene.lit.every(({ earlier }) => earlier)).toBe(true)
    // The connection was away, and the server tells all of it once more.
    vault.back()
    await vi.advanceTimersByTimeAsync(1_000)
    expect(await all()).toEqual([...morning, 'Anna changed "Home".'])
    // The list has it once: with what happened now.
    expect(feed.facts().earlier.map(said)).toEqual([...morning].reverse())
    expect(feed.facts().lately.map(said)).toEqual(['Anna changed "Home".'])
  })

  it('waits while somebody has a neuron in the hand, and goes on when it is let go', async () => {
    await day()
    feed.play()
    expect(scene.lit).toHaveLength(1)
    Object.assign(scene, { isHeld: true })
    await vi.advanceTimersByTimeAsync(30_000)
    expect(scene.lit).toHaveLength(1)
    expect(feed.facts().playing).toBe(true)
    Object.assign(scene, { isHeld: false })
    await vi.advanceTimersByTimeAsync(10_000)
    expect(scene.lit).toHaveLength(2)
    expect(feed.facts().line).toBeNull()
  })

  it('that the server does not tell is said, and there is nothing to play', async () => {
    await open()
    vault.mute = true
    await start()
    expect(feed.facts().past).toBe('failed')
    expect(feed.play()).toBe(false)
  })
})

describe('a tab in the background', () => {
  it('lights nothing and offers what it missed, which is then played as earlier', async () => {
    await open()
    await start()
    hide(true)
    await vault.write(CLAUDE, 'Work/Plan.md', '# Plan\n\nA.\n')
    await vault.write(CODEX, 'Work/Budget.md', '# Budget\n\nB.\n')
    await vi.advanceTimersByTimeAsync(1_000)
    hide(false)
    expect(scene.lit).toEqual([])
    expect(feed.facts().missed).toBe(2)
    expect(feed.facts().lately).toHaveLength(2)
    feed.playMissed()
    await vi.advanceTimersByTimeAsync(5_000)
    expect(lit()).toEqual(['Claude Code changed "Plan".', 'Codex CLI changed "Budget".'])
    expect(scene.lit.every(({ earlier }) => earlier)).toBe(true)
    expect(feed.facts()).toMatchObject({ missed: 0, line: null })
  })
})

describe('what is said to a screen reader', () => {
  it('is at most one sentence in twelve seconds, never of what the reader did', async () => {
    await open()
    await start()
    const heard: string[] = []
    feed.subscribe(() => feed.facts().spoken !== (heard.at(-1) ?? '') && heard.push(feed.facts().spoken))
    vault.entry(ME, 'edit', 'Work/Plan.md')
    await vi.advanceTimersByTimeAsync(1_000)
    expect(heard).toEqual([])
    vault.entry(CLAUDE, 'edit', 'Work/Plan.md')
    await vi.advanceTimersByTimeAsync(1_000)
    expect(heard).toEqual(['Claude Code changed "Plan".'])
    vault.entry(CLAUDE, 'edit', 'Work/Budget.md')
    vault.entry(CLAUDE, 'edit', 'Home.md')
    await vi.advanceTimersByTimeAsync(10_000)
    expect(heard).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(3_000)
    expect(heard).toEqual(['Claude Code changed "Plan".', 'Claude Code changed 2 notes.'])
  })
})

describe('who has which task', () => {
  it('is a ring for as long as the claim holds', async () => {
    await open()
    await start()
    const task = { path: 'Memory/Tasks/Sort.md', status: 'doing', claimedBy: 'Claude Code', claimedUntil: NOON + 1_000 } as never
    feed.setTasks([task], NOON)
    expect(scene.rings).toEqual(['Memory/Tasks/Sort.md took Claude Code'])
    feed.setTasks([task], NOON + 2_000)
    expect(scene.rings).toEqual([])
  })
})

describe('how it is to be shown', () => {
  it('is kept for each vault, and what was changed by hand into nonsense counts as nothing', () => {
    saveVaultList('brain', ['a'], ['{"list":true,"turn":false,"say":"loud","played":5}'])
    expect(choicesOf(['a'])).toEqual({ list: true, turn: false, still: null, say: true, played: 5 })
    saveVaultList('brain', ['b'], ['nonsense'])
    expect(choicesOf(['b'])).toEqual({ list: false, turn: null, still: null, say: true, played: 0 })
  })

  it('tells what the lights mean once on this device, whichever vault is open', () => {
    expect(helpIsNew()).toBe(true)
    helpWasSeen()
    expect(helpIsNew()).toBe(false)
    expect(loadVaultList('brain', ['a'])).toEqual([])
  })
})
