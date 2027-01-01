/** What the small programs of the card work out, worked out here with their own words. */
import { beforeEach, describe, expect, it } from 'vitest'

import { dice, smooth } from '../../core/brain/numbers'
import { MOST_PULLS, PULL, SHIFT, bent, drifted, putPulls, setShift, shifted } from '../../core/brain/pull'
import type { Pull } from '../../core/brain/pull'
import type { Point } from '../../core/brain/places'
import { frontOf, strengthOf } from './picture'
import type { Cells } from './picture'
import { ARM_F, ARM_V, BODY_F, BODY_V, CORD_F, CORD_V, PLACE, RUN_V, TWIG_V } from './shaders'
import { Sight } from './sight'
import { manyNotes } from './testing'
import { Camera } from './view'

type Value = number | number[]

/** With one number, or with as many as there are in it. */
const each = (a: Value, b: Value, does: (a: number, b: number) => number): Value =>
  Array.isArray(a) ? a.map((one, i) => does(one, Array.isArray(b) ? b[i]! : b)) : Array.isArray(b) ? b.map((one) => does(a, one)) : does(a, b)
const SUMS: Record<string, (a: number, b: number) => number> = { '+': (a, b) => a + b, '-': (a, b) => a - b, '*': (a, b) => a * b, '/': (a, b) => a / b, '<': (a, b) => +(a < b), '>': (a, b) => +(a > b), '||': (a, b) => +(a || b), '&&': (a, b) => +(a && b) }
const many = (size: number) => (...of: Value[]): number[] => (of.length === 1 && typeof of[0] === 'number' ? Array<number>(size).fill(of[0]) : of.flat())
/** What the language of the card has by itself. */
const GIVEN: Record<string, (...of: never[]) => unknown> = {
  ...(Object.fromEntries(['sin', 'cos', 'exp', 'pow', 'abs', 'min', 'max', 'floor'].map((name) => [name, Math[name as 'sin']])) as object),
  int: Math.trunc,
  float: Number,
  vec2: many(2),
  vec3: many(3),
  vec4: many(4),
  length: (a: number[]) => Math.hypot(...a),
  mix: (a: Value, b: Value, part: Value) => each(a, each(each(b, a, SUMS['-']!), part, SUMS['*']!), SUMS['+']!),
  smoothstep: smooth,
}
const RANKS = [['||'], ['&&'], ['<', '>'], ['+', '-'], ['*', '/']]

/**
 * Makes functions of ours out of those in the text of a program. It knows as
 * much of that language as there is in them. `told` is what the program gets
 * from outside.
 */
function read(text: string, names: readonly string[], told: Record<string, unknown>): Record<string, (...of: unknown[]) => Value> {
  const words = names.flatMap((name) => {
    const from = text.search(new RegExp(`^\\w+ ${name}\\(`, 'm'))
    expect(from, name).toBeGreaterThan(-1)
    let to = text.indexOf('{', from)
    for (let open = 0; open > 0 || text[to - 1] !== '}'; to++) open += text[to] === '{' ? 1 : text[to] === '}' ? -1 : 0
    return text.slice(from, to).match(/\d+\.?\d*|\.\d+|\w+|\|\||&&|[-+*/]=|\S/g)!
  })
  let at = 0
  const next = (): string => words[at++]!
  const has = (word: string): boolean => words[at] === word && ++at > 0
  const list = (one: () => string): string[] => {
    const all: string[] = []
    while (!has(')')) if (!has(',')) all.push(one())
    return all
  }
  const one = (): string => {
    const word = next()
    let made = word === '-' ? `sum('-', 0, ${one()})` : word === '(' ? sum() : /^[\d.]/.test(word) ? String(Number(word)) : has('(') ? `${names.includes(word) ? word : `given.${word}`}(${list(sum)})` : word
    if (word === '(') next()
    for (;;) {
      if (has('[')) made = `${made}[${sum()}]${next() && ''}`
      else if (has('.')) made = `pick(${made}, '${next()}')`
      else return made
    }
  }
  const sum = (rank = 0): string => {
    if (rank === RANKS.length) return one()
    let made = sum(rank + 1)
    while (RANKS[rank]!.includes(words[at]!)) made = `sum('${next()}', ${made}, ${sum(rank + 1)})`
    return rank === 0 && has('?') ? `(${made} ? ${sum()} : ${next() && sum()})` : made
  }
  const does = (): string => {
    if (has('{')) {
      let all = ''
      while (!has('}')) all += does()
      return `{${all}}`
    }
    if (has('if')) return `if (${next() && sum()}) ${next() && does()}`
    if (has('for')) return `for (${next() && does()} ${sum()}; ${next() && step()}) ${next() && does()}`
    if (has('return')) return `return ${sum()};${next() && ''}`
    if (/^(float|int|vec\d)$/.test(words[at]!)) {
      next()
      let all = 'let '
      do all += `${next()} = ${next() && sum()},`
      while (has(','))
      return `${all.slice(0, -1)};${next() && ''}`
    }
    return `${step()};${next() && ''}`
  }
  const step = (): string => {
    const [name, how] = [next(), next()]
    return `${name} = ${how === '=' ? sum() : `sum('${how[0]!}', ${name}, ${sum()})`}`
  }
  let all = ''
  while (at < words.length) {
    next()
    all += `function ${next()}(${next() && list(() => (next(), next()))}) ${does()}\n`
  }
  const pick = (of: number[], which: string): Value => (which.length === 1 ? of['xyzw'.indexOf(which)]! : [...which].map((letter) => of['xyzw'.indexOf(letter)]!))
  // Only the words of our own programs come in here.
  return new Function('given', 'sum', 'pick', 'told', `const { ${Object.keys(told).join(', ')} } = told\n${all}return { ${names.join(', ')} }`)(GIVEN, (how: string, a: Value, b: Value) => each(a, b, SUMS[how]!), pick, told) as Record<string, (...of: unknown[]) => Value>
}

/** A table, as rows of four numbers. */
const rows = (table: Float32Array): number[][] => Array.from({ length: table.length / 4 }, (_, i) => [...table.subarray(i * 4, i * 4 + 4)])
const near = (a: Value, b: readonly number[], digits = 5): void => b.forEach((one, i) => expect((a as number[])[i]).toBeCloseTo(one, digits))

describe('where the card draws something is where it is for everybody else', () => {
  let random = dice(7)
  beforeEach(() => void (random = dice(7)))
  const point = (wide = 2.4): Point => [random() - 0.5, random() - 0.5, random() - 0.5].map((one) => one * wide) as Point

  it('when its folder stands somewhere else, and between two of them', () => {
    const shifts = new Float32Array(3 * SHIFT)
    for (let r = 0; r < 3; r++) setShift(shifts, r, point(), point(), 0.4 + r * 0.5)
    const card = read(PLACE, ['shifted'], { shifts: rows(shifts) })
    for (let i = 0; i < 50; i++) {
      const [p, part] = [point(), i % 5 === 0 ? 0 : random()]
      const [f, g] = [i % 3, (i * 2) % 3]
      const at: number[] = [...p]
      shifted(at, shifts, f, g, part)
      near(card.shifted!(p, f, g, part), at)
    }
  })

  it('when hands pull, one or as many as there can be', () => {
    const pulls = new Float32Array(MOST_PULLS * PULL)
    for (const pulled of [0, 1, MOST_PULLS]) {
      putPulls(Array.from({ length: pulled }, (_, i): Pull => ({ at: point(1), reach: 0.5 + random(), body: 0.02 + 0.05 * i, by: point(1), near: random() * 0.3 })), pulls)
      const card = read(PLACE, ['bent'], { pulls: rows(pulls), pulled })
      let moved = 0
      for (let i = 0; i < 80; i++) {
        const p = point()
        const at: number[] = [...p]
        bent(at, pulls, pulled)
        near(card.bent!(p), at)
        if (Math.hypot(at[0]! - p[0], at[1]! - p[1], at[2]! - p[2]) > 0.01) moved++
      }
      expect(moved > 0).toBe(pulled > 0)
    }
  })

  it('and as it floats', () => {
    for (const [time, sway] of [[0, 0.011], [73.4, 0.011], [73.4, 0]] as const) {
      const card = read(PLACE, ['drifted'], { time, sway })
      for (let i = 0; i < 20; i++) {
        const p = point()
        const at: number[] = [...p]
        drifted(at, time, sway)
        near(card.drifted!(p), at)
      }
    }
  })

  it('takes all three, for all that is not a cell', () => {
    for (const text of [ARM_V, CORD_V]) {
      expect(text).toContain('= shifted(')
      expect(text).toContain('p = drifted(bent(p))')
    }
    expect(RUN_V).toContain('drifted(bent(shifted(')
    // What a cell has in its table is shifted and bent already.
    expect(BODY_V).toContain('drifted(me.xyz)')
    expect(BODY_V.slice(BODY_V.indexOf('void main'))).not.toContain('bent(')
  })

  it('a body is as large for the card as it is for a finger, on every screen', () => {
    const brain = manyNotes(60)
    const count = brain.paths.length + brain.regions.length
    const now = new Float32Array(count * 4)
    for (let i = 0; i < count; i++) now.set([...point(), 0.01 + 0.05 * random()], i * 4)
    const cells = { brain, before: null, count, now, own: new Float32Array(count * 4), state: new Float32Array(count * 8) } satisfies Cells
    for (const dense of [1, 2]) {
      const camera = new Camera()
      camera.fit(900, 700)
      const eye = camera.look(700 * dense)
      const sight = new Sight()
      sight.look(cells, { width: 900, height: 700, dense, eye, time: 12, sway: 0.011 })
      const card = { ...read(ARM_V, ['wideAt'], { scale: eye.scale }), ...read(PLACE, ['drifted'], { time: 12, sway: 0.011 }) }
      const m = eye.matrix
      for (let i = 0; i < count; i++) {
        const [x, y, z] = card.drifted!([...now.subarray(i * 4, i * 4 + 3)]) as Point
        const [right, up, deep] = [0, 1, 3].map((j) => m[j]! * x + m[4 + j]! * y + m[8 + j]! * z + m[12 + j]!) as Point
        near([(right / deep / 2 + 0.5) * 900, (0.5 - up / deep / 2) * 700, deep, (card.wideAt!(now[i * 4 + 3]!, deep) as number) / dense], [...sight.spots.subarray(i * 4, i * 4 + 4)], 2)
      }
    }
  })
})

describe('the light', () => {
  it('that somebody made fades on the card as it does here', () => {
    for (const still of [false, true]) {
      const card = read(BODY_V, ['strengthOf'], { still: Number(still) })
      for (const takes of [0.001, 0.6, 1.4, 6]) for (let age = -3; age < 20; age += 0.07) expect(card.strengthOf!(age, takes)).toBeCloseTo(strengthOf(age, takes, still), 6)
    }
  })

  it('is as far out in the arms on the card as it is here, and out already where it was there before', () => {
    const { frontOf: onCard } = read(TWIG_V, ['frontOf'], { time: 20 }) as unknown as { frontOf: (light: number[]) => number }
    for (const light of [[19.9, 2, 1, 0], [18, 2, 1, 0], [19.9, -2, 1, 0]]) expect(onCard(light)).toBeCloseTo(frontOf(Float32Array.from(light), 0, 20), 5)
    expect(onCard([19.9, -2, 1, 0])).toBeGreaterThan(2)
  })

  it('that goes slowly along the arms and the bundles is only a breath: it has no colour of its own, and nothing becomes twice as bright', () => {
    for (const text of [ARM_F, CORD_F]) {
      const [, own, more] = /c \*= (\S+) \+ (\S+) \* vGlow/.exec(text)!
      expect((Number(own) + Number(more)) / Number(own)).toBeLessThan(1.75)
      // Where it is not, the line is seen well.
      expect(Number(own)).toBeGreaterThan(0.7)
    }
  })

  it('is less on what is far, but never none; and what is right before the eye is out of the way', () => {
    const [focus, fades] = [7, 1.6]
    const [common, strong] = [0, 1].map((strong) => read(ARM_V, ['awayAt', 'seenAt'], { focus, fades, strong }).seenAt!) as [(w: number) => number, (w: number) => number]
    expect(common(focus)).toBe(1)
    expect(common(focus + 1)).toBeLessThan(0.6)
    expect(common(focus * 9)).toBeCloseTo(0.1, 5)
    expect(common(focus * 0.1)).toBe(0)
    // Who wishes for more contrast sees more of what is far.
    expect(strong(focus * 9)).toBeGreaterThan(0.4)
  })

  it('nothing is before a body that is meant but another one that is, and nearer', () => {
    const { before } = read(BODY_V, ['before'], {}) as unknown as { before: (deep: number, held: number) => number }
    // One that is only linked to what is chosen is where it is.
    expect(before(0.4, 0.6)).toBe(0.4)
    expect(before(0.99, 0.9)).toBeLessThan(before(-0.97, 0.6))
    expect(before(0.2, 1)).toBeLessThan(before(0.3, 0.9))
    expect(before(-1, 1)).toBeGreaterThanOrEqual(-1)
    expect(BODY_V).toContain('p.z = before(front.z / front.w, vHeld) * p.w')
  })

  it('a body hides what is behind it though it is faint for being far, but not when it is hardly there', () => {
    // What it takes away is as much as there is of it: how far away it is does not matter for that.
    const [, there] = /vThere = ([^;]+);/.exec(BODY_V)!
    expect(there).toBe('min(1., px / least)')
    expect(BODY_V).toContain('vThere *= awayAt(p.w)')
    expect(BODY_F).toMatch(/if \(bare > \.5\) \{ if \(bare > 1\.5 && \(vThere < \.5 .*a \* vThere\)/)
  })
})
