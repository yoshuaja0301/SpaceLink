/**
 * SpaceLink — fingers, mouse, wheel and keys on the neurons, as what they mean:
 * all of it is turned, shifted or brought nearer, one thing is pulled, or
 * something is only pressed.
 */

/** A finger or a mouse that moved less than this has pressed, and not turned. */
const PRESS_STAYS = 6
const PRESS_LASTS = 600
/** A finger that stayed so long means what is under it, also where that is small. */
const HELD = 250
/** Two presses are one double press: so soon after each other, and so near. */
const TWICE = 400
const TWICE_NEAR = 12
const TWICE_NEAR_FINGER = 32
/** What was pulled no farther than this when a second finger came was not meant to be pulled. */
const SLIPS = 30
/** One press of a key turns by so much, with Shift by more. */
const KEY_TURNS = 0.14
const KEY_TURNS_FAR = 0.4
const KEY_NEARER = 1.25
/** And with Alt it moves the chosen folder by so many pixels. */
const KEY_MOVES = 24
const KEY_MOVES_FAR = 80

export interface HandsWork {
  /** The picture is held, and let go again so many seconds after it was last turned. */
  hold(): void
  letGo(sinceMoved: number): void
  /** Pixels to the right and down, within so many seconds. */
  turn(right: number, down: number, seconds: number): void
  /** All of it is shifted by so many pixels, and the hand was at this place of the picture before that. */
  push(right: number, down: number, x: number, y: number): void
  /** So many times as near, and the place in the picture that stays where it is. */
  nearer(factor: number, x: number, y: number): void
  /** Takes into the hand what is drawn there. False when there is nothing. A finger that was `held` there may take what is smaller. */
  take(at: { x: number; y: number }, how: { finger: boolean; held: boolean }): boolean
  /** It is pulled by so many pixels. `letGo` ends that as well. */
  pull(right: number, down: number): void
  /** Lets go of it where it was taken: it was not meant to be pulled. */
  putBack(): void
  /** A mouse is over this place, or over none. */
  point(at: { x: number; y: number } | null, element: Element | null): void
  /** `twice`: soon after another press at the same place. */
  press(at: { x: number; y: number }, how: { finger: boolean; mod: boolean; twice: boolean; element: Element | null }): void
  turnBy(yaw: number, pitch: number): void
  /** With a key: the next one, or the one before. */
  step(by: 1 | -1): void
  /** The folder of the chosen note, or the next folder. */
  folder(): void
  open(mod: boolean): void
  whole(): void
  /** The chosen folder goes by so many pixels, or back to its own place. False when none is chosen. */
  nudge(right: number, down: number): boolean
  nudgeBack(): boolean
}

/** What a hand does once it moved: until then it may be only a press. It is over before the last finger is gone when what was pulled was let go. */
type Doing = 'nothing' | 'turns' | 'shifts' | 'pulls' | 'is over'

interface Finger {
  x: number
  y: number
}

/**
 * Hears what is done on `stage`. What it gives back ends that. Times are those
 * of the hand, as the events have them: a page that is busy hears of them late,
 * and a quick press would look like a long one.
 */
export function giveHands(stage: HTMLElement, work: HandsWork): () => void {
  const fingers = new Map<number, Finger>()
  let doing: Doing = 'nothing'
  /** The first finger, where and when it came, and how far it went on its way. */
  let first = 0
  let from: Finger = { x: 0, y: 0 }
  let began = 0
  let moved = 0
  let lastMove = 0
  /** It shifts and presses nothing: the right button, or Shift. */
  let shifts = false
  let wasTwo = false
  let pressedOn: Element | null = null
  let holding = 0
  let before: { at: Finger; when: number } | null = null

  /** Where in the picture: from its left upper corner. */
  const placeOf = (event: { clientX: number; clientY: number }): Finger => {
    const box = stage.getBoundingClientRect()
    return { x: event.clientX - box.left, y: event.clientY - box.top }
  }
  /** The same, but never beside the picture: nothing is pulled to where one no longer sees it. */
  const inside = ({ x, y }: Finger): Finger => {
    const { width, height } = stage.getBoundingClientRect()
    return { x: Math.max(0, Math.min(width, x)), y: Math.max(0, Math.min(height, y)) }
  }
  const middle = (): Finger => {
    const box = stage.getBoundingClientRect()
    return { x: box.width / 2, y: box.height / 2 }
  }

  const down = (event: PointerEvent): void => {
    if (event.pointerType === 'mouse' && event.button !== 0 && event.button !== 2) return
    const at = placeOf(event)
    clearTimeout(holding)
    if (fingers.size === 0) {
      first = event.pointerId
      from = at
      began = event.timeStamp
      moved = 0
      doing = 'nothing'
      shifts = event.button === 2 || event.shiftKey
      wasTwo = false
      pressedOn = event.target as Element | null
      work.hold()
      const finger = event.pointerType === 'touch'
      if (finger && !shifts) {
        holding = window.setTimeout(() => {
          if (doing === 'nothing' && work.take(from, { finger, held: true })) doing = 'pulls'
        }, HELD)
      }
    } else {
      // Of two fingers one is always the first, and it may have moved a little already.
      if (doing === 'pulls' && moved < SLIPS) work.putBack()
      if (doing !== 'pulls' || moved < SLIPS) {
        doing = 'shifts'
        wasTwo = true
      }
    }
    fingers.set(event.pointerId, at)
    lastMove = event.timeStamp
    // A mouse that leaves the picture while it turns goes on turning it.
    stage.setPointerCapture?.(event.pointerId)
    stage.focus({ preventScroll: true })
  }

  const move = (event: PointerEvent): void => {
    const at = placeOf(event)
    const was = fingers.get(event.pointerId)
    if (!was) {
      if (event.pointerType !== 'touch') work.point(at, event.target as Element | null)
      return
    }
    const right = at.x - was.x
    const under = at.y - was.y
    if ((right === 0 && under === 0) || doing === 'is over') return
    if (doing === 'pulls') {
      // Another finger beside the one that pulls does nothing.
      if (event.pointerId !== first) return
      moved += Math.hypot(right, under)
      fingers.set(event.pointerId, at)
      const [a, b] = [inside(was), inside(at)]
      return work.pull(b.x - a.x, b.y - a.y)
    }
    moved += Math.hypot(right, under)
    const seconds = Math.max(0.001, (event.timeStamp - lastMove) / 1000)
    lastMove = event.timeStamp
    if (fingers.size > 1) return pinch(event.pointerId, was, at)
    fingers.set(event.pointerId, at)
    // A finger that shakes a little while it presses does not turn it.
    if (moved <= PRESS_STAYS) return
    if (doing === 'nothing') {
      clearTimeout(holding)
      doing = shifts ? 'shifts' : work.take(from, { finger: event.pointerType === 'touch', held: false }) ? 'pulls' : 'turns'
      // It is under the hand again, however far that went until it was clear what it does.
      if (doing === 'pulls') {
        const to = inside(at)
        return work.pull(to.x - from.x, to.y - from.y)
      }
    }
    if (doing === 'shifts' || event.shiftKey) {
      const { x, y } = middle()
      work.push(right, under, was.x - x, was.y - y)
      // It does not swing on: that would turn it.
      lastMove = -Infinity
    } else work.turn(right, under, seconds)
  }

  /** Two fingers: how far apart they are, and where the middle between them goes. */
  const pinch = (id: number, was: Finger, at: Finger): void => {
    const [one, two] = [...fingers.values()] as [Finger, Finger]
    const apart = Math.hypot(one.x - two.x, one.y - two.y)
    fingers.set(id, at)
    const [a, b] = [...fingers.values()] as [Finger, Finger]
    if (was !== one && was !== two) return
    const { x, y } = middle()
    work.push((a.x + b.x - one.x - two.x) / 2, (a.y + b.y - one.y - two.y) / 2, (one.x + two.x) / 2 - x, (one.y + two.y) / 2 - y)
    if (apart > 8) work.nearer(Math.hypot(a.x - b.x, a.y - b.y) / apart, (a.x + b.x) / 2 - x, (a.y + b.y) / 2 - y)
  }

  const up = (event: PointerEvent): void => {
    if (!fingers.delete(event.pointerId)) return
    const pulled = doing === 'pulls' && event.pointerId === first
    // The browser took the finger away, or it only shook a little while it pressed: nobody moved anything.
    if (pulled && (event.type === 'pointercancel' || (moved > 0 && moved <= PRESS_STAYS))) work.putBack()
    if (fingers.size > 0) {
      if (pulled) {
        doing = 'is over'
        work.letGo(Infinity)
      }
      // The finger that stays turns it, once one of two is gone.
      if (wasTwo && doing === 'shifts') doing = 'turns'
      return
    }
    clearTimeout(holding)
    work.letGo(wasTwo || doing !== 'turns' ? Infinity : (event.timeStamp - lastMove) / 1000)
    doing = 'nothing'
    // Until the mouse moves again nobody else says where it is.
    if (event.pointerType !== 'touch') {
      const { x, y } = placeOf(event)
      const { width, height } = stage.getBoundingClientRect()
      if (x >= 0 && y >= 0 && x <= width && y <= height) work.point({ x, y }, document.elementFromPoint?.(event.clientX, event.clientY) ?? null)
      else work.point(null, null)
    }
    if (event.type !== 'pointerup' || wasTwo || shifts || moved > PRESS_STAYS || event.timeStamp - began > PRESS_LASTS) return
    const at = placeOf(event)
    const finger = event.pointerType === 'touch'
    const twice = before !== null && event.timeStamp - before.when < TWICE && Math.hypot(at.x - before.at.x, at.y - before.at.y) < (finger ? TWICE_NEAR_FINGER : TWICE_NEAR)
    // A third press is the first of the next two.
    before = twice ? null : { at, when: event.timeStamp }
    work.press(at, { finger, mod: event.ctrlKey || event.metaKey, twice, element: pressedOn })
  }

  const leave = (event: PointerEvent): void => {
    if (event.pointerType !== 'touch' && fingers.size === 0) work.point(null, null)
  }

  const wheel = (event: WheelEvent): void => {
    event.preventDefault()
    // What is in the hand would stay behind.
    if (doing === 'pulls') return
    const { x, y } = placeOf(event)
    const of = middle()
    // Lines or pages instead of pixels, as some mice say it. A pinch on a touchpad comes as small steps with Ctrl.
    const far = event.deltaY * (event.deltaMode === 1 ? 32 : event.deltaMode === 2 ? 400 : 1)
    work.nearer(Math.exp(-Math.max(-240, Math.min(240, far)) * (event.ctrlKey ? 0.01 : 0.0016)), x - of.x, y - of.y)
  }

  const key = (event: KeyboardEvent): void => {
    if (event.isComposing) return
    const mod = event.ctrlKey || event.metaKey
    if (event.key === 'Escape' && doing === 'pulls') {
      doing = 'is over'
      // Nor was it a press.
      moved = Infinity
      work.putBack()
      return heard(event)
    }
    if (event.altKey) {
      // Else they are the browser's own: the page before, and the one after.
      if (!mod && moves(event)) heard(event)
      return
    }
    if (mod && event.key !== 'Enter') return
    const by = event.shiftKey ? KEY_TURNS_FAR : KEY_TURNS
    const does: Record<string, () => void> = {
      // The way one looks from, so that the picture goes where the arrow shows.
      ArrowLeft: () => work.turnBy(by, 0),
      ArrowRight: () => work.turnBy(-by, 0),
      ArrowUp: () => work.turnBy(0, -by),
      ArrowDown: () => work.turnBy(0, by),
      '+': () => work.nearer(KEY_NEARER, 0, 0),
      '=': () => work.nearer(KEY_NEARER, 0, 0),
      '-': () => work.nearer(1 / KEY_NEARER, 0, 0),
      '0': () => work.whole(),
      n: () => work.step(1),
      p: () => work.step(-1),
      f: () => work.folder(),
      Enter: () => work.open(mod),
    }
    // With Caps Lock on an n is an N.
    const doIt = does[event.key.length === 1 ? event.key.toLowerCase() : event.key]
    if (!doIt) return
    heard(event)
    doIt()
  }
  const heard = (event: Event): void => {
    event.preventDefault()
    event.stopPropagation()
  }
  /** With Alt a chosen folder is moved. A Mac writes another sign with it, so what counts is the key itself. */
  const moves = ({ key, code, shiftKey }: KeyboardEvent): boolean => {
    const far = shiftKey ? KEY_MOVES_FAR : KEY_MOVES
    if (key === 'ArrowLeft') return work.nudge(-far, 0)
    if (key === 'ArrowRight') return work.nudge(far, 0)
    if (key === 'ArrowUp') return work.nudge(0, -far)
    if (key === 'ArrowDown') return work.nudge(0, far)
    return (key === '0' || code === 'Digit0' || code === 'Numpad0') && work.nudgeBack()
  }

  // The right button shifts the picture, and a long press takes hold: neither opens the menu of the browser.
  const menu = (event: Event): void => event.preventDefault()

  const all: [string, (event: never) => void, AddEventListenerOptions?][] = [
    ['pointerdown', down],
    ['pointermove', move],
    ['pointerup', up],
    ['pointercancel', up],
    ['lostpointercapture', up],
    ['pointerleave', leave],
    ['wheel', wheel, { passive: false }],
    ['keydown', key],
    ['contextmenu', menu],
  ]
  for (const [name, does, how] of all) stage.addEventListener(name, does as EventListener, how)
  return () => {
    for (const [name, does] of all) stage.removeEventListener(name, does as EventListener)
    clearTimeout(holding)
    fingers.clear()
  }
}
