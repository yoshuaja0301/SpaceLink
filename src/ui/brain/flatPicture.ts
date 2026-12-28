/**
 * SpaceLink — the brain without a graphics card, on a flat canvas. It is drawn
 * beside the page, point by point: then the page has time for whoever writes
 * in it meanwhile. Here is only what is asked for, and what is shown.
 */
import { WAY } from '../../core/brain/known'
import type { Shape } from '../../core/brain/shape'
import type { Drawn, Order, Sight } from './flatDraw'
import { Lit, lively } from './lit'
import { paceOf } from './loop'
import { BAND_SIZE, SPARK_SIZE } from './picture'
import type { Colour, Frame, Neurons, Picture } from './picture'
import { clamp } from './view'

/** More fibres than this are a cloud in which nobody sees one more. */
const MOST_FIBRES = 4000
/** Points a picture has at most while something moves: the next one takes its place before anybody could look closely. */
const MOST_MOVING = 1_050_000
/** And while it only turns by itself: more of them would be sharper, and so seldom that it goes in steps. */
const MOST_TURNING = 1_200_000
/** How fast the parts of a picture become as much work as each other. */
const EVENS = 0.1
/** Milliseconds after which the last picture is drawn with all of its points, when no other follows it. */
const STANDS = 120

type News = Omit<Order, 'sight' | 'room' | 'part'>

/** A neuron on light skin: dark, but not without its colour. */
const inkOf = (tone: Colour): Colour => lively(tone, 1.8).map((one) => one * 0.74) as Colour

/** The notes with a light on them. */
function glowsOf({ count, lit, state }: Neurons, { time, still }: Pick<Frame, 'time' | 'still'>): Float32Array {
  const all: number[] = []
  for (let i = 0; i < count; i++) {
    const strong = lit[i * 4 + 3]! && (lit[i * 4 + 3]! / 255) * Lit.strength(time - state[i * 4]!, state[i * 4 + 1]!, still)
    if (strong > 0.02) all.push(i, strong)
  }
  return Float32Array.from(all)
}

export class FlatPicture implements Picture {
  readonly kind = 'flat'
  readonly setSkin: Picture['setSkin']
  readonly setNeurons: Picture['setNeurons']
  readonly touch: Picture['touch']
  readonly ease: Picture['ease']
  readonly draw: Picture['draw']
  readonly stop: Picture['stop']

  constructor(canvas: HTMLCanvasElement, shape: Shape) {
    /** What is shown. It is only as large as the brain, and while something moves it has fewer points than the screen. */
    const layer = document.createElement('canvas')
    const c = layer.getContext('2d')
    if (!c) throw new Error('no canvas')
    layer.setAttribute('aria-hidden', 'true')
    const pace = () => paceOf(canvas.parentElement)

    /** All that those who draw have to know, and what they were not told yet. */
    const known: News = { shape }
    let news: News = { shape }
    let neurons: Neurons | null = null
    let touched: [number, number] | null = null
    /** What was asked for last, and with how many points at most. */
    let sight: Omit<Sight, 'fine' | 'isRough' | 'care'> | null = null
    let most = 0
    let isWaiting = false
    let isMaking = false
    let stands = 0
    let step = 0
    let ended = false
    /** Each draws a part of the picture, one below the other. */
    let workers: Worker[] = []
    let tell: ((order: Order) => void)[]
    /** Where each part but the first begins while something moves, once it is known what is as much work for all. */
    let borders: number[] = []
    /** Their parts, as they come. */
    let drawn: Drawn[] = []

    /**
     * The same from 0 at the top to 1 where the last one ends. A still picture always has the same parts: the sums
     * end a hair apart beside a border, and where nothing happens nothing may change.
     */
    const begins = (k: number): number => (most < Infinity && borders[k]) || k / tell.length

    const show = (): void => {
      const begun = performance.now()
      const { left, top, rows, width, whole } = drawn[0]!
      const last = drawn.at(-1)!
      const first = top + rows[0]
      const high = last.top + last.rows[1] - first
      if (!layer.parentNode) canvas.after(layer)
      if (layer.width !== width) layer.width = width
      if (layer.height !== high) layer.height = high
      // Else the browser would keep what stood there, only to have it painted over.
      c.clearRect(0, 0, width, high)
      let work = 0
      let before = 0
      drawn.forEach(({ room, top, rows: [from, to], took }, k) => {
        c.putImageData(new ImageData(new Uint8ClampedArray(room, 0, width * to * 4), width), 0, top - first, 0, from, width, to - from)
        work += took
        // All of them are waited for: so the one that needs longer than the one above it gets less of the next picture. Where neither took any time there is no border.
        if (k && most < Infinity) borders[k] = clamp(begins(k) + (EVENS * (took - before)) / (took + before), EVENS, 1 - EVENS)
        before = took
      })
      const part = (one: number, all: number): string => `${(one / all) * 100}%`
      Object.assign(layer.style, { position: 'absolute', left: part(left, whole[0]), top: part(first, whole[1]), width: part(width, whole[0]), height: part(high, whole[1]) })
      pace()?.done(work + performance.now() - begun)
    }

    /** One picture at a time. What is asked for meanwhile comes after it, and only the last of it. */
    const make = (points: number): void => {
      clearTimeout(stands)
      most = points
      isWaiting = isMaking
      if (isMaking || !sight || ended) return
      isMaking = true
      const beside = pace()
      if (beside) beside.busy = true
      if (touched && neurons) {
        const [from, to] = touched
        news.touched = { from, life: neurons.life.slice(from * 2, to * 2), lit: neurons.lit.slice(from * 4, to * 4), state: neurons.state.slice(from * 4, to * 4) }
      }
      const { width, height, dense, eye } = sight
      // One that is far behind has fewer while it turns by itself as well, but still no corners.
      const fine = Math.min(1, Math.sqrt((most * (most > MOST_MOVING && step > 1 ? 0.36 : 1)) / (width * height)))
      const smaller = { ...sight, width: Math.round(width * fine), height: Math.round(height * fine), dense: dense * fine, eye: { ...eye, scale: eye.scale * fine }, fine, isRough: most < Infinity, care: most > MOST_MOVING ? 2 : step === 0 ? 1 : 0 } as const
      const [told, before] = [news, drawn]
      news = {}
      touched = null
      drawn = []
      tell.forEach((one, k) => one({ ...told, sight: smaller, room: before[k]?.room, part: [k, begins(k), begins(k + 1)] }))
    }

    const heard = (one: Drawn): void => {
      drawn[one.part] = one
      if (ended || drawn.filter(Boolean).length < tell.length) return
      isMaking = false
      // The loop may ask for the next one while it hears of this one.
      show()
      if (isMaking) return
      if (isWaiting) make(most)
      else if (most < Infinity && pace()?.wait === Infinity) stands = window.setTimeout(() => make(Infinity), STANDS)
    }

    const endWorkers = (): void => {
      for (const worker of workers) worker.terminate()
      workers = []
    }

    /** Where nothing can be done beside the page it is done in it. That is slower, but something is seen. */
    const inPage = (): void => {
      if (ended || (workers.length === 0 && tell)) return
      endWorkers()
      const hear = import('./flatDraw').then((it) => it.drawer(heard))
      tell = [(order) => void hear.then((draw) => ended || draw(order))]
      borders = []
      news = { ...known }
      if (!isMaking) return
      isMaking = false
      make(most)
    }

    try {
      // As many again are left for the page and for the browser itself.
      const many = clamp(navigator.hardwareConcurrency >> 1, 1, 3)
      tell = Array.from({ length: many }, () => {
        const worker = new Worker(new URL('./flatDraw.ts', import.meta.url), { type: 'module' })
        worker.onmessage = ({ data }: MessageEvent<Drawn>) => heard(data)
        worker.onerror = (event) => {
          event.preventDefault()
          inPage()
        }
        workers.push(worker)
        return (order) => worker.postMessage(order, order.room ? [order.room] : [])
      })
    } catch {
      inPage()
    }

    this.setSkin = (tints) => {
      known.tints = news.tints = tints
    }
    this.setNeurons = (given) => {
      const { brain: { fibres: { ends, ways }, bundles, many }, ...own } = given
      neurons = given
      touched = null
      known.dots = news.dots = { ...own, fibres: { ends: ends.slice(0, MOST_FIBRES * 2), ways: ways.slice(0, MOST_FIBRES * WAY * 3) }, bundles, many }
    }
    this.touch = (from, to) => {
      const [a, b] = touched ?? [from, to]
      touched = [Math.min(a, from), Math.max(b, to)]
    }
    this.ease = (now) => {
      step = now
    }
    this.draw = ({ strokes, ...frame }) => {
      const { regions, accent, base, light } = frame.paint
      sight = {
        ...frame,
        bands: strokes.band.slice(0, strokes.bands * BAND_SIZE),
        sparks: strokes.spark.slice(0, strokes.sparks * SPARK_SIZE),
        glows: neurons ? glowsOf(neurons, frame) : new Float32Array(0),
        inks: [...regions, accent, base].map((tone) => (light ? inkOf(tone) : tone)),
      }
      const wait = pace()?.wait ?? Infinity
      make(wait === 0 ? MOST_MOVING * 0.6 ** step : wait < Infinity ? MOST_TURNING : Infinity)
    }
    this.stop = () => {
      ended = true
      clearTimeout(stands)
      endWorkers()
      layer.remove()
    }
  }

  settled(): void {}
}
