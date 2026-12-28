/**
 * SpaceLink — how far a point is from the outside of the brain, as if it had no
 * folds. x is to its left, y up, z to the forehead; it is about 2 long.
 */
import { clamp, lengthOf } from './numbers'

function egg(x: number, y: number, z: number, cx: number, cy: number, cz: number, rx: number, ry: number, rz: number): number {
  const a = (x - cx) / rx
  const b = (y - cy) / ry
  const c = (z - cz) / rz
  const far = Math.sqrt(a * a + b * b + c * c)
  return (far * (far - 1)) / Math.sqrt((a * a) / (rx * rx) + (b * b) / (ry * ry) + (c * c) / (rz * rz))
}

/** Two bodies grown together over the width `k`. */
function join(a: number, b: number, k: number): number {
  const h = Math.max(k - Math.abs(a - b), 0) / k
  return Math.min(a, b) - h * h * k * 0.25
}

// How the lobe at the temple is turned.
const COS = 0.956
const SIN = 0.292

/** From the left half, below 0 inside it. The right one is its mirror. */
export function fromHalf(x: number, y: number, z: number): number {
  let d = egg(x, y, z, 0.32, 0.17, -0.04, 0.47, 0.53, 0.88)
  d = join(d, egg(x, y, z, 0.3, 0.05, 0.5, 0.375, 0.43, 0.48), 0.18)
  d = join(d, egg(x, y, z, 0.28, 0.02, -0.62, 0.34, 0.38, 0.39), 0.18)
  // The temple is hardly grown together with the rest: the deep fold between them is what makes it a brain.
  const ty = (y + 0.33) * COS - (z - 0.1) * SIN
  const tz = (y + 0.33) * SIN + (z - 0.1) * COS
  d = join(d, egg(x, ty, tz, 0.5, 0, 0.02, 0.27, 0.225, 0.56), 0.05)
  // Flat where the halves meet, and below.
  d = -join(-d, x - 0.022, 0.09)
  return -join(-d, y + 0.62, 0.12)
}

/** From the little brain. */
export const fromLittle = (x: number, y: number, z: number): number => egg(Math.abs(x), y, z, 0.25, -0.47, -0.62, 0.37, 0.265, 0.33)

/** Where the middle of the stem is at a height, and how thick it is there. `t` is 0 at its top and 1 at its end. */
export const stemAt = (t: number): number => -0.13 - 0.22 * t * t - 0.05 * Math.sin(t * 3.1)
export const STEM = { top: -0.22, end: -1.06 }

/** From all of it. The slit between the halves counts as inside. */
export function fromBrain(x: number, y: number, z: number): number {
  const t = clamp((y - STEM.top) / (STEM.end - STEM.top), 0, 1)
  const stem = lengthOf(x, y - (STEM.top + (STEM.end - STEM.top) * t), z - stemAt(t)) - 0.06
  return Math.min(fromHalf(Math.max(Math.abs(x), 0.05), y, z), fromLittle(x, y, z), stem)
}
