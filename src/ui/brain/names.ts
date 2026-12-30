/**
 * SpaceLink — the names on the brain. Folders stand around it, each with a thin
 * line to its place, as in an atlas. Notes say their name when one is near. The
 * one that is pointed at or chosen always does, and so do those an answer rests
 * on, with their number in it.
 *
 * No two names ever lie on each other, and none leaves the picture: what finds
 * no free place is not shown.
 */
import { colourOf, toneOf } from '../../core/brain/colours'
import type { Look } from '../../core/brain/colours'
import type { Region } from '../../core/brain/places'
import type { Shape } from '../../core/brain/shape'
import { straight } from '../../core/brain/known'
import { displayName } from '../../core/vault/paths'
import type { NotePath } from '../../types'
import type { Lit } from './lit'
import { bodyOf, clamp, ease, mix, project } from './view'
import type { Eye } from './view'

export interface Box {
  x: number
  y: number
  w: number
  h: number
}

interface Seen {
  width: number
  height: number
  /** Points of the screen for one pixel. */
  dense: number
  eye: Eye
  grow: number
}
export interface Around extends Seen {
  zoom: number
  look: Look
  still: boolean
  seconds: number
  /** What lies over the picture: no name stands below it. */
  walls: readonly Box[]
}

interface Lead {
  x: number
  y: number
  /** On the other side of the brain: the line only shows the way there. */
  behind: boolean
  /** Whether such a piece of line comes near enough to the brain to say where it goes. */
  aims?(end: Point): boolean
}

/** What is wanted: a name, and the places where it could stand, the best first. */
interface Want {
  key: string
  kind: 'folder' | 'here' | 'note' | 'loud' | 'source' | 'lately'
  text: string
  /** Beside it, smaller: how many, who it was, or its numbers in an answer. */
  small: string
  colour: string
  note?: NotePath
  region?: number
  w: number
  h: number
  /** Left upper corners. */
  places: Point[]
  /** It may be moved up and down from there until it is free. */
  shifts: number
  /** Where its line ends. */
  lead?: Lead
  seen: number
  /** It belongs to a point, and goes with it. */
  sticks: boolean
}

/** A name that is there. */
interface Name extends Want {
  element: HTMLElement
  line: SVGPathElement | null
  x: number
  y: number
  /** 0 to 1. */
  shown: number
  /** Which of its places it has. */
  place: number
  wanted: boolean
}

const FOLDER_SIZE = 11.5
const SMALL = 11
const NOTE_SIZE = 11.5
const LOUD_SIZE = 12.5
/** From one name to the next. */
const APART = 4
/** Away from the edge of the picture. */
const EDGE = 8
/** At most so many notes say their name. */
export const MOST_NAMES = 60
/** The folders that always have their name, whichever side one looks at. */
const ALWAYS = 4
/** Nearer than this one is among the notes of a few folders. */
const AMONG = 1.7

const hits = (a: Box, b: Box, apart = APART): boolean => a.x < b.x + b.w + apart && b.x < a.x + a.w + apart && a.y < b.y + b.h + 2 && b.y < a.y + a.h + 2

type Point = { x: number; y: number }

/** Whether a line goes through a name. */
function cuts(a: Point, b: Point, { x, y, w, h }: Box): boolean {
  let from = 0
  let to = 1
  for (const [start, way, least, most] of [
    [a.x, b.x - a.x, x - 2, x + w + 2],
    [a.y, b.y - a.y, y - 1, y + h + 1],
  ] as const) {
    if (Math.abs(way) < 1e-6) {
      if (start < least || start > most) return false
      continue
    }
    const one = (least - start) / way
    const two = (most - start) / way
    from = Math.max(from, Math.min(one, two))
    to = Math.min(to, Math.max(one, two))
  }
  return from < to
}

/** Where the line of a name begins: at the side of it that is towards its place. */
function rootOf({ x, y, w, h }: Box, lead: Point): Point {
  const inside = lead.x >= x - 5 && lead.x <= x + w + 5
  return { x: clamp(lead.x, x - 5, x + w + 5), y: inside ? (lead.y > y ? y + h + 2 : y - 2) : y + h / 2 }
}

/** Its two ends, if it has a line. */
function lineOf(box: Box, lead: Lead): [Point, Point] | null {
  const line = wayOf(box, lead)
  return lead.behind && lead.aims?.(line[1]) === false ? null : line
}
function wayOf(box: Box, lead: Lead): [Point, Point] {
  const root = rootOf(box, lead)
  const far = Math.hypot(lead.x - root.x, lead.y - root.y)
  // Up to the edge of a small dot, or only a piece of the way.
  const part = lead.behind ? Math.min(1, 30 / Math.max(1, far)) : far > 4 ? (far - 2.2) / far : 0
  return [root, { x: mix(root.x, lead.x, part), y: mix(root.y, lead.y, part) }]
}

const COLOURS: Record<Look, { ink: string; ground: string; solid: string; halo: string }> = {
  dark: { ink: '#dcd8ea', ground: 'rgba(13,12,18,.88)', solid: '#0d0c12', halo: '#121019' },
  light: { ink: '#3a3548', ground: 'rgba(255,255,255,.94)', solid: '#ffffff', halo: '#f6f4fb' },
}

const SVG = 'http://www.w3.org/2000/svg'

export class Names {
  /** All that is written, over the picture. */
  readonly layer: HTMLElement
  private readonly lines: SVGSVGElement
  private readonly names = new Map<string, Name>()
  private readonly ruler = document.createElement('canvas').getContext('2d')
  private readonly widths = new Map<string, number>()
  private family = ''
  /** The skin as it is without folds, a few hundred points: the outline of the brain. */
  private readonly rim: Float32Array
  private readonly sides = new Map<number, number>()
  private readonly fronts = new Map<number, boolean>()
  /** The neuron a folder has its line to, while its own place is covered. */
  private readonly instead = new Map<number, NotePath>()
  /** Of the folders that are on both halves: those that are looked at from the right. */
  private readonly rights = new WeakSet<Region>()
  /** Its points on the screen, as this eye sees them. */
  private skin: { eye: Eye; at: Float32Array } | null = null
  /** From near: how much one sees of each folder, and in how many seconds that is looked at again. In every frame it would be most of the work. */
  private many: number[] = []
  private recount = 0
  private look: Look | null = null
  private strong = false

  constructor(shape: Shape) {
    this.layer = document.createElement('div')
    this.layer.setAttribute('aria-hidden', 'true')
    this.layer.className = 'brain-names'
    Object.assign(this.layer.style, { position: 'absolute', inset: '0', overflow: 'hidden', pointerEvents: 'none' })
    this.lines = document.createElementNS(SVG, 'svg')
    Object.assign(this.lines.style, { position: 'absolute', inset: '0', width: '100%', height: '100%' })
    this.layer.append(this.lines)
    const each = Math.max(1, Math.floor(shape.count / 900))
    const rim: number[] = []
    for (let i = 0; i < shape.count; i += each) rim.push(shape.at[i * 3]!, shape.at[i * 3 + 1]!, shape.at[i * 3 + 2]!)
    this.rim = Float32Array.from(rim)
  }

  /** How wide a text is. Asked once for each. */
  private wide(text: string, size: number, weight: number): number {
    const key = `${weight} ${size} ${text}`
    let wide = this.widths.get(key)
    if (wide === undefined) {
      if (this.ruler) {
        this.family ||= getComputedStyle(this.layer).fontFamily || 'sans-serif'
        this.ruler.font = `${weight} ${size}px ${this.family}`
        wide = this.ruler.measureText(text).width
      } else wide = text.length * size * 0.56
      if (this.widths.size > 6000) this.widths.clear()
      this.widths.set(key, (wide = Math.ceil(wide) + 1))
    }
    return wide
  }

  /** More contrast is wished for: each name stands on solid ground. */
  strengthen(strong: boolean): void {
    if (strong === this.strong) return
    this.strong = strong
    this.look = null
  }

  /** The name under a place in the picture, for a press. */
  static of(element: Element | null): { region?: number; note?: NotePath } {
    const name = element?.closest<HTMLElement>('[data-brain-name]')
    if (!name) return {}
    return name.dataset.region !== undefined ? { region: Number(name.dataset.region) } : { note: name.dataset.preview }
  }

  /** The names that are there now, for whoever wants to know what is covered. */
  *shown(): Generator<Box & { text: string; kind: string; seen: number }> {
    for (const { x, y, w, h, text, kind, shown } of this.names.values()) if (shown > 0) yield { x, y, w, h, text, kind, seen: shown }
  }

  lay(lit: Lit, around: Around): void {
    if (around.look !== this.look) this.setLook(around.look)
    const sources = [...this.sources(lit, around)]
    const lately = [...this.lately(lit, around)]
    const said = new Set([...sources, ...lately].map(({ note }) => note))
    const wants = [...this.loud(lit, around), ...sources, ...this.folders(lit, around), ...lately, ...this.notes(lit, around, said)]
    this.place(wants, around, this.lights(lit, around, lit.busy()), this.lights(lit, around, lit.sourced(), 0))
  }

  /** What shines or has a ring around it: a line goes around these, or it would seem to belong to them. */
  private lights(lit: Lit, around: Around, which: Iterable<number>, more = 4): Box[] {
    return [...new Set(which)].map((i) => {
      const { x, y, body } = this.spot(lit, i, around)
      const reach = Math.max(13, body + 6) + more
      return { x: x - reach, y: y - reach, w: reach * 2, h: reach * 2 }
    })
  }

  private setLook(look: Look): void {
    this.look = look
    // A line that is there takes the new colours with the next frame.
    this.lines.style.color = COLOURS[look].ink
    for (const name of this.names.values()) name.element.remove(), name.line?.remove()
    this.names.clear()
  }

  /** Where a note is, in pixels, how far its body reaches, and whether it is on this side: 1 straight before the eye, below 0 behind. */
  spot(lit: Lit, i: number, { eye, grow, width, height, dense }: Seen): { x: number; y: number; deep: number; front: number; body: number } {
    const at = [0, 0, 0]
    lit.where(i, at)
    const { up } = lit.neurons!
    const [x, y, z] = [at[0]! * grow, at[1]! * grow, at[2]! * grow]
    const to = [0, 0, 0]
    project(eye.matrix, x, y, z, to)
    const [a, b, c] = [eye.at[0] - x, eye.at[1] - y, eye.at[2] - z]
    const front = (a * up[i * 4]! + b * up[i * 4 + 1]! + c * up[i * 4 + 2]!) / Math.hypot(a, b, c)
    return { x: to[0]! * width, y: to[1]! * height, deep: to[2]!, front, body: bodyOf((lit.neurons!.at[i * 4 + 3]! * eye.scale) / to[2]! / dense) / 2 }
  }

  /** How deep in the picture the skin is at this place, on the side of the eye. `Infinity` where there is none. */
  skinAt(x: number, y: number, { eye, grow, width, height, dense }: Seen): number {
    if (this.skin?.eye !== eye) {
      const at = new Float32Array(this.rim.length)
      const to = [0, 0, 0]
      for (let i = 0; i < at.length; i += 3) {
        project(eye.matrix, this.rim[i]! * grow, this.rim[i + 1]! * grow, this.rim[i + 2]! * grow, to)
        at.set([to[0]! * width, to[1]! * height, to[2]!], i)
      }
      this.skin = { eye, at }
    }
    const { at } = this.skin
    const each = dense / eye.scale
    let least = Infinity
    let skin = Infinity
    for (let i = 0; i < at.length; i += 3) {
      const deep = at[i + 2]!
      const right = (at[i]! - x) * deep * each
      if (right > 0.16 || right < -0.16) continue
      const down = (at[i + 1]! - y) * deep * each
      if (down > 0.16 || down < -0.16) continue
      // Of all that is in the line from the eye to there the nearest, and of its points the one beside that line.
      const far = deep + Math.hypot(right, down) * 4
      if (far < least) [least, skin] = [far, deep]
    }
    return skin
  }
  /** What is between the halves, or below, can be turned to the eye and still have the skin before it. */
  isHidden(x: number, y: number, deep: number, around: Seen): boolean {
    return deep - this.skinAt(x, y, around) > 0.3
  }

  /** Beside a point: right of it, left of it, above, below. */
  private beside(x: number, y: number, w: number, h: number, away: number): { x: number; y: number }[] {
    return [
      { x: x + away, y: y - h / 2 },
      { x: x - away - w, y: y - h / 2 },
      { x: x - w / 2, y: y - away - h },
      { x: x - w / 2, y: y + away },
    ]
  }

  /** The one that is pointed at, and the chosen one. */
  private *loud(lit: Lit, around: Around): Generator<Want> {
    for (const i of new Set([lit.hover, lit.chosen])) {
      if (i < 0) continue
      const { x, y, body } = this.spot(lit, i, around)
      const note = lit.brain!.paths[i]!
      const text = straight(displayName(note))
      const small = lit.numberOf(note)
      const w = Math.min(16 + this.wide(text, LOUD_SIZE, 600) + this.badge(small), Math.min(280, around.width - EDGE * 2))
      yield {
        key: `note ${note}`,
        kind: 'loud',
        text,
        small,
        colour: '',
        note,
        w,
        h: 22,
        places: this.beside(x, y, w, 22, Math.max(20, body + 13)),
        shifts: 14,
        seen: 1,
        sticks: true,
      }
    }
  }

  /** What an answer rests on, whichever side of the brain it is on. */
  private *sources(lit: Lit, around: Around): Generator<Want> {
    for (const i of lit.sourced()) {
      if (i === lit.hover || i === lit.chosen) continue
      const { x, y, body, front } = this.spot(lit, i, around)
      const note = lit.brain!.paths[i]!
      const text = straight(displayName(note))
      const small = lit.numberOf(note)
      const w = Math.min(14 + this.wide(text, NOTE_SIZE, 600) + this.badge(small), Math.min(230, around.width * 0.6))
      const seen = mix(0.72, 1, ease(-0.15, 0.15, front))
      yield { key: `note ${note}`, kind: 'source', text, small, colour: '', note, w, h: 22, places: this.beside(x, y, w, 22, Math.max(18, body + 11)), shifts: 5, seen, sticks: true }
    }
  }
  /** The room its numbers take before a name. */
  private badge(numbers: string): number {
    return numbers === '' ? 0 : 16 + this.wide(numbers, SMALL, 650)
  }

  /** Where something has just happened: first the last of each who did something, and then what shines most. */
  private *lately(lit: Lit, around: Around): Generator<Want> {
    const said = new Set([lit.hover, lit.chosen, ...lit.sourced()])
    const all = [...lit.lately()].filter(({ i, seen }) => seen >= 0.12 && !said.has(i))
    const met = new Set<string>()
    const first = all.filter(({ who }) => who !== null && !met.has(who.key) && met.add(who.key))
    const others = all.filter((one) => !first.includes(one)).sort((a, b) => b.seen - a.seen)
    for (const { i, who, seen } of [...first, ...others].slice(0, around.width < 500 ? 4 : 6)) {
      const { x, y, body, front } = this.spot(lit, i, around)
      const note = lit.brain!.paths[i]!
      const text = straight(displayName(note))
      const small = who?.name ?? ''
      const most = Math.min(230, around.width * 0.6)
      const w = Math.min(18 + this.wide(text, NOTE_SIZE, 600) + (small ? 6 + this.wide(small, SMALL, 600) : 0), most)
      yield {
        key: `lit ${note}`,
        kind: 'lately',
        text,
        small,
        colour: colourOf(who, around.look),
        note,
        w,
        h: 20,
        places: this.beside(x, y, w, 20, Math.max(16, body + 8)),
        shifts: 0,
        // On the other side of the brain it is quieter, as its light is.
        seen: ease(0.12, 0.4, seen) * mix(0.75, 1, ease(-0.15, 0.15, front)),
        sticks: true,
      }
    }
  }

  /** The nearer one comes, the more notes say their name, and those in the middle first. None says it twice. */
  private *notes(lit: Lit, around: Around, said: ReadonlySet<NotePath | undefined>): Generator<Want> {
    const { width, height, zoom } = around
    const most = Math.round(clamp((zoom - 1.25) * (width < 760 ? 14 : 26), 0, MOST_NAMES))
    if (most === 0 || !lit.brain) return
    const near: { i: number; x: number; y: number; deep: number; body: number; order: number }[] = []
    const { paths } = lit.brain
    for (let i = 0; i < paths.length; i++) {
      if (i === lit.hover || i === lit.chosen || said.has(paths[i])) continue
      // Whoever searches wants to read what was found, and nothing beside it.
      if (lit.searched && !lit.isFound(i)) continue
      const { x, y, deep, front, body } = this.spot(lit, i, around)
      if (front < 0.25 || x < 14 || x > width - 14 || y < 14 || y > height - 14) continue
      // First what is linked to the chosen one, then what one looks at: the middle, and there the large ones.
      // One that has its name keeps it, as long as there is not much between them.
      const away = Math.hypot(x / width - 0.5, y / height - 0.5)
      const order = away + deep / around.eye.distance / 2 - lit.neurons!.at[i * 4 + 3]! * 4 - lit.neurons!.state[i * 4 + 2]! - (this.names.get(`note ${paths[i]!}`)?.shown ? 0.08 : 0)
      near.push({ i, x, y, deep, body, order })
    }
    near.sort((a, b) => a.order - b.order)
    let left = most
    for (const { i, x, y, deep, body } of near) {
      if (this.isHidden(x, y, deep, around)) continue
      if (left-- === 0) return
      const note = paths[i]!
      const text = straight(displayName(note))
      const w = Math.min(6 + this.wide(text, NOTE_SIZE, 400), width < 760 ? 150 : 210)
      yield { key: `note ${note}`, kind: 'note', text, small: '', colour: '', note, w, h: 17, places: this.beside(x, y, w, 17, Math.max(9, body + 6)), shifts: 0, seen: 0.94, sticks: true }
    }
  }

  /** The folders one is among when one is near, in the lower corner: on the picture they would lie across the arms of the neurons. */
  private here(lit: Lit, around: Around): Want[] {
    const { paths, region, regions } = lit.brain!
    const { width, height, seconds, still } = around
    if (still || (this.recount -= seconds) < 0 || this.many.length !== regions.length) {
      this.recount = 0.3
      this.many = regions.map(() => 0)
      // Of many notes some are enough.
      for (let i = 0; i < paths.length; i += Math.ceil(paths.length / 2000)) {
        const { x, y, deep, front } = this.spot(lit, i, around)
        if (front < 0.2 || x < 0 || x > width || y < 0 || y > height || this.isHidden(x, y, deep, around)) continue
        this.many[region[i]!]! += 1 - Math.hypot(x / width - 0.5, y / height - 0.5)
      }
    }
    const { many } = this
    const most = Math.max(...many)
    const wants: Want[] = []
    regions.forEach((region, r) => {
      const want = this.folder(region, r, around)
      const key = `here ${want.key}`
      // One that is there does not go for a few notes less.
      if (wants.length > 3 || many[r]! <= most * (this.names.has(key) ? 0.35 : 0.55)) return
      wants.push({ ...want, key, kind: 'here', w: want.w + 16, h: 20, places: [{ x: 16, y: height - 43 - wants.length * 24 }], shifts: 20 })
    })
    return wants
  }

  /** The name of a folder, wherever it stands. */
  private folder({ name, count, tone }: Region, r: number, { width, look }: Around): Want {
    const text = straight(name)
    const small = count.toLocaleString('en')
    const w = Math.min(20 + this.wide(text, FOLDER_SIZE, 600) * 1.03 + this.wide(small, SMALL, 400), Math.min(230, width - EDGE * 2))
    return { key: `folder ${r} ${name}`, kind: 'folder', text, small, colour: toneOf(tone, look), region: r, w: Math.ceil(w), h: 18, places: [], shifts: 0, seen: 1, sticks: false }
  }

  /** The names of the folders, around the brain, or in the corner when one is near. */
  private folders(lit: Lit, around: Around): Want[] {
    const { brain } = lit
    const { eye, grow, width, height, zoom, seconds, still } = around
    if (!brain) return []
    const faces = ({ mark, up }: Pick<Region, 'mark' | 'up'>): number => {
      const [a, b, c] = [eye.at[0] - mark[0] * grow, eye.at[1] - mark[1] * grow, eye.at[2] - mark[2] * grow]
      return (a * up[0] + b * up[1] + c * up[2]) / Math.hypot(a, b, c)
    }
    for (const region of brain.regions) {
      if (!region.right) continue
      // Not to and fro while both are seen equally well.
      if (faces(region.right) > faces(region) + (this.rights.has(region) ? -0.15 : 0.15)) this.rights.add(region)
      else this.rights.delete(region)
    }
    if (zoom > AMONG) return this.here(lit, around)
    this.recount = 0
    const outline = this.outline(around)
    const wants: { want: Want; order: number }[] = []
    const large = brain.regions
      .map((region, r) => ({ r, count: region.side === 'memory' ? Infinity : region.count }))
      .sort((a, b) => b.count - a.count || a.r - b.r)
      .slice(0, ALWAYS + (brain.regions.some(({ side }) => side === 'memory') ? 1 : 0))
    const always = new Set(large.map(({ r }) => r))
    const to = [0, 0, 0]
    brain.regions.forEach((region, r) => {
      if (region.count === 0) return
      const half = this.halfOf(region)
      const [x, y, z] = half.mark.map((one) => one * grow) as [number, number, number]
      project(eye.matrix, x, y, z, to)
      const px = to[0]! * width
      const py = to[1]! * height
      const front = faces(half)
      const isFront = front > (this.fronts.get(r) ? 0 : 0.1)
      this.fronts.set(r, isFront)
      const end = isFront ? this.seenOf(lit, r, { x: px, y: py }, around) : { x: px, y: py }
      const want = { ...this.folder(region, r, around), seen: lit.searched ? 0.45 : isFront ? 1 : 0.8 }
      if (!isFront && !always.has(r)) return
      // It goes around the brain with its folder, and a little behind it.
      const dx = (px - outline.x) / outline.wide
      const dy = (py - outline.y) / outline.high
      const goal = Math.atan2(dy, dx * 0.8)
      let turn = this.sides.get(r)
      if (turn === undefined || !this.names.has(want.key) || still) turn = goal
      else if (Math.hypot(dx, dy) > 0.14) {
        const by = goal - turn
        turn += (by - Math.round(by / 6.28318) * 6.28318) * (1 - Math.exp(-seconds * 2.5))
      }
      this.sides.set(r, turn)
      const cx = Math.cos(turn)
      const cy = Math.sin(turn)
      const beside = (level: number, right: boolean) => ({ x: outline.beside(level, right) + (right ? 24 : -24 - want.w), y: level - want.h / 2 })
      const over = (at: number, row: number) => {
        const { x: mid, top } = outline.above(at, want.w / 2 + 6)
        return { x: mid - want.w / 2, y: top - 24 - want.h - row * 21 }
      }
      const under = (at: number, row: number) => {
        const { x: mid, low } = outline.above(at, want.w / 2 + 6)
        return { x: mid - want.w / 2, y: low + 16 + row * 21 }
      }
      const level = outline.y + cy * outline.high
      const across = clamp(outline.x + cx * outline.wide * 0.86, EDGE + want.w / 2, width - EDGE - want.w / 2)
      // Beside it where there is room, else above or below what it covers there.
      const first = beside(level, cx > 0)
      const best = Math.abs(cx) > 0.5 && first.x >= EDGE && first.x + want.w <= width - EDGE ? first : cy < 0 ? over(across, 0) : under(across, 0)
      const line = { x: px, y: py, behind: !isFront, aims: (at: Point) => outline.away(at) < (this.names.get(want.key)?.line?.hasAttribute('d') ? 20 : 14) }
      if (end) want.lead = { ...line, ...end }
      const old = this.names.get(want.key)
      const all = [best]
      for (let k = -8; k <= 8; k++) all.push(beside(level + k * 21, true), beside(level + k * 21, false))
      for (let row = 0; row < (always.has(r) ? 5 : 2); row++) for (let k = -7; k <= 7; k++) all.push(over(across + k * 24, row), under(across + k * 24, row))
      // The nearest is best: a long line across the brain is hard to follow. Where it stands already it stays, unless another is much nearer.
      const worse = (place: Point): number => {
        const [a, b] = wayOf({ ...place, w: want.w, h: want.h }, { ...line, ...end, behind: false })
        const stays = old && Math.hypot(old.x - place.x, old.y - place.y) < 30 ? 70 : 0
        return (isFront ? Math.hypot(a.x - b.x, a.y - b.y) : 0) + Math.hypot(place.x - best.x, place.y - best.y) * 0.8 - stays
      }
      want.places = all.map((place) => ({ place, by: worse(place) })).sort((a, b) => a.by - b.by).map(({ place }) => place)
      wants.push({ want, order: (always.has(r) ? 0 : 10) - (isFront ? 1 : 0) - front })
    })
    return wants.sort((a, b) => a.order - b.order).map(({ want }) => want)
  }

  /**
   * Where the line of a folder ends, that has its own place at `mark`. When something in the page lies over
   * that, the nearest of its neurons that one can see; null when there is none.
   */
  private seenOf(lit: Lit, r: number, mark: Point, around: Around): Point | null {
    const covered = ({ x, y }: Point): boolean => around.walls.some((wall) => x > wall.x - 6 && x < wall.x + wall.w + 6 && y > wall.y - 6 && y < wall.y + wall.h + 6)
    if (!covered(mark)) {
      this.instead.delete(r)
      return mark
    }
    const { paths, region } = lit.brain!
    const seen = (i: number): Point | null => {
      const { x, y, front } = this.spot(lit, i, around)
      return front < 0.15 || covered({ x, y }) ? null : { x, y }
    }
    // The one it has stays, or the line would go to and fro.
    const old = lit.placeOf(this.instead.get(r) ?? '')
    const before = old >= 0 && region[old] === r ? seen(old) : null
    if (before) return before
    let best: Point | null = null
    let least = Infinity
    // Of a large folder some are enough: there is one near every place.
    const step = Math.ceil(lit.brain!.regions[r]!.count / 300)
    for (let i = 0, k = 0; i < paths.length; i++) {
      const one = region[i] === r && k++ % step === 0 ? seen(i) : null
      const far = one ? Math.hypot(one.x - mark.x, one.y - mark.y) : Infinity
      if (far >= least) continue
      least = far
      best = one
      this.instead.set(r, paths[i]!)
    }
    return best
  }

  /** A folder on both halves has its name at the one that is looked at. */
  halfOf(region: Region): Pick<Region, 'mark' | 'up'> {
    return region.right && this.rights.has(region) ? region.right : region
  }

  /** What the brain covers on the screen, in strips. */
  outline({ eye, grow, width, height }: Around) {
    const strip = 26
    const across = Math.max(1, Math.ceil(width / strip))
    const down = Math.max(1, Math.ceil(height / strip))
    const top = new Float32Array(across).fill(Infinity)
    const low = new Float32Array(across).fill(-Infinity)
    const first = new Float32Array(down).fill(Infinity)
    const last = new Float32Array(down).fill(-Infinity)
    const to = [0, 0, 0]
    let [l, r, t, b] = [Infinity, -Infinity, Infinity, -Infinity]
    for (let i = 0; i < this.rim.length; i += 3) {
      project(eye.matrix, this.rim[i]! * grow, this.rim[i + 1]! * grow, this.rim[i + 2]! * grow, to)
      const x = to[0]! * width
      const y = to[1]! * height
      l = Math.min(l, x)
      r = Math.max(r, x)
      t = Math.min(t, y)
      b = Math.max(b, y)
      const i1 = Math.floor(x / strip)
      const i2 = Math.floor(y / strip)
      if (i1 >= 0 && i1 < across) {
        top[i1] = Math.min(top[i1]!, y)
        low[i1] = Math.max(low[i1]!, y)
      }
      if (i2 >= 0 && i2 < down) {
        first[i2] = Math.min(first[i2]!, x)
        last[i2] = Math.max(last[i2]!, x)
      }
    }
    const [x, y] = [(l + r) / 2, (t + b) / 2]
    return {
      x,
      y,
      wide: Math.max(1, (r - l) / 2),
      high: Math.max(1, (b - t) / 2),
      /** Where the brain ends to the right or to the left of this height. */
      beside(at: number, right: boolean): number {
        let far = right ? -Infinity : Infinity
        const mid = Math.floor(at / strip)
        for (let k = mid - 1; k <= mid + 1; k++) if (k >= 0 && k < down) far = right ? Math.max(far, last[k]!) : Math.min(far, first[k]!)
        return Number.isFinite(far) ? far : x
      },
      above(at: number, half: number): { x: number; top: number; low: number } {
        let [high, deep] = [Infinity, -Infinity]
        for (let k = Math.floor((at - half) / strip); k <= Math.floor((at + half) / strip); k++) {
          if (k < 0 || k >= across) continue
          high = Math.min(high, top[k]!)
          deep = Math.max(deep, low[k]!)
        }
        return { x: at, top: Number.isFinite(high) ? high : t, low: Number.isFinite(deep) ? deep : b }
      },
      /** How far a place is outside of the brain. */
      away({ x, y }: Point): number {
        const { top: high, low: deep } = this.above(x, 1)
        const across = y < t || y > b ? Infinity : Math.max(this.beside(y, false) - x, x - this.beside(y, true), 0)
        const down = x < l || x > r ? Infinity : Math.max(high - y, y - deep, 0)
        return Math.min(across, down)
      },
    }
  }

  /** Gives each a free place, the first in the list first, and moves what is there to it. */
  private place(wants: readonly Want[], { width, height, seconds, still, walls }: Around, lights: readonly Box[], rings: readonly Box[]): void {
    const taken: Box[] = [...walls]
    const lines: [Point, Point][] = []
    const free = (box: Box): boolean =>
      box.x >= EDGE && box.y >= EDGE && box.x + box.w <= width - EDGE && box.y + box.h <= height - EDGE && !taken.some((other) => hits(box, other))
    /** No line goes through it, and its own through no other name, nor through `also`. */
    const clear = (box: Box, lead?: Lead, also: readonly Box[] = []): boolean => {
      if (lines.some(([a, b]) => cuts(a, b, box))) return false
      const line = lead ? lineOf(box, lead) : null
      return !line || ![...taken, ...also].some((other) => cuts(...line, other))
    }
    for (const name of this.names.values()) name.wanted = false
    const quick = still ? 1 : 1 - Math.exp(-seconds * 9)

    for (const want of wants) {
      const old = this.names.get(want.key)
      if (old?.wanted) continue
      const { lead, kind } = want
      // One beside its note stays where it is when a line comes by, or it would jump to and fro.
      const search = (also?: readonly Box[]) => this.freePlace(want, old, (box) => free(box) && clear(box, lead, also), width, height)
      // A light the line ends in is no reason to go around it.
      const around = lead ? lights.filter(({ x, y, w, h }) => lead.x < x || lead.x > x + w || lead.y < y || lead.y > y + h) : []
      // The rings of an answer stay to be seen, its own too where the edge pushes it back. But it does not go far away for that, or nobody would know whose name it is.
      const off = rings.length > 0 && (kind === 'source' || kind === 'loud') ? this.freePlace({ ...want, shifts: 1 }, old, (box) => free(box) && !rings.some((ring) => hits(box, ring, 0)) && (old !== undefined || clear(box)), width, height) : null
      const found = off ?? (around.length > 0 ? search(around) : null) ?? (lead || !old ? search() : null) ?? this.freePlace(want, old, free, width, height)
      if (!found) continue
      const name = old ?? this.write(want)
      // The same note can be shouted, and said quietly afterwards, or get another number.
      if (name.kind !== want.kind || name.small !== want.small) this.dress(name, want)
      const { element, line, x, y, shown } = name
      Object.assign(name, want, { lead, element, line, x, y, shown, place: found.place })
      if (want.sticks || shown < 0.04 || still) {
        name.x = found.x
        name.y = found.y
      } else if (Math.hypot(found.x - x, found.y - y) > 30) {
        // A long way is not flown through the others: it goes, and comes back there.
        name.shown = Math.max(0, shown - seconds * 7)
        if (name.shown === 0) Object.assign(name, { x: found.x, y: found.y })
        name.seen = 0
      } else {
        name.x = mix(x, found.x, quick)
        name.y = mix(y, found.y, quick)
      }
      const box = { x: name.x, y: name.y, w: want.w, h: want.h }
      // On its way it can meet one that stands already.
      if (taken.some((other) => hits(box, other, 1))) {
        name.shown = 0
        name.x = found.x
        name.y = found.y
        box.x = found.x
        box.y = found.y
      }
      name.wanted = true
      taken.push(box)
      const ends = lead && lineOf(box, lead)
      if (ends) lines.push(ends)
    }

    for (const [key, name] of this.names) {
      const goal = name.wanted ? name.seen : 0
      // What is not wanted any more must be gone before something else comes to its place.
      if (!name.wanted && taken.some((other) => hits(name, other, 1))) name.shown = 0
      name.shown = Math.abs(goal - name.shown) < 0.02 ? goal : mix(name.shown, goal, quick)
      if (name.shown === 0 && !name.wanted) {
        name.element.remove()
        name.line?.remove()
        this.names.delete(key)
      } else this.move(name)
    }
  }

  private freePlace(want: Want, old: Name | undefined, free: (box: Box) => boolean, width: number, height: number): { x: number; y: number; place: number } | null {
    const { w, h, places, shifts } = want
    const at = (place: number, down: number) => {
      const { x, y } = places[place]!
      // Pushed back into the picture, unless it would leave its note then.
      const inside = { x: clamp(x, EDGE, Math.max(EDGE, width - EDGE - w)), y: clamp(y + down, EDGE, Math.max(EDGE, height - EDGE - h)), w, h }
      if (want.sticks && shifts === 0 && Math.abs(inside.x - x) + Math.abs(inside.y - y) > 1) return null
      return free(inside) ? { ...inside, place } : null
    }
    // The one it has already comes first, or it would jump to and fro.
    const order = places.map((_, place) => place)
    if (old && want.sticks && old.place > 0 && old.place < places.length) order.sort((a, b) => Number(b === old.place) - Number(a === old.place))
    for (const place of order) {
      const found = at(place, 0)
      if (found) return found
    }
    for (let k = 1; k <= shifts; k++) {
      for (const place of order) {
        const out = places[place]!.y + h / 2 > height / 2 ? 1 : -1
        const found = at(place, k * out * 21) ?? at(place, k * out * -21)
        if (found) return found
      }
    }
    return null
  }

  private write(want: Want): Name {
    const element = document.createElement('div')
    element.dataset.brainName = want.kind
    Object.assign(element.style, {
      position: 'absolute',
      left: '0',
      top: '0',
      boxSizing: 'border-box',
      whiteSpace: 'nowrap',
      overflow: 'hidden',
      textOverflow: 'ellipsis',
      pointerEvents: 'auto',
      cursor: 'pointer',
    })
    let line: SVGPathElement | null = null
    if (want.kind === 'folder') {
      line = document.createElementNS(SVG, 'path')
      line.setAttribute('stroke', 'currentColor')
      line.setAttribute('stroke-width', '1')
      this.lines.append(line)
    }
    const name: Name = { ...want, element, line, x: 0, y: 0, shown: 0, place: 0, wanted: true }
    this.dress(name, want)
    this.layer.append(element)
    this.names.set(want.key, name)
    return name
  }

  /** What it says, and how it looks. */
  private dress({ element }: Name, { kind, text, small, colour, note, region, h }: Want): void {
    const { ink, ground, solid, halo } = COLOURS[this.look!]
    const folder = region !== undefined
    const boxed = (kind !== 'note' && kind !== 'folder') || this.strong
    element.className = `brain-name is-${kind}`
    if (region !== undefined) element.dataset.region = String(region)
    if (note !== undefined) element.dataset.preview = note
    Object.assign(element.style, {
      font: `${kind === 'note' ? 400 : 600} ${folder ? FOLDER_SIZE : kind === 'loud' ? LOUD_SIZE : NOTE_SIZE}px/1 var(--font-ui, inherit)`,
      lineHeight: `${h}px`,
      letterSpacing: folder ? '.02em' : '0',
      padding: kind === 'loud' ? '0 7px' : kind === 'folder' ? '0' : kind === 'note' ? '0 2px' : kind === 'source' ? '0 7px 0 3px' : '0 8px',
      borderRadius: '6px',
      color: ink,
      background: boxed ? (this.strong ? solid : ground) : 'none',
      textShadow: boxed ? 'none' : `0 0 3px ${halo}, 0 0 6px ${halo}, 0 0 11px ${halo}, 0 1px 2px ${halo}`,
    })
    element.replaceChildren()
    if (folder) {
      const dot = document.createElement('i')
      Object.assign(dot.style, { display: 'inline-block', width: '7px', height: '7px', borderRadius: '50%', marginRight: '6px', verticalAlign: '1px', background: colour })
      element.append(dot)
    }
    if ((kind === 'source' || kind === 'loud') && small) {
      const numbers = document.createElement('b')
      numbers.textContent = small
      Object.assign(numbers.style, { display: 'inline-block', margin: kind === 'loud' ? '0 6px 0 -3px' : '0 6px 0 0', padding: '0 5px', borderRadius: '5px', font: `650 ${SMALL}px/17px var(--font-ui, inherit)`, background: 'var(--accent)', color: 'var(--text-on-accent)' })
      element.append(numbers)
    }
    if (kind === 'lately' && small) {
      const who = document.createElement('small')
      who.dir = 'auto'
      who.textContent = small
      // The colour of whoever it was, and near enough to that of the name to be read.
      Object.assign(who.style, { fontSize: `${SMALL}px`, fontWeight: '600', marginRight: '6px', color: `color-mix(in srgb, ${colour} 65%, ${ink})` })
      element.append(who)
    }
    // One that is written from right to left leaves the others where they are.
    const said = document.createElement('bdi')
    said.textContent = text
    element.append(said)
    if (folder) {
      const many = document.createElement('small')
      many.textContent = small
      Object.assign(many.style, { fontSize: `${SMALL}px`, fontWeight: '400', marginLeft: '6px', letterSpacing: '0' })
      element.append(many)
    }
  }

  private move({ element, line, x, y, w, h, shown, lead }: Name): void {
    element.style.width = `${w}px`
    element.style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px)`
    element.style.opacity = shown.toFixed(2)
    if (!line) return
    const ends = lead && lineOf({ x, y, w, h }, lead)
    if (!ends) return line.removeAttribute('d')
    const [from, to] = ends
    const way = `M${from.x.toFixed(1)} ${from.y.toFixed(1)}L${to.x.toFixed(1)} ${to.y.toFixed(1)}`
    line.setAttribute('d', lead.behind ? way : `${way}M${(lead.x - 2.2).toFixed(1)} ${lead.y.toFixed(1)}a2.2 2.2 0 1 0 4.4 0a2.2 2.2 0 1 0 -4.4 0`)
    line.setAttribute('fill', lead.behind ? 'none' : 'currentColor')
    line.setAttribute('opacity', (shown * (lead.behind ? 0.4 : 0.5)).toFixed(2))
  }
}
