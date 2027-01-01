/**
 * SpaceLink — what is lit, what runs along the links, and what is asked for.
 * The pictures draw it. Nothing in here lights up by itself: `glow` and `run`
 * are called by `happen` alone, which only hears of what really happened.
 */
import { WAITS, colourOf } from '../../core/brain/colours'
import type { Look } from '../../core/brain/colours'
import type { Happening, Who, Word } from '../../core/brain/lights'
import { WAY } from '../../core/brain/known'
import type { Brain } from '../../core/brain/places'
import { wayOf } from '../../core/brain/ways'
import type { Way } from '../../core/brain/ways'
import type { NotePath } from '../../types'
import { Glide } from './glide'
import { COMES, CORNERS, HALO, LINK, LIT, PULSE, SQUARE, STATE, agedTo, burnsFor, frontOf, lightOn, rgb, strengthOf } from './picture'
import type { Cells, Colour, Picture, Route, Run, Spark } from './picture'
import type { Sight } from './sight'
import { clamp, ease, mix, project } from './view'
import type { Eye } from './view'

/** Something that came for a note that is not here yet waits so long for the next network. Seconds. */
const PATIENCE = 12
/** The most lights that are under way at a time, or nobody could follow them. */
const MOST_PULSES = 120
/** How many links of one note carry a light when it changes, and when it is read. */
const MOST_SPARKS = 12
const FEW_SPARKS = 5
/** How many links are lit for the note one asks for. */
const MOST_ASKED = 40
const MOST_LINED = 3
/** Of so many neurons that are near the links are seen, and so many of each. */
const MOST_CLOSE = 9
const MOST_LINKS = 12
/** Seconds in which one can read who did something, however short its light was. */
const READS = 4.4
/** So long one sees where somebody was last, and how many of them. */
const STAYS = 40
const MOST_HERE = 12
/** What an answer rests on shows itself one after the other. */
const ONE_BY_ONE = 0.35
/** All else while something is searched or cited, and while a note is chosen. */
const DIM_FOUND = 0.34
const DIM_CHOSEN = 0.5
/** How long a light of a link stays that was just made, and how long a ring takes. */
const THREAD = 4
const RING = 1.2
/** Ways that are kept, because they are asked for in every frame. */
const MOST_WAYS = 1500

export type Held = { note: NotePath; why: 'suggested' | 'took'; who: Who | null }

/** The light on one cell. */
interface Light {
  who: Who | null
  began: number
  takes: number
  strength: number
}
/** What is said beside a note for a moment. */
interface Said extends Light {
  word: Word
}
interface Pulse {
  from: number
  to: number
  who: Who | null
  began: number
  takes: number
  reach: number
  size: number
}
interface Ring {
  i: number
  who: Who | null
  began: number
  /** It opens a little, opens, or closes. */
  how: 'small' | 'opens' | 'closes'
}
interface Later extends Light {
  i: number
  rings: boolean
}
interface HeldSquare extends Held {
  i: number
  /** 0 to 1: how far it is there. */
  open: number
  goes: boolean
}
/** Somebody, and the note they did something with last. */
export interface Here {
  who: Who
  word: Word
  i: number
  /** When they came to it, and when they did something there last. */
  since: number
  seen: number
}

/** All that `fill` needs to know of the picture. */
export interface Around {
  width: number
  height: number
  zoom: number
  eye: Eye
  light: boolean
  accent: Colour
  /** The colours of the rows, three numbers each. */
  tones: Float32Array
  sight: Sight
}
export interface Strokes {
  under: Spark[]
  links: Run[]
  runs: Run[]
  sparks: Spark[]
}

export class Lit {
  readonly glide = new Glide()
  look: Look = 'dark'
  /** Places of cells, or -1. */
  hover = -1
  chosen = -1
  dim = 1
  private places = new Map<NotePath, number>()
  /** The links of note `i` are `beside[first[i]]` up to before `beside[first[i + 1]]`. */
  private first = new Uint32Array(1)
  private beside = new Uint32Array(0)
  private lights = new Map<number, Light>()
  /** In the order in which it happened. */
  private said = new Map<number, Said>()
  private pulses: Pulse[] = []
  /** What lights up when a light that runs has come so far. */
  private later: Later[] = []
  private rings: Ring[] = []
  private threads: { from: number; to: number; who: Who | null; began: number }[] = []
  private held: HeldSquare[] = []
  private holds: readonly Held[] = []
  /** Who did something, by their key, the last one last. */
  private people = new Map<string, Here>()
  private found: readonly NotePath[] = []
  /** The notes an answer rests on, each with the numbers it has there, such as `1, 3`. */
  private cited = new Map<NotePath, string>()
  private citedAt = 0
  /** How many of them have shown themselves. */
  private shown = 0
  private late: { one: Happening; since: number }[] = []
  private renamed = new Map<NotePath, NotePath>()
  /** How much each cell is to stand out: 2 for what was found. And how much the accent is to light it. */
  private goals = new Float32Array(0)
  private tints = new Float32Array(0)
  private moving = new Set<number>()
  /** Where a light of another colour came to one that still burns. */
  private turning = new Set<number>()
  /** The cells whose links are lit, 0 to 1. More than one while the last ones go. */
  private lined = new Map<number, number>()
  private touched = new Set<number>()
  private routes = new Map<number, Route>()
  private nextRoute = 1
  private hoveredSince = 0
  private asks = -1

  get time(): number {
    return this.glide.time
  }
  get still(): boolean {
    return this.glide.still
  }
  get cells(): Cells | null {
    return this.glide.cells
  }
  get brain(): Brain | null {
    return this.glide.cells?.brain ?? null
  }
  placeOf(path: NotePath): number {
    return this.places.get(path) ?? -1
  }
  /** The body of a region is a cell too. */
  bodyOf(region: number): number {
    return this.brain!.paths.length + region
  }
  linksOf(i: number): Uint32Array {
    return this.beside.subarray(this.first[i] ?? 0, this.first[i + 1] ?? 0)
  }
  otherEnd(link: number, i: number): number {
    const { links } = this.brain!
    return links[link * 2] === i ? links[link * 2 + 1]! : links[link * 2]!
  }
  /** The notes linked to this one, the most linked first. */
  private othersOf(i: number, most: number): number[] {
    const { own } = this.cells!
    const all = Array.from(this.linksOf(i), (link) => this.otherEnd(link, i)).filter((one) => one !== i)
    return all.sort((a, b) => own[b * 4 + 2]! - own[a * 4 + 2]! || a - b).slice(0, most)
  }

  /** Another network: what stays glides, what is new grows, what is gone goes. */
  setBrain(brain: Brain): Cells {
    const places = new Map<NotePath, number>()
    brain.paths.forEach((path, i) => places.set(path, i))
    const came = this.glide.setBrain(brain, this.renamed)
    const cells = this.cells!
    this.places = places
    this.renamed.clear()
    this.routes.clear()
    this.touched.clear()
    this.moving.clear()
    this.turning.clear()
    this.lined = new Map([...this.lined].flatMap(([i, seen]) => (came.has(i) ? [[came.get(i)!, seen]] : [])))
    /** What was at a cell that is gone is over. */
    const bring = <Kind extends { i: number }>(all: Kind[]): Kind[] => all.flatMap((one) => (came.has(one.i) ? [{ ...one, i: came.get(one.i)! }] : []))
    const both = <Kind extends { from: number; to: number }>(all: Kind[]): Kind[] =>
      all.flatMap((one) => (came.has(one.from) && came.has(one.to) ? [{ ...one, from: came.get(one.from)!, to: came.get(one.to)! }] : []))
    this.lights = new Map([...this.lights].flatMap(([i, one]) => (came.has(i) ? [[came.get(i)!, one]] : [])))
    this.said = new Map([...this.said].flatMap(([i, one]) => (came.has(i) ? [[came.get(i)!, one]] : [])))
    this.rings = bring(this.rings)
    this.later = bring(this.later)
    this.pulses = both(this.pulses)
    this.threads = both(this.threads)
    this.people = new Map([...this.people].flatMap(([key, one]) => (came.has(one.i) ? [[key, { ...one, i: came.get(one.i)! }]] : [])))
    this.hover = -1
    this.chosen = came.get(this.chosen) ?? -1
    this.wire(brain)
    this.hold(this.holds)
    this.goals = new Float32Array(cells.count)
    this.tints = new Float32Array(cells.count)
    this.asks = -1
    this.settle()
    // What came for a note that was not here yet.
    const late = this.late.filter(({ since }) => this.time - since < PATIENCE)
    this.late = []
    for (const { one, since } of late) if (!this.happen(one)) this.late.at(-1)!.since = since
    return cells
  }

  private wire({ paths, links }: Brain): void {
    const first = new Uint32Array(paths.length + 1)
    for (const end of links) first[end + 1]!++
    for (let i = 0; i < paths.length; i++) first[i + 1]! += first[i]!
    const next = first.slice()
    const beside = new Uint32Array(links.length)
    for (let k = 0; k < links.length; k++) beside[next[links[k]!]!++] = k >> 1
    this.first = first
    this.beside = beside
  }

  /** The way of the link between two notes, as it is drawn from the first one. One of many that are lit has a way of its own. */
  private route(from: number, to: number, isOfMany = false): Route {
    const key = (from * this.places.size + to) * (isOfMany ? -1 : 1)
    const old = this.routes.get(key)
    if (old) return old
    if (this.routes.size >= MOST_WAYS) this.routes.clear()
    const route: Route = { ...wayOf(this.brain!, from, to, isOfMany), id: this.nextRoute++ }
    this.routes.set(key, route)
    return route
  }

  setLook(look: Look): void {
    this.look = look
    for (const [i, { who }] of this.lights) this.paint(i, who)
  }
  private paint(i: number, who: Who | null): void {
    this.cells!.state.set(this.colour(who), i * STATE + 4)
    this.touched.add(i)
  }
  private colour(who: Who | null): Colour {
    return rgb(colourOf(who, this.look))
  }

  setStill(still: boolean): void {
    this.glide.setStill(still)
    if (!still) return
    this.pulses = []
    this.rings = []
    this.later = []
    for (let i = 0; i < (this.cells?.count ?? 0); i++) this.touched.add(i)
  }

  /* ---- what happens ---- */

  /** The one way in. False: a note of it is not here yet, and it waits. */
  happen(one: Happening): boolean {
    const i = this.placeOf(one.note)
    const other = one.to === undefined ? -1 : this.placeOf(one.to)
    const wait = (): boolean => {
      this.late.push({ one, since: this.time })
      return false
    }
    // One of very many only shines.
    const alone = one.many !== true

    if (one.word === 'renamed') {
      if (i >= 0 && other < 0 && one.to !== undefined) this.renamed.set(one.to, one.note)
      if (other < 0) return wait()
      this.glow(other, one, 1.5, 0.7)
      return true
    }
    if (i < 0) return one.word === 'removed' ? true : wait()
    if (one.word === 'link') {
      if (other < 0 || !this.linksOf(i).some((link) => this.otherEnd(link, i) === other)) return wait()
    }

    if (one.who && alone && one.word !== 'removed') {
      const before = this.people.get(one.who.key)
      // Whoever goes on to a note that is linked to the last one comes along that link.
      if (before && before.i !== i && one.word !== 'link' && this.othersOf(i, Infinity).includes(before.i)) this.run(before.i, i, one.who, { size: 1.1 })
      this.come(one.who, one.word, i)
    }
    switch (one.word) {
      case 'read':
        this.glow(i, one, 1.7, 0.75)
        if (alone) this.othersOf(i, FEW_SPARKS).forEach((b, k) => this.run(i, b, one.who, { after: 0.14 * k, reach: 0.36, size: 0.75 }))
        break
      case 'found':
        this.glow(i, one, 1.6, 0.6)
        break
      case 'made':
      case 'changed':
        this.glow(i, one, 2.6, 1)
        if (!alone) break
        if (one.word === 'made') this.glide.grow(i)
        if (!this.still) this.rings.push({ i, who: one.who, began: this.time, how: 'opens' })
        this.othersOf(i, MOST_SPARKS).forEach((b, k) => this.run(i, b, one.who, { after: 0.1 + 0.21 * k }))
        break
      case 'removed':
        this.glow(i, one, 0.8, 0.6)
        if (!one.earlier) this.glide.go(i)
        break
      case 'suggested':
      case 'took':
        this.glow(i, one, 2.2, 0.9)
        break
      case 'finished':
        this.glow(i, one, 2.2, 1)
        if (alone && !this.still) this.rings.push({ i, who: one.who, began: this.time, how: 'closes' })
        break
      case 'link':
        this.glow(i, one, 2, 1)
        if (!alone) break
        this.run(i, other, one.who, { size: 1.4 })
        this.threads.push({ from: i, to: other, who: one.who, began: this.time })
        break
      default:
    }
    return true
  }

  private glow(i: number, one: Happening, takes: number, strength: number): void {
    const light: Light = { who: one.who, began: this.time, takes, strength }
    this.shine(i, light)
    this.said.delete(i)
    if (one.many !== true) this.said.set(i, { ...light, word: one.word })
  }

  /** A light that goes along the link of two notes. The bodies it goes through shine, and so does the note at its end: it answers. */
  private run(from: number, to: number, who: Who | null, { reach = 1, after = 0, size = 1 }: { reach?: number; after?: number; size?: number }): void {
    if (this.still) {
      // Nothing runs, but one sees to which notes it would have.
      if (reach === 1) this.later.push({ i: to, who, began: this.time, takes: 2.6, strength: 0.7, rings: false })
      return
    }
    if (this.pulses.length >= MOST_PULSES) return
    const { long, bodies } = this.route(from, to)
    const began = this.time + after
    const takes = clamp(0.75 + long * 0.42, 0.9, 2.3)
    this.pulses.push({ from, to, who, began, takes, reach, size })
    for (const { region, at } of bodies) {
      const part = (at - 0.02) / (long * reach)
      if (part <= 1) this.later.push({ i: this.bodyOf(region), who, began: began + takes * whenAt(part), takes: 0.9, strength: 0.62 * Math.min(1, size), rings: false })
    }
    if (reach === 1) this.later.push({ i: to, who, began: began + takes, takes: 2.1, strength: 0.95, rings: true })
  }

  /**
   * Puts a light on a cell. Where one burns already it goes on from as bright as that is, and turns from its colour
   * into the new one: through the body of a folder runs one after the other, and each would make it dark for a moment.
   */
  private shine(i: number, light: Light): void {
    const { cells, time, still } = this
    const { takes, strength, who } = light
    const before = lightOn(cells!, i, time, still)
    // What is out in the arms stays there. It would go dark, and come once more.
    const isOut = before > 0.05 && frontOf(cells!.state, i, time) > 0.5
    const began = before > 0 ? Math.min(light.began, time - agedTo(before, strength, takes, still)) : light.began
    this.lights.set(i, { ...light, began })
    cells!.state.set([began, isOut ? -takes : takes, strength], i * STATE)
    this.touched.add(i)
    if (before > 0.05 && !still) this.turning.add(i)
    else this.paint(i, who)
  }

  /** Somebody is at this note now. */
  private come(who: Who, word: Word, i: number): void {
    const before = this.people.get(who.key)
    this.people.delete(who.key)
    this.people.set(who.key, { who, word, i, since: before?.i === i ? before.since : this.time, seen: this.time })
    for (const key of this.people.keys()) if (this.people.size > MOST_HERE) this.people.delete(key)
  }

  /**
   * Who it was that suggested a change to `note`, where that was not known yet
   * when it was lit. False when that light is over, and there is nothing new to see.
   */
  named(note: NotePath, who: Who): boolean {
    for (const waits of this.late) {
      const { one } = waits
      if (one.word === 'suggested' && one.note === note) waits.one = { ...one, who: one.who ?? who }
    }
    const i = this.placeOf(note)
    const said = this.said.get(i)
    if (!said || said.word !== 'suggested' || said.who !== null) return false
    said.who = who
    const light = this.lights.get(i)
    if (light && light.who === null) {
      light.who = who
      this.paint(i, who)
    }
    this.come(who, 'suggested', i)
    return true
  }

  /* ---- what stays ---- */

  /** False when they are the same as before, and there is nothing new to see. */
  hold(all: readonly Held[]): boolean {
    this.holds = all
    const kept: HeldSquare[] = []
    let isNew = false
    for (const one of all) {
      const i = this.placeOf(one.note)
      // Two suggestions for one note are one square: on each other they would be a brighter one.
      if (i < 0 || kept.some((other) => other.i === i && other.why === one.why)) continue
      const before = this.held.find((old) => old.note === one.note && old.why === one.why)
      isNew ||= !before || before.goes || before.i !== i || before.who?.key !== one.who?.key
      kept.push({ ...one, i, open: before?.open ?? (this.still ? 1 : 0), goes: false })
    }
    for (const old of this.held) {
      if (kept.some((one) => one.note === old.note && one.why === old.why)) continue
      isNew ||= !old.goes
      const i = this.placeOf(old.note)
      if (!this.still && i >= 0) kept.push({ ...old, i, goes: true })
    }
    this.held = kept
    return isNew
  }

  find(paths: readonly NotePath[]): void {
    this.found = paths
    this.settle()
  }
  /** The notes an answer rests on. False when they are the same as before, and there is nothing new to see. */
  sources(notes: readonly { path: NotePath; number: number }[]): boolean {
    const cited = new Map<NotePath, string>()
    for (const { path, number } of notes) cited.set(path, cited.has(path) ? `${cited.get(path)}, ${number}` : `${number}`)
    if (JSON.stringify([...cited]) === JSON.stringify([...this.cited])) return false
    // One more source of the same answer comes after the others.
    const goesOn = this.cited.size > 0 && [...this.cited.keys()].every((path, k) => [...cited.keys()][k] === path)
    if (!goesOn) this.citedAt = this.time
    else this.citedAt = Math.max(this.citedAt, this.time - this.cited.size * ONE_BY_ONE)
    this.cited = cited
    this.shown = 0
    this.unfold()
    this.settle()
    return true
  }
  /** How many sources have come by now. True when that is another number than before. */
  private unfold(): boolean {
    const shown = this.still ? this.cited.size : clamp(Math.floor((this.time - this.citedAt) / ONE_BY_ONE) + 1, 0, this.cited.size)
    if (shown === this.shown) return false
    this.shown = shown
    return true
  }
  /** Where they are. While somebody searches it is what they find that stands out, and these come back afterwards. */
  *sourced(): Generator<number> {
    if (this.found.length > 0) return
    let k = 0
    for (const path of this.cited.keys()) {
      if (k++ >= this.shown) return
      const i = this.placeOf(path)
      if (i >= 0) yield i
    }
  }
  /** The numbers a note has in the answer; empty for any other note. */
  numberOf(path: NotePath): string {
    return this.cited.get(path) ?? ''
  }

  /** Whether some notes stand out from all others. */
  get searched(): boolean {
    return this.found.length + this.cited.size > 0
  }
  /** Whether it is one of those. */
  isFound(i: number): boolean {
    return this.goals[i] === 2
  }

  point(i: number): void {
    if (i === this.hover) return
    this.hover = i
    this.hoveredSince = this.time
  }
  choose(i: number): void {
    this.chosen = i
  }

  /** The cell whose links are lit: the one in the hand, the one under the pointer, or the chosen one. */
  private get asked(): number {
    const { cell } = this.glide.hand
    if (cell >= 0) return cell
    // Passing over a neuron on the way to another one asks nothing.
    return this.hover >= 0 && (this.still || this.time - this.hoveredSince > 0.09 || this.asks === this.hover) ? this.hover : this.chosen
  }
  /** All else steps back for these. */
  private get dimTo(): number {
    return this.searched ? DIM_FOUND : this.chosen >= 0 ? DIM_CHOSEN : 1
  }

  /** How much each cell stands out, after something else is searched or asked for. */
  private settle(): void {
    if (!this.cells) return
    const { state, own, brain } = this.cells
    const goals = new Float32Array(this.goals.length)
    const tints = new Float32Array(goals.length)
    const more = (i: number, much: number, tint = much): void => {
      goals[i] = Math.max(goals[i]!, much)
      tints[i] = Math.max(tints[i]!, tint)
    }
    for (const path of this.found) if (this.places.has(path)) more(this.placeOf(path), 2, 1)
    for (const i of this.sourced()) more(i, 2, 1)
    for (const i of new Set([this.chosen, this.asks])) {
      if (i < 0) continue
      // What one only points at is lit softly.
      const isChosen = i === this.chosen
      more(i, isChosen ? 0.9 : 0.5)
      for (const link of this.linksOf(i)) more(this.otherEnd(link, i), isChosen ? 0.6 : 0.25)
      // With its body a whole folder is chosen. Its notes keep their colour.
      if (isChosen && i >= brain.paths.length) for (let note = 0; note < brain.paths.length; note++) if (own[note * 4 + 1] === own[i * 4 + 1]) more(note, 0.9, 0)
    }
    for (let i = 0; i < goals.length; i++) if (Math.min(1, goals[i]!) !== state[i * STATE + 3] || tints[i] !== state[i * STATE + 7]) this.moving.add(i)
    this.goals = goals
    this.tints = tints
  }

  /* ---- time ---- */

  advance(seconds: number): void {
    this.glide.advance(seconds)
    const { time, still, cells } = this
    const part = still ? 1 : 1 - Math.exp(-seconds * 6)
    const asked = this.asked
    const isNew = this.unfold()
    if (asked !== this.asks || isNew || this.chosen !== this.settledFor) {
      this.asks = asked
      this.settledFor = this.chosen
      this.settle()
    }
    // The links of a cell come and go, and only of the last few: whoever passes over many would drag a net behind.
    if (this.asks >= 0 && !this.lined.has(this.asks)) this.lined.set(this.asks, 0)
    for (const [i, seen] of this.lined) {
      const isAsked = i === this.asks
      const now = mix(seen, isAsked ? 1 : 0, still ? 1 : 1 - Math.exp(-seconds * 10))
      if (!isAsked && (now < 0.02 || this.lined.size > MOST_LINED)) this.lined.delete(i)
      else this.lined.set(i, now > 0.99 ? 1 : now)
    }
    const dim = this.dimTo
    this.dim = Math.abs(dim - this.dim) < 0.004 ? dim : mix(this.dim, dim, part)
    if (cells) {
      const { state } = cells
      for (const i of this.moving) {
        let there = true
        for (const [at, goal] of [[3, Math.min(1, this.goals[i]!)], [7, this.tints[i]!]] as const) {
          const now = mix(state[i * STATE + at]!, goal, part)
          const isThere = Math.abs(goal - now) < 0.01
          state[i * STATE + at] = isThere ? goal : now
          there &&= isThere
        }
        if (there) this.moving.delete(i)
        this.touched.add(i)
      }
    }
    for (const i of this.turning) {
      const light = this.lights.get(i)
      const at = i * STATE + 4
      let far = 0
      if (light) {
        this.colour(light.who).forEach((goal, j) => {
          const now = mix(cells!.state[at + j]!, goal, still ? 1 : 1 - Math.exp(-seconds * 16))
          cells!.state[at + j] = now
          far = Math.max(far, Math.abs(goal - now))
        })
        this.touched.add(i)
      }
      if (far < 0.01) this.turning.delete(i)
    }
    // What was due comes as if somebody had looked all the time: it may be over already.
    const due = this.later.filter(({ began }) => began <= time).sort((a, b) => a.began - b.began)
    if (due.length > 0) this.later = this.later.filter(({ began }) => began > time)
    for (const { i, rings, ...light } of due) {
      if (rings) this.rings.push({ i, who: light.who, began: light.began, how: 'small' })
      if (lightOn(cells!, i, time, still) < light.strength) this.shine(i, light)
    }
    this.pulses = this.pulses.filter((one) => time < one.began + one.takes + 0.9)
    this.rings = this.rings.filter((one) => time < one.began + RING)
    this.threads = this.threads.filter((one) => time < one.began + this.threadTakes)
    for (const [i, one] of this.lights) if (time >= one.began + burnsFor(one.takes, still)) this.lights.delete(i)
    for (const [i, one] of this.said) if (time >= one.began + this.readsFor(one)) this.said.delete(i)
    for (const [key, one] of this.people) if (time >= one.seen + STAYS) this.people.delete(key)
    this.late = this.late.filter((one) => time - one.since < PATIENCE)
    this.held = this.held.filter((one) => {
      one.open = still ? (one.goes ? 0 : 1) : mix(one.open, one.goes ? 0 : 1, 1 - Math.exp(-seconds * 5))
      return !one.goes || one.open > 0.02
    })
  }
  private settledFor = -1

  private get threadTakes(): number {
    return this.still ? THREAD * 2 : THREAD
  }
  /** How long it is said that something happened. */
  private readsFor({ takes, who }: Said): number {
    return Math.max(who ? READS : 0, burnsFor(takes, this.still))
  }

  /** Seconds until there is something else to see. 0: something moves just now. */
  next(): number {
    const { time, still, glide } = this
    if (glide.goes || glide.hand.holds) return 0
    if ([...this.lined.values()].some((one) => one < 1)) return 0
    if (this.moving.size > 0 || this.touched.size > 0 || Math.abs(this.dim - this.dimTo) > 0.003) return 0
    if (this.asked !== this.asks || this.pulses.length + this.rings.length > 0) return 0
    if (this.hover >= 0 && this.asks !== this.hover) return 0
    if (!still) {
      if (this.held.some((one) => (one.goes ? one.open > 0 : one.open < 0.98))) return 0
      if (this.lights.size + this.said.size + this.threads.length > 0 || this.shown < this.cited.size) return 0
      // The last source still comes nearer to its place.
      return this.cited.size > 0 && time - this.citedAt < this.shown * ONE_BY_ONE + 2 ? 0 : Infinity
    }
    // Without movement a light comes, stands, and goes: between that there is nothing to draw.
    let least = Infinity
    const goes = (at: number, takes: number): void => {
      if (time < at + takes) least = Math.min(least, Math.max(0, at - time))
    }
    for (const { began, takes } of [...this.lights.values(), ...this.said.values()]) {
      if (time - began < COMES) return 0
      goes(began + takes * 2, 0.4)
    }
    // First its light goes, and then who it was, where that is there longer.
    for (const { began, who, takes } of this.said.values()) if (who && takes * 2 < READS - 0.4) goes(began + READS - 0.4, 0.4)
    for (const { seen } of this.people.values()) goes(seen + STAYS, 0.05)
    for (const { began } of this.threads) goes(began + this.threadTakes, 0.05)
    for (const { began } of this.later) least = Math.min(least, began - time)
    return Math.max(0, least)
  }

  /** Tells the picture which cells are lit differently now. */
  hand(picture: Picture): void {
    if (this.touched.size === 0) return
    if (this.touched.size > 64) {
      let from = Infinity
      let to = 0
      for (const i of this.touched) {
        if (i < from) from = i
        if (i > to) to = i
      }
      picture.touch(from, to + 1)
    } else for (const i of this.touched) picture.touch(i, i + 1)
    this.touched.clear()
  }

  /** The notes whose name is said for a moment because something happened there, the newest first. */
  *lately(): Generator<{ i: number; who: Who | null; seen: number }> {
    for (const [i, { who, began, takes, strength }] of [...this.said].reverse()) {
      const age = this.time - began
      // Who it was stays long enough to be read, even when the light was short.
      yield { i, who, seen: Math.max(strength * strengthOf(age, takes, this.still), who ? 0.5 * ease(0, COMES, age) * (1 - ease(READS - 0.4, READS, age)) : 0) }
    }
  }

  /** Who did something in the last moments and where, the newest first, and how much is seen of it (0 to 1). */
  *here(): Generator<Here & { faint: number }> {
    if (this.cited.size > 0) return
    for (const one of [...this.people.values()].reverse()) yield { ...one, faint: this.still ? 1 : 1 - ease(STAYS * 0.7, STAYS, this.time - one.seen) }
  }

  /** The notes with a square or a light, which no line should go through. */
  *busy(): Generator<number> {
    for (const { i } of this.held) yield i
    yield* this.said.keys()
    for (const { i } of this.here()) yield i
    yield* this.sourced()
  }

  /** Whether there is a square around it that stays: what waits for the reader, or a task that somebody has. */
  hasSquare(i: number): boolean {
    return this.held.some((one) => one.i === i)
  }

  /** Half of how wide the square around a cell is, in pixels. */
  static around(half: number): number {
    return half * 1.75 + 8
  }

  /* ---- one frame ---- */

  /** What is drawn anew in every frame. The floating, the hand and the way from the network before are in all of it. */
  fill({ width, height, zoom, eye, light, accent, tones, sight }: Around): Strokes {
    const strokes: Strokes = { under: [], links: [], runs: [], sparks: [] }
    const { cells, glide, time, still, dim } = this
    if (!cells) return strokes
    const { spots } = sight
    const { under, links, runs, sparks } = strokes
    const toneOf = (row: number): Colour => [tones[row * 3]!, tones[row * 3 + 1]!, tones[row * 3 + 2]!]
    const spark = (i: number, size: number, colour: Colour, seen: number, kind: Spark['kind'] = HALO, thick = 0, to = sparks): void => {
      if (seen < 0.004 || spots[i * 4 + 2]! <= 0) return
      to.push({ x: spots[i * 4]!, y: spots[i * 4 + 1]!, size, kind, thick, colour, seen })
    }
    const half = (i: number): number => spots[i * 4 + 3]!
    const box = (i: number): number => Lit.around(half(i))

    // Around each large cell it is a little lighter. On paper it is not.
    const glows = light ? 0 : 0.13 * dim * (1 - ease(3, 9, zoom))
    if (glows > 0.004) {
      const { brain, before, own } = cells
      const all = [...brain.regions, ...(before?.regions ?? [])]
      for (let i = brain.paths.length; i < cells.count; i++) {
        const { body, reach } = all[own[i * 4 + 1]!] ?? {}
        // Only bodies stand out so much. Those that are going are among the notes that are.
        if (own[i * 4 + 2] !== 1 || !body || !reach) continue
        spark(i, (half(i) / body) * reach * 0.95, toneOf(own[i * 4 + 1]!), glows * 0.55, HALO, 0, under)
        spark(i, half(i) * 5, toneOf(own[i * 4 + 1]!), glows * 1.5, HALO, 0, under)
      }
    }

    // Links end at notes. While these are on their way to other places, they are not there yet.
    const there = ease(0.6, 1, glide.part) * glide.grown
    const whole = (from: number, to: number, run: Omit<Run, 'route' | 'head' | 'long'>, part = 1, isOfMany = false): Run => {
      const route = this.route(from, to, isOfMany)
      return { route, head: route.long * part, long: route.long * part, ...run }
    }
    const isCited = this.cited.size > 0 && this.found.length === 0
    if (there > 0) {
      for (const i of sight.close.slice(0, MOST_CLOSE)) {
        const seen = ease(8, 20, half(i)) * 0.9 * dim * there * (isCited ? 1 : 1 - (this.lined.get(i) ?? 0))
        if (seen < 0.004) continue
        for (const other of this.othersOf(i, MOST_LINKS)) {
          const run = whole(i, other, { kind: LINK, thick: 0.0021, seen, each: 0.052, colour: toneOf(cells.own[i * 4 + 1]!) })
          links.push({ ...run, to: toneOf(run.route.g) })
        }
      }
      if (!isCited) {
        for (const [i, much] of this.lined) {
          for (const other of this.othersOf(i, MOST_ASKED)) runs.push(whole(i, other, { kind: LIT, thick: 1.2, seen: much * 0.85 * there, each: 0.055, colour: accent }, 1, true))
        }
      }
    }

    // A new link stays lit for a while.
    for (const { from, to, who, began } of this.threads) {
      const seen = still ? 0.9 : 0.9 * (1 - ease(0.4, 1, (time - began) / THREAD))
      runs.push(whole(from, to, { kind: LIT, thick: 1.6, seen, each: 0.055, colour: this.colour(who) }))
    }

    // What an answer rests on. What joins these is lit, too.
    const cited = [...this.sourced()]
    const comes = (k: number): number => (still ? 9 : time - this.citedAt - k * ONE_BY_ONE)
    cited.forEach((i, k) => {
      const linked = new Set(this.othersOf(i, Infinity))
      // It goes from one to the other as soon as both are there.
      cited.forEach((other, n) => {
        if (n > k && linked.has(other)) runs.push(whole(i, other, { kind: LIT, thick: 1.7, seen: 0.95 * there, each: 0.055, colour: accent }, ease(0, 1.6, comes(n))))
      })
      spark(i, 30 + half(i) + 6 * Math.exp(-3 * comes(k)), accent, light ? 0.5 : 0.62)
    })

    const at = [0, 0, 0]
    // On a small screen from far away they would cover what they run along.
    const thin = width < 760 ? mix(0.6, 1, ease(1, 3, zoom)) : 1
    for (const { from, to, who, began, takes, reach, size } of this.pulses) {
      const age = time - began
      if (age < 0) continue
      const route = this.route(from, to)
      const all = route.long * reach
      const head = all * wayAt(age / takes)
      const tail = Math.min(0.4 * Math.sqrt(size), all * 0.7)
      const over = Math.max(0, age - takes)
      const seen = reach < 1 ? 1 - ease(0.55, 1.15, age / takes) : 1
      // Its end follows into the note it came to.
      const end = reach < 1 ? head : head + (over / 0.55) * tail
      if (seen <= 0 || end - tail > all) continue
      const colour = this.colour(who)
      runs.push({ route, kind: PULSE, head: end, long: tail, thick: 2.7 * size * thin, seen, each: 0.034, colour })
      if (over > 0) continue
      const part = along(route, head / route.long, at)
      glide.place(at, route.f, route.g, part)
      project(eye.matrix, at[0]!, at[1]!, at[2]!, at)
      if (at[2]! > 0) sparks.push({ x: at[0]! * width, y: at[1]! * height, size: (light ? 11 : 17) * size, kind: HALO, thick: 0, colour, seen: seen * (light ? 0.5 : 0.95) })
    }

    // A cell that is lit has light around it, and what changes opens a square once.
    if (!light) {
      for (const [i, { began, takes, strength }] of this.lights) {
        const seen = strength * strengthOf(time - began, takes, still)
        const o = i * STATE + 4
        if (seen > 0.02) spark(i, 12 + half(i) * 4.2, [cells.state[o]!, cells.state[o + 1]!, cells.state[o + 2]!], seen * 0.62)
      }
    }
    for (const { i, who, began, how } of this.rings) {
      const t = (time - began) / RING
      const small = how === 'small'
      const open = how === 'closes' ? 1 - ease(0, 1, t) : 1 - (1 - t) ** 3
      const seen = how === 'closes' ? ease(0, 0.25, t) * (1 - ease(0.8, 1, t)) : (1 - t) ** 1.6 * (small ? 0.75 : 1)
      spark(i, half(i) * 1.5 + mix(5, small ? 20 : 44, open), this.colour(who), seen, SQUARE, small ? 1.2 : 1.6)
    }

    // What waits for the reader, and what somebody has taken on. An answer is read without them.
    const waits = rgb(WAITS[this.look])
    if (!isCited) {
      for (const { i, why, who, open } of this.held) {
        const seen = open * mix(0.55, 1, dim)
        const wide = box(i) * mix(1.9, 1, open)
        if (why === 'suggested') spark(i, wide + (still ? 0 : 1.2 * Math.sin(time * 2.1)), waits, seen, SQUARE, 1.5)
        else spark(i, wide - 1, this.colour(who), seen * 0.8, SQUARE, 1.1)
      }
    }
    for (const { i, who, since, seen, faint } of this.here()) {
      const work = Math.exp((seen - time) / 1.2)
      spark(i, box(i) + 3 + (still ? 0 : 5 * Math.exp((since - time) * 5)), this.colour(who), faint * mix(0.85, 1, work), CORNERS, 1.8)
    }
    for (const i of cited) spark(i, box(i) + 1, accent, 1, SQUARE, 1.7)
    if (this.chosen >= 0 && !cited.includes(this.chosen)) spark(this.chosen, box(this.chosen), accent, 1, CORNERS, 1.8)
    return strokes
  }
}

/** How far a light has come after `part` of its time: it starts and arrives softly. */
const wayAt = (part: number): number => {
  const t = clamp(part, 0, 1)
  return mix(t, t * t * (3 - 2 * t), 0.55)
}
/** The other way round: when it has come so far. */
function whenAt(way: number): number {
  let [least, most] = [0, 1]
  for (let i = 0; i < 20; i++) {
    const middle = (least + most) / 2
    if (wayAt(middle) < way) least = middle
    else most = middle
  }
  return (least + most) / 2
}

/** The place `part` of the way along, 0 to 1. Gives how much it belongs to the cell it goes to. */
function along({ line }: Way, part: number, to: number[]): number {
  const u = clamp(part, 0, 1) * (WAY - 1)
  const i = Math.min(WAY - 2, Math.floor(u))
  const at = (j: number): number => mix(line[i * 4 + j]!, line[i * 4 + 4 + j]!, u - i)
  for (let j = 0; j < 3; j++) to[j] = at(j)
  return at(3)
}
