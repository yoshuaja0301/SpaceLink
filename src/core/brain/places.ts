/**
 * SpaceLink — where every note is: folders are regions of the folds, and notes
 * stand on their crowns.
 *
 * The place of a note is made of its path, so it is the same on every device
 * and stays when other notes come and go.
 */
import type { NotePath } from '../../types'
import { groundOf, spotAt } from './ground'
import type { Ground } from './ground'
import { clamp, dice, hash, lengthOf, mix, smooth } from './numbers'
import { regionsOf } from './regions'
import type { Regions } from './regions'
import type { Shape } from './shape'
import { arcsOf, drawnFirst, fibresOf, pulled } from './ways'
import type { Fibres } from './ways'

/** One vault, as one viewer sees it. Plain numbers and names, so that a worker can be given it. */
export interface BrainInput {
  paths: readonly NotePath[]
  /** Two numbers a link, both places in `paths`. */
  links: Uint32Array
  /** The folder of the memory, `''` for none. */
  memory: string
}

export type Point = [number, number, number]

export interface Region {
  /** What it is called on the screen: the folder, `Not in a folder` or `Other folders`. */
  name: string
  /** Null for the notes beside the folders, and for the small folders that share a region. */
  folder: string | null
  side: 'left' | 'right' | 'memory'
  /** Inside the brain: the ways of its notes come together here. */
  middle: Point
  /** On the skin, where the line from its name ends, and the way out from there. */
  mark: Point
  up: Point
  /** Only where one folder has so many of the notes that it is on both halves: the same for its right part. */
  right?: { middle: Point; mark: Point; up: Point }
  /** A number for `toneOf`. Two regions beside each other never have the same. */
  tone: number
  /** Its notes. */
  count: number
}

/** All places and ways are those of the full size: `grow` is for whoever draws it. */
export interface Brain {
  paths: readonly NotePath[]
  /** Every link once, whichever of the two notes has it. Those that are drawn come first. */
  links: Uint32Array
  regions: Region[]
  /** The region of each note, a place in `regions`. */
  region: Uint8Array
  /** The region of each point of the skin, or `NO_REGION`. */
  skin: Uint8Array
  /** Four numbers a note: x, y, z and its size. */
  at: Float32Array
  /** Four numbers a note: the way out, and one from 0 to 1 of its own, so that no two neurons look alike. */
  up: Float32Array
  /** One way a link, as many as `fibres.ends` has. */
  fibres: Fibres
  /** The links between two folders as arcs. Their `ends` are places in `regions`. */
  bundles: Fibres
  /** How many links each arc of `bundles` stands for. */
  many: Uint32Array
  /** With few notes the brain is smaller (1: full size) and its folds shallower (1: full depth). */
  grow: number
  folded: number
  /** How far its skin is moved, so that the little brain does not cut into the halves. The notes in it are moved already. */
  little: Point
}

/** Every region has at least so many spots. */
const FEWEST = 12

/** With this many notes the brain has its full size. */
const GROWN = 30

/** Where the little brain goes while the folds are shallow: one sees through them, and it would be seen inside the halves. */
const UNFOLDED: Point = [0, -0.16, -0.04]

export function brainOf(shape: Shape, input: BrainInput): Brain {
  const { paths, memory } = input
  const ground = groundOf(shape)
  const { regions, region, skin, sizes } = regionsOf(shape, ground, paths, memory)
  const each = eachOnce(paths, input.links)
  const degrees = degreesOf(paths.length, each)
  const links = drawnFirst(each, degrees)
  const part = Math.min(1, paths.length / GROWN)
  const { at, up } = placesOf(shape, ground, paths, { regions, region, skin, sizes }, degrees)
  const placed = { paths, links, regions, region, skin, at, up }
  const arcs = arcsOf(placed)
  const folded = 0.15 + 0.85 * smooth(0.02, 0.65, part)
  const lower = Math.min(1, (1 - folded) * 1.8)
  const brain: Brain = {
    ...placed,
    fibres: fibresOf(placed, arcs),
    bundles: arcs.bundles,
    many: arcs.many,
    grow: 0.52 + 0.48 * Math.cbrt(part),
    folded,
    little: [0, UNFOLDED[1] * lower, UNFOLDED[2] * lower],
  }
  if (folded < 1) moveLittle(brain)
  return brain
}

/** All that is in the little brain goes with its skin. */
function moveLittle({ regions, region, at, fibres, bundles, little }: Brain): void {
  const inLittle = (one: number): boolean => regions[one]!.side === 'memory'
  const moved = (place: Point): Point => [place[0] + little[0], place[1] + little[1], place[2] + little[2]]
  region.forEach((one, note) => {
    if (inLittle(one)) little.forEach((by, j) => (at[note * 4 + j]! += by))
  })
  // New places: a region of the memory has the same ones every time.
  for (const one of regions) if (one.side === 'memory') Object.assign(one, { middle: moved(one.middle), mark: moved(one.mark) })
  pulled(fibres, (note) => inLittle(region[note]!), little)
  pulled(bundles, inLittle, little)
}

/** The links without those that are there twice, from a note to itself or to nowhere. */
function eachOnce(paths: readonly NotePath[], links: Uint32Array): Uint32Array {
  const count = paths.length
  const seen = new Set<number>()
  const own = new Uint32Array(links.length)
  let end = 0
  for (let i = 0; i + 1 < links.length; i += 2) {
    const a = links[i]!
    const b = links[i + 1]!
    if (a === b || a >= count || b >= count) continue
    // The order of the two says nothing, so it is that of their names, whoever has the link.
    const [one, two] = paths[a]! < paths[b]! ? [a, b] : [b, a]
    const key = one * count + two
    if (seen.has(key)) continue
    seen.add(key)
    own[end++] = one
    own[end++] = two
  }
  return own.slice(0, end)
}

function degreesOf(count: number, links: Uint32Array): Uint32Array {
  const degrees = new Uint32Array(count)
  for (const note of links) degrees[note]!++
  return degrees
}

/** How large a neuron is: smaller where there are many, but never so small that it is not there, and large where a whole brain has only a few. */
export const sizeOf = (notes: number, links: number): number => {
  const few = clamp(Math.log(100 / notes) / Math.log(100 / 12), 0, 1)
  return 0.0205 * clamp((900 / notes) ** 0.3, 0.42, 1.15 + 1.05 * few) * (0.55 + Math.min(1.75, Math.sqrt(links) * 0.3))
}

/** A number that has no other use: `mix` of a note's number and this times 0, 1, 2 … gives the spots it would like. */
const NEXT = 0x9e3779b1

/**
 * Of a few spots a note would like, it gets the free one that keeps the notes
 * spread most evenly. When two want the same, the one with the lower number has
 * it, so it does not matter which came first. The spots it would like are the
 * same wherever the regions end: a note moves only when its own is taken away.
 */
function placesOf(shape: Shape, ground: Ground, paths: readonly NotePath[], { region, skin, sizes, regions }: Regions, degrees: Uint32Array): Pick<Brain, 'at' | 'up'> {
  const count = paths.length
  const { spots, rank } = ground
  const all = rank.length
  const owner = new Uint8Array(all)
  for (let spot = 0; spot < all; spot++) owner[spot] = skin[spots[spot * 2]!]!
  giveSpots(shape, ground, regions, owner)
  const own: number[][] = regions.map(() => [])
  owner.forEach((one, spot) => own[one]?.push(spot))
  const inHalves = regions.reduce((sum, { side }, index) => sum + (side === 'memory' ? 0 : sizes[index]!), 0)
  /** How many spots a note may choose from: fewer where there are many notes. */
  const choices = regions.map(({ side }, index) => {
    const each = side === 'memory' ? ground.onLittle / sizes[index]! : ground.onHalves / inHalves
    return Math.max(2, 2 ** Math.round(Math.log2(each / 1.4)))
  })
  const numbers = Uint32Array.from(paths, (path) => hash(path))
  const order = Array.from(paths.keys()).sort((a, b) => numbers[a]! - numbers[b]! || (paths[a]! < paths[b]! ? -1 : 1))
  const taken = new Uint8Array(all)
  const at = new Float32Array(count * 4)
  const up = new Float32Array(count * 4)
  for (const note of order) {
    const mine = region[note]!
    const number = numbers[note]!
    const spot = spotFor(number, mine, choices[mine]!, own[mine]!, { owner, rank, taken })
    const random = dice(hash(paths[note]!, 5))
    const { x, y, z, out } = spotAt(shape, ground, spot)
    const place = [x, y, z]
    // Where there are more notes than spots, two share one, a little apart.
    const loose = taken[spot] ? 0.026 : 0.008
    taken[spot] = 1
    for (let j = 0; j < 3; j++) {
      at[note * 4 + j] = place[j]! + out[j]! * 0.006 + (random() - 0.5) * loose
      up[note * 4 + j] = out[j]!
    }
    at[note * 4 + 3] = sizeOf(count, degrees[note]!)
    up[note * 4 + 3] = random()
  }
  return { at, up }
}

/** A region so small that it has no crown gets the ones that are nearest. */
function giveSpots(shape: Shape, ground: Ground, regions: readonly Region[], owner: Uint8Array): void {
  const has = new Uint32Array(regions.length)
  for (const one of owner) if (one < has.length) has[one]!++
  regions.forEach(({ side, mark }, index) => {
    for (let missing = FEWEST - has[index]!; missing > 0; missing--) {
      let best = -1
      let least = Infinity
      for (let spot = 0; spot < owner.length; spot++) {
        const from = owner[spot]!
        if (from === index || (has[from] ?? 0) <= FEWEST) continue
        const { x, y, z } = spotAt(shape, ground, spot)
        const far = lengthOf(x - mark[0], y - mark[1], z - mark[2]) + (x > 0 === (side === 'left') ? 0 : 9)
        if (far < least) [least, best] = [far, spot]
      }
      if (best < 0) return
      has[owner[best]!]!--
      owner[best] = index
    }
  })
}

interface Spots {
  owner: Uint8Array
  rank: Uint16Array
  taken: Uint8Array
}

function spotFor(number: number, region: number, choices: number, own: readonly number[], { owner, rank, taken }: Spots): number {
  const all = rank.length
  // Not one spot in all of the brain is left for this region. Then the note is anywhere, but it is.
  if (own.length === 0) return number % all
  let best = -1
  // So many that a region has given all its choices several times over.
  const most = Math.ceil((all / own.length) * choices * 4) + 64
  for (let k = 0, seen = 0; k < most && (seen < choices || best < 0); k++) {
    const spot = mix(number + Math.imul(k, NEXT)) % all
    if (owner[spot] !== region) continue
    seen++
    if (!taken[spot] && (best < 0 || rank[spot]! < rank[best]!)) best = spot
  }
  if (best >= 0) return best
  const first = number % own.length
  for (let k = 0; k < own.length; k++) {
    const spot = own[(first + k) % own.length]!
    if (!taken[spot]) return spot
  }
  return own[first]!
}
