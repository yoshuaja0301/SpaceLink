/**
 * SpaceLink — the folders that were put somewhere else by hand, kept on this
 * device for each vault, or where nothing can be stored for as long as the page
 * is open. They are names and numbers: nothing of it is sent anywhere, and
 * nothing is written into the vault.
 */
import type { Moved, Point } from '../../core/brain/places'
import { loadVaultList, saveVaultList } from '../../core/vaultLists'
import type { VaultNames } from '../../core/vaultLists'

/** The last ones that were moved. */
const MOST = 40
/** A place is kept so exactly: a hundredth of a neuron. */
const EXACT = 1e4

/** Who shows them in this window. */
const heard = new Set<() => void>()

/** Hears of it when one was moved, here, in another picture, or in another window. Gives back what ends it. */
export function hearFolders(hear: () => void): () => void {
  const elsewhere = ({ key }: StorageEvent): void => {
    if (key === null || key.startsWith('spacelink.brainFolders')) hear()
  }
  heard.add(hear)
  window.addEventListener('storage', elsewhere)
  return () => {
    heard.delete(hear)
    window.removeEventListener('storage', elsewhere)
  }
}

/** What could not be stored, by the names of the vault: remembered for as long as the page is open. */
const notStored = new Map<string, Moved[]>()

/** Where they are, the last one that was moved last. What was changed by hand into nonsense counts as nothing. */
export function putFolders(names: VaultNames): Moved[] {
  return notStored.get(`${names}`) ?? loadVaultList('brainFolders', names).flatMap((entry): Moved[] => {
    try {
      const [key, ...at] = JSON.parse(entry) as [unknown, ...unknown[]]
      return typeof key === 'string' && at.length === 3 && at.every(Number.isFinite) ? [{ key, at: at as Point }] : []
    } catch {
      return []
    }
  })
}

/** Keeps where a folder is now, or null: at its own place again. One that `isThere` does not know any more is forgotten. */
export function putFolder(names: VaultNames, key: string, at: Point | null, isThere: (key: string) => boolean): Moved[] {
  // Another tab may have moved one meanwhile.
  const all = putFolders(names)
  // Nowhere is no place.
  if (at && !at.every(Number.isFinite)) return all
  const others = all.filter((one) => one.key !== key && isThere(one.key))
  return keep(names, at ? [...others, { key, at: at.map((one) => Math.round(one * EXACT) / EXACT) as Point }] : others)
}

/** All of them are at their own places again. */
export const freeFolders = (names: VaultNames): Moved[] => keep(names, [])

function keep(names: VaultNames, all: readonly Moved[]): Moved[] {
  const last = all.slice(-MOST)
  if (saveVaultList('brainFolders', names, last.map(({ key, at }) => JSON.stringify([key, ...at])))) notStored.delete(`${names}`)
  else notStored.set(`${names}`, last)
  for (const hear of heard) hear()
  return last
}
