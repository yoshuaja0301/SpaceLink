// @ts-check
/**
 * Changes an AI has suggested, waiting for a person to decide.
 *
 * Only the names and shapes so far, and what they say of a server that keeps
 * no suggestions. Nothing calls this yet.
 */

/** @typedef {import('./access.mjs').Actor} Actor */
/** @typedef {import('./history.mjs').Change} Change */
/** @typedef {import('./history.mjs').By} By */

/**
 * A suggestion, against the text the file had when it was made. `state` and
 * what comes after it are in a file of their own, made when it is settled.
 * @typedef {object} Proposal
 * @property {string} id
 * @property {number} time
 * @property {'create' | 'edit' | 'remove' | 'rename'} action
 * @property {string} path
 * @property {string} [from]
 * @property {string} [base] the hash of the text it was made against
 * @property {string} [after] the hash of the text suggested
 * @property {Actor} actor
 * @property {string} [session]
 * @property {'waiting' | 'settled'} state
 * @property {'accepted' | 'rejected' | 'withdrawn'} [result]
 * @property {number} [settledAt]
 * @property {Actor} [by] who settled it
 * @property {string} [reason]
 * @property {string} [entry] the entry of the history it became
 */

/** @typedef {{ state?: 'waiting' | 'settled', path?: string, limit?: number, before?: string }} Query */
/** @typedef {{ proposals: Proposal[], next: string | null, waiting: number }} Page */
/** @typedef {{ result: 'accepted' | 'rejected' | 'withdrawn', by: Actor, reason?: string, entry?: string }} Decision */

/**
 * @typedef {object} Proposals
 * @property {(change: Change, by: By) => Promise<Proposal>} keep
 *   Throws when it cannot be kept. The same suggestion made again is the same one.
 * @property {(query: Query, can: (proposal: Proposal) => boolean) => Promise<Page>} list
 *   Only what `can` lets the caller see, and `waiting` counts only those.
 * @property {(id: string, side: 'base' | 'after') => Promise<{ proposal: Proposal, body: Buffer | null } | null>} text
 *   Null when there is no such suggestion; the caller asks whether it may be seen.
 * @property {(id: string, decision: Decision) => Promise<{ proposal: Proposal, already: boolean } | null>} settle
 *   Of several at once exactly one settles it. The others get `already`, and
 *   the proposal as that one left it.
 */

/**
 * @param {string} _root the folder of notes
 * @returns {Proposals}
 */
export function createProposals(_root) {
  return {
    // Never taken quietly: whoever suggested it would wait for an answer.
    keep: async () => {
      throw Object.assign(new Error('The suggestion could not be kept, and nothing was changed.'), { status: 503 })
    },
    list: async () => ({ proposals: [], next: null, waiting: 0 }),
    text: async () => null,
    settle: async () => null,
  }
}
