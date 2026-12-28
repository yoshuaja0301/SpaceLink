/**
 * SpaceLink — which folder has which part of the folds. Folders share the skin
 * by their size, and the memory of the AI apps has the little brain.
 *
 * All of it is made of names and numbers of the notes this viewer has. So it is
 * the same on every device, and whoever may not see a folder has a brain in
 * which that folder never was.
 */
import type { NotePath } from '../../types'
import type { Ground } from './ground'
import { NO_REGION, topOf } from './known'
import { hash, lengthOf, lerp } from './numbers'
import type { Point, Region } from './places'
import { coarseOf } from './shape'
import type { Shape } from './shape'
import { fromLittle } from './skull'

/** The names on the picture could not be read with more. */
export const MOST_REGIONS = 40

/** Shades of regions, `toneOf` has so many. */
export const TONES = 10

/** One half may have this part of all notes. More of them only where one folder has more by itself. */
const LARGER_HALF = 0.65

export interface Regions {
  regions: Region[]
  /** The region of each note, a place in `regions`. */
  region: Uint8Array
  /** The region of each point of the skin, or `NO_REGION`. */
  skin: Uint8Array
  /** What each region counts for when room is given out. */
  sizes: number[]
}

/**
 * The size of a folder in steps of one and a half, so that regions change only
 * when a folder has really grown.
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

/** The part of one half that belongs to one folder. */
interface Plot {
  index: number
  size: number
  /** The points nearest to here are its own, and more of them the farther it reaches. */
  at: Point
  reach: number
}

/**
 * Which folders are on which half. Each has a half it would like, made of its
 * name, so that it stays there when others grow. Some give way when one half
 * would have too much; and one that is larger than a half is on both.
 */
function halvesOf(folders: readonly Folder[]): [Plot[], Plot[]] {
  const all = folders.reduce((sum, { size }) => sum + size, 0)
  const plot = ({ key, index }: Folder, size: number, side: number): Plot => {
    // A place of its own to begin at, made of its name.
    const part = (seed: number): number => hash(key, seed) / 2 ** 32
    return { index, size, at: [side === 0 ? 0.55 : -0.55, 0.12 + 0.7 * (part(21) - 0.5), 0.85 - 1.7 * part(22)], reach: 0 }
  }
  const largest = folders.reduce((a, b) => (b.size > a.size ? b : a))
  if (largest.size > LARGER_HALF * all) {
    const others = folders.filter((one) => one !== largest).map((one) => plot(one, one.size, 1))
    return [[plot(largest, all / 2, 0)], [plot(largest, largest.size - all / 2, 1), ...others]]
  }
  const sides = new Map(folders.map((one) => [one, hash(one.key, 7) & 1]))
  const load = [0, 0]
  for (const [{ size }, side] of sides) load[side]! += size
  const order = [...folders].sort((a, b) => hash(a.key, 9) - hash(b.key, 9))
  while (Math.max(load[0]!, load[1]!) > LARGER_HALF * all) {
    const heavy = load[0]! > load[1]! ? 0 : 1
    const more = load[heavy]! - load[1 - heavy]!
    const after = ({ size }: Folder): number => Math.max(load[heavy]! - size, load[1 - heavy]! + size)
    const may = order.filter((one) => sides.get(one) === heavy && one.size < more)
    if (may.length === 0) break
    const goes = may.find((one) => after(one) <= LARGER_HALF * all) ?? may.reduce((a, b) => (after(b) < after(a) ? b : a))
    sides.set(goes, 1 - heavy)
    load[heavy]! -= goes.size
    load[1 - heavy]! += goes.size
  }
  const on = (side: number): Plot[] => order.filter((one) => sides.get(one) === side).map((one) => plot(one, one.size, side))
  return [on(0), on(1)]
}

/** Moving the plots, and only then letting them reach farther or less far. */
const ROUNDS = 40
const LAST_ROUNDS = 20

/** The plot a point belongs to. */
function ownerOf(plots: readonly Plot[], x: number, y: number, z: number): number {
  let owner = 0
  let least = Infinity
  for (let k = 0; k < plots.length; k++) {
    const { at, reach } = plots[k]!
    const dx = x - at[0]
    const dy = y - at[1]
    const dz = z - at[2]
    const far = dx * dx + dy * dy + dz * dz - reach
    if (far < least) {
      least = far
      owner = k
    }
  }
  return owner
}

/**
 * Each plot moves to the middle of what it has, and one that has too little
 * reaches farther, over and over, until each has the part its size asks for.
 * Only what one sees counts: a region down in the slit would have no room for
 * a single note.
 */
function settle(shape: Shape, { open }: Ground, plots: Plot[], from: number): void {
  const all = plots.reduce((sum, { size }) => sum + size, 0)
  const points = Array.from({ length: coarseOf(shape.half) }, (_, i) => i).filter((i) => open[i]).map((i) => i + from)
  const { at } = shape
  const sums = new Float64Array(plots.length * 4)
  for (let round = 0; round < ROUNDS + LAST_ROUNDS; round++) {
    sums.fill(0)
    for (const i of points) {
      const [x, y, z] = [at[i * 3]!, at[i * 3 + 1]!, at[i * 3 + 2]!]
      const k = ownerOf(plots, x, y, z) * 4
      sums[k]! += x
      sums[k + 1]! += y
      sums[k + 2]! += z
      sums[k + 3]!++
    }
    plots.forEach((plot, k) => {
      const has = sums[k * 4 + 3]!
      if (has > 0 && round < ROUNDS) for (let j = 0; j < 3; j++) plot.at[j] = lerp(plot.at[j]!, sums[k * 4 + j]! / has, 0.5)
      plot.reach += (plot.size / all - has / points.length) * 0.5
    })
  }
}

/** The point of a region's skin over its middle, on a crown if there is one. */
function markOf(shape: Shape, skin: Uint8Array, { index, at: [x, y, z] }: Plot, from: number): { mark: Point; up: Point } {
  const w = 1 + 0.35 / lengthOf(x, y, z)
  let best = -1
  let least = Infinity
  for (let i = from; i < from + shape.half; i++) {
    const far = lengthOf(shape.at[i * 3]! - x * w, shape.at[i * 3 + 1]! - y * w, shape.at[i * 3 + 2]! - z * w)
    // One in a valley counts only where nothing else is there, one elsewhere only for a region without a point.
    const worse = (shape.fold[i]! > 0.3 ? 0 : 10) + (skin[i] === index ? 0 : 100)
    if (far + worse < least) {
      least = far + worse
      best = i
    }
  }
  const of = (from: Float32Array): Point => [from[best * 3]!, from[best * 3 + 1]!, from[best * 3 + 2]!]
  return { mark: of(shape.at), up: of(shape.up) }
}

const MEMORY_MARK: { middle: Point; mark: Point; up: Point } = {
  middle: [0, -0.4, -0.44],
  mark: [0.46, -0.52, -0.8],
  up: [0.65, -0.29, -0.7],
}

export function regionsOf(shape: Shape, ground: Ground, paths: readonly NotePath[], memory: string): Regions {
  const { half: n } = shape
  const skin = new Uint8Array(shape.count).fill(NO_REGION)
  const { folders, region } = foldersOf(paths, memory)
  const regions = folders.map(({ name, folder, count }): Region => ({ name, folder, side: 'memory', ...MEMORY_MARK, tone: 0, count }))
  for (const { memory: isMemory, index } of folders) if (isMemory) skin.fill(index, 2 * n, 3 * n)
  const inHalves = folders.filter((one) => !one.memory)
  if (inHalves.length > 0) {
    halvesOf(inHalves).forEach((plots, side) => {
      if (plots.length === 0) return
      const from = side * n
      settle(shape, ground, plots, from)
      for (let i = from; i < from + n; i++) skin[i] = plots[ownerOf(plots, shape.at[i * 3]!, shape.at[i * 3 + 1]!, shape.at[i * 3 + 2]!)]!.index
      for (const plot of plots) {
        const [x, y, z] = plot.at
        const middle: Point = [x * 0.56 + (side === 0 ? 0.05 : -0.05), y * 0.45 - 0.02, z * 0.66]
        const here = { middle, ...markOf(shape, skin, plot, from) }
        const before = regions[plot.index]!
        regions[plot.index] = before.side === 'left' ? { ...before, right: here } : { ...before, side: side === 0 ? 'left' : 'right', ...here }
      }
    })
  }
  putTones(shape, ground, skin, folders, regions)
  return { regions, region, skin, sizes: folders.map(({ size }) => size) }
}

/** Gives each region a tone made of its name, and never the same to two that are beside each other. */
function putTones(shape: Shape, ground: Ground, skin: Uint8Array, folders: readonly Folder[], regions: Region[]): void {
  const { half: n, at } = shape
  const beside = regions.map(() => new Set<number>())
  const meet = (a: number, b: number): void => {
    if (a === b || a === NO_REGION || b === NO_REGION) return
    beside[a]!.add(b)
    beside[b]!.add(a)
  }
  const { first, beside: others } = ground.beside
  const memory = skin[2 * n]!
  for (let i = 0; i < n; i++) {
    for (let k = first[i]!; k < first[i + 1]!; k++) {
      meet(skin[i]!, skin[others[k]!]!)
      meet(skin[i + n]!, skin[others[k]! + n]!)
    }
    const [x, y, z] = [at[i * 3]!, at[i * 3 + 1]!, at[i * 3 + 2]!]
    // The halves are mirrored, so the same number is across the slit.
    if (x < 0.12) meet(skin[i]!, skin[i + n]!)
    if (fromLittle(x, y, z) < 0.06) {
      meet(skin[i]!, memory)
      meet(skin[i + n]!, memory)
    }
  }
  const likes = folders.map(({ key, memory: isMemory }) => (isMemory ? 1 : hash(key, 3) % TONES))
  const byName = folders.map((_, index) => index).sort((a, b) => Number(folders[b]!.memory) - Number(folders[a]!.memory) || hash(folders[a]!.key, 3) - hash(folders[b]!.key, 3))
  // Two tones that follow each other look nearly the same. With many regions there may be no other way.
  const last = fewestFirst(beside)
  const tones = tonesIn(byName, beside, likes, 1) ?? tonesIn(last, beside, likes, 1) ?? tonesIn(byName, beside, likes, 0) ?? tonesIn(last, beside, likes, 0, true)!
  tones.forEach((tone, index) => (regions[index]!.tone = tone))
}

/** With so many tones between those of two that are beside each other. Null when all are taken around one of them, unless `anyway`. */
function tonesIn(order: readonly number[], beside: readonly ReadonlySet<number>[], likes: readonly number[], between: 0 | 1, anyway = false): number[] | null {
  const tones = likes.map(() => -1)
  for (const index of order) {
    const around = new Set<number>()
    for (const other of beside[index]!) for (let k = -between; tones[other]! >= 0 && k <= between; k++) around.add((tones[other]! + k + TONES) % TONES)
    let tone = likes[index]!
    for (let k = 0; around.has(tone) && k < TONES; k++) tone = (tone + 1) % TONES
    if (around.has(tone) && !anyway) return null
    tones[index] = tone
  }
  return tones
}

/** An order in which each has as few as possible of those beside it before it: the one with the fewest is taken away, again and again. */
function fewestFirst(beside: readonly ReadonlySet<number>[]): number[] {
  const left = new Set(beside.keys())
  const order: number[] = []
  const has = (index: number): number => [...beside[index]!].filter((other) => left.has(other)).length
  while (left.size > 0) {
    const next = [...left].reduce((a, b) => (has(b) < has(a) ? b : a))
    left.delete(next)
    order.unshift(next)
  }
  return order
}
