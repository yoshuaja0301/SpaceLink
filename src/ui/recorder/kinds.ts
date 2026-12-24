/**
 * SpaceLink — what a recording is: the kind of file the browser can make, what
 * it is called, how long it may get, and how its length is said.
 */
import type { VaultAdapter } from '../../types'

/** Mono speech: about half a MB a minute. */
export const BITS_PER_SECOND = 64_000
/** This often what was recorded goes to the storage of this device. */
export const PIECE_MS = 5000
/** Nobody means to record longer; somebody forgot it. */
export const MOST_MS = 4 * 60 * 60_000

/**
 * The largest file both sync servers take: `MAX_FILE_BYTES` in
 * `server/vaultStore.mjs` and in `crates/spacelink-server/src/vault.rs`. A test
 * holds the three to one another.
 */
export const SERVER_TAKES = 32 * 1024 * 1024
/** A recording goes on in a second file when the first has this much, some two minutes before it would be too large. */
const ENOUGH = SERVER_TAKES - 1024 * 1024
/** This long before something ends by itself, it is said. */
const WARN_MS = 5 * 60_000

/** How large a file `adapter` takes; null for a vault that says no such thing. */
export const mostBytesIn = (adapter: VaultAdapter | null): number | null => (adapter?.kind === 'remote' ? SERVER_TAKES : null)

export const isEnough = (bytes: number, most: number | null): boolean => most !== null && bytes >= ENOUGH

/**
 * The first a browser can make is used. What plays in most places comes first.
 * Plain `audio/mp4` is last: Chromium says yes to it and puts a sound in it that
 * few other programs play. Each plays as far as it goes when it was cut off.
 */
const KINDS = ['audio/mp4;codecs=mp4a.40.2', 'audio/ogg;codecs=opus', 'audio/webm;codecs=opus', 'audio/mp4']

export function kindHere(): string | null {
  if (typeof MediaRecorder !== 'function') return null
  return KINDS.find((kind) => MediaRecorder.isTypeSupported(kind)) ?? null
}

/** `audio/webm` of `audio/webm;codecs=opus`. */
export const plainType = (kind: string): string => kind.split(';')[0]!.trim()

const EXTENSIONS: Record<string, string> = { 'audio/mp4': 'm4a', 'audio/ogg': 'ogg', 'audio/webm': 'webm' }

const two = (value: number): string => String(value).padStart(2, '0')

/** `Recording 2026-12-24 14.03.12.webm`: when it began, by the clock of this device. */
export function recordingName(at: Date, type: string): string {
  const day = `${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())}`
  return `Recording ${day} ${two(at.getHours())}.${two(at.getMinutes())}.${two(at.getSeconds())}.${EXTENSIONS[type] ?? 'webm'}`
}

/** `00:42`, `1:02:03`. */
export function clock(ms: number): string {
  const all = Math.floor(ms / 1000)
  const hours = Math.floor(all / 3600)
  return `${hours > 0 ? `${hours}:` : ''}${two(Math.floor(all / 60) % 60)}:${two(all % 60)}`
}

const many = (count: number, what: string): string => `${count} ${what}${count === 1 ? '' : 's'}`

/** The same in words: `42 seconds`, `12 minutes`, `1 hour 5 minutes`. */
export function spoken(ms: number): string {
  const seconds = Math.max(1, Math.round(ms / 1000))
  if (seconds < 60) return many(seconds, 'second')
  const minutes = Math.round(seconds / 60)
  if (minutes < 60) return many(minutes, 'minute')
  const rest = minutes % 60
  return many(Math.floor(minutes / 60), 'hour') + (rest === 0 ? '' : ` ${many(rest, 'minute')}`)
}

export interface Progress {
  /** All that was recorded, over every file of it. */
  total: number
  /** The file being written now. */
  ms: number
  bytes: number
  /** What the vault takes for one file, or null. */
  most: number | null
}

/** What ends by itself soon, in words; null while there is time. */
export function endsSoon({ total, ms, bytes, most }: Progress): string | null {
  const left = MOST_MS - total
  if (left <= WARN_MS) return `This stops in ${spoken(left)}: a recording takes up to 4 hours.`
  if (most === null) return null
  // As it has been so far: not every browser keeps to what it was asked for.
  const each = Math.max(ms > 0 ? bytes / ms : 0, BITS_PER_SECOND / 8000)
  const room = Math.max(0, ENOUGH - bytes) / each
  return room <= WARN_MS
    ? `In about ${spoken(room)} this goes on in a second file: the server takes up to ${most / (1024 * 1024)} MB for one.`
    : null
}
