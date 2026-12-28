/**
 * SpaceLink — what the graphics card draws once one is near: the skin without
 * its corners, and of the neurons arms that part and part again, with the links
 * that leave them, as thick as an arm there and as thin as a fibre farther on.
 * Fetched after the brain is on the screen.
 *
 * All of the neurons lies in four small tables that the card looks up. For a frame only
 * the few numbers of the neurons in the picture go there.
 */
import { PART, ROUND, WAY } from '../../core/brain/known'
import type { Point } from '../../core/brain/places'
import type { Shape } from '../../core/brain/shape'
import { armsOf, KINDS } from './arms'
import type { Part, Program } from './glPicture'
import type { Frame, Neurons } from './picture'
import { FIBRE, FIBRE_F, HEAD, neuronF, neuronV, SELF, SKIN, SKIN_F } from './shaders'
import { clamp, project } from './view'

/** So many neurons have arms at once, so many links leave them, and so many leave one. */
const MOST = 384
const MOST_LINKS = 1024
const EACH = 9
/** Points along the half of a link that is drawn from one of its ends. */
const ALONG = 49
/** A neuron has arms from this size on, in pixels. */
const SMALL = 14

/** What this needs of the picture: a program, a table for the card, and where they are given back. */
export interface Card {
  gl: WebGL2RenderingContext
  program(vertex: string, fragment: string): Program
  /** Tells a program what it needs to know of the neurons. */
  selves(at: Program['at'], frame: Frame): void
  table(at: number, kind: number, wide: number, high: number, type: number, data: ArrayBufferView | null): WebGLTexture
  array(fill: () => void): WebGLVertexArrayObject
  buffer(data: AllowSharedBufferSource): WebGLBuffer
  corners(data: Uint16Array): WebGLBuffer
  lay(...parts: Part[]): void
}

/** Which lines begin or end in each note: `lines` from `first[note]` up to before `first[note + 1]`, twice the line, and 1 more where it ends. */
export function linesOf(ends: Uint32Array, count: number): { first: Uint32Array; lines: Uint32Array } {
  const first = new Uint32Array(count + 2)
  for (const note of ends) first[note + 2]!++
  for (let i = 2; i < first.length; i++) first[i]! += first[i - 1]!
  const lines = new Uint32Array(ends.length)
  ends.forEach((note, i) => (lines[first[note + 1]!++] = i))
  return { first: first.subarray(0, count + 1), lines }
}

/*
 * Arms and links are the same thing here: a strip that is wide at the body and thin at its end. How thick it is
 * comes in points of the screen, and it is drawn a little wider, for its soft edge. Thinner than one point it becomes
 * fainter instead. The fold goes down around a neuron, and its arms go with it. Where many stand close together they
 * are shorter.
 */
const NEAR_V = `${HEAD}
uniform highp sampler2D arms, who, links, ways; uniform vec2 size; uniform float behind, grown, light; uniform bool link;
out vec3 vTint; out vec4 vLit; out float vSide, vThick, vAlong, vSeen, vAge;
${SELF}
int row; float seed, body, thick, along; vec3 to, one, two;
vec4 me(int k) { return texelFetch(who, ivec2(k, row), 0); }
vec3 wayAt(float t) {
  t = clamp(t, 0., ${WAY - 1}.); float i = min(floor(t), ${WAY - 2}.), f = t - i; int k = int(i);
  vec3 a = texelFetch(ways, ivec2(max(k - 1, 0), gl_InstanceID), 0).xyz, b = texelFetch(ways, ivec2(k, gl_InstanceID), 0).xyz;
  vec3 c = texelFetch(ways, ivec2(k + 1, gl_InstanceID), 0).xyz, d = texelFetch(ways, ivec2(min(k + 2, ${WAY - 1}), gl_InstanceID), 0).xyz;
  return (b + .5 * f * (c - a + f * (2. * a - 5. * b + 4. * c - d + f * (3. * (b - c) + d - a)))) * grow;
}
vec3 armAt(int i, out vec4 more) {
  int kind = int(fract(seed * 91.7) * ${KINDS}.); i = clamp(i, 0, textureSize(arms, 0).x / 2 - 1);
  vec4 a = texelFetch(arms, ivec2(i * 2, kind), 0); more = vec4(a.w, texelFetch(arms, ivec2(i * 2 + 1, kind), 0).x, 0., 0.);
  return p + body * (one * a.x + two * a.y + to * (a.z - .035 * dot(a.xy, a.xy))) * mix(mix(.6, 1., crowd), 1., exp(-length(a.xy)));
}
void main() {
  int i = gl_VertexID / 2; float side = float(gl_VertexID % 2) * 2. - 1.; vec4 which = link ? texelFetch(links, ivec2(0, gl_InstanceID), 0) : vec4(gl_InstanceID);
  row = int(which.x); vec4 up = me(2), life = me(5); vLit = me(3); seed = up.w;
  self(me(0), me(1), up, vLit, me(4), life.xy, life.z);
  body = s * .5 * (view * vec4(p, 1.)).w / scale; to = normalize(up.xyz);
  vec3 here, before, after; float bias;
  if (link) {
    float t = float(i) / ${ALONG - 1}. * ${(WAY - 1) / 2}., d = .06, turn = which.y;
    here = wayAt(turn > .5 ? ${WAY - 1}. - t : t); before = wayAt(turn > .5 ? ${WAY - 1}. - t + d : t - d); after = wayAt(turn > .5 ? ${WAY - 1}. - t - d : t + d);
    float gone = distance(here, p) / body; along = gone; bias = .03 * exp(-gone * .25);
    thick = .30 * exp(-gone * 1.1) + .085 * exp(-gone * .12) + .012; vSeen = smoothstep(${(WAY - 1) / 2}., 5., t) * grown * step(.999, glide) * mix(1., .55, smoothstep(0., 14., gone));
  } else {
    vec3 x = normalize(cross(to, abs(to.y) < .9 ? vec3(0., 1., 0.) : vec3(1., 0., 0.))), y = cross(to, x); float turn = seed * 6.2832;
    one = x * cos(turn) + y * sin(turn); two = y * cos(turn) - x * sin(turn);
    vec4 more, less; before = armAt(i - 1, less); after = armAt(i + 1, less); here = armAt(i, more); thick = more.x; along = more.y; bias = .045; vSeen = 1.;
  }
  vec4 a = view * vec4(before, 1.), b = view * vec4(after, 1.), c = view * vec4(here, 1.);
  vec2 d = normalize((b.xy / b.w - a.xy / a.w) * size + 1e-5); float px = thick * s * .5;
  vThick = max(px, .55 * dense); vSeen *= seen * close * mix(.7, 1., crowd) * min(1., px / (.55 * dense)) * (behind > .5 ? .5 : 1.);
  vSide = side * (thick == 0. ? 0. : vThick + mix(2. * min(3.2 * dense, 2. * vThick), 1.5 * dense, light)); vAlong = along; vTint = tint; vAge = time - me(4).x; vLit.a = glow;
  vec4 q = view * vec4(here + normalize(eye - here) * bias, 1.); c.z = q.z / q.w * c.w;
  c.xy += vec2(-d.y, d.x) * vSide * 2. / size * c.w; gl_Position = c;
}`

/* What happened runs out along the arms, a few times (`run`), and becomes weaker with the light. By night they shine a little on what is around them, the thin ones less far. */
const NEAR_F = `${HEAD}
in vec3 vTint; in vec4 vLit; in float vSide, vThick, vAlong, vSeen, vAge; uniform float light, dense, still; out vec4 o;
void main() {
  float d = abs(vSide), a = smoothstep(vThick + .8 * dense, vThick - .6 * dense, d), z = sqrt(max(0., 1. - d * d / vThick / vThick)), out1 = max(0., d - vThick) / min(3.2 * dense, 2. * vThick);
  float turn = vAge * 1.5 - vAlong * .16, run = still > .5 ? .6 : turn < 0. ? 0. : exp(-fract(turn) * 5.) * step(0., turn);
  float g = min(1., vLit.a * 1.6), fire = g * run;
  vec3 c;
  if (light < .5) {
    vec3 own = mix(vTint, vLit.rgb, g * .6);
    c = mix(own, vec3(1.), .04 + .28 * z) * (.42 + .62 * z) * mix(1.05, .75, smoothstep(0., 7., vAlong));
    c += mix(vLit.rgb, vec3(1.), .6 * z) * fire * 1.2;
    float around = exp(-out1 * out1) * (1. - a) * (.16 + .5 * fire) * vSeen;
    o = vec4(min(c, 1.) * a * vSeen + mix(own, vLit.rgb, fire) * around, a * vSeen * mix(.92, .5, fire)); return;
  } else {
    vec3 ink = clamp(mix(vec3(dot(vTint, vec3(.3, .59, .11))), vTint, 1.8), 0., 1.) * .74;
    c = mix(ink * (.72 + .28 * z), mix(vLit.rgb, vLit.rgb * .7, z), max(g * .5, fire));
  }
  a *= vSeen; o = vec4(min(c, 1.) * a, a);
}`

/* A dot becomes a cell once one could see that it is one. None is quite round: its skin catches the light at the edge, and one sees the heart in it (`kernel`, and `seed` in that). */
const CELL_V = neuronV('smoothstep(12., 24., s / dense) * there')
const CELL_F = neuronF(
  `l = r * (1. + vNear * (.07 * sin(angle * 3. + vState.x * 40.) + .05 * sin(angle * 5. + vState.x * 90.)));
  float z = sqrt(max(0., 1. - l * l / body / body)), day = max(0., dot(vec3(q / body, z), vec3(-.42, -.55, .72)));
  kernel = smoothstep(.52, .40, length(q / body - vec2(.10, .06))); seed = smoothstep(.24, .12, length(q / body - vec2(.02, -.02)));`,
  `vec3 cell = vTint.rgb * (.52 + .50 * day) + mix(vTint.rgb, vec3(1.), .30) * pow(1. - z, 2.) * .55;
    cell = mix(cell, mix(vTint.rgb, vec3(1.), .34) * (.80 + .30 * day), kernel) + mix(vTint.rgb, vec3(1.), .8) * seed * .75;
    c = mix(c, cell * soma * vTint.a, vNear); white = mix(heart, max(seed, kernel * .6), vNear);`,
  'ink = mix(ink, mix(mix(ink, vec3(1.), .26 + .30 * day), ink * .70, max(pow(1. - z, 1.6), max(kernel * .5, seed))), vNear);',
)

/*
 * Each triangle of the skin is drawn as many small ones, which are bent so that they go on without a corner where the
 * next one begins. `bent` says how much, so that nothing jumps when this takes over from the skin as it is from far.
 */
const FINE_V = `${SKIN}
uniform float bent;
void main() {
  vec3 w = vec3(1. - part.x - part.y, part), all[3], up[3], even = vec3(0.), at = even, mid = at, q = at, turned = at; float deep = 0.;
  vNor = at; vTint = vec4(0.); vFold = 0.;
  for (int k = 0; k < 3; k++) {
    point(who[k]); all[k] = p; up[k] = n; even += p * w[k]; vNor += n * w[k]; vFold += fold * w[k]; deep += high * w[k]; vTint += tint * w[k];
  }
  for (int k = 0; k < 3; k++) {
    at += w[k] * w[k] * w[k] * all[k]; turned += w[k] * w[k] * up[k]; mid += all[k] / 3.;
    for (int j = 0; j < 3; j++) if (j != k) {
      vec3 d = all[j] - all[k], one = all[k] + (d - dot(d, up[k]) * up[k]) / 3., s = up[k] + up[j];
      at += 3. * w[k] * w[k] * w[j] * one; q += one / 6.;
      turned += .5 * w[k] * w[j] * normalize(s - 2. * dot(d, s) / dot(d, d) * d);
    }
  }
  vNor = mix(vNor, turned, bent); put(mix(even, at + 6. * w.x * w.y * w.z * (1.5 * q - .5 * mid), bent), deep);
}`

/* From near a line would show its corners. Each piece of a fibre is a small curve, and knows the point before it and the two after. */
export const CURVE_V = `${FIBRE}
uniform float lines;
layout(location=2) in vec4 before; layout(location=3) in vec4 next; layout(location=4) in vec4 last;
void main() {
  float t = float(gl_VertexID) / lines; vec4 a = before.w < at.w ? before : at, d = last.w > next.w ? last : next;
  line(at + .5 * t * (next - a + t * (2. * a - 5. * at + 4. * next - d + t * (3. * (at - next) + d - a))));
  if (next.w <= at.w) gl_Position = vec4(2., 2., 2., 1.);
}`

export class Near {
  /** The neurons as cells. */
  readonly cell: Program
  private readonly arm: Program
  private readonly points: number
  private readonly who = new Float32Array(MOST * 24)
  private readonly links = new Float32Array(MOST_LINKS * 4)
  private readonly ways = new Float32Array(MOST_LINKS * WAY * 4)
  private readonly near: number[] = []
  private readonly tables: WebGLTexture[]
  private lines: ReturnType<typeof linesOf> | null = null
  private neurons: Neurons | null = null
  count = 0
  private many = 0
  /** From this size on, just now. */
  least = SMALL
  private had = ''
  private readonly card: Card

  constructor(card: Card) {
    this.card = card
    const { gl } = card
    this.cell = card.program(CELL_V, CELL_F)
    this.arm = card.program(NEAR_V, NEAR_F)
    const arms = Array.from({ length: KINDS }, (_, kind) => armsOf(kind + 1))
    this.points = Math.max(...arms.map((one) => one.length / 8))
    const all = new Float32Array(this.points * 8 * KINDS)
    // What is left of a row stays where its last arm ends.
    arms.forEach((one, kind) => {
      for (let i = 0; i < this.points; i++) all.set(one.slice(Math.min(i * 8, one.length - 8)).slice(0, 8), (kind * this.points + i) * 8)
    })
    this.tables = [
      card.table(2, gl.RGBA32F, this.points * 2, KINDS, gl.FLOAT, all),
      card.table(3, gl.RGBA32F, 6, MOST, gl.FLOAT, null),
      card.table(4, gl.RGBA32F, 1, MOST_LINKS, gl.FLOAT, null),
      card.table(5, gl.RGBA32F, WAY, MOST_LINKS, gl.FLOAT, null),
    ]
  }

  /** The neurons near enough to have arms, in this frame. */
  gather(neurons: Neurons, { eye, width, height, dense, grow, glide, still }: Frame, saves = false): void {
    const most = saves ? MOST / 4 : MOST
    const { near, who } = this
    if (this.neurons !== neurons) {
      this.neurons = neurons
      this.lines = null
      this.had = ''
    }
    near.length = 0
    const sizes: number[] = []
    if (still) this.least = SMALL
    const to = [0, 0, 0]
    const { at, from, up, lit, life, state, region } = neurons
    const [ex, ey, ez] = eye.at
    // The least size of all, as one that is as far away as the middle of the brain needs it, and a little less.
    const small = (this.least * dense * (eye.distance - 1.2)) / eye.scale
    for (let i = 0; i < neurons.count; i++) {
      const o = i * 4
      if (at[o + 3]! < small) continue
      const part = glide < 1 ? 1 - glide : 0
      const x = (at[o]! + (from[o]! - at[o]!) * part) * grow
      const y = (at[o + 1]! + (from[o + 1]! - at[o + 1]!) * part) * grow
      const z = (at[o + 2]! + (from[o + 2]! - at[o + 2]!) * part) * grow
      if (up[o]! * (ex - x) + up[o + 1]! * (ey - y) + up[o + 2]! * (ez - z) < -0.3) continue
      project(eye.matrix, x, y, z, to)
      const size = (at[o + 3]! * eye.scale) / to[2]! / dense
      if (size < this.least) continue
      const room = size * dense * 4
      if (Math.abs(to[0]! - 0.5) * width > width / 2 + room || Math.abs(to[1]! - 0.5) * height > height / 2 + room) continue
      near.push(i)
      sizes.push(size)
    }
    // Where there are too many they all begin later, or some would have none beside others that do.
    if (near.length > most) {
      if (still) {
        // No other frame follows in which it could go on.
        const least = (this.least = [...sizes].sort((a, b) => b - a)[most]!)
        near.splice(0, near.length, ...near.filter((_, k) => sizes[k]! > least))
      } else this.least *= 1.04
      near.length = Math.min(near.length, most)
    } else if (near.length < most * 0.7) this.least = Math.max(SMALL, this.least / 1.02)
    this.count = near.length
    near.forEach((i, k) => {
      const [o, w] = [i * 4, k * 24]
      who.set(at.subarray(o, o + 4), w)
      who.set(from.subarray(o, o + 4), w + 4)
      who.set(up.subarray(o, o + 4), w + 8)
      for (let j = 0; j < 4; j++) who[w + 12 + j] = lit[o + j]! / 255
      who.set(state.subarray(o, o + 4), w + 16)
      who.set(life.subarray(i * 2, i * 2 + 2), w + 20)
      who[w + 22] = region[i]!
    })
    const { gl } = this.card
    gl.activeTexture(gl.TEXTURE3)
    if (this.count > 0) gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, 6, this.count, gl.RGBA, gl.FLOAT, who)
    this.gatherLinks(neurons)
  }

  /** Their links, when it is not the same ones any more. */
  private gatherLinks({ brain, count }: Neurons): void {
    const { near, links, ways } = this
    const had = near.join()
    if (had === this.had) return
    this.had = had
    const { ends, ways: all } = brain.fibres
    const { first, lines } = (this.lines ??= linesOf(ends, count))
    this.many = 0
    near.forEach((note, k) => {
      const [begin, end] = [first[note]!, first[note + 1]!]
      const step = Math.max(1, (end - begin) / EACH)
      for (let j = begin; j < end && this.many < MOST_LINKS; j += step) {
        const line = lines[Math.floor(j)]!
        links.set([k, line & 1], this.many * 4)
        for (let i = 0, o = (line >> 1) * WAY * 3, to = this.many * WAY * 4; i < WAY; i++, to += 4) ways.set(all.subarray(o + i * 3, o + i * 3 + 3), to)
        this.many++
      }
    })
    if (this.many === 0) return
    const { gl } = this.card
    gl.activeTexture(gl.TEXTURE4)
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, 1, this.many, gl.RGBA, gl.FLOAT, links)
    gl.activeTexture(gl.TEXTURE5)
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, WAY, this.many, gl.RGBA, gl.FLOAT, ways)
  }

  /** `behind`: only what the skin is in front of. */
  draw(frame: Frame, behind: boolean): void {
    if (this.count === 0) return
    const { gl } = this.card
    const { program, at } = this.arm
    gl.useProgram(program)
    this.card.selves(at, frame)
    gl.uniform2f(at.size!, frame.width, frame.height)
    gl.uniform1f(at.grown!, frame.grown)
    gl.uniform1i(at.arms!, 2)
    gl.uniform1i(at.who!, 3)
    gl.uniform1i(at.links!, 4)
    gl.uniform1i(at.ways!, 5)
    gl.uniform1f(at.least!, this.least)
    gl.uniform1f(at.behind!, behind ? 1 : 0)
    gl.uniform1i(at.link!, 1)
    if (this.many > 0) gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, ALONG * 2, this.many)
    gl.uniform1i(at.link!, 0)
    if (!behind) gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, this.points * 2, this.count)
  }

  stop(): void {
    for (const table of this.tables) this.card.gl.deleteTexture(table)
  }
}

/** A triangle of the skin is cut into up to so many a side. */
const FINEST = 6
/** The skin goes in and out by so much. */
const LOOSE = 0.012
/** So many triangles that follow each other also lie together. They are looked at as one first: most of them are not seen. */
const GROUP = 32

/** The corners of the small triangles that one is cut into, `n` a side: how much of its second and third corner is in each. */
export function cutOf(n: number): { parts: Float32Array; corners: Uint16Array } {
  const parts: number[] = []
  const corners: number[] = []
  for (let a = 0, i = 0; a <= n; a++) {
    for (let b = 0; b <= a; b++, i++) {
      parts.push((a - b) / n, b / n)
      if (a === n) continue
      corners.push(i, i + a + 1, i + a + 2)
      if (b < a) corners.push(i, i + a + 2, i + 1)
    }
  }
  return { parts: Float32Array.from(parts), corners: Uint16Array.from(corners) }
}

/**
 * Eight numbers for `many` triangles that follow each other, by which one knows whether they are seen: which way they
 * look, their middle, how far they reach from there, and how much farther than that their corners are turned, once they
 * are bent: the sine of that, squared.
 */
export function flatOf({ round }: Pick<Shape, 'round'>, faces: Uint32Array, many = 1): Float32Array {
  const flat = new Float32Array(Math.ceil(faces.length / 3 / many) * 8)
  const corners: Point[] = [[0, 0, 0], [0, 0, 0], [0, 0, 0]]
  const [a, b, c] = corners as [Point, Point, Point]
  for (let k = 0, to = 0; k < faces.length; k += many * 3, to += 8) {
    const own = faces.subarray(k, k + many * 3)
    const at = (corner: Point, i: number): void => {
      const o = own[i]! * ROUND
      for (let j = 0; j < 3; j++) corner[j] = round[o + j]! - round[o + 4 + j]! * round[o + 3]!
    }
    const way: Point = [0, 0, 0]
    const middle: Point = [0, 0, 0]
    for (let i = 0; i < own.length; i += 3) {
      corners.forEach((corner, n) => at(corner, i + n))
      const [ux, uy, uz, vx, vy, vz] = [b[0] - a[0], b[1] - a[1], b[2] - a[2], c[0] - a[0], c[1] - a[1], c[2] - a[2]]
      way[0] += uy * vz - uz * vy
      way[1] += uz * vx - ux * vz
      way[2] += ux * vy - uy * vx
      for (let j = 0; j < 3; j++) middle[j]! += (a[j]! + b[j]! + c[j]!) / own.length
    }
    const long = Math.hypot(...way) || 1
    let least = 1
    let reach = 0
    for (let i = 0; i < own.length; i++) {
      at(a, i)
      reach = Math.max(reach, Math.hypot(a[0] - middle[0], a[1] - middle[1], a[2] - middle[2]))
      const o = own[i]! * ROUND + 8
      least = Math.min(least, (round[o]! * way[0] + round[o + 1]! * way[1] + round[o + 2]! * way[2]) / long)
    }
    flat.set([way[0] / long, way[1] / long, way[2] / long, ...middle, reach, least < 0.1 ? 2 : Math.sin(Math.acos(Math.min(1, least)) + 0.1) ** 2], to)
  }
  return flat
}

/** The skin once more, with each of its triangles cut into many, and only those that one sees. */
export class Fine {
  readonly skin: Program
  /** The fibres as curves. */
  readonly fibre: Program
  private readonly cuts: { at: WebGLVertexArrayObject; count: number }[]
  private readonly faces: Uint32Array
  private readonly shape: Shape
  private readonly flat: Float32Array
  /** The same for each `GROUP` of them. */
  private readonly groups: Float32Array
  /** The triangles of this frame, three corners each. */
  readonly seen: Uint32Array
  private readonly list: WebGLBuffer
  private readonly own: WebGLBuffer[]
  private readonly card: Card

  constructor(card: Card, shape: Shape, faces: Uint32Array) {
    this.card = card
    const { gl } = card
    this.skin = card.program(FINE_V, SKIN_F)
    this.fibre = card.program(CURVE_V, FIBRE_F)
    this.faces = faces
    this.shape = shape
    this.flat = flatOf(shape, faces)
    this.groups = flatOf(shape, faces, GROUP)
    this.seen = new Uint32Array(faces.length)
    this.list = card.buffer(this.seen)
    this.own = [this.list]
    this.cuts = Array.from({ length: FINEST - 1 }, (_, i) => {
      const { parts, corners } = cutOf(i + 2)
      const at = card.array(() => {
        this.own.push(card.buffer(parts), card.corners(corners))
        card.lay([1, 2, gl.FLOAT, false, 0, 0])
        gl.bindBuffer(gl.ARRAY_BUFFER, this.list)
        gl.enableVertexAttribArray(0)
        gl.vertexAttribIPointer(0, 3, gl.UNSIGNED_INT, 0, 0)
        gl.vertexAttribDivisor(0, 1)
      })
      return { at, count: corners.length }
    })
  }

  /** Looks which triangles are in the picture and on this side, and how many they are. */
  gather({ eye, grow, folded, little, width, height }: Frame): number {
    const { faces, flat, groups, seen } = this
    const { part, round } = this.shape
    const { matrix: m } = eye
    const [wide, high] = [(2 * eye.scale) / width, (2 * eye.scale) / height]
    const loose = LOOSE / grow
    // Not each triangle grows and goes with the little brain, but the eye does the opposite.
    let [ex, ey, ez, mx, my, mw] = [0, 0, 0, 0, 0, 0]
    const go = (moved: number): void => {
      const [x, y, z] = [little[0]! * moved, little[1]! * moved, little[2]! * moved]
      ex = eye.at[0]! / grow - x
      ey = eye.at[1]! / grow - y
      ez = eye.at[2]! / grow - z
      mx = m[0]! * x + m[4]! * y + m[8]! * z + m[12]! / grow
      my = m[1]! * x + m[5]! * y + m[9]! * z + m[13]! / grow
      mw = m[3]! * x + m[7]! * y + m[11]! * z + m[15]! / grow
    }
    /** Nothing is seen of what these eight numbers stand for: a group or, with its corners from `k` on, a triangle. */
    const away = (of: Float32Array, o: number, k: number): boolean => {
      const x = of[o + 3]!
      const y = of[o + 4]!
      const z = of[o + 5]!
      const dx = ex - x
      const dy = ey - y
      const dz = ez - z
      const room = of[o + 6]! + loose
      const front = of[o]! * dx + of[o + 1]! * dy + of[o + 2]! * dz + room
      if (front < 0) {
        if (front * front > of[o + 7]! * (dx * dx + dy * dy + dz * dz)) return true
        // Perhaps it is one at the edge, which is bent around it.
        if (k >= 0 && turned(k, dx, dy, dz) && turned(k + 1, dx, dy, dz) && turned(k + 2, dx, dy, dz)) return true
      }
      const deep = m[3]! * x + m[7]! * y + m[11]! * z + mw
      return Math.abs(m[0]! * x + m[4]! * y + m[8]! * z + mx) > deep + room * wide || Math.abs(m[1]! * x + m[5]! * y + m[9]! * z + my) > deep + room * high
    }
    const turned = (k: number, dx: number, dy: number, dz: number): boolean => {
      const c = faces[k]! * ROUND + 8
      return round[c]! * dx + round[c + 1]! * dy + round[c + 2]! * dz < -loose
    }
    let n = 0
    for (let from = 0, g = 0; from < faces.length; from += GROUP * 3, g += 8) {
      // While the folds come and go each of them still looks somewhere else.
      if (folded === 1) {
        go(part[faces[from]!] === PART.little ? 1 : 0)
        if (away(groups, g, -1)) continue
      }
      const end = Math.min(from + GROUP * 3, faces.length)
      for (let k = from; k < end; k += 3) {
        if (folded === 1 && away(flat, (k / 3) * 8, k)) continue
        seen[n++] = faces[k]!
        seen[n++] = faces[k + 1]!
        seen[n++] = faces[k + 2]!
      }
    }
    const { gl } = this.card
    gl.bindBuffer(gl.ARRAY_BUFFER, this.list)
    gl.bufferData(gl.ARRAY_BUFFER, seen, gl.STREAM_DRAW, 0, n)
    return n / 3
  }

  /** The first so many of them, each cut into so many a side. */
  draw(many: number, cut: number): void {
    const { gl } = this.card
    const { at, count } = this.cuts[clamp(cut, 2, FINEST) - 2]!
    gl.bindVertexArray(at)
    gl.drawElementsInstanced(gl.TRIANGLES, count, gl.UNSIGNED_SHORT, 0, many)
  }

  stop(): void {
    const { gl } = this.card
    for (const { at } of this.cuts) gl.deleteVertexArray(at)
    for (const buffer of this.own) gl.deleteBuffer(buffer)
  }
}
