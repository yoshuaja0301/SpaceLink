/**
 * SpaceLink — which cells there are: one for each folder, and the memory of the
 * AI apps in the middle of them. The more notes a folder has, the farther its
 * cell reaches.
 *
 * All of it is made of names and numbers of the notes this viewer has. So it is
 * the same on every device, and whoever may not see a folder has a network in
 * which that folder never was.
 */
import type { NotePath } from '../../types'
import { crowdOf } from './cell'
import { MOST_REGIONS, topOf } from './known'
import { clamp, hash, lengthOf, mix } from './numbers'
import type { Moved, Point, Region } from './places'
import { standsOf } from './stands'
import type { Cell } from './stands'

/** Tones of folders, `toneOf` has so many. After them comes the one of the memory. */
export const TONES = 10
export const MEMORY_TONE = TONES

export interface Regions {
  regions: Region[]
  /** The region of each note, a place in `regions`. */
  region: Uint8Array
}

/**
 * The size of a folder in steps of one and a half, so that a cell grows only when
 * its folder has really grown.
 */
export function stepOf(count: number): number {
  let step = 1.5 ** 3
  // Halfway between two steps, as steps are counted: by how many times larger.
  while (step * Math.sqrt(1.5) < count) step *= 1.5
  return step
}

interface Folder {
  /** Never the same for two of them. A folder's own name has no `/` in it. */
  key: string
  name: string
  folder: string | null
  memory: boolean
  count: number
  size: number
  index: number
}

const LOOSE = ''
const OTHERS = '/others'
const MEMORY = '/memory'

/** The regions there are, and which of them each note is in. */
function foldersOf(paths: readonly NotePath[], memory: string): { folders: Folder[]; region: Uint8Array } {
  const inMemory = `${memory}/`
  const keys = paths.map((path) => (memory !== '' && path.startsWith(inMemory) ? MEMORY : topOf(path)))
  const counts = new Map<string, number>()
  for (const key of keys) counts.set(key, (counts.get(key) ?? 0) + 1)
  const own = [...counts.keys()].filter((key) => key !== LOOSE && key !== MEMORY)
  const room = MOST_REGIONS - (counts.has(LOOSE) ? 1 : 0) - (counts.has(MEMORY) ? 1 : 0)
  if (own.length > room) {
    own.sort((a, b) => stepOf(counts.get(b)!) - stepOf(counts.get(a)!) || (a < b ? -1 : 1))
    let others = 0
    for (const key of own.splice(room - 1)) {
      others += counts.get(key)!
      counts.delete(key)
    }
    counts.set(OTHERS, others)
  }
  // One or two notes in a large vault get a region one can see, too.
  const least = stepOf(paths.length) * 0.004
  const folders = [...counts].map(([key, count]): Folder => {
    const folder = key === MEMORY ? memory : key === LOOSE || key === OTHERS ? null : key
    const name = folder === null ? (key === LOOSE ? 'Not in a folder' : 'Other folders') : folder.slice(folder.lastIndexOf('/') + 1)
    return { key, name, folder, memory: key === MEMORY, count, size: Math.max(stepOf(count), least), index: 0 }
  })
  // Two that would be called the same: the whole path of one that has a longer one, and a folder that is called as one of ours in quotes.
  const alike = (one: Folder): boolean => folders.some((other) => other !== one && other.name === one.name)
  for (const one of folders) if (one.folder !== null && alike(one)) one.name = one.folder !== one.name ? one.folder : folders.some(({ folder, name }) => folder === null && name === one.name) ? `"${one.name}"` : one.name
  // By name, and those that are no folder after them.
  folders.sort((a, b) => Number(a.folder === null) - Number(b.folder === null) || (a.name === b.name ? (a.key < b.key ? -1 : 1) : a.name < b.name ? -1 : 1))
  const places = new Map(folders.map((one, index) => [one.key, (one.index = index)]))
  const others = places.get(OTHERS)
  return { folders, region: Uint8Array.from(keys, (key) => places.get(key) ?? others!) }
}

/** How far cells reach at the middle, and none less or more than so many times that. */
const REACH = 0.62
const LEAST = 0.5
const MOST = 2
/** With more notes than so many in the only cell, counted as notes of the usual size, it reaches farther, or it would be one clump. Beside others each has room for some more. */
const FULL = 110

/** How far each cell reaches. The one of the memory is denser. */
function reachesOf(folders: readonly Folder[]): number[] {
  const all = stepOf(folders.reduce((sum, { count }) => sum + count, 0))
  const wide = REACH * clamp((all * crowdOf(all) ** 2) / FULL / folders.length ** 1.35, 1, 5) ** 0.5
  const raw = folders.map(({ size, memory }) => size ** 0.36 * (memory ? 0.8 : 1))
  const middle = raw.reduce((sum, one) => sum + one, 0) / raw.length
  return raw.map((one) => wide * clamp(one / middle, LEAST, MOST))
}

/** Two cells with less than this between them are beside each other. */
const BESIDE = 0.45

export function regionsOf(paths: readonly NotePath[], memory: string, moved: readonly Moved[] = []): Regions {
  const { folders, region } = foldersOf(paths, memory)
  if (folders.length === 0) return { regions: [], region }
  const reaches = reachesOf(folders)
  const cells = folders.map(({ key, memory: isMiddle }, i): Cell => ({ key, reach: reaches[i]!, isMiddle }))
  const own = standsOf(cells)
  // Made of where they stand by themselves, so that none gets another colour by being moved.
  const tones = tonesOf(folders, own, reaches)
  const turns = new Map(moved.map(({ key }, turn) => [key, turn]))
  const isMoved = folders.some(({ key }) => turns.has(key))
  const stands = !isMoved
    ? own
    : standsOf(
        cells.map((cell) => {
          const turn = turns.get(cell.key)
          return turn === undefined ? cell : { ...cell, put: { at: moved[turn]!.at, turn } }
        }),
      )
  const regions = folders.map(({ key, name, folder, memory: isMemory, count }, i): Region => {
    const kind = isMemory ? 'memory' : folder !== null ? 'folder' : key === LOOSE ? 'loose' : 'others'
    return { key, name, folder, kind, at: stands[i]!, reach: reaches[i]!, body: 0, tone: tones[i]!, count }
  })
  return { regions, region }
}

/**
 * Each folder has an order of its own in which it would like the tones, and each
 * gets the first that is free, one folder after the other. Both orders are made of
 * names alone. So it does not matter where a folder stands or how many notes it has,
 * and one that comes takes a tone only from one after it, which then may take that
 * of another: from none in half of all cases, and from one or two in most others.
 *
 * As many as there are tones have all different ones. Where there are more, all
 * but the first few share, though never with one that is beside them: so the first
 * folder that is too many changes the tones of some, and those after it few again.
 */
function tonesOf(folders: readonly Folder[], stands: readonly Point[], reaches: readonly number[]): number[] {
  const numbers = folders.map(({ key }) => hash(key, 3))
  const byName = folders.flatMap(({ memory }, i) => (memory ? [] : [i])).sort((a, b) => numbers[a]! - numbers[b]!)
  const isBeside = (a: number, b: number): boolean => lengthOf(stands[a]![0] - stands[b]![0], stands[a]![1] - stands[b]![1], 0) < reaches[a]! + reaches[b]! + BESIDE
  const likes = numbers.map((number) => {
    const wish = Array.from({ length: TONES }, (_, tone) => mix(number + Math.imul(tone, 0x9e3779b1)))
    return [...wish.keys()].sort((a, b) => wish[a]! - wish[b]!)
  })
  const give = (order: readonly number[], apart: number, anyway?: number): number[] | null => {
    const tones = folders.map(() => MEMORY_TONE)
    for (const [k, i] of order.entries()) {
      const before = order.slice(0, k)
      const tone = likes[i]!.find((one) => before.every((other) => tones[other] !== one || (k >= apart && !isBeside(i, other)))) ?? anyway
      if (tone === undefined) return null
      tones[i] = tone
    }
    return tones
  }
  // With very many beside each other that may not go up, and then those come first that have the most of them.
  return give(byName, byName.length > TONES ? 8 : TONES) ?? give(fewestFirst(byName, isBeside), 0, 0)!
}

/** An order in which each has as few as possible of those beside it before it: the one with the fewest is taken away, again and again. */
function fewestFirst(all: readonly number[], isBeside: (a: number, b: number) => boolean): number[] {
  const left = new Set(all)
  const order: number[] = []
  const has = (index: number): number => [...left].filter((other) => isBeside(index, other)).length
  while (left.size > 0) {
    const next = [...left].reduce((a, b) => (has(b) < has(a) ? b : a))
    left.delete(next)
    order.unshift(next)
  }
  return order
}
