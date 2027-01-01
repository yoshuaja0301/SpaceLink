/**
 * The lists of names this browser keeps about a vault: the starred notes and
 * the order they were dragged into, the recent searches, and the folders left
 * open in the explorer.
 *
 * Each vault has its own. They used to be one of each for the whole browser,
 * so whoever signed in next was shown the names of the notes the person before
 * them had starred, and the words they had searched for — on the very device
 * they had signed out of so that it could be handed on.
 *
 * A vault can go by more than one name. A sync server gives its folder an id
 * that is the same at every address it is reached by, but not on every disk;
 * and an account keeps its address and email when its folder is replaced. A
 * list is written under each name, and read from the first that has one.
 */
import type { VaultAdapter } from '../types'
import { fingerprint } from './vault/fingerprint'
import { accountKey, connectionOf } from './vault/remoteVault'

/**
 * The lists there are, each the end of its storage key. Three are markers
 * rather than names: what the review has shown, the tasks a reminder was given
 * for, and the week last written up. An entry of `workspaces` is a layout as
 * JSON, and one of `canvasLocked` a canvas this browser does not change. `clips`
 * holds one entry, the folder pages of the web are saved in, and an entry of
 * `websites` is what was chosen for the website of one folder, as JSON. One of
 * `moves` is a folder on its way to another place, as JSON (`ui/files/unfinished.ts`).
 * `brain` holds one entry, how the neurons are to be shown, as JSON; and
 * under no name of a vault whether this device was told what their lights mean.
 * An entry of `brainFolders` is a folder that was moved among them by hand, and
 * where it is now, as JSON (`ui/brain/folders.ts`).
 * An entry of `asked` is a conversation with the notes, as JSON
 * (`core/ask/saved.ts`), and `askChoices` holds one entry, how to ask, as JSON;
 * both are under the names of `ownNamesOf`.
 */
export type VaultList =
  | 'starred'
  | 'starredOrder'
  | 'recentSearches'
  | 'explorer.open'
  | 'reviewSeen'
  | 'tasksReminded'
  | 'weekWritten'
  | 'workspaces'
  | 'canvasLocked'
  | 'clips'
  | 'websites'
  | 'moves'
  | 'brain'
  | 'brainFolders'
  | 'asked'
  | 'askChoices'

/** The lists every vault once shared; the later ones never were. */
const SHARED_LISTS: readonly VaultList[] = ['starred', 'starredOrder', 'recentSearches', 'explorer.open']

/**
 * The names a vault's lists are kept under, most telling first. None while no
 * vault has been opened: the lists are then the ones every vault shared before
 * they were kept apart.
 */
export type VaultNames = readonly string[]

export function namesOf(adapter: VaultAdapter): VaultNames {
  const byName = `${adapter.kind}:${adapter.name}`
  const connection = connectionOf(adapter)
  if (!connection) return [byName]
  const { url, email } = connection
  // Two people can share a folder, and so its id. Their stars are their own.
  if (email !== undefined) {
    const who = accountKey(email)
    return [...(adapter.id ? [`remote:${adapter.id}|${who}`] : []), `remote:${url}|${who}`]
  }
  // Without an account an address says little: the server there may be started
  // on another folder tomorrow. Its name is all there is where it gives no id.
  return [adapter.id ? `remote:${adapter.id}` : `remote:${url}|${adapter.name}`]
}

/** Who a connection is of: an account, or whoever has the key it was made with. A key is not told by its fingerprint. */
const whoseIs = ({ email, token }: { email?: string | undefined; token: string }): string => (email === undefined ? fingerprint(token) : accountKey(email))

/**
 * The names for what is of one person and not of the vault, such as what they
 * asked and which words of the notes answered it. Without an account the names
 * above are those of the vault alone, and two people can open it here with a
 * key each: one of them may read what the other may not.
 */
export function ownNamesOf(adapter: VaultAdapter | null, names: VaultNames): VaultNames {
  const connection = connectionOf(adapter)
  return connection === null || connection.email !== undefined ? names : names.map((name) => `${name}|${whoseIs(connection)}`)
}

const sharedKey = (list: VaultList): string => `spacelink.${list}`

function keysFor(list: VaultList, names: VaultNames): string[] {
  return names.length === 0 ? [sharedKey(list)] : names.map((name) => `${sharedKey(list)}@${name}`)
}

/** What is stored under `key`, or null for nothing. A value that is no list of names is an empty one. */
function read(key: string): string[] | null {
  try {
    const raw = localStorage.getItem(key)
    if (raw === null) return null
    const parsed: unknown = JSON.parse(raw)
    return Array.isArray(parsed) ? parsed.filter((entry): entry is string => typeof entry === 'string') : []
  } catch {
    // Private mode, blocked storage or a hand-edited value: start afresh.
    return []
  }
}

/** Whether all of it was stored; without storage the list lasts as long as the page. */
export function saveVaultList(list: VaultList, names: VaultNames, value: readonly string[]): boolean {
  try {
    for (const key of keysFor(list, names)) {
      // A vault merely looked at leaves nothing behind. One that had a list
      // keeps the empty one, which says that there is nothing to look for
      // under its other names.
      if (value.length === 0 && localStorage.getItem(key) === null) continue
      localStorage.setItem(key, JSON.stringify(value))
    }
    return true
  } catch {
    return false
  }
}

export function loadVaultList(list: VaultList, names: VaultNames): string[] {
  for (const key of keysFor(list, names)) {
    const value = read(key)
    if (value !== null) return value
  }
  return []
}

/**
 * Remove a list of one person from this browser, in all of the vaults: only a
 * vault that is open tells every name its lists are under. For whoever signs
 * out, or has a server forgotten here, on a device that may be handed on.
 */
export function forgetListOf(list: VaultList, whose: { email?: string | undefined; token: string }): void {
  const begin = `${sharedKey(list)}@remote:`
  const end = `|${whoseIs(whose)}`
  try {
    for (const key of Object.keys(localStorage)) if (key.startsWith(begin) && key.endsWith(end)) localStorage.removeItem(key)
  } catch {
    /* no storage, so nothing kept in it */
  }
}

/** What `firstTime` could not store, by key: remembered for as long as the page is open. */
const notStored = new Map<string, readonly string[]>()

/**
 * Which of `entries` were not in the list yet. They are from now on, so what is
 * done for each is done once on this device, in whichever tab asks first. The
 * list keeps its newest `keep`; an entry asked for again counts as new there.
 */
export function firstTime(list: VaultList, names: VaultNames, entries: readonly string[], keep: number): string[] {
  const [key] = keysFor(list, names)
  // Read each time, as another tab of the browser may have added some.
  const known = [...loadVaultList(list, names), ...(notStored.get(key!) ?? [])]
  const asked = new Set(entries)
  const fresh = [...asked].filter((entry) => !known.includes(entry))
  if (fresh.length === 0) return []
  const newest = [...known.filter((entry) => !asked.has(entry)), ...asked].slice(-keep)
  if (saveVaultList(list, names, newest)) notStored.delete(key!)
  else notStored.set(key!, newest)
  return fresh
}

/**
 * Give the lists every vault shared to the vault called `names`: the one open
 * the first time this version runs, which is the likeliest to be the one they
 * are about.
 *
 * Once. The shared lists are left empty rather than removed: the settings of
 * the app's earlier name are copied across at every start where the new ones
 * are missing (`renamedStorage.ts`), and would come back for the next vault.
 */
export function adoptSharedLists(names: VaultNames): void {
  if (names.length === 0) return
  for (const list of SHARED_LISTS) {
    const shared = loadVaultList(list, [])
    if (shared.length === 0) continue
    const own = loadVaultList(list, names)
    if (saveVaultList(list, names, [...new Set([...own, ...shared])])) saveVaultList(list, [], [])
  }
}
