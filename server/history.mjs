// @ts-check
/**
 * What was changed, by whom, and the text from before.
 *
 * Only the names and shapes so far, and what they say of a vault that keeps no
 * history: every change goes ahead, and none is remembered. Nothing calls this
 * yet. The files it will keep are a contract with the Rust server, since a
 * vault may be opened by either in turn: `testing/fixtures/history-log/`.
 */

/** @typedef {import('./access.mjs').Actor} Actor */

/**
 * The bytes a file held or is to hold, by their hash. `body` is null when they
 * are too many to keep a copy of.
 * @typedef {{ hash: string, body: Buffer | null }} Version
 */

/**
 * One change to one file, as the store is about to make it, with the file's
 * lock held. `before` is left out for a file that was not there, and for one
 * that could not be read it is the system's code for why (`EACCES`). `after` is
 * left out when the file goes. A rename has only `after`, whose text is not
 * kept again.
 * @typedef {object} Change
 * @property {'create' | 'edit' | 'remove' | 'rename'} action
 * @property {string} path
 * @property {string} [from] the old name, for a rename
 * @property {Version | { unreadable: string }} [before]
 * @property {Version} [after]
 */

/**
 * Who asked for a change, and what the request said about it.
 * @typedef {object} By
 * @property {Actor} actor
 * @property {string} [client] the open app it came from; a person's saves are joined only within one
 * @property {string} [session] what an AI groups its changes by
 * @property {string[]} [undoes] the entries it takes back
 * @property {string} [restores]
 * @property {{ proposal: string, by: Actor, edited: boolean }} [accepts]
 *   the suggestion it accepts, the person who does, and whether they changed it
 *   first. `actor` is then the AI that suggested it.
 */

/**
 * A line of the log. There is one more kind, which is no change and is never
 * listed: `{ v, id, time, action: 'forget', path, names, actor }`. From there on
 * nothing older is known of the files in `names`, whichever PC wrote it.
 * @typedef {object} Entry
 * @property {1} v
 * @property {string} id sorts by time
 * @property {number} time
 * @property {'create' | 'edit' | 'remove' | 'rename'} action
 * @property {string} path
 * @property {string} [from]
 * @property {string} [before] a hash, and the name of the text in `texts/`
 * @property {string} [after]
 * @property {'unknown' | 'too-big'} [noBefore] why the text was not kept
 * @property {'unknown' | 'too-big'} [noAfter]
 * @property {number} [size]
 * @property {Actor} actor
 * @property {string} [session]
 * @property {string[]} [undoes]
 * @property {string} [restores]
 * @property {string} [proposal]
 * @property {Actor} [approvedBy]
 * @property {boolean} [edited]
 * @property {number} [until] when the last of the saves it stands for was made
 * @property {number} [saves]
 * @property {boolean} [late] found afterwards, so `time` is when it was noticed
 * @property {boolean} [void] the change did not happen after all
 */

/**
 * @typedef {object} Query
 * @property {string} [path] with its earlier names
 * @property {string} [actor] an actor's id
 * @property {'person' | 'ai' | 'outside'} [kind]
 * @property {string} [session]
 * @property {number} [since]
 * @property {number} [until]
 * @property {string} [before] an id: only what is older
 * @property {number} [limit]
 */

/** @typedef {{ entries: (Entry & { undone: boolean, textKept: boolean })[], next: string | null }} Page */

/**
 * @typedef {object} History
 * @property {(change: Change, by: By) => Promise<unknown>} prepare
 *   Keeps the texts and the entry, before the change is made. May throw, and
 *   the change is then refused. What it gives is for `failed`.
 * @property {(token: unknown) => Promise<void>} failed the change that was prepared did not happen
 * @property {(change: { path: string, after: Version | null }) => Promise<void>} outside
 *   A change seen in the folder that no request made; null for a file that is gone.
 * @property {() => Promise<void>} flush write down what is still only in memory
 * @property {(query: Query, can: (path: string) => boolean) => Promise<Page>} list
 *   Newest first, and only what `can` lets the caller read.
 * @property {(id: string, side: 'before' | 'after') => Promise<{ entry: Entry, body: Buffer | null } | null>} text
 *   Null when there is no such change; a null `body` is a version no longer
 *   kept. The entry comes along because the caller has to ask whether its
 *   paths may be read.
 * @property {(path: string, by: By) => Promise<number>} forget erase what is known of a file; how many entries that were
 * @property {() => { working: boolean, days: number, problem?: string }} working as `/api/vault` says it
 */

/**
 * @param {string} _root the folder of notes
 * @param {{ days?: number, megabytes?: number, device?: string, recordOutside?: boolean }} [_options]
 * @returns {History}
 */
export function createHistory(_root, _options = {}) {
  return {
    prepare: async () => null,
    failed: async () => {},
    outside: async () => {},
    flush: async () => {},
    list: async () => ({ entries: [], next: null }),
    text: async () => null,
    forget: async () => 0,
    working: () => ({ working: false, days: 0 }),
  }
}
