/** Vaults to test with. Only tests read this. */
import type { NotePath } from '../../types'
import { dice } from './numbers'
import type { BrainInput } from './places'
import { brainShape } from './shape'
import type { Shape } from './shape'

let shape: Shape | null = null
/** The full skin, made once for all the tests of a file. */
export const testShape = (): Shape => (shape ??= brainShape(5))

/** `links` as pairs of names. */
export const inputOf = (paths: readonly NotePath[], links: readonly (readonly [NotePath, NotePath])[] = [], memory = ''): BrainInput => ({
  paths,
  links: Uint32Array.from(links.flatMap(([a, b]) => [paths.indexOf(a), paths.indexOf(b)])),
  memory,
})

const FOLDERS = ['Memory', 'Project', 'Meetings', 'Research', 'Money', 'Books', 'Travel', 'Family']
const SIZES = [15, 20, 15, 15, 11, 9, 8, 7]

/** So many notes in eight folders, linked as people do it: mostly within the folder, and some notes far more than others. */
export function vaultOf(count: number, each = 1.6): BrainInput {
  const random = dice(count)
  const own: number[][] = FOLDERS.map(() => [])
  const paths = Array.from({ length: count }, (_, i) => {
    let left = random() * SIZES.reduce((sum, one) => sum + one, 0)
    const folder = Math.max(0, SIZES.findIndex((one) => (left -= one) < 0))
    own[folder]!.push(i)
    return `${FOLDERS[folder]!}/Note ${i}.md`
  })
  const links: number[] = []
  for (let i = 0; i < Math.round(count * each); i++) {
    const note = Math.floor(random() * count)
    const beside = random() < 0.7 ? own[FOLDERS.indexOf(paths[note]!.split('/')[0]!)]! : null
    const far = random() ** 2.5
    links.push(note, beside ? beside[Math.floor(far * beside.length)]! : Math.floor(far * count))
  }
  return { paths, links: Uint32Array.from(links), memory: 'Memory' }
}

/**
 * Where two brains or shapes are not the same to the last byte, `''` when they
 * are. A test framework looks at a million numbers for minutes.
 */
export function differenceOf(a: unknown, b: unknown, where = 'it'): string {
  if (ArrayBuffer.isView(a) && ArrayBuffer.isView(b)) {
    const [one, two] = [a, b].map(({ buffer, byteOffset, byteLength }) => new Uint8Array(buffer, byteOffset, byteLength)) as [Uint8Array, Uint8Array]
    if (a.constructor !== b.constructor || one.length !== two.length) return where
    const at = one.findIndex((byte, i) => byte !== two[i])
    return at < 0 ? '' : `${where} at byte ${at}`
  }
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return Object.is(a, b) ? '' : where
  const names = [...new Set([...Object.keys(a), ...Object.keys(b)])]
  for (const name of names) {
    const found = differenceOf(a[name as never], b[name as never], `${where}.${name}`)
    if (found) return found
  }
  return ''
}

/** Whether some work takes less than so many milliseconds of the processor. It may try again: the first time is slower, and the machine may be busy. */
export function isWithin(most: number, work: () => void): boolean {
  for (let i = 0; i < 4; i++) {
    const before = process.cpuUsage()
    work()
    const { user, system } = process.cpuUsage(before)
    if ((user + system) / 1000 < most) return true
  }
  return false
}
