/**
 * SpaceLink — what happened, in words: for the list, for a screen reader, and
 * for the line below the brain. All of it is made of the same happenings as
 * the lights, so it cannot say something else.
 */
import { dirName, displayName } from '../vault/paths'
import type { NotePath } from '../../types'
import type { Brain } from './places'
import { straight, topOf } from './known'
import { YOU } from './lights'
import type { Happening, Who, Word } from './lights'

/** The longest name in a sentence. The list and the note itself have all of it. */
const LONGEST = 60
const LIST = 'Press l for the list.'

const count = (number: number, word: string): string => `${number.toLocaleString('en')} ${word}${number === 1 ? '' : 's'}`

function cut(text: string): string {
  const name = straight(text)
  // By whole characters: half of one would be shown as a box.
  const all = [...name]
  return all.length <= LONGEST ? name : `${all.slice(0, LONGEST - 1).join('').replace(/[\s\u200d]+$/u, '')}…`
}

/** Letters that are written from the right. */
const FROM_RIGHT = /[\p{Script=Arabic}\p{Script=Hebrew}\p{Script=Syriac}\p{Script=Thaana}\p{Script=Nko}\p{Script=Adlam}]/u

/** A name in a sentence. One that has quotes in it stands between other ones, and one that is written from the right stands for itself. */
function quoted(path: NotePath): string {
  const name = cut(displayName(path))
  const it = name.includes('"') ? `“${name}”` : `"${name}"`
  return FROM_RIGHT.test(name) ? `\u2068${it}\u2069` : it
}

const outside = (who: Who | null): boolean => who?.kind === 'outside'

/* ---- one ---- */

/** What was done, after a name and without one: `changed "Plan"`, `"Plan" was changed`. */
function doneTo({ word, note, to, way, server }: Happening): { by: string; was: string } {
  const it = quoted(note)
  const simple = (did: string): { by: string; was: string } => ({ by: `${did} ${it}`, was: `${it} was ${did}` })
  switch (word) {
    case 'made':
      return simple('created')
    case 'removed':
      return simple('deleted')
    case 'read':
    case 'found':
    case 'changed':
      return simple(word)
    case 'suggested':
      return { by: `suggested a change to ${it}`, was: `A change to ${it} was suggested` }
    case 'link':
      return { by: `linked ${it} to ${quoted(to!)}`, was: `${it} was linked to ${quoted(to!)}` }
    case 'took':
      return { by: `took the task ${it}`, was: `The task ${it} was taken` }
    case 'finished':
      return { by: `finished the task ${it}`, was: `The task ${it} was finished` }
    case 'renamed': {
      if (to === undefined || to === note) return simple('renamed')
      if (displayName(to) !== displayName(note)) return { by: `renamed ${it} to ${quoted(to)}`, was: `${it} was renamed to ${quoted(to)}` }
      const folder = dirName(to) === '' ? 'the top folder' : `"${cut(dirName(to))}"`
      return { by: `moved ${it} to ${folder}`, was: `${it} was moved to ${folder}` }
    }
    case 'crossed': {
      const other = server === undefined ? 'another server' : cut(server)
      const went = way === 'out' ? `${it} went to ${other}` : `${it} came from ${other}`
      return { by: `${way === 'out' ? 'sent' : 'fetched'} ${it}`, was: went }
    }
    case 'source':
      return { by: `used ${it} for the answer`, was: `The answer uses ${it}` }
  }
}

/** One, as a sentence: `You changed "Plan".` */
export function said(one: Happening): string {
  const { by, was } = doneTo(one)
  if (one.who === null || one.word === 'crossed' || one.word === 'source') return `${was}.`
  return outside(one.who) ? `${was} outside SpaceLink.` : `${cut(one.who.name)} ${by}.`
}

/* ---- several ---- */

/** Each of them once, in the order they came. Null is somebody, too. */
const whoseOf = (all: readonly Happening[]): (Who | null)[] => [...new Map(all.map(({ who }) => [who?.key, who])).values()]

/** `Ana`, `Ana and you`, `Ana, you and 1 other`: the first `most` by their names. `starts` a sentence, or stands in one. */
function namesOf(whose: readonly (Who | null)[], most: number, starts: boolean): string {
  // Whoever has no name, and what has none, comes last.
  const inOrder = [...whose].sort((a, b) => Number(a === null) - Number(b === null) || Number(outside(a)) - Number(outside(b)))
  const names = inOrder.map((who, i) => (who === null ? 'somebody' : outside(who) ? 'a program outside SpaceLink' : who.key === YOU && !(starts && i === 0) ? 'you' : cut(who.name)))
  // One more name is as short as `1 other`.
  if (names.length === 2) return names.join(' and ')
  const said = names.slice(0, most)
  const others = names.length - said.length
  return others === 0 ? said.join(', ').replace(/, ([^,]*)$/, ' and $1') : `${said.join(', ')} and ${count(others, 'other')}`
}

/** What can be said in one sentence, after a name and without one. */
const KINDS: readonly { words: readonly Word[]; by: string; was: string; what: string }[] = [
  { words: ['made', 'changed', 'renamed', 'removed'], by: 'changed', was: 'changed', what: 'note' },
  // On their own: the notes they are in were changed as well, and would be counted twice when they are said later.
  { words: ['link'], by: 'made', was: 'made', what: 'link' },
  { words: ['suggested'], by: 'suggested changes to', was: 'suggested', what: 'note' },
  { words: ['took'], by: 'took', was: 'taken', what: 'task' },
  { words: ['finished'], by: 'finished', was: 'finished', what: 'task' },
  { words: ['read'], by: 'read', was: 'read', what: 'note' },
  { words: ['found'], by: 'found', was: 'found', what: 'note' },
  { words: ['crossed'], by: 'moved', was: 'moved between the servers', what: 'note' },
  { words: ['source'], by: 'used', was: 'used for the answer', what: 'note' },
]

const SAME_WORD: Partial<Record<Word, string>> = { made: 'created', removed: 'deleted', renamed: 'renamed' }

function saidOfKind({ by, was, what }: (typeof KINDS)[number], all: readonly Happening[]): string {
  const last = all.at(-1)!
  const same = all.every((one) => one.word === last.word && one.note === last.note && one.to === last.to)
  const whose = whoseOf(all)
  if (same && whose.length === 1) return said(last)
  // A note is counted once, and a renamed one is the same note.
  const things = new Set(all.map((one) => (one.word === 'renamed' ? one.to! : one.word === 'link' ? `${one.note}\n${one.to}` : one.note)))
  const isOne = things.size === 1
  const many = isOne && last.word !== 'link' ? quoted([...things][0]!) : count(things.size, what)
  const verb = all.every(({ word }) => word === last.word) ? SAME_WORD[last.word] : undefined
  const away = whose.every(outside)
  if (away || last.word === 'crossed' || last.word === 'source' || whose.includes(null)) {
    const place = away ? ' outside SpaceLink' : ''
    if (last.word === 'suggested') return `Changes to ${many} were suggested${place}.`
    return `${many} ${isOne ? 'was' : 'were'} ${verb ?? was}${place}.`
  }
  return `${namesOf(whose, 1, true)} ${verb ?? by} ${many}.`
}

/** Neighbours in the list that came in one go: `Claude Code changed 214 notes.` */
export function groupsOf(all: readonly Happening[]): Happening[][] {
  const groups: Happening[][] = []
  for (const one of all) {
    const last = groups.at(-1)?.[0]
    if (last?.many && one.many && last.word === one.word && last.who?.key === one.who?.key) groups.at(-1)!.push(one)
    else groups.push([one])
  }
  return groups
}

/** Several at once, for a screen reader: `Ana and 2 others changed 5 notes.` */
export function saidOfMany(all: readonly Happening[]): string {
  return KINDS.flatMap((kind) => {
    const own = all.filter(({ word }) => kind.words.includes(word))
    return own.length === 0 ? [] : [saidOfKind(kind, own)]
  }).join(' ')
}

/* ---- what is played again ---- */

const two = (number: number): string => String(number).padStart(2, '0')

/** Null for today: `23 December`, with the year if it is another one. */
function dayOf(time: number, now: number): string | null {
  const at = new Date(time)
  const today = new Date(now)
  if (at.toDateString() === today.toDateString()) return null
  return at.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', ...(at.getFullYear() === today.getFullYear() ? {} : { year: 'numeric' }) })
}

/** While it is played again: `Earlier today, 14:02. You changed "Plan".` */
export function saidEarlier(one: Happening, now: number): string {
  const day = dayOf(one.at, now)
  const at = new Date(one.at)
  // Found as SpaceLink started: nobody knows when it was done.
  const when = one.late ? (day === null ? 'Noticed today' : `Noticed on ${day}`) : day === null ? 'Earlier today' : `On ${day}`
  return `${when}, ${two(at.getHours())}:${two(at.getMinutes())}. ${said(one)}`
}

/**
 * Before it is played: `Earlier today: 14 changes by Ana, you and 1 other. Press l for the list.`
 * `all` is what `lastDay` gives, as `played` may have left some out.
 */
export function saidOfToday(all: readonly Happening[], now: number): string {
  if (all.length === 0) return ''
  const day = dayOf(all.at(-1)!.at, now)
  return `${day === null ? 'Earlier today' : `On ${day}`}: ${count(all.length, 'change')} by ${namesOf(whoseOf(all), 2, false)}. ${LIST}`
}

/** The name of the picture: `Living brain: 600 notes in 8 folders, 974 links. Press l for a list.` */
export function nameOf({ paths, links }: Pick<Brain, 'paths' | 'regions' | 'links'>): string {
  if (paths.length === 0) return 'Living brain. There are no notes yet.'
  // Counted by their names: small folders share a region.
  const folders = new Set(paths.map(topOf))
  folders.delete('')
  const where = folders.size === 0 ? '' : ` in ${count(folders.size, 'folder')}`
  return `Living brain: ${count(paths.length, 'note')}${where}, ${count(links.length / 2, 'link')}. Press l for a list.`
}
