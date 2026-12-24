/**
 * SpaceLink — recordings that are on this device and not in a vault yet.
 *
 * A database of its own, so that a full or broken one never touches the notes.
 * `meta` holds one record for each recording and `files` its pieces, as bytes:
 * not every browser keeps a Blob there. A piece and the record that counts it
 * are written together, and are on the disk when that is answered.
 */
import { FILES_STORE, META_STORE, openDB } from '../../core/vault/idb'
import type { NotePath } from '../../types'

const DATABASE = 'spacelink-recording'

/** One recording, or one file of a long one. */
export interface Take {
  id: string
  /** The vault it began in, and whose that is (`namesOf`). It is offered nowhere else. */
  names: readonly string[]
  /** The note it began in. */
  note: NotePath | null
  /** What its file is called, from the start: a second try asks for the same. */
  name: string
  /** `audio/webm`. */
  type: string
  /** The name of the file it goes on from, where one grew too large. */
  after?: string
  /** How long it is. */
  ms: number
  bytes: number
  pieces: number
  /** When it last gave a sign of life. */
  at: number
  /** Somebody wants it in the vault. Without that it was cut off, and nobody was asked. */
  keep: boolean
}

let opened: Promise<IDBDatabase> | null = null

/** Runs `work` in one transaction. What it returns is asked once all of it is on the disk. */
async function transact<T>(
  mode: IDBTransactionMode,
  work: (takes: IDBObjectStore, pieces: IDBObjectStore) => () => T,
): Promise<T> {
  for (let again = false; ; again = true) {
    opened ??= openDB(DATABASE)
    let db: IDBDatabase
    try {
      db = await opened
    } catch (error) {
      opened = null
      throw error
    }
    let transaction: IDBTransaction
    try {
      transaction = db.transaction([META_STORE, FILES_STORE], mode, { durability: 'strict' })
    } catch (error) {
      // The browser closed it, as it may when a tab was asleep.
      opened = null
      if (again) throw error
      continue
    }
    return new Promise<T>((resolve, reject) => {
      // Whatever went wrong ends here, and only here `error` says what: no room is told apart from all else.
      transaction.onabort = () => reject(transaction.error ?? new Error('The recordings on this device could not be reached.'))
      const answer = work(transaction.objectStore(META_STORE), transaction.objectStore(FILES_STORE))
      transaction.oncomplete = () => resolve(answer())
    })
  }
}

/** So that they come back in the order they were recorded in. */
const keyOf = (id: string, piece: number): string => `${id} ${String(piece).padStart(8, '0')}`
const piecesOf = (id: string): IDBKeyRange => IDBKeyRange.bound(`${id} `, `${id} ~`)

/** Adds a piece, and `take` as it is with it. Without one, only the record. */
export const writeTake = (take: Take, piece?: { at: number; data: ArrayBuffer }): Promise<void> =>
  transact('readwrite', (takes, pieces) => {
    takes.put(take, take.id)
    if (piece) pieces.put(piece.data, keyOf(take.id, piece.at))
    return () => undefined
  })

/** Changes the record of a recording that is still there. */
export const changeTake = (id: string, change: Partial<Take>): Promise<void> =>
  transact('readwrite', (takes) => {
    const found = takes.get(id) as IDBRequest<Take | undefined>
    found.onsuccess = () => {
      if (found.result) takes.put({ ...found.result, ...change }, id)
    }
    return () => undefined
  })

export const readTakes = (): Promise<Take[]> =>
  transact('readonly', (takes) => {
    const found = takes.getAll() as IDBRequest<Take[]>
    return () => found.result
  })

export const readTake = (id: string): Promise<Take | undefined> =>
  transact('readonly', (takes) => {
    const found = takes.get(id) as IDBRequest<Take | undefined>
    return () => found.result
  })

/** Its pieces, each by its number. */
export const readPieces = (id: string): Promise<Map<number, ArrayBuffer>> =>
  transact('readonly', (_takes, pieces) => {
    const keys = pieces.getAllKeys(piecesOf(id))
    const found = pieces.getAll(piecesOf(id)) as IDBRequest<ArrayBuffer[]>
    return () => new Map(keys.result.map((key, at) => [Number(String(key).slice(id.length + 1)), found.result[at]!]))
  })

export const dropTake = (id: string): Promise<void> =>
  transact('readwrite', (takes, pieces) => {
    takes.delete(id)
    pieces.delete(piecesOf(id))
    return () => undefined
  })

/* ---- which window has it ---------------------------------------------------- */

const lockOf = (id: string): string => `spacelink-recording ${id}`
/** Without locks: one that was heard of this lately is still being recorded. */
const ALIVE_MS = 30_000
/** So one that pauses there says that it is alive. */
export const SIGN_MS = 10_000

export const hasLocks = (): boolean => typeof navigator.locks?.request === 'function'

export type Release = () => void

/**
 * Takes a recording for this window until the answer is called, or the window
 * is gone, however it went. Null when another window has it.
 */
export function holdTake(id: string): Promise<Release | null> {
  if (!hasLocks()) return Promise.resolve(() => {})
  return new Promise((resolve) => {
    navigator.locks
      .request(lockOf(id), { ifAvailable: true }, (lock) => {
        if (!lock) return resolve(null)
        return new Promise<void>((free) => resolve(free))
      })
      // A page that may not use them, as in some frames.
      .catch(() => resolve(() => {}))
  })
}

/** Those of `takes` that no window records or saves now. */
export async function withoutBusy(takes: readonly Take[]): Promise<Take[]> {
  if (!hasLocks()) {
    // Either way: a clock that was set back is no sign of life.
    return takes.filter((take) => take.keep || Math.abs(Date.now() - take.at) > ALIVE_MS)
  }
  const { held = [] } = await navigator.locks.query().catch(() => ({ held: [] }))
  const names = new Set(held.map((lock) => lock.name))
  return takes.filter((take) => !names.has(lockOf(take.id)))
}
