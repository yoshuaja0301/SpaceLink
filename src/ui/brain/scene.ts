/**
 * SpaceLink — the moving picture of the brain. No React and no store in here:
 * it is given facts, and tells what was pressed.
 */
import { toneOf } from '../../core/brain/colours'
import type { Look } from '../../core/brain/colours'
import type { Happening, Who } from '../../core/brain/lights'
import type { Brain } from '../../core/brain/places'
import type { Shape } from '../../core/brain/shape'
import { nameOf } from '../../core/brain/words'
import type { NotePath } from '../../types'
import type { FlatPicture } from './flatPicture'
import { GlPicture } from './glPicture'
import { giveHands } from './hands'
import { Lit, lively, rgb } from './lit'
import { restsFor, startLoop } from './loop'
import { Names } from './names'
import type { Box } from './names'
import { Strokes } from './picture'
import type { Colour, Frame, Paint, Picture } from './picture'
import { skinOf } from './skin'
import { Camera, ease, mix, project } from './view'
import type { Aim, Eye } from './view'

/** A connected server, as a brain beside this one. */
export interface Neighbour {
  id: string
  name: string
  state: 'on' | 'away'
}

export interface Scene {
  /** Another one glides into place, and waits while a finger is on the picture. */
  setBrain(brain: Brain): void
  setLook(look: Look): void
  /** Nothing moves by itself, and what happens is a steady light. */
  setStill(still: boolean): void
  /** Whether it turns by itself when nobody touches it. */
  setTurn(turns: boolean): void

  /** Only for what `happeningsOf` gave. For a note that is not in the brain yet it waits for the next `setBrain`. */
  happen(one: Happening): void
  /** Says who made a suggestion that `happen` was given without a name. It is not lit again. */
  named(note: NotePath, who: Who): void
  /** The rings that stay, all of them: what waits for the reader, and who is at which task. */
  hold(rings: readonly { note: NotePath; why: 'suggested' | 'took'; who: Who | null }[]): void
  /** The notes an answer rests on, with their numbers. */
  sources(notes: readonly { path: NotePath; number: number }[]): void
  /** Who is at work, and where. */
  people(points: readonly { who: Who; label: string; note: NotePath }[]): void
  neighbours(list: readonly Neighbour[]): void

  /** Lights the notes that were searched for. None: the search is over. */
  find(paths: readonly NotePath[]): void
  choose(path: NotePath | null): void
  turnTo(path: NotePath): void
  /** The whole brain again, as at the beginning. */
  whole(): void
  /** From where one looks, for the next picture that takes the place of this one. */
  aim(): Aim
  /** Where a note is on the screen, in pixels from the corner of `root`. Null when it is behind or not there. */
  where(path: NotePath): { x: number; y: number } | null

  /** A note was pressed or reached with a key. Null: nothing is chosen any more. */
  onChoose: (path: NotePath | null, open: 'no' | 'here' | 'new') => void
  /** The name of the folders that share a region was pressed. */
  onOthers: () => void
  /** Ends it and takes away all it put into `root`. */
  stop(): void
}

/** What a test or a page of one's own can take instead of the usual. */
export interface Means {
  now?(): number
  /** A picture for this canvas, that calls `more` when it can draw more than before. Throws where that is not possible. */
  picture?(canvas: HTMLCanvasElement, shape: Shape, kind: Picture['kind'], more?: () => void): Picture
  /** From where one looks at the beginning. */
  aim?: Aim | null
  /** Asks for no graphics card. */
  flat?: boolean
  /** Stays with the graphics card, however slow it is. */
  patient?: boolean
  /** Milliseconds of work for each frame. */
  measured?(milliseconds: number, kind: Picture['kind']): void
}

/** Points of the screen a picture has at most, so that a large and dense screen does not empty the battery. */
const MOST_POINTS = 4_600_000
const MOST_DENSE = 2
/** Milliseconds until a card that was taken away is not waited for any longer. */
const WAITS_FOR_CARD = 5000
/** A frame that takes so long will not become quick by drawing a little less. */
const HOPELESS = 150
/** How near one comes to a note, and to a folder. */
const NEAR_NOTE = 2.1
const NEAR_FOLDER = 1.9
/** How far the arms of a neuron reach, in halves of its body. */
const ARMS = 6

/** With fewer notes than this the first look goes to one of them, or it may be that all stand on the other side. */
const FEW = 12

/** The region many small folders share. */
const OTHER_FOLDERS = 'Other folders'

/** How much stronger the colours of the regions are on the skin than beside their names. */
const LIVELY: Record<Look, number> = { dark: 1.55, light: 1.85 }

const SKY: Record<Look, string> = {
  dark: 'radial-gradient(ellipse 62% 66% at 50% 45%, #1d1931, #121019 62%, #0b0a0f)',
  light: 'radial-gradient(ellipse 62% 66% at 50% 45%, #ffffff, #f1eef8 62%, #e7e3f1)',
}
const BASE: Record<Look, Colour> = { dark: [0.52, 0.49, 0.8], light: [0.7, 0.66, 0.86] }
const RIM: Record<Look, Colour> = { dark: [0.72, 0.67, 1], light: [0.46, 0.4, 0.72] }

interface Battery extends EventTarget {
  charging: boolean
  level: number
}

/** What draws without a card. Most screens never need it. */
let Flat: typeof FlatPicture | null = null
export async function fetchFlat(): Promise<void> {
  Flat ??= (await import('./flatPicture')).FlatPicture
}

const make = (canvas: HTMLCanvasElement, shape: Shape, kind: Picture['kind'], more?: () => void): Picture => {
  if (kind === 'flat') {
    if (!Flat) throw new Error('not fetched yet')
    return new Flat(canvas, shape)
  }
  const picture = new GlPicture(canvas, shape, more)
  if (!picture.madeUp) return picture
  picture.stop()
  throw new Error('no graphics card')
}

/** The same as `startScene`. Only who has no graphics card waits until what draws without one was fetched. */
export async function openScene(root: HTMLElement, shape: Shape, aim: Aim | null = null): Promise<Scene | null> {
  const scene = startScene(root, shape, { aim })
  if (scene || Flat) return scene
  await fetchFlat()
  return startScene(root, shape, { aim, flat: true })
}

/**
 * Puts the picture into `root` and hears its keys: arrows, `+`, `-`, `0`, `n`,
 * `p` and Enter. All others go on to whoever is outside. Null where nothing can
 * be drawn: then the list takes its place.
 */
export function startScene(root: HTMLElement, shape: Shape, means: Means = {}): Scene | null {
  const now = means.now ?? (() => performance.now())
  const newPicture = means.picture ?? make

  /* ---- what stands in `root` ---- */

  const stage = document.createElement('div')
  stage.className = 'brain-stage'
  stage.tabIndex = 0
  stage.setAttribute('role', 'application')
  Object.assign(stage.style, {
    position: 'absolute',
    inset: '0',
    overflow: 'hidden',
    touchAction: 'none',
    userSelect: 'none',
    webkitUserSelect: 'none',
    cursor: 'grab',
  })
  const names = new Names(shape)

  const newCanvas = (): HTMLCanvasElement => {
    const canvas = document.createElement('canvas')
    canvas.setAttribute('aria-hidden', 'true')
    // The accent of the theme is read here: a colour of the page's style, worked out by the browser.
    Object.assign(canvas.style, { position: 'absolute', inset: '0', width: '100%', height: '100%', display: 'block', color: 'var(--accent-text)' })
    return canvas
  }

  let canvas = newCanvas()
  let picture: Picture
  /** A canvas whose card was taken away, and may come back. */
  let lost: { canvas: HTMLCanvasElement; timer: number } | null = null
  let losses = 0

  const cardLost = (event: Event): void => {
    event.preventDefault()
    if (event.target !== canvas) return
    losses++
    // What is flat takes its place at once, so that there is always something to see.
    const gone = canvas
    lost = { canvas: gone, timer: window.setTimeout(forget, WAITS_FOR_CARD) }
    if (becomeFlat()) return
    // It was taken away before the other was fetched.
    void fetchFlat().then(() => {
      if (!ended && canvas === gone && !becomeFlat()) forget()
    }, forget)
  }
  const cardBack = (event: Event): void => {
    if (!lost || event.target !== lost.canvas) return
    const { canvas: back } = lost
    clearTimeout(lost.timer)
    lost = null
    // A card that is taken away again and again is left alone.
    if (losses > 3) return deaf(back)
    try {
      const again = newPicture(back, shape, 'card', more)
      change(back, again)
    } catch {
      deaf(back)
    }
  }
  const more = (): void => {
    if (!ended) loop.wake()
  }
  const listen = (to: HTMLCanvasElement): void => {
    to.addEventListener('webglcontextlost', cardLost)
    to.addEventListener('webglcontextrestored', cardBack)
  }
  const deaf = (to: HTMLCanvasElement): void => {
    to.removeEventListener('webglcontextlost', cardLost)
    to.removeEventListener('webglcontextrestored', cardBack)
  }
  const forget = (): void => {
    if (!lost) return
    clearTimeout(lost.timer)
    deaf(lost.canvas)
    lost = null
  }

  try {
    if (means.flat) throw new Error('none is asked for')
    picture = newPicture(canvas, shape, 'card', more)
    listen(canvas)
  } catch (error) {
    // A canvas that was asked for one kind of drawing never gives the other.
    canvas = newCanvas()
    try {
      picture = newPicture(canvas, shape, 'flat')
    } catch {
      return null
    }
    console.info(`The brain is drawn without a graphics card: ${error instanceof Error ? error.message : String(error)}`)
  }

  if (getComputedStyle(root).position === 'static') root.style.position = 'relative'
  stage.append(canvas, names.layer)
  root.append(stage)

  /* ---- what is known ---- */

  const camera = new Camera()
  Object.assign(camera, means.aim)
  const lit = new Lit()
  const strokes = new Strokes()
  let look: Look = 'dark'
  let still = false
  let turns = true
  let paint: Paint = { light: false, base: BASE.dark, rim: RIM.dark, accent: [0.6, 0.55, 1], regions: [] }
  /** The skin, before and after: it changes with the notes that glide. */
  let skin: { from: Uint8Array | null; to: Uint8Array; now: Uint8Array } | null = null
  /** Of the brain before. */
  let size = { grow: 1, folded: 1, little: [0, 0, 0] as readonly number[] }
  let waiting: Brain | null = null
  let grownFrom = Infinity
  let order: number[] | null = null
  let mouse: { x: number; y: number; element: Element | null } | null = null
  let quietSince = now()
  let clock = now()
  let saves = false
  /** 0: all of it is drawn. */
  let step = 0
  let width = 0
  let height = 0
  let dense = 1
  let strong = false
  let walls: Box[] = []
  let wallsAt = -Infinity
  /** What the brain has made room for. */
  let roomFor = ''
  let hasRoom = false
  let lookAgain = 0
  /** A key that was pressed before there was a note to go to. */
  let early = 0
  let ended = false

  /** The lights live by the clock and not by frames: nobody looks for an hour, and they are out. */
  const catchUp = (): void => {
    const at = now()
    lit.advance(Math.max(0, at - clock) / 1000)
    clock = at
  }
  const wake = (): void => {
    quietSince = now()
    loop.wake()
  }

  /* ---- the picture, and what stands in for it ---- */

  function change(to: HTMLCanvasElement, next: Picture): void {
    const before = canvas
    picture.stop()
    canvas = to
    picture = next
    fill()
    fit()
    draw()
    before.replaceWith(canvas)
    stage.dataset.picture = picture.kind
    loop.forgive()
    wake()
  }
  function becomeFlat(): boolean {
    const next = newCanvas()
    try {
      const flat = newPicture(next, shape, 'flat')
      if (!lost) deaf(canvas)
      step = saves ? 1 : 0
      change(next, flat)
      return true
    } catch {
      return false
    }
  }
  /** Gives the picture all there is to know. */
  function fill(): void {
    picture.ease(Math.min(step, 2))
    if (skin) picture.setSkin(skin.now)
    if (lit.neurons) picture.setNeurons(lit.neurons)
  }

  function slow(milliseconds: number): void {
    if (means.patient || ended) return
    if (picture.kind === 'card' && (step === 3 || milliseconds > HOPELESS)) {
      if (becomeFlat()) return
    }
    if (step === 3) return
    step++
    picture.ease(Math.min(step, 2))
    if (step === 3) fit()
  }

  /** The canvas gets as many points as the screen has there, within reason. What is flat has fewer by itself while it moves, and stands still with all of them. */
  function fit(exact?: { width: number; height: number }): void {
    const screen = window.devicePixelRatio || 1
    dense = Math.min(screen, MOST_DENSE, Math.sqrt(MOST_POINTS / Math.max(1, width * height))) * (step === 3 && picture.kind === 'card' ? 0.66 : 1)
    const about = { width: Math.round(width * dense), height: Math.round(height * dense) }
    // What the browser counted is right to the point, unless it counted something else: some give plain pixels.
    const whole = exact && Math.abs(exact.width - about.width) < 2 && Math.abs(exact.height - about.height) < 2 ? exact : about
    if (canvas.width !== whole.width) canvas.width = whole.width
    if (canvas.height !== whole.height) canvas.height = whole.height
    camera.fit(width, height)
  }

  /* ---- colours ---- */

  function recolour(): void {
    const light = look === 'light'
    paint = {
      light,
      base: BASE[look],
      rim: RIM[look],
      accent: accentOf(canvas, light),
      regions: lit.brain?.regions.map(({ tone }) => lively(rgb(toneOf(tone, look)), LIVELY[look])) ?? [],
    }
    stage.style.background = SKY[look]
    stage.dataset.look = look
  }
  function tint(glides: boolean): void {
    if (!lit.brain) return
    const to = skinOf(shape, lit.brain.skin, paint.regions, paint.base)
    const from = glides && skin ? skin.now.slice() : null
    skin = { from, to, now: from ? from.slice() : to }
    picture.setSkin(skin.now)
  }

  /* ---- one frame ---- */

  function draw(): void {
    const { brain, neurons, glide, time } = lit
    if (width < 2 || height < 2) return
    const begun = performance.now()
    if (skin?.from) {
      if (glide === 1) skin = { from: null, to: skin.to, now: skin.to }
      else for (let i = 0; i < skin.now.length; i++) skin.now[i] = mix(skin.from![i]!, skin.to[i]!, glide)
      picture.setSkin(skin.now)
    }
    covered()
    const breath = still ? 0 : Math.sin(time * 1.02)
    const grow = mix(size.grow, brain?.grow ?? 0.8, glide) * (1 + 0.004 * breath)
    const eye = camera.look(canvas.height)
    strokes.clear()
    const frame: Frame = {
      width: canvas.width,
      height: canvas.height,
      dense,
      eye,
      paint,
      time,
      still,
      breath,
      grow,
      folded: mix(size.folded, brain?.folded ?? 0, glide),
      little: [0, 1, 2].map((j) => mix(size.little[j]!, brain?.little[j] ?? 0, glide)) as [number, number, number],
      glide,
      dim: lit.dim,
      grown: still ? 1 : ease(0.4, 2.2, time - grownFrom),
      strong,
      strokes,
    }
    lit.fill(frame, paint.accent, paint.regions)
    lit.hand(picture)
    picture.draw(frame)
    if (neurons && glide === 1) picture.settled()
    seen = { eye, grow }
    names.lay(lit, { width, height, dense, eye, zoom: camera.zoom, grow, look, still, seconds: Math.min(0.25, (clock - drawnAt) / 1000), walls })
    drawnAt = clock
    means.measured?.(performance.now() - begun, picture.kind)
  }
  let drawnAt = clock
  let seen: { eye: Eye; grow: number } | null = null

  function frame(seconds: number): number {
    catchUp()
    const quiet = (now() - quietSince) / 1000
    const slowly = quiet > (saves ? 20 : 90)
    camera.advance(Math.min(seconds, 0.3), { still, turns: turns && lit.hover < 0 && lit.chosen < 0, slowly })
    // What moved under the mouse is pointed at, too.
    if (mouse && !camera.held) point()
    draw()
    if (camera.held || camera.goes) return 0
    const next = lit.next() * 1000
    if (still) return next
    if (lit.time - grownFrom < 2.6) return 0
    return Math.min(next, restsFor(quiet, saves, picture.kind === 'flat'))
  }

  /** What stands over the picture: whatever is beside it in the page and lies on it. Looked for twice a second. */
  function covered(): void {
    if (clock - wallsAt < 500) return
    wallsAt = clock
    walls = []
    const stays: Box[] = []
    const box = stage.getBoundingClientRect()
    const look = (element: Element, deep: number): void => {
      const { left, top, width: w, height: h } = element.getBoundingClientRect()
      const x = left - box.left
      const y = top - box.top
      if (w < 2 || h < 2 || x > width || y > height || x + w < 0 || y + h < 0) return
      // What has no ground of its own only holds others.
      if (deep < 3 && element.childElementCount > 0 && /^(transparent|rgba\(.*, 0\))$/.test(getComputedStyle(element).backgroundColor)) {
        for (const child of element.children) look(child, deep + 1)
      } else if (w * h < width * height * 0.6) {
        walls.push({ x, y, w, h })
        // A menu is soon closed again, and so is help. That which came by itself is there until it was read.
        if (!element.closest('[role="dialog"]:not([data-stays]), [role="menu"]')) stays.push({ x, y, w, h })
      }
    }
    for (const other of root.parentElement?.children ?? []) if (other !== root) look(other, 0)
    for (const other of root.children) if (other !== stage) look(other, 0)
    makeRoom(stays)
  }
  /** The brain stands where the least of it is covered. */
  function makeRoom(stays: readonly Box[]): void {
    // What was just pressed is to stay under the finger, and what is held still does not move once it was seen.
    if (hasRoom && (lit.chosen >= 0 || camera.held || (still && lit.time - grownFrom > 2))) return
    const atOnce = still || !hasRoom
    hasRoom = lit.brain !== null
    const all = JSON.stringify([width, height, stays.map((wall) => Object.values(wall).map(Math.round))])
    if (all !== roomFor) camera.makeRoom(stays, atOnce)
    roomFor = all
  }

  /* ---- hands ---- */

  /** The neuron at this place, or -1. */
  function under(x: number, y: number, reach: number): number {
    if (!seen || !lit.neurons || !lit.brain) return -1
    const { eye, grow } = seen
    const at = [0, 0, 0]
    const to = [0, 0, 0]
    let best = -1
    let least = 1
    for (let i = 0; i < lit.brain.paths.length; i++) {
      lit.where(i, at)
      const [px, py, pz] = [at[0]! * grow, at[1]! * grow, at[2]! * grow]
      project(eye.matrix, px, py, pz, to)
      const far = Math.hypot(to[0]! * width - x, to[1]! * height - y)
      if (far > reach * 2.2) continue
      const { up } = lit.neurons
      const front = ((eye.at[0] - px) * up[i * 4]! + (eye.at[1] - py) * up[i * 4 + 1]! + (eye.at[2] - pz) * up[i * 4 + 2]!) / to[2]!
      if (front < -0.05) continue
      const large = (lit.neurons.at[i * 4 + 3]! * eye.scale) / to[2]! / dense
      const part = far / Math.max(reach, Math.min(reach * 2.2, large * 0.9))
      if (part < least) {
        least = part
        best = i
      }
    }
    return best
  }
  function point(): void {
    const name = Names.of(mouse?.element ?? null)
    const i = !mouse ? -1 : name.note !== undefined ? lit.placeOf(name.note) : name.region !== undefined ? -1 : under(mouse.x, mouse.y, 15)
    if (i === lit.hover) return
    lit.point(i)
    stage.style.cursor = i >= 0 ? 'pointer' : ''
  }
  const around = () => ({ width, height, dense, grow: lit.brain?.grow ?? 1, eye: camera.look(canvas.height) })

  /** How far that which lies `x`, `y` pixels from the middle of the picture stands before the middle of the brain. */
  function nearAt(x: number, y: number): number {
    const now = around()
    const deep = names.skinAt(x + width / 2, y + height / 2, now)
    return deep < Infinity ? now.eye.distance - deep : 0
  }

  /** Moves the camera to where one of these is seen well with its arms, and no farther than it has to. False when none can be seen from this side. */
  function lead(some: readonly number[]): boolean {
    const now = around()
    const { back, distance } = now.eye
    const [aside, below] = camera.beside
    const best = some
      .filter((i) => facing(i, back) > 0.5)
      .map((i) => {
        const { x, y, deep, body } = names.spot(lit, i, now)
        const right = x - width / 2 - aside
        const down = y - height / 2 - below
        // In the picture, and not in a corner, where something of the page lies over it.
        const room = (half: number, moved: number) => Math.max(half * 0.15, half - Math.abs(moved) - body * ARMS)
        const part = 1 - 1 / Math.max(1, Math.hypot(right / room(width * 0.48, aside), down / room(height * 0.42, below)))
        return { x, y, deep, right: right * part, down: down * part, far: Math.hypot(right, down) * part }
      })
      .sort((a, b) => a.far - b.far)
      .find(({ x, y, deep }) => !names.isHidden(x, y, deep, now))
    if (best) camera.push(-best.right, -best.down, distance - best.deep)
    return best !== undefined
  }
  /** Comes to what was found, or to any note. Where none of the few there are is on this side it turns to the first one on the way around. */
  function leadOn(): void {
    if (!lit.brain) return
    const all = lit.brain.paths.map((_, i) => i)
    if ((lit.searched && lead(all.filter((i) => lit.isFound(i)))) || lead(all)) return
    const { yaw, pitch } = camera
    const { back } = camera.look(canvas.height)
    for (const i of all.sort((a, b) => facing(b, back) - facing(a, back))) {
      camera.show(lit.neurons!.up.subarray(i * 4, i * 4 + 3))
      if (lead(all)) return
      Object.assign(camera, { yaw, pitch })
    }
  }
  /** How much a neuron is turned to the eye once it is in the middle. */
  function facing(i: number, back: readonly number[]): number {
    const { up } = lit.neurons!
    return up[i * 4]! * back[0]! + up[i * 4 + 1]! * back[1]! + up[i * 4 + 2]! * back[2]!
  }

  function face(i: number, zoom = NEAR_NOTE): void {
    const at = [0, 0, 0]
    lit.where(i, at)
    camera.face(at.map((one) => one * (lit.brain?.grow ?? 1)), lit.neurons!.up.subarray(i * 4, i * 4 + 3), Math.max(camera.zoom, zoom), still)
  }
  /** The most linked note is seen from the beginning. */
  function showOne({ paths, links, up }: Brain): void {
    if (paths.length === 0) return
    const has = new Uint32Array(paths.length)
    for (const end of links) has[end]!++
    const i = has.indexOf(Math.max(...has))
    camera.show(up.subarray(i * 4, i * 4 + 3))
  }
  function pick(i: number, open: 'no' | 'here' | 'new'): void {
    lit.choose(i)
    recolour()
    scene.onChoose(i < 0 ? null : lit.brain!.paths[i]!, open)
  }

  /** To the next note, or the one before. */
  function walk(by: number): void {
    if (!lit.brain) early = by
    if (!lit.brain || lit.brain.paths.length === 0) return
    order ??= orderOf(lit)
    const before = order.indexOf(lit.chosen)
    const next = before < 0 ? (by > 0 ? 0 : order.length - 1) : (before + by + order.length) % order.length
    pick(order[next]!, 'no')
    face(order[next]!)
    wake()
  }

  const handsOff = giveHands(stage, {
    hold() {
      camera.held = true
      lit.point(-1)
      stage.style.cursor = 'grabbing'
      wake()
    },
    letGo(sinceMoved) {
      camera.letGo(sinceMoved)
      stage.style.cursor = ''
      if (waiting) scene.setBrain(waiting)
      wake()
    },
    turn(right, down, seconds) {
      camera.turn(right, down, seconds)
      wake()
    },
    push(right, down, x, y) {
      camera.push(right, down, nearAt(x, y))
      wake()
    },
    nearer(factor, x, y) {
      camera.nearer(factor, x, y, nearAt(x, y), leadOn)
      wake()
    },
    point(at, element) {
      mouse = at && { ...at, element }
      const before = lit.hover
      point()
      if (lit.hover !== before) wake()
    },
    press({ x, y }, { finger, mod, element }) {
      const name = Names.of(element)
      if (name.region !== undefined) {
        const region = lit.brain?.regions[name.region]
        if (!region) return
        if (region.name === OTHER_FOLDERS && region.folder === null) return scene.onOthers()
        // Its middle can be bare skin. One wants to see its notes.
        const { mark } = names.halfOf(region)
        const { at, region: of } = lit.brain!
        const far = (i: number) => (of[i] === name.region ? Math.hypot(...mark.map((one, j) => one - at[i * 4 + j]!)) : Infinity)
        face(of.reduce((best, _, i) => (far(i) < far(best) ? i : best), 0), NEAR_FOLDER)
        return wake()
      }
      const i = name.note !== undefined ? lit.placeOf(name.note) : under(x, y, finger ? 26 : 15)
      if (i < 0) {
        if (lit.chosen >= 0) pick(-1, 'no')
      } else pick(i, mod ? 'new' : i === lit.chosen ? 'here' : 'no')
      wake()
    },
    turnBy(yaw, pitch) {
      camera.turnBy(yaw, pitch, still)
      wake()
    },
    step: walk,
    open(mod) {
      if (lit.chosen >= 0) scene.onChoose(lit.brain!.paths[lit.chosen]!, mod ? 'new' : 'here')
    },
    whole: () => scene.whole(),
  })

  /* ---- the page around it ---- */

  const loop = startLoop(stage, { frame, slow }, now)

  function sized(w: number, h: number, exact?: { width: number; height: number }): void {
    if (w === width && h === height && !exact) return
    width = w
    height = h
    wallsAt = -Infinity
    hasRoom = false
    fit(exact)
    // In the same moment: an empty canvas would be a flash.
    if (loop.seen) draw()
    wake()
  }
  const box = stage.getBoundingClientRect()
  sized(box.width, box.height)
  const sizes =
    typeof ResizeObserver === 'undefined'
      ? null
      : new ResizeObserver(([entry]) => {
          const points = entry!.devicePixelContentBoxSize?.[0]
          sized(entry!.contentRect.width, entry!.contentRect.height, points && { width: points.inlineSize, height: points.blockSize })
        })
  try {
    sizes?.observe(stage, { box: 'device-pixel-content-box' })
  } catch {
    // Not every browser counts the points of the screen.
    sizes?.observe(stage)
  }

  const contrast = window.matchMedia?.('(prefers-contrast: more)')
  const contrastNow = (): void => {
    strong = contrast?.matches ?? false
    names.strengthen(strong)
    loop.wake()
  }
  contrast?.addEventListener('change', contrastNow)
  contrastNow()

  let battery: Battery | null = null
  const batteryNow = (): void => {
    const low = battery !== null && !battery.charging && battery.level < 0.2
    if (low && !saves) {
      step = Math.max(step, 2)
      picture.ease(step)
    }
    saves = low
  }
  void (navigator as { getBattery?(): Promise<Battery> }).getBattery?.().then(
    (one) => {
      if (ended) return
      battery = one
      for (const change of ['levelchange', 'chargingchange']) one.addEventListener(change, batteryNow)
      batteryNow()
    },
    () => {},
  )

  /* ---- what one can ask of it ---- */

  const scene: Scene = {
    setBrain(brain) {
      if (camera.held) {
        waiting = brain
        return
      }
      waiting = null
      catchUp()
      const chosen = lit.chosen
      const before = lit.brain
      if (before) {
        const part = lit.glide
        size = {
          grow: mix(size.grow, before.grow, part),
          folded: mix(size.folded, before.folded, part),
          little: before.little.map((one, j) => mix(size.little[j]!, one, part)),
        }
      } else {
        if (!means.aim && brain.paths.length < FEW) showOne(brain)
        size = brain
        grownFrom = lit.time
        // Its first picture makes room at once. What stands over it often comes a moment later, and held still nothing is drawn by then.
        wallsAt = -Infinity
        lookAgain = window.setTimeout(() => {
          if (!still) return
          const before = roomFor
          catchUp()
          wallsAt = -Infinity
          covered()
          if (roomFor !== before) loop.wake()
        }, 1000)
      }
      const neurons = lit.setBrain(brain)
      camera.many = brain.paths.length
      order = null
      recolour()
      tint(before !== null && !still)
      picture.setNeurons(neurons)
      stage.setAttribute('aria-label', nameOf(brain))
      loop.forgive()
      loop.wake()
      if (chosen >= 0 && lit.chosen < 0) scene.onChoose(null, 'no')
      if (early !== 0) walk(early)
      early = 0
    },
    setLook(next) {
      look = next
      catchUp()
      lit.setLook(next)
      recolour()
      tint(false)
      loop.wake()
    },
    setStill(next) {
      catchUp()
      still = next
      lit.setStill(next)
      wake()
    },
    setTurn(next) {
      turns = next
      wake()
    },

    happen(one) {
      catchUp()
      lit.happen(one)
      wake()
    },
    named(note, who) {
      catchUp()
      if (lit.named(note, who)) wake()
    },
    hold(rings) {
      catchUp()
      // They are told again from time to time. When nothing is new, that wakes nobody.
      if (lit.hold(rings)) wake()
    },
    sources(notes) {
      catchUp()
      if (!lit.sources(notes)) return
      recolour()
      wake()
    },
    // Drawn once there are people at work and connected servers to show.
    people() {},
    neighbours() {},

    find(paths) {
      catchUp()
      lit.find(paths)
      recolour()
      wake()
    },
    choose(path) {
      const i = path === null ? -1 : lit.placeOf(path)
      if (i === lit.chosen) return
      catchUp()
      lit.choose(i)
      recolour()
      wake()
    },
    turnTo(path) {
      const i = lit.placeOf(path)
      if (i < 0) return
      face(i)
      wake()
    },
    whole() {
      camera.whole(still)
      wake()
    },
    aim: () => camera.aim,
    where(path) {
      const i = lit.placeOf(path)
      if (i < 0 || !seen) return null
      const { x, y, front } = names.spot(lit, i, { ...seen, width, height, dense })
      return front < 0 ? null : { x, y }
    },

    onChoose: () => {},
    onOthers: () => {},
    stop() {
      if (ended) return
      ended = true
      clearTimeout(lookAgain)
      loop.stop()
      handsOff()
      sizes?.disconnect()
      contrast?.removeEventListener('change', contrastNow)
      for (const change of ['levelchange', 'chargingchange']) battery?.removeEventListener(change, batteryNow)
      forget()
      deaf(canvas)
      picture.stop()
      stage.remove()
    },
  }
  recolour()
  stage.dataset.picture = picture.kind
  return scene
}

/** All notes, the most linked first, and those with as many links by their names. */
function orderOf(lit: Lit): number[] {
  const { paths } = lit.brain!
  const many = paths.map((_, i) => lit.linksOf(i).length)
  return paths.map((_, i) => i).sort((a, b) => many[b]! - many[a]! || (paths[a]! < paths[b]! ? -1 : 1))
}

/** The accent of the theme, as the browser worked it out: `rgb(1, 2, 3)` or `color(srgb 0.1 0.2 0.3)`. */
export function accentOf(element: Element, light: boolean): Colour {
  const [, kind, words] = /^(rgba?|color)\(([^)]*)\)/.exec(getComputedStyle(element).color) ?? []
  const parts = words?.match(/-?[\d.]+(?:e-?\d+)?/g)?.slice(0, 3).map(Number)
  if (parts?.length !== 3 || parts.some(Number.isNaN)) return light ? [0.36, 0.29, 0.77] : [0.66, 0.61, 1]
  return parts.map((one) => (kind === 'color' ? one : one / 255)) as Colour
}
