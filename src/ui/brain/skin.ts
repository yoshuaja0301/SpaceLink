/** SpaceLink — the colours of the skin: each region has its own, and they run into each other softly where two meet. */
import { NO_REGION, PART } from '../../core/brain/known'
import type { Shape } from '../../core/brain/shape'
import type { Colour } from './picture'

/** How often each point takes on a part of its neighbours' colours. */
const ROUNDS = 6

/** Four numbers a point of the skin: red, green, blue, 0 to 255, and one that is always 255. */
export function skinOf(shape: Pick<Shape, 'count' | 'levels' | 'part'>, skin: Uint8Array, regions: readonly Colour[], base: Colour): Uint8Array {
  const { count, part } = shape
  const faces = shape.levels[shape.levels.length - 1]!
  let now = new Float32Array(count * 3)
  let next = new Float32Array(count * 3)
  const sides = new Float32Array(count)
  for (let i = 0; i < count; i++) {
    const region = skin[i] ?? NO_REGION
    const colour = region === NO_REGION || part[i] === PART.stem ? base : (regions[region] ?? base)
    now.set(colour, i * 3)
  }
  for (const corner of faces) sides[corner]! += 2
  for (let round = 0; round < ROUNDS; round++) {
    next.fill(0)
    for (let f = 0; f < faces.length; f += 3) {
      const a = faces[f]! * 3
      const b = faces[f + 1]! * 3
      const c = faces[f + 2]! * 3
      for (let j = 0; j < 3; j++) {
        const all = now[a + j]! + now[b + j]! + now[c + j]!
        next[a + j]! += all - now[a + j]!
        next[b + j]! += all - now[b + j]!
        next[c + j]! += all - now[c + j]!
      }
    }
    for (let i = 0; i < count; i++) {
      const many = sides[i]!
      for (let j = i * 3; j < i * 3 + 3; j++) next[j] = many === 0 ? now[j]! : (now[j]! + (next[j]! / many) * 2) / 3
    }
    ;[now, next] = [next, now]
  }
  const out = new Uint8Array(count * 4)
  for (let i = 0; i < count; i++) {
    for (let j = 0; j < 3; j++) out[i * 4 + j] = Math.round(Math.min(1, now[i * 3 + j]!) * 255)
    out[i * 4 + 3] = 255
  }
  return out
}
