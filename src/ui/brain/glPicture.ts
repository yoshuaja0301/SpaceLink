/**
 * SpaceLink — the brain as the graphics card draws it, with WebGL2 and without
 * any library. What stands still lies on the card. For a light only the few
 * bytes of its neuron go there, and how it fades the card works out by itself.
 */
import { ROUND, WAY } from '../../core/brain/known'
import type { Shape } from '../../core/brain/shape'
import type { Fibres } from '../../core/brain/ways'
import type { Card, Fine, Near } from './near'
import { BAND_SIZE, SPARK_SIZE } from './picture'
import type { Frame, Neurons, Paint, Picture } from './picture'
import {
  BAND_F,
  BAND_V,
  FIBRE_F,
  FIBRE_V,
  NERVE_F,
  NERVE_V,
  neuronF,
  neuronV,
  ROW,
  SKIN_F,
  SKIN_V,
  SPARK_F,
  SPARK_V,
  TONES,
} from './shaders'
import { clamp, ease, mix, rounded, rounder } from './view'

export interface Program {
  program: WebGLProgram
  at: Record<string, WebGLUniformLocation | null>
}
/** Place, how many numbers, their type, whether they are parts of 1, from one to the next, and where they begin. */
export type Part = [at: number, size: number, type: number, part: boolean, stride: number, offset: number]

/** The fibres of one brain, on the card. */
interface Network {
  lines: WebGLVertexArrayObject
  /** The same, piece by piece, to be drawn as curves. */
  curves: WebGLVertexArrayObject
  pieces: number
  count: number
  /** So many of `pieces` and of `count` are enough for one strand a line. */
  firstPieces: number
  first: number
  alpha: number
  nerves: WebGLVertexArrayObject
  corners: number
  buffers: WebGLBuffer[]
}

/** Up to so many pixels a length of the brain's own measure it is not cut: on a phone, seen as a whole. And so it is where the card is slow. */
const PLAIN = 200
const PLAIN_SLOW = 460
/** Each piece of a fibre becomes up to so many lines from near, and all of them together up to so many. */
export const CURVE = 4
const MOST_LINES = 260_000

export class GlPicture implements Picture {
  readonly kind = 'card'
  private readonly gl: WebGL2RenderingContext
  private readonly most: number
  private readonly skin: Program
  private readonly fibre: Program
  private readonly nerve: Program
  private readonly neuron: Program
  private readonly spark: Program
  private readonly band: Program
  private readonly skinAt: WebGLVertexArrayObject
  private readonly shape: Shape
  private readonly more: () => void
  private readonly sparkAt: WebGLVertexArrayObject
  private readonly bandAt: WebGLVertexArrayObject
  /** Rows of the pictures that the points of the skin lie in. */
  private readonly rows: number
  private readonly looks: WebGLTexture[]
  /** What lies there for good. */
  private readonly own: WebGLBuffer[] = []
  private readonly sparks: WebGLBuffer
  private readonly bands: WebGLBuffer
  private neurons: Neurons | null = null
  private neuronAt: WebGLVertexArrayObject | null = null
  private neuronBuffers: WebGLBuffer[] = []
  private changing: { life: WebGLBuffer; lit: WebGLBuffer; state: WebGLBuffer } | null = null
  private now: Network | null = null
  private before: Network | null = null
  /** What is only seen from near. It is fetched once the brain has grown, or that would stop for a moment. */
  private near: Near | null = null
  private fine: Fine | null = null
  private readonly programs: WebGLProgram[] = []
  private asked = false
  private stopped = false
  private step = 0
  private readonly tones = new Float32Array(TONES * 3)

  /** Throws where there is no WebGL2, or the card does not take a program. `more` is called when it can draw more than before. */
  constructor(canvas: HTMLCanvasElement, shape: Shape, more = () => {}) {
    const gl = canvas.getContext('webgl2', { antialias: true, alpha: true, premultipliedAlpha: true, depth: true, stencil: false, powerPreference: 'low-power' })
    if (!gl) throw new Error('no WebGL2')
    this.gl = gl
    this.most = (gl.getParameter(gl.ALIASED_POINT_SIZE_RANGE) as Float32Array | null)?.[1] ?? 64
    this.skin = this.program(SKIN_V, SKIN_F)
    this.fibre = this.program(FIBRE_V, FIBRE_F)
    this.nerve = this.program(NERVE_V, NERVE_F)
    this.neuron = this.program(neuronV(), neuronF())
    this.spark = this.program(SPARK_V, SPARK_F)
    this.band = this.program(BAND_V, BAND_F)

    this.shape = shape
    this.more = more
    this.skinAt = this.array(() => {
      this.own.push(this.buffer(Uint32Array.from({ length: shape.count }, (_, i) => i)))
      gl.enableVertexAttribArray(0)
      gl.vertexAttribIPointer(0, 1, gl.UNSIGNED_INT, 0, 0)
      this.own.push(this.corners(Uint16Array.from(facesOf(shape))))
    })
    this.rows = Math.ceil(shape.count / ROW)
    const points = new Float32Array(ROW * this.rows * ROUND)
    points.set(shape.round)
    this.looks = [this.look(0, gl.RGBA32F, ROW * 3, this.rows, gl.FLOAT, points), this.look(1, gl.RGBA8, ROW, this.rows, gl.UNSIGNED_BYTE, null)]

    let sparks!: WebGLBuffer
    let bands!: WebGLBuffer
    this.sparkAt = this.array(() => {
      sparks = gl.createBuffer()!
      gl.bindBuffer(gl.ARRAY_BUFFER, sparks)
      this.lay([0, 4, gl.FLOAT, false, SPARK_SIZE * 4, 0], [1, 4, gl.UNSIGNED_BYTE, true, SPARK_SIZE * 4, 16], [2, 1, gl.FLOAT, false, SPARK_SIZE * 4, 20])
    })
    this.bandAt = this.array(() => {
      bands = gl.createBuffer()!
      gl.bindBuffer(gl.ARRAY_BUFFER, bands)
      this.lay([0, 4, gl.FLOAT, false, BAND_SIZE * 4, 0], [1, 4, gl.FLOAT, false, BAND_SIZE * 4, 16], [2, 4, gl.UNSIGNED_BYTE, true, BAND_SIZE * 4, 32])
    })
    this.sparks = sparks
    this.bands = bands
  }

  /** Whether the processor does the work of a card that is not there. Not every browser says so. */
  get madeUp(): boolean {
    const { gl } = this
    const more = gl.getExtension('WEBGL_debug_renderer_info')
    const name = String(gl.getParameter(more ? more.UNMASKED_RENDERER_WEBGL : gl.RENDERER))
    return /swiftshader|llvmpipe|softpipe|basic render|software/i.test(name)
  }

  private fail(why: string): never {
    // Without what is only for near all the rest is still there.
    if (!this.asked) this.giveBack()
    throw new Error(why)
  }

  private program(vertex: string, fragment: string): Program {
    const { gl } = this
    const program = gl.createProgram()!
    this.programs.push(program)
    for (const [type, text] of [
      [gl.VERTEX_SHADER, vertex],
      [gl.FRAGMENT_SHADER, fragment],
    ] as const) {
      const shader = gl.createShader(type)!
      gl.shaderSource(shader, text)
      gl.compileShader(shader)
      gl.attachShader(program, shader)
      const wrong = gl.getShaderParameter(shader, gl.COMPILE_STATUS) ? null : gl.getShaderInfoLog(shader) || 'the context is lost'
      // It goes with its program.
      gl.deleteShader(shader)
      if (wrong) this.fail(wrong)
    }
    gl.linkProgram(program)
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) this.fail(gl.getProgramInfoLog(program) || 'the context is lost')
    const at: Program['at'] = {}
    const count = gl.getProgramParameter(program, gl.ACTIVE_UNIFORMS) as number
    for (let i = 0; i < count; i++) {
      const { name } = gl.getActiveUniform(program, i)!
      at[name.replace('[0]', '')] = gl.getUniformLocation(program, name)
    }
    return { program, at }
  }

  private array(fill: () => void): WebGLVertexArrayObject {
    const { gl } = this
    const array = gl.createVertexArray()!
    gl.bindVertexArray(array)
    fill()
    gl.bindVertexArray(null)
    return array
  }

  private buffer(data: AllowSharedBufferSource | number, use: number = this.gl.STATIC_DRAW): WebGLBuffer {
    const { gl } = this
    const buffer = gl.createBuffer()!
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer)
    // Both are the same call, but not to the compiler.
    gl.bufferData(gl.ARRAY_BUFFER, data as AllowSharedBufferSource, use)
    return buffer
  }

  /** Which points the triangles have, for the array that is open just now. */
  private corners(corners: Uint16Array): WebGLBuffer {
    const { gl } = this
    const buffer = gl.createBuffer()!
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, buffer)
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, corners, gl.STATIC_DRAW)
    return buffer
  }

  /** What the card looks up: numbers, not a picture. Each stays at its place for good. */
  private look(at: number, kind: number, wide: number, high: number, type: number, data: ArrayBufferView | null): WebGLTexture {
    const { gl } = this
    const texture = gl.createTexture()!
    gl.activeTexture(gl.TEXTURE0 + at)
    gl.bindTexture(gl.TEXTURE_2D, texture)
    gl.texImage2D(gl.TEXTURE_2D, 0, kind, wide, high, 0, gl.RGBA, type, data)
    for (const how of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_2D, how, gl.NEAREST)
    return texture
  }

  private lay(...parts: Part[]): void {
    const { gl } = this
    for (const [at, size, type, part, stride, offset] of parts) {
      gl.enableVertexAttribArray(at)
      gl.vertexAttribPointer(at, size, type, part, stride, offset)
    }
  }

  setSkin(tints: Uint8Array): void {
    const { gl } = this
    const all = new Uint8Array(ROW * this.rows * 4)
    all.set(tints)
    gl.activeTexture(gl.TEXTURE1)
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, ROW, this.rows, gl.RGBA, gl.UNSIGNED_BYTE, all)
  }

  setNeurons(neurons: Neurons): void {
    const { gl } = this
    this.settled()
    this.before = this.now
    this.dropNeurons()
    this.neurons = neurons
    const keep = (buffer: WebGLBuffer) => {
      this.neuronBuffers.push(buffer)
      return buffer
    }
    this.neuronAt = this.array(() => {
      keep(this.buffer(neurons.at))
      this.lay([0, 4, gl.FLOAT, false, 0, 0])
      keep(this.buffer(neurons.from))
      this.lay([1, 4, gl.FLOAT, false, 0, 0])
      keep(this.buffer(neurons.up))
      this.lay([2, 4, gl.FLOAT, false, 0, 0])
      keep(this.buffer(neurons.region))
      this.lay([3, 1, gl.UNSIGNED_BYTE, false, 0, 0])
      const life = keep(this.buffer(neurons.life, gl.DYNAMIC_DRAW))
      this.lay([4, 2, gl.FLOAT, false, 0, 0])
      const lit = keep(this.buffer(neurons.lit, gl.DYNAMIC_DRAW))
      this.lay([5, 4, gl.UNSIGNED_BYTE, true, 0, 0])
      const state = keep(this.buffer(neurons.state, gl.DYNAMIC_DRAW))
      this.lay([6, 4, gl.FLOAT, false, 0, 0])
      this.changing = { life, lit, state }
    })
    this.now = this.network(neurons)
  }

  private network({ brain, region }: Neurons): Network {
    const { gl } = this
    const { fibres, bundles, many } = brain
    const buffers: WebGLBuffer[] = []
    const keep = (buffer: WebGLBuffer) => {
      buffers.push(buffer)
      return buffer
    }
    // One point more before the first and after the last: each piece reads what is beside it.
    const roomy = (data: Float32Array | Uint8Array, each: number) => {
      const buffer = keep(this.buffer(data.byteLength + each * 2))
      gl.bufferSubData(gl.ARRAY_BUFFER, each, data)
      return buffer
    }
    let data!: WebGLBuffer
    let own!: WebGLBuffer
    const lines = this.array(() => {
      data = roomy(fibres.data, 16)
      this.lay([0, 4, gl.FLOAT, false, 0, 16])
      own = roomy(ownOf(fibres, (end) => toneAt(region[end]!)), 4)
      this.lay([1, 4, gl.UNSIGNED_BYTE, false, 0, 4])
      const strips = gl.createBuffer()!
      keep(strips)
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, strips)
      gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, fibres.strips, gl.STATIC_DRAW)
    })
    const curves = this.array(() => {
      gl.bindBuffer(gl.ARRAY_BUFFER, data)
      this.lay([2, 4, gl.FLOAT, false, 0, 0], [0, 4, gl.FLOAT, false, 0, 16], [3, 4, gl.FLOAT, false, 0, 32], [4, 4, gl.FLOAT, false, 0, 48])
      gl.bindBuffer(gl.ARRAY_BUFFER, own)
      this.lay([1, 4, gl.UNSIGNED_BYTE, false, 0, 4])
      for (let at = 0; at < 5; at++) gl.vertexAttribDivisor(at, 1)
    })
    const { corners, count } = nervesOf(bundles, many)
    const nerves = this.array(() => {
      keep(this.buffer(corners))
      this.lay([0, 4, gl.FLOAT, false, 40, 0], [1, 4, gl.FLOAT, false, 40, 16], [2, 4, gl.UNSIGNED_BYTE, false, 40, 32], [3, 1, gl.FLOAT, false, 40, 36])
    })
    // More fibres, each fainter: ten thousand notes must not be a white cloud.
    const strands = (fibres.ends.length / 2) * Math.max(1, fibres.strands)
    return { lines, curves, pieces: Math.max(0, fibres.data.length / 4 - 1), count: fibres.strips.length, firstPieces: Math.max(0, fibres.first - fibres.ends.length / 2 - 1), first: fibres.first, alpha: clamp((2600 / Math.max(1, strands)) ** 0.62, 0.1, 1), nerves, corners: count, buffers }
  }

  touch(from: number, to: number): void {
    const { gl, neurons, changing } = this
    if (!neurons || !changing) return
    const put = (buffer: WebGLBuffer, all: Float32Array | Uint8Array, each: number) => {
      gl.bindBuffer(gl.ARRAY_BUFFER, buffer)
      gl.bufferSubData(gl.ARRAY_BUFFER, from * each * all.BYTES_PER_ELEMENT, all, from * each, (to - from) * each)
    }
    put(changing.life, neurons.life, 2)
    put(changing.lit, neurons.lit, 4)
    put(changing.state, neurons.state, 4)
  }

  settled(): void {
    this.drop(this.before)
    this.before = null
  }

  ease(step: number): void {
    this.step = step
  }

  private paintTones(paint: Paint): void {
    for (let i = 0; i < TONES; i++) this.tones.set(paint.regions[i] ?? paint.base, i * 3)
  }

  draw(frame: Frame): void {
    const { gl, tones } = this
    const { eye, paint } = frame
    const light = paint.light ? 1 : 0
    this.paintTones(paint)
    gl.viewport(0, 0, frame.width, frame.height)
    gl.clearColor(0, 0, 0, 0)
    gl.depthMask(true)
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT)
    gl.enable(gl.BLEND)
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA)

    // Half the height of what is seen, in the measure of the brain. From near the neurons are what one came for, and the rest stands back.
    const calm = 1 - ease(0.2, 0.55, (eye.distance * frame.height) / eye.scale / 2)
    // So that one sees no corner, not even at the outline of the whole brain. What is cut begins as flat as it was.
    // A slow card draws it too: from near it has only the few triangles that are in the picture.
    const near = eye.scale / eye.distance / frame.dense
    const plain = this.step > 0 ? PLAIN_SLOW : PLAIN
    const cut = near < plain ? 1 : Math.max(2, Math.ceil(Math.sqrt(near / 300)))
    const skin = (far: boolean) => {
      // What one only sees through the other side need not be fine.
      const fine = !far && cut > 1 ? this.fine : null
      const { program, at } = fine ? fine.skin : this.skin
      gl.useProgram(program)
      gl.uniform1i(at.skin!, 0)
      gl.uniform1i(at.tints!, 1)
      gl.uniformMatrix4fv(at.view!, false, eye.matrix)
      gl.uniform3fv(at.eye!, eye.at)
      gl.uniform3fv(at.back!, eye.back)
      gl.uniform3fv(at.lamp!, eye.lamp)
      gl.uniform3fv(at.rim!, paint.rim)
      gl.uniform3fv(at.little!, frame.little)
      gl.uniform1f(at.folded!, frame.folded)
      gl.uniform1f(at.breath!, frame.breath * 0.006)
      gl.uniform1f(at.grow!, frame.grow)
      if (fine) gl.uniform1f(at.bent!, ease(plain, plain * 1.3, near))
      gl.uniform1f(at.light!, light)
      // From near its corners would be seen through the skin before it.
      gl.uniform1f(at.strength!, far ? 1 - calm : 1)
      gl.uniform1f(at.dim!, frame.dim)
      gl.uniform1f(at.calm!, calm)
      gl.uniform1f(at.far!, far ? 1 : 0)
      gl.enable(gl.CULL_FACE)
      const many = fine?.gather(frame) ?? 0
      const faces = () => {
        if (fine) return fine.draw(many, cut)
        gl.bindVertexArray(this.skinAt)
        gl.drawElements(gl.TRIANGLES, facesOf(this.shape).length, gl.UNSIGNED_SHORT, 0)
      }
      if (far) {
        gl.disable(gl.DEPTH_TEST)
        gl.cullFace(gl.FRONT)
        faces()
      } else {
        // First how deep it is, then its colour, so that of two folds behind each other only the near one is seen.
        gl.cullFace(gl.BACK)
        gl.enable(gl.DEPTH_TEST)
        gl.depthFunc(gl.LESS)
        gl.colorMask(false, false, false, false)
        faces()
        gl.colorMask(true, true, true, true)
        gl.depthMask(false)
        gl.depthFunc(gl.EQUAL)
        faces()
        gl.disable(gl.DEPTH_TEST)
      }
      gl.disable(gl.CULL_FACE)
    }

    const glows = frame.still ? 0 : 1
    const each = (draw: (network: Network, part: number) => void) => {
      if (this.before && frame.glide < 1) draw(this.before, 1 - frame.glide)
      if (this.now) draw(this.now, this.before ? frame.glide : 1)
    }
    const fibres = (network: Network, part: number) => {
      if (network.count === 0) return
      const pieces = this.step > 1 ? network.firstPieces : network.pieces
      // The nearer, the more lines a piece. Where they are too many, nobody sees the corners of one.
      const curve = Math.min(CURVE, Math.ceil(near / 600), Math.floor(MOST_LINES / pieces))
      const curves = calm > 0 && curve > 1 && this.fine
      const { program, at } = curves ? curves.fibre : this.fibre
      gl.useProgram(program)
      gl.bindVertexArray(curves ? network.curves : network.lines)
      gl.uniformMatrix4fv(at.view!, false, eye.matrix)
      gl.uniform3fv(at.eye!, eye.at)
      gl.uniform3fv(at.tones!, tones)
      gl.uniform1f(at.grow!, frame.grow)
      gl.uniform1f(at.time!, frame.time)
      gl.uniform1f(at.glows!, glows)
      gl.uniform1f(at.grown!, frame.grown)
      gl.uniform1f(at.dim!, frame.dim < 1 ? 0.25 + 0.75 * frame.dim : 1)
      gl.uniform1f(at.near!, eye.distance)
      gl.uniform1f(at.alpha!, network.alpha * part * (paint.light ? 0.34 : 0.62) * (frame.strong ? 0.5 : 1) * (1 - 0.5 * calm) * (1 + 0.05 * frame.breath))
      gl.uniform1f(at.light!, light)
      if (curves) {
        gl.uniform1f(at.lines!, curve)
        gl.drawArraysInstanced(gl.LINE_STRIP, 0, curve + 1, pieces)
      } else gl.drawElements(gl.LINE_STRIP, this.step > 1 ? network.first : network.count, gl.UNSIGNED_INT, 0)
    }
    const nerves = (network: Network, part: number) => {
      if (network.corners === 0) return
      const { program, at } = this.nerve
      gl.useProgram(program)
      gl.bindVertexArray(network.nerves)
      gl.uniformMatrix4fv(at.view!, false, eye.matrix)
      gl.uniform3fv(at.tones!, tones)
      gl.uniform2f(at.size!, frame.width, frame.height)
      gl.uniform1f(at.grow!, frame.grow)
      gl.uniform1f(at.scale!, eye.scale)
      gl.uniform1f(at.dense!, frame.dense)
      gl.uniform1f(at.time!, frame.time)
      gl.uniform1f(at.glows!, glows)
      // From near they would lie over everything one came for.
      const far = mix(0.3, 1, ease(0.55, 1, (eye.distance * frame.height) / eye.scale / 2))
      gl.uniform1f(at.alpha!, part * far * frame.grown * (frame.dim < 1 ? 0.25 + 0.75 * frame.dim : 1))
      gl.uniform1f(at.light!, light)
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, network.corners)
    }

    if (this.step === 0) skin(true)
    each(fibres)
    each((network, part) => nerves(network, part * 0.55))
    skin(false)
    // What stands before the skin is seen fully, what is behind it only through it.
    gl.enable(gl.DEPTH_TEST)
    gl.depthMask(false)
    gl.depthFunc(gl.LEQUAL)
    each((network, part) => nerves(network, part * 0.85))
    if (this.neurons && this.neuronAt) {
      if (this.near) {
        this.near.gather(this.neurons, frame, this.step > 0)
        gl.depthFunc(gl.GREATER)
        this.near.draw(frame, true)
        gl.depthFunc(gl.LEQUAL)
        this.near.draw(frame, false)
      } else if (frame.grown === 1) this.fetchNear()
      const { program, at } = this.near?.count ? this.near.cell : this.neuron
      gl.useProgram(program)
      gl.bindVertexArray(this.neuronAt)
      this.selves(at, frame, this.neurons)
      gl.uniform1f(at.most!, this.most)
      if (this.step === 0) {
        gl.uniform1f(at.behind!, 1)
        gl.depthFunc(gl.GREATER)
        gl.drawArrays(gl.POINTS, 0, this.neurons.count)
      }
      gl.uniform1f(at.behind!, 0)
      gl.depthFunc(gl.LEQUAL)
      gl.drawArrays(gl.POINTS, 0, this.neurons.count)
    }
    gl.disable(gl.DEPTH_TEST)
    this.strokes(frame, light)
    gl.bindVertexArray(null)
  }

  /** What a program needs to know a neuron. */
  private selves(at: Program['at'], { eye, paint, grow, time, still, glide, dim, dense }: Frame, { count }: Neurons): void {
    const { gl } = this
    gl.uniformMatrix4fv(at.view!, false, eye.matrix)
    gl.uniform3fv(at.eye!, eye.at)
    gl.uniform3fv(at.accent!, paint.accent)
    gl.uniform3fv(at.tones!, this.tones)
    gl.uniform1f(at.grow!, grow)
    gl.uniform1f(at.time!, time)
    gl.uniform1f(at.still!, still ? 1 : 0)
    gl.uniform1f(at.glide!, glide)
    gl.uniform1f(at.dim!, dim)
    gl.uniform1f(at.scale!, eye.scale)
    gl.uniform1f(at.dense!, dense)
    gl.uniform1f(at.light!, paint.light ? 1 : 0)
    gl.uniform1f(at.crowd!, clamp(Math.sqrt(900 / count), 0.22, 1))
    gl.uniform1f(at.least!, this.near?.least ?? 1e9)
  }

  /** Without it the arms stay as small as they are from far and the skin as coarse, and nothing is said about it. */
  private fetchNear(): void {
    if (this.asked) return
    this.asked = true
    import('./near')
      .then(({ Fine, Near }) => {
        if (this.stopped) return
        const { gl } = this
        const card: Card = {
          gl,
          program: (...texts) => this.program(...texts),
          selves: (at, frame) => {
            gl.bindVertexArray(this.bandAt)
            this.selves(at, frame, this.neurons!)
          },
          table: (...told) => this.look(...told),
          array: (fill) => this.array(fill),
          buffer: (data) => this.buffer(data),
          corners: (data) => this.corners(data),
          lay: (...parts) => this.lay(...parts),
        }
        this.near = new Near(card)
        this.fine = new Fine(card, this.shape, facesOf(this.shape))
        this.more()
      })
      .catch(() => {})
  }

  private strokes({ eye, width, height, dense, strong, strokes }: Frame, light: number): void {
    const { gl } = this
    if (strokes.bands > 0) {
      const { program, at } = this.band
      gl.useProgram(program)
      gl.bindVertexArray(this.bandAt)
      gl.bindBuffer(gl.ARRAY_BUFFER, this.bands)
      // The card is given a new piece each time and need not wait until the one before is drawn.
      gl.bufferData(gl.ARRAY_BUFFER, strokes.band, gl.STREAM_DRAW, 0, strokes.bands * BAND_SIZE)
      gl.uniformMatrix4fv(at.view!, false, eye.matrix)
      gl.uniform2f(at.size!, width, height)
      gl.uniform1f(at.light!, light)
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, strokes.bands)
    }
    if (strokes.sparks > 0) {
      const { program, at } = this.spark
      gl.useProgram(program)
      gl.bindVertexArray(this.sparkAt)
      gl.bindBuffer(gl.ARRAY_BUFFER, this.sparks)
      gl.bufferData(gl.ARRAY_BUFFER, strokes.spark, gl.STREAM_DRAW, 0, strokes.sparks * SPARK_SIZE)
      gl.uniformMatrix4fv(at.view!, false, eye.matrix)
      gl.uniform1f(at.scale!, eye.scale)
      gl.uniform1f(at.dense!, dense)
      gl.uniform1f(at.strong!, strong ? 1.8 : 1)
      gl.uniform1f(at.most!, this.most)
      gl.uniform1f(at.light!, light)
      gl.drawArrays(gl.POINTS, 0, strokes.sparks)
    }
  }

  private dropNeurons(): void {
    const { gl } = this
    for (const buffer of this.neuronBuffers) gl.deleteBuffer(buffer)
    gl.deleteVertexArray(this.neuronAt)
    this.neuronBuffers = []
    this.neuronAt = null
    this.changing = null
  }

  private drop(network: Network | null): void {
    if (!network) return
    const { gl } = this
    for (const buffer of network.buffers) gl.deleteBuffer(buffer)
    gl.deleteVertexArray(network.lines)
    gl.deleteVertexArray(network.curves)
    gl.deleteVertexArray(network.nerves)
  }

  stop(): void {
    const { gl } = this
    this.stopped = true
    this.near?.stop()
    this.fine?.stop()
    this.settled()
    this.drop(this.now)
    this.now = null
    this.dropNeurons()
    for (const program of this.programs) gl.deleteProgram(program)
    for (const array of [this.skinAt, this.sparkAt, this.bandAt]) gl.deleteVertexArray(array)
    for (const buffer of [...this.own, this.sparks, this.bands]) gl.deleteBuffer(buffer)
    for (const look of this.looks) gl.deleteTexture(look)
    this.giveBack()
  }

  private giveBack(): void {
    // A browser gives a page few contexts, and takes back the oldest when there are more. It is not to wait until this one is forgotten.
    this.gl.getExtension('WEBGL_lose_context')?.loseContext()
  }
}

/** The triangles of the finest skin there is, three points each. */
const facesOf = ({ levels }: Shape): Uint32Array => levels[levels.length - 1]!

/** The place of a region among the colours. */
export const toneAt = (region: number): number => Math.min(region, TONES - 1)

/** Four bytes a point of the lines: the colours of its two ends, and a number of its line. */
export function ownOf(fibres: Fibres, tone: (end: number) => number): Uint8Array {
  const { ends, strips, points } = fibres
  const own = new Uint8Array(fibres.data.length)
  const lines = ends.length / 2
  for (let strip = 0, k = 0; k < strips.length; strip++, k++) {
    const line = strip % lines
    const a = tone(ends[line * 2]!)
    const b = tone(ends[line * 2 + 1]!)
    // The strands of one line glow one after the other, not all at once.
    const seed = Math.imul(line * 7 + Math.floor(strip / lines) + 1, 0x9e3779b1) >>> 16
    for (let i = 0; i < points; i++, k++) own.set([a, b, seed >> 8, seed & 255], strips[k]! * 4)
  }
  return own
}

/** The arcs between regions as one strip of bands. Ten numbers a corner. */
export function nervesOf(bundles: Fibres, many: Uint32Array): { corners: Float32Array; count: number } {
  const lines = bundles.ends.length / 2
  const each = rounded(WAY, 4)
  const count = lines * (each * 2 + 2)
  const way = new Float32Array(each * 3)
  const corners = new Float32Array(count * 10)
  const bytes = new Uint8Array(corners.buffer)
  const { ways, ends } = bundles
  let o = 0
  for (let line = 0; line < lines; line++) {
    const seed = Math.imul(line + 1, 0x9e3779b1) >>> 24
    const wide = clamp(0.0052 * Math.sqrt(many[line] ?? 1), 0.007, 0.05)
    rounder(ways, line * WAY * 3, WAY, 4, way)
    const corner = (i: number, side: number) => {
      const here = i * 3
      for (let j = 0; j < 3; j++) {
        corners[o + j] = way[here + j]!
        corners[o + 4 + j] = i === each - 1 ? way[here + j]! * 2 - way[here - 3 + j]! : way[here + 3 + j]!
      }
      corners[o + 3] = side
      corners[o + 7] = i / (each - 1)
      bytes.set([toneAt(ends[line * 2]!), toneAt(ends[line * 2 + 1]!), seed], o * 4 + 32)
      corners[o + 9] = wide
      o += 10
    }
    corner(0, -1)
    for (let i = 0; i < each; i++) {
      corner(i, -1)
      corner(i, 1)
    }
    corner(each - 1, 1)
  }
  return { corners, count }
}
