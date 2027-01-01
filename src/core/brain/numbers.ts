/**
 * SpaceLink — the small sums the network is made of, and numbers made of names:
 * the same on every device, so that every device makes the same network.
 */
import type { Point } from './places'

export const clamp = (value: number, least: number, most: number): number => (value < least ? least : value > most ? most : value)
export const lerp = (a: number, b: number, part: number): number => a + (b - a) * part
/** 0 up to `a`, 1 from `b` on, and gently from one to the other between them. */
export function smooth(a: number, b: number, value: number): number {
  const part = clamp((value - a) / (b - a), 0, 1)
  return part * part * (3 - 2 * part)
}

// Not `Math.hypot`: it is slow, and browsers do not all round it the same way.
export const lengthOf = (x: number, y: number, z: number): number => Math.sqrt(x * x + y * y + z * z)

/** One number stirred into another that looks nothing like it. */
export function mix(number: number): number {
  let h = Math.imul(number ^ (number >>> 16), 0x85ebca6b)
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35)
  return (h ^ (h >>> 16)) >>> 0
}

/** A whole number from 0 to 2³², made of a text. */
export function hash(text: string, seed = 0): number {
  let h = 2166136261 ^ seed
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619)
  return mix(h)
}

/** Numbers from 0 to 1, one after another, always the same ones for the same `seed`. */
export function dice(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/** A direction, each as likely as any other. */
export function anyWay(random: () => number): Point {
  const up = random() * 2 - 1
  const around = random() * 2 * Math.PI
  const flat = Math.sqrt(1 - up * up)
  return [flat * Math.cos(around), up, flat * Math.sin(around)]
}
