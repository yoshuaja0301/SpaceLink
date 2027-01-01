/**
 * SpaceLink — the little that is known both by what makes the network and by
 * what draws it. It stands apart, or all of the making would be fetched with
 * the picture, which gets the network ready made.
 */
import type { NotePath } from '../../types'

/** Points of one piece of an arm, of one strand between two folders, and of the way of a link. */
export const PIECE = 12
export const BUNDLE = 48
export const WAY = 96

/** Numbers that say of an arm and of a strand what it is. */
export const ARM_SAID = 4
export const CORD_SAID = 5

/** Kinds of small neurons: each has arms of its own. */
export const KINDS = 8
/** Which of them a cell is, by the number of its own that it has first in `Brain.own`. */
export const kindOf = (seed: number): number => Math.floor(seed * 997) % KINDS

/** Half the angle of the lens it is seen through, as its tangent. */
export const LENS = Math.tan(0.262)
/** At rest all of it sways so far to and fro, so that one sees what is before and what is behind. */
export const SWAYS = 0.21
/** Looked at from a little above, and so much more and less with the swaying. */
export const ABOVE = 0.03
export const NODS = 0.045

/** The names on the picture could not be read with more. */
export const MOST_REGIONS = 40

/** The first folder of a path, `''` for a note beside the folders. */
export const topOf = (path: NotePath): string => path.slice(0, Math.max(0, path.indexOf('/')))

/** Without the signs that turn around the text after them, as they would in the middle of a sentence. */
export const straight = (text: string): string => text.replace(/[\u202a-\u202e\u2066-\u2069]/g, '')
