/**
 * SpaceLink — what a picture of the brain can do, and what it is given for
 * each frame. There are two: one the graphics card draws, and a flat one.
 */
import type { Brain } from '../../core/brain/places'
import type { Eye } from './view'

export type Colour = [number, number, number]

/** The colours of one look that are not those of regions or of people. */
export interface Paint {
  light: boolean
  /** Skin that belongs to no region, and the light at its edges. */
  base: Colour
  rim: Colour
  /** What was found, and what is chosen. */
  accent: Colour
  /** The regions, in their order. */
  regions: Colour[]
}

/** All that is known of the notes that stand in the picture. A place in each list is a note. */
export interface Neurons {
  brain: Brain
  /** Those of the brain, and after them those that are just going. */
  count: number
  /** Four numbers each: x, y, z, size. Where they are going to, and where they come from. */
  at: Float32Array
  from: Float32Array
  up: Float32Array
  region: Uint8Array
  /** Two numbers each: when it began to grow, and when it began to go. */
  life: Float32Array
  /** Colour and strength of the light on it. */
  lit: Uint8Array
  /** Four numbers each: since when it is lit, how long, how much it stands out, and how much of that is the accent. */
  state: Float32Array
}

export interface Frame {
  width: number
  height: number
  /** Points of the screen for one pixel. */
  dense: number
  eye: Eye
  paint: Paint
  time: number
  /** Nothing moves. */
  still: boolean
  /** -1 to 1: breathing out and in. */
  breath: number
  grow: number
  folded: number
  little: readonly [number, number, number]
  /** 0 to 1: how far it is on the way from the brain before to this one. */
  glide: number
  /** How much is seen of what is not meant just now, 0 to 1. */
  dim: number
  /** How much of the fibres is there yet, 0 to 1. */
  grown: number
  /** More contrast is wished for: fainter fibres and thicker rings. */
  strong: boolean
  strokes: Strokes
}

export interface Picture {
  readonly kind: 'card' | 'flat'
  /** The colour of each point of the skin, four numbers. */
  setSkin(tints: Uint8Array): void
  setNeurons(neurons: Neurons): void
  /** `lit`, `state` and `life` of these changed: from the first up to before the last. */
  touch(from: number, to: number): void
  /** The brain before is not needed any more. */
  settled(): void
  draw(frame: Frame): void
  /** Less work: 0 is all of it. */
  ease(step: number): void
  stop(): void
}

/** What a point is drawn as. What comes after the point of an `ARC` says how far it is turned. */
export const SPARK = 0
export const RING = 1
export const ARC = 2

const BAND_ROOM = 24_000
const SPARK_ROOM = 2_000
/** Numbers a corner of a band and a point have, colour included. */
export const BAND_SIZE = 9
export const SPARK_SIZE = 6

/** Bands and points that are made anew in every frame: what travels, what is asked for, and rings. */
export class Strokes {
  bands = 0
  sparks = 0
  readonly band = new Float32Array(BAND_ROOM * BAND_SIZE)
  readonly bandBytes = new Uint8Array(this.band.buffer)
  readonly spark = new Float32Array(SPARK_ROOM * SPARK_SIZE)
  readonly sparkBytes = new Uint8Array(this.spark.buffer)

  clear(): void {
    this.bands = 0
    this.sparks = 0
  }

  /**
   * A band along `count` points, `wide` points of the screen wide. All bands are
   * one strip: each begins and ends with a corner that stands there twice.
   */
  addBand(points: Float32Array, count: number, colour: Colour, wide: number, strength: (part: number) => number): void {
    if (this.bands + count * 2 + 2 > BAND_ROOM) return
    this.corner(points, 0, count, -1, colour, wide, 0)
    for (let i = 0; i < count; i++) {
      const seen = strength(i / (count - 1))
      this.corner(points, i, count, -1, colour, wide, seen)
      this.corner(points, i, count, 1, colour, wide, seen)
    }
    this.corner(points, count - 1, count, 1, colour, wide, 0)
  }

  private corner(points: Float32Array, i: number, count: number, side: number, colour: Colour, wide: number, seen: number): void {
    const o = this.bands++ * BAND_SIZE
    const { band, bandBytes } = this
    const last = i === count - 1
    for (let j = 0; j < 3; j++) {
      const here = points[i * 3 + j]!
      band[o + j] = here
      band[o + 4 + j] = last ? here * 2 - points[i * 3 - 3 + j]! : points[i * 3 + 3 + j]!
      bandBytes[o * 4 + 32 + j] = colour[j]! * 255
    }
    band[o + 3] = side
    band[o + 7] = wide
    bandBytes[o * 4 + 35] = Math.max(0, Math.min(1, seen)) * 255
  }

  addSpark(x: number, y: number, z: number, size: number, colour: Colour, seen: number, kind: number): void {
    if (this.sparks === SPARK_ROOM || seen < 0.01) return
    const o = this.sparks++ * SPARK_SIZE
    const { spark, sparkBytes } = this
    spark[o] = x
    spark[o + 1] = y
    spark[o + 2] = z
    spark[o + 3] = size
    for (let j = 0; j < 3; j++) sparkBytes[o * 4 + 16 + j] = colour[j]! * 255
    sparkBytes[o * 4 + 19] = Math.min(1, seen) * 255
    spark[o + 5] = kind
  }
}
