// @ts-check
/**
 * The keys an AI or a person comes in with, and the rules of the AI apps on
 * this PC.
 *
 * Only the names and shapes so far, and what they say of a server without a
 * keys file: nobody has a key, and no app has rules. Nothing calls this yet.
 */

/** @typedef {import('./access.mjs').Rule} Rule */
/** @typedef {import('./access.mjs').Rules} Rules */

/**
 * One entry of the keys file. An `app` cannot sign in: it is the rules for the
 * app that names itself `id`, and has no `hash` and no `vault`.
 * @typedef {object} Key
 * @property {string} id
 * @property {'person' | 'ai' | 'app'} kind
 * @property {string} name
 * @property {string} [hash] SHA-256 of the key, in hex. Never the key.
 * @property {string} [vault] the folder of notes it opens
 * @property {Rule[]} [access]
 * @property {number} [createdAt]
 */

/** @typedef {{ kind: 'person' | 'ai', name: string, vault: string, access: Rule[] }} NewKey */

/**
 * @typedef {object} Keys
 * @property {(token: string) => Promise<Key | null>} find whose key this is
 * @property {(id: string) => Promise<Rules>} appRules the rules of an AI app, or null when none were made for it
 * @property {(details: NewKey) => Promise<{ key: Key, token: string }>} add
 *   make one; `token` is what is shown this once
 * @property {(who: string, access: Rule[]) => Promise<Key>} setAccess replace the rules of a key or an app
 * @property {(who: string) => Promise<Key>} remove
 */

const NOWHERE = '--keys "" turns keys off, so there is nowhere to keep one.'

/** @param {string} who */
const nobody = (who) => new Error(`There is no key, account or app called "${who}".`)

/**
 * @param {string | null} _file where the keys live; null turns them off
 * @returns {Keys}
 */
export function createKeys(_file) {
  return {
    find: async () => null,
    appRules: async () => null,
    add: async () => {
      throw new Error(NOWHERE)
    },
    setAccess: async (who) => {
      throw nobody(who)
    },
    remove: async (who) => {
      throw nobody(who)
    },
  }
}
