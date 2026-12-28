/**
 * SpaceLink — the one place where something that happened becomes a light.
 * Pure, and without a clock of its own. Whatever the brain shows or says about
 * the vault went through `happeningsOf`, so nothing lights up that did not happen.
 */
import type { Actor, ChangeEntry, HistoryNews, NotePath, Proposal } from '../../types'
import type { Task } from '../tasks'
import { named } from '../names'

export type Word =
  | 'read'
  | 'found'
  | 'made'
  | 'changed'
  | 'renamed'
  | 'removed'
  | 'suggested'
  | 'link'
  | 'took'
  | 'finished'
  | 'crossed'
  | 'source'

/** The key of whoever looks at the brain. */
export const YOU = 'you'

export interface Who {
  /** The same for the same person or app: `YOU`, or made of the actor's id. */
  key: string
  kind: 'person' | 'ai' | 'outside'
  name: string
}

export interface Happening {
  word: Word
  /** Milliseconds since 1970. */
  at: number
  /** Null where nobody said who it was. */
  who: Who | null
  note: NotePath
  /** The new name of a note, always there with `renamed`, or the other end of a link. */
  to?: NotePath
  /** The connected server a file went to or came from. */
  server?: string
  way?: 'in' | 'out'
  /** It is played again, and is not the present. */
  earlier?: true
  /** `at` is when it was noticed. It happened while SpaceLink was not running, nobody knows when. */
  late?: true
  /** One of more than forty in a second: it glows, and no sparks go out. */
  many?: true
}

/** Something the app was told, or saw by comparing before with after. */
export type BrainNews = { earlier?: true } & (
  | { kind: 'entry'; at: number; entry: HistoryNews & Partial<Pick<ChangeEntry, 'late'>> }
  /** Who made it is only in the list of suggestions, not in what is told as it is made. */
  | { kind: 'proposal'; at: number; proposal: Pick<Proposal, 'id' | 'path' | 'from' | 'state'> & Partial<Pick<Proposal, 'actor'>> }
  /** One task before and after. Null: it was not there. `who` made that change, if anybody knows: the name in a task is only what somebody wrote. */
  | { kind: 'task'; at: number; path: NotePath; before: Task | null; after: Task | null; who?: Who | null }
  /** The notes one note links to, before and after. `who` made the change that did it. */
  | { kind: 'links'; at: number; path: NotePath; before: readonly NotePath[]; after: readonly NotePath[]; who: Who | null }
  /** A change without a history to say more: `who` is null, or the reader when it was made here. */
  | { kind: 'touched'; at: number; path: NotePath; from?: NotePath; what: 'made' | 'changed' | 'renamed' | 'removed'; who: Who | null }
)

/** What has to be known besides the news. */
export interface BrainWorld {
  /** Whether the viewer has this note, or had it until just now. Of any other nothing is shown. */
  knows(path: NotePath): boolean
  /** Whether an actor is the viewer. */
  isYou(actor: Actor): boolean
  /** The same for a name in a task, which is all that a task says. */
  isYourName?(name: string): boolean
  /** What was lit in the last seconds, newest last: the same is not lit twice, and many at once are lit differently. */
  shown: readonly Happening[]
}

/** The same by the same is one light within this time. */
const SAME = 4000
/** More than this many in a second glow, and no sparks go out. */
const FEW = 40

/** What to call whoever did something, and what makes them the same. */
export function whoOf(actor: Actor, isYou: BrainWorld['isYou']): Who {
  if (isYou(actor)) return { key: YOU, kind: actor.kind, name: 'You' }
  if (actor.kind === 'outside') return { key: 'outside', kind: 'outside', name: actor.name }
  // An app that came by itself is the same as one that took a task under that name.
  const by = actor.kind === 'ai' && actor.via === 'app' ? '' : `${actor.via ?? ''}:`
  return { key: `${actor.kind}:${by}${actor.id}${actor.at === undefined ? '' : `@${actor.at}`}`, kind: actor.kind, name: named(actor.name, actor.kind) }
}

/** What an app is called in a task, and its id. */
const APPS = new Map([
  ['chatgpt', 'codex'],
  ['chatgpt codex', 'codex'],
  ['claude', 'claude-desktop'],
  ['claude code', 'claude-code'],
  ['cursor', 'cursor'],
  ['gemini', 'gemini-cli'],
  ['gemini antigravity', 'antigravity'],
  ['github copilot', 'copilot'],
  ['openclaw', 'openclaw'],
  ['an ai app', 'ai-app'],
])

/** Who is at a task, or did it. The note holds only a name, so `before` helps to tell an app from a person. */
export function whoTook(task: Pick<Task, 'claimedBy' | 'claimedUntil'>, isYourName?: BrainWorld['isYourName'], before: Task | null = null): Who | null {
  const name = task.claimedBy?.trim()
  if (!name) return null
  const plain = name.toLowerCase().replace(/\s+/g, ' ')
  const id = APPS.get(plain) ?? plain.replaceAll(' ', '-')
  // Only what an app takes ends by itself. An app may write any name, and that of the reader makes it no reader.
  const kind = APPS.has(plain) || task.claimedUntil !== null || (before !== null && before.claimedUntil !== null) ? 'ai' : 'person'
  if (kind === 'person' && isYourName?.(name)) return { key: YOU, kind, name: 'You' }
  return { key: `${kind}:${id}`, kind, name: named(name, kind) }
}

const isHeld = (task: Task | null, at: number): boolean =>
  task !== null && task.status === 'doing' && task.claimedBy !== null && (task.claimedUntil === null || task.claimedUntil > at)

const DID = { create: 'made', edit: 'changed', remove: 'removed', rename: 'renamed' } as const

/** What a piece of news says, whether or not the viewer may know of it. */
function factsOf(news: BrainNews, { isYou, isYourName }: BrainWorld): Happening[] {
  const { at } = news
  switch (news.kind) {
    case 'entry': {
      const { action, path, from, actor, late } = news.entry
      const did = { word: DID[action], at, who: whoOf(actor, isYou), ...(late ? { late } : {}) }
      return [action === 'rename' ? { ...did, note: from ?? path, to: path } : { ...did, note: path }]
    }
    case 'proposal': {
      const { state, path, from, actor } = news.proposal
      return state === 'waiting' ? [{ word: 'suggested', at, who: actor ? whoOf(actor, isYou) : null, note: from ?? path }] : []
    }
    case 'task': {
      const { path, before, after, who } = news
      if (after === null) return []
      if (after.status === 'done') {
        // One that is seen for the first time was done some time ago.
        return before !== null && before.status !== 'done' ? [{ word: 'finished', at, who: who ?? whoTook(after, isYourName, before), note: path }] : []
      }
      const isNew = isHeld(after, at) && !(isHeld(before, at) && before!.claimedBy === after.claimedBy)
      return isNew ? [{ word: 'took', at, who: who ?? whoTook(after, isYourName), note: path }] : []
    }
    case 'links': {
      const { path, before, after, who } = news
      const had = new Set(before)
      return [...new Set(after)].flatMap((to) => (had.has(to) || to === path ? [] : [{ word: 'link' as const, at, who, note: path, to }]))
    }
    case 'touched': {
      const { what, path, from, who } = news
      return [what === 'renamed' ? { word: what, at, who, note: from ?? path, to: path } : { word: what, at, who, note: path }]
    }
  }
}

/** Null where the viewer has not the note. An old name it never had is not said. */
function asSeen(one: Happening, { knows }: BrainWorld): Happening | null {
  if (one.word === 'renamed') return !knows(one.to!) ? null : knows(one.note) ? one : { ...one, note: one.to! }
  return knows(one.note) && (one.to === undefined || knows(one.to)) ? one : null
}

const isSame = (a: Happening, b: Happening): boolean =>
  a.word === b.word && a.note === b.note && a.to === b.to && a.who?.key === b.who?.key && a.earlier === b.earlier && Math.abs(a.at - b.at) < SAME

export function happeningsOf(news: BrainNews, world: BrainWorld): Happening[] {
  const all: Happening[] = []
  /** How many there were in the last second. What is played again comes at its own pace. */
  let lately = news.earlier ? 0 : world.shown.reduce((sum, { at, earlier }) => sum + (!earlier && Math.abs(news.at - at) < 1000 ? 1 : 0), 0)
  for (const fact of factsOf(news, world)) {
    const one = asSeen(news.earlier ? { ...fact, earlier: true } : fact, world)
    if (one === null || world.shown.some((other) => isSame(one, other))) continue
    all.push(!news.earlier && lately++ >= FEW ? { ...one, many: true } : one)
  }
  return all
}
