/**
 * SpaceLink — the arms of a neuron, as one sees them from near. With a
 * graphics card and without one they are the same: whoever looks at a note on
 * two computers sees one and the same neuron.
 */

/** Different sets of arms, and the arms of one. */
export const KINDS = 6
const ARMS = 7

const fract = (value: number): number => value - Math.floor(value)

/**
 * The points of one set of arms, eight numbers each: where, in radii of the
 * body, with the third away from the skin; how thick; and how far from the body
 * it is along the arm. Every piece begins and ends with no thickness, so that
 * all of them are one strip.
 */
export function armsOf(kind: number): number[] {
  let count = kind * 131
  const random = (): number => fract(Math.sin(++count * 12.9898) * 43758.5453)
  const points: number[] = []
  const piece = (x: number, y: number, z: number, turn: number, lift: number, thick: number, gone: number, deep: number): void => {
    const long = [2.1, 2.3, 2.2][deep]! * (0.65 + 0.7 * random())
    const steps = 6 - deep
    points.push(x, y, z, 0, gone, 0, 0, 0)
    for (let i = 0; i <= steps; i++) {
      const part = i / steps
      const last = i === steps && deep === 2
      // Where it leaves the body it is wide, as if the body was drawn out into it.
      const root = deep === 0 ? 0.36 * Math.exp(-part * 4.5) : 0
      points.push(x, y, z, last ? 0 : thick * (1 - 0.42 * part) + root, gone + long * part, 0, 0, 0)
      if (i === steps) break
      turn += (random() - 0.5) * 0.75
      lift += (random() - 0.5) * 0.35
      const step = long / steps
      x += Math.cos(turn) * step
      y += Math.sin(turn) * step
      z += lift * step
    }
    if (deep === 2) return
    points.push(x, y, z, 0, gone + long, 0, 0, 0)
    const wide = 0.32 + 0.4 * random()
    const lean = (random() - 0.5) * 0.4
    for (const side of [-1, 1]) piece(x, y, z, turn + side * wide + lean, lift * 0.6, thick * 0.56, gone + long, deep + 1)
  }
  for (let arm = 0; arm < ARMS; arm++) {
    const turn = ((arm + 0.7 * random()) / ARMS) * 2 * Math.PI
    piece(Math.cos(turn) * 0.55, Math.sin(turn) * 0.55, 0, turn, 0.1 + 0.35 * random(), 0.17, 0, 0)
  }
  return points
}
