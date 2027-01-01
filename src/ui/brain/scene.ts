/**
 * SpaceLink — the moving picture of the neurons. No React and no store in here:
 * it is given facts, and tells what was pressed.
 */
import { WAITS, toneOf } from '../../core/brain/colours'
import type { Look } from '../../core/brain/colours'
import type { Happening, Who } from '../../core/brain/lights'
import type { Brain, Point } from '../../core/brain/places'
import { nameOf } from '../../core/brain/words'
import type { NotePath } from '../../types'
import type { FlatPicture } from './flatPicture'
import { GlPicture } from './glPicture'
import type { HandsWork } from './hands'
import { Lit } from './lit'
import { paceOf, restsFor, startLoop } from './loop'
import type { Box, Names } from './names'
import { inkOf, rgb } from './picture'
import type { Colour, Paint, Picture } from './picture'
import { Sight } from './sight'
import type { Glass } from './sight'
import { Camera, clamp, mix, project } from './view'
import type { Aim } from './view'

/** A connected server, as a network beside this one. */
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
  /** Whether it sways by itself when nobody touches it. */
  setTurn(turns: boolean): void

  /** Only for what `happeningsOf` gave. For a note that is not in the network yet it waits for the next `setBrain`. */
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
  /** A note, or where that is null a folder, by its key. */
  choose(path: NotePath | null, folder?: string | null): void
  turnTo(path: NotePath): void
  /** All of it again, as at the beginning. */
  whole(): void
  /** From where one looks, for the next picture that takes the place of this one. */
  aim(): Aim
  /** Where a note is on the screen, in pixels from the corner of `root`. Null when it is behind the eye or not there. */
  where(path: NotePath): { x: number; y: number } | null

  /** A note was pressed or reached with a key. Null: nothing is chosen any more, or a folder is: `folder` says which. */
  onChoose: (path: NotePath | null, open: 'no' | 'here' | 'new') => void
  /** The name of the folders that share a region was pressed. */
  onOthers: () => void

  /** What a hand could take hold of there: a neuron, or the body of a folder and all of it. Null: it turns the picture instead. */
  grasp(x: number, y: number, finger?: boolean): 'note' | 'folder' | null
  /** Takes hold of it. False when there is nothing. A finger that was `held` there for a moment may take what is smaller. */
  take(x: number, y: number, finger?: boolean, held?: boolean): boolean
  /** Pulls what is in the hand by so many pixels. */
  pull(right: number, down: number): void
  /** Lets go of it: a neuron swings back, and a folder stays, unless it was not `meant` to be moved. */
  drop(meant?: boolean): void
  /** The chosen folder goes by so many pixels, or back to its own place. False when none is chosen. */
  nudge(right: number, down: number): boolean
  nudgeBack(): boolean
  /** The next network has the folders at their own places again, also one that was moved just now. */
  freeFolders(): void
  /** Somebody turns it just now, or has something in the hand. */
  readonly isHeld: boolean
  /** The folder that is chosen, by its key, or null. */
  folder(): string | null
  /** A folder was moved: its body stands there now. Whoever hears it keeps it, and makes the next network with it. Null: it goes back to its own place. */
  onMoved: (key: string, at: Point | null) => void
  /** Ends it and takes away all it put into `root`. */
  stop(): void
}

/** What a test or a page of one's own can take instead of the usual. */
export interface Means {
  now?(): number
  /** A picture for this canvas. Throws where that is not possible. */
  picture?(canvas: HTMLCanvasElement, kind: Picture['kind']): Picture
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
/** Half of how wide a note is in pixels when one comes to it, and how much of the picture a folder takes. */
const NOTE_SEEN = 26
/** So many times as far as half of how wide it is a chosen one has free around it, for its arms and its name. */
const AROUND = 3
const FOLDER_SEEN = 0.4
/** So near one comes at most by a press. */
const NEAR_NOTE = 24
const NEAR_FOLDER = 9
/** How far the arms of a neuron reach, in halves of its body. */
const ARMS = 6

/** Pixels, as half of how wide a body is: smaller ones cannot be meant to be pulled. With a finger one sees less of what one takes. */
const TAKES = 6
const TAKES_FINGER = 14
/** A finger that was held means what is so near, though it hides it. */
const HELD_AROUND = 16
/** What is so near the pointer leans towards it. */
const LEANS = 56
/** Milliseconds in which a network has to come that knows where a folder was moved to. */
const KNOWS = 3000

const SKY: Record<Look, string> = {
  dark: 'radial-gradient(ellipse 70% 74% at 50% 48%, #141320 0%, #0c0c13 56%, #08080c 100%)',
  light: 'radial-gradient(ellipse 70% 74% at 50% 48%, #ffffff 0%, #fbfafd 56%, #f3f1f8 100%)',
}

interface Battery extends EventTarget {
  charging: boolean
  level: number
}

/** What draws without a card. Most screens never need it. */
let Flat: typeof FlatPicture | null = null
export async function fetchFlat(): Promise<void> {
  Flat ??= (await import('./flatPicture')).FlatPicture
}

/** The names, and what hears the hands. They are fetched beside the first picture, which does not wait for them. */
let Later: typeof import('./later') | null = null
export async function fetchLater(): Promise<void> {
  Later ??= await import('./later')
}
/** Where the network was away they are asked for again after so many milliseconds. */
const ASKS_AGAIN = 3000

const make = (canvas: HTMLCanvasElement, kind: Picture['kind']): Picture => {
  if (kind === 'flat') {
    if (!Flat) throw new Error('not fetched yet')
    return new Flat(canvas)
  }
  const picture = new GlPicture(canvas)
  if (!picture.madeUp) return picture
  picture.stop()
  throw new Error('no graphics card')
}

/** The same as `startScene`. Only who has no graphics card waits until what draws without one was fetched. */
export async function openScene(root: HTMLElement, aim: Aim | null = null): Promise<Scene | null> {
  const scene = startScene(root, { aim })
  if (scene || Flat) return scene
  await fetchFlat()
  return startScene(root, { aim, flat: true })
}

/**
 * Puts the picture into `root` and hears its keys: arrows, `+`, `-`, `0`, `n`,
 * `p` and Enter. All others go on to whoever is outside. Null where nothing can
 * be drawn: then the list takes its place.
 */
export function startScene(root: HTMLElement, means: Means = {}): Scene | null {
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
    cursor: 'default',
  })
  let names: Names | null = null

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
      const again = newPicture(back, 'card')
      change(back, again)
    } catch {
      deaf(back)
    }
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
    picture = newPicture(canvas, 'card')
    listen(canvas)
  } catch (error) {
    // A canvas that was asked for one kind of drawing never gives the other.
    canvas = newCanvas()
    try {
      picture = newPicture(canvas, 'flat')
    } catch {
      return null
    }
    console.info(`The neurons are drawn without a graphics card: ${error instanceof Error ? error.message : String(error)}`)
  }

  if (getComputedStyle(root).position === 'static') root.style.position = 'relative'
  stage.append(canvas)
  root.append(stage)

  /* ---- what is known ---- */

  const camera = new Camera()
  Object.assign(camera, means.aim)
  const lit = new Lit()
  const { glide } = lit
  const sight = new Sight()
  /** For another place one could look from. */
  let ahead: Sight | null = null
  let look: Look = 'dark'
  let still = false
  let turns = true
  let paint: Paint = { light: false, accent: [0.6, 0.55, 1], waits: rgb(WAITS.dark) }
  /** The colours of the rows: where they come from, where they go, and as they are now. */
  let tones: Record<'from' | 'to' | 'now', Float32Array> = { from: new Float32Array(0), to: new Float32Array(0), now: new Float32Array(0) }
  let waiting: Brain | null = null
  /** A folder that was just moved, and where it stood before. */
  let moved: { key: string; from: Point; until: number; timer: number } | null = null
  /** Where keys have brought the chosen folder, or nowhere: it goes back to its own place. Where the next network has it elsewhere, one looks there. */
  let sent: Point | null = null
  /** What is in the hand: the cell, where in the picture it is to be, and whether it was pulled at all. */
  let grip: { i: number; x: number; y: number; pulled: boolean } | null = null
  /** Since then there is something to see. */
  let since = Infinity
  let order: number[] | null = null
  let mouse: { x: number; y: number; element: Element | null } | null = null
  /** The last press was beside everything. */
  let onGround = false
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
  /** What all of it has made room for. */
  let roomFor = ''
  let hasRoom = false
  /** Somebody wants to see all of it, whatever is chosen. */
  let wantsAll = false
  /** What is chosen, and what it came out from under. */
  let uncovered = ''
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
      const flat = newPicture(next, 'flat')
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
    if (lit.cells) picture.setCells(lit.cells)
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
    paint = { light, accent: accentOf(canvas, light), waits: rgb(WAITS[look]) }
    stage.style.background = SKY[look]
    stage.dataset.look = look
    // With a folder in it Alt and the arrows are for that. Else they are the app's: the note before, and the one after.
    stage.toggleAttribute('data-alt-arrows', regionOf(lit.chosen) !== undefined)
  }
  /** The colour of each row, ready to be drawn. The two of one folder have the same, and go together from the one before to the new one. */
  function tint(before: Brain | null): void {
    const { brain, cells } = lit
    if (!brain || !cells) return
    const inks = (one: Brain): Map<string, Colour> => new Map(one.regions.map(({ key, tone, kind }) => [key, kind === 'memory' ? rgb(toneOf(tone, look)) : inkOf(rgb(toneOf(tone, look)), look === 'light')]))
    const [is, was] = [inks(brain), before ? inks(before) : new Map<string, Colour>()]
    const rows = [...brain.regions, ...(cells.before?.regions ?? [])].map(({ key }) => key)
    const list = (of: Map<string, Colour>, or: Map<string, Colour>): Float32Array => Float32Array.from(rows.flatMap((key) => of.get(key) ?? or.get(key) ?? [0.5, 0.5, 0.5]))
    tones = { from: list(was, is), to: list(is, was), now: list(is, was) }
  }

  /* ---- one frame ---- */

  /** The picture as it is seen from there. */
  const glass = (): Glass => ({ width, height, dense, eye: camera.look(canvas.height), time: glide.time, sway: glide.sway })

  function draw(): void {
    if (width < 2 || height < 2) return
    const begun = performance.now()
    covered()
    const { cells, time } = lit
    if (cells) {
      hold()
      glide.update()
      if (glide.settle()) picture.settled()
      const { part, shifts, hand } = glide
      for (let k = 0; k < tones.now.length; k++) tones.now[k] = mix(tones.from[k]!, tones.to[k]!, part)
      const now = glass()
      const { eye } = now
      sight.look(cells, now)
      const { under, links, runs, sparks } = lit.fill({ width, height, zoom: camera.zoom, eye, light: paint.light, accent: paint.accent, tones: tones.now, sight })
      lit.hand(picture)
      picture.draw({
        width: canvas.width,
        height: canvas.height,
        dense,
        eye,
        paint,
        time,
        still,
        sway: now.sway,
        moves: glide.moves,
        tones: tones.now,
        shifts,
        pulls: hand.pulls,
        pulled: hand.count,
        shown: glide.shown,
        grown: glide.grown,
        dim: lit.dim,
        strong,
        spots: sight.spots,
        seen: sight.seen,
        under,
        links,
        runs,
        sparks,
      })
      names?.lay(lit, { width, height, sight, zoom: camera.zoom, deep: eye.distance, look, still, seconds: Math.min(0.25, (clock - drawnAt) / 1000), walls })
      if (!paceOf(stage)?.busy) names?.show()
    }
    drawnAt = clock
    means.measured?.(performance.now() - begun, picture.kind)
  }
  let drawnAt = clock

  function frame(seconds: number): number {
    catchUp()
    if (waiting && !camera.held && !isBehind(waiting)) scene.setBrain(waiting)
    const quiet = (now() - quietSince) / 1000
    const slowly = quiet > (saves ? 20 : 90)
    camera.advance(Math.min(seconds, 0.3), { still, turns: turns && lit.hover < 0 && lit.chosen < 0, slowly })
    // What moved under the mouse is pointed at, too.
    if (mouse && !camera.held) point()
    draw()
    if (camera.held || camera.goes) return 0
    const next = lit.next() * 1000
    if (still) return next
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
    if (camera.held || grip) return
    const { chosen } = lit
    const all = JSON.stringify([chosen, chosen < 0 || [width, height, stays]])
    if (all !== uncovered) camera.uncover(chosen < 0 ? null : glide.unbent(chosen, [0, 0, 0]), chosen < 0 ? 0 : glide.sizeOf(chosen) * AROUND, stays, still)
    uncovered = all
  }
  /** From another place what is chosen stands aside in another way. */
  function lookAnew(): void {
    uncovered = ''
    wallsAt = -Infinity
  }
  /** All of it stands where the least of it is covered. */
  function makeRoom(stays: readonly Box[]): void {
    // What was just pressed is to stay under the finger, and what is held still does not move once it was seen.
    if (hasRoom && (camera.held || (!wantsAll && (lit.chosen >= 0 || (still && lit.time - since > 2))))) return
    wantsAll = false
    const atOnce = still || !hasRoom
    hasRoom = lit.brain !== null
    const all = JSON.stringify([width, height, stays.map((wall) => Object.values(wall).map(Math.round))])
    if (all !== roomFor) camera.makeRoom(stays, atOnce)
    roomFor = all
  }

  /* ---- hands ---- */

  const isNote = (i: number): boolean => i >= 0 && i < (lit.brain?.paths.length ?? 0)
  /** The region whose body this is, if it is one. */
  const regionOf = (i: number) => lit.brain?.regions[i - lit.brain.paths.length]

  /** A length at this depth, for one pixel. */
  const pixelAt = (deep: number): number => (deep * dense) / camera.look(canvas.height).scale
  /** The place that is seen there, so deep in the picture. */
  function placeAt(x: number, y: number, deep: number): Point {
    const { at, right, top, back } = camera.look(canvas.height)
    const each = pixelAt(deep)
    const [a, b] = [(x - width / 2) * each, (height / 2 - y) * each]
    return [0, 1, 2].map((j) => at[j]! + right[j]! * a + top[j]! * b - back[j]! * deep) as Point
  }
  function canTake(x: number, y: number, finger = false, held = false): number {
    const i = sight.handle(x, y, finger && !held ? TAKES_FINGER : TAKES)
    return i < 0 && held ? sight.handle(x, y, TAKES, HELD_AROUND) : i
  }

  function grab(i: number): void {
    glide.take(i)
    const [x, y] = seen(glide.held(i))
    grip = { i, x, y, pulled: false }
  }
  /** Where a place is in the picture, in pixels, and how deep. */
  function seen(place: Point): Point {
    const at: Point = [0, 0, 0]
    project(camera.look(canvas.height).matrix, ...place, at)
    return [at[0] * width, at[1] * height, at[2]]
  }
  /** What is in the hand is where the hand is, though the network is still on its way to its places, or the window has another size. */
  function hold(): void {
    if (!grip) return
    const is = glide.held(grip.i)
    const [x, y, deep] = seen(is)
    // A window without a size has no places.
    if (!(Math.hypot(grip.x - x, grip.y - y) > 0.25 && pixelAt(deep) < Infinity)) return
    glide.hand.pull(placeAt(grip.x, grip.y, deep).map((to, j) => to - is[j]!) as Point, lit.time)
    glide.touch()
  }

  function point(): void {
    const name = Later?.Names.of(mouse?.element ?? null) ?? {}
    const isName = name.note !== undefined || name.region !== undefined
    const i = !mouse ? -1 : name.note !== undefined ? lit.placeOf(name.note) : isName ? -1 : sight.under(mouse.x, mouse.y)
    if (mouse && !still && !camera.held && !grip) lean(mouse.x, mouse.y)
    else glide.hand.lean(null)
    if (!camera.held) stage.style.cursor = mouse && !isName && canTake(mouse.x, mouse.y) >= 0 ? 'grab' : i < 0 ? '' : 'pointer'
    if (i !== lit.hover) lit.point(i)
  }
  /** What is near the pointer comes a little towards it. */
  function lean(x: number, y: number): void {
    const i = sight.under(x, y, LEANS)
    if (i < 0) return glide.hand.lean(null)
    const deep = sight.spots[i * 4 + 2]!
    glide.hand.lean(placeAt(x, y, deep), LEANS * pixelAt(deep))
  }

  /** How far that which lies `x`, `y` pixels from the middle of the picture stands before the place one looks at. */
  function nearAt(x: number, y: number): number {
    // A wheel may turn a few times before the next frame, and with each step all of it is somewhere else.
    if (lit.cells) sight.look(lit.cells, glass())
    const i = sight.under(x + width / 2, y + height / 2, 40)
    return i < 0 ? 0 : camera.look(canvas.height).distance - sight.spots[i * 4 + 2]!
  }

  /** Moves the camera to where one of these is seen well with its arms, and no farther than it has to. False when there is none. */
  function lead(some: readonly number[]): boolean {
    ahead ??= new Sight()
    const now = glass()
    const cells = lit.cells!
    ahead.look(cells, now)
    const { spots } = ahead
    const { distance } = now.eye
    const [aside, below] = camera.beside
    const each = pixelAt(distance)
    const best = some
      .map((i) => {
        const [x, y, deep] = spots.subarray(i * 4, i * 4 + 3) as unknown as [number, number, number]
        // Where it will be once one has come to its depth. So it counts, too, when one has gone past it.
        const right = ((x - width / 2) * deep) / distance - aside
        const down = ((y - height / 2) * deep) / distance - below
        // In the picture, and not in a corner, where something of the page lies over it.
        const room = (free: number, moved: number) => Math.max(free * 0.15, free - Math.abs(moved) - (cells.now[i * 4 + 3]! / each) * ARMS)
        const part = 1 - 1 / Math.max(1, Math.hypot(right / room(width * 0.48, aside), down / room(height * 0.42, below)))
        return { near: distance - deep, right: right * part, down: down * part, far: Math.hypot(right, down) * part + Math.abs(deep - distance) / each / 4 }
      })
      .sort((a, b) => a.far - b.far)[0]
    if (best) camera.push(-best.right, -best.down, 0, best.near)
    return best !== undefined
  }
  /** Comes to what was found, or to any note. Says whether it was the first. */
  function leadOn(): boolean {
    if (!lit.cells || !lit.brain) return false
    const all = lit.brain.paths.map((_, i) => i)
    if (lit.searched && lead(all.filter((i) => lit.isFound(i)))) return true
    lead(all)
    return false
  }

  /** How many times as near as the whole one has to be for a length to be so many pixels. */
  const zoomFor = (long: number, pixels: number): number => pixels / (long / pixelAt(camera.look(canvas.height).distance * camera.zoom))
  function face(i: number): void {
    const at = [0, 0, 0]
    glide.unbent(i, at)
    const body = regionOf(i)
    if (body) return camera.face(at, clamp(zoomFor(body.reach * 1.1, Math.min(width, height) * FOLDER_SEEN), 1.2, NEAR_FOLDER), still)
    const zoom = Math.max(camera.zoom, clamp(zoomFor(glide.sizeOf(i), NOTE_SEEN), 2, NEAR_NOTE))
    // A little towards the body of its folder, so that one sees where it belongs.
    const { regions, region } = lit.brain!
    const way = regions[region[i]!]!.at
    const far = Math.hypot(...way.map((one, j) => one - at[j]!)) || 1
    const part = Math.min(0.3, (0.18 * Math.min(width, height) * pixelAt((camera.look(canvas.height).distance * camera.zoom) / zoom)) / far)
    camera.face(at.map((one, j) => mix(one, way[j]!, part)), zoom, still)
  }
  function pick(i: number, open: 'no' | 'here' | 'new'): void {
    lit.choose(i)
    recolour()
    // Its card comes now.
    wallsAt = -Infinity
    scene.onChoose(isNote(i) ? lit.brain!.paths[i]! : null, open)
  }
  /** With its body a folder is chosen, and one comes to it. */
  function pickFolder(r: number): void {
    const region = lit.brain?.regions[r]
    if (!region) return
    if (region.kind === 'others') scene.onOthers()
    else {
      const i = lit.bodyOf(r)
      if (lit.chosen !== i) pick(i, 'no')
      face(i)
    }
  }

  /** Whether a network was asked for before the folder was moved that somebody just let go. It would jump back to where it was. */
  function isBehind(brain: Brain): boolean {
    if (!moved || now() > moved.until) return false
    const { key, from } = moved
    return brain.regions.some((one) => one.key === key && one.at.every((at, j) => at === from[j]))
  }
  /** A folder is where it was brought. */
  function settleFolder(key: string): void {
    const region = lit.brain?.regions.find((one) => one.key === key)
    const by = glide.hand.folders.get(key)
    if (!region || !by) return
    if (moved) clearTimeout(moved.timer)
    // It wakes the picture when nobody made another network in all that time.
    moved = { key, from: region.at, until: now() + KNOWS, timer: window.setTimeout(() => loop.wake(), KNOWS + 20) }
    const at = region.at.map((one, j) => one + by[j]!) as Point
    if (sent) sent = at
    scene.onMoved(key, at)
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
  /** To the folder of the chosen note, and from a folder to the next one. */
  function walkFolders(): void {
    const { brain, chosen } = lit
    if (!brain) return
    const all = [...brain.regions.keys()].filter((r) => brain.regions[r]!.kind !== 'others')
    const own = isNote(chosen) ? brain.region[chosen]! : -1
    const next = all.includes(own) ? own : all[(all.indexOf(chosen - brain.paths.length) + 1) % all.length]
    if (next !== undefined) pickFolder(next)
    wake()
  }

  const work: HandsWork = {
    hold() {
      camera.held = true
      lit.point(-1)
      glide.hand.lean(null)
      stage.style.cursor = 'grabbing'
      wake()
    },
    letGo(sinceMoved) {
      camera.letGo(sinceMoved)
      stage.style.cursor = ''
      scene.drop()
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
      if (lit.hover !== before || glide.hand.swings) wake()
    },
    take: ({ x, y }, { finger, held }) => scene.take(x, y, finger, held),
    pull: (right, down) => scene.pull(right, down),
    putBack: () => scene.drop(false),
    press({ x, y }, { finger, mod, twice, element }) {
      const name = Later?.Names.of(element) ?? {}
      const i = name.region !== undefined ? lit.bodyOf(name.region) : name.note !== undefined ? lit.placeOf(name.note) : sight.under(x, y, finger ? 26 : undefined)
      if (regionOf(i)) pickFolder(i - lit.brain!.paths.length)
      else if (i < 0) {
        if (lit.chosen >= 0) pick(-1, 'no')
        // The first of the two let go of what was chosen.
        if (twice && onGround) scene.whole()
      } else pick(i, mod ? 'new' : i === lit.chosen ? 'here' : 'no')
      onGround = i < 0
      wake()
    },
    turnBy(yaw, pitch) {
      camera.turnBy(yaw, pitch, still)
      wake()
    },
    step: walk,
    folder: walkFolders,
    open(mod) {
      if (isNote(lit.chosen)) scene.onChoose(lit.brain!.paths[lit.chosen]!, mod ? 'new' : 'here')
    },
    whole: () => scene.whole(),
    nudge: (right, down) => scene.nudge(right, down),
    nudgeBack: () => scene.nudgeBack(),
  }
  let handsOff = (): void => {}

  /* ---- the page around it ---- */

  const loop = startLoop(stage, { frame, slow, shown: () => names?.show() }, now)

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
    names?.strengthen(strong)
    loop.wake()
  }
  contrast?.addEventListener('change', contrastNow)
  contrastNow()

  let asksAgain = 0
  function complete(): void {
    if (ended || !Later) return
    names = new Later.Names()
    names.strengthen(strong)
    stage.append(names.layer)
    handsOff = Later.giveHands(stage, work)
    wake()
  }
  const askLater = (): void => {
    if (ended) return
    fetchLater().then(complete, () => (asksAgain = window.setTimeout(askLater, ASKS_AGAIN)))
  }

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
      if (camera.held || grip || isBehind(brain)) {
        waiting = brain
        return
      }
      waiting = null
      catchUp()
      const { chosen, brain: before } = lit
      const saw = before !== null && camera.sees(before.at)
      if (!before) {
        since = lit.time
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
      const cells = lit.setBrain(brain)
      // What a hand just put somewhere stays there, unless there is a folder more to be seen, or less.
      if (moved && before?.regions.length === brain.regions.length && now() <= moved.until) camera.showLater(brain.box)
      else camera.show(brain.box, still || !before)
      // All that one looked at is gone.
      if (saw && !camera.sees(brain.at)) camera.whole(still)
      const folder = regionOf(lit.chosen)
      if (sent && folder && Math.hypot(...folder.at.map((one, j) => one - sent![j]!)) > 0.01) camera.follow(folder.at, false, still)
      sent = null
      camera.common = commonOf(brain)
      order = null
      recolour()
      tint(before)
      picture.setCells(cells)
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
      tint(null)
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
    choose(path, folder) {
      const r = folder ? (lit.brain?.regions.findIndex(({ key }) => key === folder) ?? -1) : -1
      const i = path !== null ? lit.placeOf(path) : r < 0 ? -1 : lit.bodyOf(r)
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
      lookAnew()
      wake()
    },
    whole() {
      camera.whole(still)
      wantsAll = true
      lookAnew()
      wake()
    },
    aim: () => camera.aim,
    where(path) {
      const i = lit.placeOf(path)
      const [x, y, deep] = sight.spots.subarray(i * 4, i * 4 + 3)
      return i < 0 || deep === undefined || deep <= 0 ? null : { x: x!, y: y! }
    },

    grasp(x, y, finger) {
      const i = canTake(x, y, finger)
      return i < 0 ? null : regionOf(i) ? 'folder' : isNote(i) ? 'note' : null
    },
    take(x, y, finger, held) {
      const i = canTake(x, y, finger, held)
      if (i < 0) return false
      catchUp()
      grab(i)
      // One sees what it is.
      lit.point(i)
      camera.stand()
      wake()
      return true
    },
    pull(right, down) {
      if (!grip) return
      catchUp()
      grip.x += right
      grip.y += down
      grip.pulled = true
      hold()
      wake()
    },
    drop(meant = true) {
      if (grip) {
        catchUp()
        const key = glide.hand.letGo(lit.time, still, meant && grip.pulled)
        grip = null
        lit.point(-1)
        glide.touch()
        if (key !== null) settleFolder(key)
      }
      if (waiting) scene.setBrain(waiting)
      wake()
    },
    nudge(right, down) {
      const region = regionOf(lit.chosen)
      // With something in the hand they are heard and do nothing.
      if (!region || grip) return region !== undefined
      catchUp()
      grab(lit.chosen)
      scene.pull(right, down)
      camera.follow(glide.held(lit.chosen), true, still)
      sent = [0, 0, 0]
      scene.drop()
      return true
    },
    nudgeBack() {
      const region = regionOf(lit.chosen)
      if (!region || grip) return region !== undefined
      scene.freeFolders()
      scene.onMoved(region.key, null)
      return true
    },
    freeFolders() {
      if (moved) clearTimeout(moved.timer)
      moved = null
      sent = [Infinity, 0, 0]
    },
    get isHeld() {
      return camera.held || grip !== null
    },
    folder: () => regionOf(lit.chosen)?.key ?? null,

    onMoved: () => {},
    onChoose: () => {},
    onOthers: () => {},
    stop() {
      if (ended) return
      ended = true
      clearTimeout(lookAgain)
      clearTimeout(asksAgain)
      if (moved) clearTimeout(moved.timer)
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
  if (Later) complete()
  else askLater()
  return scene
}

/** All notes, the most linked first, and those with as many links by their names. */
function orderOf(lit: Lit): number[] {
  const { paths } = lit.brain!
  const many = paths.map((_, i) => lit.linksOf(i).length)
  return paths.map((_, i) => i).sort((a, b) => many[b]! - many[a]! || (paths[a]! < paths[b]! ? -1 : 1))
}

/** The size of a note as most have it. */
function commonOf({ paths, at }: Brain): number {
  if (paths.length === 0) return 0.015
  const each = Math.ceil(paths.length / 500)
  const some = Float32Array.from({ length: Math.ceil(paths.length / each) }, (_, k) => at[k * each * 4 + 3]!).sort()
  return some[some.length >> 1]!
}

/** The accent of the theme, as the browser worked it out: `rgb(1, 2, 3)` or `color(srgb 0.1 0.2 0.3)`. */
export function accentOf(element: Element, light: boolean): Colour {
  const [, kind, words] = /^(rgba?|color)\(([^)]*)\)/.exec(getComputedStyle(element).color) ?? []
  const parts = words?.match(/-?[\d.]+(?:e-?\d+)?/g)?.slice(0, 3).map(Number)
  if (parts?.length !== 3 || parts.some(Number.isNaN)) return light ? [0.36, 0.29, 0.77] : [0.66, 0.61, 1]
  return parts.map((one) => (kind === 'color' ? one : one / 255)) as Colour
}
