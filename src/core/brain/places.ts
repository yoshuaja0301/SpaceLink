/**
 * SpaceLink — where every note is: a folder is one large nerve cell, and its
 * notes are small ones at the ends of its arms.
 *
 * The place of a note is made of its path, so it is the same on every device
 * and stays when other notes come and go.
 */
import type { NotePath } from '../../types'
import { armsOf, drawnArms, grow } from './arms'
import type { Arm, Arms, End } from './arms'
import { cordsOf, pairsOf } from './bundle'
import type { Cords } from './bundle'
import { crowdOf, lobesOf, placeIn, slotsFor } from './cell'
import { ABOVE, KINDS, LENS, NODS, SWAYS, kindOf } from './known'
import { anyWay, clamp, dice, hash, lengthOf, smooth } from './numbers'
import { regionsOf } from './regions'
import { twigsOf } from './twigs'

/** A cell that was put somewhere by hand. */
export interface Moved {
  /** `Region.key`. */
  key: string
  /** Where its body is to be. */
  at: Point
}

/** One vault, as one viewer sees it. Plain numbers and names, so that a worker can be given it. */
export interface BrainInput {
  paths: readonly NotePath[]
  /** Two numbers a link, both places in `paths`. */
  links: Uint32Array
  /** The folder of the memory, `''` for none. */
  memory: string
  /** Cells that were put somewhere by hand, the last one last. Those of folders that are not there count for nothing. */
  moved?: readonly Moved[]
}

export type Point = [number, number, number]

/** One large cell: a folder, the memory, the notes beside the folders, or small folders together. */
export interface Region {
  /** The same as long as the folder is called the same, and never that of another one. */
  key: string
  /** What it is called on the screen: the folder, `Not in a folder` or `Other folders`. */
  name: string
  /** Null for the notes beside the folders, and for the small folders that share a region. */
  folder: string | null
  kind: 'folder' | 'memory' | 'loose' | 'others'
  /** Where its body is. */
  at: Point
  /** How far from there its notes are at most, about. */
  reach: number
  /** Half of how wide its body is. */
  body: number
  /** A number for `toneOf`. Two regions beside each other never have the same. */
  tone: number
  /** Its notes. */
  count: number
}

/** The points of the arms of one cell, to find ways along them. */
export interface Branches {
  /** Three numbers a point, away from the body. The first one is the body. */
  at: Float32Array
  /** The point before each on the way to the body, -1 for the body. */
  parent: Int32Array
}

export interface Brain {
  paths: readonly NotePath[]
  /** Every link once, whichever of the two notes has it. */
  links: Uint32Array
  regions: Region[]
  /** The region of each note, a place in `regions`. */
  region: Uint8Array
  /** Four numbers a cell, x, y, z and size: first the notes, and after them the bodies of the regions. */
  at: Float32Array
  /**
   * Four numbers a cell, in the same order: one from 0 to 1 of its own, so that no
   * two look alike, its region, how much it stands out by its links (0 to 0.75, a
   * body 1), and 1 for the body of the memory.
   */
  own: Float32Array
  /** The arms of each region, and the point of them that each note is at. */
  trees: Branches[]
  node: Int32Array
  arms: Arms
  cords: Cords
  /** What all of it takes: from the left to the right, and from below to above. */
  box: [number, number, number, number]
}

/** Half of how wide a note is: larger with more links. */
export const sizeOf = (notes: number, links: number): number => 0.0185 * crowdOf(notes) * (0.46 + Math.min(2.3, 0.1 * links + 0.22 * Math.sqrt(links)))

/** Half of how wide the body of a region is. */
function bodyOf(notes: number, count: number, reach: number, isMemory: boolean): number {
  const size = (isMemory ? 0.1 : 0.076) * clamp(0.8 + count / 240, 0.8, 1.25) * clamp(crowdOf(notes), 0.9, 1.3)
  // A small cell beside a very large one has a smaller body too, and one that reaches very far a larger one.
  return size * clamp(reach / 0.43, 0.65, 1) * clamp((reach / 0.8) ** 0.7, 1, 1.4)
}

/** Each cell has at least so many arms. Those without a note are still free, as young neurons have them. */
const ARMS = 22
const MEMORY_ARMS = 30

export function brainOf(input: BrainInput): Brain {
  const { paths, memory, moved } = input
  const count = paths.length
  const { regions, region } = regionsOf(paths, memory, moved)
  const links = eachOnce(paths, input.links)
  const degrees = degreesOf(count, links)
  const at = new Float32Array((count + regions.length) * 4)
  const own = new Float32Array((count + regions.length) * 4)
  const node = new Int32Array(count)
  const inside: number[][] = regions.map(() => [])
  region.forEach((one, note) => inside[one]!.push(note))
  const arms: Arm[] = []
  const thin = 0.0034 * clamp((600 / count) ** 0.24, 0.5, 1.6)
  const trees = regions.map((one, r): Branches => {
    const isMemory = one.kind === 'memory'
    const { reach, at: middle } = one
    one.body = bodyOf(count, one.count, reach, isMemory)
    const notes = inside[r]!
    const tree = grow(endsOf(one, notes.map((note) => paths[note]!)), { direct: isMemory ? 0.75 : 0.5, step: reach * 0.085 })
    notes.forEach((note, k) => {
      const i = tree.node[k]!
      node[note] = i
      at.set([middle[0] + tree.at[i * 3]!, middle[1] + tree.at[i * 3 + 1]!, middle[2] + tree.at[i * 3 + 2]!, sizeOf(count, degrees[note]!)], note * 4)
      own.set([hash(paths[note]!, 9) / 2 ** 32, r, 0.75 * smooth(0, 11, degrees[note]!), 0], note * 4)
    })
    at.set([...middle, one.body], (count + r) * 4)
    own.set([hash(one.key, 9) / 2 ** 32, r, 1, isMemory ? 1 : 0], (count + r) * 4)
    for (const arm of armsOf(tree, r, middle, { thin, body: one.body, reach }, dice(hash(one.key, 22)))) arms.push(arm)
    return { at: tree.at, parent: tree.parent }
  })
  return { paths, links, regions, region, at, own, trees, node, arms: drawnArms(arms), cords: cordsOf(regions, pairsOf(region, links)), box: boxOf(regions, at, own) }
}

/** What the arms of a cell grow to: its notes, and where it has few of them some free ends. */
function endsOf({ key, folder, kind, reach }: Region, paths: readonly NotePath[]): End[] {
  const isMemory = kind === 'memory'
  const lobes = lobesOf(key)
  const place = (slot: number): Point => placeIn(slot, lobes, isMemory).map((one) => one * reach) as Point
  const slots = slotsFor(paths, folder?.length)
  const ends = paths.map((path, i): End => ({ at: place(slots[i]!), seed: hash(path, 7), isFree: false }))
  const taken = new Set(slots)
  const random = dice(hash(key, 23))
  let slot = hash(key, 5) % 40
  for (let k = paths.length; k < (isMemory ? MEMORY_ARMS : ARMS); k++) {
    while (taken.has(slot)) slot++
    const to = place(slot++)
    const far = 0.5 + 0.3 * random()
    const any = anyWay(random)
    // Each of them parts once more at its end, to both sides and about as far out: else one would grow from the tip of the other, as a hook.
    const back = to.reduce((sum, one, j) => sum + one * any[j]!, 0) / (lengthOf(...to) ** 2 || 1)
    const way = any.map((one, j) => one - to[j]! * back)
    for (const side of [-1, 1]) {
      ends.push({ at: to.map((one, j) => one * (far + side * 0.02) + side * way[j]! * reach * 0.12) as Point, seed: hash(key, 100 + k * 2 + side), isFree: true })
    }
  }
  return ends
}

/** So many times as far as half of how wide the body of a note is its arms go, by which kind of them it has. */
const ARMS_GO = Array.from({ length: KINDS }, (_, kind) => Math.max(...twigsOf(kind, true).flatMap(({ points }) => points.map(([x, y, z]) => lengthOf(x, y, z)))))
/** How wide the picture is for its height, about, and how much of that is for names and buttons. */
const ASPECT = 1.6
const LEFT_FREE = 0.15

/** Around all cells with their arms, as one sees them while they sway: what is nearer to the eye looks larger, and stands farther from the middle. */
function boxOf(regions: readonly Region[], at: Float32Array, own: Float32Array): Brain['box'] {
  let box: Brain['box'] = [-1, 1, -0.6, 0.6]
  if (regions.length === 0) return box
  // First as if all of it were equally far away, and then twice as one sees that.
  let away = Infinity
  for (let k = 0; k < 3; k++) {
    const middle = [(box[0] + box[1]) / 2, (box[2] + box[3]) / 2]
    const next: Brain['box'] = [Infinity, -Infinity, Infinity, -Infinity]
    const add = (x: number, y: number, z: number, far: number, yaw: number, pitch: number): void => {
      const [across, up] = [x - middle[0]!, y - middle[1]!]
      const near = z + across * yaw
      const larger = 1 / (1 - (near + up * pitch) / away)
      const [a, b] = [middle[0]! + (across - z * yaw) * larger, middle[1]! + (up - near * pitch) * larger]
      next[0] = Math.min(next[0], a - far * larger)
      next[1] = Math.max(next[1], a + far * larger)
      next[2] = Math.min(next[2], b - far * larger)
      next[3] = Math.max(next[3], b + far * larger)
    }
    for (const yaw of [-SWAYS, SWAYS]) {
      for (const pitch of [ABOVE - NODS, ABOVE + NODS]) {
        for (const { at: [x, y, z], reach } of regions) add(x, y, z, reach * 1.04 + 0.03, yaw, pitch)
        for (let o = 0; o < at.length; o += 4) add(at[o]!, at[o + 1]!, at[o + 2]!, at[o + 3]! * ARMS_GO[kindOf(own[o]!)]!, yaw, pitch)
      }
    }
    box = next
    away = Math.max(box[3] - box[2], (box[1] - box[0]) / ASPECT) / (1 - LEFT_FREE) / 2 / LENS
  }
  return box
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
