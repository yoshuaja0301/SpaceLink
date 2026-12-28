/**
 * SpaceLink — the names of others, where they stand beside "You". An app or a
 * person gives itself its name, and one that is called "You", "User" or "Me"
 * would be taken for the reader.
 */
import type { Actor } from '../types'
import { straight } from './brain/known'

/** What the reader is called on the screen and in a task, without spaces. */
const READER = ['you', 'me', 'user', 'theuser', 'human']

/** The letters of those, each with the ones of other scripts that look like it. One may look like two. */
const ALIKE: Record<string, string> = {
  a: 'aаαᴀ',
  e: 'eеᴇ',
  h: 'hнηʜ',
  m: 'mмμᴍ',
  n: 'nνոɴ',
  o: 'oоοօᴏ0',
  r: 'rгʀ',
  s: 'sѕꜱ',
  t: 'tтτᴛ',
  u: 'uυսᴜ',
  y: 'yуүγυʏ',
}

const LIKE_READER = new RegExp(`^(?:${READER.map((word) => [...word].map((letter) => `[${ALIKE[letter]}]`).join('')).join('|')})$`, 'u')

/**
 * What to call somebody who is not the reader: their name, and who they are
 * where it reads like the reader. Without `kind` nothing is known but the name.
 */
export function named(name: string, kind?: Actor['kind']): string {
  const own = straight(name)
  if (kind === 'outside') return own
  const seen = own.normalize('NFKD').replace(/[^\p{L}\p{N}]/gu, '').toLowerCase()
  if (!LIKE_READER.test(seen)) return own
  return `${own.trim()} (${kind === 'ai' ? 'an AI' : kind === 'person' ? 'another person' : 'somebody else'})`
}

/** The same for a name that is signed. Whoever has no account and no key signs with `User`: that may be the reader, somewhere else. */
export const otherName = (name: string): string => (name === 'User' ? name : named(name))
