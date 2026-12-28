/**
 * SpaceLink — fingers, mouse, wheel and keys on the brain, as what they mean.
 */

/** A finger or a mouse that moved less than this has pressed, and not turned. */
const PRESS_STAYS = 6
const PRESS_LASTS = 600
/** One press of a key turns by so much, with Shift by more. */
const KEY_TURNS = 0.14
const KEY_TURNS_FAR = 0.4
const KEY_NEARER = 1.25

export interface HandsWork {
  /** It is taken hold of, and let go again so many seconds after it was last moved. */
  hold(): void
  letGo(sinceMoved: number): void
  /** Pixels to the right and down, within so many seconds. */
  turn(right: number, down: number, seconds: number): void
  /** Two fingers push it along, and the place between them before that. */
  push(right: number, down: number, x: number, y: number): void
  /** So many times as near, and the place in the picture that stays where it is. */
  nearer(factor: number, x: number, y: number): void
  /** A mouse is over this place, or over none. */
  point(at: { x: number; y: number } | null, element: Element | null): void
  press(at: { x: number; y: number }, how: { finger: boolean; mod: boolean; element: Element | null }): void
  turnBy(yaw: number, pitch: number): void
  /** With a key: the next one, or the one before. */
  step(by: 1 | -1): void
  open(mod: boolean): void
  whole(): void
}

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
  let began = 0
  let moved = 0
  let lastMove = 0
  let wasTwo = false
  let pressedOn: Element | null = null

  /** Where in the picture: from its left upper corner. */
  const placeOf = (event: { clientX: number; clientY: number }): Finger => {
    const box = stage.getBoundingClientRect()
    return { x: event.clientX - box.left, y: event.clientY - box.top }
  }
  const middle = (): Finger => {
    const box = stage.getBoundingClientRect()
    return { x: box.width / 2, y: box.height / 2 }
  }

  const down = (event: PointerEvent): void => {
    if (event.pointerType === 'mouse' && event.button !== 0) return
    const at = placeOf(event)
    if (fingers.size === 0) {
      began = event.timeStamp
      moved = 0
      wasTwo = false
      pressedOn = event.target as Element | null
      work.hold()
    } else wasTwo = true
    fingers.set(event.pointerId, at)
    lastMove = event.timeStamp
    // A mouse that leaves the picture while it turns goes on turning it.
    stage.setPointerCapture?.(event.pointerId)
    stage.focus({ preventScroll: true })
    stage.dataset.held = ''
  }

  const move = (event: PointerEvent): void => {
    const at = placeOf(event)
    const before = fingers.get(event.pointerId)
    if (!before) {
      if (event.pointerType !== 'touch') work.point(at, event.target as Element | null)
      return
    }
    const right = at.x - before.x
    const under = at.y - before.y
    if (right === 0 && under === 0) return
    moved += Math.hypot(right, under)
    const seconds = Math.max(0.001, (event.timeStamp - lastMove) / 1000)
    lastMove = event.timeStamp
    if (fingers.size === 1) {
      fingers.set(event.pointerId, at)
      // A finger that shakes a little while it presses does not turn it.
      if (moved > PRESS_STAYS) work.turn(right, under, seconds)
      return
    }
    // Two fingers: how far apart they are, and where the middle between them goes.
    const [one, two] = [...fingers.values()] as [Finger, Finger]
    const apart = Math.hypot(one.x - two.x, one.y - two.y)
    fingers.set(event.pointerId, at)
    const [a, b] = [...fingers.values()] as [Finger, Finger]
    if (before !== one && before !== two) return
    const { x, y } = middle()
    work.push((a.x + b.x - one.x - two.x) / 2, (a.y + b.y - one.y - two.y) / 2, (one.x + two.x) / 2 - x, (one.y + two.y) / 2 - y)
    if (apart > 8) work.nearer(Math.hypot(a.x - b.x, a.y - b.y) / apart, (a.x + b.x) / 2 - x, (a.y + b.y) / 2 - y)
  }

  const up = (event: PointerEvent): void => {
    if (!fingers.delete(event.pointerId)) return
    if (fingers.size > 0) return
    delete stage.dataset.held
    work.letGo(wasTwo ? Infinity : (event.timeStamp - lastMove) / 1000)
    if (event.type !== 'pointerup' || wasTwo || moved > PRESS_STAYS || event.timeStamp - began > PRESS_LASTS) return
    work.press(placeOf(event), { finger: event.pointerType === 'touch', mod: event.ctrlKey || event.metaKey, element: pressedOn })
  }

  const leave = (event: PointerEvent): void => {
    if (event.pointerType !== 'touch' && fingers.size === 0) work.point(null, null)
  }

  const wheel = (event: WheelEvent): void => {
    event.preventDefault()
    const { x, y } = placeOf(event)
    const of = middle()
    // Lines or pages instead of pixels, as some mice say it. A pinch on a touchpad comes as small steps with Ctrl.
    const far = event.deltaY * (event.deltaMode === 1 ? 32 : event.deltaMode === 2 ? 400 : 1)
    work.nearer(Math.exp(-Math.max(-240, Math.min(240, far)) * (event.ctrlKey ? 0.01 : 0.0016)), x - of.x, y - of.y)
  }

  const key = (event: KeyboardEvent): void => {
    if (event.altKey || event.isComposing) return
    const mod = event.ctrlKey || event.metaKey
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
      Enter: () => work.open(mod),
    }
    // With Caps Lock on an n is an N.
    const doIt = does[event.key.length === 1 ? event.key.toLowerCase() : event.key]
    if (!doIt) return
    event.preventDefault()
    event.stopPropagation()
    doIt()
  }

  // A second finger, or a long press, must not open the browser's own menu or select text.
  const menu = (event: Event): void => {
    if (fingers.size > 0) event.preventDefault()
  }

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
    fingers.clear()
  }
}
