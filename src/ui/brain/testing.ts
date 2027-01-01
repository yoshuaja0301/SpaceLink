/** Networks and pictures to test with. Only tests read this. */
import { brainOf } from '../../core/brain/places'
import type { Brain, Moved } from '../../core/brain/places'
import { inputOf } from '../../core/brain/testing'
import type { NotePath } from '../../types'
import type { Cells, Frame, Picture } from './picture'

/** `links` as pairs of names. */
export const brainWith = (paths: readonly NotePath[], links: readonly [NotePath, NotePath][] = [], memory = '', moved: readonly Moved[] = []): Brain => brainOf({ ...inputOf(paths, links, memory), moved })

/** So many notes in eight folders of different sizes, each linked to a few others. */
export function manyNotes(count: number): Brain {
  const folders = ['Memory', 'Projects', 'Meetings and minutes', 'Research', 'Home', 'Travel', 'Books', 'Money']
  const paths = Array.from({ length: count }, (_, i) => `${folders[Math.floor((((i * 0.618) % 1) ** 1.6) * folders.length)]!}/Note number ${i}.md`)
  const links = new Uint32Array(count * 2)
  for (let i = 0; i < count; i++) links.set([i, (i * 7 + 3) % count], i * 2)
  return brainOf({ paths, links, memory: 'Memory' })
}

/** A picture that only remembers what it was given. */
export class TestPicture implements Picture {
  frames: Frame[] = []
  brains: Cells[] = []
  touched: [number, number][] = []
  settles = 0
  eased = 0
  stopped = 0
  readonly kind: Picture['kind']
  constructor(kind: Picture['kind'] = 'card') {
    this.kind = kind
  }
  setCells(cells: Cells): void {
    this.brains.push(cells)
  }
  touch(from: number, to: number): void {
    this.touched.push([from, to])
  }
  settled(): void {
    this.settles++
  }
  draw(frame: Frame): void {
    this.frames.push({ ...frame, spots: frame.spots.slice() })
  }
  ease(step: number): void {
    this.eased = step
  }
  stop(): void {
    this.stopped++
  }
}

/** The frames and timers of a page, one after the other and only when it is said. */
export class TestClock {
  at = 1000
  private next = 1
  private readonly asked = new Map<number, { at: number; does: (at: number) => void }>()

  constructor() {
    const ask = (does: (at: number) => void, wait: number) => {
      this.asked.set(this.next, { at: this.at + wait, does })
      return this.next++
    }
    window.requestAnimationFrame = (does) => ask(does, 16)
    window.cancelAnimationFrame = (id) => void this.asked.delete(id)
    window.setTimeout = ((does: () => void, wait = 0) => ask(does, wait)) as typeof window.setTimeout
    globalThis.clearTimeout = window.clearTimeout = ((id: number) => void this.asked.delete(id)) as typeof window.clearTimeout
  }

  readonly now = (): number => this.at
  get waiting(): number {
    return this.asked.size
  }
  /** Lets so many milliseconds go by, with all that is due in them. */
  pass(milliseconds: number): void {
    const end = this.at + milliseconds
    for (;;) {
      const [id, first] = [...this.asked].sort((a, b) => a[1].at - b[1].at)[0] ?? []
      if (id === undefined || !first || first.at > end) break
      this.asked.delete(id)
      this.at = Math.max(this.at, first.at)
      first.does(this.at)
    }
    this.at = end
  }
}
