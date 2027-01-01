/**
 * SpaceLink — what a hand does to the neurons: it pulls at one, and what is near
 * comes along; or it takes a whole folder somewhere else. A neuron that was let
 * go swings back. A folder stays, until the next network has it there.
 */
import { MOST_PULLS, PULL, SWINGS, bent, putPulls, reachOf, swing } from '../../core/brain/pull'
import type { Pull } from '../../core/brain/pull'
import type { Point } from '../../core/brain/places'
import { ease, mix } from './view'

interface Pulled {
  /** The cell, a place in `Cells`. */
  cell: number
  at: Point
  size: number
  by: Point
  /** When it was let go. */
  since: number
}

/** What is near leans towards the pointer: so much of the way, and not at once. */
const LEANS = 0.35
const LEANS_IN = 7
/** A pointer that went no farther than this part of the reach is still there: about a pixel. */
const LEANS_SAME = 0.02

/** Seconds in which a folder goes back that was not to be moved. */
const BACK = 0.3

const NONE: Point = [0, 0, 0]

export class Hand {
  /** What pulls just now, for `bent`. */
  readonly pulls = new Float32Array(MOST_PULLS * PULL)
  count = 0
  /** Where folders are that were moved, away from their own place, by `Region.key`. */
  readonly folders = new Map<string, Point>()
  private all: Pulled[] = []
  private inHand: Pulled | null = null
  private folder: string | null = null
  /** Where the folder was that is in the hand, as a way from its own place. */
  private taken = NONE
  /** A folder on its way back to there. */
  private back: { key: string; from: Point; to: Point; since: number } | null = null
  private leans: { at: Point; reach: number; much: number; to: number } | null = null
  /** It leans towards another place than the one that was put. */
  private leansNew = false

  /** What is in the hand. */
  get holds(): 'note' | 'folder' | null {
    return this.inHand ? 'note' : this.folder !== null ? 'folder' : null
  }

  /** The note that is in the hand, or -1. */
  get cell(): number {
    return this.inHand?.cell ?? -1
  }
  /** Whether something moves without being moved. */
  get swings(): boolean {
    return this.leansNew || this.back !== null || this.all.some((one) => one !== this.inHand) || (this.leans !== null && this.leans.much !== this.leans.to)
  }

  /** Takes hold of a neuron of this size that would be `at` this place if nothing pulled at it. */
  takeNote(cell: number, at: Point, size: number, time: number): void {
    // One that swings is caught where it is.
    const old = this.all.find((one) => one.cell === cell)
    const part = old ? swing(time - old.since) : 0
    this.all = this.all.filter((one) => one !== old).slice(-(MOST_PULLS - 2))
    this.inHand = { cell, at, size, by: (old?.by ?? NONE).map((one) => one * part) as Point, since: Infinity }
    this.all.push(this.inHand)
    this.put(time)
  }
  /** Takes hold of a folder. `away`: how far it is from its own place just now, besides what is known here. */
  takeFolder(key: string, away = NONE): void {
    if (this.back?.key === key) this.back = null
    this.folder = key
    this.taken = this.folders.get(key) ?? NONE
    if (away.some((one) => one !== 0)) this.folders.set(key, add(this.taken, away))
  }
  /** The note in the hand would be there now if nothing pulled at it. */
  from(at: Point, time: number): void {
    if (!this.inHand) return
    this.inHand.at = at
    this.put(time)
  }
  /** It goes on by so much. */
  pull(by: Point, time: number): void {
    if (this.inHand) this.inHand.by = add(this.inHand.by, by)
    else if (this.folder !== null) this.folders.set(this.folder, add(this.folders.get(this.folder) ?? NONE, by))
    this.put(time)
  }
  /** Lets go. Gives the key of a folder that was moved. When it was not `meant` to be moved it goes back to where it was taken. */
  letGo(time: number, still: boolean, meant = true): string | null {
    const { folder, inHand, taken } = this
    this.folder = this.inHand = null
    if (inHand) {
      inHand.since = time
      if (still) this.all = this.all.filter((one) => one !== inHand)
    }
    this.put(time)
    const by = folder === null ? undefined : this.folders.get(folder)
    if (folder === null || !by || by.every((one, j) => one === taken[j])) return null
    if (meant) return folder
    this.back = { key: folder, from: by, to: taken, since: still ? -Infinity : time }
    return null
  }

  /** What is within `reach` of this place leans towards it. Null: towards nothing. */
  lean(at: Point | null, reach = 0): void {
    const { leans } = this
    if (!at) {
      if (leans) leans.to = 0
    } else if (!leans || leans.to === 0 || Math.hypot(...at.map((one, j) => one - leans.at[j]!), reach - leans.reach) > reach * LEANS_SAME) {
      this.leans = { at, reach, much: leans?.much ?? 0, to: LEANS }
      this.leansNew = true
    }
  }

  /** The network is another one: what was moved has its place there, and its cells are in other places of the list. */
  arrive(came: ReadonlyMap<number, number>): void {
    this.folders.clear()
    this.back = null
    for (const one of this.all) one.cell = came.get(one.cell) ?? -1
  }

  /** False when nothing moved. */
  advance(seconds: number, time: number, still: boolean): boolean {
    const { leans, back } = this
    if (!this.swings && !this.inHand) return false
    this.leansNew = false
    if (back) {
      const part = still ? 1 : ease(0, BACK, time - back.since)
      if (part < 1) this.folders.set(back.key, back.from.map((one, j) => mix(one, back.to[j]!, part)) as Point)
      else {
        // At its own place it is like any other.
        if (back.to.some((one) => one !== 0)) this.folders.set(back.key, back.to)
        else this.folders.delete(back.key)
        this.back = null
      }
    }
    this.all = this.all.filter((one) => one === this.inHand || (!still && time - one.since < SWINGS))
    if (leans) {
      leans.much = still || Math.abs(leans.to - leans.much) < 0.004 ? leans.to : leans.much + (leans.to - leans.much) * (1 - Math.exp(-seconds * LEANS_IN))
      if (leans.much === 0 || still) this.leans = null
    }
    this.put(time)
    return true
  }

  private put(time: number): void {
    const pulls = this.all.map(({ at, size, by, since }): Pull => {
      const part = since === Infinity ? 1 : swing(time - since)
      // The reach stays that of the whole way: so all of it swings as one.
      return { at, reach: reachOf(by), body: size, by: by.map((one) => one * part) as Point, near: 0 }
    })
    const { leans } = this
    if (leans) pulls.push({ at: leans.at, reach: leans.reach, body: 0, by: NONE, near: leans.much })
    this.count = putPulls(pulls, this.pulls)
  }

  /** Bends a place as everything around it is bent now. */
  bend(at: number[]): void {
    bent(at, this.pulls, this.count)
  }
}

const add = (a: Point, b: Point): Point => [a[0] + b[0], a[1] + b[1], a[2] + b[2]]
