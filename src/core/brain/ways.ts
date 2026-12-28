/** SpaceLink — the way of every link through the brain, and the strands it is drawn with. */
import { WAY } from './known'
import { clamp, dice, hash, lengthOf } from './numbers'
import type { Brain, Point } from './places'
import { fromBrain, fromHalf, fromLittle } from './skull'

/** Links beyond this many are drawn only when a note they belong to is chosen. */
export const MOST_DRAWN = 20_000

/**
 * Lines, ready to be drawn as strips. No colours in them: those come from the
 * notes at the two ends, so another look needs nothing made anew.
 */
export interface Fibres {
  /** Two numbers a line: which it joins. */
  ends: Uint32Array
  /** Four numbers a point: x, y, z, and how far along it is, 0 to 1. */
  data: Float32Array
  /** Places in `data`, 0xffffffff between two strands. The first strand of every line comes first, then the second of every line. */
  strips: Uint32Array
  /** Points of one strand. */
  points: number
  /** Strands of one line. */
  strands: number
  /** How many of `strips` are enough for one strand a line, when less is to be drawn. */
  first: number
  /** `WAY` points a line, x, y, z: the way along which a spark goes. */
  ways: Float32Array
}

export const noFibres = (): Fibres => ({
  ends: new Uint32Array(0),
  data: new Float32Array(0),
  strips: new Uint32Array(0),
  points: 0,
  strands: 0,
  first: 0,
  ways: new Float32Array(0),
})

/** What has to be known of a brain to find a way in it. */
type Placed = Pick<Brain, 'paths' | 'links' | 'regions' | 'region' | 'at' | 'up'>

/** `count` + 1 points of a curve that is pulled towards `points` without going through them, only from the first to the last. */
function curve(points: readonly Point[], count: number, out: Float32Array, from: number): void {
  const first = points[0]!
  const last = points.at(-1)!
  const p = [first, first, ...points, last, last]
  const parts = p.length - 3
  for (let i = 0; i <= count; i++) {
    const u = (i / count) * parts
    const k = Math.min(parts - 1, Math.floor(u))
    const t = u - k
    const s = 1 - t
    const a = (s * s * s) / 6
    const b = (3 * t * t * t - 6 * t * t + 4) / 6
    const c = (-3 * t * t * t + 3 * t * t + 3 * t + 1) / 6
    const d = (t * t * t) / 6
    for (let j = 0; j < 3; j++) out[from + i * 3 + j] = a * p[k]![j]! + b * p[k + 1]![j]! + c * p[k + 2]![j]! + d * p[k + 3]![j]!
  }
}

/** No way goes farther outside than this, but where it begins and ends in its notes. */
const OUTSIDE = 0.014

/** The same curve, held inside the brain. */
function courseIn(points: readonly Point[], count: number, out: Float32Array, from: number): void {
  curve(points, count, out, from)
  for (let i = from + 3; i < from + count * 3; i += 3) {
    const x = out[i]!
    const y = out[i + 1]!
    const z = out[i + 2]!
    if (fromBrain(x, y, z) > OUTSIDE) out.set(held([x, y, z], -Infinity, OUTSIDE), i)
  }
}

/** How far the ways of two links may be apart that go the same way. */
const LOOSE = 0.075

/**
 * The way of a link: down from the note to the middle of its region, over the
 * bridge between the halves when it goes to the other one, to the middle of the
 * other region, and up again. Within a region it stays near the skin.
 */
function courseOf({ at, up, region, regions }: Placed, a: number, b: number, random: () => number, arc: Float32Array | null): Point[] {
  const place = (note: number): Point => [at[note * 4]!, at[note * 4 + 1]!, at[note * 4 + 2]!]
  const under = (note: number, deep: number): Point => [
    at[note * 4]! - up[note * 4]! * deep,
    at[note * 4 + 1]! - up[note * 4 + 1]! * deep,
    at[note * 4 + 2]! - up[note * 4 + 2]! * deep,
  ]
  const near = ([x, y, z]: Point, loose: number): Point => [x + (random() - 0.5) * loose, y + (random() - 0.5) * loose, z + (random() - 0.5) * loose]
  const from = place(a)
  const to = place(b)
  const one = regions[region[a]!]!
  const two = regions[region[b]!]!
  const side = (note: number, { side: half }: { side: string }): number => (half === 'memory' ? 0 : Math.sign(at[note * 4]!))
  const [sideA, sideB] = [side(a, one), side(b, two)]
  if (one === two && sideA === sideB) {
    const deep = 0.06 + lengthOf(from[0] - to[0], from[1] - to[1], from[2] - to[2]) * 0.42
    return [from, near(under(a, deep), LOOSE), near(under(b, deep), LOOSE), to]
  }
  if (arc) {
    // Inside the arc, each at its own place in it, from where it is nearest to one note to where it is nearest to the other.
    const [x, y, z] = [random() - 0.5, random() - 0.5, random() - 0.5]
    const deep = 0.965 - random() * 0.05
    const [begin, end] = [nearestIn(arc, from), nearestIn(arc, to)]
    const along = (part: number): Point => {
      const i = Math.round(begin + (end - begin) * part) * 3
      return [arc[i]! * deep + x * 0.05, arc[i + 1]! * deep + y * 0.05, arc[i + 2]! * deep + z * 0.05]
    }
    return [from, near(under(a, 0.1), LOOSE), along(0.2), along(0.35), along(0.5), along(0.65), along(0.8), near(under(b, 0.1), LOOSE), to]
  }
  const middle = ({ middle: left, right, side: half }: typeof one, on: number): Point => {
    const [x, y, z] = right && on < 0 ? right.middle : left
    return half === 'memory' ? [x + 0.05 * Math.sign(random() - 0.5), y, z] : [x, y, z]
  }
  const hubA = middle(one, sideA)
  const hubB = middle(two, sideB)
  const way = [from, near(under(a, 0.16), LOOSE), near(hubA, LOOSE * 1.4)]
  if (sideA * sideB === -1) {
    const z = clamp((hubA[2] + hubB[2]) * 0.4, -0.34, 0.36)
    const bridge = (side: number): Point => near([side * 0.13, 0.2 - z * z * 0.7, z], LOOSE * 0.6)
    way.push(bridge(sideA), bridge(sideB))
  } else if (sideA * sideB === 0) way.push(near([(sideA || sideB) * 0.09, -0.16, -0.22], LOOSE * 0.5))
  way.push(near(hubB, LOOSE * 1.4), near(under(b, 0.16), LOOSE), to)
  return way
}

/** Which point of a way is nearest to a place. */
function nearestIn(way: Float32Array, [x, y, z]: Point): number {
  let best = 0
  let least = Infinity
  for (let i = 0; i < WAY; i++) {
    const far = lengthOf(way[i * 3]! - x, way[i * 3 + 1]! - y, way[i * 3 + 2]! - z)
    if (far < least) [least, best] = [far, i]
  }
  return best
}

const randomOf = ({ paths }: Placed, a: number, b: number): (() => number) => dice(hash(paths[a]! + paths[b]!))

/** The way of every link, and its strands: several where there are few links, one where there are many. */
export function fibresOf(brain: Placed, arcs: Arcs): Fibres {
  const count = Math.min(brain.links.length / 2, MOST_DRAWN)
  if (count === 0) return noFibres()
  const strands = clamp(Math.round(5200 / count), 1, 4)
  const fine = count < 3000 ? 22 : count < 12_000 ? 16 : 12
  const fibres = room(count, strands, fine + 1)
  fibres.ends.set(brain.links.subarray(0, count * 2))
  for (let line = 0; line < count; line++) {
    const a = brain.links[line * 2]!
    const b = brain.links[line * 2 + 1]!
    const random = randomOf(brain, a, b)
    const arc = arcs.of[line]!
    const course = courseOf(brain, a, b, random, arc < 0 ? null : arcs.bundles.ways.subarray(arc * WAY * 3, (arc + 1) * WAY * 3))
    courseIn(course, WAY - 1, fibres.ways, line * WAY * 3)
    // They part and meet: all begin and end in the notes.
    const apart = ([x, y, z]: Point, i: number): Point =>
      i === 0 || i === course.length - 1 ? [x, y, z] : [x + (random() - 0.5) * 0.045, y + (random() - 0.5) * 0.045, z + (random() - 0.5) * 0.045]
    for (let strand = 0; strand < strands; strand++) putStrand(fibres, line, strand, strand === 0 ? course : course.map(apart))
  }
  return fibres
}

/* ---- between two regions ---- */

/** More pairs would lie on each other. */
const MOST_PAIRS = 24
/** An arc is this far above the skin, and nowhere farther than the other. */
const ABOVE = 0.016
const HIGHEST = 0.05

const between = (a: Point, b: Point, t: number): Point => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t]
const unit = ([x, y, z]: Point): Point => {
  const l = lengthOf(x, y, z) || 1
  return [x / l, y / l, z / l]
}

/** Where a line from the middle of the brain leaves it, and `above` farther. */
function overSkin([x, y, z]: Point, above: number): Point {
  let t = 1.6
  for (let k = 0; k < 40; k++) {
    const d = Math.min(fromHalf(Math.max(Math.abs(x * t), 0.05), y * t, z * t), fromLittle(x * t, y * t, z * t)) - above
    t -= d * 0.8
    if (Math.abs(d) < 0.001) break
  }
  return [x * t, y * t, z * t]
}

/** Points of an arc while it is made. */
const FINE = 64

/** An arc over the skin from one place to another. */
function arcBetween(from: Point, to: Point, toLittle: boolean): Point[] {
  const a = unit(from)
  const b = unit(to)
  // The farther apart, the more it is led: to the little brain around the back, from one half to
  // the other over the top, else around the outside. Straight on it would go through the brain.
  const apart = 1 - (a[0] * b[0] + a[1] * b[1] + a[2] * b[2])
  const over: Point = toLittle ? [Math.sign(a[0] + b[0]) * 0.3, 0, -0.3] : a[0] * b[0] < 0 ? [0, 0.6, 0] : [Math.sign(a[0]) * 0.4, 0, 0]
  const top = unit([a[0] + b[0] + over[0] * apart, a[1] + b[1] + over[1] * apart, a[2] + b[2] + over[2] * apart])
  let points: Point[] = []
  for (let i = 0; i <= FINE; i++) {
    const t = i / FINE
    points.push(overSkin(unit(between(between(a, top, t), between(top, b, t), t)), ABOVE * Math.min(1, 2.4 * Math.sin(t * Math.PI))))
  }
  // Where one lobe ends and another begins it would jump: drawn taut, and kept near the skin.
  for (let round = 0; round < 40; round++) {
    points = points.map((p, i) => (i === 0 || i === FINE ? p : between(between(points[i - 1]!, points[i + 1]!, 0.5), p, 0.3)))
    if (round % 8 === 7) points = points.map((p) => held(p, ABOVE * 0.6, HIGHEST))
  }
  return evenly(points, WAY).map((p, i) => (i === 0 || i === WAY - 1 ? p : held(p, ABOVE * 0.6, HIGHEST)))
}

/** As many points as asked for on the same line, each as far from the next. */
function evenly(points: readonly Point[], count: number): Point[] {
  const far = [0]
  for (let i = 1; i < points.length; i++) far.push(far[i - 1]! + lengthOf(points[i]![0] - points[i - 1]![0], points[i]![1] - points[i - 1]![1], points[i]![2] - points[i - 1]![2]))
  const all = far.at(-1)!
  let i = 1
  return Array.from({ length: count }, (_, k) => {
    const goal = (k / (count - 1)) * all
    while (i < points.length - 1 && far[i]! < goal) i++
    const step = far[i]! - far[i - 1]!
    return between(points[i - 1]!, points[i]!, step > 0 ? clamp((goal - far[i - 1]!) / step, 0, 1) : 1)
  })
}

/** The point, or the next one that is no deeper than `least` and no farther outside than `most`. */
function held([x, y, z]: Point, least: number, most: number): Point {
  for (let k = 0; k < 3; k++) {
    const d = fromBrain(x, y, z)
    const goal = clamp(d, least, most)
    if (d === goal) break
    const e = 0.004
    const gx = fromBrain(x + e, y, z) - d
    const gy = fromBrain(x, y + e, z) - d
    const gz = fromBrain(x, y, z + e) - d
    const l = (goal - d) / (lengthOf(gx, gy, gz) || 1)
    x += gx * l
    y += gy * l
    z += gz * l
  }
  return [x, y, z]
}

/** What `arcsOf` finds. */
export interface Arcs {
  /** Their `ends` are regions. */
  bundles: Fibres
  /** How many links each stands for. */
  many: Uint32Array
  /** One number a link: the arc it goes in, -1 for none. */
  of: Int16Array
}

/**
 * The arcs between the regions that have the most links with each other, one to
 * three a pair. An arc begins and ends where its links do, in the middle of
 * their notes: one that stands for a single link goes from note to note.
 */
export function arcsOf({ links, region, regions, at }: Placed): Arcs {
  const pairs = new Map<number, number[]>()
  for (let link = 0; link < links.length / 2; link++) {
    const a = region[links[link * 2]!]!
    const b = region[links[link * 2 + 1]!]!
    if (a === b) continue
    const pair = Math.min(a, b) * 256 + Math.max(a, b)
    const own = pairs.get(pair)
    if (own) own.push(link)
    else pairs.set(pair, [link])
  }
  const of = new Int16Array(links.length / 2).fill(-1)
  const arcs: { a: number; b: number; way: Point[]; many: number }[] = []
  for (const [pair, all] of [...pairs].sort((x, y) => y[1].length - x[1].length || x[0] - y[0]).slice(0, MOST_PAIRS)) {
    const a = pair >> 8
    const b = pair & 255
    const count = all.length > 30 ? 3 : all.length > 8 ? 2 : 1
    /** The note of a link in the region `one`. */
    const noteIn = (link: number, one: number): number => links[region[links[link * 2]!] === one ? link * 2 : link * 2 + 1]!
    // From the forehead to the back, so that the arcs of a pair lie beside each other.
    const far = (link: number): number => at[noteIn(link, a) * 4 + 2]! + at[noteIn(link, b) * 4 + 2]!
    all.sort((x, y) => far(y) - far(x) || x - y)
    for (let k = 0; k < count; k++) {
      const own = all.slice(Math.round((k * all.length) / count), Math.round(((k + 1) * all.length) / count))
      const middle = (one: number): Point => {
        const sum: Point = [0, 0, 0]
        for (const link of own) for (let j = 0; j < 3; j++) sum[j]! += at[noteIn(link, one) * 4 + j]! / own.length
        return sum
      }
      for (const link of own) of[link] = arcs.length
      arcs.push({ a, b, way: arcBetween(middle(a), middle(b), regions[a]!.side === 'memory' || regions[b]!.side === 'memory'), many: own.length })
    }
  }
  const bundles = arcs.length === 0 ? noFibres() : room(arcs.length, 1, WAY)
  arcs.forEach(({ a, b, way }, line) => {
    bundles.ends.set([a, b], line * 2)
    way.forEach((p, i) => {
      bundles.ways.set(p, (line * WAY + i) * 3)
      bundles.data.set([...p, i / (WAY - 1)], (line * WAY + i) * 4)
    })
  })
  return { bundles, many: Uint32Array.from(arcs, ({ many }) => many), of }
}

/** Empty fibres with their strips, which are the same whatever the ways are. */
function room(count: number, strands: number, points: number): Fibres {
  const strips = new Uint32Array(count * strands * (points + 1))
  let end = 0
  for (let strand = 0; strand < strands; strand++) {
    for (let line = 0; line < count; line++) {
      const from = (line * strands + strand) * points
      for (let i = 0; i < points; i++) strips[end++] = from + i
      strips[end++] = 0xffffffff
    }
  }
  return {
    ends: new Uint32Array(count * 2),
    data: new Float32Array(count * strands * points * 4),
    strips,
    points,
    strands,
    first: count * (points + 1),
    ways: new Float32Array(count * WAY * 3),
  }
}

const points = new Float32Array(WAY * 3)

function putStrand({ data, points: many, strands }: Fibres, line: number, strand: number, course: readonly Point[]): void {
  courseIn(course, many - 1, points, 0)
  const from = (line * strands + strand) * many
  for (let i = 0; i < many; i++) {
    data.set(points.subarray(i * 3, i * 3 + 3), (from + i) * 4)
    data[(from + i) * 4 + 3] = i / (many - 1)
  }
}

/**
 * The way of one link of `brain.links`, `WAY` points. Those beyond the links
 * that are drawn are found when a note they belong to is chosen.
 */
export function wayOf(brain: Placed & Pick<Brain, 'fibres'>, link: number): Float32Array {
  const known = brain.fibres.ways.subarray(link * WAY * 3, (link + 1) * WAY * 3)
  if (known.length > 0) return known
  const a = brain.links[link * 2]!
  const b = brain.links[link * 2 + 1]!
  const way = new Float32Array(WAY * 3)
  courseIn(courseOf(brain, a, b, randomOf(brain, a, b), null), WAY - 1, way, 0)
  return way
}

/** The links in the order in which they are drawn: where there are too many, those of the notes with the most links first. */
export function drawnFirst(links: Uint32Array, degrees: Uint32Array): Uint32Array {
  if (links.length / 2 <= MOST_DRAWN) return links
  const weight = Uint32Array.from({ length: links.length / 2 }, (_, link) => degrees[links[link * 2]!]! + degrees[links[link * 2 + 1]!]!)
  const order = Uint32Array.from(weight.keys()).sort((a, b) => weight[b]! - weight[a]! || a - b)
  const own = new Uint32Array(links.length)
  order.forEach((link, i) => own.set(links.subarray(link * 2, link * 2 + 2), i * 2))
  return own
}

/** Moves the ends that lines have in the region `little`, and what is between less and less. */
export function pulled(fibres: Fibres, inLittle: (end: number) => boolean, by: Point): void {
  const { ends, data, ways, points: many, strands } = fibres
  for (let line = 0; line < ends.length / 2; line++) {
    const a = inLittle(ends[line * 2]!) ? 1 : 0
    const b = inLittle(ends[line * 2 + 1]!) ? 1 : 0
    if (a + b === 0) continue
    for (let i = 0; i < WAY; i++) for (let j = 0; j < 3; j++) ways[(line * WAY + i) * 3 + j]! += by[j]! * (a + (b - a) * (i / (WAY - 1)))
    for (let i = line * strands * many; i < (line + 1) * strands * many; i++) for (let j = 0; j < 3; j++) data[i * 4 + j]! += by[j]! * (a + (b - a) * data[i * 4 + 3]!)
  }
}
