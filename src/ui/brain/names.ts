/**
 * SpaceLink — the names among the neurons. That of a folder stands below its
 * body. Whoever did something last stands beside that note, at the end of a line
 * that is as straight as the pin of a chip, and so does what an answer rests on.
 * Notes say their name when one is near, and the one that is pointed at or
 * chosen always does.
 *
 * No two names ever lie on each other, and none leaves the picture: what finds
 * no free place is not shown.
 */
import { colourOf, toneOf } from '../../core/brain/colours'
import type { Look } from '../../core/brain/colours'
import type { Region } from '../../core/brain/places'
import { straight } from '../../core/brain/known'
import type { Word } from '../../core/brain/lights'
import { displayName } from '../../core/vault/paths'
import type { NotePath } from '../../types'
import { Lit } from './lit'
import { STATE } from './picture'
import type { Sight } from './sight'
import { clamp, ease, mix } from './view'

export interface Box {
  x: number
  y: number
  w: number
  h: number
}

export interface Around {
  width: number
  height: number
  /** Where each cell is just now. */
  sight: Sight
  zoom: number
  /** How deep that is which one looks at. */
  deep: number
  look: Look
  still: boolean
  seconds: number
  /** What lies over the picture: no name stands below it. */
  walls: readonly Box[]
}

/** The line from a frame to what is said beside it: from its corner, slanting, and then level. */
interface Pin {
  tip: Point
  bend: Point
  end: Point
  /** The edge of the name it ends at. */
  side: keyof typeof ROUND
}

/** What is wanted: a name, and the places where it could stand, the best first. */
interface Want {
  key: string
  kind: 'folder' | 'here' | 'note' | 'loud' | 'source' | 'who' | 'lately'
  text: string
  /** At the end of what somebody did: the name of the note. */
  title?: string
  /** Beside it, smaller: how many, who it was, or its numbers in an answer. Below it, for somebody: what they did. */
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
  /** The line to each of those places. */
  pins?: Pin[]
  /** The cell it is the name of. */
  i?: number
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

const FOLDER_SIZE = 13
const FOLDER_SIZE_NARROW = 12
const SMALL = 11
const DID_SIZE = 12
const NOTE_SIZE = 12
const LOUD_SIZE = 12.5
/** From one name to the next. */
const APART = 4
/** And how much more room there must be before one goes back to its first place. */
const SPARE = 12
/** Away from the edge of the picture. */
const EDGE = 8
/** With less room than this, as on a phone, less is said. */
const NARROW = 560
/** At most so many notes say their name: with more one would see the names and not the neurons. */
export const MOST_NAMES = 24
/** Whoever searches wants to read all of it. */
const MOST_FOUND = 60
/** So few notes say their name from far as well: there is room for all of them, and they would be nothing but dots. */
const FEW = 12
/** Pixels, as half of how wide a body is: smaller ones are far behind. One that has its name keeps it a little longer. */
const NAMED = 9.5
const NAMED_STILL = 8
/** How far the lines of pins go, the first that has room; shorter ones for what an answer rests on. In the four directions of the corners. */
const RUNS = [34, 64, 100, 150]
const SHORT_RUNS = [16, 40, 80, 130]
const CORNERS = [[1, -1], [-1, -1], [1, 1], [-1, 1]] as const
/** How steep it goes out of the corner. */
const SLANT = 0.62
/** And how far it goes level. */
const LEVEL = 16
const LEVEL_SHORT = 6
/** A body may come so far under the name of a pin before it goes to another side. Else it would jump to and fro. */
const UNDER = 7
/** Nearer than this one is among the notes of a few folders, and the bodies with their names are far away. */
const AMONG = 6

/** How a name is rounded where its thick edge is on that side. */
const ROUND = { Left: '0 5px 5px 0', Right: '5px 0 0 5px', Top: '0 0 5px 5px', Bottom: '5px 5px 0 0' }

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

/** The line of a pin: out of a corner of the frame, and then level to the name. */
const legs = ({ tip, bend, end }: Pin): readonly (readonly [Point, Point])[] => [[tip, bend], [bend, end]]
/** What shines, with some room around it, and the ring that is drawn there. */
type Light = Box & { i: number; square: Box }
/** Whether a line goes through one of these. */
const through = (pin: Pin, boxes: readonly Box[]): boolean => legs(pin).some(([a, b]) => boxes.some((one) => cuts(a, b, one)))

/** What somebody did, before the name of the note. Never what they are doing: nobody knows that. */
const DID: Partial<Record<Word, string>> = {
  read: 'read',
  found: 'found',
  made: 'created',
  changed: 'changed',
  renamed: 'renamed',
  suggested: 'suggested a change to',
  link: 'linked',
  took: 'took',
  finished: 'finished',
}

const COLOURS: Record<Look, { ink: string; faint: string; ground: string; solid: string; halo: string; veil: string }> = {
  dark: { ink: '#e4e1ef', faint: '#a5a2b5', ground: 'rgba(12,11,17,.84)', solid: '#0c0b11', halo: '#0c0c13', veil: 'rgba(12,12,19,.58)' },
  light: { ink: '#2f2b3d', faint: '#5d5a6b', ground: 'rgba(255,255,255,.92)', solid: '#ffffff', halo: '#fbfafd', veil: 'rgba(251,250,253,.58)' },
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
  /** From near: how much one sees of each folder, and in how many seconds that is looked at again. In every frame it would be most of the work. */
  private many: number[] = []
  private recount = 0
  private look: Look | null = null
  private strong = false
  private narrow = false

  constructor() {
    this.layer = document.createElement('div')
    this.layer.setAttribute('aria-hidden', 'true')
    this.layer.className = 'brain-names'
    Object.assign(this.layer.style, { position: 'absolute', inset: '0', overflow: 'hidden', pointerEvents: 'none' })
    this.lines = document.createElementNS(SVG, 'svg')
    Object.assign(this.lines.style, { position: 'absolute', inset: '0', width: '100%', height: '100%' })
    this.layer.append(this.lines)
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
    if (around.width < NARROW !== this.narrow) {
      this.narrow = !this.narrow
      this.look = null
    }
    if (around.look !== this.look) this.setLook(around.look)
    const people = [...this.people(lit, around)]
    const sources = [...this.sources(lit, around)]
    const lately = [...this.lately(lit, around, new Set(people.map(({ i }) => i!)))]
    const said = new Set([...sources, ...lately, ...(this.narrow ? [] : people)].map(({ note }) => note))
    const lights = this.lights(around, lit.busy())
    // The one that has the fewest places chooses first: the others find another, and its line need not go through their squares.
    const room = new Map(sources.map((want) => {
      const { w, h, i, places, pins } = want
      const squares = lights.filter((one) => one.i !== i).map(({ square }) => square)
      const fits = ({ x, y }: Point, place: number): boolean =>
        x >= EDGE && y >= EDGE && x + w <= around.width - EDGE && y + h <= around.height - EDGE && !squares.some((one) => hits({ x, y, w, h }, one, 0)) && !through(pins![place]!, squares)
      return [want, places.filter(fits).length]
    }))
    sources.sort((one, other) => room.get(one)! - room.get(other)!)
    const wants = [...people, ...this.loud(lit, around), ...sources, ...this.folders(lit, around), ...lately, ...this.notes(lit, around, said)]
    this.place(wants, around, lights, this.bodies(lit, around))
  }

  /** The cells one sees as something, and no point: a name does not stand on them. Those of the folders first. */
  private bodies(lit: Lit, around: Around): (Box & { i: number })[] {
    const { brain } = lit
    if (!brain) return []
    const all = [...brain.regions.keys()].map((r) => lit.bodyOf(r))
    return [...all, ...around.sight.close].flatMap((i, k) => {
      const { x, y, deep, body } = this.spot(i, around)
      return deep <= 0 || (k >= all.length && body < 11) ? [] : [{ i, x: x - body, y: y - body, w: body * 2, h: body * 2 }]
    })
  }

  /** What shines or has a ring around it: a line goes around these, or it would seem to belong to them. */
  private lights(around: Around, which: Iterable<number>): Light[] {
    return [...new Set(which)].map((i) => {
      const { x, y, body } = this.spot(i, around)
      const box = (half: number): Box => ({ x: x - half, y: y - half, w: half * 2, h: half * 2 })
      return { i, ...box(Math.max(17, body + 10)), square: box(Lit.around(body) - 1) }
    })
  }

  private setLook(look: Look): void {
    this.look = look
    // A line that is there takes the new colours with the next frame.
    this.lines.style.color = COLOURS[look].ink
    for (const name of this.names.values()) name.element.remove(), name.line?.remove()
    this.names.clear()
  }

  /** Where a cell is, in pixels, how deep, and how far its body reaches. */
  private spot(i: number, { sight: { spots } }: Around): { x: number; y: number; deep: number; body: number } {
    return { x: spots[i * 4]!, y: spots[i * 4 + 1]!, deep: spots[i * 4 + 2]!, body: spots[i * 4 + 3]! }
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

  /** Where a square stays around the note, first those outside of it: its lines would go through the name. */
  private outside(hasSquare: boolean, x: number, y: number, w: number, h: number, body: number, away: number): { x: number; y: number }[] {
    const near = this.beside(x, y, w, h, away)
    return hasSquare ? [...this.beside(x, y, w, h, Math.max(away, Lit.around(body) + 5)), ...near] : near
  }

  /** The places at the ends of pins, from the corners of the frame around a cell. */
  private pinned({ x, y }: Point, box: number, { w, h }: { w: number; h: number }, runs: readonly number[], width: number): { places: Point[]; pins: Pin[] } {
    const level = runs === RUNS ? LEVEL : LEVEL_SHORT
    const places: Point[] = []
    const pins: Pin[] = []
    // Beside the note, and where the picture is too narrow for that above or below it.
    for (const upright of [false, true])
      for (const run of runs)
        for (const [right, down] of CORNERS) {
          const far = box + run * SLANT
          const bend = { x: x + right * far, y: y + down * far }
          const end = upright ? bend : { x: bend.x + right * level, y: bend.y }
          if (upright) {
            const from = clamp(bend.x - w / 2, EDGE, Math.max(EDGE, width - EDGE - w))
            bend.x = clamp(bend.x, from, from + w)
            places.push({ x: from, y: down < 0 ? bend.y - h : bend.y })
          } else places.push({ x: right < 0 ? end.x - w : end.x, y: end.y - h / 2 })
          pins.push({ tip: { x: x + right * box, y: y + down * box }, bend, end, side: upright ? (down < 0 ? 'Bottom' : 'Top') : right < 0 ? 'Right' : 'Left' })
        }
    return { places, pins }
  }

  /** Who did something in the last moments: the name, and below it what they did. Where there is little room only the name. */
  private *people(lit: Lit, around: Around): Generator<Want> {
    const { width, look } = around
    const { narrow } = this
    for (const { who, word, i, faint } of lit.here()) {
      if (faint < 0.05) continue
      const { x, y, body } = this.spot(i, around)
      const note = lit.brain!.paths[i]!
      const text = straight(who.name)
      const title = straight(displayName(note))
      const small = narrow ? '' : `${DID[word] ?? word} ${title}`
      const w = Math.min(236, 25 + Math.max(this.wide(text, LOUD_SIZE, 650), narrow ? 0 : this.wide(small, DID_SIZE, 400)))
      const h = narrow ? 28 : 45
      yield { key: `who ${who.key} ${note}`, kind: 'who', text, title, small, colour: colourOf(who, look), note, i, w, h, ...this.pinned({ x, y }, Lit.around(body) + 3, { w, h }, RUNS, width), shifts: 0, seen: faint, sticks: true }
    }
  }

  /** The one that is pointed at, and the chosen one. What an answer rests on has its name already. */
  private *loud(lit: Lit, around: Around): Generator<Want> {
    const sourced = new Set(lit.sourced())
    for (const i of new Set([lit.hover, lit.chosen])) {
      if (i < 0 || i >= lit.brain!.paths.length || sourced.has(i)) continue
      const { x, y, body } = this.spot(i, around)
      const note = lit.brain!.paths[i]!
      const text = straight(displayName(note))
      const w = Math.min(16 + this.wide(text, LOUD_SIZE, 600), Math.min(280, around.width - EDGE * 2))
      yield {
        key: `note ${note}`,
        kind: 'loud',
        text,
        small: '',
        colour: '',
        note,
        i,
        w,
        h: 22,
        // Outside of the corners around it.
        places: this.beside(x, y, w, 22, Lit.around(body) + 5),
        shifts: 14,
        seen: 1,
        sticks: true,
      }
    }
  }

  /** What an answer rests on. */
  private *sources(lit: Lit, around: Around): Generator<Want> {
    for (const i of lit.sourced()) {
      const { x, y, body } = this.spot(i, around)
      const note = lit.brain!.paths[i]!
      const text = straight(displayName(note))
      const small = lit.numberOf(note)
      const w = Math.min(32 + this.wide(text, LOUD_SIZE, 600) + this.wide(small, SMALL, 650), Math.min(236, around.width * 0.6))
      yield { key: `source ${note}`, kind: 'source', text, small, colour: 'var(--accent)', note, i, w, h: 25, ...this.pinned({ x, y }, Lit.around(body) + 1, { w, h: 25 }, SHORT_RUNS, around.width), shifts: 0, seen: 1, sticks: true }
    }
  }

  /** Where something has just happened: first the last of each who did something, and then what shines most. */
  private *lately(lit: Lit, around: Around, people: ReadonlySet<number>): Generator<Want> {
    const said = new Set([lit.hover, lit.chosen, ...lit.sourced(), ...people])
    const all = [...lit.lately()].filter(({ i, seen }) => seen >= 0.12 && !said.has(i))
    const met = new Set<string>()
    const first = all.filter(({ who }) => who !== null && !met.has(who.key) && met.add(who.key))
    const others = all.filter((one) => !first.includes(one)).sort((a, b) => b.seen - a.seen)
    for (const { i, who, seen } of [...first, ...others].slice(0, around.width < 500 ? 4 : 6)) {
      const { x, y, body } = this.spot(i, around)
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
        i,
        w,
        h: 20,
        places: this.outside(lit.hasSquare(i), x, y, w, 20, body, Math.max(16, body + 8)),
        shifts: 0,
        seen: ease(0.12, 0.4, seen),
        sticks: true,
      }
    }
  }

  /** The nearer one comes, the more notes say their name, and those in the middle first. None says it twice. */
  private *notes(lit: Lit, around: Around, said: ReadonlySet<NotePath | undefined>): Generator<Want> {
    const { width, height, zoom, deep: middle } = around
    const [each, all] = lit.searched ? [26, MOST_FOUND] : [13, MOST_NAMES]
    if (!lit.brain) return
    const { paths } = lit.brain
    const isFew = paths.length <= FEW
    const most = isFew ? FEW : Math.round(clamp((zoom - 1.25) * each * (width < 760 ? 0.6 : 1), 0, all))
    if (most === 0) return
    const near: { i: number; x: number; y: number; body: number; order: number }[] = []
    for (let i = 0; i < paths.length; i++) {
      if (i === lit.hover || i === lit.chosen || said.has(paths[i])) continue
      // Whoever searches wants to read what was found, and nothing beside it.
      if (lit.searched && !lit.isFound(i)) continue
      const { x, y, deep, body } = this.spot(i, around)
      if (deep <= 0 || x < 14 || x > width - 14 || y < 14 || y > height - 14) continue
      // First what is linked to the chosen one, then what one looks at: the middle, and there the large ones.
      // One that has its name keeps it, as long as there is not much between them.
      const isThere = !!this.names.get(`note ${paths[i]!}`)?.shown
      // How much it is to stand out: those that were found, and what is linked to the chosen one.
      const much = lit.cells!.state[i * STATE + 3]!
      if (!isFew && much < 0.3 && body < (isThere ? NAMED_STILL : NAMED)) continue
      const away = Math.hypot(x / width - 0.5, y / height - 0.5)
      const order = away + deep / 2 / middle - lit.cells!.now[i * 4 + 3]! * 4 - much - (isThere ? 0.08 : 0)
      near.push({ i, x, y, body, order })
    }
    near.sort((a, b) => a.order - b.order)
    let left = most
    for (const { i, x, y, body } of near) {
      if (left-- === 0) return
      const note = paths[i]!
      const text = straight(displayName(note))
      const w = Math.min(6 + this.wide(text, NOTE_SIZE, 400), width < 760 ? 150 : 210)
      yield { key: `note ${note}`, kind: 'note', text, small: '', colour: '', note, i, w, h: 17, places: this.outside(lit.hasSquare(i), x, y, w, 17, body, Math.max(9, body + 6)), shifts: 0, seen: 0.94, sticks: true }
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
        const { x, y, deep } = this.spot(i, around)
        if (deep <= 0 || x < 0 || x > width || y < 0 || y > height) continue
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
  private get folderSize(): number {
    return this.narrow ? FOLDER_SIZE_NARROW : FOLDER_SIZE
  }
  private folder({ name, count, tone }: Region, r: number, { width, look }: Around): Want {
    const text = straight(name)
    const small = count.toLocaleString('en')
    // All digits are as wide as a nought there.
    const w = Math.min(24 + this.wide(text, this.folderSize, 600) + this.wide(small.replace(/\d/g, '0'), DID_SIZE, 450), Math.min(260, width - EDGE * 2))
    return { key: `folder ${r} ${name}`, kind: 'folder', text, small, colour: toneOf(tone, look), region: r, w: Math.ceil(w), h: 20, places: [], shifts: 0, seen: 1, sticks: false }
  }

  /** The names of the folders, each below its body, or in the corner when one is near. */
  private folders(lit: Lit, around: Around): Want[] {
    const { brain } = lit
    if (!brain) return []
    if (around.zoom > AMONG) return this.here(lit, around)
    this.recount = 0
    const all = brain.regions.flatMap((region, r) => {
      const i = lit.bodyOf(r)
      const { x, y, deep, body } = this.spot(i, around)
      if (region.count === 0 || deep <= 0 || x < 0 || x > around.width || y < 0 || y > around.height) return []
      const want = this.folder(region, r, around)
      // The one of the memory has more around it.
      const [low, high] = [y + body * (region.kind === 'memory' ? 1.45 : 1.1) + 7, y - body * 1.2 - 7 - want.h]
      // Below it, or above it where another name stands already.
      const places = [{ x: x - want.w / 2, y: low }, { x: x - want.w / 2, y: high }]
      return [{ ...want, places, shifts: 2, seen: lit.searched ? 0.45 : 1, sticks: true, order: region.kind === 'memory' ? Infinity : region.count }]
    })
    return all.sort((a, b) => b.order - a.order || a.region! - b.region!)
  }

  /** Gives each a free place, the first in the list first, and moves what is there to it. */
  private place(wants: readonly Want[], { width, height, seconds, still, walls }: Around, lights: readonly Light[], bodies: readonly (Box & { i: number })[]): void {
    const taken: Box[] = [...walls]
    const lines: (readonly [Point, Point])[] = []
    const free = (box: Box): boolean =>
      box.x >= EDGE && box.y >= EDGE && box.x + box.w <= width - EDGE && box.y + box.h <= height - EDGE && !taken.some((other) => hits(box, other))
    const noLine = (box: Box): boolean => !lines.some(([a, b]) => cuts(a, b, box))
    for (const name of this.names.values()) name.wanted = false
    const quick = still ? 1 : 1 - Math.exp(-seconds * 9)

    for (const want of wants) {
      const old = this.names.get(want.key)
      if (old?.wanted) continue
      const { kind, pins } = want
      const search = (does: (box: Box, place: number) => boolean) => this.freePlace(want, old, (box, place) => free(box) && does(box, place), width, height)
      const onBody = (box: Box, under: number): boolean => bodies.some((one) => one.i !== want.i && hits(box, one, -under))
      let found: ReturnType<typeof search>
      if (pins) {
        /** Its line goes through no name and no other light, and nothing goes through it. */
        const clear = (box: Box, place: number, also: readonly Box[]): boolean =>
          noLine(box) && !through(pins[place]!, [...taken, ...also])
        // The light it belongs to is no reason to go around it.
        const others = lights.filter(({ i }) => i !== want.i)
        const onLight = (box: Box): boolean => others.some((one) => hits(box, one, 0))
        const squares = others.map(({ square }) => square)
        const stays = (box: Box, place: number): boolean => old !== undefined && place === old.place && !onBody(box, UNDER) && !through(pins[place]!, squares)
        found =
          search((box, place) => stays(box, place) || (!onBody(box, 0) && !onLight(box) && clear(box, place, others))) ??
          // A line through the square of another seems to belong there: rather it goes close by, or the name lies on a body.
          search((box, place) => !squares.some((one) => hits(box, one, 0)) && clear(box, place, squares)) ??
          search((box, place) => !onLight(box) && clear(box, place, [])) ??
          search((box) => !onLight(box)) ??
          search(() => true)
      } else if (kind === 'note') found = search((box) => !onBody(box, 5) && (old !== undefined || noLine(box)))
      else {
        // One beside its note stays where it is when a line comes by, or it would jump to and fro.
        const clear = (box: Box): boolean => old !== undefined || noLine(box)
        found = (kind === 'loud' || kind === 'lately' ? search((box) => clear(box) && !onBody(box, old ? UNDER : 0)) : null) ?? search(clear) ?? search(() => true)
      }
      if (!found) continue
      const name = old ?? this.write(want)
      // The same note can be shouted, and said quietly afterwards, or get another number.
      if (name.kind !== want.kind || name.small !== want.small) this.dress(name, want)
      const { element, line, x, y, shown, place } = name
      Object.assign(name, want, { element, line, x, y, shown, place: found.place })
      if ((pins || want.sticks) && place !== found.place && shown >= 0.04 && !still && want.places[place]) {
        // To its other side it does not jump: it goes, and comes back there.
        name.shown = Math.max(0, shown - seconds * 9)
        name.seen = 0
        name.place = name.shown === 0 ? found.place : place
        Object.assign(name, want.places[name.place]!)
      } else if (want.sticks || shown < 0.04 || still) {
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
      // On its way it can meet one that stands already, or the edge.
      if (taken.some((other) => hits(box, other, 1)) || box.x < 0 || box.y < 0 || box.x + box.w > width || box.y + box.h > height) {
        name.shown = 0
        name.place = found.place
        name.x = box.x = found.x
        name.y = box.y = found.y
      }
      name.wanted = true
      taken.push(box)
      if (pins) lines.push(...legs(pins[name.place]!))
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
      }
    }
  }

  /** Puts them where they belong, together with the picture they were laid for: one that is made beside the page comes later. */
  show(): void {
    for (const name of this.names.values()) this.move(name)
  }

  private freePlace(want: Want, old: Name | undefined, free: (box: Box, place: number) => boolean, width: number, height: number): { x: number; y: number; place: number } | null {
    const { w, h, places, shifts } = want
    const at = (place: number, down: number) => {
      const { x, y } = places[place]!
      // Pushed back into the picture, unless it would leave its note then.
      const inside = { x: clamp(x, EDGE, Math.max(EDGE, width - EDGE - w)), y: clamp(y + down, EDGE, Math.max(EDGE, height - EDGE - h)), w, h }
      if (want.sticks && shifts === 0 && Math.abs(inside.x - x) + Math.abs(inside.y - y) > 1) return null
      return free(inside, place) ? { ...inside, place } : null
    }
    // The one it has already comes first, or it would jump to and fro. It goes back where it belongs once there is room and to spare.
    const order = places.map((_, place) => place)
    if (old && want.sticks && old.place > 0 && old.place < places.length) {
      const first = at(0, 0)
      const spare = first && free({ x: first.x - SPARE, y: first.y - SPARE, w: w + SPARE * 2, h: h + SPARE * 2 }, 0)
      if (!spare) order.sort((a, b) => Number(b === old.place) - Number(a === old.place))
    }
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
      opacity: '0',
    })
    let line: SVGPathElement | null = null
    if (want.pins) {
      line = document.createElementNS(SVG, 'path')
      Object.assign(line.style, { fill: 'none', stroke: want.colour, strokeWidth: '1.5', strokeLinecap: 'square' })
      this.lines.append(line)
    }
    const name: Name = { ...want, element, line, x: 0, y: 0, shown: 0, place: 0, wanted: true }
    this.dress(name, want)
    this.layer.append(element)
    this.names.set(want.key, name)
    return name
  }

  /** What it says, and how it looks. */
  private dress({ element }: Name, { kind, text, title, small, colour, note, region, h }: Want): void {
    const { ink, faint, ground, solid, halo, veil } = COLOURS[this.look!]
    const folder = region !== undefined
    const boxed = (kind !== 'note' && kind !== 'folder') || this.strong
    const size = folder ? this.folderSize : kind === 'loud' || kind === 'source' || kind === 'who' ? LOUD_SIZE : NOTE_SIZE
    element.className = `brain-name is-${kind}`
    if (region !== undefined) element.dataset.region = String(region)
    if (note !== undefined) element.dataset.preview = note
    Object.assign(element.style, {
      font: `${kind === 'note' ? 400 : 600} ${size}px/1 var(--font-ui, inherit)`,
      lineHeight: `${h}px`,
      height: `${h}px`,
      padding: { loud: '0 7px', folder: '0', here: '0 8px', note: '0 2px', source: '0 7px 0 3px', who: '5px 11px 6px 10px', lately: '0 8px' }[kind],
      borderRadius: '4px',
      color: ink,
      background: boxed ? (this.strong ? solid : ground) : veil,
      // On the picture itself the ground has no edge. That of a note is small, and may lie on many arms at once.
      boxShadow: boxed ? 'none' : folder ? `0 0 7px 5px ${veil}` : `0 0 5px 1px ${veil}`,
      textShadow: boxed || folder ? 'none' : `0 0 3px ${halo}, 0 0 6px ${halo}`,
    })
    element.replaceChildren()
    const add = (tag: 'i' | 'b' | 'small' | 'bdi', words: string, style: Partial<CSSStyleDeclaration> = {}): HTMLElement => {
      const one = document.createElement(tag)
      one.textContent = words
      Object.assign(one.style, style)
      element.append(one)
      return one
    }
    if (kind === 'who') {
      const above = { display: 'block', overflow: 'hidden', textOverflow: 'ellipsis' }
      add('b', text, { ...above, font: `650 ${size}px/17px var(--font-ui, inherit)`, color: colour }).dir = 'auto'
      if (!small) return
      const did = add('small', small.slice(0, small.length - title!.length), { ...above, font: `400 ${DID_SIZE}px/17px var(--font-ui, inherit)`, color: faint })
      did.append(Object.assign(document.createElement('bdi'), { textContent: title }))
      return
    }
    if (folder) add('i', '', { display: 'inline-block', width: '7px', height: '7px', marginRight: '8px', verticalAlign: '1px', background: colour })
    if (kind === 'source') add('b', small, { display: 'inline-block', margin: '0 7px 0 0', padding: '0 5px', borderRadius: '4px', font: `650 ${SMALL}px/18px var(--font-ui, inherit)`, background: 'var(--accent)', color: 'var(--text-on-accent)' })
    // The colour of whoever it was, and near enough to that of the name to be read.
    if (kind === 'lately' && small) add('small', small, { fontSize: `${SMALL}px`, fontWeight: '600', marginRight: '6px', color: `color-mix(in srgb, ${colour} 65%, ${ink})` }).dir = 'auto'
    // One that is written from right to left leaves the others where they are.
    add('bdi', text)
    if (folder) add('small', small, { fontSize: `${DID_SIZE}px`, fontWeight: '450', marginLeft: '7px', color: faint, fontVariantNumeric: 'tabular-nums' })
  }

  private move({ element, line, x, y, w, shown, pins, place, colour }: Name): void {
    element.style.width = `${w}px`
    element.style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px)`
    element.style.opacity = shown.toFixed(2)
    const pin = pins?.[place]
    if (!line || !pin) return
    const at = ({ x, y }: Point): string => `${x.toFixed(1)} ${y.toFixed(1)}`
    line.setAttribute('d', `M${at(pin.tip)}L${at(pin.bend)}L${at(pin.end)}`)
    line.setAttribute('opacity', shown.toFixed(2))
    // The line ends in the bar of the name, on the side towards the note.
    Object.assign(element.style, { border: '0', [`border${pin.side}`]: `2.5px solid ${colour}`, borderRadius: ROUND[pin.side] })
  }
}
