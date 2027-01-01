/**
 * SpaceLink — the neurons as the graphics card draws them, with WebGL2 and
 * without any library. What stands still lies on the card. For a light only the
 * few numbers of its neuron go there, and how it fades the card works out by
 * itself; where a hand pulls, too.
 */
import { ARM_SAID, BUNDLE, CORD_SAID, KINDS, PIECE, WAY } from '../../core/brain/known'
import { alongOf } from '../../core/brain/lines'
import { lengthOf } from '../../core/brain/numbers'
import type { Brain } from '../../core/brain/places'
import { twigsOf } from '../../core/brain/twigs'
import { LIT, STATE, fadesBy } from './picture'
import type { Cells, Frame, Picture, Route, Run, Spark } from './picture'
import {
  ARM_F,
  ARM_V,
  BODY_F,
  BODY_V,
  CELL_WIDE,
  CORD_F,
  CORD_V,
  LINE_WIDE,
  ROWS,
  RUN_F,
  RUN_V,
  SPARK_F,
  SPARK_V,
  STEPS,
  TABLES,
  TWIG_F,
  TWIG_V,
  TWIG_WIDE,
  WAY_ROWS,
} from './shaders'

type Programs = Record<'arm' | 'cord' | 'twig' | 'body' | 'run' | 'spark', { program: WebGLProgram; at: Record<string, WebGLUniformLocation | null> }>
/** Place, how many numbers, from one to the next, and where they begin, in bytes. */
type Part = [at: number, size: number, stride: number, offset: number]

/** A table on the card, four numbers a place. */
interface Table {
  texture: WebGLTexture
  wide: number
}

/** The arms and strands of one network, on the card. */
interface Network {
  brain: Brain
  arms: Table
  armAt: WebGLVertexArrayObject
  cords: Table
  cordAt: WebGLVertexArrayObject
  buffers: WebGLBuffer[]
}

/** Numbers of a run and of a spark, as the card gets them. */
const RUN = 16
const SPARK = 9
/** Where the numbers of a frame begin that are lists of their own. See `Frame` in `shaders`. */
const PULLS = 36
const TONES = PULLS + 5 * 12
const SHIFTS = TONES + ROWS * 4
/** So many arms are drawn when the card is slow: the thickest. */
const FEW_ARMS = 1500
const LAYERS = 512

/** How near one is, 1 being all of the network, from how large it is and how deep one looks. */
function zoomOf({ box: [left, right, low, high] }: Brain, { eye, width, height }: Frame): number {
  // A high picture has all of it turned by a quarter.
  const [w, h] = width < height * 0.8 ? [high - low, right - left] : [right - left, high - low]
  return (Math.max(h, (w * height) / width) * 1.1 * eye.scale) / (height * eye.distance)
}

export class GlPicture implements Picture {
  readonly kind = 'card'
  private readonly gl: WebGL2RenderingContext
  private readonly programs: Programs
  /** What all programs know of a frame. */
  private readonly told = new Float32Array(SHIFTS + ROWS * 4)
  private readonly frame: WebGLBuffer
  /** The arms of the small neurons, a row for each kind, and which corners of it one kind has. */
  private readonly twigs: Table
  private readonly corners: WebGLBuffer
  private readonly kinds: { from: number; count: number }[] = []
  /** Which cells are drawn. */
  private readonly list: WebGLBuffer
  private order = new Int32Array(1024)
  private readonly listAt: WebGLVertexArrayObject
  private readonly runs: WebGLBuffer
  private readonly runAt: WebGLVertexArrayObject
  private readonly sparks: WebGLBuffer
  private readonly sparkAt: WebGLVertexArrayObject
  private room = new Float32Array(RUN * 256)
  /** Ways that were drawn lie there until their place is needed. */
  private readonly ways: Table
  private readonly rows = new Map<number, number>()
  private readonly ids = new Int32Array(WAY_ROWS).fill(-1)
  private readonly usedIn = new Int32Array(WAY_ROWS)
  private nextRow = 0
  private count = 0
  private cells: { from: Cells; now: Table; own: Table; state: Table } | null = null
  private now: Network | null = null
  private before: Network | null = null
  private readonly layers = new Int32Array(LAYERS + 1)
  private step = 0

  /** Throws where there is no WebGL2, or the card does not take a program. */
  constructor(canvas: HTMLCanvasElement) {
    // Its edges are soft by themselves: what the card does for that would cost much and show nothing.
    const gl = canvas.getContext('webgl2', { antialias: false, alpha: true, premultipliedAlpha: true, depth: true, stencil: false, powerPreference: 'low-power' })
    if (!gl) throw new Error('no WebGL2')
    this.gl = gl
    this.programs = this.compile({ arm: [ARM_V, ARM_F], cord: [CORD_V, CORD_F], twig: [TWIG_V, TWIG_F], body: [BODY_V, BODY_F], run: [RUN_V, RUN_F], spark: [SPARK_V, SPARK_F] })
    this.frame = gl.createBuffer()!
    gl.bindBufferBase(gl.UNIFORM_BUFFER, 0, this.frame)
    gl.bufferData(gl.UNIFORM_BUFFER, this.told.byteLength, gl.DYNAMIC_DRAW)

    this.twigs = this.table(TWIG_WIDE, TWIG_WIDE * KINDS * 2)
    this.corners = gl.createBuffer()!
    this.list = gl.createBuffer()!
    this.listAt = this.array(() => {
      gl.enableVertexAttribArray(0)
      gl.vertexAttribDivisor(0, 1)
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.corners)
      gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, this.growTwigs(), gl.STATIC_DRAW)
    })
    this.ways = this.table(WAY, WAY * WAY_ROWS)
    this.runs = gl.createBuffer()!
    this.runAt = this.array(() => this.lay(this.runs, [0, 4, RUN * 4, 0], [1, 4, RUN * 4, 16], [2, 4, RUN * 4, 32], [3, 4, RUN * 4, 48]))
    this.sparks = gl.createBuffer()!
    this.sparkAt = this.array(() => this.lay(this.sparks, [0, 4, SPARK * 4, 0], [1, 4, SPARK * 4, 16], [2, 1, SPARK * 4, 32]))
  }

  /** Whether the processor does the work of a card that is not there. Not every browser says so. */
  get madeUp(): boolean {
    const { gl } = this
    const more = gl.getExtension('WEBGL_debug_renderer_info')
    const name = String(gl.getParameter(more ? more.UNMASKED_RENDERER_WEBGL : gl.RENDERER))
    return /swiftshader|llvmpipe|softpipe|basic render|software/i.test(name)
  }

  private compile(texts: Record<keyof Programs, [vertex: string, fragment: string]>): Programs {
    const { gl } = this
    // All are begun before the first one is waited for: the card can make them at the same time.
    const begun = Object.entries(texts).map(([name, [vertex, fragment]]) => {
      const program = gl.createProgram()!
      const shaders = [vertex, fragment].map((text, i) => {
        const shader = gl.createShader(i === 0 ? gl.VERTEX_SHADER : gl.FRAGMENT_SHADER)!
        gl.shaderSource(shader, text)
        gl.compileShader(shader)
        gl.attachShader(program, shader)
        return shader
      })
      gl.linkProgram(program)
      return { name, program, shaders }
    })
    let wrong = ''
    const made = begun.map(({ name, program, shaders }) => {
      if (!wrong && !gl.getProgramParameter(program, gl.LINK_STATUS)) wrong = [...shaders.map((shader) => gl.getShaderInfoLog(shader)), gl.getProgramInfoLog(program)].find(Boolean) || 'the context is lost'
      // They go with their program.
      for (const shader of shaders) gl.deleteShader(shader)
      const at: Programs['arm']['at'] = {}
      if (wrong) return [name, { program, at }]
      gl.uniformBlockBinding(program, gl.getUniformBlockIndex(program, 'Frame'), 0)
      gl.useProgram(program)
      for (let i = (gl.getProgramParameter(program, gl.ACTIVE_UNIFORMS) as number) - 1; i >= 0; i--) {
        const { name: uniform } = gl.getActiveUniform(program, i)!
        const place = gl.getUniformLocation(program, uniform)
        if (uniform in TABLES) gl.uniform1i(place, TABLES[uniform as keyof typeof TABLES])
        // What is in `Frame` has no place of its own.
        else if (place) at[uniform] = place
      }
      return [name, { program, at }]
    })
    if (wrong) {
      this.giveBack()
      throw new Error(wrong)
    }
    return Object.fromEntries(made) as Programs
  }

  private array(fill: () => void): WebGLVertexArrayObject {
    const { gl } = this
    const array = gl.createVertexArray()!
    gl.bindVertexArray(array)
    fill()
    gl.bindVertexArray(null)
    return array
  }

  /** Numbers of the buffer that belong to one thing that is drawn, not to one corner. */
  private lay(buffer: WebGLBuffer, ...parts: Part[]): void {
    const { gl } = this
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer)
    for (const [at, size, stride, offset] of parts) {
      gl.enableVertexAttribArray(at)
      gl.vertexAttribPointer(at, size, gl.FLOAT, false, stride, offset)
      gl.vertexAttribDivisor(at, 1)
    }
  }

  /** What the card looks up: numbers, not a picture. With room for so many places. */
  private table(wide: number, places: number, data?: Float32Array): Table {
    const { gl } = this
    const table = { texture: gl.createTexture()!, wide }
    gl.activeTexture(gl.TEXTURE0)
    gl.bindTexture(gl.TEXTURE_2D, table.texture)
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA32F, wide, Math.max(1, Math.ceil(places / wide)))
    for (const how of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_2D, how, gl.NEAREST)
    if (data) this.write(table, data, 0, places)
    return table
  }

  /** Puts these places of the list there where they are in the table. `at`: where the first one goes, if somewhere else. */
  private write({ texture, wide }: Table, data: Float32Array, from: number, to: number, at = from): void {
    const { gl } = this
    gl.activeTexture(gl.TEXTURE0)
    gl.bindTexture(gl.TEXTURE_2D, texture)
    while (from < to) {
      // The rest of a row, then whole rows at once, then the beginning of the last.
      const x = at % wide
      const rows = x === 0 ? Math.floor((to - from) / wide) : 0
      const [w, h] = rows > 0 ? [wide, rows] : [Math.min(wide - x, to - from), 1]
      gl.texSubImage2D(gl.TEXTURE_2D, 0, x, Math.floor(at / wide), w, h, gl.RGBA, gl.FLOAT, data, from * 4)
      from += w * h
      at += w * h
    }
  }

  /** The arms of the small neurons: the fine ones of each kind, and then the coarse ones. Gives their corners. */
  private growTwigs(): Uint16Array {
    const corners: number[] = []
    const row = new Float32Array(TWIG_WIDE * 4)
    for (let k = 0; k < KINDS * 2; k++) {
      const from = corners.length
      let n = 0
      const twigs = twigsOf(k % KINDS, k < KINDS)
      for (const { points } of twigs) {
        // Between two strips.
        if (n > 0) corners.push(0xffff)
        const gone = alongOf(points)
        const [x, y, z] = points.at(-1)!
        // Where others go on from it there is no end.
        const ends = gone.at(-1)! + (twigs.some(({ isThorn, points: [first] }) => !isThorn && first![0] === x && first![1] === y && first![2] === z) ? 99 : 0)
        points.forEach(([x, y, z, thick, out], i) => {
          const [a, b] = [points[Math.max(0, i - 1)]!, points[Math.min(points.length - 1, i + 1)]!]
          const on = [b[0] - a[0], b[1] - a[1], b[2] - a[2]] as const
          // Where it goes on, and as the length of that, but for 1, how far it is to its end.
          const long = (1 + ends - gone[i]!) / (lengthOf(...on) || 1)
          row.set([x, y, z, thick, on[0] * long, on[1] * long, on[2] * long, out], n * 8)
          corners.push(n * 2, n * 2 + 1)
          n++
        })
      }
      this.write(this.twigs, row, 0, n * 2, k * TWIG_WIDE)
      this.kinds.push({ from, count: corners.length - from })
    }
    return Uint16Array.from(corners)
  }

  setCells(cells: Cells): void {
    const { brain, before, count, now, own, state } = cells
    // Often it was there already, as the one that is going now.
    const had = [this.now, this.before]
    const of = (one: Brain): Network => had.find((old) => old?.brain === one) ?? this.network(one)
    this.now = of(brain)
    this.before = before && of(before)
    for (const old of had) if (old !== this.now && old !== this.before) this.drop(old)
    this.dropCells()
    this.cells = {
      from: cells,
      now: this.table(CELL_WIDE, count, now),
      own: this.table(CELL_WIDE, count, own),
      state: this.table(CELL_WIDE, (count * STATE) / 4, state),
    }
    this.rows.clear()
    this.ids.fill(-1)
  }

  private network(brain: Brain): Network {
    const { gl } = this
    const { arms, cords } = brain
    const said = (data: Float32Array): WebGLBuffer => {
      const buffer = gl.createBuffer()!
      gl.bindBuffer(gl.ARRAY_BUFFER, buffer)
      gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW)
      return buffer
    }
    const buffers = [said(arms.said), said(cords.said)] as const
    return {
      brain,
      arms: this.table(LINE_WIDE, arms.count * PIECE, arms.line),
      armAt: this.array(() => this.lay(buffers[0], [0, 4, ARM_SAID * 4, 0])),
      cords: this.table(LINE_WIDE, cords.count * BUNDLE, cords.line),
      cordAt: this.array(() => this.lay(buffers[1], [0, 4, CORD_SAID * 4, 0], [1, 1, CORD_SAID * 4, 16])),
      buffers: [...buffers],
    }
  }

  touch(from: number, to: number): void {
    const { cells } = this
    if (cells) this.write(cells.state, cells.from.state, (from * STATE) / 4, (to * STATE) / 4)
  }

  settled(): void {
    this.drop(this.before)
    this.before = null
  }

  ease(step: number): void {
    this.step = step
  }

  /** The row in which a way lies, or -1 when this frame has more of them than there is room for. */
  private rowOf({ id, line }: Route): number {
    const known = this.rows.get(id)
    if (known !== undefined) {
      this.usedIn[known] = this.count
      return known
    }
    // Not the row of one that is drawn in this frame, too.
    let row = this.nextRow
    for (let tries = 0; this.usedIn[row] === this.count; row = (row + 1) % WAY_ROWS) if (++tries > WAY_ROWS) return -1
    this.nextRow = (row + 1) % WAY_ROWS
    this.rows.delete(this.ids[row]!)
    this.rows.set(id, row)
    this.ids[row] = id
    this.usedIn[row] = this.count
    this.write(this.ways, line, 0, WAY, row * WAY)
    return row
  }

  /** Numbers for the card, with room for so many things. */
  private roomFor(numbers: number): Float32Array {
    if (this.room.length < numbers) this.room = new Float32Array(numbers * 2)
    return this.room
  }

  private send(buffer: WebGLBuffer, data: ArrayBufferView, length: number): void {
    const { gl } = this
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer)
    // The card is given a new piece each time and need not wait until the one before is drawn.
    if (length > 0) gl.bufferData(gl.ARRAY_BUFFER, data, gl.STREAM_DRAW, 0, length)
  }

  /** Gives how many of the threads, of the ways that are lit, and of those that run there are, one after the other. */
  private sendRuns(links: readonly Run[], runs: readonly Run[]): [number, number, number] {
    const room = this.roomFor((links.length + runs.length) * RUN)
    const many: [number, number, number] = [0, 0, 0]
    let o = 0
    for (const all of [links, runs]) {
      for (const { route, kind, head, long, thick, seen, each, colour, to = colour } of all) {
        const row = this.rowOf(route)
        if (row < 0) continue
        room.set([row, head, long, route.long, thick, kind, seen, each, ...colour, route.f, ...to, route.g], o)
        o += RUN
        many[all === links ? 0 : kind === LIT ? 1 : 2]++
      }
    }
    this.send(this.runs, room, o)
    return many
  }

  private sendSparks(under: readonly Spark[], sparks: readonly Spark[]): void {
    const room = this.roomFor((under.length + sparks.length) * SPARK)
    let o = 0
    for (const all of [under, sparks]) {
      for (const { x, y, size, thick, colour, seen, kind } of all) {
        room.set([x, y, size, thick, ...colour, Math.min(1, seen), kind], o)
        o += SPARK
      }
    }
    this.send(this.sparks, room, o)
  }

  /** The bodies from the farthest to the nearest, so that the soft edge of one lies on what is behind it; and after them those with arms. */
  private sendList({ seen: { list, cells, twigs }, spots }: Frame): void {
    const all = twigs.reduce((most, [from, count]) => Math.max(most, from + count), cells)
    if (this.order.length < all) this.order = new Int32Array(all * 2)
    const { order } = this
    let [near, far] = [Infinity, 0]
    for (let k = 0; k < cells; k++) {
      const deep = spots[list[k]! * 4 + 2]!
      if (deep < near) near = deep
      if (deep > far) far = deep
    }
    // Into so many layers, one behind the other. That takes a tenth of the time of sorting them.
    const each = (LAYERS - 1) / (far - near || 1)
    const layers = this.layers.fill(0)
    const layerOf = (k: number): number => ((far - spots[list[k]! * 4 + 2]!) * each) | 0
    for (let k = 0; k < cells; k++) layers[layerOf(k) + 1]!++
    for (let i = 1; i <= LAYERS; i++) layers[i]! += layers[i - 1]!
    for (let k = 0; k < cells; k++) order[layers[layerOf(k)]!++] = list[k]!
    order.set(list.subarray(cells, all), cells)
    this.send(this.list, order, all)
  }

  private tell(frame: Frame, brain: Brain): void {
    const { gl, told } = this
    const { eye, width, height, dense, time, sway, still, paint, dim, strong, grown, pulls, pulled, tones, shifts } = frame
    told.set(eye.matrix)
    // In the order of `Frame` in `shaders`.
    told.set([...eye.at, eye.scale, width, height, dense, time], 16)
    told.set([eye.distance, fadesBy(zoomOf(brain, frame)), sway, still ? 1 : 0, paint.light ? 1 : 0, dim, strong ? 1 : 0, grown, ...paint.accent, pulled], 24)
    told.set(pulls.subarray(0, pulled * 12), PULLS)
    for (let i = 0, o = TONES; i < tones.length; i += 3, o += 4) {
      told[o] = tones[i]!
      told[o + 1] = tones[i + 1]!
      told[o + 2] = tones[i + 2]!
    }
    told.set(shifts, SHIFTS)
    gl.bindBuffer(gl.UNIFORM_BUFFER, this.frame)
    gl.bufferSubData(gl.UNIFORM_BUFFER, 0, told)
  }

  draw(frame: Frame): void {
    const { gl, cells, programs } = this
    if (!cells) return
    const { paint, seen, under, sparks } = frame
    this.count++
    // All that is new goes to the card first.
    if (frame.moves) this.write(cells.now, cells.from.now, 0, cells.from.count)
    this.tell(frame, cells.from.brain)
    const [links, lit, running] = this.sendRuns(frame.links, frame.runs)
    this.sendSparks(under, sparks)
    this.sendList(frame)
    for (const [name, table] of Object.entries({ now: cells.now, own: cells.own, state: cells.state, twigs: this.twigs, ways: this.ways })) this.look(name as keyof typeof TABLES, table)

    gl.viewport(0, 0, frame.width, frame.height)
    gl.clearColor(0, 0, 0, 0)
    gl.depthMask(true)
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT)
    gl.enable(gl.BLEND)
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA)
    gl.enable(gl.DEPTH_TEST)
    gl.depthFunc(gl.LEQUAL)

    // First only how deep the bodies are: what goes behind one is not seen through it.
    gl.colorMask(false, false, false, false)
    this.bodies(seen.cells, 2)
    gl.colorMask(true, true, true, true)
    gl.depthMask(false)

    gl.disable(gl.DEPTH_TEST)
    this.light(0, under.length)
    gl.enable(gl.DEPTH_TEST)
    this.lines(frame)
    gl.useProgram(programs.twig.program)
    gl.bindVertexArray(this.listAt)
    seen.twigs.forEach(([from, count], kind) => {
      if (count === 0) return
      // The coarse ones are enough where the card is slow.
      const drawn = this.kinds[this.step > 0 && kind < KINDS ? kind + KINDS : kind]!
      this.listed(from)
      gl.uniform1i(programs.twig.at.row!, this.kinds.indexOf(drawn))
      gl.drawElementsInstanced(gl.TRIANGLE_STRIP, drawn.count, gl.UNSIGNED_SHORT, drawn.from * 2, count)
    })
    this.along(0, links)
    // A body that is far is faint, but nothing is seen through it: what is there goes first.
    gl.blendFunc(gl.ZERO, gl.ONE_MINUS_SRC_ALPHA)
    this.bodies(seen.cells, 1)
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA)
    this.bodies(seen.cells, 0)

    // What happened is before everything else. Ways that lie on each other do not become brighter for it.
    gl.disable(gl.DEPTH_TEST)
    if (!paint.light) gl.blendEquation(gl.MAX)
    this.along(links, lit)
    gl.blendEquation(gl.FUNC_ADD)
    this.along(links + lit, running)
    this.light(under.length, sparks.length)
    gl.bindVertexArray(null)
  }

  private look(name: keyof typeof TABLES, { texture }: Table): void {
    const { gl } = this
    gl.activeTexture(gl.TEXTURE0 + TABLES[name])
    gl.bindTexture(gl.TEXTURE_2D, texture)
  }

  /** The cells from there on in the list are the next that are drawn. */
  private listed(from: number): void {
    const { gl } = this
    gl.bindBuffer(gl.ARRAY_BUFFER, this.list)
    gl.vertexAttribIPointer(0, 1, gl.INT, 4, from * 4)
  }

  private bodies(count: number, bare: number): void {
    const { gl } = this
    const { program, at } = this.programs.body
    if (count === 0) return
    gl.useProgram(program)
    gl.bindVertexArray(this.listAt)
    this.listed(0)
    gl.uniform1f(at.bare!, bare)
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, count)
  }

  /** The strands and arms of this network, and of the one before while it goes. */
  private lines({ shown }: Frame): void {
    const { gl, now, before } = this
    const each = ([now, before] as const).flatMap((network, i) => (network && shown[i]! > 0 ? [{ ...network, shown: shown[i]!, first: i === 0 ? 0 : now!.brain.regions.length }] : []))
    for (const [name, points, most] of [
      ['cord', BUNDLE, Infinity],
      ['arm', PIECE, this.step > 1 ? FEW_ARMS : Infinity],
    ] as const) {
      const { program, at } = this.programs[name]
      gl.useProgram(program)
      for (const network of each) {
        const { count } = network.brain[`${name}s`]
        if (count === 0) continue
        gl.bindVertexArray(network[`${name}At`])
        this.look('line', network[`${name}s`])
        gl.uniform1i(at.first!, network.first)
        gl.uniform1f(at.shown!, network.shown)
        gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, points * 2, Math.min(count, most))
      }
    }
  }

  private along(from: number, count: number): void {
    const { gl } = this
    if (count === 0) return
    gl.useProgram(this.programs.run.program)
    gl.bindVertexArray(this.runAt)
    this.lay(this.runs, ...[0, 1, 2, 3].map((at): Part => [at, 4, RUN * 4, from * RUN * 4 + at * 16]))
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, (STEPS + 1) * 2, count)
  }

  private light(from: number, count: number): void {
    const { gl } = this
    if (count === 0) return
    gl.useProgram(this.programs.spark.program)
    gl.bindVertexArray(this.sparkAt)
    const o = from * SPARK * 4
    this.lay(this.sparks, [0, 4, SPARK * 4, o], [1, 4, SPARK * 4, o + 16], [2, 1, SPARK * 4, o + 32])
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, count)
  }

  private dropCells(): void {
    const { gl, cells } = this
    if (cells) for (const { texture } of [cells.now, cells.own, cells.state]) gl.deleteTexture(texture)
    this.cells = null
  }

  private drop(network: Network | null): void {
    if (!network) return
    const { gl } = this
    for (const buffer of network.buffers) gl.deleteBuffer(buffer)
    for (const { texture } of [network.arms, network.cords]) gl.deleteTexture(texture)
    for (const array of [network.armAt, network.cordAt]) gl.deleteVertexArray(array)
  }

  stop(): void {
    const { gl } = this
    this.settled()
    this.drop(this.now)
    this.now = null
    this.dropCells()
    for (const { program } of Object.values(this.programs)) gl.deleteProgram(program)
    for (const array of [this.listAt, this.runAt, this.sparkAt]) gl.deleteVertexArray(array)
    for (const buffer of [this.frame, this.corners, this.list, this.runs, this.sparks]) gl.deleteBuffer(buffer)
    for (const { texture } of [this.twigs, this.ways]) gl.deleteTexture(texture)
    this.giveBack()
  }

  private giveBack(): void {
    // A browser gives a page few contexts, and takes back the oldest when there are more. It is not to wait until this one is forgotten.
    this.gl.getExtension('WEBGL_lose_context')?.loseContext()
  }
}
