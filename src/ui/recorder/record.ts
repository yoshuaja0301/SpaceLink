/**
 * SpaceLink — recording sound into a note.
 *
 * What is recorded goes to this device every few seconds (`takes.ts`), and from
 * there into the vault once it is stopped. It leaves this device only when the
 * vault has the file. So a reload, a crash, a full disk, a server that is away
 * and a refusal all end the same way: the recording is still here, and offered
 * in the vault it was made in, to the person who made it.
 *
 * All of it is in this window: `useRecorder` is what the bar shows.
 */
import { create } from 'zustand'

import { whyNot, whyNotMake } from '../../core/vault/access'
import { DEFAULT_ATTACHMENT_FOLDER } from '../../core/vault/attachments'
import { accountKey, asOneChange, connectionOf, serverSays, signedOutHere } from '../../core/vault/remoteVault'
import { namesOf } from '../../core/vaultLists'
import { downloadBlob } from '../../core/download'
import { basename, fileName, joinPath, resolveFileTarget, useAppStore, whenMoved } from '../../state/store'
import type { NotePath, VaultAdapter } from '../../types'
import { copyText } from '../copyText'
import { editorOfNote } from '../editorOfNote'
import {
  BITS_PER_SECOND,
  MOST_MS,
  PIECE_MS,
  isEnough,
  kindHere,
  mostBytesIn,
  plainType,
  recordingName,
  spoken,
  type Progress,
} from './kinds'
import { lineInto, placeAfter, withLine } from './place'
import {
  SIGN_MS,
  changeTake,
  dropTake,
  hasLocks,
  holdTake,
  readPieces,
  readTake,
  readTakes,
  withoutBusy,
  writeTake,
  type Release,
  type Take,
} from './takes'

/** Said once something was recorded here: from then on the app looks for what was left (`packs/recorder.ts`). */
export const RECORDED_KEY = 'spacelink.recorded'

/** A browser that never says that it stopped does not hold up the rest. */
const STOP_MS = 3000
/** Nor does a storage that does not answer: what it has not confirmed is still in memory. */
const WRITE_MS = 5000

const store = () => useAppStore.getState()
const later = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

/* ---- what the bar shows --------------------------------------------------- */

export interface Live {
  paused: boolean
  /** The device gives no sound now: muted, or in a call. */
  silent: boolean
  /** The vault it began in. */
  names: readonly string[]
  /** Whether this device keeps it. Without that a reload would lose it. */
  safe: boolean
}

export interface Waiting {
  id: string
  ms: number
  /** Cut off, and nobody was asked yet; or wanted, and could not be saved. */
  state: 'cut' | 'failed'
  /** What to do about it, where trying again is of no use by itself. */
  why?: string
}

export interface Kept {
  path: NotePath
  /** Why it is in no note, when it began in one. */
  why?: string
}

export interface RecorderState {
  live: Live | null
  /** Being saved now. */
  saving: number
  waiting: readonly Waiting[]
  /** One that is in the vault and in no note. */
  kept: Kept | null
  /** For a screen reader. */
  said: string
}

export const useRecorder = create<RecorderState>(() => ({ live: null, saving: 0, waiting: [], kept: null, said: '' }))

const show = useRecorder.setState
const countSaving = (by: number): void => show(({ saving }) => ({ saving: saving + by }))

/* ---- the recording that runs ----------------------------------------------- */

/** One file of it. */
interface Part {
  take: Take
  recorder: MediaRecorder
  /** What of all that was recorded came before it, in ms. */
  from: number
  stopped: Promise<void>
  /** The pieces on their way to the storage, one after the other. */
  writes: Promise<void>
  release: Release
  unwanted: boolean
}

interface Session {
  adapter: VaultAdapter
  names: readonly string[]
  stream: MediaStream
  part: Part
  /** Recorded up to `since`, which is null while it pauses. */
  before: number
  since: number | null
  timer: ReturnType<typeof setInterval>
  /** The last sign of life of one that pauses. */
  sign: number
  /** The files before this one, once each of them is in the vault or could not be brought there. */
  earlier?: Promise<void>
}

let session: Session | null = null
let asking = false

/** Pieces the storage has not confirmed, by their recording and their number. */
const loose = new Map<string, Map<number, Blob>>()
/** The recordings this window made, as they are now; the storage may not have them. */
const mine = new Map<string, Take>()

const lengthOf = (own: Session): number => own.before + (own.since === null ? 0 : performance.now() - own.since)

export const isRecording = (): boolean => session !== null

/** Null when nothing runs. */
export function progress(): Progress | null {
  if (!session) return null
  const { part, adapter } = session
  const total = lengthOf(session)
  return { total, ms: total - part.from, bytes: part.take.bytes, most: mostBytesIn(adapter) }
}

/**
 * Under which names a recording in `adapter` is kept. A vault that is opened with
 * a key has the same name for everybody who has one, so whose key it is belongs to it.
 */
function ownersOf(adapter: VaultAdapter): readonly string[] {
  const names = namesOf(adapter)
  const { you } = serverSays(adapter)
  return you && connectionOf(adapter)?.email === undefined ? names.map((name) => `${name}|${you.kind}:${you.id}`) : names
}

/** The plain names as well: a server that did not say who it is for kept it under those. */
const isOf = (names: readonly string[], adapter: VaultAdapter | null): boolean =>
  adapter !== null && [...ownersOf(adapter), ...namesOf(adapter)].some((name) => names.includes(name))

/** Whether somebody else signed in with `next` than with `adapter`. A vault on no server knows nobody. */
function isSomebodyElse(adapter: VaultAdapter | null, next: VaultAdapter | null): boolean {
  const [before, now] = [connectionOf(adapter), connectionOf(next)]
  if (!before || !now) return false
  if (before.email !== undefined && now.email !== undefined) return accountKey(before.email) !== accountKey(now.email)
  if (before.url !== now.url) return false
  return before.email !== now.email || serverSays(adapter).you?.id !== serverSays(next).you?.id
}

/** The vault of the last recording that was made in this window. */
let last: VaultAdapter | null = null
/** What was said of it is not for whoever has signed in since, nor that there is something. */
export const isAnothers = (adapter: VaultAdapter | null): boolean => isSomebodyElse(last, adapter)

/** Whether it goes to another vault than the one that is open. */
export const isElsewhere = (names: readonly string[], adapter: VaultAdapter | null): boolean => !isOf(names, adapter)

const attachmentFolder = (): string => store().settings.attachmentFolder ?? DEFAULT_ATTACHMENT_FOLDER

/** Why this browser gives no sound at all, or null. */
function whyNoRecording(): string | null {
  const isWebKitOnLinux = /Linux/.test(navigator.userAgent) && !/Android|Chrom|Firefox/.test(navigator.userAgent)
  const can = typeof navigator.mediaDevices?.getUserMedia === 'function'
  if (can && kindHere() !== null) return null
  if (!can && window.isSecureContext === false) return 'Your browser gives the microphone only to https addresses.'
  return isWebKitOnLinux
    ? 'Recording does not work in this app on Linux. Use your browser.'
    : 'This browser cannot record sound. Try another one.'
}

/** Said before the microphone is asked for, and not after an hour of recording. */
function whyNotHere(adapter: VaultAdapter | null): string | null {
  if (!adapter?.writable) return 'This vault is read-only.'
  if (signedOutHere(adapter)) return 'This device was signed out. Sign in again to record.'
  return whyNotMake(adapter, joinPath(attachmentFolder(), recordingName(new Date(), 'audio/webm')), 'files') ?? whyNoRecording()
}

function whyNoSound(error: unknown): string {
  const name = error instanceof Error ? error.name : ''
  if (name === 'NotAllowedError' || name === 'SecurityError') {
    return 'SpaceLink may not use the microphone. Allow it in your browser and try again.'
  }
  if (name === 'NotFoundError' || name === 'OverconstrainedError') return 'No microphone was found.'
  return 'The microphone could not be used. Another program may have it.'
}

/** Begins, at the first press asks for the microphone; when it runs already, leads to its bar. */
export async function record(): Promise<void> {
  if (session) {
    document.querySelector<HTMLElement>('.recorder-stop')?.focus()
    return
  }
  if (asking) return
  const { adapter, vaultEpoch, pushToast } = store()
  const refusal = whyNotHere(adapter)
  if (refusal !== null || !adapter) return pushToast(refusal!, 'error')
  const tab = store().activeTab()
  const note = tab?.kind === 'note' ? (tab.path ?? null) : null

  asking = true
  let stream: MediaStream
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1 } })
  } catch (error) {
    return pushToast(whyNoSound(error), 'error')
  } finally {
    asking = false
  }
  const letGo = (): void => stream.getTracks().forEach((track) => track.stop())
  // Another vault came while the question of the browser stood there.
  if (store().vaultEpoch !== vaultEpoch) return letGo()
  try {
    const names = ownersOf(adapter)
    last = adapter
    const part = beginPart(stream, { names, note, from: 0 })
    session = {
      adapter,
      names,
      stream,
      part,
      before: 0,
      since: performance.now(),
      timer: setInterval(check, 1000),
      sign: Date.now(),
    }
  } catch {
    letGo()
    return pushToast('This browser could not start to record. Try another one.', 'error')
  }
  try {
    localStorage.setItem(RECORDED_KEY, '1')
  } catch {
    // Then it is offered again when somebody records the next time.
  }
  for (const track of stream.getAudioTracks()) {
    const hear = (): void => change({ silent: track.muted })
    track.addEventListener('mute', hear)
    track.addEventListener('unmute', hear)
  }
  show({ live: { paused: false, silent: false, names: session.names, safe: true }, kept: null, said: 'Recording started' })
}

const change = (part: Partial<Live>): void => show(({ live }) => ({ live: live && { ...live, ...part } }))

function beginPart(stream: MediaStream, { names, note, from, after }: { names: readonly string[]; note: NotePath | null; from: number; after?: string }): Part {
  const kind = kindHere()!
  const type = plainType(kind)
  const recorder = new MediaRecorder(stream, { mimeType: kind, audioBitsPerSecond: BITS_PER_SECOND })
  const began = new Date()
  const id = `${began.getTime()}-${Math.random().toString(36).slice(2, 8)}`
  const name = recordingName(began, type)
  const take: Take = { id, names, note, name, type, ms: 0, bytes: 0, pieces: 0, at: began.getTime(), keep: false, ...(after === undefined ? {} : { after }) }
  const part: Part = {
    take,
    recorder,
    from,
    stopped: new Promise((resolve) => recorder.addEventListener('stop', () => resolve())),
    writes: Promise.resolve(),
    release: () => {},
    unwanted: false,
  }
  recorder.addEventListener('dataavailable', (event) => {
    if (event.data.size > 0 && !part.unwanted) addPiece(part, event.data)
  })
  // By itself: the microphone was pulled out, or taken away.
  recorder.addEventListener('stop', () => {
    if (session?.part === part) void end('taken')
  })
  recorder.start(PIECE_MS)
  mine.set(id, take)
  loose.set(id, new Map())
  // Held before it is written, or another window could offer it as one that was cut off.
  part.writes = holdTake(id).then(async (release) => {
    if (release) part.release = release
    await write(part)
  })
  return part
}

function addPiece(part: Part, data: Blob): void {
  const { take } = part
  const at = take.pieces
  take.pieces += 1
  take.bytes += data.size
  take.at = Date.now()
  if (session?.part === part) take.ms = lengthOf(session) - part.from
  // In memory until the storage says that it has it, also while that is busy with the ones before.
  loose.get(take.id)?.set(at, data)
  part.writes = part.writes.then(() => write(part))
  if (session?.part === part && isEnough(take.bytes, mostBytesIn(session.adapter))) goOnInNext(session)
}

/** Whether a storage has said that it is full. */
const isFull = (error: unknown): boolean =>
  (error as { name?: unknown } | null)?.name === 'QuotaExceededError' || /quota/i.test(String((error as Error | null)?.message))

/** Has the storage take what it has not got yet, with an earlier piece that it could not take then. */
async function write(part: Part): Promise<void> {
  const { take } = part
  const left = loose.get(take.id)
  // Thrown away or saved while the storage was slow: it is not to come back.
  if (!left) return
  try {
    if (left.size === 0) await writeTake({ ...take })
    for (const [at, blob] of [...left]) {
      const data = await blob.arrayBuffer()
      await writeTake({ ...take }, { at, data })
      left.delete(at)
    }
    if (session?.part === part && useRecorder.getState().live?.safe === false) change({ safe: true })
  } catch (error) {
    if (session?.part !== part) return
    if (isFull(error)) void end('full')
    // It cannot be kept here at all, as in some private windows. It goes on, and the bar says so.
    else change({ safe: false })
  }
}

const hasLoose = (id: string): boolean => (loose.get(id)?.size ?? 0) > 0

/** The file is as large as the server takes: the next one goes on with the same microphone. */
function goOnInNext(own: Session): void {
  const old = own.part
  const { note } = old.take
  try {
    old.take.ms = lengthOf(own) - old.from
    own.part = beginPart(own.stream, { names: own.names, note, from: lengthOf(own), after: old.take.name })
  } catch {
    // It cannot go on, but nothing of it is lost.
    void end('taken')
    return
  }
  // The new one may only wait while the person pauses.
  if (own.since === null) own.part.recorder.pause()
  store().pushToast('The recording goes on in a second file. The first one is being kept.')
  const { earlier } = own
  own.earlier = closePart(old).then(() => earlier).then(() => save(old.take.id, old.release))
}

export function pause(): void {
  if (!session || session.since === null) return
  const { recorder } = session.part
  session.before = lengthOf(session)
  session.since = null
  if (recorder.state === 'recording') {
    recorder.pause()
    // Who pauses may not come back for long: what there is goes to the storage now.
    recorder.requestData()
  }
  change({ paused: true })
  show({ said: 'Recording paused' })
}

export function resume(): void {
  if (!session || session.since !== null) return
  session.since = performance.now()
  if (session.part.recorder.state === 'paused') session.part.recorder.resume()
  change({ paused: false })
  show({ said: 'Recording goes on' })
}

/** Every second. */
function check(): void {
  const own = session
  if (!own) return
  const { adapter } = store()
  // The same vault, connected to anew.
  if (!signedOutHere(adapter) && isOf(own.names, adapter)) last = own.adapter = adapter!
  // Not only when the one before is signed out, which is a moment later: until then it would record whoever came.
  if (signedOutHere(own.adapter) || isSomebodyElse(own.adapter, adapter)) void end('signed-out')
  else if (lengthOf(own) >= MOST_MS) void end('long')
  else if (!hasLocks() && own.since === null && Date.now() - own.sign >= SIGN_MS) {
    own.sign = Date.now()
    void changeTake(own.part.take.id, { at: own.sign }).catch(() => {})
  }
}

type Why = 'asked' | 'full' | 'long' | 'taken' | 'signed-out'

/** Ends the file of `part`, and answers when all of it is on this device or in memory. */
async function closePart(part: Part): Promise<void> {
  if (part.recorder.state !== 'inactive') part.recorder.stop()
  await Promise.race([part.stopped, later(STOP_MS)])
  const { take } = part
  take.keep = true
  await Promise.race([part.writes, later(WRITE_MS)])
  await Promise.race([changeTake(take.id, { keep: true, ms: take.ms, note: take.note }).catch(() => {}), later(WRITE_MS)])
}

function takeDown(own: Session): number {
  const total = lengthOf(own)
  clearInterval(own.timer)
  // The last piece comes after this, and is as long as it was now.
  own.part.take.ms = total - own.part.from
  session = null
  return total
}

/** Stops it, whoever wanted that, and brings it into its vault. */
export async function end(why: Why = 'asked'): Promise<void> {
  const own = session
  if (!own) return
  const total = takeDown(own)
  const { part, stream } = own
  const { take } = part
  countSaving(1)
  show({ live: null, said: `Recording stopped, ${spoken(total)}` })
  const say = store().pushToast
  if (why === 'full') say('There is no more room on this device. The recording was stopped and kept.', 'error')
  if (why === 'long') say('The recording was stopped after 4 hours, and kept.')
  if (why === 'taken') say('The microphone stopped. What was recorded is kept.', 'error')
  await closePart(part)
  stream.getTracks().forEach((track) => track.stop())
  countSaving(-1)

  // Stopped in the pause in which the file before it became full: that one has all of it.
  if (part.from > 0 && total === part.from) {
    await forget(take.id).catch(() => {})
    return part.release()
  }
  // One after the other, so that they stand in the note as they were spoken.
  await own.earlier
  const { adapter } = store()
  if (why !== 'signed-out' && !signedOutHere(adapter) && isOf(take.names, adapter)) return save(take.id, part.release)
  part.release()
  // It waits, in memory if need be, for the one who made it.
  if (isAnothers(store().adapter)) return
  // Not from the storage: the person has to do something about it now.
  if (hasLoose(take.id)) return offerDownload(take)
  store().pushToast(why === 'signed-out' ? STOPPED : KEPT_FOR_LATER)
}

const STOPPED = 'The recording was stopped, and is kept on this device. It goes into your vault when you sign in again.'
const KEPT_FOR_LATER = 'The recording is kept on this device. It goes into its vault when you open that again.'
const NOT_KEPT = 'The recording is not kept'
const THROW_AWAY = 'Throw away the recording?'

/** Somebody else signed in: what still stands on the screen about a recording goes with the one who made it. */
function hush(): void {
  const { toasts, dialog, dismissToast, resolveDialog } = store()
  for (const { id, message } of toasts) if (/\brecording\b/i.test(message)) dismissToast(id)
  if (dialog?.title === NOT_KEPT || dialog?.title === THROW_AWAY) resolveDialog(false)
  show({ said: '', kept: null, waiting: [] })
}

async function offerDownload(take: Take): Promise<void> {
  const yes = await store().askConfirm(NOT_KEPT, {
    message: 'This device had no room to keep all of the recording. Download it, or it is lost when this page is closed.',
    confirmLabel: 'Download',
  })
  if (yes) await download(take.id)
}

const askToThrowAway = (ms: number): Promise<boolean> =>
  store().askConfirm(THROW_AWAY, {
    message: `${spoken(ms)} of sound ${Math.round(ms / 1000) === 1 ? 'is' : 'are'} gone then, and cannot be brought back.`,
    confirmLabel: 'Throw away',
    danger: true,
  })

/** Asks, and goes on recording until there is an answer. */
export async function throwAwayLive(): Promise<void> {
  const own = session
  if (!own || !(await askToThrowAway(lengthOf(own) - own.part.from))) return
  // Stopped meanwhile, by itself: then it is kept, and can be deleted like any file.
  if (session !== own) return
  takeDown(own)
  const { part, stream } = own
  part.unwanted = true
  show({ live: null, said: 'The recording was thrown away' })
  if (part.recorder.state !== 'inactive') part.recorder.stop()
  stream.getTracks().forEach((track) => track.stop())
  await Promise.race([part.writes, later(WRITE_MS)])
  await forget(part.take.id).catch(() => {})
  part.release()
}

/* ---- from this device into the vault ---------------------------------------- */

const saving = new Set<string>()
/** Those that could not be saved, and why. Tried again when the page is loaded anew or the connection comes back. */
const failed = new Map<string, string | undefined>()

async function forget(id: string): Promise<void> {
  mine.delete(id)
  loose.delete(id)
  failed.delete(id)
  await dropTake(id)
}

/** As this window made it, or as the storage has it. */
const takeOf = async (id: string): Promise<Take | undefined> => mine.get(id) ?? (await readTake(id))

/** All of its sound that there is. */
async function soundOf(take: Take): Promise<Blob> {
  const left = loose.get(take.id)
  // Nothing of it is in the storage, which may not answer at all.
  const pieces = new Map<number, BlobPart>(left && left.size >= take.pieces ? [] : await readPieces(take.id))
  for (const [at, data] of left ?? []) pieces.set(at, data)
  return new Blob([...pieces].sort(([a], [b]) => a - b).map(([, data]) => data), { type: take.type })
}

const sameBytes = (a: Uint8Array, b: Uint8Array): boolean => a.length === b.length && a.every((byte, at) => byte === b[at])

/**
 * Where the vault has it already. An answer that was lost, or a page closed
 * right after, leaves the file there and the recording here; saved again it
 * would be there twice.
 */
async function alreadyThere(adapter: VaultAdapter, take: Take, sound: Blob): Promise<NotePath | null> {
  const dot = take.name.lastIndexOf('.')
  const [stem, extension] = [take.name.slice(0, dot).toLowerCase(), take.name.slice(dot).toLowerCase()]
  for (const { path, size } of store().attachments) {
    const name = fileName(path).toLowerCase()
    if (size !== sound.size || !name.startsWith(stem) || !name.endsWith(extension)) continue
    const there = await adapter.readBinary(path).catch(() => null)
    if (there && sameBytes(new Uint8Array(await there.arrayBuffer()), new Uint8Array(await sound.arrayBuffer()))) return path
  }
  return null
}

/** Puts `![[…]]` into the note it began in. Null when it is there; else why it is not. */
async function putIntoNote(note: NotePath, path: NotePath, after?: string): Promise<string | null> {
  const { adapter, notes, attachments, changeNote } = store()
  if (!notes.has(note)) return 'The note it began in is not there any more.'
  const refusal = whyNot(adapter, note)
  if (refusal !== null) return refusal
  const short = fileName(path)
  const line = `![[${resolveFileTarget(short, note, attachments) === path ? short : path}]]`
  const view = editorOfNote(note)
  if (view && !view.state.readOnly) {
    const text = view.state.doc.toString()
    const { head, empty } = view.state.selection.main
    const put = lineInto(text, line, placeAfter(text, after) ?? head)
    if (put) {
      // On the empty line that it takes, the cursor goes behind it: what is typed next is not to end up in the link.
      const row = view.state.doc.lineAt(head)
      const after = empty && row.text.trim() === '' && put.from === row.from
      view.dispatch({ changes: put, ...(after ? { selection: { anchor: put.from + put.insert.length } } : {}), userEvent: 'input' })
    }
    return null
  }
  const answer = await changeNote(note, (text) => withLine(text, line, placeAfter(text, after)))
  return answer === 'saved' || answer === 'unchanged' ? null : `It could not be put into "${basename(note)}".`
}

/**
 * Brings a recording into the vault that is open, when it is the one it began
 * in. It goes from this device only once that has the file. `held`: this window
 * has it already; it is let go of in any case.
 */
export async function save(id: string, held?: Release): Promise<void> {
  if (saving.has(id)) return held?.()
  saving.add(id)
  countSaving(1)
  const release = held ?? (await holdTake(id))
  try {
    if (!release) return
    const { adapter } = store()
    // One change for whoever signs out meanwhile: the session lasts until the file and its link have arrived.
    await asOneChange(adapter, bringIn(id, adapter))
  } catch (error) {
    console.error(error)
    failed.set(id, undefined)
  } finally {
    release?.()
    saving.delete(id)
    countSaving(-1)
    await look()
  }
}

async function bringIn(id: string, adapter: VaultAdapter | null): Promise<void> {
  const { vaultEpoch } = store()
  const isOver = (): boolean => store().vaultEpoch !== vaultEpoch
  const take = await takeOf(id)
  if (!take || !adapter || signedOutHere(adapter) || !isOf(take.names, adapter) || isOver()) return
  failed.delete(id)
  if (take.bytes === 0) {
    await forget(id)
    store().pushToast('Nothing was recorded.')
    return
  }
  const cannot = (why?: string): void => {
    failed.set(id, why)
    show({ said: 'Could not save the recording. It is kept on this device.' })
  }
  if (!adapter.writable) return cannot('This vault is read-only.')
  const most = mostBytesIn(adapter)
  if (most !== null && take.bytes > most) {
    return cannot(`It is larger than the ${most / (1024 * 1024)} MB the server takes. Download it to keep it.`)
  }
  const refusal = whyNotMake(adapter, joinPath(attachmentFolder(), take.name), 'files')
  if (refusal !== null) return cannot(refusal)

  const sound = await soundOf(take)
  // Another window has saved it meanwhile, or thrown it away.
  if (sound.size === 0) return forget(id)
  let path = await alreadyThere(adapter, take, sound)
  // Another vault was opened: it waits, and is found there if it arrived after all.
  if (isOver()) return
  if (path === null) {
    // It says itself what went wrong.
    path = (await store().attachFile(new File([sound], take.name, { type: take.type })))?.path ?? null
    if (isOver()) return
    if (path === null) return cannot()
  }
  // Asked for again: the note may have been given another name while it was sent.
  const note = (await takeOf(id))?.note ?? take.note
  const why = note === null ? undefined : ((await putIntoNote(note, path, take.after)) ?? undefined)
  // Where that fails it is looked for in the vault the next time, and found.
  await Promise.race([forget(id).catch(() => {}), later(WRITE_MS)])
  if (isOver()) return
  const said = `Kept the recording as "${fileName(path)}".`
  show({ said })
  if (note !== null && why === undefined) store().pushToast(said, 'success')
  else show({ kept: { path, ...(why === undefined ? {} : { why }) } })
}

/* ---- what waits ------------------------------------------------------------- */

let looks = 0
let lookAgain: ReturnType<typeof setTimeout> | undefined
/** So soon after another window is gone its recording is offered in this one. */
const LOOK_MS = 5000

/** Finds what this device still has for the vault that is open, and saves what was meant to be. */
export async function look(): Promise<void> {
  const turn = (looks += 1)
  const { adapter, vaultEpoch } = store()
  const stored = await readTakes().catch(() => null)
  const known = new Map(stored?.map((take) => [take.id, take]))
  for (const [id, take] of [...mine]) {
    const isBusy = id === session?.part.take.id || saving.has(id)
    if (known.has(id) || stored === null || isBusy || hasLoose(id)) known.set(id, take)
    else {
      // Another window has saved it meanwhile, or thrown it away.
      mine.delete(id)
      failed.delete(id)
    }
  }
  // Nobody sees what somebody else has left here, nor that there is something.
  const here = signedOutHere(adapter) ? [] : [...known.values()].filter((take) => isOf(take.names, adapter))
  const idle = new Set(await withoutBusy(here))
  const others = here.filter((take) => take.id !== session?.part.take.id && !saving.has(take.id))
  // One that failed here was let go of a moment ago, which the browser may not know yet.
  const free = others.filter((take) => idle.has(take) || failed.has(take.id))
  // Another look has begun, and knows more.
  if (turn !== looks || store().vaultEpoch !== vaultEpoch) return
  clearTimeout(lookAgain)
  if (free.length < others.length) lookAgain = setTimeout(() => void look().catch((error: unknown) => console.error(error)), LOOK_MS)
  const wanted = free.filter((take) => take.keep && !failed.has(take.id))
  show({
    waiting: free
      .filter((take) => !wanted.includes(take))
      .map(({ id, ms, keep }) => {
        const why = failed.get(id)
        return { id, ms, state: keep || failed.has(id) ? 'failed' : 'cut', ...(why === undefined ? {} : { why }) }
      }),
  })
  for (const { id } of wanted) await save(id)
}

/** "Keep it" and "Try again". */
export async function keep(id: string): Promise<void> {
  const own = mine.get(id)
  if (own) own.keep = true
  await changeTake(id, { keep: true }).catch(() => {})
  await save(id)
}

export async function throwAway(id: string): Promise<void> {
  const take = await takeOf(id).catch(() => undefined)
  if (take && !(await askToThrowAway(take.ms))) return
  const release = await holdTake(id)
  // Another window is saving it.
  if (!release) return look()
  try {
    await forget(id)
  } catch {
    store().pushToast('The recording could not be thrown away. Try again.', 'error')
  }
  release()
  await look()
}

/** It stays here: whether the browser has really written the file is not told. */
export async function download(id: string): Promise<void> {
  try {
    const take = await takeOf(id)
    if (take && downloadBlob(take.name, await soundOf(take))) return
  } catch (error) {
    console.error(error)
  }
  store().pushToast('The recording could not be downloaded.', 'error')
}

export async function copyLink(path: NotePath): Promise<void> {
  const copied = await copyText(`![[${fileName(path)}]]`)
  store().pushToast(copied ? 'Copied. Paste it into a note.' : 'Could not reach the clipboard', copied ? 'success' : 'error')
}

export const closeKept = (): void => show({ kept: null })

/** Follows the vault, the connection and the window for as long as the app runs. */
export function watch(): () => void {
  const quietly = (): void => void look().catch((error: unknown) => console.error(error))
  let { adapter } = store()
  const offStore = useAppStore.subscribe((state) => {
    if (state.adapter === adapter) return
    adapter = state.adapter
    if (isAnothers(adapter)) hush()
    check()
    show({ kept: null })
    quietly()
  })
  const offMoves = whenMoved((from, to) => {
    const open = store().adapter
    for (const take of mine.values()) if (take.note === from && isOf(take.names, open)) take.note = to
    void readTakes()
      .then((takes) =>
        Promise.all(takes.filter((take) => take.note === from && isOf(take.names, open)).map(({ id }) => changeTake(id, { note: to }))),
      )
      .catch(() => {})
  })
  /** The page may be gone soon: a phone throws it away once it is out of sight. */
  const secure = (): void => {
    const recorder = session?.part.recorder
    if (recorder && recorder.state !== 'inactive') recorder.requestData()
  }
  const seen = (): void => (document.visibilityState === 'visible' ? quietly() : secure())
  const online = (): void => {
    for (const [id, why] of failed) if (why === undefined) failed.delete(id)
    quietly()
  }
  const leaving = (event: BeforeUnloadEvent): void => {
    if (!session && ![...loose.keys()].some(hasLoose)) return
    secure()
    event.preventDefault()
    event.returnValue = ''
  }
  document.addEventListener('visibilitychange', seen)
  window.addEventListener('focus', quietly)
  window.addEventListener('online', online)
  window.addEventListener('beforeunload', leaving)
  quietly()
  return () => {
    clearTimeout(lookAgain)
    offStore()
    offMoves()
    document.removeEventListener('visibilitychange', seen)
    window.removeEventListener('focus', quietly)
    window.removeEventListener('online', online)
    window.removeEventListener('beforeunload', leaving)
  }
}
