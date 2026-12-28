/**
 * SpaceLink — makes the brain beside the page where that is possible, and in
 * the page where it is not. Whoever asks does not notice which.
 */
import type { Brain, BrainInput } from '../../core/brain/places'
import type { Shape } from '../../core/brain/shape'
import type { Asked, Told } from './worker'

export interface Maker {
  /** Made once, and kept for as long as the app is open. */
  shape(): Promise<Shape>
  /** Null when it was asked for another one in the meantime. Fails where it cannot be made. */
  brain(input: BrainInput): Promise<Brain | null>
  stop(): void
}

interface Waiting {
  input: BrainInput
  give(brain: Brain | null): void
  fail(error: unknown): void
}

const beside = (): Worker => new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' })

export function startMaker(start: () => Worker = beside): Maker {
  let worker: Worker | null = null
  let ask: (asked: Asked) => void
  let gaveShape!: (shape: Shape) => void
  let failed!: (error: unknown) => void
  const shape = new Promise<Shape>((resolve, reject) => {
    gaveShape = resolve
    failed = reject
  })
  // Nobody has to ask for the shape before it is there.
  shape.catch(() => {})
  let hasShape = false
  let ended = false
  /** What is being made, and the last that was asked for since then. */
  let making: Waiting | null = null
  let next: Waiting | null = null

  const heard = (told: Told): void => {
    if ('shape' in told) {
      hasShape = true
      gaveShape(told.shape)
      return
    }
    const done = making
    making = null
    done?.give(next || ended ? null : told.brain)
    go()
  }

  const go = (): void => {
    if (making || !next || ended) return
    making = next
    next = null
    ask(making.input)
  }

  /** In the page. It takes a moment there, but something is seen at the end of it. */
  const inPage = (): void => {
    worker?.terminate()
    worker = null
    // Fetched only here: with a worker the page needs nothing of how it is made.
    const hear = import('./worker').then(({ answer }) => answer((told) => heard(told)))
    ask = (asked) => {
      const make = hear.then((does) => {
        if (!ended) does(asked)
      })
      make.catch((error: unknown) => {
        if (asked === null || !hasShape) failed(error)
        if (asked === null || making?.input !== asked) return
        const done = making
        making = null
        if (next) done.give(null)
        else done.fail(error)
        // One that cannot be made does not stand in the way of the next.
        go()
      })
    }
  }

  /** The worker did not start, or stopped on its way: what was asked for is made here. */
  const instead = (): void => {
    if (!worker || ended) return
    inPage()
    if (!hasShape) ask(null)
    if (making) ask(making.input)
  }

  try {
    if (typeof Worker === 'undefined' && start === beside) throw new Error('no workers')
    worker = start()
    worker.onmessage = ({ data }: MessageEvent<Told>) => heard(data)
    worker.onerror = (event) => {
      event.preventDefault()
      instead()
    }
    worker.onmessageerror = instead
    ask = (asked) => worker?.postMessage(asked)
  } catch {
    inPage()
  }
  ask!(null)

  return {
    shape: () => shape,
    brain: (input) =>
      new Promise((give, fail) => {
        if (ended) return give(null)
        // Only the last one counts. What stood before it in the row is not made at all.
        next?.give(null)
        next = { input, give, fail }
        go()
      }),
    stop() {
      ended = true
      worker?.terminate()
      worker = null
      making?.give(null)
      next?.give(null)
      making = next = null
    },
  }
}
