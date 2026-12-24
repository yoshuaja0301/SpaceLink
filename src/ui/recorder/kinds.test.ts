import { readFileSync } from 'node:fs'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { MOST_MS, SERVER_TAKES, clock, endsSoon, isEnough, kindHere, plainType, recordingName, spoken } from './kinds'

afterEach(() => vi.unstubAllGlobals())

describe('the kind of a recording', () => {
  const browser = (...takes: string[]): unknown =>
    vi.stubGlobal('MediaRecorder', Object.assign(vi.fn(), { isTypeSupported: (kind: string) => takes.includes(kind) }))

  it('is the first the browser can make', () => {
    browser('audio/webm;codecs=opus', 'audio/mp4;codecs=mp4a.40.2', 'audio/mp4')
    expect(kindHere()).toBe('audio/mp4;codecs=mp4a.40.2')
    // As Chromium answers: its plain MP4 is not taken while there is WebM.
    browser('audio/webm;codecs=opus', 'audio/mp4')
    expect(kindHere()).toBe('audio/webm;codecs=opus')
    browser()
    expect(kindHere()).toBeNull()
  })

  it('is none without a recorder', () => expect(kindHere()).toBeNull())

  it('names the file by its time and its kind', () => {
    const at = new Date(2026, 11, 24, 14, 3, 12)
    expect(recordingName(at, plainType('audio/mp4;codecs=mp4a.40.2'))).toBe('Recording 2026-12-24 14.03.12.m4a')
    expect(recordingName(at, 'audio/ogg')).toBe('Recording 2026-12-24 14.03.12.ogg')
    expect(recordingName(at, 'audio/webm')).toBe('Recording 2026-12-24 14.03.12.webm')
  })
})

describe('the length of a recording', () => {
  it.each([
    [0, '00:00', '1 second'],
    [1000, '00:01', '1 second'],
    [42_400, '00:42', '42 seconds'],
    [59_900, '00:59', '1 minute'],
    [12 * 60_000, '12:00', '12 minutes'],
    [3_600_000, '1:00:00', '1 hour'],
    [3_900_000, '1:05:00', '1 hour 5 minutes'],
  ])('of %i ms is shown and said', (ms, shown, said) => {
    expect(clock(ms)).toBe(shown)
    expect(spoken(ms)).toBe(said)
  })
})

describe('the limit of the server', () => {
  it('is the one both servers have', () => {
    const limit = /MAX_FILE_BYTES(?:: usize)? = (\d+) \* 1024 \* 1024/
    for (const file of ['server/vaultStore.mjs', 'crates/spacelink-server/src/vault.rs']) {
      expect(Number(limit.exec(readFileSync(file, 'utf8'))?.[1]) * 1024 * 1024, file).toBe(SERVER_TAKES)
    }
  })

  const minutes = (count: number): number => count * 60_000
  const at = (ms: number): { total: number; ms: number; bytes: number; most: number } => ({
    total: ms,
    ms,
    bytes: ms * 8,
    most: SERVER_TAKES,
  })

  it('is said before it is reached, and the file ends before it', () => {
    expect(endsSoon(at(minutes(60)))).toBeNull()
    expect(endsSoon(at(minutes(64)))).toBe('In about 4 minutes this goes on in a second file: the server takes up to 32 MB for one.')
    expect(isEnough(minutes(64) * 8, SERVER_TAKES)).toBe(false)
    expect(isEnough(minutes(68) * 8, SERVER_TAKES)).toBe(true)
    // Five seconds more, however large the browser makes them, still fit.
    expect(SERVER_TAKES - minutes(68) * 8).toBeGreaterThan(5 * 320_000 / 8)
  })

  it('is no matter for a folder', () => {
    expect(endsSoon({ ...at(minutes(200)), most: null })).toBeNull()
    expect(isEnough(1e12, null)).toBe(false)
  })

  it('comes after four hours in any vault', () => {
    expect(endsSoon({ total: MOST_MS - minutes(4), ms: 0, bytes: 0, most: null })).toBe(
      'This stops in 4 minutes: a recording takes up to 4 hours.',
    )
  })
})
