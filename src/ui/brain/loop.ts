/**
 * SpaceLink — when the neurons are drawn: at once for what moves, seldom at rest,
 * and never while nobody sees them. There is one timer or one frame that is
 * waited for, and never both.
 */

/** Milliseconds from one frame to the next. */
export const RESTS = 33
/** Without a graphics card each frame costs ten times as much. It turns so slowly that nobody sees a difference. */
const RESTS_FLAT = 40
/** At rest a frame comes after so many times as long as one is work: four fifths of one core. With less it would no longer turn but go in steps. */
const RESTS_TIMES = 1.25
/** Later it turns more slowly, and a third as many are as smooth. */
const TIRED_TIMES = 6
/** And while somebody writes beside it the letters come first, also when something moves. */
const YIELDS_TIMES = 20
const MOVES_TIMES = 2
/** Never longer than this, or it would no longer turn but jump. When it turns more slowly it may be longer, as long as the camera counts all of it. */
const RESTS_MOST = 160
const TIRED_MOST = 300
const YIELDS_MOST = 1000
/** Milliseconds after a key until nobody writes any more. */
const WRITES = 1200
const SLEEPS = 125
const SLEEPS_DEEP = 250
/** Seconds without a touch and without anything that happened. */
const TIRED = 90
const TIRED_SOON = 20
const FAST_ASLEEP = 600

/** How long to the next frame, after so many seconds of quiet. */
export function restsFor(quiet: number, saves: boolean, flat = false): number {
  if (quiet > FAST_ASLEEP) return SLEEPS_DEEP
  return quiet > (saves ? TIRED_SOON : TIRED) ? SLEEPS : flat ? RESTS_FLAT : RESTS
}

/** Frames that are looked at before less is drawn. */
const LOOKS_AT = 14
/** Milliseconds a frame may take, as the middle of them. */
const TOO_SLOW = 45
/** A picture that is made beside the page is not waited for any longer. */
const LOST = 1000
/** Most screens show the next picture after so many milliseconds. */
const SHOWN = 15

/** What the loop and a picture that is made beside the page know of each other. */
export interface Pace {
  /** Milliseconds to the next frame: 0 while something moves, and `Infinity` while nothing does. */
  readonly wait: number
  /** A picture is being made. */
  busy: boolean
  /** It is seen now, and was so many milliseconds of work. */
  done(took: number): void
}

const paces = new WeakMap<Element, Pace>()
/** By the element in which both of them are. */
export const paceOf = (stage: Element | null): Pace | undefined => (stage ? paces.get(stage) : undefined)

export interface Loop {
  /** Something is to be seen now. */
  wake(): void
  /** What comes next is not to be counted: something large was just made. */
  forgive(): void
  readonly seen: boolean
  stop(): void
}

export interface LoopWork {
  /** One frame, so many seconds after the one before. Gives the milliseconds to the next: 0 for at once, `Infinity` for none. */
  frame(seconds: number): number
  /** Frames take this many milliseconds, which is too long. */
  slow(milliseconds: number): void
  /** A picture that was made beside the page is seen from now on. */
  shown?(): void
}

export function startLoop(stage: HTMLElement, { frame, slow, shown }: LoopWork, now: () => number = () => performance.now()): Loop {
  let ask = 0
  let timer = 0
  let last = now()
  let wait = 0
  let inView = true
  let gaps: number[] = []
  let forgiven = 3
  let ended = false
  /** Milliseconds of work for a frame, those beside the page too, by the last ones. */
  let cost = 0
  let work = 0
  let wrote = -Infinity
  /** The next frame is due, and waits only for the picture of the last one. */
  let due = false

  const seen = () => inView && !document.hidden
  const cancel = () => {
    cancelAnimationFrame(ask)
    clearTimeout(timer)
    ask = timer = 0
    due = false
  }
  /** How long it does nothing after the last frame. What moves goes on at once, unless somebody writes meanwhile. */
  const rests = (): number => {
    const writes = now() - wrote < WRITES
    if (wait === 0) return writes ? Math.min(RESTS_MOST, cost * MOVES_TIMES) : 0
    return Math.max(wait, writes ? Math.min(YIELDS_MOST, cost * YIELDS_TIMES) : wait < SLEEPS ? Math.min(RESTS_MOST, cost * RESTS_TIMES) : Math.min(TIRED_MOST, cost * TIRED_TIMES))
  }
  const nextFrame = () => {
    ask = requestAnimationFrame(tick)
  }

  const tick = (): void => {
    ask = 0
    if (ended || !seen()) return
    const at = now()
    const gap = at - last
    const rest = rests()
    // Screens show 60, 120 or 144 pictures a second. A frame that comes a little early waits for the next.
    if (gap < rest - 5) return after(rest - gap)
    if (pace.busy && gap < LOST) return waits(gap)
    last = at
    due = false
    if (rest === 0) count(gap)
    else gaps = []
    wait = frame(Math.max(0, gap) / 1000)
    work = now() - at
    if (!pace.busy) learn(work)
    if (ended || wait === Infinity) return
    const next = rests() - work
    if (pace.busy && next <= 0) waits(work)
    else after(next)
  }

  /**
   * Until the last picture is there. Two at a time would both be late, and the names far ahead of them.
   * Nor is the screen asked meanwhile: each picture of the page costs, even one with nothing new in it.
   */
  const waits = (since: number): void => {
    due = true
    after(LOST - since)
  }

  const after = (milliseconds: number): void => {
    if (milliseconds <= RESTS) return nextFrame()
    timer = window.setTimeout(() => {
      timer = 0
      nextFrame()
    }, milliseconds - 12)
  }

  /** The short ones say more: the others may have waited for something else that the computer does. */
  const learn = (milliseconds: number): void => {
    cost += (milliseconds - cost) * (cost === 0 ? 1 : milliseconds < cost ? 0.5 : 0.1)
  }

  const pace: Pace = {
    get wait() {
      return wait
    },
    busy: false,
    done(took) {
      pace.busy = false
      learn(work + took)
      if (!ended) shown?.()
      if (!due || ended) return
      cancel()
      // Nobody sees more of them than the screen shows.
      if (now() - last < SHOWN) nextFrame()
      else tick()
    },
  }
  paces.set(stage, pace)

  /** A key that was pressed anywhere else. */
  const heard = (event: Event): void => {
    if (!stage.contains(event.target as Node)) wrote = now()
  }

  /** Only frames that follow each other at once say how fast it can be. */
  const count = (gap: number): void => {
    if (forgiven > 0) {
      forgiven--
      return
    }
    // After so long it was not the drawing: the page was busy, or the computer slept.
    if (gap > 2000) return
    if (gaps.push(gap) < LOOKS_AT) return
    const middle = gaps.sort((a, b) => a - b)[LOOKS_AT >> 1]!
    gaps = []
    if (middle > TOO_SLOW) slow(middle)
  }

  const wake = (): void => {
    if (ended || !seen()) return
    wait = 0
    // It waits for a picture already, and goes on as soon as that is there.
    if (due) return
    if (timer) {
      clearTimeout(timer)
      timer = 0
    }
    if (!ask) nextFrame()
  }
  const look = (): void => {
    if (seen()) {
      forgiven = 3
      wake()
    } else cancel()
  }

  document.addEventListener('visibilitychange', look)
  document.addEventListener('keydown', heard, true)
  const watcher =
    typeof IntersectionObserver === 'undefined'
      ? null
      : new IntersectionObserver((all) => {
          inView = all[all.length - 1]!.isIntersecting
          look()
        })
  watcher?.observe(stage)
  wake()

  return {
    wake,
    forgive() {
      forgiven = 3
      gaps = []
    },
    get seen() {
      return seen()
    },
    stop() {
      ended = true
      cancel()
      document.removeEventListener('visibilitychange', look)
      document.removeEventListener('keydown', heard, true)
      paces.delete(stage)
      watcher?.disconnect()
    },
  }
}
