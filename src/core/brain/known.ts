/**
 * SpaceLink — the little that is known both by what makes the brain and by what
 * draws it. It stands apart, or all of the making would be fetched with the
 * picture, which gets the brain ready made.
 */
import type { NotePath } from '../../types'

/** Which part a point of the skin belongs to. */
export const PART = { left: 0, right: 1, little: 2, stem: 3 } as const

/** `Brain.skin` where there is no region. */
export const NO_REGION = 255

/** Points of the way of a link, along which a spark goes. */
export const WAY = 25

/** Numbers a point has in `Shape.round`. */
export const ROUND = 12

/** The first folder of a path, `''` for a note beside the folders. */
export const topOf = (path: NotePath): string => path.slice(0, Math.max(0, path.indexOf('/')))

/** Without the signs that turn around the text after them, as they would in the middle of a sentence. */
export const straight = (text: string): string => text.replace(/[\u202a-\u202e\u2066-\u2069]/g, '')
