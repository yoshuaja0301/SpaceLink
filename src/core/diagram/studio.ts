/**
 * SpaceLink — one worker draws all diagrams, one after the other. When one
 * takes too long the worker is ended, and the next gets a new one.
 */
import type { Order, Outcome } from './draw'
import type { Answer } from './worker'

/** From when all it needs is there. Mermaid needs some 30 ms for a large one. */
export const PATIENCE = 5000
/** Mermaid has to be fetched first, over a slow line perhaps. */
const FETCHING = 60_000

export type Drawing = Outcome | { problem: 'slow'; words: string }

interface Waiting {
  order: Order
  isWanted(): boolean
  done(drawing: Drawing | null): void
}

const GONE: Drawing = { problem: 'gone', words: 'The part that draws diagrams could not be loaded.' }
const SLOW: Drawing = { problem: 'slow', words: 'This diagram took too long to draw.' }

const waiting: Waiting[] = []
let worker: Worker | null = null
let busy = false

/**
 * The one asked for last comes first: while somebody types, the others are of no
 * use any more. Null for one that nobody wants any more when its turn comes.
 */
export function draw(order: Order, canWait?: boolean): Promise<Drawing>
export function draw(order: Order, canWait: boolean, isWanted: () => boolean): Promise<Drawing | null>
export function draw(order: Order, canWait = false, isWanted: () => boolean = () => true): Promise<Drawing | null> {
  return new Promise((done) => {
    waiting[canWait ? 'unshift' : 'push']({ order, isWanted, done })
    next()
  })
}

/** Whether there are more to come. */
export const isDrawing = (): boolean => busy

function next(): void {
  if (busy) return
  let one = waiting.pop()
  while (one && !one.isWanted()) {
    one.done(null)
    one = waiting.pop()
  }
  if (!one) return
  busy = true
  let timer = setTimeout(() => end(GONE), FETCHING)
  const end = (drawing: Drawing, isBroken = true): void => {
    clearTimeout(timer)
    if (isBroken) {
      worker?.terminate()
      worker = null
    }
    busy = false
    one.done(drawing)
    next()
  }
  try {
    worker ??= new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' })
  } catch {
    return end(GONE)
  }
  worker.onerror = () => end(GONE)
  worker.onmessage = ({ data }: { data: Answer }) => {
    if (data !== null) return end(data, false)
    clearTimeout(timer)
    timer = setTimeout(() => end(SLOW), PATIENCE)
  }
  worker.postMessage(one.order)
}
