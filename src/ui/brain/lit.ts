/**
 * SpaceLink — what is lit, what travels along the fibres, and what is asked
 * for. The pictures draw it. Nothing in here lights up by itself: `glow` and
 * `run` are called by `happen` alone, which only hears of what really happened.
 */
import { WAITS, colourOf } from '../../core/brain/colours'
import type { Look } from '../../core/brain/colours'
import type { Happening, Who, Word } from '../../core/brain/lights'
import { WAY } from '../../core/brain/known'
import type { Brain } from '../../core/brain/places'
import type { NotePath } from '../../types'
import { ARC, RING, SPARK } from './picture'
import type { Colour, Frame, Neurons, Picture } from './picture'
import { bodyOf, ease, mix, rounded, rounder } from './view'

/** Finds the way of a link that is not drawn. Only a very large brain has such links, so it is fetched with the first one. */
let wayOf: typeof import('../../core/brain/ways').wayOf | null = null
async function fetchWays(): Promise<void> {
  wayOf ??= (await import('../../core/brain/ways')).wayOf
}

/** Something that came for a note that is not here yet waits so long for the next brain. Seconds. */
const PATIENCE = 12
/** The most that is under way at a time. */
const MOST_PULSES = 260
/** How many fibres of one note carry a spark. */
const MOST_SPARKS = 14
/** How many fibres are lit for the note one asks for. */
const MOST_ASKED = 110
/** A light comes in this time and not at once. */
const COMES = 0.12
/** Seconds in which one can read who did something, however short its light was. */
const READS = 4.4
/** How long a neuron needs to grow, to go, and to glide elsewhere. */
export const GROWS = 1.3
export const GOES = 1.5
export const GLIDES = 1.5
const LONG_AGO = -1e6
const NEVER = 1e9

export type Held = { note: NotePath; why: 'suggested' | 'took'; who: Who | null }

interface Burning {
  i: number
  word: Word
  who: Who | null
  began: number
  takes: number
  strength: number
  /** Whether its name is shown for a moment. */
  named: boolean
}

interface Pulse {
  way: Float32Array
  back: boolean
  colour: Colour
  began: number
  takes: number
  reach: number
  size: number
}

interface Ring {
  i: number
  colour: Colour
  began: number
  takes: number
  /** It opens, or it closes. */
  closes: boolean
}

interface HeldRing extends Held {
  i: number
  /** 0 to 1: how far it is open. */
  open: number
  goes: boolean
}

export const rgb = (hex: string): Colour => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255) as Colour

/** The same colour, a little stronger. The pale tones of the regions are right for a dot beside a name; on dark, translucent skin they would be grey. */
export function lively([r, g, b]: Colour, more: number): Colour {
  const grey = r * 0.3 + g * 0.59 + b * 0.11
  return [r, g, b].map((one) => Math.max(0, Math.min(1, grey + (one - grey) * more))) as Colour
}

export class Lit {
  neurons: Neurons | null = null
  time = 0
  still = false
  look: Look = 'dark'
  /** Places of notes, or -1. */
  hover = -1
  chosen = -1
  dim = 1
  private places = new Map<NotePath, number>()
  /** The links of note `i` are `beside[first[i]]` up to before `beside[first[i + 1]]`. */
  private first = new Uint32Array(1)
  private beside = new Uint32Array(0)
  private burning: Burning[] = []
  private pulses: Pulse[] = []
  private rings: Ring[] = []
  private threads: { way: Float32Array; back: boolean; colour: Colour; began: number }[] = []
  private held: HeldRing[] = []
  private holds: readonly Held[] = []
  private found: readonly NotePath[] = []
  /** The notes an answer rests on, each with the numbers it has there, such as `1, 3`. */
  private cited = new Map<NotePath, string>()
  private late: { one: Happening; since: number }[] = []
  private renamed = new Map<NotePath, NotePath>()
  /** How much each note is to stand out, and those that are not there yet. */
  private goals = new Float32Array(0)
  private moving = new Set<number>()
  private touched = new Set<number>()
  /** Ways of links beyond those that are drawn. */
  private more = new Map<number, Float32Array>()
  private hoveredSince = 0
  private asks = -1
  private gliding = LONG_AGO

  get brain(): Brain | null {
    return this.neurons?.brain ?? null
  }
  placeOf(path: NotePath): number {
    return this.places.get(path) ?? -1
  }
  linksOf(i: number): Uint32Array {
    return this.beside.subarray(this.first[i]!, this.first[i + 1]!)
  }
  otherEnd(link: number, i: number): number {
    const { links } = this.brain!
    return links[link * 2] === i ? links[link * 2 + 1]! : links[link * 2]!
  }
  /** 0 to 1: how far it is on the way from the brain before. */
  get glide(): number {
    return this.still ? 1 : ease(0, GLIDES, this.time - this.gliding)
  }

  /** Where a note is just now, in the size of the full brain. The card does the same sum. */
  where(i: number, to: Float32Array | number[], o = 0): void {
    const { at, from } = this.neurons!
    const part = this.glide
    for (let j = 0; j < 3; j++) to[o + j] = at[i * 4 + j]!
    if (part === 1) return
    let before = 0
    let after = 0
    let now = 0
    for (let j = 0; j < 3; j++) {
      const a = from[i * 4 + j]!
      const b = at[i * 4 + j]!
      const here = mix(a, b, part)
      to[o + j] = here
      before += a * a
      after += b * b
      now += here * here
    }
    // Around the outside, not through the middle.
    const out = mix(Math.sqrt(before), Math.sqrt(after), part) / (Math.sqrt(now) || 1)
    for (let j = 0; j < 3; j++) to[o + j] = to[o + j]! * mix(1, out, 0.85)
  }

  /** Another brain: what stays glides, what is new grows, what is gone goes. */
  setBrain(brain: Brain): Neurons {
    const before = this.neurons
    const count = brain.paths.length
    const places = new Map<NotePath, number>()
    brain.paths.forEach((path, i) => places.set(path, i))
    const going: number[] = []
    const moved = new Set(this.renamed.values())
    if (before) {
      before.brain.paths.forEach((path, i) => {
        if (!places.has(path) && !moved.has(path)) going.push(i)
      })
    }
    const all = count + going.length
    const neurons: Neurons = {
      brain,
      count: all,
      at: new Float32Array(all * 4),
      from: new Float32Array(all * 4),
      up: new Float32Array(all * 4),
      region: new Uint8Array(all),
      life: new Float32Array(all * 2),
      lit: new Uint8Array(all * 4),
      state: new Float32Array(all * 4),
    }
    neurons.at.set(brain.at.subarray(0, count * 4))
    neurons.from.set(neurons.at)
    neurons.up.set(brain.up.subarray(0, count * 4))
    neurons.region.set(brain.region.subarray(0, count))
    const here = [0, 0, 0]
    /** All that is known of a note goes with it to its new place in the lists. */
    const bring = (i: number, old: number): void => {
      this.where(old, here)
      for (let j = 0; j < 3; j++) neurons.from[i * 4 + j] = here[j]!
      neurons.from[i * 4 + 3] = before!.at[old * 4 + 3]!
      neurons.life.set(before!.life.subarray(old * 2, old * 2 + 2), i * 2)
      neurons.lit.set(before!.lit.subarray(old * 4, old * 4 + 4), i * 4)
      neurons.state.set(before!.state.subarray(old * 4, old * 4 + 4), i * 4)
    }
    const cameTo = new Map<number, number>()
    for (let i = 0; i < count; i++) {
      const path = brain.paths[i]!
      const old = this.places.get(path) ?? this.places.get(this.renamed.get(path) ?? '')
      if (before && old !== undefined) {
        bring(i, old)
        cameTo.set(old, i)
        continue
      }
      neurons.life[i * 2] = this.still ? LONG_AGO : before ? this.time + 0.3 : this.time + this.wakesAfter(neurons, i)
      neurons.life[i * 2 + 1] = NEVER
      neurons.state[i * 4] = LONG_AGO
      neurons.state[i * 4 + 1] = 1
    }
    going.forEach((old, k) => {
      const i = count + k
      neurons.at.set(before!.at.subarray(old * 4, old * 4 + 4), i * 4)
      neurons.up.set(before!.up.subarray(old * 4, old * 4 + 4), i * 4)
      neurons.region[i] = 255
      bring(i, old)
      if (this.still) neurons.life[i * 2 + 1] = LONG_AGO
      else neurons.life[i * 2 + 1] = Math.min(this.time, neurons.life[i * 2 + 1]!)
    })
    this.burning = this.burning.flatMap((one) => (cameTo.has(one.i) ? [{ ...one, i: cameTo.get(one.i)! }] : []))
    this.rings = this.rings.flatMap((one) => (cameTo.has(one.i) ? [{ ...one, i: cameTo.get(one.i)! }] : []))
    this.hover = -1
    this.chosen = cameTo.get(this.chosen) ?? -1
    this.gliding = before && !this.still ? this.time : LONG_AGO
    this.neurons = neurons
    this.places = places
    this.renamed.clear()
    this.more.clear()
    this.touched.clear()
    this.wire(brain)
    if (brain.links.length > brain.fibres.ends.length) void fetchWays().catch(() => {})
    this.hold(this.holds)
    this.goals = new Float32Array(all)
    this.asks = -1
    this.settle()
    // What came for a note that was not here yet.
    const late = this.late.filter(({ since }) => this.time - since < PATIENCE)
    this.late = []
    for (const { one, since } of late) if (!this.happen(one)) this.late.push({ one, since })
    return neurons
  }

  /** At the beginning they wake one after the other, from the stem upwards. */
  private wakesAfter({ at, up }: Neurons, i: number): number {
    return 0.15 + 0.9 * ease(-0.8, 0.75, at[i * 4 + 1]!) + 0.5 * up[i * 4 + 3]!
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

  setLook(look: Look): void {
    this.look = look
    for (const { i, who } of this.burning) this.paint(i, who)
    // What is under way belongs to the look before, and is over in a moment.
    this.pulses = []
    this.rings = []
    this.threads = []
  }

  private paint(i: number, who: Who | null): void {
    const colour = rgb(colourOf(who, this.look))
    for (let j = 0; j < 3; j++) this.neurons!.lit[i * 4 + j] = colour[j]! * 255
    this.touched.add(i)
  }

  setStill(still: boolean): void {
    this.still = still
    if (!still) return
    this.pulses = []
    this.rings = []
    if (this.neurons) this.neurons.life.forEach((at, k) => at > this.time - 5 && at < this.time + 5 && (this.neurons!.life[k] = LONG_AGO))
    this.touchAll()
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
    const colour = rgb(colourOf(one.who, this.look))
    const calm = this.still || one.many === true

    if (one.word === 'renamed') {
      if (i >= 0 && other < 0 && one.to !== undefined) this.renamed.set(one.to, one.note)
      if (other < 0) return wait()
      this.glow(other, one, 1.5, 0.7)
      return true
    }
    if (i < 0) return one.word === 'removed' ? true : wait()

    // The most linked first, and only of those that are drawn.
    const drawn = this.brain!.fibres.ends.length / 2
    const links = this.linksOf(i).filter((link) => link < drawn).subarray(0, MOST_SPARKS)
    switch (one.word) {
      case 'read':
      case 'found':
        this.glow(i, one, one.word === 'read' ? 1.5 : 1.2, one.word === 'read' ? 0.75 : 0.55)
        if (!calm) links.subarray(0, 6).forEach((link) => this.run(link, i, colour, { reach: 0.34, size: one.word === 'read' ? 0.7 : 0.55 }))
        break
      case 'made':
      case 'changed':
        this.glow(i, one, 2.6, 1)
        if (calm) break
        if (one.word === 'made') {
          this.neurons!.life[i * 2] = this.time
          this.touched.add(i)
        }
        this.rings.push({ i, colour, began: this.time, takes: 1.3, closes: false })
        links.forEach((link, k) => this.run(link, i, colour, { after: k * 0.05 }))
        break
      case 'removed':
        this.glow(i, one, 0.8, 0.6)
        if (one.earlier) break
        this.neurons!.life[i * 2 + 1] = this.still ? LONG_AGO : this.time
        break
      case 'suggested':
        this.glow(i, one, 2.2, 0.9)
        break
      case 'took':
        this.glow(i, one, 2.2, 0.9)
        break
      case 'finished':
        this.glow(i, one, 2.2, 1)
        if (!calm) this.rings.push({ i, colour, began: this.time, takes: 0.9, closes: true })
        break
      case 'link': {
        if (other < 0) return wait()
        const link = this.linksOf(i).find((k) => this.otherEnd(k, i) === other)
        if (link === undefined) return wait()
        this.glow(i, one, 2, 0.9)
        this.glow(other, one, 2.6, 0.9)
        const way = this.way(link)
        if (way) this.threads.push({ way, back: this.brain!.links[link * 2] !== i, colour, began: this.time })
        break
      }
      default:
    }
    return true
  }

  private glow(i: number, one: Happening, takes: number, strength: number): void {
    const { lit, state } = this.neurons!
    this.burning = this.burning.filter((old) => old.i !== i)
    this.burning.push({ i, word: one.word, who: one.who, began: this.time, takes, strength, named: one.many !== true })
    this.paint(i, one.who)
    lit[i * 4 + 3] = strength * 255
    state[i * 4] = this.time
    state[i * 4 + 1] = takes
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
    const light = this.burning.find((one) => one.i === i && one.word === 'suggested' && one.who === null)
    if (!light) return false
    light.who = who
    this.paint(i, who)
    return true
  }

  /** A light that goes along a link, from the note `i` at one of its ends. */
  private run(link: number, i: number, colour: Colour, { reach = 1, after = 0, size = 1 }: { reach?: number; after?: number; size?: number }): void {
    if (this.pulses.length >= MOST_PULSES) return
    const way = this.way(link)
    if (!way) return
    let long = 0
    for (let k = 3; k < WAY * 3; k += 3) long += Math.hypot(way[k]! - way[k - 3]!, way[k + 1]! - way[k - 2]!, way[k + 2]! - way[k - 1]!)
    this.pulses.push({ way, back: this.brain!.links[link * 2] !== i, colour, began: this.time + after, takes: 0.4 + long * 0.9, reach, size })
  }

  /** Null for the moment until it is known how to find one that is not drawn. */
  private way(link: number): Float32Array | null {
    const { fibres } = this.brain!
    if (link * 2 < fibres.ends.length) return fibres.ways.subarray(link * WAY * 3, (link + 1) * WAY * 3)
    let way = this.more.get(link) ?? null
    if (!way && wayOf) this.more.set(link, (way = wayOf(this.brain!, link)))
    return way
  }

  /* ---- what stays ---- */

  /** False when they are the same as before, and there is nothing new to see. */
  hold(all: readonly Held[]): boolean {
    this.holds = all
    const kept: HeldRing[] = []
    let isNew = false
    for (const one of all) {
      const i = this.placeOf(one.note)
      // Two suggestions for one note are one ring: on each other they would be a brighter one.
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
    this.cited = cited
    this.settle()
    return true
  }
  /** Where they are. While somebody searches it is what they find that stands out, and these come back afterwards. */
  *sourced(): Generator<number> {
    if (this.found.length > 0) return
    for (const path of this.cited.keys()) {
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

  /** The note whose fibres are lit: the one under the pointer, or the chosen one. */
  private get asked(): number {
    // Passing over a neuron on the way to another one asks nothing.
    return this.hover >= 0 && (this.still || this.time - this.hoveredSince > 0.09 || this.asks === this.hover) ? this.hover : this.chosen
  }

  /** How much each note stands out, after something else is searched or asked for. */
  private settle(): void {
    if (!this.neurons) return
    const goals = new Float32Array(this.goals.length)
    for (const path of this.found) {
      const i = this.placeOf(path)
      if (i >= 0) goals[i] = 2
    }
    for (const i of this.sourced()) goals[i] = 2
    if (this.asks >= 0) {
      for (const link of this.linksOf(this.asks)) {
        const other = this.otherEnd(link, this.asks)
        goals[other] = Math.max(goals[other]!, 0.7)
      }
      goals[this.asks] = Math.max(goals[this.asks]!, 1)
    }
    const { state } = this.neurons
    for (let i = 0; i < goals.length; i++) {
      // The whole number says that it is the accent that lights it.
      const accent = goals[i] === 2 ? 1 : 0
      if (accent && state[i * 4 + 3] !== 1) {
        state[i * 4 + 3] = 1
        this.touched.add(i)
      }
      if (Math.min(1, goals[i]!) !== state[i * 4 + 2]) this.moving.add(i)
    }
    this.goals = goals
  }

  private touchAll(): void {
    if (this.neurons) for (let i = 0; i < this.neurons.count; i++) this.touched.add(i)
  }

  /* ---- time ---- */

  advance(seconds: number): void {
    this.time += seconds
    const { time } = this
    const part = this.still ? 1 : 1 - Math.exp(-seconds * 6)
    const asked = this.asked
    if (asked !== this.asks) {
      this.asks = asked
      this.settle()
    }
    const dim = this.searched ? 0.2 : asked >= 0 ? 0.5 : 1
    this.dim = Math.abs(dim - this.dim) < 0.004 ? dim : mix(this.dim, dim, part)
    if (this.neurons) {
      const { state } = this.neurons
      for (const i of this.moving) {
        const goal = Math.min(1, this.goals[i] ?? 0)
        const now = mix(state[i * 4 + 2]!, goal, part)
        const there = Math.abs(goal - now) < 0.01
        state[i * 4 + 2] = there ? goal : now
        if (there) {
          this.moving.delete(i)
          if (this.goals[i] !== 2) state[i * 4 + 3] = 0
        }
        this.touched.add(i)
      }
    }
    this.pulses = this.pulses.filter((one) => time < one.began + one.takes * 1.35)
    this.rings = this.rings.filter((one) => time < one.began + one.takes)
    this.threads = this.threads.filter((one) => time < one.began + this.threadTakes)
    this.burning = this.burning.filter((one) => time < one.began + this.burns(one))
    this.late = this.late.filter((one) => time - one.since < PATIENCE)
    this.held = this.held.filter((one) => {
      one.open = this.still ? (one.goes ? 0 : 1) : mix(one.open, one.goes ? 0 : 1, 1 - Math.exp(-seconds * 5))
      return !one.goes || one.open > 0.02
    })
  }

  private get threadTakes(): number {
    return this.still ? 8 : 4
  }
  /** How long a light is seen in all. */
  private burns({ takes, who }: Burning): number {
    return Math.max(who ? READS : 0, this.still ? takes * 2 + 0.4 : takes * 4)
  }

  /** Seconds until there is something else to see. 0: something moves just now. */
  next(): number {
    const { time } = this
    if (this.moving.size > 0 || this.touched.size > 0 || (this.dim !== 1 && Math.abs(this.dim - (this.searched ? 0.2 : 0.5)) > 0.003)) return 0
    if (this.asked !== this.asks || this.pulses.length + this.rings.length > 0) return 0
    if (this.hover >= 0 && this.asks !== this.hover) return 0
    if (!this.still && (time - this.gliding < GLIDES + 0.1 || this.held.some((one) => (one.goes ? one.open > 0 : one.open < 0.98)))) return 0
    if (!this.still) return this.burning.length + this.threads.length > 0 ? 0 : Infinity
    // Without movement a light comes, stands, and goes: between that there is nothing to draw.
    let least = Infinity
    for (const one of this.burning) {
      const age = time - one.began
      if (age < COMES) return 0
      // First its light goes, and then who it was, where that is there longer.
      const light = one.takes * 2
      for (const goes of [light, one.who ? Math.max(light, READS - 0.4) : light]) if (age < goes + 0.4) least = Math.min(least, Math.max(0, goes - age))
    }
    for (const one of this.threads) least = Math.min(least, this.threadTakes - (time - one.began))
    return Math.max(0, least)
  }

  /** Tells the picture which neurons are lit differently now. */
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

  /** How bright the light on a note is now, as the card works it out. */
  static strength(age: number, takes: number, still: boolean): number {
    if (age < 0) return 0
    if (still) return ease(0, COMES, age) * (1 - ease(takes * 2, takes * 2 + 0.4, age))
    return ease(0, COMES, age) * Math.exp(-age / takes) * (1 - ease(takes * 2.5, takes * 4, age))
  }

  /** The notes whose name is said for a moment because something happened there, the newest first. */
  *lately(): Generator<{ i: number; who: Who | null; seen: number }> {
    for (let k = this.burning.length - 1; k >= 0; k--) {
      const { i, who, began, takes, named } = this.burning[k]!
      if (!named) continue
      const age = this.time - began
      // Who it was stays long enough to be read, even when the light was short.
      yield { i, who, seen: Math.max(Lit.strength(age, takes, this.still), who ? 0.5 * ease(0, COMES, age) * (1 - ease(READS - 0.4, READS, age)) : 0) }
    }
  }

  /** The notes with a ring or a light, which no line should go through. */
  *busy(): Generator<number> {
    for (const { i } of this.held) yield i
    for (const { i } of this.burning) yield i
    yield* this.sourced()
  }

  /* ---- one frame ---- */

  fill(frame: Frame, accent: Colour, regions: readonly Colour[]): void {
    const { neurons, time } = this
    if (!neurons) return
    const { strokes: front, grow, dense, eye } = frame
    const at = [0, 0, 0]
    const pixel = (dense * eye.distance) / eye.scale
    /** From near a light and a ring grow less than what they are at, or one of them would fill the picture. */
    const small = (size: number, from: number, soft: number) => size / (1 + Math.max(0, size / pixel - from) / soft)
    /** 1 for what is on this side, less for what is behind the brain. */
    const near = (x: number, y: number, z: number) => mix(0.4, 1, ease(-0.75, 0.1, x * eye.back[0] + y * eye.back[1] + z * eye.back[2]))

    // The fibres of the note one asks for, as far as the notes at their other ends.
    const line = new Float32Array(FINE * 3)
    const whole = (way: Float32Array) => {
      rounder(way, 0, WAY, FINER, line)
      for (let k = 0; k < line.length; k++) line[k]! *= grow
      return line
    }
    if (this.asks >= 0 && this.glide === 1) {
      const links = this.linksOf(this.asks)
      const strong = mix(0.85, 0.4, ease(20, MOST_ASKED, links.length)) * neurons.state[this.asks * 4 + 2]!
      for (const link of links.subarray(0, MOST_ASKED)) {
        const other = this.otherEnd(link, this.asks)
        const back = neurons.brain.links[link * 2] !== this.asks
        const way = this.way(link)
        if (way) front.addBand(whole(way), FINE, regions[neurons.region[other]!] ?? accent, 1.8 * dense, (t) => strong * mix(1, 0.55, back ? 1 - t : t))
      }
    }

    // A new link grows from one note to the other, and stays lit for a while.
    for (const { way, back, colour, began } of this.threads) {
      const age = time - began
      const grown = this.still ? 1.2 : 1.2 * ease(0, 1.1, age)
      const seen = 0.95 * (1 - (this.still ? 0 : ease(2.2, 4, age)))
      front.addBand(whole(way), FINE, colour, 2.4 * dense, (t) => seen * ease(grown, grown - 0.12, back ? 1 - t : t))
      if (grown < 1) {
        this.along(way, back, grown, at, grow)
        front.addSpark(at[0]!, at[1]!, at[2]!, small(0.15, 54, 80), colour, 1, SPARK)
      }
    }

    // A bright head, and behind it the piece of fibre it has just passed.
    const tail = new Float32Array(TAIL * 3)
    for (const { way, back, colour, began, takes, reach, size } of this.pulses) {
      const t = (time - began) / takes
      if (t < 0) continue
      const head = ease(0, 1, t) * reach
      const long = Math.min(head, 0.32 * reach + 0.06)
      for (let k = 0; k < TAIL; k++) this.along(way, back, head - long * (1 - k / (TAIL - 1)), tail, grow, k * 3)
      const o = TAIL * 3 - 3
      const fades = (1 - ease(1, 1.35, t)) * (reach < 1 ? 1 - ease(0.55, 1, t) : 1) * near(tail[o]!, tail[o + 1]!, tail[o + 2]!)
      front.addBand(tail, TAIL, colour, 5.5 * size * dense, (x) => fades * 0.3 * x * x)
      front.addBand(tail, TAIL, colour, 2.4 * size * dense, (x) => fades * x * x)
      front.addSpark(tail[o]!, tail[o + 1]!, tail[o + 2]!, small(0.125 * size, 46, 80), colour, fades, SPARK)
    }

    for (const { i, colour, began, takes, closes } of this.rings) {
      const t = (time - began) / takes
      this.where(i, at)
      const open = 1 - (1 - t) ** 3
      const size = small(closes ? mix(0.26, 0.03, t * t) : mix(0.05, 0.34, open), 122, 260)
      const seen = closes ? ease(0, 0.25, t) : (1 - t) ** 1.5
      front.addSpark(at[0]! * grow, at[1]! * grow, at[2]! * grow, size, colour, seen * near(at[0]!, at[1]!, at[2]!), RING)
    }

    // What waits for the reader, and what somebody has taken on: never smaller than one can see.
    const around = (i: number) => Math.max(small(0.062, 34, 130), Math.max(30, bodyOf(neurons.at[i * 4 + 3]! / pixel) * 1.8) * pixel)
    const breath = this.still ? 0.5 : 0.5 + 0.5 * Math.sin(time * 2.1)
    const waits = rgb(WAITS[this.look])
    for (const { i, why, who, open } of this.held) {
      this.where(i, at)
      const seen = open * near(at[0]!, at[1]!, at[2]!) * mix(0.55, 1, this.dim)
      const wide = around(i) * mix(1.9, 1, open)
      const [x, y, z] = [at[0]! * grow, at[1]! * grow, at[2]! * grow]
      if (why === 'suggested') front.addSpark(x, y, z, wide * (1.02 + 0.12 * breath), waits, seen, RING)
      else front.addSpark(x, y, z, wide * 1.3, rgb(colourOf(who, this.look)), seen * 0.95, ARC + (this.still ? 0.1 : (time * 0.12) % 1) * 0.999)
    }
    for (const i of this.sourced()) {
      // To the middle, where what the notes say comes together. It hangs a little, as the fibres do.
      this.where(i, at)
      const come = neurons.state[i * 4 + 2]!
      for (let k = 0; k < TAIL; k++) {
        const t = k / (TAIL - 1)
        for (let j = 0; j < 3; j++) tail[k * 3 + j] = grow * (at[j]! * (1 - t) + (j === 1 ? t * (t - 1) * 0.5 : 0))
      }
      front.addBand(tail, TAIL, accent, 1.8 * dense, (t) => 0.75 * come * ease(come * 1.2, come * 1.2 - 0.2, t) * mix(1, 0.25, t))
      if (i === this.chosen) continue
      // It closes around its neuron while that begins to shine.
      const there = neurons.state[i * 4 + 2]!
      front.addSpark(at[0]! * grow, at[1]! * grow, at[2]! * grow, around(i) * mix(2.6, 1.05, there), accent, there * near(at[0]!, at[1]!, at[2]!), RING)
    }
    if (this.chosen >= 0) {
      this.where(this.chosen, at)
      front.addSpark(at[0]! * grow, at[1]! * grow, at[2]! * grow, around(this.chosen) * 1.05, accent, 1, RING)
    }
  }

  /** The point `part` of the way along, 0 to 1. */
  private along(way: Float32Array, back: boolean, part: number, to: Float32Array | number[], grow: number, o = 0): void {
    const u = Math.max(0, Math.min(1, back ? 1 - part : part)) * (WAY - 1)
    const i = Math.min(WAY - 2, Math.floor(u))
    for (let j = 0; j < 3; j++) to[o + j] = mix(way[i * 3 + j]!, way[i * 3 + 3 + j]!, u - i) * grow
  }
}

/** Points of the tail of a spark. */
const TAIL = 15
/** Points of a way that is drawn as a band: more than it has, or one would see its corners. */
const FINER = 4
const FINE = rounded(WAY, FINER)
