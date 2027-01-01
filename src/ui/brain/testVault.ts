/** A vault with a history, in which others change notes when a test says so. Only tests read this. */
import { createMemoryVault } from '../../core/vault/memoryVault'
import type { Happening } from '../../core/brain/lights'
import type { Actor, ChangeAction, ChangeEntry, HistoryNews, NotePath, Proposal, VaultAdapter, VaultChange, VaultHistory } from '../../types'
import type { Scene } from './scene'

export const CLAUDE: Actor = { kind: 'ai', id: 'ai:claude-code', name: 'Claude Code' }
export const CODEX: Actor = { kind: 'ai', id: 'ai:codex', name: 'Codex CLI' }
export const ME: Actor = { kind: 'person', id: 'person:owner', name: 'User' }
export const ANNA: Actor = { kind: 'person', id: 'person:anna', name: 'Anna' }

export class TestVault {
  readonly adapter: VaultAdapter
  /** What the server has kept, newest first. */
  entries: ChangeEntry[] = []
  waiting: Proposal[] = []
  /** The server does not answer when it is asked what happened. */
  mute = false
  private files = new Set<(change: VaultChange) => void>()
  private news = new Set<(news: HistoryNews | null) => void>()
  private suggestions = new Set<(news: Pick<Proposal, 'id' | 'path' | 'from' | 'state'> | null) => void>()
  private last = 0

  constructor(seed: Record<NotePath, string>, { hasHistory = true } = {}) {
    const memory = createMemoryVault(seed)
    const on = <T>(all: Set<T>, listener: T) => {
      all.add(listener)
      return () => all.delete(listener)
    }
    const history: VaultHistory = {
      state: { working: true, days: 90 },
      check: async () => history.state,
      list: async ({ path, limit = 100, since = 0 } = {}) => {
        if (this.mute) throw new Error('The server is away.')
        return { entries: this.entries.filter((entry) => (path === undefined || entry.path === path) && entry.time >= since).slice(0, limit), next: null }
      },
      text: async () => new Blob([]),
      present: async () => null,
      forget: async () => 0,
      watch: (listener) => on(this.news, listener),
      proposals: async () => ({ proposals: this.waiting, next: null, waiting: this.waiting.length }),
      watchProposals: (listener) => on(this.suggestions, listener),
    }
    this.adapter = {
      ...memory,
      watch: (listener) => on(this.files, listener),
      ...(hasHistory && { history }),
    }
  }

  /** How many listen to the history and to the suggestions. */
  get listeners(): number {
    return this.news.size + this.suggestions.size
  }

  /** What the history says of a change. Told at once, or kept only when `quiet`. */
  entry(actor: Actor, action: ChangeAction, path: NotePath, more: Partial<ChangeEntry> & { quiet?: boolean } = {}): ChangeEntry {
    const { quiet, ...rest } = more
    const entry: ChangeEntry = { id: `e${(this.last += 1)}`, time: Date.now(), action, path, actor, undone: false, textKept: true, ...rest }
    this.entries = [entry, ...this.entries]
    if (!quiet) for (const tell of this.news) tell(entry)
    return entry
  }

  /** Somebody else writes a note: its entry comes first, as from the server. */
  async write(actor: Actor, path: NotePath, content: string): Promise<void> {
    const isNew = !(await this.adapter.list()).some((note) => note.path === path)
    await this.adapter.write(path, content)
    this.entry(actor, isNew ? 'create' : 'edit', path)
    for (const tell of this.files) tell({ type: 'upsert', path })
  }
  /** Without an actor nothing says who it was, or not yet. */
  async remove(actor: Actor | null, path: NotePath): Promise<void> {
    await this.adapter.remove(path)
    if (actor) this.entry(actor, 'remove', path)
    for (const tell of this.files) tell({ type: 'remove', path })
  }

  suggest(actor: Actor, path: NotePath): Proposal {
    const proposal: Proposal = { id: `p${(this.last += 1)}`, time: Date.now(), action: 'edit', path, actor, state: 'waiting' }
    this.waiting = [proposal, ...this.waiting]
    // Who made it is only in the list.
    for (const tell of this.suggestions) tell({ id: proposal.id, path, state: 'waiting' })
    return proposal
  }
  /**
   * These are hidden from the reader from now on: they go, their history with
   * them, and nobody says why. New rules end the connection, which comes back.
   */
  async hide(paths: readonly NotePath[], { rules = true } = {}): Promise<void> {
    this.entries = this.entries.filter(({ path, from }) => !paths.includes(path) && !(from !== undefined && paths.includes(from)))
    if (rules) this.back()
    for (const path of paths) {
      await this.adapter.remove(path)
      for (const tell of this.files) tell({ type: 'remove', path })
    }
  }
  /** The connection was away for a while, and is back. */
  back(): void {
    for (const tell of this.news) tell(null)
    for (const tell of this.suggestions) tell(null)
  }
}

/** A picture that only remembers what it was told. */
export function testScene(): Scene & { lit: Happening[]; rings: string[]; asked: string[]; chosen: string | null } {
  const asked: string[] = []
  const lit: Happening[] = []
  const scene = {
    lit,
    asked,
    rings: [] as string[],
    setBrain: ({ paths }: { paths: readonly string[] }) => void asked.push(`brain of ${paths.length}`),
    setLook: (look: string) => void asked.push(look),
    setStill: (still: boolean) => void asked.push(still ? 'still' : 'moving'),
    setTurn: (turns: boolean) => void asked.push(turns ? 'turns' : 'rests'),
    ['happen']: (one: Happening) => void lit.push(one),
    named: (note: string, { name }: { name: string }) => void asked.push(`${note} was ${name}`),
    hold(rings: readonly { note: string; why: string; who: { name: string } | null }[]) {
      scene.rings = rings.map(({ note, why, who }) => `${note} ${why} ${who?.name ?? '?'}`)
    },
    sources: (notes: readonly { path: string; number: number }[]) => void asked.push(`sources ${notes.map(({ path, number }) => `${number} ${path}`).join()}`),
    people: () => {},
    neighbours: () => {},
    find: (paths: readonly string[]) => void asked.push(`find ${paths.join()}`),
    choose: (path: string | null, folder: string | null = null) => void asked.push(`choose ${path ?? folder}`),
    folder: () => scene.chosen,
    /** The folder that was pressed in it. */
    chosen: null as string | null,
    turnTo: (path: string) => void asked.push(`turn to ${path}`),
    whole: () => void asked.push('whole'),
    freeFolders: () => void asked.push('free'),
    isHeld: false,
    onMoved: () => {},
    aim: () => ({ yaw: asked.length, pitch: 0, zoom: 1, x: 0, y: 0, z: 0 }),
    where: () => null,
    onChoose: () => {},
    onOthers: () => {},
    stop: () => void asked.push('stop'),
  }
  return scene as unknown as ReturnType<typeof testScene>
}
