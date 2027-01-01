/**
 * SpaceLink — the neurons without a graphics card, on a flat canvas. They are
 * drawn beside the page, point by point: then the page has time for whoever
 * writes in it meanwhile. Here is only what is asked for, and what is shown.
 */
import { KINDS } from '../../core/brain/known'
import { twigsOf } from '../../core/brain/twigs'
import type { Drawn, Going, Order, Sight } from './flatDraw'
import { paceOf } from './loop'
import { STATE, fadesBy } from './picture'
import type { Cells, Picture, Route, Run } from './picture'
import { clamp } from './view'

/** Points a picture has at most while something moves: the next one takes its place before anybody could look closely. */
const MOST_MOVING = 1_300_000
/** And while it only sways by itself: with more of them it would go in steps. */
const MOST_SWAYING = 2_100_000
/** So much of that is left where the computer is far behind. */
const FAR_BEHIND = 0.36
/** Ways that are kept by those who draw. With more than these all are told anew. */
const MOST_WAYS = 400
/** From about so far away all of them are seen. */
const WHOLE = 8
/** How fast the parts of a picture become as much work as each other. */
const EVENS = 0.1
/** Milliseconds after which the last picture is drawn with all of its points, when no other follows it. */
const STANDS = 120

type News = Omit<Order, 'sight' | 'room' | 'part'>

export class FlatPicture implements Picture {
  readonly kind = 'flat'
  readonly setCells: Picture['setCells']
  readonly touch: Picture['touch']
  readonly settled: Picture['settled']
  readonly draw: Picture['draw']
  readonly ease: Picture['ease']
  readonly stop: Picture['stop']

  constructor(canvas: HTMLCanvasElement) {
    /** What is shown. While something moves it may have fewer points than the screen. */
    const layer = document.createElement('canvas')
    const c = layer.getContext('2d')
    if (!c) throw new Error('no canvas')
    layer.setAttribute('aria-hidden', 'true')
    layer.style.cssText = 'position:absolute;left:0;top:0;width:100%;height:100%'
    const pace = () => paceOf(canvas.parentElement)

    let cells: Cells | null = null
    /** What those who draw were not told yet. */
    let news: News = {}
    let touched: [number, number] | null = null
    /** The ways they know. */
    const known = new Set<number>()
    /** What was asked for last, and with how many points at most. */
    let sight: (Omit<Sight, 'links' | 'runs' | 'isRough'> & { links: Run[]; runs: Run[] }) | null = null
    let most = 0
    let isRough = false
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
      const { width } = drawn[0]!
      const { top, rows } = drawn.at(-1)!
      if (!layer.parentNode) canvas.after(layer)
      if (layer.width !== width) layer.width = width
      if (layer.height !== top + rows) layer.height = top + rows
      let work = 0
      let before = 0
      drawn.forEach(({ room, top, rows, took }, k) => {
        c.putImageData(new ImageData(new Uint8ClampedArray(room, 0, width * rows * 4), width), 0, top)
        work += took
        // All of them are waited for: so the one that needs longer than the one above it gets less of the next picture. Where neither took any time there is no border.
        if (k && most < Infinity) borders[k] = clamp(begins(k) + (EVENS * (took - before)) / (took + before), EVENS, 1 - EVENS)
        before = took
      })
      pace()?.done(work + performance.now() - begun)
    }

    // The page has them for the other picture anyway: so they are not fetched twice.
    const twigs = Array.from({ length: KINDS * 2 }, (_, k) => twigsOf(k % KINDS, k < KINDS))
    /** All that they have to know of the network. */
    const all = (): News =>
      cells ? { lines: linesOf(cells.brain), before: cells.before && { lines: linesOf(cells.before), row: cells.brain.regions.length }, own: cells.own, state: cells.state, now: cells.now, twigs } : {}
    const linesOf = ({ arms, cords }: Cells['brain']) => ({ arms, cords })

    /** The runs of a picture. A way that was not told yet is told with it. */
    const going = (runs: Run[], ways: Route[]): Going[] =>
      runs.map(({ route, ...run }) => {
        if (!known.has(route.id)) {
          known.add(route.id)
          ways.push(route)
        }
        return { ...run, id: route.id }
      })

    /** One picture at a time. What is asked for meanwhile comes after it, and only the last of it. */
    const make = (points: number): void => {
      clearTimeout(stands)
      most = points
      isWaiting = isMaking
      if (isMaking || !sight || !cells || ended) return
      isMaking = true
      const beside = pace()
      if (beside) beside.busy = true
      if (touched && !news.state) news.touched = { from: touched[0], state: cells.state.slice(touched[0] * STATE, touched[1] * STATE) }
      touched = null
      const { width, height, dense, scale, links, runs } = sight
      const fine = Math.min(1, Math.sqrt(most / (width * height)))
      if (news.lines || known.size > MOST_WAYS) {
        known.clear()
        news.forgets = true
      }
      const ways: Route[] = []
      const smaller: Sight = {
        ...sight,
        width: Math.round(width * fine),
        height: Math.round(height * fine),
        dense: dense * fine,
        scale: scale * fine,
        links: going(links, ways),
        runs: going(runs, ways),
        isRough,
      }
      if (ways.length > 0) news.ways = ways
      const [told, before] = [news, drawn]
      news = {}
      drawn = []
      tell.forEach((one, k) => one({ ...told, sight: smaller, room: before[k]?.room, part: [k, begins(k), k === tell.length - 1 ? 1 : begins(k + 1)] }))
    }

    const heard = (one: Drawn): void => {
      drawn[one.part] = one
      if (ended || drawn.filter(Boolean).length < tell.length) return
      isMaking = false
      // The loop may ask for the next one while it hears of this one.
      show()
      if (isMaking) return
      if (isWaiting) make(most)
      else if (most < Infinity && pace()?.wait === Infinity) {
        stands = window.setTimeout(() => {
          isRough = false
          make(Infinity)
        }, STANDS)
      }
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
      drawn = []
      news = all()
      known.clear()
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

    this.setCells = (given) => {
      cells = given
      touched = null
      news = all()
    }
    this.touch = (from, to) => {
      touched = [Math.min(touched?.[0] ?? from, from), Math.max(touched?.[1] ?? to, to)]
    }
    this.settled = () => {
      news.before = null
    }
    this.ease = (now) => {
      step = now
    }
    this.draw = (frame) => {
      if (!cells) return
      const { eye, paint, seen, moves, ...rest } = frame
      if (moves) news.now = cells.now
      const { cells: many, twigs } = seen
      const last = twigs.at(-1)
      sight = {
        ...rest,
        // The scene writes its numbers into the same lists each time.
        tones: rest.tones.slice(),
        shifts: rest.shifts.slice(),
        pulls: rest.pulls.slice(),
        spots: rest.spots.slice(),
        list: seen.list.slice(0, last ? last[0] + last[1] : many),
        cells: many,
        twigs,
        matrix: eye.matrix,
        at: eye.at,
        scale: eye.scale,
        focus: eye.distance,
        fades: fadesBy(WHOLE / eye.distance),
        light: paint.light,
        accent: paint.accent,
      }
      const wait = pace()?.wait ?? Infinity
      isRough = wait === 0 && step > 0
      make(wait === 0 ? MOST_MOVING * 0.6 ** step : wait < Infinity ? MOST_SWAYING * (step > 1 ? FAR_BEHIND : 1) : Infinity)
    }
    this.stop = () => {
      ended = true
      endWorkers()
      layer.remove()
    }
  }
}
