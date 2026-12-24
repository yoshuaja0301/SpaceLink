/**
 * SpaceLink — who may see and change what, for the device's own screen.
 *
 * The server decides, and refuses what is not allowed whatever is asked here.
 * This is so that nothing is offered that would be refused, and so that what is
 * typed is not sent to be refused again and again.
 *
 * The same rules as `server/access.mjs`, word for word, and held to the same
 * cases: `server/testing/fixtures/access-cases.json`.
 */
import type { Access, NotePath, VaultAdapter } from '../../types'
import { dirName, isMarkdown } from './paths'

/** What may be done in `folder`, in all that is in it, and to the note with its name. `''`: all that no other rule names. */
export interface AccessRule {
  folder: string
  access: string
}

/** From the least to the most. */
const LEVELS: readonly Access[] = ['none', 'read', 'propose', 'write']

const lower = (a: Access, b: Access): Access => (LEVELS.indexOf(a) <= LEVELS.indexOf(b) ? a : b)

const PLAIN = /^[\x20-\x7e]*$/
/** Characters nobody sees, which the disks of older Macs do not see either. */
const UNSEEN = /[\u200c-\u200f\u202a-\u202e\u206a-\u206f\ufeff]/g

/** A name as a disk that ignores letter case compares it, whatever way its accents are composed. */
function fold(name: string): string {
  if (PLAIN.test(name)) return name.toLowerCase()
  let folded = ''
  for (const character of name.replace(UNSEEN, '').normalize('NFC')) {
    for (const capital of character.toLowerCase().toUpperCase()) folded += capital.toLowerCase()
  }
  return folded.normalize('NFC')
}

/** A path to compare. Null for one with a name that has nothing left in it. */
function keyOf(path: unknown): string | null {
  if (typeof path !== 'string' || path.includes('\0')) return null
  const names = path
    .split(/[\\/]/)
    .filter((name) => name !== '')
    .map((name) => fold(name).replace(/[. ]+$/, ''))
  return names.includes('') ? null : names.join('/')
}

type Kind = 'person' | 'ai'
type Parsed = ReadonlyMap<string, Access>

function levelOf(word: unknown, kind: Kind): Access {
  // Only an AI can suggest a change. A person who may do no more than that may read.
  if (word === 'propose' && kind === 'person') return 'read'
  // A word from a newer version may mean less than any known here.
  return LEVELS.find((one) => one === word) ?? 'none'
}

function parse(rules: unknown, kind: Kind): Parsed {
  const list = new Map<string, Access>()
  for (const rule of (Array.isArray(rules) ? rules : [null]) as (Partial<AccessRule> | null)[]) {
    const key = keyOf(rule?.folder)
    const level = key === null ? 'none' : levelOf(rule?.access, kind)
    const before = list.get(key ?? '')
    list.set(key ?? '', before ? lower(before, level) : level)
  }
  if (!list.has('')) list.set('', kind === 'person' ? 'write' : 'none')
  return list
}

/**
 * A list of rules, ready to be asked about one path after another. The rule
 * that names the most folders on the way to it counts, and of two that name as
 * many the one that allows less. No list at all: everything.
 */
export function accessBy(rules: unknown, kind: Kind): (path: string) => Access {
  if (rules === null || rules === undefined) return () => 'write'
  const list = parse(rules, kind)
  return (path) => {
    const key = keyOf(path)
    if (!key) return 'none'
    for (let end = key.length; end > 0; end = key.lastIndexOf('/', end - 1)) {
      const folder = key.slice(0, end)
      const named = list.get(folder)
      // A rule for `Private` is one for `Private.md` as well.
      const asNote = folder.endsWith('.md') ? list.get(folder.slice(0, -3)) : undefined
      if (named && asNote) return lower(named, asNote)
      if (named ?? asNote) return (named ?? asNote)!
    }
    return list.get('') ?? 'none'
  }
}

/** Whether these rules let anything at all be changed. */
export const mayWriteAnything = (rules: unknown, kind: Kind): boolean =>
  rules === null || rules === undefined || [...parse(rules, kind).values()].includes('write')

/* ---- asked by the screen ------------------------------------------------ */

export const NOTE_READ_ONLY = 'You can read this note but not change it.'

/**
 * Whether the rules keep this device from changing the file at `path`, or from
 * making it. `accessOf` says it, and a vault without one has no rules: whether
 * it can be written to at all is `writable`, which is another question.
 *
 * So does `propose`, which only an AI's key has: every save of what somebody
 * types would be one more suggestion.
 */
export const isDenied = (adapter: VaultAdapter | null, path: NotePath): boolean =>
  (adapter?.accessOf?.(path) ?? 'write') !== 'write'

/** What the rules say of changing the file at `path`, in words; null when nothing is in the way. */
export function whyNot(adapter: VaultAdapter | null, path: NotePath): string | null {
  if (!isDenied(adapter, path)) return null
  return isMarkdown(path) ? NOTE_READ_ONLY : 'You can read this file but not change it.'
}

/** Whether something may be made in `folder`, whatever it will be called. */
export const mayMakeIn = (adapter: VaultAdapter | null, folder: string): boolean =>
  // Not a name anybody makes a rule for.
  !isDenied(adapter, `${folder === '' ? '' : `${folder}/`}\u2026.md`)

/** What the rules say of making `path`, in words; null when nothing is in the way. */
export function whyNotMake(adapter: VaultAdapter | null, path: NotePath, what: 'notes' | 'files' = 'notes'): string | null {
  if (!isDenied(adapter, path)) return null
  const folder = dirName(path)
  // The folder is free to use, and only this name in it is not: a rule for
  // `Private` is one for `Private.md` as well.
  if (mayMakeIn(adapter, folder)) return `You are not allowed to make "${path.slice(path.lastIndexOf('/') + 1)}".`
  return `You are not allowed to make ${what} in ${folder === '' ? 'the top folder' : `"${folder}"`}.`
}
