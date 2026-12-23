// @ts-check
/**
 * Search by meaning.
 *
 * Only the names and shapes so far, and what they say of a server that has no
 * such search. Nothing calls this yet.
 */

/** @typedef {import('node:http').IncomingMessage} Request */
/** @typedef {import('node:http').ServerResponse} Response */
/** @typedef {{ store: import('./vaultStore.mjs').VaultStore }} Context the vault asked about */

/**
 * Whoever asks: who they are, and what they may read.
 * @typedef {{ actor: import('./access.mjs').Actor, rules: import('./access.mjs').Rules }} Caller
 */

/**
 * @typedef {object} Meaning
 * @property {(request: Request, response: Response, url: URL, context: Context, caller: Caller) => Promise<boolean>} handle
 *   Whether it answered. False for a request that is not about this, or that
 *   it has no answer for: the server then says what it says of any endpoint it
 *   does not have.
 * @property {() => Promise<void>} close
 */

/**
 * @param {{ dir?: string | null }} [_options] where the model and the indexes live; null turns it off
 * @returns {Meaning}
 */
export function createMeaning(_options = {}) {
  return {
    handle: async () => false,
    close: async () => {},
  }
}
